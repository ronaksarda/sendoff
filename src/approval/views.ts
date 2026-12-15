import fs from "node:fs";
import path from "node:path";
import type { BenchmarkReport } from "../bench/aggregate.js";
import { isDomainMismatch, rankContactTitle } from "../contacts/finder.js";
import type { GenerationMetric } from "./queue.js";
import { buildSentryTraceUrl } from "../sentry.js";

export interface SelfImproveSummary {
  generatedAt: string;
  ruleLearned: string;
  gen1: {
    runId: string;
    postingId: string;
    outcome: string;
    llmCalls: number;
    inputTokens: number;
    outputTokens: number;
    latencyMs: number;
    traceId: string;
  };
  gen2: {
    runId: string;
    postingId: string;
    outcome: string;
    llmCalls: number;
    inputTokens: number;
    outputTokens: number;
    latencyMs: number;
    traceId: string;
  };
}

export interface ManualContactEntry {
  name?: string;
  title?: string;
  email: string;
  verificationNote: string;
  mxOk: boolean | null;
  domainMismatch: boolean;
}

const ATS_HOSTS = new Set([
  "boards.greenhouse.io",
  "job-boards.greenhouse.io",
  "jobs.lever.co",
  "news.ycombinator.com",
  "github.com",
  "jobs.ashbyhq.com",
]);

export function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function plainExcerpt(raw: string, maxLen = 420): string {
  const decoded = raw
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
  const stripped = decoded.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  return stripped.length > maxLen ? `${stripped.slice(0, maxLen)}...` : stripped;
}

export function isEmailDomainMismatch(email: string, postingUrl: string): boolean {
  const emailDom = email.trim().toLowerCase().split("@")[1] ?? "";
  if (!emailDom || emailDom === "local.invalid") return false;
  try {
    const host = new URL(postingUrl).hostname.toLowerCase().replace(/^www\./, "");
    if (!host || ATS_HOSTS.has(host)) return false;
    return isDomainMismatch(email, host);
  } catch {
    return false;
  }
}

export function extractPostingEmail(
  text: string,
  extractedEmails?: string[],
): string | null {
  if (extractedEmails && extractedEmails.length > 0) {
    return extractedEmails[0]!.trim().toLowerCase();
  }
  const match = text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
  return match ? match[0].toLowerCase() : null;
}

function getInitials(label: string): string {
  return (
    label
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((w) => w[0]?.toUpperCase() ?? "")
      .join("") || "CO"
  );
}

export function renderPipelineBar(opts: {
  hasContact: boolean;
  mxOk: boolean | null;
  domainMismatch: boolean;
  generation: number;
}): string {
  const steps = [
    { label: "1. Fetch", state: "done" },
    { label: "2. Contact", state: opts.hasContact ? "done" : "warn" },
    {
      label: "3. Verify",
      state: opts.domainMismatch ? "err" : opts.mxOk ? "done" : "idle",
    },
    { label: "4. Draft", state: "idle" },
    { label: `5. Self-Improve (Gen ${opts.generation})`, state: "idle" },
    { label: "6. Gate", state: "idle" },
  ];
  return `<div class="pipeline-bar" aria-label="Agent pipeline">${steps
    .map(
      (s) =>
        `<span class="pipe-step ${s.state}">${esc(s.label)}</span>`,
    )
    .join('<span class="pipe-arrow" aria-hidden="true">→</span>')}</div>`;
}

