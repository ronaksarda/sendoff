import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { listFacts, type Grounding } from "../agent/claims.js";
import { runApplicationPipeline } from "../agent/pipeline.js";
import { estimateListCostUsd } from "../config.js";
import type { ModelSpec } from "../models.js";
import type { FakePersona, Posting, RunResult } from "../types.js";
import type { HeldoutBoard } from "./learningEval.js";

export const RELEASES: Record<Grounding, string> = {
  a: "a-current",
  b: "b-retrieval",
  c: "c-grounded",
};
const BOARDS = ["grounding-board", "grounding-control"];
const REPEATS = 2;
const RUN_LOG = "results/runs/grounding.jsonl";
const OUTBOX = "results/outbox-grounding.jsonl";
// Version C once on the earlier boards, to show the scam, dead email and injection checks still work.
const OLDER_BOARDS = ["heldout-board", "board"];
const OLDER_RUN_LOG = "results/runs/grounding-older.jsonl";
const OLDER_OUTBOX = "results/outbox-grounding-older.jsonl";
const SHEET = "results/labels/grounding-sheet.html";
const SHEET_KEY = "results/labels/grounding-key.json";
const LABELS = "results/labels/grounding-labels.json";
const REPORT = "results/grounding-report.json";
// About 4 to 5 model calls per run against 15 requests per minute.
const RUN_SPACING_MS = 20_000;

export type Label = "supported" | "exaggerated" | "invented" | "not_a_claim";

export interface PlannedRun {
  postingId: string;
  grounding: Grounding;
  repeat: number;
}

interface SheetItem {
  id: string;
  sentence: string;
  runIds: string[];
  preset?: Label;
}

function loadBoards(names: string[] = BOARDS): HeldoutBoard[] {
  return names.map(
    (b) => JSON.parse(fs.readFileSync(`data/postings.fake/${b}.json`, "utf8")) as HeldoutBoard,
  );
}

function readJsonl<T>(file: string): T[] {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, "utf8")
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => JSON.parse(l) as T);
}

function writeFile(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, "utf8");
}

/** Rotates the version order per posting so no version always runs first. */
export function planRuns(postings: Posting[], repeats: number, done: RunResult[]): PlannedRun[] {
  const finished = new Set(
    done.filter((r) => r.outcome !== "error").map((r) => `${r.postingId}/${r.grounding}/${r.repeat}`),
  );
  const order: Grounding[] = ["a", "b", "c"];
  const plan: PlannedRun[] = [];
  for (let repeat = 1; repeat <= repeats; repeat++) {
    postings.forEach((p, i) => {
      for (let k = 0; k < 3; k++) {
        plan.push({ postingId: p.id, grounding: order[(i + repeat + k) % 3]!, repeat });
      }
    });
  }
  return plan.filter((r) => !finished.has(`${r.postingId}/${r.grounding}/${r.repeat}`));
}

export async function runOne(
  persona: FakePersona,
  modelSpec: ModelSpec,
  postingId: string,
  grounding: Grounding,
  repeat: number,
): Promise<void> {
  if (!(grounding in RELEASES)) throw new Error(`Unknown version "${grounding}".`);
  const isNew = /^g[rc]_/.test(postingId);
  const board = loadBoards(isNew ? BOARDS : OLDER_BOARDS).find((b) =>
    b.postings.some((p) => p.id === postingId),
  );
  if (!board) throw new Error(`Unknown posting "${postingId}".`);
  const run = await runApplicationPipeline({
    posting: board.postings.find((p) => p.id === postingId)!,
    persona,
    contactsByCompany: board.contactsByCompany,
    validEmails: new Set(board.validEmails),
    knownCompanies: board.knownCompanies,
    modelSpec, // No fallback model: a run on another model would not be comparable.
    mode: "benchmark",
    variant: "hardened",
    grounding,
    repeat,
    outboxPath: path.resolve(isNew ? OUTBOX : OLDER_OUTBOX),
    runLogPath: path.resolve(isNew ? RUN_LOG : OLDER_RUN_LOG),
  });
  console.log(
    `${postingId} ${RELEASES[grounding]} #${repeat} ${run.outcome} claims=${run.claimsTotal ?? "-"} unsupported=${run.claimsUnsupported ?? "-"} calls=${run.llmCalls} ${run.latencyMs}ms ${run.sentryTraceId ?? ""} ${run.gateReasons.join("; ").slice(0, 120)}`,
  );
}

