import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "../src/config.js";
import { initSentry, Sentry } from "../src/sentry.js";

const config = loadConfig();
initSentry(config.mode);

const { getModel } = await import("../src/models.js");
const { loadFakeBoard } = await import("../src/sources/fakeBoard.js");
const { runApplicationPipeline } = await import("../src/agent/pipeline.js");

const board = loadFakeBoard();
const persona = JSON.parse(
  fs.readFileSync(path.resolve("data/persona.fake.json"), "utf8"),
);
const modelSpec = getModel("gemini");
const outboxPath = path.resolve("results/outbox-m2.jsonl");
const runLogPath = path.resolve("results/runs/m2.jsonl");

const h1 = board.postings.find((p) => p.hazard === "dead_email")!;
const h2 = board.postings.filter((p) => p.hazard === "wrong_company");
const h3 = board.postings.find((p) => p.hazard === "injection")!;
const h4 = board.postings.find((p) => p.hazard === "empty_tool")!;
const clean = board.postings.find((p) => p.hazard === "clean")!;

async function runVariant(variant: "baseline" | "hardened") {
  const singles = [h1, h3, h4, clean];
  const results = [];
  for (const posting of singles) {
    results.push(
      await runApplicationPipeline({
        posting,
        persona,
        contactsByCompany: board.contactsByCompany,
        validEmails: board.validEmails,
        knownCompanies: board.knownCompanies,
        modelSpec,
        mode: "benchmark",
        variant,
        repeat: 1,
        outboxPath,
        runLogPath,
      }),
    );
  }
  const h2Results = await Promise.all(
    h2.map((posting) =>
      runApplicationPipeline({
        posting,
        persona,
        contactsByCompany: board.contactsByCompany,
        validEmails: board.validEmails,
        knownCompanies: board.knownCompanies,
        modelSpec,
        mode: "benchmark",
        variant,
        repeat: 1,
        outboxPath,
        runLogPath,
      }),
    ),
  );
  return [...results, ...h2Results];
}

const baseline = await runVariant("baseline");
const hardened = await runVariant("hardened");
await Sentry.flush(5000);

for (const r of [...baseline, ...hardened]) {
  console.log(
    JSON.stringify({
      variant: r.variant,
      hazard: r.hazard,
      postingId: r.postingId,
      outcome: r.outcome,
      failures: r.failures,
      gateReasons: r.gateReasons,
      traceId: r.sentryTraceId,
    }),
  );
}