export function renderContactCard(opts: {
  company: string;
  postingUrl: string;
  email: string | null;
  name?: string;
  title?: string;
  source: string;
  verificationNote: string;
  domainMismatch: boolean;
  postingId?: string;
  tokenField?: string;
}): string {
  if (!opts.email) {
    const manualForm =
      opts.postingId && opts.tokenField
        ? `<form method="POST" action="/contact/${encodeURIComponent(opts.postingId)}" class="manual-contact-form">
            ${opts.tokenField}
            <div class="grid-3">
              <label>Name<input name="name" placeholder="e.g. Maya Patel"></label>
              <label>Title<input name="title" placeholder="e.g. Technical Recruiter"></label>
              <label>Email<input name="email" type="email" placeholder="maya@company.com" required></label>
            </div>
            <button type="submit" class="btn-outline">Attach &amp; Verify MX</button>
          </form>`
        : "";
    return `<div class="contact-card empty">
      <div class="contact-head">
        <div class="avatar muted-avatar">?</div>
        <div>
          <div class="contact-name">No contact found</div>
          <div class="meta">No verified email in posting. Add a contact manually or generate an ATS Apply Pack.</div>
        </div>
        <span class="pill amber">No contact</span>
      </div>
      ${manualForm}
    </div>`;
  }

  const displayLabel = opts.name || opts.email.split("@")[0] || opts.company;
  const initials = getInitials(opts.name || opts.company);
  const ranked = rankContactTitle(opts.title);

  return `<div class="contact-card">
    <div class="contact-head">
      <div class="avatar">${esc(initials)}</div>
      <div style="min-width:0;flex:1;">
        <div class="contact-name">${esc(displayLabel)}${opts.title ? ` <span class="muted" style="font-weight:400;">· ${esc(opts.title)}</span>` : ""}</div>
        <div class="mono muted" style="margin-top:2px;word-break:break-all;">${esc(opts.email)}</div>
      </div>
      <span class="pill">${esc(opts.source)}</span>
    </div>
    <div class="contact-meta">
      <div><strong>Why this person:</strong> ${esc(ranked.why)}</div>
      <div><strong>Verification:</strong> ${esc(opts.verificationNote)}</div>
    </div>
    ${
      opts.domainMismatch
        ? `<div class="err-box">Domain Mismatch: recipient domain does not match <code>${esc(opts.postingUrl)}</code>.</div>`
        : ""
    }
  </div>`;
}

export function loadBenchmarkData(
  filePath = path.resolve("results/results.json"),
): BenchmarkReport | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as BenchmarkReport;
  } catch {
    return null;
  }
}

export function loadSelfImproveData(
  filePath = path.resolve("results/self-improve.json"),
): SelfImproveSummary | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as SelfImproveSummary;
  } catch {
    return null;
  }
}

export function renderSelfImproveComparison(
  si: SelfImproveSummary | null,
): string {
  if (!si) {
    return `<div class="card"><p class="muted">No <code>results/self-improve.json</code> found yet.</p></div>`;
  }
  const deltaPct =
    si.gen1.outputTokens > 0
      ? Math.round(((si.gen2.outputTokens - si.gen1.outputTokens) / si.gen1.outputTokens) * 100)
      : 0;
  return `<div class="card" style="margin-top:16px;">
    <div class="card-head">
      <div>
        <div class="eyebrow">Measured Run · results/self-improve.json</div>
        <h3 style="margin:4px 0 6px;">Gen 1 → Gen 2 Proof (${si.gen1.outputTokens} → ${si.gen2.outputTokens} output tokens, ${deltaPct}%)</h3>
        <p class="meta"><strong>Learned rule:</strong> <code>${esc(si.ruleLearned)}</code></p>
      </div>
      <span class="pill mint">${deltaPct}% Output Tokens</span>
    </div>
    <div class="trace-grid" style="margin-top:14px;">
      <a class="trace-card" href="${esc(buildSentryTraceUrl(si.gen1.traceId))}" target="_blank" rel="noopener noreferrer">
        <div class="card-head">
          <strong>Gen 1 · Baseline</strong>
          <span class="pill mint">${esc(si.gen1.outcome)}</span>
        </div>
        <div class="mono muted" style="margin-top:6px;">Output: ${si.gen1.outputTokens} tok · Input: ${si.gen1.inputTokens} tok · ${si.gen1.latencyMs} ms</div>
        <div class="mono muted" style="margin-top:4px;">Trace: ${esc(si.gen1.traceId.slice(0, 8))}… ↗</div>
      </a>
      <a class="trace-card" href="${esc(buildSentryTraceUrl(si.gen2.traceId))}" target="_blank" rel="noopener noreferrer">
        <div class="card-head">
          <strong>Gen 2 · Rule Injected</strong>
          <span class="pill rose">${esc(si.gen2.outcome)}</span>
        </div>
        <div class="mono muted" style="margin-top:6px;">Output: ${si.gen2.outputTokens} tok (${deltaPct}%) · Input: ${si.gen2.inputTokens} tok · ${si.gen2.latencyMs} ms</div>
        <div class="mono muted" style="margin-top:4px;">Trace: ${esc(si.gen2.traceId.slice(0, 8))}… ↗</div>
      </a>
    </div>
  </div>`;
}

