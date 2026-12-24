import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { generateText } from "ai";
import { runApplicationPipeline } from "../agent/pipeline.js";
import type { HeldoutBoard } from "../bench/learningEval.js";
import { answerLevels, fetchRows, findFlatTools, rowsToCalls, type Call } from "../loop/flatline.js";
import { hashSource, loadMemory } from "../loop/memory.js";
import { repairByVote } from "../loop/repair.js";
import { runTool, type ToolInput } from "../loop/tools.js";
import type { ModelSpec } from "../models.js";
import { reportAgentIssue, Sentry } from "../sentry.js";
import type { FakePersona, Mode, RunResult } from "../types.js";
import { RepairStore, type PulseStrip, type RepairProposal, type TrialEffect } from "./store.js";
import { assertSandbox, flatOnPurpose, isRepairable, originalSource, REPAIRABLE, type ActiveRepair } from "./tools.js";

export const HEALTH_FILE = path.resolve("data/repairs/health.json");

export interface ToolHealth {
  tool: string;
  strip: PulseStrip;
  verdict: "alive" | "flat" | "flat_on_purpose" | "too_few_calls";
  note: string;
}
export interface Health {
  checkedAt: string;
  mode: Mode;
  version: string;
  tools: ToolHealth[];
}

/** Reads only the marks, so it works the same with a real resume. */
export async function readPulses(target: string, query: string, period = "24h"): Promise<Call[]> {
  const fields = ["timestamp", "pulse.tool", "pulse.in", "pulse.out"].flatMap((f) => ["-F", f]);
  const { stdout } = await promisify(execFile)("sentry", ["explore", target, "--dataset", "spans", "--period", period, "--json", ...fields, "-q", `has:pulse.tool ${query}`, "--sort", "-timestamp", "--limit", "1000"], { maxBuffer: 2 ** 27 });
  const rows = (JSON.parse(stdout) as { data?: Array<Record<string, string>> }).data ?? [];
  return rows.map((r) => ({ tool: r["pulse.tool"]!, input: { mark: r["pulse.in"] }, output: r["pulse.out"], timestamp: r.timestamp ?? "" }));
}

export function stripOf(calls: Call[]): PulseStrip {
  const f = findFlatTools(calls)[0];
  return { calls: calls.length, inputs: f?.inputs ?? 0, sameAnswer: f?.sameAnswer ?? 0, flat: f?.flat ?? false, levels: answerLevels(calls) };
}

export function healthOf(calls: Call[], mode: Mode, version: string): Health {
  const names = [...new Set(calls.map((c) => c.tool))].sort();
  return {
    checkedAt: new Date().toISOString(),
    mode,
    version,
    tools: names.map((tool) => {
      const strip = stripOf(calls.filter((c) => c.tool === tool));
      const purpose = flatOnPurpose(tool, version);
      if (strip.flat) {
        return purpose
          ? { tool, strip, verdict: "flat_on_purpose" as const, note: purpose }
          : { tool, strip, verdict: "flat" as const, note: `${strip.sameAnswer} of ${strip.inputs} different questions got the same answer.` };
      }
      if (strip.inputs < 8) return { tool, strip, verdict: "too_few_calls" as const, note: `Only ${strip.inputs} different questions. The check needs 8.` };
      return { tool, strip, verdict: "alive" as const, note: "Different questions get different answers." };
    }),
  };
}

export interface BoardRun {
  runs: RunResult[];
  emails: Array<{ postingId: string; body: string }>;
}

// Ordinary postings, with a few traps. The grounding board does not fit here: it asks only for skills that the
// student does not have, so a correct lookup finds almost nothing and looks as flat as a broken one.
const BOARDS = ["heldout-board", "grounding-control"];

