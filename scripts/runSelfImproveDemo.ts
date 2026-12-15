import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "../src/config.js";
import { initSentry, Sentry } from "../src/sentry.js";

const config = loadConfig();
if (config.mode !== "benchmark") {
  throw new Error("Self-improve demo uses fake persona and requires SENDOFF_MODE=benchmark.");
}
initSentry(config.mode);

const { getModel } = await import("../src/models.js");
const { loadFakeBoard } = await import("../src/sources/fakeBoard.js");
const { runApplicationPipeline } = await import("../src/agent/pipeline.js");
const { deriveEditRule } = await import("../src/agent/selfImprove.js");

const board = loadFakeBoard();
const persona = JSON.parse(fs.readFileSync(path.resolve("data/persona.fake.json"), "utf8"));
const modelSpec = getModel("gemini");
const clean1 = board.postings.find((p) => p.id === "c_clean_1")!;
const clean2 = board.postings.find((p) => p.id === "c_clean_2")!;
const outboxPath = path.resolve("results/outbox-self-improve.jsonl");
const runLogPath = path.resolve("results/runs/self-improve.jsonl");

// Gen 1: no learned rules
const gen1 = await runApplicationPipeline({
  posting: clean1,
  persona,
  contactsByCompany: board.contactsByCompany,
  validEmails: board.validEmails,
  knownCompanies: board.knownCompanies,
  modelSpec,
  mode: "benchmark",
  variant: "hardened",
  repeat: 1,
  outboxPath,
  runLogPath,
  learnedRules: [],
});

// Simulated human edit feedback: shortened draft to ultra-concise <45 words
const derived = deriveEditRule({
  originalSubject: "Software Engineering Intern Application",
  originalBody:
    "Hi Acme Cloud team, I am writing to express my strong interest in the Software Engineering Intern position. " +
    "I noticed your EdgeKV v2 launch and I built a TypeScript webhook queue with SQLite persistence and reduced P95 latency by 38%.",
  editedSubject: "SWE Intern — EdgeKV v2",
  editedBody: "Saw EdgeKV v2 (4ms P99). Built TypeScript webhook queue with SQLite + 38% P95 cut. Open to chat?",
});

const learnedRules = [
  {
    id: 1,
    signal: "human_edit" as const,
    ruleText: derived ?? "Keep email under 45 words and skip greeting fluff.",
    sourceCompany: clean1.company,
    createdAt: new Date().toISOString(),
  },
];

// Wait 20s to stay under Gemini 15 RPM free-tier limit
await new Promise((r) => setTimeout(r, 20_000));

// Gen 2: runs with learned rule injected + sendoff.self_improve span
const gen2 = await runApplicationPipeline({
  posting: clean2,
  persona,
  contactsByCompany: board.contactsByCompany,
  validEmails: board.validEmails,
  knownCompanies: board.knownCompanies,
  modelSpec,
  mode: "benchmark",
  variant: "hardened",
  repeat: 1,
  outboxPath,
  runLogPath,
  learnedRules,
});

await Sentry.flush(5000);

const summary = {
  generatedAt: new Date().toISOString(),
  ruleLearned: learnedRules[0]!.ruleText,
  gen1: {
    runId: gen1.runId,
    postingId: gen1.postingId,
    outcome: gen1.outcome,
    llmCalls: gen1.llmCalls,
    inputTokens: gen1.inputTokens,
    outputTokens: gen1.outputTokens,
    latencyMs: gen1.latencyMs,
    traceId: gen1.sentryTraceId,
  },
  gen2: {
    runId: gen2.runId,
    postingId: gen2.postingId,
    outcome: gen2.outcome,
    llmCalls: gen2.llmCalls,
    inputTokens: gen2.inputTokens,
    outputTokens: gen2.outputTokens,
    latencyMs: gen2.latencyMs,
    traceId: gen2.sentryTraceId,
  },
};

fs.writeFileSync(
  path.resolve("results/self-improve.json"),
  JSON.stringify(summary, null, 2) + "\n",
  "utf8",
);
console.log(JSON.stringify(summary, null, 2));