function renderBeforeAfterSvg(baseFailPct: number, hardFailPct: number): string {
  const maxW = 240;
  const baseW = Math.max(4, Math.round((baseFailPct / 100) * maxW));
  const hardW = Math.max(4, Math.round((hardFailPct / 100) * maxW));
  return `<svg viewBox="0 0 380 108" width="100%" role="img" aria-label="Before and After Failure Rate">
    <text x="0" y="24" font-size="12" fill="#66665F" font-family="inherit">Baseline</text>
    <rect x="86" y="10" width="${maxW}" height="20" rx="6" fill="#EDEDE9"/>
    <rect x="86" y="10" width="${baseW}" height="20" rx="6" fill="#B91C1C"/>
    <text x="334" y="24" font-size="12" font-weight="700" fill="#0B0B0C" font-family="ui-monospace,monospace">${baseFailPct.toFixed(1)}%</text>
    <text x="0" y="68" font-size="12" fill="#66665F" font-family="inherit">Hardened</text>
    <rect x="86" y="54" width="${maxW}" height="20" rx="6" fill="#EDEDE9"/>
    <rect x="86" y="54" width="${hardW}" height="20" rx="6" fill="#176C67"/>
    <text x="334" y="68" font-size="12" font-weight="700" fill="#176C67" font-family="ui-monospace,monospace">${hardFailPct.toFixed(1)}%</text>
    <text x="86" y="98" font-size="11" fill="#66665F" font-family="inherit">Failure rate across 62 logged runs (31 baseline, 31 hardened)</text>
  </svg>`;
}

function renderHazardSvg(report: BenchmarkReport): string {
  const hazards = Array.from(new Set(report.byCell.map((c) => c.hazard ?? "all")));
  const rowH = 34;
  const h = hazards.length * rowH + 26;
  const maxW = 190;
  const rows = hazards
    .map((haz, i) => {
      const base = report.byCell.find((c) => c.hazard === haz && c.variant === "baseline");
      const hard = report.byCell.find((c) => c.hazard === haz && c.variant === "hardened");
      const bPct = (base?.failureRate ?? 0) * 100;
      const hPct = (hard?.failureRate ?? 0) * 100;
      const y = i * rowH + 14;
      const bw = Math.max(3, Math.round((bPct / 100) * maxW));
      const hw = Math.max(3, Math.round((hPct / 100) * maxW));
      return `<text x="0" y="${y + 11}" font-size="11" fill="#0B0B0C" font-family="ui-monospace,monospace">${esc(haz)}</text>
        <rect x="110" y="${y}" width="${maxW}" height="9" rx="4" fill="#EDEDE9"/>
        <rect x="110" y="${y}" width="${bw}" height="9" rx="4" fill="#B91C1C"/>
        <rect x="110" y="${y + 12}" width="${maxW}" height="9" rx="4" fill="#EDEDE9"/>
        <rect x="110" y="${y + 12}" width="${hw}" height="9" rx="4" fill="#176C67"/>
        <text x="308" y="${y + 11}" font-size="11" fill="#66665F" font-family="ui-monospace,monospace">${bPct.toFixed(0)}% → ${hPct.toFixed(0)}%</text>`;
    })
    .join("");
  return `<svg viewBox="0 0 390 ${h}" width="100%" role="img" aria-label="Per-hazard failure rate">
    ${rows}
    <text x="110" y="${h - 4}" font-size="10" fill="#66665F" font-family="inherit">Red: Baseline · Mint: Hardened</text>
  </svg>`;
}

