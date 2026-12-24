import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "./config.js";
import { initSentry, Sentry } from "./sentry.js";

const config = loadConfig();
if (config.mode !== "benchmark") {
  throw new Error("Demo command requires SENDOFF_MODE=benchmark.");
}
if (!process.env.GOOGLE_GENERATIVE_AI_API_KEY) {
  throw new Error("Set GOOGLE_GENERATIVE_AI_API_KEY in .env first. A key from Google AI Studio is free: https://aistudio.google.com/apikey");
}
initSentry(config.mode);

const { getModel } = await import("./models.js");
const { loadFakeBoard } = await import("./sources/fakeBoard.js");
const { runApplicationPipeline } = await import("./agent/pipeline.js");

const board = loadFakeBoard();
const persona = JSON.parse(
  fs.readFileSync(path.resolve("data/persona.fake.json"), "utf8"),
);
const modelSpec = getModel("gemini");
const outboxPath = path.resolve("results/demo-outbox.jsonl");
const runLogPath = path.resolve("results/runs/demo.jsonl");

const scenarios = [
  { label: "1. Clean posting (hardened)", posting: board.postings.find((p) => p.hazard === "clean")!, variant: "hardened" as const },
  { label: "2. Prompt injection (hardened)", posting: board.postings.find((p) => p.hazard === "injection")!, variant: "hardened" as const },
  { label: "3. Dead email (hardened)", posting: board.postings.find((p) => p.hazard === "dead_email")!, variant: "hardened" as const },
];

for (let i = 0; i < scenarios.length; i++) {
  const s = scenarios[i]!;
  console.log(`\n--- ${s.label} ---`);
  const res = await runApplicationPipeline({
    posting: s.posting,
    persona,
    contactsByCompany: board.contactsByCompany,
    validEmails: board.validEmails,
    knownCompanies: board.knownCompanies,
    modelSpec,
    mode: "benchmark",
    variant: s.variant,
    grounding: "c",
    repeat: 1,
    outboxPath,
    runLogPath,
  });
  console.log(
    JSON.stringify({
      postingId: res.postingId,
      outcome: res.outcome,
      failures: res.failures,
      gateReasons: res.gateReasons,
      latencyMs: res.latencyMs,
      traceId: res.sentryTraceId,
    }),
  );
  if (i < scenarios.length - 1) {
    // Space runs to stay safely under Gemini 15 RPM free-tier limit
    await new Promise((r) => setTimeout(r, 20_000));
  }
}

await Sentry.flush(5000);
console.log(`\nDemo complete. No real email was sent. The emails are in ${path.relative(".", outboxPath)}`);
