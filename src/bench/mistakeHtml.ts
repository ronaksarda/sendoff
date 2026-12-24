import fs from "node:fs";
import { MISTAKES } from "../selfRepair/mistakes.js";
import type { Replay } from "./renderHtml.js";

const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

interface Score {
  saidInternship: number;
  found: number;
  wrong: number;
}
/** results/mistakes/report.json, written once by scripts/replayMistakes.ts */
export interface MistakeReport {
  ranAt: string;
  model: string;
  posts: number;
  internships: number;
  marked: { total: number; shown: string[]; hidden: string[] };
  cause: string | null;
  code: string | null;
  vote: { passed: number; disputed: number } | null;
  changedForThePerson: unknown[];
  openForThePerson: { total: number } | null;
  againstTheLabels: { oldRule: Score; ruleFixedByHand: Score; repair: Score | null };
  traceId: string | null;
}
/** results/mistakes/example.json, written by scripts/recordMistake.ts */
export interface MistakeExample {
  post: string;
  title: string;
  email: { to: string; subject: string; body: string };
  traceId: string;
}

export const OLD_READER = 'function run(input) {\n  const lower = input.post.toLowerCase();\n  return { internship: lower.includes("intern") };\n}';

/** The recorded trace, with only the main steps. The step that was wrong is marked. */
function trailHtml(trace: Replay): string {
  const marks: Record<string, string> = {
    "sendoff.read_internship": "It said: internship. This is the wrong step.",
    "sendoff.mistake": "Your press, in the same trace. It holds the kind, the step and the trace ID.",
  };
  return `<ol class="spans">${trace.spans
    .filter((s) => s.depth === 0 || marks[s.name] || s.name.startsWith("execute_tool") || s.name === "sendoff.send_gate" || s.name === "sendoff.claim_check")
    .map((s) => `<li${marks[s.name] ? ' class="wrongstep"' : ""}><span class="name">${esc(s.name)}</span><span>${esc(marks[s.name] ?? "No error")}</span></li>`)
    .join("")}</ol>`;
}

function scoreTable(r: MistakeReport): string {
  const row = (name: string, s: Score): string => `<tr><th scope="row">${name}</th><td>${s.found} of ${r.internships}</td><td>${s.wrong} of ${r.posts - r.internships}</td></tr>`;
  const { oldRule, repair, ruleFixedByHand } = r.againstTheLabels;
  return `<div class="scroll"><table><caption>The ${r.posts} public posts of the thread. An AI model labelled them before the repair ran.</caption><thead><tr><th>Job reader</th><th>Real internships found</th><th>Other posts called an internship</th></tr></thead><tbody>${row("Old rule", oldRule)}${repair ? row("Repair by Sendoff", repair) : ""}${row("My fix by hand", ruleFixedByHand)}</tbody></table></div>`;
}

/** The first screen: an email, the six buttons, and what one press starts. */
export function mistakeHtml(example: MistakeExample, trace: Replay, r: MistakeReport): string {
  const [header = "", ...body] = example.post.split(" ¶ ");
  const buttons = Object.entries(MISTAKES)
    .map(([kind, m]) => `<button type="button" data-kind="${kind}" data-step="${m.step}">${esc(m.label)}</button>`)
    .join("");
  const repair = r.code
    ? `<p>${esc(r.cause ?? "")}</p>
<ul><li>It is right for all ${r.marked.total} posts, with the ${r.marked.hidden.length} hidden ones.</li><li>${r.vote?.passed ?? 0} of 3 independent repairs passed. They disagreed about ${r.vote?.disputed ?? 0} of ${r.posts} posts, and about ${r.openForThePerson?.total ?? 0} after correcting each other.</li><li>Other posts with a new answer, which nobody marked: ${r.changedForThePerson.length}. The approval page shows them to the person.</li></ul>
<div class="two"><div><h3>Code then</h3><pre class="mono">${esc(OLD_READER)}</pre></div><div><h3>Repair, written by ${esc(r.model)}</h3><pre class="mono">${esc(r.code)}</pre></div></div>
<div class="presets"><button type="button" class="go" id="useit">Approve the repair</button><button type="button" id="leaveit">Reject it</button></div>
<p class="muted">Approve runs both versions here in your browser, on ten made-up posts that were written before the repair existed.</p>`
    : `<p>No repair passed the checks, so there is nothing to approve. The old code stays, and Sentry gets an issue.</p>${scoreTable(r)}`;
  return `<section class="desk" aria-label="An email to judge">
<div class="two"><div><h3>The job post</h3><p><b>${esc(header)}</b></p>${body.map((b) => `<p>${esc(b)}</p>`).join("")}</div>
<div class="mail"><h3>What my agent wrote</h3><p><b>${esc(example.email.subject)}</b></p><pre>${esc(example.email.body)}</pre></div>
<div><h2 id="askwrong">What is wrong with this email?</h2>
<div class="presets" role="group" aria-labelledby="askwrong">${buttons}</div>
<p id="said" role="status"></p></div></div>
</section>
<section id="trail" class="fix" hidden tabindex="-1" aria-label="The trace and the repair">
<h2>Your press goes into the trace of that email</h2>
${trailHtml(trace)}
<h2>Then Sendoff repairs the step</h2>
<p>This is a replay of a bug that I had already fixed by hand. An AI model read one public hiring thread and labelled each post. The old rule was wrong about ${r.marked.total} of them. The repairing model saw ${r.marked.shown.length}. The other ${r.marked.hidden.length} stayed hidden for the last check.</p>
${repair}
</section>
<section id="used" class="desk" hidden tabindex="-1" aria-label="The result">
<h2 id="usedtitle"></h2>
<div class="scroll"><table><thead><tr><th>Made-up post</th><th>Old rule</th><th>Repair</th></tr></thead><tbody id="usedrows"></tbody></table></div>
${scoreTable(r)}
</section>`;
}

