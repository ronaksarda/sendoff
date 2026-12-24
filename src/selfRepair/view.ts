import fs from "node:fs";
import http from "node:http";
import { stripSvg } from "../bench/strip.js";
import { HEALTH_FILE, type Health } from "./checkup.js";
import { buildSentryTraceUrl } from "../sentry.js";
import { internWords } from "../sources/hn.js";
import { MISTAKES, type Mistake } from "./mistakes.js";
import type { PulseStrip, RepairProposal, RepairStore } from "./store.js";

const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const count = (s: PulseStrip): string => `${s.sameAnswer} of ${s.inputs} different questions got the same answer`;

export const HEALTH_CSS = `
.hp{--hp-ink:#1c2340;--hp-muted:#565d78;--hp-line:#d9dce8;--hp-grid:#f6d5d8;--hp-bad:#b3122a;--hp-good:#006a52;color:var(--hp-ink);max-width:1000px}
.hp h2{font-size:26px;line-height:1.2;margin:0 0 6px}.hp h3{font-size:16px;margin:22px 0 8px}
.hp p{max-width:70ch}.hp .hp-note{color:var(--hp-muted);font-size:14px}
.hp-row{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.2fr);gap:18px;align-items:center;padding:12px 0;border-top:1px solid var(--hp-line)}
.hp-row b{display:block;overflow-wrap:anywhere}
.hp-paper{border:1px solid var(--hp-grid);background:linear-gradient(90deg,var(--hp-grid) 1px,transparent 1px) 0 0/12px 12px,linear-gradient(var(--hp-grid) 1px,transparent 1px) 0 0/12px 12px,#fffafa}
.hp .strip{display:block;width:100%;height:64px;fill:none;stroke:var(--hp-ink)}.hp .strip path{stroke-width:2;vector-effect:non-scaling-stroke;stroke-linejoin:round}
.hp .strip.bad{stroke:var(--hp-bad)}.hp .strip.good{stroke:var(--hp-good)}
.hp-repair{border:2px solid var(--hp-ink);padding:22px;margin:20px 0;background:#fff}
.hp-two{display:grid;grid-template-columns:1fr 1fr;gap:18px}.hp-two>*{min-width:0}
.hp pre{white-space:pre-wrap;overflow-wrap:anywhere;font:12.5px/1.5 ui-monospace,Consolas,monospace;background:#f4f5fa;padding:12px;margin:0;max-height:420px;overflow:auto}
.hp-scroll{overflow-x:auto}.hp table{border-collapse:collapse;width:100%;font-size:14px}.hp th,.hp td{text-align:left;vertical-align:top;padding:8px 12px 8px 0;border-top:1px solid var(--hp-line);min-width:150px;font-weight:400}.hp thead th{font-weight:600}.hp td ul{margin:0;padding-left:18px}
.hp-actions{display:flex;flex-wrap:wrap;gap:10px;margin-top:18px}.hp-actions form{margin:0}
.hp button{font:inherit;font-weight:600;min-height:44px;padding:9px 18px;border:2px solid var(--hp-ink);border-radius:3px;background:#fff;color:var(--hp-ink);cursor:pointer}
.hp td details{max-width:70ch}.hp td summary{cursor:pointer}.wrong-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;border:0;margin:12px 0 0;padding:0}.wrong-row legend{font-size:13px;margin-bottom:6px;padding:0}
.hp button.hp-yes{background:#2438a8;border-color:#2438a8;color:#fff}
.hp :focus-visible{outline:3px solid #e08a1e;outline-offset:2px}
@media(max-width:720px){.hp-row,.hp-two{grid-template-columns:1fr}}`;

const facts = (list: string[]): string => (list.length ? `<ul>${list.map((f) => `<li>${esc(f)}</li>`).join("")}</ul>` : "Nothing found");

const postHtml = (post: string): string => `<details><summary>${esc(post.split("¶")[0]!.slice(0, 160))}</summary>${esc(post)}</details>`;

