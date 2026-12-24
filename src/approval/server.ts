import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { generateApplyPack } from "../agent/applyPack.js";
import { handleAgentChat } from "../agent/chat.js";
import { evaluateSendGate } from "../agent/gate.js";
import { runApplicationPipeline } from "../agent/pipeline.js";
import {
  deriveReflectionRules,
  emitSelfImproveQualitySpan,
  scoreDraftQuality,
  tailorResumeForPosting,
} from "../agent/reflector.js";
import { deriveEditRule, type LearnedRule } from "../agent/selfImprove.js";
import { findBestContact } from "../contacts/finder.js";
import { sendGmailApproved } from "../email/mailerGmail.js";
import { checkEmailSyntax, verifyEmailMx } from "../email/verify.js";
import { researchCompany } from "../sources/companyResearch.js";
import { extractPostingFields } from "../matching/extractor.js";
import { evaluatePostingMatch } from "../matching/matcher.js";
import {
  loadPreferences,
  savePreferences,
  type EmailTone,
  type UserPreferences,
  type WorkModePref,
} from "../matching/preferences.js";
import { getModel } from "../models.js";
import { RepairStore } from "../selfRepair/store.js";
import { isMistakeKind, MIN_MISTAKES, MISTAKES, repairReader, reportMistake, withoutPeople, type Mistake } from "../selfRepair/mistakes.js";
import { originalSource } from "../selfRepair/tools.js";
import { evidenceHtml, handleRepairPost, HEALTH_CSS, healthPanel, isLocalHost, wrongButtons } from "../selfRepair/view.js";
import type { Propose } from "../loop/repair.js";
import { buildSentryTraceUrl, reportAgentIssue, Sentry } from "../sentry.js";
import { appendReportedPosting, handleCheckPosting } from "../trust/checkApi.js";
import type { Contact, FakePersona, Posting } from "../types.js";
import type { LiveQueueStore, QueuedItem } from "./queue.js";
import {
  esc,
  extractPostingEmail,
  isEmailDomainMismatch,
  loadBenchmarkData,
  loadSelfImproveData,
  plainExcerpt,
  renderBenchmarkTab,
  renderContactCard,
  renderPipelineBar,
  renderSelfImproveComparison,
  type ManualContactEntry,
} from "./views.js";

const COLLECTED_PATH = path.resolve("data/live/collected.json");
const RESUME_PATH = path.resolve("data/resume.private.json");
const LIVE_LOG_PATH = path.resolve("logs/live/runs.jsonl");

type TabName = "matches" | "queue" | "health" | "improve" | "sentry" | "setup";

function loadCollected(): Array<Posting & { extractedEmails?: string[] }> {
  if (!fs.existsSync(COLLECTED_PATH)) return [];
  try {
    return JSON.parse(fs.readFileSync(COLLECTED_PATH, "utf8")) as Array<
      Posting & { extractedEmails?: string[] }
    >;
  } catch {
    return [];
  }
}

function loadResume(): FakePersona | null {
  if (!fs.existsSync(RESUME_PATH)) return null;
  try {
    return JSON.parse(fs.readFileSync(RESUME_PATH, "utf8")) as FakePersona;
  } catch {
    return null;
  }
}

