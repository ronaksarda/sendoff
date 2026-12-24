import fs from "node:fs";
import type { RepairProposal } from "../selfRepair/store.js";
import { openHtml } from "../selfRepair/view.js";
import type { FakePersona } from "../types.js";

const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

export interface SelfRepairReport {
  checkedAt: string;
  agentModel: string;
  proposal: RepairProposal;
  /** Counts from the benchmark runs before the repair and in the trial. */
  before: RunCounts;
  trial: RunCounts;
}
export interface RunCounts {
  runs: number;
  lookups: number;
  emails: number;
  /** Emails with a sentence that the word check cannot find in the resume. */
  flaggedEmails: number;
  meanTokens: number;
}

/** The first screen: the flat line, the repair, and a button that runs the repair on the real questions in the browser. */
export function heroHtml(strip: string, r: SelfRepairReport | null): string {
  if (!r) return `<div class="monitor paper"><div id="line">${strip}</div><p>The broken tool, read from Sentry. A beat would be a call with a different answer.</p></div>`;
  const p = r.proposal;
  return `<div class="monitor paper"><div id="line">${strip}</div><p id="linetext" role="status">The broken tool, read from Sentry. A beat would be a call with a different answer.</p></div>
<div class="presets" id="act1"><button type="button" class="go" id="showfix">See the repair that Sendoff wrote</button></div>
<section id="fix" class="fix" hidden tabindex="-1" aria-label="The repair">
<h2>Sendoff wants to repair its resume tool</h2>
<p>${esc(p.cause)}</p>
${openHtml(p)}
<div class="two"><div><h3>Code now</h3><pre class="mono">${esc(p.oldCode)}</pre></div><div><h3>Repair, written by ${esc(p.model)}</h3><pre class="mono">${esc(p.newCode)}</pre></div></div>
<div class="presets"><button type="button" class="go" id="approve">Approve the repair</button><button type="button" id="reject">Reject it</button></div>
<p class="muted">Approve runs this code on all the real questions from Sentry, here in your browser.</p>
</section>`;
}

/** Old and new tool for the browser, with the fictional student's resume. */
export function heroScript(r: SelfRepairReport, persona: FakePersona): string {
  const data = JSON.stringify({ name: persona.name, school: persona.school, snippets: persona.snippets }).replace(/</g, "\\u003c");
  if (/<\/script|<!--/i.test(r.proposal.newCode)) throw new Error("The repaired code cannot be put into a page.");
  return `var repairedTool = (function () {\n${r.proposal.newCode}\nreturn run; })();\nvar resumeData = ${data};`;
}

export function storyHtml(r: SelfRepairReport): string {
  const p = r.proposal;
  return `<section id="heals">
<h2>How Sendoff repairs itself</h2>
<ol class="steps">
<li><b>It leaves a pulse.</b> Each tool call sends Sentry two short marks, one for the question and one for the answer. Equal answers give equal marks. In live mode they come from a secret key on your computer, so Sentry never sees your resume.</li>
<li><b>It checks the pulse.</b> The checkup of ${esc(r.checkedAt.slice(0, 10))} read ${r.before.lookups} lookups from ${r.before.runs} new benchmark runs. ${p.before!.sameAnswer} of ${p.before!.inputs} different questions got the same answer.</li>
<li><b>It looks for the cause.</b> A model gets the code and the recorded calls. Nobody tells it what is wrong. It writes three repairs, independently.</li>
<li><b>It argues with itself.</b> ${p.checks.map(esc).join(" ")}</li>
<li><b>It practises.</b> The repair ran on ${r.trial.runs} fictional job ads, and no real email was sent.${p.effect ? ` On the ${p.effect.postings} that finished in both versions, the agent wrote ${p.effect.after.emails} emails instead of ${p.effect.before.emails}. The word check doubts ${p.effect.after.suspect} of them, and doubted ${p.effect.before.suspect} before.` : ""}</li>
<li><b>It asks you.</b> You see the code, the effect on the emails, and the questions that the repairs could not settle. A repair goes into service only when a person presses Approve. The same rule already protects every email.</li>
</ol>
<p class="muted">Sentry trace of this checkup: <code>${esc(p.findTraceId)}</code>.</p>
</section>`;
}

export const loadSelfRepair = (file: string): SelfRepairReport | null => (fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as SelfRepairReport) : null);