/** Every other post that gets a new answer. Nobody has checked these, so the person looks at them before approving. */
export function changedHtml(m: NonNullable<RepairProposal["mistakes"]>): string {
  if (m.changed.length === 0) return "<h3>Other posts</h3><p>No other post gets a new answer.</p>";
  const word = (internship: boolean): string => (internship ? "an internship" : "not an internship");
  return `<h3>Other posts that get a new answer (${m.changed.length})</h3><p>You have not marked these. Open a few and check them.</p>
<div class="hp-scroll"><table><thead><tr><th scope="col">Post</th><th scope="col">Before</th><th scope="col">With the repair</th></tr></thead><tbody>${m.changed.map((c) => `<tr><th scope="row">${postHtml(c.post)}</th><td>${word(c.was)}</td><td>${word(c.now)}</td></tr>`).join("")}</tbody></table></div>`;
}

/** The words of the job post behind "this is an internship", next to the Approve button. A polished email hides a wrong first step. */
export function evidenceHtml(post: string): string {
  const words = internWords(post);
  const sure = words.some((w) => w.whole);
  const verdict = sure ? "Read the marked words. Does the post really offer an internship?" : words.length ? "Careful: no word in this post says intern or internship. The letters only stand inside other words." : "Careful: this post does not contain the word intern or internship.";
  return `<div class="${sure ? "subcard" : "warn-box"}" role="note"><strong>Why Sendoff calls this an internship</strong>
<p style="color:inherit;margin:6px 0">${verdict}</p>${words.length ? `<ul class="bullets" style="color:inherit">${words.slice(0, 3).map((w) => `<li>…${esc(w.before)}<mark>${esc(w.word)}</mark>${esc(w.after)}…</li>`).join("")}</ul>` : ""}</div>`;
}

/** The buttons under a draft or a sent email. */
export function wrongButtons(id: number, tokenField: string, marked: Mistake[] = []): string {
  const kinds = Object.entries(MISTAKES).filter(([kind]) => !marked.some((m) => m.kind === kind));
  const done = marked.length ? `<p class="meta">You marked this as: ${marked.map((m) => esc(MISTAKES[m.kind].label)).join(", ")}.</p>` : "";
  if (kinds.length === 0) return done;
  return `${done}<form method="POST" action="/wrong/${id}">${tokenField}<fieldset class="wrong-row"><legend>Is something wrong? Say what, and Sendoff finds the step.</legend>
${kinds.map(([kind, m]) => `<button type="submit" name="kind" value="${kind}" class="btn-outline">${m.label}</button>`).join("")}
<input name="reason" maxlength="200" aria-label="For bad writing: what should Sendoff avoid?" placeholder="For bad writing: what to avoid (optional)" style="flex:1;min-width:220px;margin:0;"></fieldset></form>`;
}

/** An approval helps only when the page shows what to look at. */
export function openHtml(p: RepairProposal): string {
  if (p.open.total === 0) return "";
  if (p.mistakes) {
    return `<h3>You decide these</h3><p>The three repairs disagree about ${p.open.total} of ${p.questions} posts. Here are ${p.open.examples.length}.</p>
<div class="hp-scroll"><table><thead><tr><th scope="col">Post</th><th scope="col">This repair says</th><th scope="col">Another repair says</th></tr></thead><tbody>${p.open.examples.map((e) => `<tr><th scope="row">${postHtml(e.question)}</th><td>${esc(e.chosen.join())}</td><td>${esc(e.other.join())}</td></tr>`).join("")}</tbody></table></div>`;
  }
  return `<h3>You decide these</h3><p>The three repairs give different answers to ${p.open.total} of ${p.questions} questions. Here are ${p.open.examples.length}. Would you want these facts for these questions?</p>
<div class="hp-scroll"><table><thead><tr><th scope="col">Question</th><th scope="col">This repair</th><th scope="col">Another repair</th></tr></thead><tbody>${p.open.examples.map((e) => `<tr><th scope="row">${esc(e.question)}</th><td>${facts(e.chosen)}</td><td>${facts(e.other)}</td></tr>`).join("")}</tbody></table></div>`;
}

