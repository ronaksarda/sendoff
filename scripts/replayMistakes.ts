// Replays the internship incident once: the old rule read the posts, a person marked half of its mistakes for the model,
// and the repair loop writes a new job reader. The bug was already fixed by hand, so this shows what the loop would have done.
// Usage: SENDOFF_MODE=benchmark npx tsx scripts/replayMistakes.ts [--dry]     (--dry uses no model and saves nothing)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { generateText } from "ai";
import "dotenv/config";
import { OLD_READER } from "../src/bench/mistakeHtml.js";
import { loadConfig } from "../src/config.js";
import { runTool } from "../src/loop/tools.js";
import { getModel } from "../src/models.js";
import { repairReader } from "../src/selfRepair/mistakes.js";
import { RepairStore } from "../src/selfRepair/store.js";
import { originalSource } from "../src/selfRepair/tools.js";
import { initSentry, Sentry } from "../src/sentry.js";

const REPORT = "results/mistakes/report.json";
const config = loadConfig();
const dry = process.argv.includes("--dry");
if (config.mode !== "benchmark") throw new Error("Set SENDOFF_MODE=benchmark. The posts go to the model and to Sentry.");
if (!dry && fs.existsSync(REPORT)) throw new Error(`${REPORT} exists. The replay runs once.`);
if (!dry) initSentry(config.mode);

// Commit ff7afa8, src/sources/hn.ts line 79.
const OLD = OLD_READER;
const labels = JSON.parse(fs.readFileSync("results/mistakes/labels.json", "utf8")) as { internships: string[]; noInternship: string[] };
const posts = (JSON.parse(fs.readFileSync("data/live/replay/posts.json", "utf8")) as Array<{ id: string; post: string }>).sort((a, b) => Number(a.id) - Number(b.id));
const real = new Set(labels.internships);
const labelled = new Set([...labels.internships, ...labels.noInternship]);
if (posts.length !== labelled.size || posts.some((p) => !labelled.has(p.id))) throw new Error("The posts and the labels do not fit together.");
const idOf = new Map(posts.map((p) => [p.post, p.id]));
if (idOf.size !== posts.length) throw new Error("Two posts have the same text.");
/** The store cuts long posts. */
const idOfCut = (cut: string): string => posts.find((p) => p.post.startsWith(cut))!.id;

async function score(code: string) {
  const said = (await runTool(code, posts.map((p) => ({ post: p.post })), {})).flatMap((r, i) => ((r.value as { internship?: boolean } | null)?.internship === true ? [posts[i]!.id] : []));
  return { saidInternship: said.length, found: said.filter((id) => real.has(id)).length, wrong: said.filter((id) => !real.has(id)).length, missed: [...real].filter((id) => !said.includes(id)), postIds: said };
}

const old = await score(OLD);
const wrong = posts.filter((p) => old.postIds.includes(p.id) && !real.has(p.id));
const { model, modelId } = getModel("gemini", "gemini-3.5-flash-lite", 100_000);
let calls = 0;
const started = Date.now();
const result = await repairReader({
  wrong: wrong.map((p) => p.post),
  others: posts.filter((p) => !wrong.includes(p)).map((p) => p.post),
  source: OLD,
  original: OLD,
  model: modelId,
  store: new RepairStore(dry ? fs.mkdtempSync(path.join(os.tmpdir(), "sendoff-replay-")) : "data/live/replay/repairs"),
  // The posts are public, and people are taken out of them.
  recordReasons: true,
  propose: async (prompt) => {
    calls++;
    if (dry) return { text: `VERDICT: broken\nCAUSE: dry\nLESSON: dry\n\`\`\`js\n${originalSource("read_internship")}\n\`\`\``, tokens: prompt.length / 4 };
    const res = await generateText({ model, prompt, maxRetries: 4, experimental_telemetry: { isEnabled: true, functionId: "sendoff-mistake-repair" } });
    return { text: res.text, tokens: res.totalUsage.totalTokens ?? 0 };
  },
});
const seconds = Math.round((Date.now() - started) / 1000);
if (!dry) await Sentry.flush(5000);
const p = result.proposal;
const report = {
  what: "A replay of a bug that was already fixed by hand. The job reader looked for the letters \"intern\".",
  ranAt: new Date().toISOString(),
  model: modelId,
  posts: posts.length,
  labels: "results/mistakes/labels.json, made by an AI model before this run",
  internships: real.size,
  marked: { total: wrong.length, shown: wrong.filter((_, i) => i % 2 === 0).map((x) => x.id), hidden: wrong.filter((_, i) => i % 2 === 1).map((x) => x.id) },
  outcome: p ? "a repair waits for a person" : result.reason,
  cause: p?.cause ?? null,
  lesson: p?.lesson ?? null,
  code: p?.newCode ?? null,
  checks: p?.checks ?? [],
  vote: result.vote ? { ...result.vote.vote, modelCalls: calls, tokens: Math.round(result.vote.tokens), seconds, attempts: result.vote.attempts.map((a) => ({ onHidden: a.onHidden, passed: a.problems.length === 0 })) } : null,
  /** Every other post whose answer changes. The approval page shows them to the person. */
  changedForThePerson: p?.mistakes!.changed.map((c) => ({ id: idOfCut(c.post), was: c.was, now: c.now })) ?? [],
  openForThePerson: p ? { total: p.open.total, examples: p.open.examples.map((e) => idOfCut(e.question)) } : null,
  againstTheLabels: { oldRule: old, ruleFixedByHand: await score(originalSource("read_internship")), repair: p ? await score(p.newCode) : null },
  traceId: p?.findTraceId ?? null,
};
if (!dry) fs.writeFileSync(REPORT, `${JSON.stringify(report, null, 1)}\n`);
console.log(JSON.stringify(report, null, 1));
process.exit(0);
