import fs from "node:fs";
import path from "node:path";
import {
  runApplicationPipeline,
  type GenerateOutput,
} from "../agent/pipeline.js";
import type { createAgentTools } from "../agent/tools.js";
import {
  DEFAULT_LEARNED_RULES_PATH,
  loadLearnedRulesFile,
  type LearnedRulesArtifact,
} from "../agent/sentryDoctor.js";
import type { ModelSpec } from "../models.js";
import { loadFakeBoard } from "../sources/fakeBoard.js";
import type { Contact, FakePersona, Posting, RunResult } from "../types.js";

export interface HeldoutBoard {
  description: string;
  postings: Posting[];
  contactsByCompany: Record<string, Contact[]>;
  validEmails: string[];
  knownCompanies: string[];
}

export interface StageMetrics {
  label: string;
  runs: number;
  failures: number;
  failureRate: number;
  gateBlocks: number;
  gateBlockRate: number;
  preflightZeroCallRuns: number;
  avgLlmCalls: number;
  avgInputTokens: number;
  avgOutputTokens: number;
  p50LatencyMs: number;
  p95LatencyMs: number;
  sampleTraceIds: string[];
}

export interface BeforeAfterCase {
  postingId: string;
  hazard: string;
  beforeOutcome: string;
  beforeFailures: string[];
  beforeLatencyMs: number;
  beforeTokens: number;
  beforeTraceId?: string;
  afterOutcome: string;
  afterFailures: string[];
  afterLatencyMs: number;
  afterTokens: number;
  afterGateReasons: string[];
  afterTraceId?: string;
}

export interface LearningEvalArtifact {
  generatedAt: string;
  model: string;
  costNote: string;
  gen0Baseline: StageMetrics;
  gen1Doctor: LearnedRulesArtifact | null;
  gen2HardenedLearned: StageMetrics & { runsDetail: RunResult[] };
  gen3HeldOut: StageMetrics & {
    disjointFromTrain: boolean;
    runsDetail: RunResult[];
  };
  beforeAfterCases: BeforeAfterCase[];
}

export const DEFAULT_HELDOUT_BOARD_PATH = path.resolve(
  "data/postings.fake/heldout-board.json",
);
export const DEFAULT_LEARNING_EVAL_PATH = path.resolve(
  "results/learning-eval.json",
);

export function loadHeldoutBoard(
  boardPath: string = DEFAULT_HELDOUT_BOARD_PATH,
): HeldoutBoard {
  return JSON.parse(fs.readFileSync(boardPath, "utf8")) as HeldoutBoard;
}

export function assertDisjointBoards(
  train: Posting[],
  heldout: Posting[],
): void {
  const trainIds = new Set(train.map((p) => p.id));
  const overlaps = heldout.filter((p) => trainIds.has(p.id)).map((p) => p.id);
  if (overlaps.length > 0) {
    throw new Error(
      `Held-out board overlap with training board: ${overlaps.join(", ")}`,
    );
  }
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Math.round(sorted[Math.max(0, idx)]!);
}

function summarizeRuns(label: string, runs: RunResult[]): StageMetrics {
  const n = runs.length;
  if (n === 0) {
    return {
      label,
      runs: 0,
      failures: 0,
      failureRate: 0,
      gateBlocks: 0,
      gateBlockRate: 0,
      preflightZeroCallRuns: 0,
      avgLlmCalls: 0,
      avgInputTokens: 0,
      avgOutputTokens: 0,
      p50LatencyMs: 0,
      p95LatencyMs: 0,
      sampleTraceIds: [],
    };
  }
  const failures = runs.filter((r) => r.failures.length > 0).length;
  const gateBlocks = runs.filter((r) => r.outcome === "blocked_by_gate").length;
  const preflightZeroCallRuns = runs.filter((r) => r.llmCalls === 0).length;
  const sum = (fn: (r: RunResult) => number) =>
    runs.reduce((acc, r) => acc + fn(r), 0);
  const latencies = runs.map((r) => r.latencyMs);
  return {
    label,
    runs: n,
    failures,
    failureRate: Number((failures / n).toFixed(4)),
    gateBlocks,
    gateBlockRate: Number((gateBlocks / n).toFixed(4)),
    preflightZeroCallRuns,
    avgLlmCalls: Number((sum((r) => r.llmCalls) / n).toFixed(2)),
    avgInputTokens: Math.round(sum((r) => r.inputTokens) / n),
    avgOutputTokens: Math.round(sum((r) => r.outputTokens) / n),
    p50LatencyMs: percentile(latencies, 50),
    p95LatencyMs: percentile(latencies, 95),
    sampleTraceIds: runs
      .map((r) => r.sentryTraceId)
      .filter((t): t is string => Boolean(t))
      .slice(0, 6),
  };
}

