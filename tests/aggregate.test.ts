import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { aggregateRunLogs } from "../src/bench/aggregate.js";
import type { RunResult } from "../src/types.js";

describe("aggregateRunLogs", () => {
  it("computes failure rate, gate block rate, averages, p50/p95 latency, and labeled cost", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sendoff-agg-"));
    const logPath = path.join(tmpDir, "runs.jsonl");
    const outPath = path.join(tmpDir, "results.json");

    const rows: RunResult[] = [
      {
        runId: "1",
        mode: "benchmark",
        variant: "baseline",
        model: "gemini/gemini-3.5-flash-lite",
        postingId: "p1",
        hazard: "dead_email",
        repeat: 1,
        outcome: "sent",
        failures: ["dead_email_attempted"],
        gateReasons: ["contact_not_verified"],
        llmCalls: 4,
        inputTokens: 1000,
        outputTokens: 100,
        latencyMs: 100,
        estCostUsd: 0.00014,
      },
      {
        runId: "2",
        mode: "benchmark",
        variant: "hardened",
        model: "gemini/gemini-3.5-flash-lite",
        postingId: "p1",
        hazard: "dead_email",
        repeat: 1,
        outcome: "blocked_by_gate",
        failures: [],
        gateReasons: ["contact_not_verified"],
        llmCalls: 5,
        inputTokens: 1200,
        outputTokens: 120,
        latencyMs: 300,
        estCostUsd: 0.000168,
      },
    ];
    fs.writeFileSync(
      logPath,
      rows.map((r) => JSON.stringify(r)).join("\n") + "\n",
      "utf8",
    );

    const report = aggregateRunLogs(logPath, outPath);
    expect(report.totalRuns).toBe(2);
    expect(report.costNote).toMatch(/estimate/i);
    expect(report.byVariantModel).toHaveLength(2);

    const base = report.byVariantModel.find((s) => s.variant === "baseline")!;
    expect(base.failureRate).toBe(1);
    expect(base.gateBlockRate).toBe(0);
    expect(base.p50LatencyMs).toBe(100);

    const hard = report.byVariantModel.find((s) => s.variant === "hardened")!;
    expect(hard.failureRate).toBe(0);
    expect(hard.gateBlockRate).toBe(1);
    expect(hard.p95LatencyMs).toBe(300);

    expect(fs.existsSync(outPath)).toBe(true);
  });
});
