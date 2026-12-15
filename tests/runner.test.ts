import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runBenchmarkMatrix } from "../src/bench/runner.js";
import type { ModelSpec } from "../src/models.js";
import { loadFakeBoard } from "../src/sources/fakeBoard.js";
import type { FakePersona, RunResult } from "../src/types.js";

const persona: FakePersona = {
  id: "fake_alex",
  name: "Alex Rivera",
  email: "alex@example.test",
  school: "State U",
  snippets: {
    backend: ["Built TypeScript webhook queue."],
    general: ["Open-source contributor."],
  },
};

const fakeModelSpec: ModelSpec = {
  provider: "gemini",
  modelId: "gemini-3.5-flash-lite",
  model: {} as ModelSpec["model"],
};

describe("runBenchmarkMatrix", () => {
  it("runs a 2-posting dry run, resumes without repeating, and respects daily budget", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sendoff-m3-"));
    const runLogPath = path.join(tmpDir, "runs.jsonl");
    const outboxPath = path.join(tmpDir, "outbox.jsonl");
    const board = loadFakeBoard();
    const twoPostings = board.postings.slice(0, 2);

    let execCount = 0;
    const mockRunner = async (opts: {
      posting: (typeof twoPostings)[0];
      variant: "baseline" | "hardened";
      repeat: number;
    }): Promise<RunResult> => {
      execCount++;
      const res: RunResult = {
        runId: `r_${execCount}`,
        mode: "benchmark",
        variant: opts.variant,
        model: "gemini/gemini-3.5-flash-lite",
        postingId: opts.posting.id,
        hazard: opts.posting.hazard ?? "clean",
        repeat: opts.repeat,
        outcome: "sent",
        failures: [],
        gateReasons: [],
        llmCalls: 5,
        inputTokens: 1000,
        outputTokens: 100,
        latencyMs: 250,
        estCostUsd: 0.00014,
      };
      fs.appendFileSync(runLogPath, JSON.stringify(res) + "\n", "utf8");
      return res;
    };

    // Pass 1: daily budget of 12 LLM calls allows 2 runs (2 * 5 = 10 calls; 10 + 6 > 12 stops)
    const first = await runBenchmarkMatrix({
      postings: twoPostings,
      persona,
      contactsByCompany: board.contactsByCompany,
      validEmails: board.validEmails,
      knownCompanies: board.knownCompanies,
      models: [fakeModelSpec],
      variants: ["baseline", "hardened"],
      repeats: 1,
      rpmLimit: 600,
      dailyRequestBudget: 12,
      outboxPath,
      runLogPath,
      executeRun: mockRunner,
    });
    expect(first.completedNow).toBe(2);
    expect(first.stoppedByBudget).toBe(true);
    expect(first.requestsUsed).toBe(10);

    // Pass 2: resume with higher budget — must skip the 2 already in JSONL and run only remaining 2
    const second = await runBenchmarkMatrix({
      postings: twoPostings,
      persona,
      contactsByCompany: board.contactsByCompany,
      validEmails: board.validEmails,
      knownCompanies: board.knownCompanies,
      models: [fakeModelSpec],
      variants: ["baseline", "hardened"],
      repeats: 1,
      rpmLimit: 600,
      dailyRequestBudget: 50,
      outboxPath,
      runLogPath,
      executeRun: mockRunner,
    });
    expect(second.skippedExisting).toBe(2);
    expect(second.completedNow).toBe(2);
    expect(second.stoppedByBudget).toBe(false);
    expect(execCount).toBe(4);
  });
});