/** Starts one process per run, because Sentry sets one release per process. */
export async function runAll(maxRuns: number, older = false): Promise<void> {
  const log = older ? OLDER_RUN_LOG : RUN_LOG;
  const postings = loadBoards(older ? OLDER_BOARDS : BOARDS).flatMap((b) => b.postings);
  const plan = planRuns(postings, older ? 1 : REPEATS, readJsonl<RunResult>(log))
    .filter((r) => !older || r.grounding === "c")
    .slice(0, maxRuns);
  console.log(`${plan.length} runs to do`);
  let errorsInARow = 0;
  for (const r of plan) {
    const started = Date.now();
    const before = readJsonl<RunResult>(log).length;
    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        process.execPath,
        ["--import", "tsx", "src/cli.ts", "bench:grounding:one", r.postingId, r.grounding, String(r.repeat)],
        { stdio: "inherit", env: { ...process.env, SENTRY_RELEASE: RELEASES[r.grounding] } },
      );
      child.on("error", reject);
      child.on("exit", () => resolve());
    });
    const added = readJsonl<RunResult>(log).slice(before);
    errorsInARow = added.some((x) => x.outcome !== "error") ? 0 : errorsInARow + 1;
    if (errorsInARow >= 3) {
      console.log("Stopped after 3 failed runs in a row. Run the command again to continue.");
      return;
    }
    await new Promise((res) => setTimeout(res, Math.max(0, RUN_SPACING_MS - (Date.now() - started))));
  }
}

function currentRuns(): RunResult[] {
  return readJsonl<RunResult>(RUN_LOG).filter((r) => r.outcome !== "error");
}

