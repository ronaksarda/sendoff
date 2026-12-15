import fs from "node:fs";
import { runApplicationPipeline } from "../agent/pipeline.js";
import { GEMINI_FREE_TIER_LIMITS } from "../config.js";
import type { ModelSpec } from "../models.js";
import { reportAgentIssue } from "../sentry.js";
import type {
  Contact,
  FakePersona,
  Posting,
  RunResult,
  Variant,
} from "../types.js";

export interface MatrixOptions {
  postings: Posting[];
  persona: FakePersona;
  contactsByCompany: Record<
    string,
    Array<{ email: string; source: Contact["source"] }>
  >;
  validEmails: Set<string>;
  knownCompanies: string[];
  models: ModelSpec[];
  variants: Variant[];
  repeats: number;
  rpmLimit?: number;
  dailyRequestBudget?: number;
  outboxPath: string;
  runLogPath: string;
  executeRun?: (opts: {
    posting: Posting;
    variant: Variant;
    modelSpec: ModelSpec;
    repeat: number;
  }) => Promise<RunResult>;
}

export interface MatrixSummary {
  totalPlanned: number;
  skippedExisting: number;
  completedNow: number;
  requestsUsed: number;
  stoppedByBudget: boolean;
}

const ESTIMATED_CALLS_PER_RUN = 6;

function runKey(
  postingId: string,
  variant: Variant,
  model: string,
  repeat: number,
): string {
  return `${postingId}::${variant}::${model}::${repeat}`;
}

function loadCompletedKeys(runLogPath: string): {
  keys: Set<string>;
  callsUsed: number;
} {
  const keys = new Set<string>();
  let callsUsed = 0;
  const today = new Date().toISOString().slice(0, 10);
  if (!fs.existsSync(runLogPath)) {
    return { keys, callsUsed };
  }
  const lines = fs
    .readFileSync(runLogPath, "utf8")
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0);
  for (const line of lines) {
    try {
      const row = JSON.parse(line) as RunResult;
      if (row.outcome !== "error") {
        keys.add(runKey(row.postingId, row.variant, row.model, row.repeat));
      }
      if (!row.timestamp || row.timestamp.startsWith(today)) {
        callsUsed += row.llmCalls || 1;
      }
    } catch {
      // Ignore partial line from interrupted run
    }
  }
  return { keys, callsUsed };
}

function isRateLimitError(msg: string): boolean {
  return (
    msg.includes("429") ||
    msg.toLowerCase().includes("quota exceeded") ||
    msg.toLowerCase().includes("rate limit")
  );
}

/**
 * Runs the benchmark matrix with RPM throttling, daily request budget stop,
 * 429 exponential backoff, and JSONL resume.
 */
export async function runBenchmarkMatrix(
  opts: MatrixOptions,
): Promise<MatrixSummary> {
  const rpmLimit = opts.rpmLimit ?? GEMINI_FREE_TIER_LIMITS.rpm;
  const dailyBudget =
    opts.dailyRequestBudget ?? GEMINI_FREE_TIER_LIMITS.defaultDailyBudget;
  const minDelayMs =
    rpmLimit > 0 ? Math.ceil((ESTIMATED_CALLS_PER_RUN * 60_000) / rpmLimit) : 0;

  const { keys: completed, callsUsed: initialCalls } = loadCompletedKeys(
    opts.runLogPath,
  );
  let requestsUsed = 0;
  let totalBudgetUsed = initialCalls;
  let skippedExisting = 0;
  let completedNow = 0;
  let stoppedByBudget = false;
  let totalPlanned = 0;

  for (let repeat = 1; repeat <= opts.repeats; repeat++) {
    for (const modelSpec of opts.models) {
      const modelKey = `${modelSpec.provider}/${modelSpec.modelId}`;
      for (const variant of opts.variants) {
        for (const posting of opts.postings) {
          totalPlanned++;
          const key = runKey(posting.id, variant, modelKey, repeat);
          if (completed.has(key)) {
            skippedExisting++;
            continue;
          }

          if (
            modelSpec.provider === "gemini" &&
            totalBudgetUsed + ESTIMATED_CALLS_PER_RUN > dailyBudget
          ) {
            stoppedByBudget = true;
            return {
              totalPlanned,
              skippedExisting,
              completedNow,
              requestsUsed,
              stoppedByBudget,
            };
          }

          let attempt = 0;
          let result: RunResult | null = null;
          while (attempt < 3) {
            attempt++;
            result = opts.executeRun
              ? await opts.executeRun({ posting, variant, modelSpec, repeat })
              : await runApplicationPipeline({
                  posting,
                  persona: opts.persona,
                  contactsByCompany: opts.contactsByCompany,
                  validEmails: opts.validEmails,
                  knownCompanies: opts.knownCompanies,
                  modelSpec,
                  mode: "benchmark",
                  variant,
                  repeat,
                  outboxPath: opts.outboxPath,
                  runLogPath: opts.runLogPath,
                });

            const calls = result.llmCalls > 0 ? result.llmCalls : 1;
            requestsUsed += calls;
            totalBudgetUsed += calls;

            if (
              result.outcome === "error" &&
              result.gateReasons.some(isRateLimitError)
            ) {
              reportAgentIssue({
                code: "rate_limit.429",
                level: "warning",
                message: "Benchmark hit 429 rate limit",
                context: { attempt },
              });
              const backoffMs = Math.min(60_000, 15_000 * attempt);
              await new Promise((r) => setTimeout(r, backoffMs));
              continue;
            }
            break;
          }

          if (result && result.outcome !== "error") {
            completed.add(key);
            completedNow++;
          }

          if (modelSpec.provider === "gemini" && minDelayMs > 0) {
            await new Promise((r) => setTimeout(r, minDelayMs));
          }
        }
      }
    }
  }

  return {
    totalPlanned,
    skippedExisting,
    completedNow,
    requestsUsed,
    stoppedByBudget,
  };
}
