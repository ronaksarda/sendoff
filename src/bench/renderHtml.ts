import type { LoopReport } from "../loop/loop.js";
import { answerLevels, rowsToCalls } from "../loop/flatline.js";
import { loopHtml } from "./loopHtml.js";
import { MISTAKE_UI, mistakeHtml, mistakeScript, type MistakeExample, type MistakeReport } from "./mistakeHtml.js";
import { heroHtml, heroScript, loadSelfRepair, storyHtml } from "./selfRepairHtml.js";
import { stripSvg } from "./strip.js";
import fs from "node:fs";
import path from "node:path";
import { listFacts } from "../agent/claims.js";
import type { FakePersona } from "../types.js";

export interface Replay {
  id: string;
  title: string;
  note: string;
  posting: string;
  traceId: string;
  startedAt: string;
  outcome: string;
  spans: Array<{ name: string; depth: number; startMs: number; ms: number; detail?: string }>;
  email?: string;
  falseText?: string;
}

interface VersionRow {
  version: string;
  runs: number;
  sent: number;
  emailsWithInvented: number;
  emailsWithInventedOrExaggerated: number;
  correctEmails: number;
  meanTokens: number;
  medianLatencyMs: number;
}

interface GroundingReport {
  labelledBy: string;
  postingsWithMissingSkills: VersionRow[];
  postingsThatMatchTheResume: VersionRow[];
}

const esc = (s: string): string =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

function readJson<T>(file: string): T | null {
  return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as T) : null;
}

function emailHtml(r: Replay): string {
  const text = esc(r.email ?? "");
  return r.falseText ? text.replace(esc(r.falseText), (m) => `<mark>${m}</mark>`) : text;
}

function replayHtml(r: Replay): string {
  const total = Math.max(1, ...r.spans.map((s) => s.startMs + s.ms));
  const rows = r.spans
    .map((s) => {
      const left = (100 * s.startMs) / total;
      const width = Math.max(0.5, Math.min(100 - left, (100 * s.ms) / total));
      return `<li><span class="name" style="padding-left:${s.depth * 14}px">${esc(s.name)}</span><span class="track" aria-hidden="true"><i style="left:${left.toFixed(2)}%;width:${width.toFixed(2)}%"></i></span><span class="ms">${Math.round(s.ms)} ms</span>${s.detail ? `<p class="detail">${esc(s.detail)}</p>` : ""}</li>`;
    })
    .join("");
  return `<details${r.id === "before" ? " open" : ""}><summary><b>${esc(r.title)}</b> <span class="muted">${esc(r.outcome)}</span></summary>
<p>${esc(r.note)}</p>
<ol class="spans">${rows}</ol>
${r.email ? `<pre>${emailHtml(r)}</pre>` : ""}
<p class="muted">Recording exported from Sentry. Trace <code>${esc(r.traceId)}</code>, ${esc(r.startedAt.slice(0, 10))}.</p></details>`;
}

/** The part of the Flatline script that needs no Node, plus a parser for pasted text. The page runs it as it is. */
function flatlineCore(): string {
  const source = fs.readFileSync(path.resolve("skills/flatline/flatline.mjs"), "utf8");
  const core = /\/\/ --- core:.*\n([\s\S]*?)\/\/ --- end of core ---/.exec(source)?.[1];
  if (!core) throw new Error("The core marks are missing in skills/flatline/flatline.mjs");
  return `${core.replace(/^export /gm, "")}
function flatlineCheck(text) {
  if (text.length > 5e6) return { error: "This is more than 5 MB. Use the script for large files." };
  var rows;
  try { rows = JSON.parse(text); } catch (e) {
    try { rows = text.split("\\n").filter(function (l) { return l.trim(); }).map(function (l) { return JSON.parse(l); }); }
    catch (e2) { return { error: "This is not valid JSON. Paste a JSON list, or one JSON record per line." }; }
  }
  if (rows && Array.isArray(rows.data)) rows = rows.data;
  if (!Array.isArray(rows)) return { error: "Expected a list of tool calls." };
  var calls = rowsToCalls(rows);
  if (!calls.length) return { error: "No tool calls found. Each record needs a tool, an input and an output." };
  return { tools: findFlatTools(calls) };
}`;
}