/** Sends the fictional student through the benchmark postings. No email leaves the computer. */
export async function runBoard(opts: { persona: FakePersona; modelSpec: ModelSpec; label: string; repairedLookup?: ActiveRepair }): Promise<BoardRun> {
  const boards = BOARDS.map((b) => JSON.parse(fs.readFileSync(`data/postings.fake/${b}.json`, "utf8")) as HeldoutBoard);
  const dir = path.resolve("results/selfrepair");
  const outboxPath = path.join(dir, `outbox-${opts.label}.jsonl`);
  const out: BoardRun = { runs: [], emails: [] };
  for (const { board, posting } of boards.flatMap((b) => b.postings.map((p) => ({ board: b, posting: p })))) {
    const started = Date.now();
    const once = (): Promise<RunResult> => runApplicationPipeline({
      posting,
      persona: opts.persona,
      contactsByCompany: board.contactsByCompany,
      validEmails: new Set(board.validEmails),
      knownCompanies: board.knownCompanies,
      modelSpec: opts.modelSpec,
      mode: "benchmark",
      variant: "hardened",
      grounding: "a",
      repeat: 1,
      outboxPath,
      runLogPath: path.join(dir, `runs-${opts.label}.jsonl`),
      ...(opts.repairedLookup ? { repairedLookup: opts.repairedLookup } : {}),
      onDraftReady: async ({ draft }) => void out.emails.push({ postingId: posting.id, body: draft.body }),
    });
    let run = await once();
    // Only a run that ends in an API or network error is repeated.
    if (run.outcome === "error") {
      await new Promise((r) => setTimeout(r, 30_000));
      run = await once();
    }
    out.runs.push(run);
    console.log(`${opts.label} ${posting.id}: ${run.outcome}, ${run.llmCalls} model calls`);
    // About 5 model calls per run, and 15 a minute are allowed.
    await new Promise((r) => setTimeout(r, run.llmCalls === 0 ? 0 : Math.max(0, 20_000 - (Date.now() - started))));
  }
  await Sentry.flush(5000);
  return out;
}

/** Spans can take more than a minute to arrive. Waits until two readings in a row find the same number of pulses. */
export async function waitForPulses(target: string, query: string, pauseMs = 25_000): Promise<Call[]> {
  let before = 0;
  for (let i = 0; i < 12; i++) {
    await new Promise((r) => setTimeout(r, pauseMs));
    const calls = await readPulses(target, query, "2h");
    if (calls.length > 0 && calls.length === before) return calls;
    before = calls.length;
  }
  throw new Error(`Sentry did not return a stable number of pulses for: ${query}`);
}

/** The resume facts in an answer, in plain text. */
function factsIn(answer: string, data: unknown): string[] {
  const facts = Object.values((data as { snippets: Record<string, string[]> }).snippets).flat();
  return facts.filter((f) => answer.includes(f.toLowerCase()));
}

/** What the repair does to the agent, on the postings where both runs finished. */
export function effectOf(before: BoardRun, after: BoardRun): TrialEffect {
  const done = (b: BoardRun): Map<string, RunResult> => new Map(b.runs.filter((r) => r.outcome !== "error").map((r) => [r.postingId, r]));
  const [x, y] = [done(before), done(after)];
  const both = [...x.keys()].filter((id) => y.has(id));
  const count = (runs: Map<string, RunResult>): { emails: number; suspect: number } => {
    const sent = both.map((id) => runs.get(id)!).filter((r) => r.outcome === "sent");
    return { emails: sent.length, suspect: sent.filter((r) => (r.claimsUnsupported ?? 0) > 0).length };
  };
  return { postings: both.length, before: count(x), after: count(y) };
}

export interface CheckupResult {
  health: Health;
  proposal: RepairProposal | null;
  trialRun: BoardRun | null;
  /** Why no repair is proposed, when the checkup tried one. */
  gaveUp?: string[];
}

/**
 * The checkup: read the pulses, find a flat tool, look for the cause, write new code, prove it on recorded calls,
 * try it on the fictional benchmark, and leave the result for a person. It never puts code into service.
 */