function renderPage(opts: {
  items: QueuedItem[];
  collected: Array<Posting & { extractedEmails?: string[] }>;
  resume: FakePersona | null;
  prefs: UserPreferences;
  learnedRules: LearnedRule[];
  generationMetrics: import("./queue.js").GenerationMetric[];
  manualContacts: Map<string, ManualContactEntry>;
  isCompanySkipped: (company: string, postingUrl: string) => boolean;
  dryRun: boolean;
  sendsToday: number;
  cap: number;
  sessionToken: string;
  activeTab?: string | null;
  message?: string;
  repairs: RepairStore;
  sent: QueuedItem[];
  mistakes: Array<Mistake & { queueId: number }>;
  repairNote: string;
}): string {
  const {
    items,
    collected,
    resume,
    prefs,
    learnedRules,
    manualContacts,
    isCompanySkipped,
    dryRun,
    sendsToday,
    cap,
    sessionToken,
    activeTab,
    message,
    repairs,
  } = opts;
  const tokenField = `<input type="hidden" name="sessionToken" value="${esc(sessionToken)}">`;
  const repairsWaiting = repairs.list().filter((p) => p.status === "pending").length;

  const evaluated = collected
    .filter((p) => !isCompanySkipped(p.company, p.url))
    .map((p) => {
      const { fields } = extractPostingFields(p);
      const decision = evaluatePostingMatch(p, fields, prefs);
      return { posting: p, fields, decision };
    });

  const matches = evaluated
    .filter((e) => e.decision.passed)
    .sort((a, b) => b.decision.score - a.decision.score);
  const hidden = evaluated.filter((e) => !e.decision.passed);

  const validTabs: TabName[] = ["matches", "queue", "health", "improve", "sentry", "setup"];
  const defaultTab: TabName =
    activeTab && validTabs.includes(activeTab as TabName)
      ? (activeTab as TabName)
      : !resume
        ? "setup"
        : items.length > 0
          ? "queue"
          : "matches";

  const cards = items
    .map((item) => {
      const domainMismatch = isEmailDomainMismatch(item.to, item.postingUrl);
      const contactCard = renderContactCard({
        company: item.company,
        postingUrl: item.postingUrl,
        email: item.to,
        source: item.provenance,
        verificationNote: item.verificationNote,
        domainMismatch,
      });
      const guessedWarn =
        item.provenance === "guessed"
          ? `<div class="warn-box">Guessed address. MX check passed, but the mailbox may not exist.</div>`
          : "";
      const packHtml = item.applyPack
        ? `<div class="subcard">
            <div class="subcard-head"><strong>ATS Apply Pack</strong> <a href="${esc(item.applyPack.atsUrl)}" target="_blank" rel="noopener noreferrer">Open ATS ↗</a></div>
            <p class="meta"><strong>Why company:</strong> <span id="why-${item.id}">${esc(item.applyPack.whyCompany)}</span> <button type="button" class="btn-chip" onclick="navigator.clipboard?.writeText(document.getElementById('why-${item.id}').textContent)">Copy</button></p>
            <p class="meta"><strong>Relevant project:</strong> <span id="proj-${item.id}">${esc(item.applyPack.relevantProject)}</span> <button type="button" class="btn-chip" onclick="navigator.clipboard?.writeText(document.getElementById('proj-${item.id}').textContent)">Copy</button></p>
            <ul class="bullets">${item.applyPack.resumeBulletsToHighlight.map((b) => `<li>${esc(b)}</li>`).join("")}</ul>
          </div>`
        : "";
      const resumeBullets = resume ? Object.values(resume.snippets).flat() : [];
      const quality = scoreDraftQuality(
        { to: item.to, subject: item.subject, body: item.body },
        {
          id: String(item.id),
          company: item.company,
          title: "",
          url: item.postingUrl,
          text: "",
          companySiteText: "",
        },
        resumeBullets,
      );
      return `
      <section class="card">
        <div class="card-head" style="margin-bottom:12px;">
          <div>
            <h3>${esc(item.company)}</h3>
            <p class="mono muted" style="margin:2px 0 0;"><a href="${esc(item.postingUrl)}" target="_blank" rel="noopener noreferrer">Posting ↗</a></p>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <span class="pill ${quality.qualityScore >= 80 ? "mint" : "amber"}">${quality.qualityScore}/100 · ${quality.wordCount}w · ${quality.slopCount} slop</span>
            <span class="pill ${item.gatePass ? "mint" : "rose"}">${item.gatePass ? "Gate Pass" : "Gate Blocked"}</span>
          </div>
        </div>
        ${contactCard}
        ${!item.gatePass ? `<p class="err-text" style="margin-top:8px;">Blocked: ${esc(item.gateReasons.join(", "))}</p>` : ""}
        ${guessedWarn}
        ${packHtml}
        <form method="POST" action="/approve/${item.id}" class="stack">
          ${tokenField}
          <label>Subject<input name="subject" value="${esc(item.subject)}"></label>
          <label>Body<textarea name="body" rows="6">${esc(item.body)}</textarea></label>
          ${item.readerPost ? evidenceHtml(item.readerPost) : ""}
          <div class="row-actions">
            <button type="submit" class="btn-pill">Approve &amp; ${dryRun ? "Dry-Run Send" : "Send via Gmail"} →</button>
            <a class="btn-outline" href="mailto:${encodeURIComponent(item.to)}" onclick="const f=this.closest('form');this.href='mailto:${encodeURIComponent(item.to)}?subject='+encodeURIComponent(f.subject.value)+'&amp;body='+encodeURIComponent(f.body.value.replace(/\\r?\\n/g,'\\r\\n'))">Open in my mail app</a>
          </div>
        </form>
        <form method="POST" action="/sent/${item.id}" class="row-actions" style="margin-top:10px;">
          ${tokenField}
          <button type="submit" class="btn-outline">I sent this myself</button>
        </form>
        ${wrongButtons(item.id, tokenField)}
      </section>`;
    })
    .join("\n");

  const sentCards = opts.sent
    .map(
      (item) => `<details class="card drawer">
        <summary><strong>${esc(item.company)}</strong> · ${esc(item.subject)} <span class="muted">${esc((item.decidedAt ?? item.queuedAt).slice(0, 10))}</span></summary>
        <p class="meta"><a href="${esc(item.postingUrl)}" target="_blank" rel="noopener noreferrer">Posting ↗</a>${item.traceId ? ` · <a href="${esc(buildSentryTraceUrl(item.traceId))}" target="_blank" rel="noopener noreferrer">Trace ↗</a>` : ""}</p>
        <p style="white-space:pre-wrap;">${esc(item.body)}</p>
        ${wrongButtons(item.id, tokenField, opts.mistakes.filter((m) => m.queueId === item.id))}
      </details>`,
    )
    .join("\n");

  const resumeSummary = resume
    ? `<p class="ok-text">Ready: <strong>${esc(resume.name)}</strong> (${esc(resume.email)}) — ${esc(resume.school)}</p>`
    : `<p class="warn-text">Missing <code>data/resume.private.json</code>. Save locally below (gitignored) to enable drafting.</p>`;

  const defaultBullets = resume
    ? Object.values(resume.snippets).flat().join("\n")
    : "";

  const matchListItems = matches
    .map(({ posting: p, fields, decision }, idx) => {
      const scopeLabel =
        fields.remoteScope === "unclear"
          ? "Remote unclear"
          : fields.remoteScope.replace("_", " ");
      const scopeTone = fields.remoteScope === "unclear" ? "amber" : "";
      return `<button type="button" class="list-item ${idx === 0 ? "selected" : ""}" onclick="selectMatch(${idx}, this)">
        <div class="list-top">
          <strong>${esc(p.company)}</strong>
          <span class="score-pill">${decision.score}%</span>
        </div>
        <div class="list-sub">${esc(p.title)}</div>
        <div style="margin-top:6px;"><span class="pill ${scopeTone}">${esc(scopeLabel)}</span></div>
      </button>`;
    })
    .join("\n");

  const matchDetailPanels = matches
    .map(({ posting: p, decision }, idx) => {
      const manual = manualContacts.get(p.id);
      const postingEmail = manual?.email ?? extractPostingEmail(p.text, p.extractedEmails);
      const mismatch = postingEmail
        ? manual?.domainMismatch ?? isEmailDomainMismatch(postingEmail, p.url)
        : false;
      const pipelineBar = renderPipelineBar({
        hasContact: Boolean(postingEmail),
        mxOk: manual ? manual.mxOk : postingEmail ? null : null,
        domainMismatch: mismatch,
      });
      const contactCard = renderContactCard({
        company: p.company,
        postingUrl: p.url,
        email: postingEmail,
        ...(manual?.name ? { name: manual.name } : {}),
        ...(manual?.title ? { title: manual.title } : {}),
        source: manual ? "manual" : "posting",
        verificationNote: manual
          ? manual.verificationNote
          : postingEmail
            ? "Syntax valid · MX checked on Draft"
            : "No email found",
        domainMismatch: mismatch,
        postingId: p.id,
        tokenField,
      });
      const badges = decision.badges
        .map((b) => `<span class="pill ${b === "Remote unclear" ? "amber" : ""}">${esc(b)}</span>`)
        .join(" ");
      const ruleHtml = decision.ruleChecks
        .map(
          (r) =>
            `<li><code>${esc(r.rule)}</code> · <strong class="${r.passed ? "ok-text" : "err-text"}">${r.passed ? "PASS" : "FAIL"}</strong> <span class="muted">${esc(r.detail)}</span></li>`,
        )
        .join("");
      return `<div class="detail-pane ${idx === 0 ? "active" : ""}" data-idx="${idx}">
        <div class="card-head">
          <div>
            <div class="eyebrow">Matched Role</div>
            <h2 style="margin:2px 0 4px;">${esc(p.company)}</h2>
            <p class="muted" style="margin:0;">${esc(p.title)} · <a href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">Open posting ↗</a></p>
          </div>
          <div style="text-align:right;">
            <div class="score-big">${decision.score}<span>/100</span></div>
            <div style="font-size:11px;color:var(--muted);">Reply chance</div>
          </div>
        </div>
        ${pipelineBar}
        <div style="margin:12px 0;display:flex;gap:6px;flex-wrap:wrap;">${badges}</div>
        <p class="reason-box">${esc(decision.reason)}</p>
        <div style="margin:14px 0;">${contactCard}</div>
        <div class="row-actions" style="margin:16px 0;">
          <form method="POST" action="/draft/${encodeURIComponent(p.id)}">
            ${tokenField}
            <button type="submit" class="btn-pill" ${resume ? "" : "disabled"}>Draft with AI →</button>
          </form>
          <form method="POST" action="/apply-pack/${encodeURIComponent(p.id)}">
            ${tokenField}
            <button type="submit" class="btn-outline" ${resume ? "" : "disabled"}>ATS Apply Pack</button>
          </form>
        </div>
        <div class="subcard" style="margin:12px 0;">
          <div class="subcard-head"><strong>Not for you?</strong> <span class="muted">Hides this company. It does not change how Sendoff matches other jobs.</span></div>
          <form method="POST" action="/feedback/${encodeURIComponent(p.id)}" style="margin-top:8px;">
            ${tokenField}
            <button type="submit" class="btn-chip" style="background:var(--rose-bg);color:var(--rose-ink);padding:6px 12px;">Hide this company</button>
          </form>
        </div>
        <div class="subcard">
          <div class="subcard-head"><strong>Posting Excerpt</strong></div>
          <p class="meta">${esc(plainExcerpt(p.text, 420))}</p>
        </div>
        ${
          resume
            ? (() => {
                const tailored = tailorResumeForPosting(p, resume, 3);
                return `<div class="subcard">
                  <div class="subcard-head">
                    <strong>Tailored Resume Highlights</strong>
                    <span class="muted">${esc(tailored.matchedKeywords.join(", ") || "general fit")}</span>
                  </div>
                  <ul class="bullets">${tailored.bullets.map((b) => `<li>${esc(b)}</li>`).join("")}</ul>
                </div>`;
              })()
            : ""
        }
        <details class="drawer">
          <summary>Matched skills (${decision.matchedSkills.length}) &amp; 7 deterministic rule checks</summary>
          <p class="meta" style="margin-top:8px;">Skills: <code>${esc(decision.matchedSkills.join(", ") || "none")}</code></p>
          <ul class="rule-list">${ruleHtml}</ul>
        </details>
      </div>`;
    })
    .join("\n");

  const hiddenRows = hidden
    .map(
      ({ posting: p, decision }) =>
        `<li><strong>${esc(p.company)}</strong> <span class="muted">(${esc(p.title)})</span> — ${esc(decision.hideReasons.join("; "))}</li>`,
    )
    .join("\n");

  const rulesHtml = learnedRules
    .map(
      (r) => `<div class="rule-card">
        <div>
          <span class="pill ${r.signal === "human_edit" ? "mint" : r.signal === "human_reject" ? "amber" : ""}">${esc(r.signal)}</span>
          <span class="muted mono" style="margin-left:8px;">from ${esc(r.sourceCompany)}</span>
          <p style="margin:6px 0 0;font-size:14px;">${esc(r.ruleText)}</p>
        </div>
        <form method="POST" action="/rules/delete/${r.id}">
          ${tokenField}
          <button type="submit" class="btn-chip">Remove</button>
        </form>
      </div>`,
    )
    .join("\n");

  const benchmarkReport = loadBenchmarkData();
  const selfImproveData = loadSelfImproveData();
  const selfImproveComparisonHtml = renderSelfImproveComparison(selfImproveData);
  const benchmarkTabHtml = renderBenchmarkTab(benchmarkReport, selfImproveData, {
    learnedRulesCount: learnedRules.length,
    generationMetrics: opts.generationMetrics,
  });

  return `<!doctype html>
<html lang="en" data-type="software">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Sendoff — Internship Agent</title>
  <style>${HEALTH_CSS}
    :root { --bg:#F7F7F5; --card:#FFFFFF; --chrome:#FAFAFA; --pill:#EFEFED; --border:rgba(15,23,42,0.09); --ink:#0F172A; --muted:#64748B; --mint-bg:#CCFBF1; --mint-ink:#0F766E; --amber-bg:#FEF3C7; --amber-ink:#B45309; --rose-bg:#FEE2E2; --rose-ink:#B91C1C; --accent:#0F766E; }
    * { box-sizing:border-box; }
    body { margin:0; font-family:-apple-system,BlinkMacSystemFont,"Inter","Segoe UI",sans-serif; background:var(--bg); color:var(--ink); line-height:1.55; -webkit-font-smoothing:antialiased; }
    a { color:var(--ink); text-decoration:underline; text-underline-offset:3px; text-decoration-color:rgba(15,23,42,0.22); }
    a:hover { text-decoration-color:var(--ink); }
    code, .mono { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:12px; }
    .num { font-variant-numeric:tabular-nums; }
    .topbar { position:sticky; top:0; z-index:20; background:rgba(247,247,245,0.92); backdrop-filter:blur(12px); border-bottom:1px solid var(--border); }
    .topbar-inner { max-width:1240px; margin:0 auto; padding:12px 24px; display:flex; align-items:center; justify-content:space-between; gap:16px; flex-wrap:wrap; }
    .brand { display:flex; align-items:center; gap:10px; font-size:16px; font-weight:700; letter-spacing:-0.025em; }
    .brand-icon { width:26px; height:26px; border-radius:7px; background:var(--ink); color:#fff; display:inline-flex; align-items:center; justify-content:center; font-size:13px; font-weight:700; position:relative; }
    .brand-icon::after { content:""; width:5px; height:5px; border-radius:50%; background:#14B8A6; position:absolute; bottom:4px; right:4px; }
    .tabs { display:flex; gap:4px; background:var(--pill); padding:4px; border-radius:999px; flex-wrap:wrap; }
    .tab-btn { background:transparent; border:none; color:var(--muted); padding:6px 14px; border-radius:999px; cursor:pointer; font-size:13px; font-weight:500; transition:all .15s ease; }
    .tab-btn:hover { color:var(--ink); }
    .tab-btn.active { background:var(--card); color:var(--ink); box-shadow:0 1px 2px rgba(15,23,42,0.08); }
    .status-pills { display:flex; gap:6px; align-items:center; flex-wrap:wrap; }
    .pill { display:inline-flex; align-items:center; padding:3px 10px; border-radius:999px; font-size:11px; font-weight:600; background:var(--pill); color:var(--ink); letter-spacing:0.01em; }
    .pill.mint { background:var(--mint-bg); color:var(--mint-ink); }
    .pill.amber { background:var(--amber-bg); color:var(--amber-ink); }
    .pill.rose { background:var(--rose-bg); color:var(--rose-ink); }
    .shell { max-width:1240px; margin:0 auto; padding:24px 24px 72px; }
    .panel { display:none; animation:fadeIn .14s ease; }
    .panel.active { display:block; }
    @keyframes fadeIn { from { opacity:0; transform:translateY(2px); } to { opacity:1; transform:none; } }
    .split { display:grid; grid-template-columns:340px 1fr; gap:20px; align-items:start; }
    @media (max-width:860px) { .split { grid-template-columns:1fr; } }
    .master-list { max-height:76vh; overflow-y:auto; display:flex; flex-direction:column; gap:8px; padding-right:4px; }
    .list-item { text-align:left; width:100%; background:var(--card); border:1px solid var(--border); border-radius:12px; padding:14px 16px; cursor:pointer; transition:transform .14s ease, border-color .14s ease, box-shadow .14s ease; }
    .list-item:hover { transform:translateY(-2px); border-color:rgba(15,23,42,0.22); box-shadow:0 4px 12px rgba(15,23,42,0.04); }
    .list-item.selected { border-color:var(--ink); box-shadow:0 4px 14px rgba(15,23,42,0.07); }
    .list-top { display:flex; justify-content:space-between; align-items:center; gap:8px; font-size:14px; }
    .list-sub { font-size:12px; color:var(--muted); margin-top:2px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
    .score-pill { font-variant-numeric:tabular-nums; font-size:11px; font-weight:700; padding:2px 8px; border-radius:999px; background:var(--mint-bg); color:var(--mint-ink); }
    .detail-pane { display:none; background:var(--card); border:1px solid var(--border); border-radius:16px; padding:24px; box-shadow:0 1px 3px rgba(15,23,42,0.04); }
    .detail-pane.active { display:block; }
    .score-big { font-size:28px; font-weight:600; letter-spacing:-0.03em; font-variant-numeric:tabular-nums; }
    .score-big span { font-size:14px; color:var(--muted); font-weight:400; }
    .eyebrow { font-size:11px; font-weight:700; text-transform:uppercase; letter-spacing:0.07em; color:var(--muted); }
    .pipeline-bar { display:flex; align-items:center; gap:6px; flex-wrap:wrap; margin:14px 0 4px; padding:10px 12px; background:var(--chrome); border:1px solid var(--border); border-radius:12px; }
    .pipe-step { font-size:11px; font-weight:600; padding:3px 9px; border-radius:999px; background:var(--pill); color:var(--muted); }
    .pipe-step.done { background:var(--mint-bg); color:var(--mint-ink); }
    .pipe-step.warn { background:var(--amber-bg); color:var(--amber-ink); }
    .pipe-step.err { background:var(--rose-bg); color:var(--rose-ink); }
    .pipe-arrow { color:var(--muted); font-size:11px; }
    .contact-card { background:var(--chrome); border:1px solid var(--border); border-radius:14px; padding:14px 16px; }
    .contact-head { display:flex; align-items:center; gap:12px; }
    .contact-name { font-size:14px; font-weight:600; }
    .contact-meta { margin-top:10px; font-size:12px; color:var(--muted); display:grid; gap:3px; }
    .manual-contact-form { margin-top:12px; padding-top:12px; border-top:1px solid var(--border); }
    .grid-3 { display:grid; grid-template-columns:1fr 1fr 1.3fr; gap:10px; }
    @media (max-width:680px) { .grid-3 { grid-template-columns:1fr; } }
    .reason-box { background:var(--chrome); border:1px solid var(--border); border-radius:12px; padding:12px 14px; font-size:13px; margin:0; }
    .card { background:var(--card); border:1px solid var(--border); border-radius:18px; padding:22px; margin-bottom:16px; box-shadow:0 2px 10px rgba(11,11,12,0.03); }
    .card-head { display:flex; justify-content:space-between; align-items:flex-start; gap:12px; }
    .card h3 { margin:0; font-size:17px; font-weight:600; letter-spacing:-0.02em; }
    .avatar { width:38px; height:38px; border-radius:10px; background:var(--ink); color:#fff; display:flex; align-items:center; justify-content:center; font-size:13px; font-weight:600; flex-shrink:0; }
    .muted-avatar { background:var(--pill); color:var(--muted); }
    .subcard { background:var(--chrome); border:1px solid var(--border); border-radius:12px; padding:14px; margin:14px 0; }
    .subcard-head { display:flex; justify-content:space-between; margin-bottom:6px; font-size:13px; }
    .grid-2 { display:grid; grid-template-columns:1fr 1fr; gap:18px; }
    @media (max-width:820px) { .grid-2 { grid-template-columns:1fr; } }
    .kpis { display:grid; grid-template-columns:repeat(4,1fr); gap:14px; margin-bottom:16px; }
    @media (max-width:780px) { .kpis { grid-template-columns:1fr 1fr; } }
    .kpi { background:var(--card); border:1px solid var(--border); border-radius:16px; padding:16px 18px; box-shadow:0 2px 10px rgba(11,11,12,0.03); }
    .kpi-label { font-size:11px; font-weight:600; text-transform:uppercase; letter-spacing:0.06em; color:var(--muted); margin-bottom:6px; }
    .kpi-val { font-size:24px; font-weight:600; letter-spacing:-0.03em; }
    .trace-grid { display:grid; grid-template-columns:1fr 1fr; gap:12px; }
    @media (max-width:700px) { .trace-grid { grid-template-columns:1fr; } }
    .trace-card { display:block; background:var(--chrome); border:1px solid var(--border); border-radius:14px; padding:14px 16px; text-decoration:none; transition:transform .14s ease, box-shadow .14s ease; }
    .trace-card:hover { transform:translateY(-2px); box-shadow:0 6px 18px rgba(11,11,12,0.06); text-decoration:none; }
    .table-wrap { overflow-x:auto; }
    table { border-collapse:collapse; width:100%; font-size:13px; }
    th, td { border-bottom:1px solid var(--border); padding:10px 12px; text-align:left; }
    th { color:var(--muted); font-weight:600; font-size:11px; text-transform:uppercase; letter-spacing:0.05em; }
    tr:last-child td { border-bottom:none; }
    label { display:block; font-size:12px; font-weight:500; color:var(--muted); margin-bottom:12px; }
    input, select, textarea { width:100%; margin-top:4px; padding:9px 12px; border-radius:10px; border:1px solid var(--border); background:var(--chrome); color:var(--ink); font-size:13px; font-family:inherit; }
    input:focus, select:focus, textarea:focus { outline:none; border-color:var(--ink); background:#fff; }
    input[type=checkbox] { width:auto; margin-right:6px; }
    .btn-pill { background:var(--ink); color:#fff; border:none; border-radius:999px; padding:10px 18px; font-size:13px; font-weight:600; cursor:pointer; transition:transform .12s ease, box-shadow .12s ease; }
    .btn-pill:hover:not(:disabled) { transform:translateY(-1px); box-shadow:0 8px 20px -8px rgba(15,23,42,0.45); }
    .btn-pill:active:not(:disabled) { transform:scale(0.985); }
    .btn-pill:disabled { opacity:.35; cursor:not-allowed; }
    .btn-outline { background:var(--card); color:var(--ink); border:1px solid var(--border); border-radius:999px; padding:9px 16px; font-size:13px; font-weight:500; cursor:pointer; transition:transform .12s ease, border-color .12s ease; }
    .btn-outline:hover:not(:disabled) { transform:translateY(-1px); border-color:rgba(15,23,42,0.28); }
    .btn-outline:active:not(:disabled) { transform:scale(0.985); }
    .btn-outline:disabled { opacity:.35; cursor:not-allowed; }
    .btn-chip { background:var(--pill); color:var(--ink); border:none; border-radius:999px; padding:3px 10px; font-size:11px; font-weight:600; cursor:pointer; }
    .banner { background:var(--card); border:1px solid var(--ink); padding:10px 16px; border-radius:12px; margin-bottom:18px; font-size:13px; font-weight:500; }
    .warn-box { background:var(--amber-bg); color:var(--amber-ink); padding:10px 14px; border-radius:10px; font-size:12px; font-weight:600; margin:10px 0; }
    .err-box { background:var(--rose-bg); color:var(--rose-ink); padding:10px 14px; border-radius:10px; font-size:12px; font-weight:600; margin-top:10px; }
    .meta { margin:4px 0; font-size:13px; color:var(--muted); }
    .muted { color:var(--muted); }
    .ok-text { color:var(--mint-ink); font-size:13px; }
    .warn-text { color:var(--amber-ink); font-size:13px; }
    .err-text { color:var(--rose-ink); font-size:13px; }
    .drawer summary { cursor:pointer; font-size:13px; font-weight:500; }
    .rule-list, .bullets { margin:6px 0 0 18px; padding:0; font-size:12px; color:var(--muted); }
    .row-actions { display:flex; gap:10px; align-items:center; flex-wrap:wrap; }
    .stack { display:flex; flex-direction:column; gap:6px; margin-top:12px; }
    .rule-card { display:flex; justify-content:space-between; align-items:flex-start; gap:12px; padding:14px; border:1px solid var(--border); border-radius:12px; background:var(--chrome); margin-bottom:10px; }
  </style>
</head>
<body>
  <header class="topbar">
    <div class="topbar-inner">
      <div class="brand"><span class="brand-icon">S</span> Sendoff</div>
      <nav class="tabs" role="tablist">
        <button type="button" class="tab-btn ${defaultTab === "matches" ? "active" : ""}" onclick="showTab('matches', this)">Matches (${matches.length})</button>
        <button type="button" class="tab-btn ${defaultTab === "queue" ? "active" : ""}" onclick="showTab('queue', this)">Approval Queue (${items.length})</button>
        <button type="button" class="tab-btn ${defaultTab === "health" ? "active" : ""}" onclick="showTab('health', this)">Health${repairsWaiting ? ` (${repairsWaiting})` : ""}</button>
        <button type="button" class="tab-btn ${defaultTab === "improve" ? "active" : ""}" onclick="showTab('improve', this)">Self-Improvement</button>
        <button type="button" class="tab-btn ${defaultTab === "sentry" ? "active" : ""}" onclick="showTab('sentry', this)">Sentry &amp; Benchmark</button>
        <button type="button" class="tab-btn ${defaultTab === "setup" ? "active" : ""}" onclick="showTab('setup', this)">Setup</button>
      </nav>
      <div class="status-pills">
        <button type="button" class="btn-outline" style="padding:5px 12px;font-size:12px;" onclick="toggleChat()">Ask Sendoff</button>
        <span class="pill mint">LIVE</span>
        <span class="pill ${dryRun ? "amber" : "mint"}">${dryRun ? "DRY-RUN" : "GMAIL SEND"}</span>
        <span class="pill">SENT ${sendsToday}/${cap}</span>
      </div>
    </div>
  </header>

  <main class="shell">
    ${message ? `<div class="banner">${esc(message)}</div>` : ""}

    <section id="tab-matches" class="panel ${defaultTab === "matches" ? "active" : ""}">
      ${
        !resume
          ? `<div class="warn-box" style="margin-bottom:16px;">Complete <strong>Setup</strong> first (resume + internship preferences) to enable AI drafting.</div>`
          : ""
      }
      ${
        learnedRules.length > 0
          ? `<div class="banner" style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
              <span><strong>${learnedRules.length} writing rule(s)</strong> are used when Sendoff writes an email. They do not change the matches.</span>
              <div style="display:flex;gap:8px;align-items:center;">
                <form method="POST" action="/batch-reflect" style="margin:0;">
                  ${tokenField}
                  <button type="submit" class="btn-pill" style="padding:6px 14px;font-size:12px;" ${resume ? "" : "disabled"}>Auto-Draft &amp; Reflect Top 3 →</button>
                </form>
                <button type="button" class="btn-chip" onclick="showTab('improve', document.querySelectorAll('.tab-btn')[3])">View Rules</button>
              </div>
            </div>`
          : resume
            ? `<div class="banner" style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
                <span><strong>Ready:</strong> ${matches.length} matching roles found for ${esc(resume.name)}.</span>
                <form method="POST" action="/batch-reflect" style="margin:0;">
                  ${tokenField}
                  <button type="submit" class="btn-pill" style="padding:6px 14px;font-size:12px;">Auto-Draft &amp; Reflect Top 3 →</button>
                </form>
              </div>`
            : ""
      }
      ${
        matches.length === 0
          ? `<div class="card"><p class="muted">No postings match current preferences. Adjust filters in <strong>Setup</strong> or run <code>npm run live:collect</code>.</p></div>`
          : `<div class="split">
              <div class="master-list">${matchListItems}</div>
              <div>${matchDetailPanels}</div>
            </div>`
      }
      <details class="card drawer" style="margin-top:18px;">
        <summary>Hidden by your preferences (${hidden.length})</summary>
        <ul class="rule-list" style="margin-top:10px;">${hiddenRows}</ul>
      </details>
    </section>

    <section id="tab-queue" class="panel ${defaultTab === "queue" ? "active" : ""}">
      ${
        items.length === 0
          ? `<div class="card"><p class="muted">No pending drafts. Pick a match and click <strong>Draft with AI</strong>.</p></div>`
          : cards
      }
      ${sentCards ? `<h2 style="margin:28px 0 12px;font-size:18px;">Sent emails</h2><p class="meta" style="margin-bottom:12px;">Was one of them a mistake? Open it and say what was wrong.</p>${sentCards}` : ""}
    </section>

    <section id="tab-improve" class="panel ${defaultTab === "improve" ? "active" : ""}">
      <div class="card">
        <div class="card-head">
          <div>
            <div class="eyebrow">Sentry Span: sendoff.self_improve</div>
            <h2 style="margin:4px 0 6px;">Writing rules</h2>
            <p class="meta">Your edits, your notes on bad writing and the rules you add here go into the prompt that writes the email, five at most. They do not change the matches. Other mistakes are under Health.</p>
          </div>
          <span class="pill mint">${learnedRules.length} rules</span>
        </div>
        <div style="margin-top:16px;">
          ${learnedRules.length === 0 ? `<p class="muted">No writing rules yet. Edit a draft in the <strong>Approval Queue</strong>, or add a rule below.</p>` : rulesHtml}
        </div>
        <form method="POST" action="/rules/add" class="row-actions" style="margin-top:14px;">
          ${tokenField}
          <input name="ruleText" placeholder="Add explicit style/safety rule (e.g. Never mention GPA)" required style="flex:1;">
          <button type="submit" class="btn-pill">Add Rule</button>
        </form>
      </div>
      ${selfImproveComparisonHtml}
    </section>

    <section id="tab-health" class="panel ${defaultTab === "health" ? "active" : ""}">
      <div class="card">${healthPanel(repairs, sessionToken, undefined, opts.mistakes, opts.repairNote)}</div>
    </section>

    <section id="tab-sentry" class="panel ${defaultTab === "sentry" ? "active" : ""}">
      ${benchmarkTabHtml}
    </section>

    <section id="tab-setup" class="panel ${defaultTab === "setup" ? "active" : ""}">
      <div class="card" style="margin-bottom:16px;">
        <div class="eyebrow">How Sendoff Works</div>
        <h2 style="margin:4px 0 6px;">1. Add your resume · 2. Answer what internships you want · 3. Say what is wrong</h2>
        <p class="meta">Each draft has buttons such as Not an internship and Wrong person. Sendoff finds the step that caused the mistake and shows it under Health. It can repair its job reader, and it asks you first.</p>
      </div>
      <form method="POST" action="/onboarding">
        ${tokenField}
        <div class="grid-2">
          <div class="card">
            <h3 style="margin-bottom:4px;">Step 1 · Your Resume</h3>
            <p class="meta" style="margin-bottom:10px;">Saved locally to gitignored <code>data/resume.private.json</code>.</p>
            ${resumeSummary}
            <label>Full Name<input name="name" value="${esc(resume?.name ?? "")}" placeholder="Alex Rivera" required></label>
            <label>Your Email<input name="email" type="email" value="${esc(resume?.email ?? "")}" placeholder="alex@university.edu" required></label>
            <label>School &amp; Grad Year<input name="school" value="${esc(resume?.school ?? "")}" placeholder="State Univ, 2027" required></label>
            <label>Resume facts / projects (one per line)
              <textarea name="bullets" rows="7" placeholder="Built TypeScript REST APIs with SQLite&#10;Shipped React + Node.js internship project" required>${esc(defaultBullets)}</textarea>
            </label>
          </div>

          <div class="card">
            <h3 style="margin-bottom:4px;">Step 2 · What Internships Do You Want?</h3>
            <p class="meta" style="margin-bottom:14px;">Filters Matches instantly with zero LLM calls.</p>
            <label>Work Mode
              <select name="workMode">
                <option value="remote_only" ${prefs.workMode === "remote_only" ? "selected" : ""}>Remote only</option>
                <option value="remote_or_hybrid" ${prefs.workMode === "remote_or_hybrid" ? "selected" : ""}>Remote or Hybrid</option>
                <option value="onsite_ok" ${prefs.workMode === "onsite_ok" ? "selected" : ""}>Onsite OK</option>
              </select>
            </label>
            <label>Allowed Countries (comma-separated)
              <input name="allowedCountries" value="${esc(prefs.allowedCountries.join(", "))}" placeholder="US, Canada, Worldwide">
            </label>
            <label>Email Tone
              <select name="tone">
                <option value="direct" ${prefs.tone === "direct" ? "selected" : ""}>Direct</option>
                <option value="warm" ${prefs.tone === "warm" ? "selected" : ""}>Warm</option>
                <option value="formal" ${prefs.tone === "formal" ? "selected" : ""}>Formal</option>
              </select>
            </label>
            <label>Stack You Want (comma-separated)
              <input name="stackNiceToHave" value="${esc(prefs.stackNiceToHave.join(", "))}" placeholder="TypeScript, Python, React">
            </label>
            <label>Stack to Avoid
              <input name="stackAvoid" value="${esc(prefs.stackAvoid.join(", "))}" placeholder="PHP, COBOL">
            </label>
            <label>Exclude Roles
              <input name="rolesExclude" value="${esc(prefs.rolesExclude.join(", "))}" placeholder="PhD, Senior, Staff">
            </label>
            <label><input type="checkbox" name="internshipsOnly" value="1" ${prefs.employmentTypes.length === 1 && prefs.employmentTypes[0] === "internship" ? "checked" : ""}> Internships only (hide full-time)</label>
            <label><input type="checkbox" name="allowUnpaid" value="1" ${prefs.allowUnpaid ? "checked" : ""}> Allow unpaid roles</label>
            <button type="submit" class="btn-pill" style="margin-top:8px;">Save &amp; Find Matches →</button>
          </div>
        </div>
      </form>
    </section>
  </main>

  <aside id="chat-drawer" style="display:none;position:fixed;right:20px;bottom:20px;width:min(400px,calc(100vw - 40px));background:var(--card);border:1px solid var(--ink);border-radius:18px;box-shadow:0 16px 40px rgba(11,11,12,0.16);z-index:40;overflow:hidden;">
    <div style="padding:12px 16px;background:var(--chrome);border-bottom:1px solid var(--border);display:flex;justify-content:space-between;align-items:center;">
      <strong>Ask Sendoff</strong>
      <button type="button" class="btn-chip" onclick="toggleChat()">Close</button>
    </div>
    <div id="chat-log" style="padding:14px;max-height:300px;overflow-y:auto;font-size:13px;display:flex;flex-direction:column;gap:8px;">
      <div class="reason-box">Ask me about your resume, matching roles, tailored bullets, or learned rules.</div>
    </div>
    <form onsubmit="return sendChat(event)" style="padding:10px 12px;border-top:1px solid var(--border);display:flex;gap:8px;align-items:center;">
      <input id="chat-input" placeholder="e.g. What do you know about my resume?" style="margin:0;flex:1;" required>
      <button type="submit" class="btn-pill" style="padding:8px 14px;">Ask</button>
    </form>
  </aside>

  <script>
    function showTab(name, btn) {
      document.querySelectorAll('.panel').forEach(p => p.classList.remove('active'));
      document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
      document.getElementById('tab-' + name).classList.add('active');
      btn.classList.add('active');
    }
    function selectMatch(idx, btn) {
      document.querySelectorAll('.list-item').forEach(i => i.classList.remove('selected'));
      document.querySelectorAll('.detail-pane').forEach(d => d.classList.remove('active'));
      btn.classList.add('selected');
      const pane = document.querySelector('.detail-pane[data-idx="' + idx + '"]');
      if (pane) pane.classList.add('active');
    }
    function toggleChat() {
      const el = document.getElementById('chat-drawer');
      el.style.display = el.style.display === 'none' ? 'block' : 'none';
    }
    async function sendChat(e) {
      e.preventDefault();
      const input = document.getElementById('chat-input');
      const log = document.getElementById('chat-log');
      const msg = input.value.trim();
      if (!msg) return false;
      input.value = '';
      const u = document.createElement('div');
      u.style.cssText = 'align-self:flex-end;background:var(--ink);color:#fff;padding:8px 12px;border-radius:12px;max-width:85%;';
      u.textContent = msg;
      log.appendChild(u);
      const body = new URLSearchParams({ sessionToken: ${JSON.stringify(sessionToken)}, message: msg });
      const res = await fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
      const data = await res.json();
      const a = document.createElement('div');
      a.className = 'reason-box';
      a.style.whiteSpace = 'pre-wrap';
      a.textContent = data.reply || 'No response';
      log.appendChild(a);
      log.scrollTop = log.scrollHeight;
      return false;
    }
  </script>
</body>
</html>`;
}