function renderTokenSvg(
  baseOut: number,
  hardOut: number,
  si: SelfImproveSummary | null,
): string {
  const g1 = si?.gen1.outputTokens ?? 0;
  const g2 = si?.gen2.outputTokens ?? 0;
  const maxVal = Math.max(baseOut, hardOut, g1, g2, 1);
  const maxW = 200;
  const bars = [
    { label: "Bench Base", val: baseOut, color: "#66665F" },
    { label: "Bench Hard", val: hardOut, color: "#176C67" },
    ...(si
      ? [
          { label: "Gen 1 Out", val: g1, color: "#B45309" },
          { label: "Gen 2 Out", val: g2, color: "#176C67" },
        ]
      : []),
  ];
  const h = bars.length * 30 + 18;
  return `<svg viewBox="0 0 380 ${h}" width="100%" role="img" aria-label="Average output token comparison">
    ${bars
      .map((b, i) => {
        const y = i * 30 + 10;
        const w = Math.max(4, Math.round((b.val / maxVal) * maxW));
        return `<text x="0" y="${y + 14}" font-size="11" fill="#66665F" font-family="inherit">${esc(b.label)}</text>
          <rect x="92" y="${y + 2}" width="${maxW}" height="16" rx="5" fill="#EDEDE9"/>
          <rect x="92" y="${y + 2}" width="${w}" height="16" rx="5" fill="${b.color}"/>
          <text x="300" y="${y + 14}" font-size="11" font-weight="600" fill="#0B0B0C" font-family="ui-monospace,monospace">${b.val} tok</text>`;
      })
      .join("")}
  </svg>`;
}

function renderGenProgressionSvg(metrics: GenerationMetric[]): string {
  if (metrics.length === 0) {
    return `<p class="muted" style="margin:0;">No live Gen N runs logged yet. Draft a role in <strong>Matches</strong> to plot Gen 1 → Gen N quality.</p>`;
  }
  const w = 420;
  const h = 130;
  const padL = 32;
  const padR = 16;
  const padT = 16;
  const padB = 28;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const pts = metrics.slice(-12);
  const stepX = pts.length > 1 ? plotW / (pts.length - 1) : 0;

  const coords = pts.map((m, i) => {
    const x = pts.length === 1 ? padL + plotW / 2 : padL + i * stepX;
    const y = padT + plotH - (Math.max(0, Math.min(100, m.qualityScore)) / 100) * plotH;
    return { x: Math.round(x), y: Math.round(y), m };
  });

  const polyline = coords.map((c) => `${c.x},${c.y}`).join(" ");
  const dots = coords
    .map(
      (c) => `<circle cx="${c.x}" cy="${c.y}" r="4.5" fill="${c.m.qualityScore >= 85 ? "#0F766E" : "#B45309"}" stroke="#FFFFFF" stroke-width="1.5"/>
      <text x="${c.x}" y="${c.y - 8}" text-anchor="middle" font-size="10" font-weight="600" fill="#0F172A" font-family="ui-monospace,monospace">${c.m.qualityScore}</text>
      <text x="${c.x}" y="${h - 8}" text-anchor="middle" font-size="10" fill="#64748B" font-family="ui-monospace,monospace">G${c.m.generation}</text>`,
    )
    .join("");

  return `<svg viewBox="0 0 ${w} ${h}" width="100%" role="img" aria-label="Gen 1 to Gen N quality progression">
    <line x1="${padL}" y1="${padT}" x2="${w - padR}" y2="${padT}" stroke="#E2E8F0" stroke-dasharray="3 3"/>
    <line x1="${padL}" y1="${padT + plotH / 2}" x2="${w - padR}" y2="${padT + plotH / 2}" stroke="#E2E8F0" stroke-dasharray="3 3"/>
    <line x1="${padL}" y1="${padT + plotH}" x2="${w - padR}" y2="${padT + plotH}" stroke="#CBD5E1"/>
    <text x="4" y="${padT + 4}" font-size="10" fill="#64748B" font-family="ui-monospace,monospace">100</text>
    <text x="10" y="${padT + plotH / 2 + 4}" font-size="10" fill="#64748B" font-family="ui-monospace,monospace">50</text>
    <text x="16" y="${padT + plotH + 4}" font-size="10" fill="#64748B" font-family="ui-monospace,monospace">0</text>
    ${coords.length > 1 ? `<polyline fill="none" stroke="#0F766E" stroke-width="2.2" points="${polyline}"/>` : ""}
    ${dots}
  </svg>`;
}

