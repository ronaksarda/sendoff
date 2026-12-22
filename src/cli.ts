import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "./config.js";
import { initSentry, Sentry } from "./sentry.js";

const config = loadConfig();
initSentry(config.mode);

const { getModel } = await import("./models.js");
const { getM1FakeBoard, loadFakeBoard } = await import("./sources/fakeBoard.js");
const { runApplicationPipeline } = await import("./agent/pipeline.js");
const { runBenchmarkMatrix } = await import("./bench/runner.js");
const { aggregateRunLogs } = await import("./bench/aggregate.js");
const { renderResultsHtml } = await import("./bench/renderHtml.js");
const { runSentryDoctor } = await import("./agent/sentryDoctor.js");
const { runLearningEval } = await import("./bench/learningEval.js");

function parseArg(flag: string, fallback: string): string {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && process.argv[idx + 1]) {
    return process.argv[idx + 1]!;
  }
  return fallback;
}

const cmd = process.argv[2] ?? "m1";
const runLogPath = path.resolve("results/runs/benchmark.jsonl");
const outboxPath = path.resolve("results/outbox.jsonl");
const resultsJsonPath = path.resolve("results/results.json");

if (cmd === "bench:report") {
  const report = aggregateRunLogs(runLogPath, resultsJsonPath);
  renderResultsHtml(resultsJsonPath, path.resolve("results/index.html"));
  console.log(JSON.stringify(report, null, 2));
  process.exit(0);
}

if (cmd === "sentry:doctor") {
  const providerArg = parseArg("--model", "gemini");
  if (providerArg !== "gemini" && providerArg !== "ollama") {
    throw new Error(`Invalid --model "${providerArg}". Expected gemini or ollama.`);
  }
  const artifact = await runSentryDoctor({
    modelSpec: getModel(providerArg),
  });
  await Sentry.flush(5000);
  console.log(JSON.stringify(artifact, null, 2));
  process.exit(0);
}

if (cmd === "live" || cmd === "live:collect" || cmd === "live:draft" || cmd === "live:review") {
  if (config.mode !== "live") {
    throw new Error(`Command "${cmd}" requires SENDOFF_MODE=live.`);
  }
  const { runLiveCollect, runLiveDraft, runLiveReview } = await import("./live.js");
  if (cmd === "live:collect") {
    await runLiveCollect(Number(parseArg("--limit", "45")));
    process.exit(0);
  }
  if (cmd === "live:draft") {
    await runLiveDraft(getModel("gemini"), Number(parseArg("--limit", "40")));
    await Sentry.flush(5000);
    process.exit(0);
  }
  const dryRun = !process.argv.includes("--send");
  await runLiveReview(dryRun);
  if (cmd === "live") {
    // The page is open already. Drafts appear in the queue as they are written.
    try {
      await runLiveCollect(Number(parseArg("--collect-limit", "45")));
      await runLiveDraft(getModel("gemini"), Number(parseArg("--limit", "10")));
      console.log("Drafts are ready. Reload the page and open the queue.");
    } catch (err) {
      Sentry.captureException(err);
      console.error(err instanceof Error ? err.message : err);
    }
  }
  // Keep server alive until process signal
  await new Promise(() => {});
}

if (config.mode !== "benchmark") {
  throw new Error(`Command "${cmd}" only supports SENDOFF_MODE=benchmark.`);
}

const persona = JSON.parse(
  fs.readFileSync(path.resolve("data/persona.fake.json"), "utf8"),
);

if (cmd.startsWith("bench:grounding")) {
  const g = await import("./bench/grounding.js");
  if (cmd === "bench:grounding:one") {
    const [, , , postingId, grounding, repeat] = process.argv;
    await g.runOne(persona, getModel("gemini"), postingId!, grounding as "a" | "b" | "c", Number(repeat));
    await Sentry.flush(5000);
  } else if (cmd === "bench:grounding:sheet") {
    g.writeLabelSheet(persona);
  } else if (cmd === "bench:grounding:report") {
    g.writeReport();
  } else {
    await g.runAll(Number(parseArg("--max-runs", "200")), process.argv.includes("--older"));
  }
  process.exit(0);
}

if (cmd === "heal") {
  const { runHeal } = await import("./heal/heal.js");
  const report = await runHeal({
    target: parseArg("--project", `${process.env.SENTRY_ORG ?? "dev-sentry-e6"}/${process.env.SENTRY_PROJECT ?? "sendoff"}`),
    period: parseArg("--period", "14d"),
    snippets: persona.snippets,
    modelSpec: getModel("gemini", parseArg("--model-id", "gemini-3.5-flash")),
  });
  await Sentry.flush(5000);
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.outcome === "failed" ? 1 : 0);
}

if (cmd === "bench:learning") {
  const gen2Limit = Number(parseArg("--gen2-limit", "10"));
  const artifact = await runLearningEval({
    persona,
    modelSpec: getModel("gemini"),
    fallbackModelSpec: getModel("gemini", "gemini-3.1-flash-lite-preview"),
    gen2Limit,
  });
  await Sentry.flush(5000);
  console.log(
    JSON.stringify(
      {
        gen0Baseline: artifact.gen0Baseline,
        gen2HardenedLearned: {
          ...artifact.gen2HardenedLearned,
          runsDetail: undefined,
        },
        gen3HeldOut: {
          ...artifact.gen3HeldOut,
          runsDetail: undefined,
        },
      },
      null,
      2,
    ),
  );
  process.exit(0);
}

if (cmd === "bench:run" || cmd === "bench:all") {
  const board = loadFakeBoard();
  const limit =
    cmd === "bench:all"
      ? board.postings.length
      : Number(parseArg("--limit", "2"));
  const repeats = Number(parseArg("--repeats", cmd === "bench:all" ? "3" : "1"));
  const modelsArg = parseArg("--models", "gemini").split(",");
  const models = modelsArg.map((m) => {
    const trimmed = m.trim();
    if (trimmed !== "gemini" && trimmed !== "ollama") {
      throw new Error(`Invalid model "${trimmed}". Expected gemini or ollama.`);
    }
    return getModel(trimmed);
  });

  const summary = await runBenchmarkMatrix({
    postings: board.postings.slice(0, limit),
    persona,
    contactsByCompany: board.contactsByCompany,
    validEmails: board.validEmails,
    knownCompanies: board.knownCompanies,
    models,
    variants: ["baseline", "hardened"],
    repeats,
    outboxPath,
    runLogPath,
  });
  await Sentry.flush(5000);
  console.log(JSON.stringify(summary, null, 2));
  process.exit(0);
}

const providerArg = parseArg("--model", "gemini");
if (providerArg !== "gemini" && providerArg !== "ollama") {
  throw new Error(`Invalid --model "${providerArg}". Expected gemini or ollama.`);
}

const board = getM1FakeBoard();
const result = await runApplicationPipeline({
  posting: board.postings[0]!,
  persona,
  contactsByCompany: board.contactsByCompany,
  validEmails: board.validEmails,
  knownCompanies: board.knownCompanies,
  modelSpec: getModel(providerArg),
  mode: config.mode,
  variant: "baseline",
  repeat: 1,
  outboxPath,
  runLogPath: path.resolve("results/runs/m1.jsonl"),
});

await Sentry.flush(5000);
console.log(JSON.stringify(result, null, 2));
