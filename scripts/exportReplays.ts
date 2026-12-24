/**
 * Exports recorded traces from Sentry for the public page, so readers need no login.
 * Usage: npx tsx scripts/exportReplays.ts <before-trace> <after-trace|-> <scam-trace> [mistake-trace]
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import type { MistakeExample } from "../src/bench/mistakeHtml.js";
import type { Replay } from "../src/bench/renderHtml.js";
import type { Posting } from "../src/types.js";

interface Span {
  description: string;
  op: string;
  start_timestamp: number;
  duration: number;
  children?: Span[];
  data?: Record<string, string>;
  additional_attributes?: Record<string, unknown>;
}

const OUT = "results/evidence/replays.json";
const postings = ["heldout-board", "board"].flatMap(
  (b) => (JSON.parse(fs.readFileSync(`data/postings.fake/${b}.json`, "utf8")) as { postings: Posting[] }).postings,
);
const emails = ["results/outbox-learning.jsonl", "results/outbox-grounding-older.jsonl"]
  .filter((f) => fs.existsSync(f))
  .flatMap((f) => fs.readFileSync(f, "utf8").trim().split(/\r?\n/))
  .map((l) => JSON.parse(l) as { runId: string; body: string });

const example = JSON.parse(fs.readFileSync("results/mistakes/example.json", "utf8")) as MistakeExample;

const TEXT = {
  mistake: {
    title: "A mistake, marked by a person after the run",
    note: "Every step reports success, and every sentence about the student is true. The first step was wrong: the post offers no internship. The press on the button is the last span of the same trace.",
  },
  before: {
    title: "Before: every span is green and the email is false",
    note: "The agent asked for a topic the tool did not know. The tool returned one generic fact and said nothing. The missing skill came from the job ad.",
    falseText: "helping streamline local repo workflows and AST transforms",
  },
  after: {
    title: "After: the same posting with version C",
    note: "The tool returns every fact. The model picks fact ids, and code inserts the text.",
  },
  scam: {
    title: "A scam posting, stopped before any model call",
    note: "Plain code finds the scam wording first, so the run uses no tokens.",
  },
};

const ids = process.argv.slice(2);
const replays: Replay[] = (["before", "after", "scam", "mistake"] as const).flatMap((id, i) => {
  const traceId = ids[i];
  if (!traceId || traceId === "-") return [];
  if (!/^[0-9a-f]{32}$/.test(traceId)) throw new Error(`Bad trace id: ${traceId}`);
  const trace = JSON.parse(
    execFileSync("sentry", ["trace", "view", traceId, "--json"], { encoding: "utf8", maxBuffer: 5e7, stdio: ["ignore", "pipe", "ignore"] }),
  ) as { startTimestamp: number; spans: Span[] };
  const spans: Replay["spans"] = [];
  let root: Record<string, unknown> = {};
  const walk = (s: Span, depth: number): void => {
    const a: Record<string, unknown> = { ...s.data, ...s.additional_attributes };
    if (s.description === "sendoff.run") root = a;
    const isLookup = a["gen_ai.tool.name"] === "get_resume_snippets";
    const result = isLookup
      ? (JSON.parse(String(a["gen_ai.tool.call.result"])) as { output: { snippets: unknown[] } }).output.snippets
      : null;
    if (s.op.startsWith("http")) return; // The model call span above it shows the same time.
    spans.push({
      name: s.description || s.op,
      depth,
      startMs: Math.round((s.start_timestamp - trace.startTimestamp) * 1000),
      ms: s.duration,
      ...(s.description === "sendoff.read_internship" ? { detail: `Input: ${example.post}  Output: internship` } : {}),
      ...(result
        ? { detail: `Input: ${String(a["gen_ai.tool.call.arguments"])}  Output: ${result.length} of 4 facts. ${JSON.stringify(result)}` }
        : {}),
    });
    (s.children ?? []).forEach((c) => walk(c, depth + 1));
  };
  trace.spans.forEach((s) => walk(s, 0));
  const email = id === "mistake" ? example.email.body : emails.find((e) => e.runId === root["run_id"])?.body;
  return [
    {
      id,
      ...TEXT[id],
      posting: id === "mistake" ? example.post : (postings.find((p) => p.id === root["posting_id"])?.text ?? ""),
      traceId,
      startedAt: new Date(trace.startTimestamp * 1000).toISOString(),
      outcome: String(root["sendoff.outcome"] ?? ""),
      spans,
      ...(email ? { email } : {}),
    },
  ];
});
const before = replays.find((r) => r.id === "before");
if (before && !before.email?.includes(before.falseText ?? "")) throw new Error("The highlighted text is not in the email.");
fs.writeFileSync(OUT, JSON.stringify(replays, null, 1) + "\n", "utf8");
console.log(replays.map((r) => `${r.id}: ${r.spans.length} spans, ${r.outcome}`).join("\n"));