function repairHtml(p: RepairProposal, token: string, inService: boolean): string {
  const action = (verb: string, label: string, cls = ""): string =>
    `<form method="POST" action="/repair/${verb}/${p.id}"><input type="hidden" name="sessionToken" value="${esc(token)}"><button class="${cls}">${label}</button></form>`;
  const trial = p.trial;
  return `<section class="hp-repair" aria-label="Repair of ${esc(p.tool)}">
<h2>${p.status === "pending" ? `Sendoff wants to repair ${esc(p.tool)}` : inService ? `${esc(p.tool)}: repair in service` : `${esc(p.tool)}: approved, but not in service, because the tool has changed since`}</h2>
<p>${esc(p.cause)}</p>
${p.before ? `<div class="hp-two">
<div><h3>Before</h3><div class="hp-paper">${stripSvg(p.before.levels, count(p.before), "bad")}</div><p class="hp-note">${count(p.before)}.</p></div>
<div><h3>Trial with the fictional student</h3>${trial ? `<div class="hp-paper">${stripSvg(trial.levels, count(trial), trial.flat ? "bad" : "good")}</div><p class="hp-note">${count(trial)}. No email was sent.</p>` : "<p>No trial ran.</p>"}</div>
</div>` : ""}
${p.effect ? `<h3>What it does to the emails</h3><p>On the same ${p.effect.postings} fictional job ads, Sendoff wrote ${p.effect.after.emails} emails instead of ${p.effect.before.emails}. The word check doubts ${p.effect.after.suspect} of them, and ${p.effect.before.suspect} before.</p>` : ""}
<h3>What was checked, on ${p.questions} ${p.mistakes ? "posts" : "recorded questions"}</h3><ul>${p.checks.map((c) => `<li>${esc(c)}</li>`).join("")}</ul>
${p.mistakes ? changedHtml(p.mistakes) : ""}
${openHtml(p)}
<p class="hp-note">Nobody knows the right answers in advance, so these checks can be wrong. Read the code before you approve it.</p>
<div class="hp-two"><div><h3>Code now</h3><pre tabindex="0">${esc(p.oldCode)}</pre></div><div><h3>Repair, written by ${esc(p.model)}</h3><pre tabindex="0">${esc(p.newCode)}</pre></div></div>
<div class="hp-actions">${p.status === "pending" ? action("approve", "Approve the repair", "hp-yes") + action("reject", "Reject it") : action("undo", "Go back to the old code")}</div>
</section>`;
}

const VERDICT: Record<Health["tools"][number]["verdict"], string> = { alive: "Alive", flat: "Flat", flat_on_purpose: "Flat on purpose", too_few_calls: "Not enough calls" };

export function loadHealth(): Health | null {
  return fs.existsSync(HEALTH_FILE) ? (JSON.parse(fs.readFileSync(HEALTH_FILE, "utf8")) as Health) : null;
}