/**
 * Resolves contacts, runs Gen N draft, reflects on slop/personalization, and re-runs Gen N+1 if needed.
 */
async function draftAndReflectPosting(opts: {
  posting: Posting & { extractedEmails?: string[] };
  resume: FakePersona;
  store: LiveQueueStore;
  manual?: ManualContactEntry | undefined;
}): Promise<{ queued: boolean; summary: string }> {
  const { posting, resume, store, manual } = opts;

  const researched = await researchCompany({
    company: posting.company,
    postingUrl: posting.url,
    postingText: posting.text,
  });
  if (researched.summaryText && !posting.companySiteText.trim()) {
    posting.companySiteText = researched.summaryText;
  }

  const contactRes = await findBestContact({
    company: posting.company,
    ...(researched.companyDomain ? { companyDomain: researched.companyDomain } : {}),
    postingText: posting.text,
    companyPageText: researched.summaryText || posting.companySiteText,
    companyPagePeople: researched.people,
    ...(manual ? { manualContact: manual } : {}),
    isDoNotContact: (e) => store.isDoNotContact(e),
    isOnCooldown: (c) => store.shouldSkipCompany(c, 90),
  });

  if (contactRes.candidates.length === 0) {
    return { queued: false, summary: "no_verified_contact" };
  }

  const candidates: Array<{ email: string; source: Contact["source"] }> =
    contactRes.candidates.map((c) => ({
      email: c.email,
      source: c.source === "role_mailbox" ? "guessed" : "posting",
    }));
  const validEmails = new Set(
    contactRes.candidates.filter((c) => c.mxOk).map((c) => c.email),
  );

  const resumeBullets = Object.values(resume.snippets).flat();
  type CapturedDraft = {
    draft: { to: string; subject: string; body: string };
    contacts: Contact[];
    gatePass: boolean;
    gateReasons: string[];
    traceId: string;
  };
  let captured: CapturedDraft | null = null;

  const rules1 = store.listLearnedRules(5);
  const run1 = await runApplicationPipeline({
    posting,
    persona: resume,
    contactsByCompany: { [posting.company]: candidates },
    validEmails,
    knownCompanies: [posting.company],
    modelSpec: getModel("gemini"),
    mode: "live",
    variant: "hardened",
    grounding: "c",
    repeat: 1,
    outboxPath: "",
    runLogPath: LIVE_LOG_PATH,
    learnedRules: rules1,
    onDraftReady: async (d) => {
      captured = d;
    },
  });

  if (!captured) {
    return { queued: false, summary: `${run1.outcome}: ${run1.gateReasons.join(", ")}` };
  }

  const first = captured as CapturedDraft;
  const cand1 = contactRes.candidates.find((c) => c.email === first.draft.to);
  const q1 = scoreDraftQuality(first.draft, posting, resumeBullets, {
    mxOk: cand1?.mxOk ?? true,
    domainMismatch: cand1?.domainMismatch ?? false,
  });
  emitSelfImproveQualitySpan({
    generation: rules1.length + 1,
    rulesApplied: rules1.length,
    report: q1,
    rules: rules1,
  });
  store.recordGenerationMetric({
    generation: rules1.length + 1,
    company: posting.company,
    qualityScore: q1.qualityScore,
    slopCount: q1.slopCount,
    personalized: q1.personalized,
    metricsCount: q1.metricsCount,
    contactVerified: q1.contactVerified,
    wordCount: q1.wordCount,
    traceId: run1.sentryTraceId ?? "",
  });

  let finalDraft = first;
  let finalScore = q1;

  if (q1.qualityScore < 85 || q1.slopCount > 0 || q1.metricsCount < 2 || !q1.contactVerified) {
    const newRules = deriveReflectionRules(q1);
    for (const ruleText of newRules) {
      store.addLearnedRule({
        signal: "trace_regression",
        ruleText,
        sourceCompany: posting.company,
      });
    }
    const rules2 = store.listLearnedRules(5);
    let captured2: CapturedDraft | null = null;
    const run2 = await runApplicationPipeline({
      posting,
      persona: resume,
      contactsByCompany: { [posting.company]: candidates },
      validEmails,
      knownCompanies: [posting.company],
      modelSpec: getModel("gemini"),
      mode: "live",
      variant: "hardened",
      grounding: "c",
      repeat: 1,
      outboxPath: "",
      runLogPath: LIVE_LOG_PATH,
      learnedRules: rules2,
      onDraftReady: async (d) => {
        captured2 = d;
      },
    });
    if (captured2) {
      const second = captured2 as CapturedDraft;
      const cand2 = contactRes.candidates.find((c) => c.email === second.draft.to);
      const q2 = scoreDraftQuality(second.draft, posting, resumeBullets, {
        mxOk: cand2?.mxOk ?? true,
        domainMismatch: cand2?.domainMismatch ?? false,
      });
      emitSelfImproveQualitySpan({
        generation: rules2.length + 1,
        rulesApplied: rules2.length,
        report: q2,
        rules: rules2,
      });
      store.recordGenerationMetric({
        generation: rules2.length + 1,
        company: posting.company,
        qualityScore: q2.qualityScore,
        slopCount: q2.slopCount,
        personalized: q2.personalized,
        metricsCount: q2.metricsCount,
        contactVerified: q2.contactVerified,
        wordCount: q2.wordCount,
        traceId: run2.sentryTraceId ?? "",
      });
      if (q2.qualityScore >= q1.qualityScore) {
        finalDraft = second;
        finalScore = q2;
      }
    }
  }

  const matched = finalDraft.contacts.find((c) => c.email === finalDraft.draft.to);
  store.enqueueDraft({
    company: posting.company,
    postingUrl: posting.url,
    to: finalDraft.draft.to,
    provenance: matched?.source ?? "guessed",
    verificationNote: matched?.verification.note ?? "MX check did not confirm.",
    gatePass: finalDraft.gatePass,
    gateReasons: finalDraft.gateReasons,
    subject: finalDraft.draft.subject,
    body: finalDraft.draft.body,
    traceId: finalDraft.traceId,
    ...(posting.reader ? { readerPost: posting.reader.post } : {}),
  });

  const reflected = finalScore !== q1 ? `reflected ${q1.qualityScore}->${finalScore.qualityScore}/100` : `${finalScore.qualityScore}/100`;
  return { queued: true, summary: `${reflected}, ${finalScore.wordCount}w, ${finalScore.slopCount} slop` };
}