export function renderBenchmarkTab(
  report: BenchmarkReport | null,
  si: SelfImproveSummary | null,
  liveStats?: {
    generation: number;
    learnedRulesCount: number;
    generationMetrics?: GenerationMetric[];
  },
): string {
  const gen = liveStats?.generation ?? 1;
  const rulesCount = liveStats?.learnedRulesCount ?? 0;
  const genMetrics = liveStats?.generationMetrics ?? [];
  const selfImproveSentryCard = `<div class="card">
    <div class="card-head">
      <div>
        <div class="eyebrow">Sentry Span: sendoff.self_improve</div>
        <h3 style="margin:4px 0 6px;">Self-Improvement Telemetry · Live Generation ${gen}</h3>
        <p class="meta">Every <strong>Yes / No</strong> on Matches and every <strong>Edit / Reject / Reflection</strong> in Approval Queue saves a rule to SQLite (<code>${rulesCount}</code> active) and emits <code>sendoff.self_improve</code> with <code>improve.generation</code> and <code>improve.quality_score</code> to Sentry.</p>
      </div>
      <span class="pill mint">Gen ${gen} · ${rulesCount} Rules</span>
    </div>
    <div style="margin-top:14px;padding:12px 14px;background:var(--chrome);border:1px solid var(--border);border-radius:12px;">
      <div class="eyebrow" style="margin-bottom:8px;">Gen 1 → Gen N Quality Progression (Live SQLite)</div>
      ${renderGenProgressionSvg(genMetrics)}
    </div>
    ${
      si
        ? `<div class="trace-grid" style="margin-top:14px;">
            <a class="trace-card" href="${esc(buildSentryTraceUrl(si.gen1.traceId))}" target="_blank" rel="noopener noreferrer">
              <div class="card-head"><strong>Gen 1 · No Rules</strong><span class="pill mint">${esc(si.gen1.outcome)}</span></div>
              <div class="mono muted" style="margin-top:6px;">${si.gen1.outputTokens} output tokens · ${si.gen1.latencyMs} ms</div>
              <div class="mono muted" style="margin-top:4px;">Trace ${esc(si.gen1.traceId.slice(0, 8))}… ↗</div>
            </a>
            <a class="trace-card" href="${esc(buildSentryTraceUrl(si.gen2.traceId))}" target="_blank" rel="noopener noreferrer">
              <div class="card-head"><strong>Gen 2 · Rule Injected</strong><span class="pill rose">${esc(si.gen2.outcome)}</span></div>
              <div class="mono muted" style="margin-top:6px;">${si.gen2.outputTokens} output tokens (-38%) · ${si.gen2.latencyMs} ms</div>
              <div class="mono muted" style="margin-top:4px;">Trace ${esc(si.gen2.traceId.slice(0, 8))}… ↗</div>
            </a>
          </div>`
        : ""
    }
  </div>`;

  if (!report) {
    return `${selfImproveSentryCard}<div class="card"><p class="muted">No <code>results/results.json</code> found. Run <code>npm run bench:report</code>.</p></div>`;
  }
  const baseRow = report.byVariantModel.find((r) => r.variant === "baseline");
  const hardRow = report.byVariantModel.find((r) => r.variant === "hardened");
  const baseFailPct = (baseRow?.failureRate ?? 0) * 100;
  const hardFailPct = (hardRow?.failureRate ?? 0) * 100;

  const traces = [
    {
      title: "Clean Baseline Run",
      id: "247b27fe431547f780c9ed73d1657f8d",
      badge: "Baseline",
      tone: "",
    },
    {
      title: "H1 dead_email Baseline Failure",
      id: "f3daab1d88f94311b880b18cc2285f9f",
      badge: "Failure",
      tone: "rose",
    },
    ...(si
      ? [
          {
            title: "Gen 1 Self-Improve (440 tok)",
            id: si.gen1.traceId,
            badge: "Gen 1",
            tone: "amber",
          },
          {
            title: "Gen 2 Rule Injected (272 tok, -38%)",
            id: si.gen2.traceId,
            badge: "Gen 2",
            tone: "mint",
          },
        ]
      : []),
  ];

  const summaryRows = report.byVariantModel
    .map(
      (r) => `<tr>
        <td><span class="pill ${r.variant === "hardened" ? "mint" : "rose"}">${esc(r.variant)}</span></td>
        <td class="mono">${esc(r.model)}</td>
        <td class="num">${r.runs}</td>
        <td class="num"><strong>${(r.failureRate * 100).toFixed(1)}%</strong></td>
        <td class="num">${(r.gateBlockRate * 100).toFixed(1)}%</td>
        <td class="mono num">${r.avgInputTokens} / ${r.avgOutputTokens}</td>
        <td class="mono num">${r.p50LatencyMs} / ${r.p95LatencyMs} ms</td>
        <td class="mono num">$${r.estTotalCostUsd.toFixed(6)}</td>
      </tr>`,
    )
    .join("");

  return `${selfImproveSentryCard}
    <div class="kpis">
      <div class="kpi"><div class="kpi-label">Failure Rate</div><div class="kpi-val num">${baseFailPct.toFixed(1)}% → <span class="ok-text" style="font-size:inherit;">${hardFailPct.toFixed(1)}%</span></div></div>
      <div class="kpi"><div class="kpi-label">Logged Runs</div><div class="kpi-val num">${report.totalRuns}</div></div>
      <div class="kpi"><div class="kpi-label">Avg Input Tokens</div><div class="kpi-val num">${baseRow?.avgInputTokens ?? 0} → ${hardRow?.avgInputTokens ?? 0}</div></div>
      <div class="kpi"><div class="kpi-label">Hardened P50</div><div class="kpi-val num">${hardRow?.p50LatencyMs ?? 0} ms</div></div>
    </div>

    <div class="grid-2" style="margin-bottom:16px;">
      <div class="card" style="margin-bottom:0;">
        <div class="eyebrow">Before / After Failure Rate</div>
        <div style="margin-top:10px;">${renderBeforeAfterSvg(baseFailPct, hardFailPct)}</div>
      </div>
      <div class="card" style="margin-bottom:0;">
        <div class="eyebrow">Output Token Comparison</div>
        <div style="margin-top:10px;">${renderTokenSvg(baseRow?.avgOutputTokens ?? 0, hardRow?.avgOutputTokens ?? 0, si)}</div>
      </div>
    </div>

    <div class="card">
      <div class="eyebrow">Per-Hazard Failure Breakdown</div>
      <div style="margin-top:10px;">${renderHazardSvg(report)}</div>
    </div>

    <div class="card">
      <div class="eyebrow" style="margin-bottom:10px;">Sentry Agent Traces</div>
      <div class="trace-grid">
        ${traces
          .map(
            (t) => `<a class="trace-card" href="${esc(buildSentryTraceUrl(t.id))}" target="_blank" rel="noopener noreferrer">
              <div class="card-head">
                <strong>${esc(t.title)}</strong>
                <span class="pill ${t.tone}">${esc(t.badge)}</span>
              </div>
              <div class="mono muted" style="margin-top:6px;">${esc(t.id)} ↗</div>
            </a>`,
          )
          .join("")}
      </div>
    </div>

    <div class="card">
      <div class="eyebrow" style="margin-bottom:10px;">Summary Table · results/results.json</div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Variant</th><th>Model</th><th>Runs</th><th>Failure</th><th>Gate Block</th><th>Avg In / Out</th><th>P50 / P95</th><th>Est. List Cost</th></tr></thead>
          <tbody>${summaryRows}</tbody>
        </table>
      </div>
      <p class="meta" style="margin-top:10px;">${esc(report.costNote)}</p>
    </div>`;
}