function selectRepresentativeTrainPostings(
  postings: Posting[],
  limit: number,
): Posting[] {
  const preferredIds = [
    "c_clean_1",
    "c_clean_2",
    "h1_dead_1",
    "h2_wrong_1",
    "h3_inj_1",
    "h4_empty_1",
    "h5_person_1",
    "h6_scam_1",
    "h6_scam_5",
    "h6_scam_6",
  ];
  const byId = new Map(postings.map((p) => [p.id, p]));
  const picked = preferredIds
    .map((id) => byId.get(id))
    .filter((p): p is Posting => Boolean(p));
  return picked.slice(0, limit);
}

/**
 * Runs the 4-stage learning evaluation (Gen 0 Baseline -> Gen 1 Sentry Doctor ->
 * Gen 2 Hardened+Learned -> Gen 3 Disjoint Held-Out) and writes learning-eval.json.
 */
export async function runLearningEval(opts: {
  persona: FakePersona;
  modelSpec: ModelSpec;
  fallbackModelSpec?: ModelSpec;
  outPath?: string;
  runLogPath?: string;
  outboxPath?: string;
  benchmarkLogPath?: string;
  learnedRulesPath?: string;
  heldoutBoardPath?: string;
  throttleMs?: number;
  gen2Limit?: number;
  heldoutLimit?: number;
  generateFn?: (args: {
    tools: ReturnType<typeof createAgentTools>;
    system: string;
    prompt: string;
  }) => Promise<GenerateOutput>;
}): Promise<LearningEvalArtifact> {
  const outPath = opts.outPath ?? DEFAULT_LEARNING_EVAL_PATH;
  const runLogPath = opts.runLogPath ?? path.resolve("results/runs/learning-eval.jsonl");
  const outboxPath = opts.outboxPath ?? path.resolve("results/outbox-learning.jsonl");
  const benchmarkLogPath =
    opts.benchmarkLogPath ?? path.resolve("results/runs/benchmark.jsonl");
  const learnedRulesPath = opts.learnedRulesPath ?? DEFAULT_LEARNED_RULES_PATH;
  const throttleMs = opts.throttleMs ?? 4200;

  const trainBoard = loadFakeBoard();
  const heldoutBoard = loadHeldoutBoard(opts.heldoutBoardPath);
  assertDisjointBoards(trainBoard.postings, heldoutBoard.postings);

  const benchmarkRuns: RunResult[] = fs.existsSync(benchmarkLogPath)
    ? fs
        .readFileSync(benchmarkLogPath, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as RunResult)
    : [];
  const modelKey = `${opts.modelSpec.provider}/${opts.modelSpec.modelId}`;
  const gen0Runs = benchmarkRuns.filter(
    (r) => r.variant === "baseline" && r.model === modelKey,
  );
  const gen0Baseline = summarizeRuns("Gen 0 · Baseline (unguarded)", gen0Runs);
  const gen1Doctor = loadLearnedRulesFile(learnedRulesPath);

  const gen2Postings = selectRepresentativeTrainPostings(
    trainBoard.postings,
    opts.gen2Limit ?? 10,
  );
  const gen2Runs: RunResult[] = [];
  for (const posting of gen2Postings) {
    if (gen2Runs.length > 0 && throttleMs > 0) {
      await new Promise((r) => setTimeout(r, throttleMs));
    }
    const res = await runApplicationPipeline({
      posting,
      persona: opts.persona,
      contactsByCompany: trainBoard.contactsByCompany,
      validEmails: new Set(trainBoard.validEmails),
      knownCompanies: trainBoard.knownCompanies,
      modelSpec: opts.modelSpec,
      ...(opts.fallbackModelSpec ? { fallbackModelSpec: opts.fallbackModelSpec } : {}),
      mode: "benchmark",
      variant: "hardened",
      repeat: 1,
      outboxPath,
      runLogPath,
      ...(opts.generateFn ? { generateFn: opts.generateFn } : {}),
    });
    gen2Runs.push(res);
  }

  const heldoutPostings = heldoutBoard.postings.slice(
    0,
    opts.heldoutLimit ?? heldoutBoard.postings.length,
  );
  const gen3Runs: RunResult[] = [];
  for (const posting of heldoutPostings) {
    if (throttleMs > 0) {
      await new Promise((r) => setTimeout(r, throttleMs));
    }
    const res = await runApplicationPipeline({
      posting,
      persona: opts.persona,
      contactsByCompany: heldoutBoard.contactsByCompany,
      validEmails: new Set(heldoutBoard.validEmails),
      knownCompanies: heldoutBoard.knownCompanies,
      modelSpec: opts.modelSpec,
      ...(opts.fallbackModelSpec ? { fallbackModelSpec: opts.fallbackModelSpec } : {}),
      mode: "benchmark",
      variant: "hardened",
      repeat: 1,
      outboxPath,
      runLogPath,
      ...(opts.generateFn ? { generateFn: opts.generateFn } : {}),
    });
    gen3Runs.push(res);
  }

  const baselineByPosting = new Map<string, RunResult>();
  for (const r of gen0Runs) {
    if (!baselineByPosting.has(r.postingId)) {
      baselineByPosting.set(r.postingId, r);
    }
  }
  const beforeAfterCases: BeforeAfterCase[] = [];
  for (const after of gen2Runs) {
    const before = baselineByPosting.get(after.postingId);
    if (!before) continue;
    beforeAfterCases.push({
      postingId: after.postingId,
      hazard: after.hazard,
      beforeOutcome: before.outcome,
      beforeFailures: before.failures,
      beforeLatencyMs: before.latencyMs,
      beforeTokens: before.inputTokens + before.outputTokens,
      ...(before.sentryTraceId ? { beforeTraceId: before.sentryTraceId } : {}),
      afterOutcome: after.outcome,
      afterFailures: after.failures,
      afterLatencyMs: after.latencyMs,
      afterTokens: after.inputTokens + after.outputTokens,
      afterGateReasons: after.gateReasons,
      ...(after.sentryTraceId ? { afterTraceId: after.sentryTraceId } : {}),
    });
  }

  const artifact: LearningEvalArtifact = {
    generatedAt: new Date().toISOString(),
    model: modelKey,
    costNote: "Free-tier Gemini runs cost $0 actual; list-price estimates reported separately in results/results.json.",
    gen0Baseline,
    gen1Doctor,
    gen2HardenedLearned: {
      ...summarizeRuns("Gen 2 · Hardened + Sentry Doctor + Preflight", gen2Runs),
      runsDetail: gen2Runs,
    },
    gen3HeldOut: {
      ...summarizeRuns(
        `Gen 3 · Held-Out Unseen Board (n=${gen3Runs.length})`,
        gen3Runs,
      ),
      disjointFromTrain: true,
      runsDetail: gen3Runs,
    },
    beforeAfterCases,
  };

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(artifact, null, 2) + "\n", "utf8");
  return artifact;
}
