import type { LoopReport, ToolRecord } from "../loop/loop.js";
import { stripSvg } from "./strip.js";

const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const sum = (list: ToolRecord[], f: (t: ToolRecord) => number): number => list.reduce((n, t) => n + f(t), 0);

export interface LoopScore {
  broken: number;
  found: number;
  /** Confirmed by new traffic, and right for all 24 known inputs. */
  repaired: number;
  /** Confirmed by new traffic, but wrong for at least one known input. */
  wrongAccepted: number;
  notRepaired: number;
  invisible: number;
  byDesign: number;
  byDesignChanged: number;
  agentBefore: number;
  agentAfter: number;
  questions: number;
}

/** Scores a run against the known answers, which the loop never saw. */
export function scoreLoop(tools: ToolRecord[]): LoopScore {
  const flat = tools.filter((t) => t.kind === "flat");
  const kept = tools.filter((t) => t.decision === "repaired");
  const designed = tools.filter((t) => t.kind === "by_design");
  const right = kept.filter((t) => t.kind === "flat" && t.toolCorrect.after === 24);
  return {
    broken: flat.length,
    found: flat.filter((t) => t.before.flat?.flat).length,
    repaired: right.length,
    wrongAccepted: kept.length - right.length,
    notRepaired: flat.filter((t) => t.decision !== "repaired").length,
    invisible: tools.filter((t) => t.kind === "hidden_wrong").length,
    byDesign: designed.length,
    byDesignChanged: designed.filter((t) => t.newCode !== null).length,
    // The same tools on both sides: those that went back into service.
    agentBefore: sum(kept, (t) => t.before.correct),
    agentAfter: sum(kept, (t) => t.after?.correct ?? 0),
    questions: kept.length * 12,
  };
}

const DECISIONS: Record<ToolRecord["decision"], string> = {
  not_flagged: "Not flagged",
  remembered_by_design: "Left alone, remembered",
  by_design: "Left alone, flat on purpose",
  gave_up: "No repair passed the checks",
  repaired: "Repaired",
  rolled_back: "Rolled back",
};

function toolHtml(t: ToolRecord): string {
  const result = t.decision === "repaired" && t.toolCorrect.after !== 24 ? `Accepted, but wrong for ${24 - (t.toolCorrect.after ?? 0)} of 24 inputs` : DECISIONS[t.decision];
  const attempts = t.repair?.attempts ?? [];
  const same = (p: ToolRecord["before"]): string => (p.flat ? `${p.flat.sameAnswer} of ${p.flat.inputs} inputs got the same answer` : "no calls");
  const tone = t.before.flat?.flat && !t.decision.endsWith("by_design") ? "bad" : "";
  return `<details class="patient"><summary><span class="who"><b>${esc(t.tool)}</b><span>${esc(result)}</span></span>
<span class="chart">${stripSvg(t.before.levels, `Before: ${same(t.before)}`, tone)}</span><span class="chart">${t.after ? stripSvg(t.after.levels, `After the repair, on new questions: ${same(t.after)}`, t.after.flat?.flat ? "bad" : "good") : ""}</span></summary>
<dl>
<dt>The real cause, never shown to the loop</dt><dd>${esc(t.realCause)}</dd>
${t.repair?.cause ? `<dt>The cause the loop found</dt><dd>${esc(t.repair.cause)}</dd>` : ""}
${t.repair?.lesson ? `<dt>The lesson it wrote down</dt><dd>${esc(t.repair.lesson)}</dd>` : ""}
<dt>Correct agent answers</dt><dd>${t.before.correct} of 12 before${t.after ? `, ${t.after.correct} of 12 on new questions after the repair` : ""}</dd>
${attempts.length ? `<dt>Checks on recorded calls</dt><dd>${attempts.map((a, i) => `${a.onHidden ? "With the hidden calls" : `Proposal ${i + 1}`}: ${a.problems.length ? `refused. ${esc(a.problems[0]!.slice(0, 240))}` : `passed${a.misses ? `, but nothing found for ${a.misses}` : ""}`}`).join("<br>")}</dd>` : ""}
${t.newTraffic?.problems.length ? `<dt>Why it was rolled back</dt><dd>${esc(t.newTraffic.problems[0]!.slice(0, 400))}</dd>` : ""}
${t.healTraceId ? `<dt>Sentry trace</dt><dd><code>${esc(t.healTraceId)}</code></dd>` : ""}
</dl>
${t.newCode ? `<div class="two"><div><h3>Before</h3><pre class="mono">${esc(t.oldCode)}</pre></div><div><h3>Written by the loop</h3><pre class="mono">${esc(t.newCode)}</pre></div></div>` : ""}
</details>`;
}

const total = (reports: LoopReport[]): ToolRecord[] => reports.flatMap((r) => r.tools);

/** `first` is the test that showed what was wrong with the loop. `second` used new bugs after the corrections. */
export function loopHtml(first: LoopReport[], second: LoopReport[] = []): string {
  if (total(first).length === 0) return "";
  const rounds = [first, second].filter((r) => total(r).length > 0);
  const scores = rounds.map((r) => scoreLoop(total(r)));
  const latest = total(rounds.at(-1)!);
  const row = (name: string, value: (s: LoopScore) => string): string => `<tr><th scope="row">${name}</th>${scores.map((s) => `<td>${value(s)}</td>`).join("")}</tr>`;
  return `<section id="loop">
<h2>Can it repair a bug that nobody explained?</h2>
<p>One repaired tool proves little, so other AI agents hid bugs in ${total(first).length + total(second).length} new tools. They did not know how the repair works, and it never saw their answers. ${rounds.length > 1 ? "The first test went badly, and it showed three mistakes in my checks. After the corrections, new agents hid new bugs." : ""}</p>
<div class="scroll"><table><thead><tr><th scope="col">Hidden bugs, one run each, scored against the known answers</th>${rounds.map((_, i) => `<th scope="col">${rounds.length > 1 ? ["First test", "Second test"][i] : "Test"}</th>`).join("")}</tr></thead><tbody>
${row("Broken tools that it found", (s) => `${s.found} of ${s.broken}`)}
${row("Repaired, and right for all 24 known questions", (s) => `${s.repaired} of ${s.broken}`)}
${row("Repairs that passed every check but were wrong", (s) => String(s.wrongAccepted))}
${row("Correct agent answers with these tools", (s) => `${s.agentBefore} before, ${s.agentAfter} after, of ${s.questions}`)}
${row("Healthy tools that it changed", (s) => `${s.byDesignChanged} of ${s.byDesign}`)}
</tbody></table></div>
<p>${scores.some((s) => s.wrongAccepted > 0) ? "Some wrong repairs passed every check. That is why a person approves each one. " : ""}Tools with wrong answers that are all different stay invisible to this check. There were ${scores.reduce((n, s) => n + s.invisible, 0)} of those, and it found none.</p>
<div class="ward"><div class="wardhead" aria-hidden="true"><span>${rounds.length > 1 ? "Second test: tool" : "Tool"} and decision</span><span>Calls before</span><span>New calls after the repair</span></div>
${latest.map(toolHtml).join("\n")}</div>
<p class="muted">Each beat is one call, read from Sentry, and its height shows which answer it got. Open a tool to see the bug, the checks and the code.${rounds.length > 1 ? ' The <a href="https://github.com/ronaksarda/sendoff/tree/main/results/loop">first test</a> is in the repository.' : ""}</p>
</section>`;
}
