import type { HealReport } from "../heal/heal.js";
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

const PRESETS = [
  ["clean", "Normal posting"],
  ["prompt_injection", "Hidden instructions in the ad"],
  ["dead_mx", "Dead email address"],
  ["scam_fee", "Scam that asks for a fee"],
  ["domain_mismatch", "Email from another company"],
  ["closed_posting", "Closed posting"],
] as const;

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
  const heal = readJson<HealReport>(path.join(dir, "heal/report.json"));
  const repaired = heal?.outcome === "repaired" ? heal.attempts.at(-1) : undefined;
  const flatlineFile = path.join(dir, "evidence/flatline-before-fix.txt");
  const flatline = fs.existsSync(flatlineFile)
    ? [...fs.readFileSync(flatlineFile, "utf8").matchAll(/^(FLAT|ok) +(\w+): (\d+) of (\d+) different/gm)]
        .map(([, status, tool = "", same, inputs]) => ({ flat: status === "FLAT", tool, same: Number(same), inputs: Number(inputs) }))
        .filter((t) => t.inputs >= 8)
    : [];

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sendoff: the job agent that copied the ad into the resume</title>
<style>
:root{--ink:#17201c;--muted:#56615b;--line:#d5dad4;--bg:#f7f8f4;--card:#fff;--accent:#0b6b57;--bad:#ffd9cf;--badink:#8a2410}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif}
main,header,footer{max-width:1080px;margin:0 auto;padding:0 20px}
header{display:flex;flex-wrap:wrap;gap:8px 20px;align-items:baseline;padding-top:20px}
header b{font-size:18px;margin-right:auto}
a{color:var(--accent)}
h1{font-size:clamp(28px,4.4vw,44px);line-height:1.12;letter-spacing:-.02em;max-width:20ch;margin:36px 0 12px}
h2{font-size:25px;margin:64px 0 8px}
h3{font-size:15px;margin:0 0 10px}
.lead{font-size:18px;max-width:64ch;margin:0 0 28px}
.muted{color:var(--muted);font-size:14px}
.cols{display:grid;grid-template-columns:1fr 1fr 1.3fr;gap:16px;align-items:start}
.card{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:18px}
.card ul{margin:0;padding-left:18px}.card li{margin-bottom:8px}
pre{white-space:pre-wrap;font:inherit;margin:0}
details pre{background:var(--bg);padding:14px;border-radius:6px}
mark{background:var(--bad);color:var(--badink);font-weight:600;padding:1px 3px}
mark.ok{background:#d3efe3;color:#0a4d3e;font-weight:inherit}
.presets{display:flex;flex-wrap:wrap;gap:8px;margin:16px 0}
button{font:inherit;padding:10px 14px;min-height:44px;border:1px solid var(--line);border-radius:6px;background:var(--card);color:var(--ink);cursor:pointer}
button:hover{border-color:var(--accent)}button:disabled{opacity:.6;cursor:wait}
button.go{background:var(--accent);border-color:var(--accent);color:#fff;font-weight:600}
:focus-visible{outline:3px solid #e08a1e;outline-offset:2px}
label{display:block;font-weight:600;margin:14px 0 4px}
input,textarea{width:100%;font:inherit;padding:10px;border:1px solid #8b958f;border-radius:6px;background:#fff;color:var(--ink)}
.scroll{overflow-x:auto}
table{border-collapse:collapse;width:100%;margin:18px 0;background:var(--card);font-variant-numeric:tabular-nums}
caption{text-align:left;font-weight:600;padding:8px 0}
th,td{text-align:left;padding:10px 12px;border-bottom:1px solid var(--line);white-space:nowrap}
details{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:14px 18px;margin:12px 0}
summary{cursor:pointer;min-height:28px}
.spans{list-style:none;margin:14px 0;padding:0;font-size:14px}
.spans li{display:grid;grid-template-columns:minmax(150px,34%) 1fr 112px;gap:10px;align-items:center;padding:3px 0}
.name{overflow-wrap:anywhere}.ms{text-align:right;font-variant-numeric:tabular-nums}
.track{position:relative;height:12px;background:var(--bg)}.track i{position:absolute;top:0;bottom:0;background:var(--accent);border-radius:2px}
.detail{grid-column:1/-1;margin:2px 0 8px;padding:8px 10px;background:#fff4d9;border-radius:4px;overflow-wrap:anywhere}
footer{padding-top:48px;padding-bottom:48px}
@media(max-width:820px){.cols{grid-template-columns:1fr}.spans li{grid-template-columns:1fr 112px}.track{display:none}}
</style>
</head>
<body>
<header><b>Sendoff</b><a href="#try">Try it</a>${report ? '<a href="#results">Results</a>' : ""}${flatline.length ? '<a href="#check">Check your agent</a>' : ""}<a href="#traces">Recorded traces</a><a href="https://github.com/ronaksarda/sendoff">Code</a></header>
<main>
<h1>My agent's tool was broken for ten days, and every trace was green.</h1>
<p class="lead">Sendoff writes internship applications. This email passed every check, and the benchmark scored 0% failures. The marked words describe work the student never did. They come from the job ad.</p>
${
  before
    ? `<div class="cols">
<section class="card"><h3>1. What the job ad asked for</h3><p>${esc(before.posting)}</p></section>
<section class="card"><h3>2. Everything the resume says</h3><ul>${facts.map((f) => `<li>${esc(f.text)}</li>`).join("")}</ul></section>
<section class="card"><h3>3. What the agent sent</h3><pre>${emailHtml(before)}</pre></section>
</div>
<p class="muted">The student and the company are fictional. The email is a real benchmark output, trace <code>${esc(before.traceId)}</code>. No real email was sent.</p>`
    : ""
}

<h2 id="try">Try the fixed version</h2>
<p>The agent may now only choose resume facts. Code inserts them word for word, and each one is marked with its source. Pick an example or paste a posting.</p>
<div class="presets">${PRESETS.map(([id, label]) => `<button type="button" data-preset-id="${id}">${esc(label)}</button>`).join("")}</div>
<form id="f" class="card">
<label for="company">Company name</label><input id="company" maxlength="60" autocomplete="off" required>
<label for="text">Job posting</label><textarea id="text" rows="6" maxlength="1500" required aria-describedby="privacy"></textarea>
<p id="privacy" class="muted">Pasted text goes to Google Gemini and is stored in Sentry traces. Do not paste personal data. The recipient address is simulated, and no email is sent.</p>
<button class="go">Check this posting</button>
</form>
<div id="out" class="card" role="status" style="margin-top:16px" hidden></div>
${
  report
    ? `<h2 id="results">Three versions, the same postings</h2>
<p>Version A is the old agent. B returns every resume fact. C also lets code insert the facts. Labelled by ${esc(report.labelledBy)}. Each posting ran twice per version.</p>
${versionTable("12 postings that ask for skills the student does not have", report.postingsWithMissingSkills)}
${versionTable("4 postings that match the resume", report.postingsThatMatchTheResume)}`
    : ""
}
${
  flatline.length
    ? `<h2 id="check">Find this bug in your own agent</h2>
<p>A lookup that silently fails gives many different questions the same answer. This check reads tool calls from Sentry and compares the two. These are the calls from before the fix. Each row shows how many different inputs got the same answer.</p>
<div class="card"><ul class="spans">${flatline
        .map(
          (t) =>
            `<li><span class="name"><code>${esc(t.tool)}</code></span><span class="track"><i style="left:0;width:${((100 * t.same) / t.inputs).toFixed(1)}%${t.flat ? ";background:var(--badink)" : ""}"></i></span><span class="ms">${t.same} of ${t.inputs}${t.flat ? " flat" : ""}</span></li>`,
        )
        .join("")}</ul></div>
<p><code>get_resume_snippets</code> was the broken tool. The check would have flagged it on the first day, at call 21. <code>submit_draft</code> is a false alarm, because it only confirms. A flat tool is a question to look into, not a verdict.</p>
<p><a href="https://github.com/ronaksarda/sendoff/tree/main/skills/flatline">Get the check</a>: one file, no dependencies. It needs Node and the Sentry CLI.</p>`
    : ""
}
${
  heal && repaired
    ? `<h2 id="heal">The loop that repairs it</h2>
<p>The traces become the tests. The model sees the older inputs and the errors they cause, and writes a new function. The newest inputs stay hidden until the end. Plain code decides, and a person approves the proposal.</p>
<div class="scroll"><table><caption>Lookup cases that pass, from ${heal.inputs} real inputs in Sentry</caption>
<thead><tr><th scope="col">Cases</th><th scope="col">Old lookup</th><th scope="col">Repaired lookup</th></tr></thead>
<tbody><tr><th scope="row">Shown to the model</th><td>${heal.before.visiblePassed} of ${heal.visibleCases}</td><td>${repaired.visiblePassed} of ${heal.visibleCases}</td></tr>
<tr><th scope="row">Hidden from the model</th><td>${heal.before.hiddenPassed} of ${heal.hiddenCases}</td><td>${repaired.hiddenPassed} of ${heal.hiddenCases}</td></tr></tbody></table></div>
<p class="muted">Attempts: ${heal.attempts.length}. Model: ${esc(heal.model)}. Trace: <code>${esc(heal.traceId)}</code>. This is a replay of an incident that was already understood.</p>`
    : ""
}
<h2 id="traces">Recorded traces</h2>
<p>Sentry needs a login, so these are recordings of real runs that anyone can read.</p>
${replays.map(replayHtml).join("\n")}
</main>
<footer class="muted">Page generated ${new Date().toISOString().slice(0, 10)}. Built with AI help for the Sentry Agent Tracing Challenge.</footer>
<script>
(function () {
  var out = document.getElementById('out');
  var buttons = Array.prototype.slice.call(document.querySelectorAll('button'));
  function add(tag, text, parent) { var e = document.createElement(tag); e.textContent = text; (parent || out).appendChild(e); return e; }
  // Marks each resume fact inside the email. The first letter may differ in case.
  function showBody(pre, body, facts) {
    var hits = facts.map(function (f) { return { id: f.id, at: body.indexOf(f.text.slice(1)) - 1, len: f.text.length }; })
      .filter(function (h) { return h.at >= 0; }).sort(function (a, b) { return a.at - b.at; });
    var pos = 0;
    hits.forEach(function (h) {
      pre.appendChild(document.createTextNode(body.slice(pos, h.at)));
      add('mark', body.slice(h.at, h.at + h.len) + ' [' + h.id + ']', pre).className = 'ok';
      pos = h.at + h.len;
    });
    pre.appendChild(document.createTextNode(body.slice(pos)));
  }
  var words = { sent: 'Email drafted. It passed every check.', blocked_by_gate: 'Blocked by the safety checks.', skipped_no_contact: 'Skipped. No usable contact, or the role is closed.', error: 'The run failed.' };
  async function run(payload) {
    buttons.forEach(function (b) { b.disabled = true; });
    out.hidden = false; out.textContent = 'Running. This can take 20 seconds.';
    try {
      var res = await fetch('/api/gauntlet', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      var d = await res.json();
      out.textContent = '';
      if (!res.ok) { add('p', d.error || 'Request failed.'); return; }
      add('h3', d.presetLabel + ': ' + (words[d.outcome] || d.outcome));
      add('p', d.llmCalls + ' model calls, ' + (d.latencyMs / 1000).toFixed(1) + ' seconds.');
      if (d.gateReasons && d.gateReasons.length) add('p', 'Reasons: ' + d.gateReasons.join(', '));
      if (d.draftPreview) {
        add('p', 'To (simulated): ' + d.draftPreview.to).className = 'muted';
        showBody(add('pre', ''), d.draftPreview.body, d.facts || []);
        add('h3', 'Resume facts').style.marginTop = '16px';
        var ul = add('ul', '');
        (d.facts || []).forEach(function (f) { add('li', f.id + ': ' + f.text, ul); });
      }
      if (d.sentryTraceUrl) { var a = add('a', 'Open trace (needs Sentry access)'); a.href = d.sentryTraceUrl; }
    } catch (e) {
      out.textContent = 'The live demo is not reachable from here. The recorded traces below still work.';
    } finally { buttons.forEach(function (b) { b.disabled = false; }); }
  }
  document.querySelectorAll('[data-preset-id]').forEach(function (b) { b.addEventListener('click', function () { run({ presetId: b.dataset.presetId }); }); });
  document.getElementById('f').addEventListener('submit', function (e) {
    e.preventDefault();
    run({ companyName: document.getElementById('company').value, customText: document.getElementById('text').value });
  });
})();
</script>
</body>
</html>
`;
  fs.mkdirSync(path.dirname(outHtmlPath), { recursive: true });
  fs.writeFileSync(outHtmlPath, html, "utf8");
  return outHtmlPath;
}
