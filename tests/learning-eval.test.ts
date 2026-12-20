import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertDisjointBoards,
  loadHeldoutBoard,
  runLearningEval,
} from "../src/bench/learningEval.js";
import type { ModelSpec } from "../src/models.js";
import { loadFakeBoard } from "../src/sources/fakeBoard.js";
import type { FakePersona } from "../src/types.js";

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

const fakeModelSpec = {
  provider: "gemini",
  modelId: "gemini-3.5-flash-lite",
  model: {} as ModelSpec["model"],
} satisfies ModelSpec;

describe("learningEval (Gen 0 -> Gen 1 -> Gen 2 -> Held-Out)", () => {
  it("loads a 20-posting held-out board completely disjoint from board.json", () => {
    const train = loadFakeBoard();
    const heldout = loadHeldoutBoard();
    expect(heldout.postings).toHaveLength(20);
    expect(() => assertDisjointBoards(train.postings, heldout.postings)).not.toThrow();

    const trainIds = new Set(train.postings.map((p) => p.id));
    const idOverlap = heldout.postings.filter((p) => trainIds.has(p.id)).map((p) => p.id);
    expect(idOverlap).toEqual([]);

    const trainCompanies = new Set(train.postings.map((p) => p.company.trim().toLowerCase()));
    const companyOverlap = heldout.postings
      .filter((p) => trainCompanies.has(p.company.trim().toLowerCase()))
      .map((p) => p.company);
    expect(companyOverlap).toEqual([]);
  });

  it("rejects overlapping posting IDs between training and held-out boards", () => {
    const train = loadFakeBoard();
    expect(() => assertDisjointBoards(train.postings, [train.postings[0]!])).toThrow(
      /overlap/i,
    );
  });

  it("runs Gen 2 and Gen 3 held-out stages and writes honest learning-eval.json", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sendoff-learn-"));
    const outPath = path.join(tmpDir, "learning-eval.json");
    const runLogPath = path.join(tmpDir, "runs.jsonl");
    const outboxPath = path.join(tmpDir, "outbox.jsonl");

    const artifact = await runLearningEval({
      persona,
      modelSpec: fakeModelSpec,
      outPath,
      runLogPath,
      outboxPath,
      benchmarkLogPath: path.resolve("results/runs/benchmark.jsonl"),
      learnedRulesPath: path.resolve("results/learned-rules.json"),
      throttleMs: 0,
      gen2Limit: 3,
      heldoutLimit: 3,
      generateFn: async ({ tools, prompt }) => {
        const companyMatch = prompt.match(/at ([^)]+)\)\./);
        const company = companyMatch?.[1] ?? "Acme Cloud";
        const found = (await tools.find_contact.execute!(
          { company },
          { toolCallId: "t1", messages: [] },
        )) as { contacts?: Array<{ email: string }> };
        const email = found.contacts?.[0]?.email;
        if (!email) {
          return { steps: [{}], totalUsage: { inputTokens: 100, outputTokens: 20 } };
        }
        await tools.verify_email.execute!(
          { email },
          { toolCallId: "t2", messages: [] },
        );
        await tools.get_resume_snippets.execute!(
          { topic: "backend" },
          { toolCallId: "t3", messages: [] },
        );
        await tools.submit_draft.execute!(
          {
            to: email,
            subject: `SWE Intern - ${company}`,
            body: `Hi ${company} team, Built TypeScript webhook queue.`,
          },
          { toolCallId: "t4", messages: [] },
        );
        return { steps: [{}, {}, {}], totalUsage: { inputTokens: 200, outputTokens: 60 } };
      },
    });

    expect(fs.existsSync(outPath)).toBe(true);
    expect(artifact.gen0Baseline.runs).toBeGreaterThan(0);
    expect(artifact.gen2HardenedLearned.runs).toBe(3);
    expect(artifact.gen3HeldOut.runs).toBe(3);
    expect(artifact.gen3HeldOut.disjointFromTrain).toBe(true);
    expect(artifact.gen2HardenedLearned.failureRate).toBe(0);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
