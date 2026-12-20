import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { renderResultsHtml } from "../src/bench/renderHtml.js";
import { GAUNTLET_PRESETS } from "../src/gauntlet.js";

describe("renderResultsHtml", () => {
  it("renders all 3 tabs, 6 gauntlet presets, real Gen 0-3 numbers, Sentry trace links, and zero secrets", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sendoff-html-test-"));
    const outPath = path.join(tmpDir, "index.html");
    const resultsPath = path.resolve("results/results.json");
    const learningEval = JSON.parse(
      fs.readFileSync(path.resolve("results/learning-eval.json"), "utf8"),
    ) as {
      gen0Baseline: { runs: number; failureRate: number; avgOutputTokens: number; p50LatencyMs: number };
      gen1Doctor: {
        source: string;
        issuesAnalyzed: number;
        generation: number;
        diagnoses: Array<{ evidenceTraceIds: string[] }>;
      };
      gen2HardenedLearned: { runs: number; failureRate: number; avgOutputTokens: number; p50LatencyMs: number };
      gen3HeldOut: { runs: number; failureRate: number; avgOutputTokens: number; p50LatencyMs: number };
      beforeAfterCases: Array<{ beforeTraceId: string; afterTraceId: string }>;
    };

    renderResultsHtml(resultsPath, outPath);
    const html = fs.readFileSync(outPath, "utf8");

    // 3 accessible tabs
    expect(html).toContain('role="tablist"');
    expect(html).toContain('id="tab-try"');
    expect(html).toContain('id="tab-results"');
    expect(html).toContain('id="tab-how"');
    expect(html).toContain("Try It");
    expect(html).toContain("Results");
    expect(html).toContain("How It Works");

    // All 6 gauntlet preset IDs present
    for (const preset of GAUNTLET_PRESETS) {
      expect(html).toContain(`data-preset-id="${preset.id}"`);
    }
    expect(GAUNTLET_PRESETS).toHaveLength(6);

    // Real Gen 0 / Gen 1 / Gen 2 / Gen 3 numbers
    const baseFailPct = `${(learningEval.gen0Baseline.failureRate * 100).toFixed(1)}%`;
    const heldOutFailPct = `${(learningEval.gen3HeldOut.failureRate * 100).toFixed(1)}%`;
    const outTokSavedPct = Math.round(
      (1 - learningEval.gen3HeldOut.avgOutputTokens / learningEval.gen0Baseline.avgOutputTokens) *
        100,
    );
    const baseP50Sec = `${(learningEval.gen0Baseline.p50LatencyMs / 1000).toFixed(1)}s`;
    const heldOutP50Sec = `${(learningEval.gen3HeldOut.p50LatencyMs / 1000).toFixed(1)}s`;

    expect(html).toContain(baseFailPct);
    expect(html).toContain(heldOutFailPct);
    expect(html).toContain(`-${outTokSavedPct}%`);
    expect(html).toContain(baseP50Sec);
    expect(html).toContain(heldOutP50Sec);
    const heldOutPass = learningEval.gen3HeldOut.runs - learningEval.gen3HeldOut.failures;
    expect(html).toContain(`${heldOutPass}/${learningEval.gen3HeldOut.runs}`);
    const learnedRules = JSON.parse(
      fs.readFileSync(path.resolve("results/learned-rules.json"), "utf8"),
    ) as typeof learningEval.gen1Doctor & {
      telemetrySummary?: { spansScanned: number };
    };

    expect(html).toContain(learnedRules.source);
    expect(html).toContain(`Issues analyzed: ${learnedRules.issuesAnalyzed}`);
    expect(html).toContain(`Generation ${learnedRules.generation}`);
    if (learnedRules.telemetrySummary) {
      expect(html).toContain(`Spans scanned: ${learnedRules.telemetrySummary.spansScanned}`);
    }
    expect(html).toContain(String(learningEval.gen2HardenedLearned.avgOutputTokens));
    expect(html).toContain(String(learningEval.gen3HeldOut.avgOutputTokens));

    // Real evidenceTraceIds linked to sentry.io
    for (const diag of learnedRules.diagnoses) {
      for (const traceId of diag.evidenceTraceIds) {
        expect(html).toContain(`sentry.io`);
        expect(html).toContain(traceId);
      }
    }

    // Before/After trace IDs linked
    for (const row of learningEval.beforeAfterCases) {
      expect(html).toContain(row.beforeTraceId);
      expect(html).toContain(row.afterTraceId);
    }

    // Zero external CDN script/stylesheet dependencies
    expect(html).not.toMatch(/<script[^>]+src=["']https?:/i);
    expect(html).not.toMatch(/<link[^>]+href=["']https?:/i);

    // Zero leaked secrets / API keys / private resume markers
    expect(html).not.toMatch(/AIza[0-9A-Za-z_-]{20,}/);
    expect(html).not.toMatch(/sntrys_[0-9A-Za-z_-]{10,}/);
    expect(html).not.toMatch(/sntryu_[0-9A-Za-z_-]{10,}/);
    expect(html).not.toMatch(/sk-[0-9A-Za-z]{20,}/);
    expect(html).not.toMatch(/data\/resume\.(pdf|txt|json)/i);
    expect(html).not.toMatch(/SENDOFF_MODE=live/i);
  });
});