/** The health of every tool, and the repairs that wait for a person. */
export function healthPanel(store: RepairStore, token: string, health: Health | null = loadHealth(), mistakes: Mistake[] = [], note = ""): string {
  const said = (step: string): string => {
    const list = mistakes.filter((m) => m.step === step);
    if (list.length === 0) return "";
    const kinds = [...new Set(list.map((m) => m.kind))].map((k) => `${list.filter((m) => m.kind === k).length} × ${MISTAKES[k].label}`);
    const traces = [...new Set(list.map((m) => m.traceId).filter(Boolean))].slice(-3);
    return `<p class="hp-note">You marked: ${kinds.map(esc).join(", ")}.${traces.length ? ` Traces: ${traces.map((t) => `<a href="${esc(buildSentryTraceUrl(t))}" target="_blank" rel="noopener noreferrer">${esc(t.slice(0, 8))}</a>`).join(", ")}` : ""}</p>`;
  };
  const watched = new Set(health?.tools.map((t) => t.tool));
  const unwatched = [...new Set(mistakes.map((m) => m.step))].filter((s) => !watched.has(s));
  const open = store.list().filter((p) => p.status !== "rejected");
  return `<div class="hp">
${open.map((p) => repairHtml(p, token, store.active(p.tool)?.id === p.id)).join("\n")}
${note ? `<p role="status">${esc(note)}</p>` : ""}
<h2>Is every tool alive?</h2>
${
  health
    ? `<p>Last checkup: ${esc(health.checkedAt.slice(0, 16).replace("T", " "))} UTC. Each beat is one call, and its height shows which answer it got. Sentry gets only a mark for each question and answer, never your resume.</p>
${health.tools.map((t) => `<div class="hp-row"><div><b>${esc(t.tool)}</b>${VERDICT[t.verdict]}. ${esc(t.note)}${said(t.tool)}</div><div class="hp-paper">${stripSvg(t.strip.levels, count(t.strip), t.verdict === "flat" ? "bad" : "")}</div></div>`).join("\n")}`
    : "<p>No checkup yet. Run <code>npm run checkup</code>.</p>"
}
${unwatched.length ? `<h3>Mistakes in steps without a pulse</h3>${unwatched.map((s) => `<div class="hp-row"><div><b>${esc(s)}</b>${said(s)}</div></div>`).join("\n")}` : ""}
</div>`;
}

/** Handles the buttons. The caller has already checked the session token. Returns a message, or null for another path. */
export function handleRepairPost(pathname: string, store: RepairStore): string | null {
  const m = /^\/repair\/(approve|reject|undo)\/([a-f0-9]{8})$/.exec(pathname);
  if (!m) return null;
  try {
    if (m[1] === "undo") {
      store.undo(m[2]!);
      return "The old code is in service again.";
    }
    const p = store.decide(m[2]!, m[1] === "approve" ? "approved" : "rejected");
    return p.status === "approved" ? `Approved. ${p.tool} uses the repair from the next run.` : `Rejected. ${p.tool} stays as it was.`;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/** The pages hold the key for every button. A website that points its own name at this computer must not read them (DNS rebinding). */
export const isLocalHost = (req: http.IncomingMessage): boolean => /^(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(req.headers.host ?? "");

/** The same panel alone, without the inbox and the resume. It is for the benchmark and for demos. */
export function startHealthServer(opts: { store: RepairStore; port: number; token: string }): Promise<http.Server> {
  const server = http.createServer(async (req, res) => {
    if (!isLocalHost(req)) return void res.writeHead(403).end("Forbidden: open this page at 127.0.0.1.");
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "POST") {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      if (new URLSearchParams(Buffer.concat(chunks).toString("utf8")).get("sessionToken") !== opts.token) return void res.writeHead(403).end("Forbidden: missing or invalid session token.");
      const message = handleRepairPost(url.pathname, opts.store);
      if (message === null) return void res.writeHead(404).end("Not found");
      return void res.writeHead(303, { Location: `/?msg=${encodeURIComponent(message)}` }).end();
    }
    if (url.pathname !== "/") return void res.writeHead(404).end("Not found");
    const msg = url.searchParams.get("msg");
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sendoff checkup</title><style>body{margin:0;padding:32px 24px;font:16px/1.5 system-ui,"Segoe UI",sans-serif}.hp{margin:0 auto}${HEALTH_CSS}.msg{max-width:1000px;margin:0 auto 18px;padding:12px 16px;background:#e3f4ee;box-sizing:border-box}</style></head><body>${msg ? `<p class="msg" role="status">${esc(msg)}</p>` : ""}${healthPanel(opts.store, opts.token)}</body></html>`);
  });
  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(opts.port, "127.0.0.1", () => resolve(server));
  });
}
