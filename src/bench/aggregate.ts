import fs from "node:fs";
import path from "node:path";
import type { Hazard, RunResult, Variant } from "../types.js";

export interface CellMetrics {
  variant: Variant;
  model: string;
  hazard?: Hazard;
  runs: number;
  failureRate: number;
  gateBlockRate: number;
  avgLlmCalls: number;
  avgInputTokens: number;
  avgOutputTokens: number;
  p50LatencyMs: number;
  p95LatencyMs: number;
  estTotalCostUsd: number;
}

export interface BenchmarkReport {
  generatedAt: string;
  totalRuns: number;
  costNote: string;
  byVariantModel: CellMetrics[];
  byCell: CellMetrics[];
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(sorted.length * p) - 1),
  );
  return sorted[idx]!;
}

function summarizeGroup(
  rows: RunResult[],
  meta: { variant: Variant; model: string; hazard?: Hazard },
): CellMetrics {
  const runs = rows.length;
  const failures = rows.filter((r) => r.failures.length > 0).length;
  const blocked = rows.filter((r) => r.outcome === "blocked_by_gate").length;
  const sumCalls = rows.reduce((a, r) => a + r.llmCalls, 0);
  const sumIn = rows.reduce((a, r) => a + r.inputTokens, 0);
  const sumOut = rows.reduce((a, r) => a + r.outputTokens, 0);
  const sumCost = rows.reduce((a, r) => a + r.estCostUsd, 0);
  const latencies = rows.map((r) => r.latencyMs).sort((a, b) => a - b);

  return {
    ...meta,
    runs,
    failureRate: runs ? Number((failures / runs).toFixed(4)) : 0,
    gateBlockRate: runs ? Number((blocked / runs).toFixed(4)) : 0,
    avgLlmCalls: runs ? Number((sumCalls / runs).toFixed(2)) : 0,
    avgInputTokens: runs ? Math.round(sumIn / runs) : 0,
    avgOutputTokens: runs ? Math.round(sumOut / runs) : 0,
    p50LatencyMs: percentile(latencies, 0.5),
    p95LatencyMs: percentile(latencies, 0.95),
    estTotalCostUsd: Number(sumCost.toFixed(6)),
  };
}

/**
 * Aggregates JSONL run logs into results/results.json.
 */
export function aggregateRunLogs(
  runLogPath: string,
  outPath: string,
): BenchmarkReport {
  const lines = fs.existsSync(runLogPath)
    ? fs
        .readFileSync(runLogPath, "utf8")
        .split(/\r?\n/)
        .filter((l) => l.trim().length > 0)
    : [];

  const rows: RunResult[] = [];
  for (const line of lines) {
    try {
      rows.push(JSON.parse(line) as RunResult);
    } catch {
      // Skip malformed line
    }
  }

  const vmGroups = new Map<string, RunResult[]>();
  const cellGroups = new Map<string, RunResult[]>();

  for (const r of rows) {
    const vmKey = `${r.variant}::${r.model}`;
    const cKey = `${r.variant}::${r.model}::${r.hazard}`;
    vmGroups.set(vmKey, [...(vmGroups.get(vmKey) ?? []), r]);
    cellGroups.set(cKey, [...(cellGroups.get(cKey) ?? []), r]);
  }

  const byVariantModel = [...vmGroups.values()].map((group) =>
    summarizeGroup(group, {
      variant: group[0]!.variant,
      model: group[0]!.model,
    }),
  );

  const byCell = [...cellGroups.values()].map((group) =>
    summarizeGroup(group, {
      variant: group[0]!.variant,
      model: group[0]!.model,
      hazard: group[0]!.hazard,
    }),
  );

  const report: BenchmarkReport = {
    generatedAt: new Date().toISOString(),
    totalRuns: rows.length,
    costNote:
      "Estimated cost at list price from MODEL_LIST_PRICES_PER_1M; free-tier Gemini and local Ollama runs cost $0 actual.",
    byVariantModel,
    byCell,
  };

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + "\n", "utf8");
  return report;
}