/** Both job readers and the made-up posts, for the browser. */
export function mistakeScript(r: MistakeReport): string {
  const { posts } = JSON.parse(fs.readFileSync("data/mistakes/made-up-posts.json", "utf8")) as { posts: unknown[] };
  if (/<\/script|<!--/i.test(r.code ?? "")) throw new Error("The repaired code cannot be put into a page.");
  const reader = (code: string): string => `(function () {\n${code}\nreturn run; })()`;
  return `var readers = { old: ${reader(OLD_READER)}, repair: ${r.code ? reader(r.code) : "null"} };\nvar madeUp = ${JSON.stringify(posts).replace(/</g, "\\u003c")};`;
}

/** What the buttons do. It writes text only, never HTML. */
export const MISTAKE_UI = `
  var said = document.getElementById('said');
  if (said) {
    var trail = document.getElementById('trail'), used = document.getElementById('used'), useit = document.getElementById('useit');
    document.querySelectorAll('[data-kind]').forEach(function (b) {
      b.addEventListener('click', function () {
        document.querySelectorAll('[data-kind]').forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); });
        used.hidden = true;
        var right = b.dataset.kind === 'not_an_internship';
        trail.hidden = !right;
        said.textContent = right
          ? 'Yes. The post says "internal tools", and my job reader looked for the letters "intern". Every sentence about the student is true, and the internship does not exist.'
          : 'In the app, this press is saved on the step ' + b.dataset.step + '. Sendoff only watches that step, so a person has to repair it. For this email, read the job post again. Is it an internship?';
        if (right) trail.focus({ preventScroll: true });
      });
    });
    if (useit) {
      useit.addEventListener('click', function () {
        var rows = document.getElementById('usedrows'), score = { old: 0, repair: 0 };
        rows.textContent = '';
        madeUp.forEach(function (p) {
          var tr = add('tr', '', rows);
          add('th', p.post.replace(' \\u00b6 ', '. '), tr).scope = 'row';
          ['old', 'repair'].forEach(function (k) {
            var says = readers[k]({ post: p.post }).internship, ok = says === p.internship;
            if (ok) score[k]++;
            add('td', (says ? 'internship' : 'no internship') + (ok ? ', right' : ', wrong'), tr).className = ok ? 'ok' : 'no';
          });
        });
        document.getElementById('usedtitle').textContent = 'Old rule: ' + score.old + ' of ' + madeUp.length + ' right. Repair: ' + score.repair + ' of ' + madeUp.length + '.';
        used.hidden = false; used.focus({ preventScroll: true }); used.scrollIntoView();
      });
      document.getElementById('leaveit').addEventListener('click', function () {
        used.hidden = true; trail.hidden = true;
        said.textContent = 'Rejected. The old code stays in service, and the mistake stays in the trace.';
        said.scrollIntoView({ block: 'center' });
      });
    }
  }`;