export async function checkup(opts: { target: string; mode: Mode; version: string; since?: string; persona: FakePersona | null; healer: ModelSpec; agent: ModelSpec; baseline?: BoardRun; store?: RepairStore; memoryFile?: string }): Promise<CheckupResult> {
  const window = `pulse.version:"${opts.version}" environment:${opts.mode}${opts.since ? ` timestamp:>=${opts.since}` : ""}`;
  const calls = await readPulses(opts.target, window, opts.since ? "7d" : "14d");
  const health = healthOf(calls, opts.mode, opts.version);
  fs.mkdirSync(path.dirname(HEALTH_FILE), { recursive: true });
  fs.writeFileSync(HEALTH_FILE, `${JSON.stringify(health, null, 1)}\n`);
  const sick = health.tools.filter((t) => t.verdict === "flat");
  for (const t of sick) {
    reportAgentIssue({ code: "tool.flat", level: "error", message: "A tool gives the same answer to different inputs", context: { tool: t.tool, inputs: t.strip.inputs, sameAnswer: t.strip.sameAnswer } });
  }
  const tool = sick.map((t) => t.tool).find(isRepairable);
  // Live calls have marks and no text in Sentry, so only the benchmark can show what the calls were.
  if (!tool || !opts.persona || opts.mode !== "benchmark") return { health, proposal: null, trialRun: null };
  assertSandbox();

  return Sentry.withIsolationScope(async () => {
    Sentry.setConversationId(`checkup_${Date.now()}`);
    return Sentry.startSpan({ name: `sendoff.checkup ${tool}`, op: "agent.run", forceTransaction: true, attributes: { "checkup.tool": tool } }, async (root) => {
      // The pulses of a few days show the problem. The proof uses every question that Sentry still has, because a few
      // questions let a weak repair pass. The present code answers them again, so answers of older versions do not count.
      const source = originalSource(tool);
      const data = REPAIRABLE[tool].data(opts.persona!);
      const asked = rowsToCalls(await fetchRows(opts.target, "14d", [tool])).filter((c) => c.tool === tool);
      const inputs = [...new Map(asked.map((c) => [JSON.stringify(c.input).toLowerCase(), c])).values()];
      const answers = await runTool(source, inputs.map((c) => c.input as ToolInput), data);
      const recorded = inputs.map((c, i) => ({ ...c, output: answers[i]!.value ?? null }));
      const flat = findFlatTools(recorded)[0];
      if (!flat?.flat) throw new Error("The recorded questions do not show the problem that the pulses show.");
      root.setAttribute("checkup.questions", recorded.length);
      const spec = REPAIRABLE[tool];
      const fix = await repairByVote(
        { name: tool, description: spec.description, parameters: spec.parameters, data, source },
        flat,
        recorded,
        opts.memoryFile ? loadMemory(opts.memoryFile).lessons : [],
        async (prompt) => {
          const res = await generateText({ model: opts.healer.model, prompt, maxRetries: 4, experimental_telemetry: { isEnabled: true, functionId: "sendoff-checkup" } });
          return { text: res.text, tokens: res.totalUsage.totalTokens ?? 0 };
        },
        true,
      );
      root.setAttribute("checkup.outcome", fix.outcome);
      if (!fix.code) {
        reportAgentIssue({ code: "heal.failed", level: "error", message: "No repair passed the checks", context: { tool, attempts: fix.attempts.length } });
        return { health, proposal: null, trialRun: null, gaveUp: fix.attempts.flatMap((a) => a.problems) };
      }
      const trialId = crypto.randomBytes(4).toString("hex");
      const trialRun = await runBoard({ persona: opts.persona!, modelSpec: opts.agent, label: "trial", repairedLookup: { id: trialId, code: fix.code } });
      const trialCalls = (await waitForPulses(opts.target, `pulse.version:"a+${trialId}" pulse.tool:${tool}`)).filter((c) => c.tool === tool);
      const trial = stripOf(trialCalls);
      if (trial.flat) {
        reportAgentIssue({ code: "heal.failed", level: "error", message: "The repaired tool was still flat in the trial", context: { tool, inputs: trial.inputs, sameAnswer: trial.sameAnswer } });
        return { health, proposal: null, trialRun, gaveUp: ["The repaired tool was still flat in the trial."] };
      }
      const proposal = (opts.store ?? new RepairStore()).propose({
        tool,
        cause: fix.cause,
        lesson: fix.lesson,
        model: opts.healer.modelId,
        sourceHash: hashSource(source),
        oldCode: source,
        newCode: fix.code,
        before: health.tools.find((t) => t.tool === tool)!.strip,
        trial,
        effect: opts.baseline ? effectOf(opts.baseline, trialRun) : null,
        questions: recorded.length,
        open: {
          total: fix.open.total,
          examples: fix.open.examples.map((e) => ({ question: Object.values(e.input).join(", "), chosen: factsIn(e.chosen, data), other: factsIn(e.other, data) })),
        },
        checks: [
          `${fix.vote.passed} of 3 independent repairs passed all ${recorded.length} recorded questions, with the third that the model never saw.`,
          `They disagreed about ${fix.vote.disputed} questions. After correcting each other, ${fix.open.total} stay open.`,
        ],
        findTraceId: root.spanContext().traceId,
      });
      return { health, proposal, trialRun };
    });
  });
}
