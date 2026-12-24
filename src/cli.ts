import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "./config.js";
import { initSentry, Sentry } from "./sentry.js";
import type { BoardRun } from "./selfRepair/checkup.js";
import type { FakePersona } from "./types.js";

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

if (cmd === "checkup") {
  // Live mode only reads the marks. Repairs are written and tried with the fictional student.
  const student = config.mode === "benchmark" ? (JSON.parse(fs.readFileSync(path.resolve("data/persona.fake.json"), "utf8")) as FakePersona) : null;
  const { checkup, runBoard, waitForPulses } = await import("./selfRepair/checkup.js");
  const agent = getModel("gemini", parseArg("--agent-model", "gemini-3.5-flash-lite"), 60_000);
  const project = parseArg("--project", `${process.env.SENTRY_ORG ?? "dev-sentry-e6"}/${process.env.SENTRY_PROJECT ?? "sendoff"}`);
  let since = parseArg("--since", "");
  if (process.argv.includes("--with-runs")) {
    if (!student) throw new Error("--with-runs needs SENDOFF_MODE=benchmark.");
    since = new Date().toISOString().slice(0, 19);
    fs.mkdirSync("results/selfrepair", { recursive: true });
    const before = await runBoard({ persona: student, modelSpec: agent, label: "before" });
    fs.writeFileSync("results/selfrepair/before.json", `${JSON.stringify(before, null, 1)}\n`);
    await waitForPulses(project, `pulse.version:"a" environment:benchmark timestamp:>=${since}`);
  }
  // With --since, the runs from the last --with-runs are the ones to compare with.
  const baseline = since && student && fs.existsSync("results/selfrepair/before.json") ? (JSON.parse(fs.readFileSync("results/selfrepair/before.json", "utf8")) as BoardRun) : undefined;
  const result = await checkup({
    ...(baseline ? { baseline } : {}),
    target: project,
    mode: config.mode,
    // Live mode uses version C of the agent.
    version: parseArg("--version", config.mode === "live" ? "c" : "a"),
    ...(since ? { since } : {}),
    persona: student,
    healer: getModel("gemini", parseArg("--model-id", "gemini-3.5-flash-lite"), 100_000),
    agent,
    memoryFile: "results/loop/memory.json",
  });
  if (result.trialRun) fs.writeFileSync("results/selfrepair/trial.json", `${JSON.stringify(result.trialRun, null, 1)}\n`);
  await Sentry.flush(5000);
  for (const t of result.health.tools) console.log(`${t.verdict.padEnd(16)} ${t.tool}: ${t.note}`);
  if (result.health.tools.length === 0) console.log("No pulses found for this version and time.");
  for (const reason of result.gaveUp ?? []) console.log(`Refused a repair: ${reason.slice(0, 200)}`);
  console.log(result.proposal ? `A repair of ${result.proposal.tool} waits for you. Run: npm run checkup:review` : "No repair is waiting from this checkup.");
  process.exit(0);
}

if (cmd === "checkup:review") {
  const { randomBytes } = await import("node:crypto");
  const { RepairStore } = await import("./selfRepair/store.js");
  const { startHealthServer } = await import("./selfRepair/view.js");
  const port = Number(parseArg("--port", "4322"));
  await startHealthServer({ store: new RepairStore(), port, token: randomBytes(24).toString("hex") });
  console.log(`Open http://127.0.0.1:${port}`);
  await new Promise(() => undefined);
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

if (cmd === "repair") {
  if (config.mode !== "benchmark") throw new Error("The repair command runs only with SENDOFF_MODE=benchmark, because it sends the calls and the data to the model.");
  if (Number(process.versions.node.split(".")[0]) < 25) throw new Error("npm run repair needs Node 25 or later, because it runs model-written code without network access.");
  const { generateText } = await import("ai");
  const { repairFile } = await import("./loop/repairFile.js");
  const { fetchRows } = await import("./loop/flatline.js");
  const [tool, source, callsFile, project] = ["--tool", "--source", "--calls", "--project"].map((f) => parseArg(f, ""));
  if (!tool || !source || (!callsFile && !project)) {
    throw new Error("Usage: npm run repair -- --tool <name> --source <tool.js> (--calls <calls.json> | --project <org>/<project>) [--data <data.json>] [--about <what the tool should do>] [--period 14d]");
  }
  const parsed = callsFile ? (JSON.parse(fs.readFileSync(callsFile, "utf8")) as unknown[] | { data: unknown[] }) : await fetchRows(project!, parseArg("--period", "14d"), [tool]);
  const spec = getModel("gemini", parseArg("--model-id", "gemini-3.5-flash-lite"), 100_000);
  const result = await repairFile({
    tool,
    source,
    data: parseArg("--data", "") || null,
    description: parseArg("--about", `The tool ${tool}`),
    rows: Array.isArray(parsed) ? parsed : parsed.data,
    memoryFile: "results/loop/memory.json",
    propose: async (prompt) => {
      const res = await generateText({ model: spec.model, prompt, maxRetries: 4, experimental_telemetry: { isEnabled: true, functionId: "repair" } });
      return { text: res.text, tokens: res.totalUsage.totalTokens ?? 0 };
    },
  });
  await Sentry.flush(5000);
  console.log(`${tool}: ${result.flat.sameAnswer} of ${result.flat.inputs} different inputs got the same answer.`);
  if (!result.repair) console.log(result.flat.inputs < 8 ? "That is too few inputs to judge." : "The tool is not flat, so there is nothing to repair.");
  else console.log(`Result: ${result.repair.outcome}\nCause: ${result.repair.cause}\n${result.proposal ? `Proposal: ${result.proposal}` : `Last problem: ${result.repair.attempts.at(-1)?.problems[0] ?? "none"}`}`);
  process.exit(result.repair?.outcome === "gave_up" ? 1 : 0);
}

if (cmd === "loop") {
  // The loop records tool data in Sentry, so it must never run next to real data.
  if (config.mode !== "benchmark") throw new Error("The loop runs only with SENDOFF_MODE=benchmark.");
  const { runLoop } = await import("./loop/loop.js");
  const file = parseArg("--set", "data/loop/dev.json");
  const memory = !process.argv.includes("--no-memory");
  await runLoop({
    file,
    target: parseArg("--project", `${process.env.SENTRY_ORG ?? "dev-sentry-e6"}/${process.env.SENTRY_PROJECT ?? "sendoff"}`),
    agent: getModel("gemini", parseArg("--agent-model", "gemini-3.1-flash-lite-preview"), 60_000),
    healer: getModel("gemini", parseArg("--model-id", "gemini-3.5-flash-lite"), 100_000),
    memoryFile: memory ? parseArg("--memory", "results/loop/memory.json") : null,
    outFile: parseArg("--out", `results/loop/${path.basename(file, ".json")}${memory ? "" : "-no-memory"}.json`),
  });
  process.exit(0);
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