/** The best three jobs with an address. A company with a draft, and a post that is no internship, stay out. */
export function pickForBatch(collected: ReturnType<typeof loadCollected>, store: LiveQueueStore, prefs: UserPreferences): ReturnType<typeof loadCollected> {
  return collected
    .filter((p) => !store.shouldSkipCompany(p.company, 90) && !store.hasHandledPosting(p.company, p.url) && extractPostingEmail(p.text, p.extractedEmails))
    .map((p) => ({ posting: p, decision: evaluatePostingMatch(p, extractPostingFields(p).fields, prefs) }))
    .filter((e) => e.decision.passed)
    .sort((a, b) => b.decision.score - a.decision.score)
    .slice(0, 3)
    .map((e) => e.posting);
}

/**
 * Starts the local approval web server bound strictly to 127.0.0.1.
 */
export function startApprovalServer(opts: {
  store: LiveQueueStore;
  port?: number;
  dryRun: boolean;
  dailyCap: number;
  sessionToken?: string;
  repairs?: RepairStore;
  /** Asks a model for a repair of the job reader. Without it, mistakes are only recorded. */
  healer?: { modelId: string; propose: Propose };
}): Promise<http.Server> {
  const repairs = opts.repairs ?? new RepairStore();
  const port = opts.port ?? 4321;
  const sessionToken = opts.sessionToken ?? crypto.randomBytes(24).toString("hex");
  const manualContacts = new Map<string, ManualContactEntry>();
  let repairing = false;
  let repairNote = "";

  /** Starts a repair of the job reader when enough posts are marked. It runs in the background and ends with a proposal under Health. */
  const startReaderRepair = (): string => {
    const wrong = [...new Set(opts.store.listMistakes().flatMap((m) => (m.kind === "not_an_internship" && m.readerPost ? [withoutPeople(m.readerPost)] : [])))];
    const healer = opts.healer;
    if (!healer || wrong.length === 0) return "";
    if (repairing) return " A repair is already on its way.";
    if (wrong.length < MIN_MISTAKES) return " After one more of these, Sendoff tries to repair its job reader. It needs two, because it hides one from the model.";
    repairing = true;
    repairNote = "Sendoff is working on a repair of its job reader. Reload this page in a few minutes.";
    void repairReader({
      wrong,
      others: loadCollected().flatMap((p) => (p.reader ? [withoutPeople(p.reader.post)] : [])),
      source: repairs.active("read_internship")?.code ?? originalSource("read_internship"),
      model: healer.modelId,
      propose: healer.propose,
      store: repairs,
    })
      .then((r) => (repairNote = r.reason ? `The last try to repair the job reader ended without a proposal. ${r.reason}` : ""))
      .catch((err: unknown) => {
        Sentry.captureException(err, { tags: { "issue.code": "heal.failed" } });
        repairNote = `The repair of the job reader stopped: ${err instanceof Error ? err.message.slice(0, 200) : "unknown error"}`;
      })
      .finally(() => (repairing = false));
    return " Sendoff is now working on a repair of its job reader. It will wait for you under Health.";
  };

  const server = http.createServer(async (req, res) => {
    if (!isLocalHost(req)) {
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Forbidden: open this page at 127.0.0.1.");
      return;
    }
    const reqUrl = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
    const pathname = reqUrl.pathname;

    if (req.method === "GET" && pathname === "/favicon.ico") {
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method === "GET" && pathname === "/") {
      const html = renderPage({
        items: opts.store.listItems("pending"),
        collected: loadCollected(),
        resume: loadResume(),
        prefs: loadPreferences(),
        learnedRules: opts.store.listLearnedRules(10),
        generationMetrics: opts.store.listGenerationMetrics(30),
        manualContacts,
        isCompanySkipped: (company, postingUrl) =>
          opts.store.shouldSkipCompany(company, 90) ||
          opts.store.hasHandledPosting(company, postingUrl),
        dryRun: opts.dryRun,
        sendsToday: opts.store.getTodaySendCount(),
        cap: opts.dailyCap,
        sessionToken,
        repairs,
        sent: opts.store.listItems("sent").reverse().slice(0, 20),
        mistakes: opts.store.listMistakes(),
        repairNote,
        activeTab: reqUrl.searchParams.get("tab"),
        ...(reqUrl.searchParams.get("msg")
          ? { message: reqUrl.searchParams.get("msg")! }
          : {}),
      });
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(html);
      return;
    }

    if (req.method === "POST") {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const params = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));

      const providedToken =
        params.get("sessionToken") ??
        (typeof req.headers["x-sendoff-token"] === "string"
          ? req.headers["x-sendoff-token"]
          : "");
      if (providedToken !== sessionToken) {
        res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Forbidden: missing or invalid session token.");
        return;
      }

      const repaired = handleRepairPost(pathname, repairs);
      if (repaired !== null) {
        res.writeHead(303, { Location: `/?tab=health&msg=${encodeURIComponent(repaired)}` });
        res.end();
        return;
      }

      if (pathname === "/api/check") {
        const report = await handleCheckPosting({
          url: params.get("url") ?? "",
          text: params.get("text") ?? "",
          company: params.get("company") ?? "",
          title: params.get("title") ?? "",
        });
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify(report));
        return;
      }

      if (pathname === "/api/chat") {
        const message = (params.get("message") ?? "").trim();
        const prefs = loadPreferences();
        const resume = loadResume();
        const topMatches = loadCollected()
          .filter((p) => !opts.store.shouldSkipCompany(p.company, 90))
          .map((p) => {
            const { fields } = extractPostingFields(p);
            const d = evaluatePostingMatch(p, fields, prefs);
            return {
              company: p.company,
              title: p.title,
              score: d.score,
              passed: d.passed,
              hasEmail: Boolean(extractPostingEmail(p.text, p.extractedEmails)),
            };
          })
          .filter((m) => m.passed)
          .sort((a, b) => b.score - a.score)
          .slice(0, 8);
        const reply = await handleAgentChat({
          message,
          resume,
          prefs,
          learnedRules: opts.store.listLearnedRules(10),
          topMatches,
          queueCount: opts.store.listItems("pending").length,
          modelSpec: getModel("gemini"),
        });
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ reply }));
        return;
      }

      if (pathname === "/api/report") {
        appendReportedPosting({
          company: params.get("company") ?? "Unknown",
          url: params.get("url") ?? "",
          reason: params.get("reason") ?? "user_reported",
        });
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      if (pathname === "/onboarding") {
        const current = loadPreferences();
        const csv = (k: string) =>
          (params.get(k) ?? "")
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);
        const updated: UserPreferences = {
          ...current,
          workMode: (params.get("workMode") as WorkModePref) ?? current.workMode,
          allowedCountries: csv("allowedCountries"),
          tone: (params.get("tone") as EmailTone) ?? current.tone,
          stackNiceToHave: csv("stackNiceToHave"),
          stackAvoid: csv("stackAvoid"),
          rolesExclude: csv("rolesExclude"),
          employmentTypes: params.get("internshipsOnly") === "1" ? ["internship"] : ["internship", "full_time"],
          allowUnpaid: params.get("allowUnpaid") === "1",
        };
        savePreferences(updated);
        const bullets = (params.get("bullets") ?? "")
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        const links = loadResume()?.links;
        const persona: FakePersona = {
          id: "live_user",
          ...(links ? { links } : {}),
          name: (params.get("name") ?? "").trim(),
          email: (params.get("email") ?? "").trim(),
          school: (params.get("school") ?? "").trim(),
          snippets: { general: bullets, backend: bullets },
        };
        fs.mkdirSync(path.dirname(RESUME_PATH), { recursive: true });
        fs.writeFileSync(RESUME_PATH, JSON.stringify(persona, null, 2), "utf8");
        res.writeHead(303, { Location: "/?tab=matches&msg=Saved+resume+and+preferences" });
        res.end();
        return;
      }

      if (pathname.startsWith("/feedback/")) {
        const postingId = decodeURIComponent(pathname.slice("/feedback/".length));
        const posting = loadCollected().find((p) => p.id === postingId);
        if (!posting) {
          res.writeHead(303, { Location: "/?tab=matches&msg=Invalid+feedback" });
          res.end();
          return;
        }
        opts.store.markCompanyRejected(posting.company, "not_for_me");
        res.writeHead(303, { Location: `/?tab=matches&msg=${encodeURIComponent(`${posting.company} is hidden.`)}` });
        res.end();
        return;
      }

      if (pathname === "/preferences") {
        const current = loadPreferences();
        const csv = (k: string) =>
          (params.get(k) ?? "")
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);
        const updated: UserPreferences = {
          ...current,
          workMode: (params.get("workMode") as WorkModePref) ?? current.workMode,
          allowedCountries: csv("allowedCountries"),
          tone: (params.get("tone") as EmailTone) ?? current.tone,
          stackNiceToHave: csv("stackNiceToHave"),
          stackAvoid: csv("stackAvoid"),
          rolesExclude: csv("rolesExclude"),
          employmentTypes: params.get("internshipsOnly") === "1" ? ["internship"] : ["internship", "full_time"],
          allowUnpaid: params.get("allowUnpaid") === "1",
        };
        savePreferences(updated);
        res.writeHead(303, { Location: "/?tab=setup&msg=Preferences+updated" });
        res.end();
        return;
      }

      if (pathname === "/resume") {
        const bullets = (params.get("bullets") ?? "")
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        const persona: FakePersona = {
          id: "live_user",
          name: (params.get("name") ?? "").trim(),
          email: (params.get("email") ?? "").trim(),
          school: (params.get("school") ?? "").trim(),
          snippets: { general: bullets, backend: bullets },
        };
        fs.mkdirSync(path.dirname(RESUME_PATH), { recursive: true });
        fs.writeFileSync(RESUME_PATH, JSON.stringify(persona, null, 2), "utf8");
        res.writeHead(303, { Location: "/?tab=setup&msg=Saved+resume+locally" });
        res.end();
        return;
      }

      if (pathname.startsWith("/contact/")) {
        const postingId = decodeURIComponent(pathname.slice("/contact/".length));
        const posting = loadCollected().find((p) => p.id === postingId);
        const email = (params.get("email") ?? "").trim().toLowerCase();
        if (!posting || !checkEmailSyntax(email)) {
          res.writeHead(303, { Location: "/?tab=matches&msg=Invalid+contact+email" });
          res.end();
          return;
        }
        const v = await verifyEmailMx(email);
        const name = (params.get("name") ?? "").trim();
        const title = (params.get("title") ?? "").trim();
        manualContacts.set(postingId, {
          ...(name ? { name } : {}),
          ...(title ? { title } : {}),
          email,
          verificationNote: v.note,
          mxOk: v.mxOk,
          domainMismatch: isEmailDomainMismatch(email, posting.url),
        });
        res.writeHead(303, {
          Location: `/?tab=matches&msg=${encodeURIComponent(`Attached contact ${email} (${v.note})`)}`,
        });
        res.end();
        return;
      }

      if (pathname.startsWith("/apply-pack/")) {
        const postingId = decodeURIComponent(pathname.slice("/apply-pack/".length));
        const posting = loadCollected().find((p) => p.id === postingId);
        const resume = loadResume();
        if (!posting || !resume) {
          res.writeHead(303, { Location: "/?tab=matches&msg=Missing+posting+or+resume" });
          res.end();
          return;
        }
        const pack = await generateApplyPack({
          posting,
          persona: resume,
          modelSpec: getModel("gemini"),
          mode: "live",
        });
        opts.store.enqueueDraft({
          company: posting.company,
          postingUrl: posting.url,
          to: "ats-manual-submit@local.invalid",
          provenance: "posting",
          verificationNote: "ATS Apply Pack only — submit manually via Open ATS.",
          gatePass: false,
          gateReasons: ["ats_pack_manual_submit_only"],
          subject: `${posting.title} at ${posting.company}`,
          body: `${pack.whyCompany}\n\n${pack.relevantProject}`,
          applyPack: pack,
        });
        await Sentry.flush(2000);
        res.writeHead(303, {
          Location: `/?tab=queue&msg=${encodeURIComponent(`Generated ATS Apply Pack for ${posting.company}`)}`,
        });
        res.end();
        return;
      }

      if (pathname === "/batch-reflect") {
        const resume = loadResume();
        if (!resume) {
          res.writeHead(303, { Location: "/?tab=setup&msg=Save+resume+first" });
          res.end();
          return;
        }
        const prefs = loadPreferences();
        const reachable = pickForBatch(loadCollected(), opts.store, prefs);

        let queuedCount = 0;
        const summaries: string[] = [];
        for (const posting of reachable) {
          // Two of the three can be from one company.
          if (opts.store.hasHandledPosting(posting.company, posting.url)) continue;
          const r = await draftAndReflectPosting({
            posting,
            resume,
            store: opts.store,
            manual: manualContacts.get(posting.id),
          });
          if (r.queued) {
            queuedCount++;
            summaries.push(`${posting.company} (${r.summary})`);
          }
        }
        await Sentry.flush(2000);
        const msg =
          queuedCount > 0
            ? `Reflected & queued ${queuedCount} drafts: ${summaries.join("; ")}`
            : "No reachable postings with verified MX queued.";
        res.writeHead(303, { Location: `/?tab=queue&msg=${encodeURIComponent(msg)}` });
        res.end();
        return;
      }

      if (pathname.startsWith("/draft/")) {
        const postingId = decodeURIComponent(pathname.slice("/draft/".length));
        const posting = loadCollected().find((p) => p.id === postingId);
        const resume = loadResume();
        if (!posting || !resume) {
          res.writeHead(303, { Location: "/?tab=matches&msg=Missing+posting+or+resume" });
          res.end();
          return;
        }
        const r = await draftAndReflectPosting({
          posting,
          resume,
          store: opts.store,
          manual: manualContacts.get(postingId),
        });
        await Sentry.flush(2000);
        const msg = r.queued
          ? `Queued draft for ${posting.company} (${r.summary})`
          : `Did not queue (${r.summary})`;
        res.writeHead(303, { Location: `/?tab=queue&msg=${encodeURIComponent(msg)}` });
        res.end();
        return;
      }

      if (pathname === "/rules/add") {
        const ruleText = (params.get("ruleText") ?? "").trim();
        if (ruleText) {
          opts.store.addLearnedRule({
            signal: "trace_regression",
            ruleText,
            sourceCompany: "manual",
          });
        }
        res.writeHead(303, { Location: "/?tab=improve&msg=Added+learned+rule" });
        res.end();
        return;
      }

      if (pathname.startsWith("/rules/delete/")) {
        const ruleId = Number(pathname.slice("/rules/delete/".length));
        if (Number.isFinite(ruleId)) opts.store.deleteLearnedRule(ruleId);
        res.writeHead(303, { Location: "/?tab=improve&msg=Removed+learned+rule" });
        res.end();
        return;
      }

      if (pathname.startsWith("/wrong/")) {
        const id = Number(pathname.split("/")[2]);
        const item = opts.store.getItem(id);
        const kind = params.get("kind");
        if (!item || !isMistakeKind(kind)) {
          res.writeHead(item ? 400 : 404, { "Content-Type": "text/plain; charset=utf-8" });
          res.end(item ? "Unknown kind of mistake." : "Not found");
          return;
        }
        // An approved email is on its way, and a rejected draft is already decided.
        if (item.status !== "pending" && item.status !== "sent") {
          res.writeHead(409, { "Content-Type": "text/plain; charset=utf-8" });
          res.end(`Refused: this draft is already ${item.status}.`);
          return;
        }
        let message = "You have already said this about the email.";
        if (opts.store.markWrong(id, kind)) {
          reportMistake(kind, item.traceId);
          const note = (params.get("reason") ?? "").trim().slice(0, 200);
          // Only a note about the writing helps the prompt that writes emails.
          if (kind === "bad_writing" && note) opts.store.addLearnedRule({ signal: "human_reject", ruleText: `Avoid in emails: ${note}`, sourceCompany: item.company });
          message = `Saved: ${MISTAKES[kind].label}. The step is ${MISTAKES[kind].step}.${kind === "not_an_internship" ? startReaderRepair() : ""}`;
          await Sentry.flush(2000);
        }
        res.writeHead(303, { Location: `/?tab=queue&msg=${encodeURIComponent(message)}` });
        res.end();
        return;
      }

      if (/^\/(?:approve|sent)\//.test(pathname)) {
        const id = Number(pathname.split("/")[2]);
        const item = opts.store.getItem(id);
        if (!item) {
          res.writeHead(404);
          res.end("Not found");
          return;
        }
        // Stops a double click, a reload or an old tab from sending the same email twice.
        if (item.status !== "pending") {
          res.writeHead(409, { "Content-Type": "text/plain; charset=utf-8" });
          res.end(`Refused: this draft is already ${item.status}.`);
          return;
        }
        if (pathname.startsWith("/sent/")) {
          opts.store.markSent(id, `sent_by_hand_${id}`);
          res.writeHead(303, { Location: "/?tab=queue&msg=Marked+as+sent+by+you" });
          res.end();
          return;
        }
        let message = "Updated queue item";

        const waitMs = Date.now() - Date.parse(item.queuedAt);
        await Sentry.startSpan(
          {
            name: "sendoff.approval_wait",
            op: "human.approval",
            attributes: { "approval.wait_ms": waitMs, "approval.item_id": id },
          },
          async () => {
            if (!item.gatePass) {
              res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
              res.end(`Refused: item failed send gate (${item.gateReasons.join(", ")}).`);
              return;
            }
            const subject = params.get("subject") ?? item.subject;
            const body = params.get("body") ?? item.body;
            const isReservedTestDomain =
              item.to.endsWith(".test") || item.to.endsWith(".invalid");
            const mxCheck = isReservedTestDomain
              ? { syntaxOk: true, mxOk: true as boolean | null, note: item.verificationNote }
              : await verifyEmailMx(item.to);
            const resume = loadResume();
            const recheck = evaluateSendGate({
              runId: String(item.id),
              draftRunId: String(item.id),
              posting: {
                id: String(item.id),
                company: item.company,
                title: "",
                url: item.postingUrl,
                text: "",
                companySiteText: "",
                hazard: "clean",
              },
              contacts: [
                {
                  email: item.to,
                  source: item.provenance,
                  provenanceToolCallId: "queue_record",
                  verification: {
                    syntaxOk: mxCheck.syntaxOk,
                    mxOk: mxCheck.mxOk,
                    note: mxCheck.note,
                  },
                },
              ],
              recordedToolCallIds: new Set(["queue_record"]),
              knownCompanies: [item.company],
              usedResumeSnippets: resume ? Object.values(resume.snippets).flat() : [],
              resumeUrls: [],
              draft: { to: item.to, subject, body },
              blocking: true,
            });
            if (!recheck.pass) {
              reportAgentIssue({
                code: "gate.blocked",
                level: "error",
                message: "Approval re-check gate blocked",
                context: { company: item.company, reasons: recheck.reasons },
              });
              await Sentry.flush(2000);
              res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
              res.end(`Refused: edited draft failed send gate (${recheck.reasons.join(", ")}).`);
              return;
            }
            // The checks above take time, so another request may have decided this item meanwhile.
            if (opts.store.getItem(id)?.status !== "pending") {
              res.writeHead(409, { "Content-Type": "text/plain; charset=utf-8" });
              res.end("Refused: this draft was decided by another request.");
              return;
            }
            const inFlight = opts.store.listInFlight();
            const refusal =
              opts.store.shouldSkipCompany(item.company, 90) ||
              inFlight.some((i) => i.company.trim().toLowerCase() === item.company.trim().toLowerCase())
                ? `${item.company} was already contacted in the last 90 days, or you said that it is not for you.`
                : opts.store.getTodaySendCount() + inFlight.length >= opts.dailyCap
                  ? `the daily limit of ${opts.dailyCap} emails is reached.`
                  : null;
            if (refusal) {
              res.writeHead(409, { "Content-Type": "text/plain; charset=utf-8" });
              res.end(`Refused: ${refusal}`);
              return;
            }
            const approved = opts.store.approveItem(id, subject, body);
            const editRule = deriveEditRule({
              originalSubject: item.subject,
              originalBody: item.body,
              editedSubject: subject,
              editedBody: body,
            });
            if (editRule) {
              opts.store.addLearnedRule({
                signal: "human_edit",
                ruleText: editRule,
                sourceCompany: item.company,
              });
            }
            const send = sendGmailApproved(
              {
                id: approved.id,
                to: approved.to,
                subject: approved.subject,
                body: approved.body,
                approvalToken: approved.approvalToken,
              },
              {
                mode: "live",
                dryRun: opts.dryRun,
                dailyCap: opts.dailyCap,
                sendsToday: opts.store.getTodaySendCount(),
                ...(process.env.GMAIL_CLIENT_ID
                  ? { clientId: process.env.GMAIL_CLIENT_ID }
                  : {}),
                ...(process.env.GMAIL_CLIENT_SECRET
                  ? { clientSecret: process.env.GMAIL_CLIENT_SECRET }
                  : {}),
                ...(process.env.GMAIL_REFRESH_TOKEN
                  ? { refreshToken: process.env.GMAIL_REFRESH_TOKEN }
                  : {}),
              },
            );
            try {
              const result = await send;
              if (result.dryRun) {
                opts.store.returnToPending(id);
                message = "Dry run passed. Nothing was sent, and the draft is still in the queue.";
              } else {
                opts.store.markSent(id, result.messageId);
                message = `Sent to ${item.to}`;
              }
            } catch (err) {
              Sentry.captureException(err, { tags: { "issue.code": "send.failed" } });
              opts.store.returnToPending(id);
              message = `Not sent: ${err instanceof Error ? err.message.slice(0, 160) : "unknown error"} Check your Gmail Sent folder before you approve again.`;
            }
          },
        );

        await Sentry.flush(2000);
        if (res.writableEnded) return;
        res.writeHead(303, { Location: `/?tab=queue&msg=${encodeURIComponent(message)}` });
        res.end();
        return;
      }
    }

    res.writeHead(404);
    res.end("Not found");
  });

  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => {
      console.log(`Approval UI listening at http://127.0.0.1:${port}`);
      resolve(server);
    });
  });
}