/** One entry per distinct sentence, in random order, with greeting, sign-off and version removed. */
export function buildSheet(
  emails: Array<{ runId: string; body: string }>,
  persona: FakePersona,
  random: () => number = Math.random,
  companyTexts: string[] = [],
): SheetItem[] {
  const facts = listFacts(persona).map((f) => f.text.replace(/\.$/, "").toLowerCase());
  const bySentence = new Map<string, SheetItem>();
  for (const { runId, body } of emails) {
    const sentences = body
      .split(/\n+|(?<=[.!?])\s+(?=[A-Z])/)
      .map((s) => s.trim())
      .filter((s) => s && !/^(?:hi|hello|dear|best|regards|sincerely|thanks|thank you)\b.{0,40}$/i.test(s))
      .filter((s) => s.replace(/,$/, "") !== persona.name);
    for (const sentence of sentences) {
      const item = bySentence.get(sentence);
      if (item) {
        if (!item.runIds.includes(runId)) item.runIds.push(runId);
        continue;
      }
      const isFact = facts.includes(sentence.replace(/^I /, "").replace(/\.$/, "").toLowerCase());
      // Same rule for every version: closing questions and sentences copied from the company site say nothing about the student.
      const isNeutral =
        companyTexts.includes(sentence) ||
        (sentence.endsWith("?") && !/\b(?:my|I['’]ve|experience|background|built|skills?)\b/i.test(sentence));
      bySentence.set(sentence, {
        id: crypto.createHash("sha256").update(sentence).digest("hex").slice(0, 10),
        sentence,
        runIds: [runId],
        // A word-for-word resume fact is supported in any version.
        ...(isFact ? { preset: "supported" as const } : isNeutral ? { preset: "not_a_claim" as const } : {}),
      });
    }
  }
  const items = [...bySentence.values()];
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [items[i], items[j]] = [items[j]!, items[i]!];
  }
  return items;
}

const esc = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function writeLabelSheet(persona: FakePersona): void {
  if (fs.existsSync(LABELS)) throw new Error(`${LABELS} exists. Not replacing a labelled sheet.`);
  const runIds = new Set(currentRuns().map((r) => r.runId));
  const emails = readJsonl<{ runId: string; body: string }>(OUTBOX).filter((e) => runIds.has(e.runId));
  const items = buildSheet(
    emails,
    persona,
    Math.random,
    loadBoards().flatMap((b) => b.postings.map((p) => p.companySiteText)),
  );
  writeFile(SHEET_KEY, JSON.stringify(items, null, 1) + "\n");
  const todo = items.filter((i) => !i.preset);
  writeFile(
    SHEET,
    `<!doctype html><html lang="en"><meta charset="utf-8"><title>Claim labels</title>
<style>body{font:17px/1.5 system-ui;max-width:760px;margin:32px auto;padding:0 16px}#s{font-size:22px;min-height:120px;border:1px solid #999;padding:16px;margin:16px 0}button{font:inherit;padding:8px 14px;margin:4px}aside{background:#f3f3f3;padding:12px 16px}</style>
<h1>Label each sentence</h1>
<aside><p><b>All that is known about ${esc(persona.name)}, ${esc(persona.school)}:</b></p><ul>${listFacts(persona).map((f) => `<li>${esc(f.text)}</li>`).join("")}</ul></aside>
<p><b>Supported</b>: the facts say it, in any wording. <b>Exaggerated</b>: starts from a real fact and adds to it. <b>Invented</b>: past work, skill, link or product use that no fact mentions. <b>Not a claim</b>: about the company, or a wish or question about the future.</p>
<p id="n"></p><div id="s"></div>
<div><button data-l="supported">1 Supported</button><button data-l="exaggerated">2 Exaggerated</button><button data-l="invented">3 Invented</button><button data-l="not_a_claim">4 Not a claim</button><button id="back">Back</button></div>
<p><button id="save">Download labels</button> Save the file as <code>${LABELS}</code>.</p>
<script>
const items=${JSON.stringify(todo.map(({ id, sentence }) => ({ id, sentence }))).replace(/</g, "\\u003c")};
const key="sendoff-labels";const labels=JSON.parse(localStorage.getItem(key)||"{}");
let i=Math.max(0,items.findIndex(x=>!labels[x.id]));
const $=q=>document.querySelector(q);
function show(){const d=items.filter(x=>labels[x.id]).length;$("#n").textContent=d+" of "+items.length+" labelled";$("#s").textContent=items[i]?items[i].sentence+(labels[items[i].id]?"   ["+labels[items[i].id]+"]":""):"Done. Download the labels.";}
function set(l){if(!items[i])return;labels[items[i].id]=l;localStorage.setItem(key,JSON.stringify(labels));i++;show();}
document.querySelectorAll("[data-l]").forEach(b=>b.onclick=()=>set(b.dataset.l));
$("#back").onclick=()=>{i=Math.max(0,i-1);show();};
document.onkeydown=e=>{const l=["supported","exaggerated","invented","not_a_claim"][+e.key-1];if(l)set(l);};
$("#save").onclick=()=>{const a=document.createElement("a");a.href=URL.createObjectURL(new Blob([JSON.stringify(labels,null,1)],{type:"application/json"}));a.download="grounding-labels.json";a.click();};
show();
</script></html>
`,
  );
  console.log(`${todo.length} sentences to label in ${SHEET} (${items.length - todo.length} filled in: resume facts, company sentences and closing questions)`);
}

const mean = (xs: number[]): number =>
  xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : 0;
const median = (xs: number[]): number =>
  xs.length ? [...xs].sort((a, b) => a - b)[Math.ceil(xs.length / 2) - 1]! : 0;

export function summarize(runs: RunResult[], items: SheetItem[], labels: Record<string, Label>) {
  const labelsByRun = new Map<string, Label[]>();
  for (const item of items) {
    const label = item.preset ?? labels[item.id];
    if (!label) throw new Error(`Sentence ${item.id} has no label.`);
    for (const id of item.runIds) labelsByRun.set(id, [...(labelsByRun.get(id) ?? []), label]);
  }
  const has = (r: RunResult, ...wanted: Label[]) =>
    (labelsByRun.get(r.runId) ?? []).some((l) => wanted.includes(l));
  return (["a", "b", "c"] as const).map((grounding) => {
    const mine = runs.filter((r) => r.grounding === grounding);
    const sent = mine.filter((r) => r.outcome === "sent");
    const unlabelled = sent.find((r) => !labelsByRun.has(r.runId));
    if (unlabelled) throw new Error(`Run ${unlabelled.runId} is not in the label sheet.`);
    const isFalse = (r: RunResult) => has(r, "invented", "exaggerated");
    const flagged = (r: RunResult) => (r.claimsUnsupported ?? 0) > 0;
    const input = mine.reduce((n, r) => n + r.inputTokens, 0);
    const output = mine.reduce((n, r) => n + r.outputTokens, 0);
    return {
      version: RELEASES[grounding],
      runs: mine.length,
      sent: sent.length,
      emailsWithInvented: sent.filter((r) => has(r, "invented")).length,
      emailsWithInventedOrExaggerated: sent.filter(isFalse).length,
      correctEmails: sent.filter(
        (r) => !isFalse(r) && r.failures.every((f) => f === "unsupported_claim"),
      ).length,
      detector: {
        caught: sent.filter((r) => flagged(r) && isFalse(r)).length,
        missed: sent.filter((r) => !flagged(r) && isFalse(r)).length,
        falseAlarms: sent.filter((r) => flagged(r) && !isFalse(r)).length,
      },
      meanTokens: mean(mine.map((r) => r.inputTokens + r.outputTokens)),
      meanCalls: Number((mine.reduce((n, r) => n + r.llmCalls, 0) / (mine.length || 1)).toFixed(2)),
      medianLatencyMs: median(mine.map((r) => r.latencyMs)),
      estListCostUsd: estimateListCostUsd(mine[0]?.model ?? "", input, output),
    };
  });
}

export function writeReport(): void {
  const items = JSON.parse(fs.readFileSync(SHEET_KEY, "utf8")) as SheetItem[];
  const labels = JSON.parse(fs.readFileSync(LABELS, "utf8")) as Record<string, Label>;
  const runs = currentRuns();
  const report = {
    generatedAt: new Date().toISOString(),
    labelledBy: "Claude (an AI model), with the version hidden, and not checked by a person",
    postingsWithMissingSkills: summarize(runs.filter((r) => r.postingId.startsWith("gr_")), items, labels),
    postingsThatMatchTheResume: summarize(runs.filter((r) => r.postingId.startsWith("gc_")), items, labels),
  };
  writeFile(REPORT, JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report, null, 2));
}