function versionTable(caption: string, rows: VersionRow[]): string {
  const body = rows
    .map(
      (r) =>
        `<tr><th scope="row">${esc(r.version)}</th><td>${r.emailsWithInventedOrExaggerated} of ${r.sent}</td><td>${r.emailsWithInvented} of ${r.sent}</td><td>${r.correctEmails} of ${r.runs}</td><td>${r.meanTokens.toLocaleString("en-US")}</td><td>${(r.medianLatencyMs / 1000).toFixed(1)} s</td></tr>`,
    )
    .join("");
  return `<div class="scroll"><table><caption>${esc(caption)}</caption><thead><tr><th>Version</th><th>Emails with a false claim</th><th>Fully invented</th><th>Correct emails</th><th>Mean tokens</th><th>Median time</th></tr></thead><tbody>${body}</tbody></table></div>`;
}

/** Writes the public page: what went wrong, a live demo, the comparison and recorded traces. */
export function renderResultsHtml(
  resultsJsonPath: string = path.resolve("results/results.json"),
  outHtmlPath: string = path.resolve("results/index.html"),
): string {
  const dir = path.dirname(resultsJsonPath);
  const persona = readJson<FakePersona>(path.resolve("data/persona.fake.json"))!;
  const replays = readJson<Replay[]>(path.join(dir, "evidence/replays.json")) ?? [];
  const report = readJson<GroundingReport>(path.join(dir, "grounding-report.json"));
  const before = replays.find((r) => r.id === "before");
  const facts = listFacts(persona);

  const callsFile = path.join(dir, "evidence/flatline-calls.json");
  const calls = fs.existsSync(callsFile) ? fs.readFileSync(callsFile, "utf8") : null;

  const sets = (...names: string[]): LoopReport[] => names.flatMap((set) => readJson<LoopReport>(path.join(dir, `loop/${set}.json`)) ?? []);
  const loop = loopHtml(sets("hidden-a", "hidden-b"), sets("hidden-c", "hidden-d"));
  const own = loadSelfRepair(path.join(dir, "selfrepair/report.json"));

  const example = readJson<MistakeExample>(path.join(dir, "mistakes/example.json"));
  const replay = readJson<MistakeReport>(path.join(dir, "mistakes/report.json"));
  const trail = replays.find((r) => r.id === "mistake");

  const strip = calls ? stripSvg(answerLevels(rowsToCalls(JSON.parse(calls) as unknown[])), "The recorded calls of the broken tool. Almost all of them got the same answer, so the line is flat.", "bad draw") : "";

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sendoff: the job agent that turns a wrong email into a test</title>
<meta name="description" content="My agent applied for two internships that did not exist. Now one press on Wrong finds the step in the Sentry trace, and Sendoff writes a repair and asks a person.">
<meta property="og:title" content="My agent applied for two internships that didn't exist">
<meta property="og:description" content="Now a wrong email becomes a test. Press Wrong on one, and watch the repair.">
<meta property="og:type" content="website">
<meta property="og:url" content="https://ronaksarda.github.io/sendoff/">
<style>
${[["Barlow", 400, "barlow-latin-400"], ["Barlow", 600, "barlow-latin-600"], ["Barlow Condensed", 600, "barlow-condensed-latin-600"]]
    .map(([family, weight, file]) => `@font-face{font-family:"${family}";font-weight:${weight};font-display:swap;src:url(data:font/woff2;base64,${fs.readFileSync(path.resolve(`src/bench/fonts/${file}-normal.woff2`)).toString("base64")}) format("woff2")}`)
    .join("\n")}
:root{--ink:#1c2340;--muted:#565d78;--line:#d9dce8;--bg:#fff;--soft:#f4f5fa;--grid:#f6d5d8;--grid2:#eeb4ba;--accent:#2438a8;--bad:#ffe0e0;--badink:#b3122a;--good:#006a52}
*{box-sizing:border-box}
html{scroll-padding-top:20px}
body{margin:0;background:var(--bg);color:var(--ink);font:17px/1.55 Barlow,system-ui,"Segoe UI",sans-serif}
main,header,footer{max-width:1120px;margin:0 auto;padding:0 24px}
main>p,section>p{max-width:70ch}
header{display:flex;flex-wrap:wrap;gap:8px 22px;align-items:baseline;padding-top:22px}
header b{font:600 24px/1 "Barlow Condensed",Barlow,sans-serif;margin-right:auto}
a{color:var(--accent)}header a{color:var(--ink)}
h1,h2{font-family:"Barlow Condensed",Barlow,sans-serif;font-weight:600;line-height:1.08;text-wrap:balance}
h1{font-size:clamp(34px,5vw,56px);max-width:38ch;margin:32px 0 14px}
h2{font-size:clamp(28px,3.6vw,38px);max-width:30ch;margin:84px 0 12px}
h3{font-size:16px;font-weight:600;margin:0 0 10px}
.lead{font-size:20px;max-width:76ch;margin:0 0 24px}
.muted{color:var(--muted);font-size:15px}
.paper{background-color:#fffafa;background-image:linear-gradient(var(--grid2) 1px,transparent 1px),linear-gradient(90deg,var(--grid2) 1px,transparent 1px),linear-gradient(var(--grid) 1px,transparent 1px),linear-gradient(90deg,var(--grid) 1px,transparent 1px);background-size:60px 60px,60px 60px,12px 12px,12px 12px;border:1px solid var(--grid2)}
.monitor{padding:18px 0 0}.monitor p{margin:0;padding:6px 18px 10px;background:#fff;border-top:1px solid var(--grid2);max-width:none}
.strip{display:block;width:100%;height:150px;fill:none;stroke:var(--ink);overflow:visible}
.strip path{stroke-width:2;vector-effect:non-scaling-stroke;stroke-linejoin:round}
.strip.bad{stroke:var(--badink)}.strip.good{stroke:var(--good)}
.strip.draw{animation:draw 1.8s linear}
@keyframes draw{from{clip-path:inset(-10px 100% -10px 0)}to{clip-path:inset(-10px 0 -10px 0)}}
@media(prefers-reduced-motion:reduce){.strip.draw{animation:none}}
[hidden]{display:none!important}
.desk{border-top:2px solid var(--ink);padding-top:20px}.desk h2,.fix h2{margin:28px 0 10px}.desk .two h2{margin:0 0 10px}.desk .presets{margin:0 0 16px}@media(min-width:821px){.mail{grid-column:2;grid-row:1/3}.desk .two{grid-template-rows:auto 1fr}}.desk .two p{margin:0 0 10px}
button[aria-pressed=true]{background:var(--ink);color:#fff}#said{font-size:18px;min-height:1.55em}
.wrongstep{background:var(--bad);color:var(--badink);font-weight:600}.fix .spans li,.fix .spans li span{padding-left:6px}
.fix .spans li{grid-template-columns:minmax(150px,34%) 1fr}#used tbody th{white-space:normal;min-width:260px}.ok{color:var(--good)}.no{color:var(--badink);font-weight:600}
.hp-scroll{overflow-x:auto;margin:0 0 16px}.hp-scroll th,.hp-scroll td{white-space:normal;vertical-align:top;min-width:170px}.hp-scroll ul{margin:0;padding-left:18px}
.fix{border:2px solid var(--ink);padding:24px;margin:8px 0 0}.fix h2{margin:0 0 10px}.fix pre.mono{max-height:380px;overflow:auto}
.steps{padding-left:26px;max-width:76ch}.steps li{margin:0 0 14px;padding-left:6px}
.ward{border-top:2px solid var(--ink);margin-top:28px}
.wardhead,.patient summary{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(0,1fr) minmax(0,1fr);gap:18px;align-items:center}
.wardhead{font-size:15px;color:var(--muted);padding:8px 0}
.patient{border:0;border-top:1px solid var(--line);border-radius:0;padding:0;margin:0}
.patient summary{padding:10px 0;list-style:none}.patient summary::-webkit-details-marker{display:none}
.patient summary:hover .who b{text-decoration:underline}
.patient[open]{padding-bottom:24px}
.who b{display:block;font-size:18px;overflow-wrap:anywhere}.who span{color:var(--muted);font-size:15px}
.chart{display:block}.chart .strip{height:58px;border-bottom:0}.chart:has(svg){background:linear-gradient(90deg,var(--grid) 1px,transparent 1px) 0 0/12px 12px,linear-gradient(var(--grid) 1px,transparent 1px) 0 0/12px 12px,#fffafa}
.cols{display:grid;grid-template-columns:1fr 1fr 1.3fr;gap:28px;align-items:start;margin-top:24px}
.card{background:var(--soft);padding:20px}
.cols .card{background:none;padding:14px 0 0;border-top:2px solid var(--ink)}
.card ul{margin:0;padding-left:18px}.card ul.spans{padding:0}.card li{margin-bottom:8px}
pre{white-space:pre-wrap;font:inherit;margin:0;overflow-wrap:anywhere}
pre.mono{font:13px/1.5 ui-monospace,Consolas,monospace;background:var(--soft);padding:14px}
mark{background:var(--bad);color:var(--badink);font-weight:600;padding:1px 3px}
.presets{display:flex;flex-wrap:wrap;gap:10px;margin:22px 0}
button{font:inherit;font-weight:600;padding:10px 18px;min-height:46px;border:2px solid var(--ink);border-radius:3px;background:#fff;color:var(--ink);cursor:pointer}
button:hover{background:var(--soft)}button:disabled{opacity:.6;cursor:wait}
button.go{background:var(--accent);border-color:var(--accent);color:#fff}button.go:hover{background:#1a2a86}
:focus-visible{outline:3px solid #e08a1e;outline-offset:2px}
label{display:block;font-weight:600;margin:14px 0 4px}
input,textarea{width:100%;font:inherit;padding:10px;border:1px solid #767d99;border-radius:3px;background:#fff;color:var(--ink)}
.two{display:grid;grid-template-columns:1fr 1fr;gap:20px}.two>*{min-width:0}
.big{font-size:24px;font-weight:600;line-height:1.3;margin:0 0 6px}
.tool+.tool{border-top:1px solid var(--line);margin-top:18px;padding-top:18px}
code,.mono{font-family:ui-monospace,Consolas,monospace;font-size:.88em;overflow-wrap:anywhere}
.scroll{overflow-x:auto}
table{border-collapse:collapse;width:100%;margin:22px 0;font-variant-numeric:tabular-nums}
caption{text-align:left;color:var(--muted);font-size:15px;padding:8px 0}
th,td{text-align:left;padding:11px 14px 11px 0;border-bottom:1px solid var(--line);white-space:nowrap;font-weight:400}
thead th{font-weight:600;border-bottom:2px solid var(--ink)}
details{border:1px solid var(--line);border-radius:3px;padding:14px 18px;margin:12px 0}
summary{cursor:pointer;min-height:28px}
dl{margin:14px 0;max-width:76ch}dt{font-weight:600;margin-top:12px}dd{margin:2px 0 0;overflow-wrap:anywhere}
#loop tbody th{white-space:normal}#loop td{font-weight:600}
.spans{list-style:none;margin:14px 0;padding:0;font-size:15px}
.spans li{display:grid;grid-template-columns:minmax(150px,34%) 1fr 112px;gap:10px;align-items:center;padding:3px 0}
.name{overflow-wrap:anywhere}.ms{text-align:right;font-variant-numeric:tabular-nums}
.track{position:relative;height:12px;background:var(--soft)}.track i{position:absolute;top:0;bottom:0;background:var(--accent)}
.detail{grid-column:1/-1;margin:2px 0 8px;padding:8px 10px;background:#fff1d6;overflow-wrap:anywhere}
footer{padding-top:56px;padding-bottom:56px}
@media(max-width:820px){.two,.cols{grid-template-columns:1fr}.spans li{grid-template-columns:1fr 112px}.track{display:none}.wardhead{display:none}.patient summary{grid-template-columns:1fr 1fr;gap:8px}.who{grid-column:1/-1}.strip{height:110px}}
</style>
</head>
<body>
<header><b>Sendoff</b><a href="#pulse">The dead tool</a>${own ? '<a href="#heals">How it heals</a>' : ""}${report ? '<a href="#results">Results</a>' : ""}${loop ? '<a href="#loop">Hidden bugs</a>' : ""}${calls ? '<a href="#check">Check your agent</a>' : ""}<a href="https://github.com/ronaksarda/sendoff">Code</a></header>
<main>
<h1>My agent applied for two internships that didn't exist. Now a wrong email becomes a test.</h1>
<p class="lead">Sendoff writes internship applications, and nothing goes out before I approve it. I approved those two. This is a made-up email with the same mistake. Can you see it?</p>
${example && replay && trail ? mistakeHtml(example, trail, replay) : ""}

<h2 id="pulse">Nobody can press a button for a dead tool</h2>
<p>For ten days, the resume tool of the same agent gave 222 of 226 different questions the same answer, and no trace showed an error. The agent filled the gaps with things the student never did. So Sendoff also checks the pulse of its own tools.</p>
${strip ? heroHtml(strip, own) : ""}

<h2>What the flat line did to one email</h2>
<p>This email passed every check, and the benchmark scored 0% failures. The marked words describe work the student never did. They come from the job ad.</p>
${
  before
    ? `<div class="cols">
<section class="card"><h3>What the job ad asked for</h3><p>${esc(before.posting)}</p></section>
<section class="card"><h3>Everything the resume says</h3><ul>${facts.map((f) => `<li>${esc(f.text)}</li>`).join("")}</ul></section>
<section class="card"><h3>What the agent sent</h3><pre>${emailHtml(before)}</pre></section>
</div>
<p class="muted">The student and the company are fictional. The email is a real benchmark output, trace <code>${esc(before.traceId)}</code>. No real email was sent.</p>`
    : ""
}

${own ? storyHtml(own) : ""}

${
  report
    ? `<h2 id="results">A living tool was not enough</h2>
<p>With a tool that returns every fact (B), the agent still made false claims in ${report.postingsWithMissingSkills[1]?.emailsWithInventedOrExaggerated} of ${report.postingsWithMissingSkills[1]?.sent} emails. So Sendoff now lets the model only choose facts, and code writes them word for word (C). Labelled by ${esc(report.labelledBy)}. Each posting ran twice per version.</p>
${versionTable("12 postings that ask for skills the student does not have", report.postingsWithMissingSkills)}
${versionTable("4 postings that match the resume", report.postingsThatMatchTheResume)}`
    : ""
}

${loop}

${
  calls
    ? `<section id="check">
<h2>Is a tool in your agent flat?</h2>
<p>Paste its calls. The check runs in this page, and your data is not sent anywhere.</p>
<div class="presets"><button type="button" class="go" id="own" aria-expanded="false" aria-controls="ownform">Check my own calls</button><button type="button" id="demo">Try it with Sendoff's calls</button></div>
<form id="ownform" class="card" hidden>
<label for="calls">Tool calls as JSON</label><textarea id="calls" class="mono" rows="7" required spellcheck="false" aria-describedby="callshelp" placeholder='[{"tool":"search","input":{"q":"red shoes"},"output":[]}]'></textarea>
<p id="callshelp" class="muted">A list of <code>{ tool, input, output }</code>, or rows from <code>sentry explore --json</code>.</p>
<button class="go">Check these calls</button>
</form>
<div id="flat" class="card" role="status" style="margin-top:16px" hidden></div>
<h3 style="margin-top:32px">Run it on your Sentry project</h3>
<pre class="mono">node flatline.mjs your-org/your-project --period 14d</pre>
<p><a href="https://github.com/ronaksarda/sendoff/tree/main/skills/flatline">Get the script</a>: one file, no dependencies. To let it write a repair for your tool too, use <a href="https://github.com/ronaksarda/sendoff#repair-your-own-tool">npm run repair</a>. It writes a proposal and never changes your file.</p>
</section>`
    : ""
}
<h2 id="traces">Recorded traces</h2>
<p>Sentry needs a login, so these are recordings of real runs that anyone can read.</p>
${replays.map(replayHtml).join("\n")}
</main>
<footer class="muted">Page generated ${new Date().toISOString().slice(0, 10)}. Built with AI help for the Sentry Agent Tracing Challenge.</footer>
${calls ? `<script type="application/json" id="flatline-calls">${calls.replace(/</g, "\\u003c")}</script>
<script id="flatline-core">${flatlineCore()}</script>` : ""}
${replay ? `<script id="readers">${mistakeScript(replay)}</script>` : ""}
${own && calls ? `<script id="strip-core">${fs.readFileSync(path.resolve("src/bench/strip.mjs"), "utf8").replace(/^export /gm, "")}</script>
<script id="repaired">${heroScript(own, persona)}</script>` : ""}
<script>
(function () {
  function add(tag, text, parent) { var e = document.createElement(tag); e.textContent = text; parent.appendChild(e); return e; }
${MISTAKE_UI}
  var show = document.getElementById('showfix');
  if (show) {
    var fix = document.getElementById('fix'), line = document.getElementById('line'), lineText = document.getElementById('linetext'), flatLine = line.firstElementChild, flatText = lineText.textContent;
    show.addEventListener('click', function () { fix.hidden = false; document.getElementById('act1').hidden = true; fix.focus(); });
    document.getElementById('approve').addEventListener('click', function () {
      var calls = JSON.parse(document.getElementById('flatline-calls').textContent);
      var again = calls.map(function (c) { return { tool: c.tool, input: c.input, output: repairedTool(c.input, resumeData), timestamp: c.timestamp }; });
      var keys = again.map(answerKey), seen = keys.filter(function (k, i) { return keys.indexOf(k) === i; });
      var result = findFlatTools(again)[0];
      var questions = {}; again.forEach(function (c) { questions[JSON.stringify(c.input).toLowerCase()] = c.output.snippets.length; });
      var none = Object.keys(questions).filter(function (q) { return questions[q] === 0; }).length;
      var svg = new DOMParser().parseFromString(stripSvg(keys.map(function (k) { return seen.indexOf(k); }), 'The same questions with the repaired tool', 'good draw').replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" '), 'image/svg+xml').documentElement;
      line.replaceChildren(document.importNode(svg, true));
      lineText.textContent = 'Alive. Your browser ran the repair on the same ' + result.inputs + ' questions. The most common answer now appears ' + result.sameAnswer + ' times instead of 222. For ' + none + ' questions the tool honestly says that the resume has nothing.';
      window.scrollTo({ top: line.getBoundingClientRect().top + scrollY - 120, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    });
    document.getElementById('reject').addEventListener('click', function () {
      line.replaceChildren(flatLine);
      lineText.textContent = 'Rejected. The old code stays in service, and the line stays flat. ' + flatText;
      fix.hidden = true; document.getElementById('act1').hidden = false; show.focus();
    });
  }
  var flat = document.getElementById('flat');
  function showCheck(text) {
    var result = flatlineCheck(text);
    flat.hidden = false; flat.textContent = '';
    if (result.error) { add('p', result.error, flat); return; }
    result.tools.forEach(function (t) {
      var box = add('div', '', flat); box.className = 'tool';
      add('p', t.tool + ': ' + (t.flat ? 'flat' : t.inputs < 8 ? 'cannot be judged' : 'not flat'), box).className = 'big';
      if (t.inputs < 8) { add('p', 'It has ' + t.inputs + ' different input' + (t.inputs === 1 ? '' : 's') + '. The check needs at least 8.', box); return; }
      add('p', t.sameAnswer + ' of ' + t.inputs + ' different inputs got the same answer.', box);
      if (!t.flat) return;
      var track = add('div', '', box); track.className = 'track'; track.setAttribute('aria-hidden', 'true');
      var bar = add('i', '', track); bar.style.left = '0'; bar.style.width = (100 * t.share) + '%'; bar.style.background = 'var(--badink)';
      var two = add('div', '', box); two.className = 'two'; two.style.marginTop = '16px';
      var asked = add('div', '', two), answered = add('div', '', two);
      add('h3', 'Three of the questions', asked);
      var ul = add('ul', '', asked);
      t.examples.forEach(function (e) { add('li', e.slice(0, 300), ul).className = 'mono'; });
      add('h3', 'The answer they all got', answered);
      add('p', t.answer.slice(0, 600), answered).className = 'mono';
      if (t.answer.indexOf('<input>') >= 0) add('p', '<input> stands for text that the tool only repeated from the question.', answered).className = 'muted';
      if (t.firstFlagged) add('p', 'The check would have fired at call ' + t.firstFlagged.call + ' of ' + t.calls + (t.firstFlagged.timestamp ? ', on ' + String(t.firstFlagged.timestamp).slice(0, 10) : '') + '.', box);
    });
    if (result.tools.some(function (t) { return t.flat; })) add('p', 'A flat tool is a question, not a verdict. A tool that only confirms, such as submit, is flat by design.', flat).className = 'muted';
  }
  if (flat) {
    var own = document.getElementById('own'), ownForm = document.getElementById('ownform');
    document.getElementById('demo').addEventListener('click', function () {
      ownForm.hidden = true; own.setAttribute('aria-expanded', 'false');
      showCheck(document.getElementById('flatline-calls').textContent);
    });
    own.addEventListener('click', function () {
      ownForm.hidden = !ownForm.hidden; own.setAttribute('aria-expanded', String(!ownForm.hidden));
      if (!ownForm.hidden) document.getElementById('calls').focus();
    });
    ownForm.addEventListener('submit', function (e) { e.preventDefault(); showCheck(document.getElementById('calls').value); });
  }
})();
</script>
</body>
</html>
`;
  fs.mkdirSync(path.dirname(outHtmlPath), { recursive: true });
  fs.writeFileSync(outHtmlPath, html, "utf8");
  return outHtmlPath;
}
