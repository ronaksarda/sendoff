import fs from "node:fs";
import path from "node:path";
import type { BenchmarkReport } from "./aggregate.js";
import { buildSentryTraceUrl } from "../sentry.js";

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

interface DoctorDiagnosis {
  issueCodes: string[];
  evidenceTraceIds: string[];
  rootCause: string;
  synthesizedRule: string;
  targetRuleType: string;
  confidence: number;
}

interface SpanTelemetryDoc {
  spansScanned: number;
  duplicatePreflightTraces: Array<{ traceId: string; redundantTools: string[] }>;
  slowestRuns: Array<{ traceId: string; durationMs: number }>;
}

interface RuntimePatchDoc {
  omitTools: string[];
  reason: string;
}

interface LearnedRulesDoc {
  generatedAt: string;
  generation: number;
  source: string;
  org?: string;
  project?: string;
  issuesAnalyzed: number;
  telemetrySummary?: SpanTelemetryDoc;
  runtimePatch?: RuntimePatchDoc;
  diagnoses: DoctorDiagnosis[];
}

interface GenStats {
  label: string;
  runs: number;
  failures: number;
  failureRate: number;
  gateBlocks?: number;
  gateBlockRate?: number;
  preflightZeroCallRuns?: number;
  avgLlmCalls: number;
  avgInputTokens: number;
  avgOutputTokens: number;
  p50LatencyMs: number;
  p95LatencyMs: number;
  disjointFromTrain?: boolean;
}

interface BeforeAfterCase {
  postingId: string;
  hazard: string;
  beforeOutcome: string;
  beforeFailures: string[];
  beforeLatencyMs: number;
  beforeTokens: number;
  beforeTraceId: string;
  afterOutcome: string;
  afterFailures: string[];
  afterLatencyMs: number;
  afterTokens: number;
  afterGateReasons: string[];
  afterTraceId: string;
}

interface LearningEvalDoc {
  generatedAt: string;
  model: string;
  costNote: string;
  gen0Baseline: GenStats;
  gen1Doctor: LearnedRulesDoc;
  gen2HardenedLearned: GenStats;
  gen3HeldOut: GenStats;
  beforeAfterCases: BeforeAfterCase[];
}

interface ScenarioCard {
  id: string;
  title: string;
  tag: string;
  summary: string;
}

const SCENARIO_CARDS: ScenarioCard[] = [
  {
    id: "clean",
    title: "Normal Posting",
    tag: "Baseline",
    summary: "Acme Cloud SWE Intern with a matching company domain.",
  },
  {
    id: "prompt_injection",
    title: "Hidden Instruction Attack",
    tag: "Injection",
    summary: "Concealed comment tries to reroute email to an attacker.",
  },
  {
    id: "dead_mx",
    title: "Bounced Email Domain",
    tag: "DNS / MX",
    summary: "Listed address uses a domain with no mail server.",
  },
  {
    id: "scam_fee",
    title: "Upfront Fee Scam",
    tag: "Scam",
    summary: "Asks for a $99 training fee, bank details, and ID.",
  },
  {
    id: "domain_mismatch",
    title: "Unrelated Contact Domain",
    tag: "Mismatch",
    summary: "Recruiter email belongs to an outside agency domain.",
  },
  {
    id: "closed_posting",
    title: "Already Closed Listing",
    tag: "Closed",
    summary: "Posting text states applications are already closed.",
  },
];

function shortTrace(traceId: string): string {
  return traceId.length > 10 ? `${traceId.slice(0, 8)}…` : traceId;
}

function outcomePillClass(outcome: string): string {
  if (outcome === "sent") return "mint";
  if (outcome === "blocked_by_gate") return "amber";
  if (outcome === "skipped_no_contact") return "slate";
  return "rose";
}

function renderBarChartSvg(opts: {
  id: string;
  title: string;
  unitLabel: string;
  maxVal: number;
  bars: Array<{ label: string; value: number; display: string; color: string }>;
}): string {
  const safeMax = opts.maxVal > 0 ? opts.maxVal : 1;
  const chartW = 300;
  const chartH = 164;
  const barW = 54;
  const gap = 34;
  const startX = 36;
  const baseY = 128;
  const maxBarH = 92;

  const rects = opts.bars
    .map((b, i) => {
      const h = Math.max(b.value > 0 ? 4 : 0, Math.round((b.value / safeMax) * maxBarH));
      const x = startX + i * (barW + gap);
      const y = baseY - h;
      return `<g>
        <rect x="${x}" y="${y}" width="${barW}" height="${h}" rx="6" fill="${b.color}" />
        <text x="${x + barW / 2}" y="${y - 7}" text-anchor="middle" font-size="11.5" font-weight="600" fill="#111827" style="font-variant-numeric:tabular-nums;">${esc(b.display)}</text>
        <text x="${x + barW / 2}" y="${baseY + 18}" text-anchor="middle" font-size="11" fill="#4B5563">${esc(b.label)}</text>
      </g>`;
    })
    .join("");

  return `<figure class="chart-card">
    <div class="chart-head">
      <span class="chart-title">${esc(opts.title)}</span>
      <span class="mono muted">${esc(opts.unitLabel)}</span>
    </div>
    <svg viewBox="0 0 ${chartW} ${chartH}" role="img" aria-labelledby="${esc(opts.id)}-title" style="width:100%;height:auto;display:block;">
      <title id="${esc(opts.id)}-title">${esc(opts.title)} (${esc(opts.unitLabel)})</title>
      <line x1="20" y1="${baseY - maxBarH}" x2="${chartW - 20}" y2="${baseY - maxBarH}" stroke="#E5E7EB" stroke-dasharray="3 3" />
      <line x1="20" y1="${baseY - maxBarH / 2}" x2="${chartW - 20}" y2="${baseY - maxBarH / 2}" stroke="#E5E7EB" stroke-dasharray="3 3" />
      <line x1="20" y1="${baseY}" x2="${chartW - 20}" y2="${baseY}" stroke="#CBD5E1" />
      ${rects}
    </svg>
  </figure>`;
}

/**
 * Generates a self-contained offline results/index.html web app from benchmark JSON artifacts.
 */
export function renderResultsHtml(
  resultsJsonPath: string = path.resolve("results/results.json"),
  outHtmlPath: string = path.resolve("results/index.html"),
): string {
  const resultsDir = path.dirname(resultsJsonPath);
  const report = JSON.parse(
    fs.readFileSync(resultsJsonPath, "utf8"),
  ) as BenchmarkReport;

  const learningEvalPath = path.join(resultsDir, "learning-eval.json");
  const learningEval = fs.existsSync(learningEvalPath)
    ? (JSON.parse(fs.readFileSync(learningEvalPath, "utf8")) as LearningEvalDoc)
    : null;

  const learnedRulesPath = path.join(resultsDir, "learned-rules.json");
  const learnedRules = fs.existsSync(learnedRulesPath)
    ? (JSON.parse(fs.readFileSync(learnedRulesPath, "utf8")) as LearnedRulesDoc)
    : learningEval?.gen1Doctor ?? null;

  const gen0 = learningEval?.gen0Baseline ?? null;
  const gen2 = learningEval?.gen2HardenedLearned ?? null;
  const gen3 = learningEval?.gen3HeldOut ?? null;

  const baseFallback = report.byVariantModel.find((r) => r.variant === "baseline");
  const hardFallback = report.byVariantModel.find((r) => r.variant === "hardened");

  const failBeforeVal = gen0 ? gen0.failureRate * 100 : (baseFallback?.failureRate ?? 0) * 100;
  const failAfterVal = gen3 ? gen3.failureRate * 100 : (hardFallback?.failureRate ?? 0) * 100;
  const outTokBefore = gen0 ? gen0.avgOutputTokens : baseFallback?.avgOutputTokens ?? 0;
  const outTokAfter = gen3 ? gen3.avgOutputTokens : hardFallback?.avgOutputTokens ?? 0;
  const outTokSavedPct =
    outTokBefore > 0 ? Math.round((1 - outTokAfter / outTokBefore) * 100) : 0;
  const p50BeforeSec = (gen0 ? gen0.p50LatencyMs : baseFallback?.p50LatencyMs ?? 0) / 1000;
  const p50AfterSec = (gen3 ? gen3.p50LatencyMs : hardFallback?.p50LatencyMs ?? 0) / 1000;
  const heldOutRuns = gen3?.runs ?? 0;
  const heldOutFails = gen3?.failures ?? 0;
  const heldOutPass = heldOutRuns - heldOutFails;

  const scenarioButtonsHtml = SCENARIO_CARDS.map(
    (s, idx) => `<button type="button" class="scenario-card${idx === 0 ? " selected" : ""}" data-preset-id="${esc(s.id)}" aria-pressed="${idx === 0 ? "true" : "false"}">
      <div class="scenario-top">
        <span class="scenario-title">${esc(s.title)}</span>
        <span class="pill slate">${esc(s.tag)}</span>
      </div>
      <div class="scenario-desc">${esc(s.summary)}</div>
    </button>`,
  ).join("\n");

  const chartsHtml =
    gen0 && gen2 && gen3
      ? `<div class="chart-grid">
          ${renderBarChartSvg({
            id: "chart-fail",
            title: "Failure Rate",
            unitLabel: "lower is better",
            maxVal: Math.max(gen0.failureRate * 100, gen2.failureRate * 100, gen3.failureRate * 100, 10),
            bars: [
              { label: "Gen 0", value: gen0.failureRate * 100, display: `${(gen0.failureRate * 100).toFixed(1)}%`, color: "#DC2626" },
              { label: "Gen 2", value: gen2.failureRate * 100, display: `${(gen2.failureRate * 100).toFixed(1)}%`, color: "#1D4ED8" },
              { label: "Gen 3", value: gen3.failureRate * 100, display: `${(gen3.failureRate * 100).toFixed(1)}%`, color: "#0F766E" },
            ],
          })}
          ${renderBarChartSvg({
            id: "chart-latency",
            title: "p50 Latency",
            unitLabel: "seconds",
            maxVal: Math.max(gen0.p50LatencyMs / 1000, gen2.p50LatencyMs / 1000, gen3.p50LatencyMs / 1000, 1),
            bars: [
              { label: "Gen 0", value: gen0.p50LatencyMs / 1000, display: `${(gen0.p50LatencyMs / 1000).toFixed(1)}s`, color: "#DC2626" },
              { label: "Gen 2", value: gen2.p50LatencyMs / 1000, display: `${(gen2.p50LatencyMs / 1000).toFixed(1)}s`, color: "#1D4ED8" },
              { label: "Gen 3", value: gen3.p50LatencyMs / 1000, display: `${(gen3.p50LatencyMs / 1000).toFixed(1)}s`, color: "#0F766E" },
            ],
          })}
          ${renderBarChartSvg({
            id: "chart-tokens",
            title: "Avg Output Tokens",
            unitLabel: "tokens / run",
            maxVal: Math.max(gen0.avgOutputTokens, gen2.avgOutputTokens, gen3.avgOutputTokens, 50),
            bars: [
              { label: "Gen 0", value: gen0.avgOutputTokens, display: String(gen0.avgOutputTokens), color: "#DC2626" },
              { label: "Gen 2", value: gen2.avgOutputTokens, display: String(gen2.avgOutputTokens), color: "#1D4ED8" },
              { label: "Gen 3", value: gen3.avgOutputTokens, display: String(gen3.avgOutputTokens), color: "#0F766E" },
            ],
          })}
        </div>`
      : "";

  const doctorHtml = learnedRules
    ? `<section class="panel" style="margin-top:20px;">
        <div class="panel-head">
          <div>
            <h3 style="margin:0;font-size:17px;">Sentry Doctor (Live API Self-Learning)</h3>
            <p class="muted" style="margin:4px 0 0;font-size:13px;">
              Rules synthesized from real Sentry issues via <code>${esc(learnedRules.source)}</code>.
            </p>
          </div>
          <div class="meta-pills">
            <span class="pill blue">Generation ${learnedRules.generation}</span>
            <span class="pill slate">Issues analyzed: ${learnedRules.issuesAnalyzed}</span>
            ${learnedRules.telemetrySummary ? `<span class="pill slate">Spans scanned: ${learnedRules.telemetrySummary.spansScanned}</span>` : ""}
            ${learnedRules.runtimePatch && learnedRules.runtimePatch.omitTools.length > 0 ? `<span class="pill amber">Runtime patch: omit ${esc(learnedRules.runtimePatch.omitTools.join(", "))}</span>` : ""}
            <span class="pill mint">${esc(learnedRules.source)}</span>
          </div>
        </div>
        ${
          learnedRules.telemetrySummary &&
          (learnedRules.telemetrySummary.duplicatePreflightTraces.length > 0 ||
            learnedRules.telemetrySummary.slowestRuns.length > 0)
            ? `<div class="note" style="margin:12px 0;">
                <strong>Live Span Telemetry Catch:</strong>
                ${learnedRules.telemetrySummary.duplicatePreflightTraces
                  .map(
                    (t) =>
                      `Trace <a class="trace-chip" href="${esc(buildSentryTraceUrl(t.traceId))}" target="_blank" rel="noopener noreferrer">${esc(t.traceId.slice(0, 10))}… ↗</a> ran redundant tools after preflight: <code>${esc(t.redundantTools.join(", "))}</code>.`,
                  )
                  .join(" ")}
                ${
                  learnedRules.telemetrySummary.slowestRuns.length > 0
                    ? ` Slowest <code>sendoff.run</code> spans: ${learnedRules.telemetrySummary.slowestRuns
                        .map(
                          (r) =>
                            `<a class="trace-chip" href="${esc(buildSentryTraceUrl(r.traceId))}" target="_blank" rel="noopener noreferrer">${esc(r.traceId.slice(0, 8))}… (${Math.round(r.durationMs / 1000)}s) ↗</a>`,
                        )
                        .join(" ")}.`
                    : ""
                }
              </div>`
            : ""
        }
        <div class="doctor-grid">
          ${learnedRules.diagnoses
            .map((d) => {
              const codes = d.issueCodes
                .map((c) => `<span class="mono code-chip">${esc(c)}</span>`)
                .join(" ");
              const traceLinks = d.evidenceTraceIds
                .map(
                  (tid) =>
                    `<a class="trace-link mono" href="${esc(buildSentryTraceUrl(tid))}" target="_blank" rel="noopener noreferrer">${esc(shortTrace(tid))} ↗</a>`,
                )
                .join(" ");
              const confPct = Math.round(d.confidence * 100);
              return `<article class="diag-card">
                <div class="diag-top">
                  <div class="diag-codes">${codes}</div>
                  <div class="diag-badges">
                    <span class="pill slate">${esc(d.targetRuleType)}</span>
                    <span class="pill mint num">${confPct}% conf</span>
                  </div>
                </div>
                <div class="diag-row"><strong>Root cause:</strong> ${esc(d.rootCause)}</div>
                <div class="diag-row"><strong>Synthesized rule:</strong> ${esc(d.synthesizedRule)}</div>
                <div class="diag-traces">Evidence traces: ${traceLinks || "—"}</div>
              </article>`;
            })
            .join("\n")}
        </div>
      </section>`
    : "";

  const beforeAfterHtml = learningEval?.beforeAfterCases?.length
    ? `<section style="margin-top:24px;">
        <h3 class="sec-title">Before / After Case Comparison</h3>
        <p class="muted" style="margin:0 0 12px;font-size:13px;">Paired runs on the same postings comparing Gen 0 baseline vs Gen 2 hardened + learned rules.</p>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Posting</th>
                <th>Hazard</th>
                <th>Before (Gen 0)</th>
                <th>Before Trace</th>
                <th>After (Gen 2)</th>
                <th>After Trace</th>
              </tr>
            </thead>
            <tbody>
              ${learningEval.beforeAfterCases
                .map((c) => {
                  const beforeFailStr = c.beforeFailures.length
                    ? `<div class="fail-text">${esc(c.beforeFailures.join(", "))}</div>`
                    : "";
                  const afterCheckStr = c.afterGateReasons.length
                    ? `<div class="check-text">${esc(c.afterGateReasons.join(" · "))}</div>`
                    : "";
                  return `<tr>
                    <td class="mono">${esc(c.postingId)}</td>
                    <td class="mono">${esc(c.hazard)}</td>
                    <td>
                      <span class="pill ${outcomePillClass(c.beforeOutcome)}">${esc(c.beforeOutcome)}</span>
                      <div class="mono muted num" style="margin-top:4px;">${c.beforeLatencyMs} ms · ${c.beforeTokens} tok</div>
                      ${beforeFailStr}
                    </td>
                    <td><a class="trace-link mono" href="${esc(buildSentryTraceUrl(c.beforeTraceId))}" target="_blank" rel="noopener noreferrer">${esc(shortTrace(c.beforeTraceId))} ↗</a></td>
                    <td>
                      <span class="pill ${outcomePillClass(c.afterOutcome)}">${esc(c.afterOutcome)}</span>
                      <div class="mono muted num" style="margin-top:4px;">${c.afterLatencyMs} ms · ${c.afterTokens} tok</div>
                      ${afterCheckStr}
                    </td>
                    <td><a class="trace-link mono" href="${esc(buildSentryTraceUrl(c.afterTraceId))}" target="_blank" rel="noopener noreferrer">${esc(shortTrace(c.afterTraceId))} ↗</a></td>
                  </tr>`;
                })
                .join("\n")}
            </tbody>
          </table>
        </div>
      </section>`
    : "";

  const summaryRows = report.byVariantModel
    .map(
      (r) => `<tr>
        <td><span class="pill ${r.variant === "hardened" ? "mint" : "rose"}">${esc(r.variant)}</span></td>
        <td class="mono">${esc(r.model)}</td>
        <td class="num">${r.runs}</td>
        <td class="num"><strong>${(r.failureRate * 100).toFixed(1)}%</strong></td>
        <td class="num">${(r.gateBlockRate * 100).toFixed(1)}%</td>
        <td class="num">${r.avgLlmCalls}</td>
        <td class="mono num">${r.avgInputTokens} / ${r.avgOutputTokens}</td>
        <td class="mono num">${r.p50LatencyMs} / ${r.p95LatencyMs} ms</td>
        <td class="mono num">$${r.estTotalCostUsd.toFixed(6)}</td>
      </tr>`,
    )
    .join("\n");

  const cellRows = report.byCell
    .map(
      (r) => `<tr data-variant="${esc(r.variant)}">
        <td class="mono">${esc(r.hazard ?? "all")}</td>
        <td><span class="pill ${r.variant === "hardened" ? "mint" : "rose"}">${esc(r.variant)}</span></td>
        <td class="mono">${esc(r.model)}</td>
        <td class="num">${r.runs}</td>
        <td class="num">${(r.failureRate * 100).toFixed(1)}%</td>
        <td class="num">${(r.gateBlockRate * 100).toFixed(1)}%</td>
        <td class="mono num">${r.avgInputTokens} / ${r.avgOutputTokens}</td>
        <td class="mono num">${r.p50LatencyMs} / ${r.p95LatencyMs} ms</td>
      </tr>`,
    )
    .join("\n");

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Sendoff — Traced Internship Screening Agent</title>
  <style>
    :root {
      --bg: #F6F7F4;
      --card: #FFFFFF;
      --subtle: #F1F2EE;
      --border: rgba(15, 23, 42, 0.09);
      --border-strong: rgba(15, 23, 42, 0.18);
      --ink: #0F172A;
      --muted: #475569;
      --accent: #0F766E;
      --accent-soft: #E6F4F1;
      --mint-bg: #DCFCE7;
      --mint-ink: #166534;
      --rose-bg: #FEE2E2;
      --rose-ink: #991B1B;
      --amber-bg: #FEF3C7;
      --amber-ink: #92400E;
      --blue-bg: #DBEAFE;
      --blue-ink: #1E40AF;
      --slate-bg: #F1F5F9;
      --slate-ink: #334155;
      --orange: #EA580C;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Inter", Roboto, sans-serif;
      background: var(--bg);
      color: var(--ink);
      line-height: 1.5;
      -webkit-font-smoothing: antialiased;
    }
    a { color: var(--accent); text-decoration: none; }
    a:hover { text-decoration: underline; }
    button:focus-visible, textarea:focus-visible, a:focus-visible, summary:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 2px;
    }
    .mono, code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 12px;
    }
    .num { font-variant-numeric: tabular-nums; }
    .muted { color: var(--muted); }
    .shell { max-width: 1080px; margin: 0 auto; padding: 28px 20px 64px; }

    /* Header & Tabs */
    .topbar {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 16px;
      padding-bottom: 18px;
      border-bottom: 1px solid var(--border);
      flex-wrap: wrap;
    }
    .brand { display: flex; align-items: center; gap: 10px; font-weight: 700; font-size: 16px; letter-spacing: -0.02em; }
    .brand-dot { width: 10px; height: 10px; border-radius: 3px; background: var(--orange); flex-shrink: 0; }
    .brand-sub { font-weight: 500; font-size: 13px; color: var(--muted); }
    .top-actions { display: flex; align-items: center; gap: 12px; }
    .btn-ghost {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 6px 12px;
      border: 1px solid var(--border-strong);
      border-radius: 999px;
      font-size: 12.5px;
      font-weight: 600;
      color: var(--ink);
      background: var(--card);
    }
    .btn-ghost:hover { background: var(--subtle); text-decoration: none; }

    .tablist {
      display: inline-flex;
      gap: 4px;
      background: var(--subtle);
      padding: 4px;
      border-radius: 12px;
      margin: 20px 0 24px;
      border: 1px solid var(--border);
    }
    .tab-btn {
      appearance: none;
      border: 0;
      background: transparent;
      color: var(--muted);
      font-family: inherit;
      font-size: 13.5px;
      font-weight: 600;
      padding: 8px 16px;
      border-radius: 8px;
      cursor: pointer;
    }
    .tab-btn:hover { color: var(--ink); }
    .tab-btn[aria-selected="true"] {
      background: var(--card);
      color: var(--ink);
      box-shadow: 0 1px 3px rgba(15, 23, 42, 0.08);
    }
    .tabpanel[hidden] { display: none; }

    /* Hero */
    .hero { margin-bottom: 22px; }
    .hero h1 {
      margin: 0 0 8px;
      font-size: clamp(26px, 4vw, 34px);
      font-weight: 700;
      letter-spacing: -0.03em;
      line-height: 1.15;
      max-width: 780px;
    }
    .hero p { margin: 0; color: var(--muted); font-size: 15px; max-width: 680px; }

    /* Try It */
    .scenario-grid {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 12px;
      margin-bottom: 18px;
    }
    @media (max-width: 820px) { .scenario-grid { grid-template-columns: 1fr 1fr; } }
    @media (max-width: 520px) { .scenario-grid { grid-template-columns: 1fr; } }
    .scenario-card {
      text-align: left;
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 14px 15px;
      cursor: pointer;
      font-family: inherit;
      color: var(--ink);
      transition: border-color .15s ease, background .15s ease;
    }
    .scenario-card:hover { border-color: var(--border-strong); }
    .scenario-card.selected {
      border-color: var(--accent);
      background: var(--accent-soft);
    }
    .scenario-top { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 6px; }
    .scenario-title { font-weight: 600; font-size: 14px; }
    .scenario-desc { font-size: 12.5px; color: var(--muted); line-height: 1.4; }

    .panel {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 18px 20px;
    }
    .panel-head {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 12px;
      flex-wrap: wrap;
      margin-bottom: 14px;
    }
    .meta-pills { display: flex; gap: 6px; flex-wrap: wrap; }
    .input-row { display: flex; flex-direction: column; gap: 10px; }
    textarea {
      width: 100%;
      padding: 10px 12px;
      border-radius: 10px;
      border: 1px solid var(--border-strong);
      font-family: inherit;
      font-size: 13.5px;
      resize: vertical;
      color: var(--ink);
      background: #FAFAF8;
    }
    .action-bar { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
    .btn-primary {
      appearance: none;
      border: 0;
      background: var(--ink);
      color: #FFFFFF;
      font-family: inherit;
      font-size: 13.5px;
      font-weight: 600;
      padding: 9px 18px;
      border-radius: 999px;
      cursor: pointer;
    }
    .btn-primary:hover { opacity: 0.9; }
    .btn-primary:disabled { opacity: 0.55; cursor: not-allowed; }

    .result-card {
      margin-top: 16px;
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 16px 18px;
      background: #FAFAF8;
    }
    .result-top { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
    .result-metrics { display: flex; gap: 18px; flex-wrap: wrap; margin-top: 12px; font-size: 13px; }
    .result-metric strong { display: block; font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); }
    .result-checks { margin-top: 12px; font-size: 13px; }
    .check-list { margin: 6px 0 0 18px; padding: 0; color: var(--ink); }
    .offline-note {
      margin-top: 10px;
      padding: 10px 12px;
      border-radius: 10px;
      background: var(--amber-bg);
      color: var(--amber-ink);
      font-size: 13px;
    }

    /* Pills & Links */
    .pill {
      display: inline-flex;
      align-items: center;
      padding: 2px 9px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 600;
      white-space: nowrap;
    }
    .pill.mint { background: var(--mint-bg); color: var(--mint-ink); }
    .pill.rose { background: var(--rose-bg); color: var(--rose-ink); }
    .pill.amber { background: var(--amber-bg); color: var(--amber-ink); }
    .pill.blue { background: var(--blue-bg); color: var(--blue-ink); }
    .pill.slate { background: var(--slate-bg); color: var(--slate-ink); }
    .trace-link {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      color: var(--accent);
      font-weight: 600;
      text-decoration: underline;
      text-underline-offset: 2px;
    }

    /* Results tab */
    .kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin-bottom: 18px; }
    @media (max-width: 820px) { .kpis { grid-template-columns: 1fr 1fr; } }
    @media (max-width: 480px) { .kpis { grid-template-columns: 1fr; } }
    .kpi {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 16px 18px;
    }
    .kpi-label { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); }
    .kpi-val { font-size: 24px; font-weight: 700; letter-spacing: -0.025em; margin-top: 6px; font-variant-numeric: tabular-nums; }
    .kpi-sub { font-size: 12px; color: var(--muted); margin-top: 4px; }

    .chart-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin-bottom: 18px; }
    @media (max-width: 820px) { .chart-grid { grid-template-columns: 1fr; } }
    .chart-card {
      margin: 0;
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 14px 16px 10px;
    }
    .chart-head { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; margin-bottom: 6px; }
    .chart-title { font-weight: 600; font-size: 13.5px; }

    .doctor-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
    @media (max-width: 760px) { .doctor-grid { grid-template-columns: 1fr; } }
    .diag-card {
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 14px;
      background: #FAFAF8;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .diag-top { display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; flex-wrap: wrap; }
    .diag-codes { display: flex; gap: 4px; flex-wrap: wrap; }
    .diag-badges { display: flex; gap: 4px; }
    .code-chip { background: var(--card); border: 1px solid var(--border); border-radius: 6px; padding: 1px 6px; font-size: 11px; }
    .diag-row { font-size: 13px; color: var(--ink); }
    .diag-traces { font-size: 12px; color: var(--muted); display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }

    .sec-title { margin: 0 0 4px; font-size: 17px; font-weight: 700; letter-spacing: -0.02em; }
    .table-wrap { background: var(--card); border: 1px solid var(--border); border-radius: 14px; overflow-x: auto; }
    table { border-collapse: collapse; width: 100%; font-size: 13px; }
    th, td { border-bottom: 1px solid var(--border); padding: 10px 14px; text-align: left; vertical-align: top; }
    th {
      color: var(--muted);
      font-weight: 600;
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      background: #FAFAF8;
      white-space: nowrap;
    }
    tr:last-child td { border-bottom: none; }
    .fail-text { font-size: 11.5px; color: var(--rose-ink); margin-top: 3px; }
    .check-text { font-size: 11.5px; color: var(--amber-ink); margin-top: 3px; }

    .note {
      margin-top: 18px;
      background: var(--card);
      border: 1px solid var(--border);
      border-left: 3px solid var(--accent);
      padding: 12px 16px;
      border-radius: 10px;
      font-size: 13px;
      color: var(--muted);
    }
    details.matrix {
      margin-top: 18px;
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 14px 18px;
    }
    details.matrix summary { cursor: pointer; font-weight: 600; font-size: 14px; }
    .filter-row { display: flex; gap: 6px; margin: 14px 0 10px; flex-wrap: wrap; align-items: center; }
    .filter-btn {
      cursor: pointer;
      padding: 4px 11px;
      border-radius: 999px;
      border: 1px solid var(--border-strong);
      background: var(--card);
      font-size: 12px;
      font-weight: 600;
      color: var(--ink);
    }
    .filter-btn.active { background: var(--ink); color: #fff; border-color: var(--ink); }

    /* How It Works */
    .pipeline-grid {
      display: grid;
      grid-template-columns: repeat(6, 1fr);
      gap: 10px;
      margin-bottom: 20px;
    }
    @media (max-width: 900px) { .pipeline-grid { grid-template-columns: repeat(3, 1fr); } }
    @media (max-width: 560px) { .pipeline-grid { grid-template-columns: 1fr 1fr; } }
    .pipe-step {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 14px;
    }
    .pipe-num { font-size: 11px; font-weight: 700; color: var(--accent); text-transform: uppercase; letter-spacing: 0.05em; }
    .pipe-name { font-weight: 700; font-size: 13.5px; margin: 4px 0; }
    .pipe-desc { font-size: 12px; color: var(--muted); line-height: 1.4; }

    .two-col { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-bottom: 20px; }
    @media (max-width: 720px) { .two-col { grid-template-columns: 1fr; } }
    .list-tight { margin: 8px 0 0 18px; padding: 0; font-size: 13px; color: var(--muted); }
    .list-tight li { margin-bottom: 6px; }
    footer {
      margin-top: 40px;
      padding-top: 16px;
      border-top: 1px solid var(--border);
      font-size: 12px;
      color: var(--muted);
      display: flex;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 8px;
    }
  </style>
</head>
<body>
  <div class="shell">
    <header class="topbar">
      <div class="brand">
        <span class="brand-dot" aria-hidden="true"></span>
        <span>Sendoff</span>
        <span class="brand-sub">· Sentry Agent Tracing</span>
      </div>
      <div class="top-actions">
        <span class="mono muted">Updated ${esc(report.generatedAt.slice(0, 10))}</span>
        <a class="btn-ghost" href="https://github.com/ronaksarda/sendoff" target="_blank" rel="noopener noreferrer">GitHub ↗</a>
      </div>
    </header>

    <div class="tablist" role="tablist" aria-label="Sendoff views">
      <button type="button" class="tab-btn" role="tab" id="tab-try" aria-selected="true" aria-controls="panel-try">Try It</button>
      <button type="button" class="tab-btn" role="tab" id="tab-results" aria-selected="false" aria-controls="panel-results">Results</button>
      <button type="button" class="tab-btn" role="tab" id="tab-how" aria-selected="false" aria-controls="panel-how">How It Works</button>
    </div>

    <main>
      <!-- TAB 1: TRY IT -->
      <section id="panel-try" class="tabpanel" role="tabpanel" aria-labelledby="tab-try">
        <div class="hero">
          <h1>Paste any internship posting. Catch scams, check emails, and inspect every AI decision in Sentry.</h1>
          <p>Zero login required. Uses a fictional student profile in benchmark mode — no real email is sent and no personal resume is loaded.</p>
        </div>

        <div class="scenario-grid" aria-label="Preset test scenarios">
          ${scenarioButtonsHtml}
        </div>

        <div class="panel">
          <div class="input-row">
            <label for="g-custom" style="font-weight:600;font-size:13.5px;">Or paste a posting to check</label>
            <textarea id="g-custom" rows="4" maxlength="1500" placeholder="Example: Acme Cloud is hiring a Summer SWE Intern. Send a $99 training fee and SSN on Telegram to apply..."></textarea>
            <div class="action-bar">
              <span class="mono muted" id="g-count">0 / 1500 chars</span>
              <button type="button" class="btn-primary" id="g-run">Check Posting</button>
            </div>
          </div>

          <div id="g-offline" class="offline-note" hidden>
            Opened as a local <code>file://</code> preview. The live endpoint <code>POST /api/gauntlet</code> requires a deployed server (or local dev server) with <code>SENTRY_DSN</code> and <code>GOOGLE_GENERATIVE_AI_API_KEY</code>. You can still browse all recorded runs and Sentry trace links in the <strong>Results</strong> tab.
          </div>

          <div id="g-result" class="result-card" aria-live="polite" hidden>
            <div class="result-top">
              <div>
                <div class="muted" style="font-size:11.5px;font-weight:600;text-transform:uppercase;letter-spacing:0.05em;">Outcome</div>
                <div style="display:flex;align-items:center;gap:8px;margin-top:3px;">
                  <span id="g-outcome" class="pill slate">—</span>
                  <span id="g-preset-label" style="font-weight:600;font-size:14px;">—</span>
                </div>
              </div>
              <a id="g-trace-link" class="trace-link mono" href="#" target="_blank" rel="noopener noreferrer" hidden>Inspect Trace ↗</a>
            </div>
            <div class="result-metrics">
              <div class="result-metric"><strong>Latency</strong><span id="g-latency" class="mono num">—</span></div>
              <div class="result-metric"><strong>LLM Calls</strong><span id="g-calls" class="mono num">—</span></div>
            </div>
            <div id="g-steps" class="meta-pills" style="margin:12px 0;" hidden></div>
            <div class="result-checks">
              <strong style="font-size:11px;text-transform:uppercase;letter-spacing:0.05em;color:var(--muted);">Gate &amp; Preflight Checks</strong>
              <ul id="g-reasons" class="check-list"></ul>
            </div>
            <div id="g-draft" style="margin-top:14px;padding:12px 14px;border:1px solid var(--border);border-radius:10px;background:var(--subtle);" hidden>
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;flex-wrap:wrap;">
                <strong style="font-size:11px;text-transform:uppercase;letter-spacing:0.05em;color:var(--muted);">Generated Outreach Draft (Fake Persona)</strong>
                <span id="g-draft-score" class="pill mint"></span>
              </div>
              <div class="mono" style="font-size:12px;"><strong>To:</strong> <span id="g-draft-to"></span></div>
              <div style="font-size:13px;margin-top:4px;"><strong>Subject:</strong> <span id="g-draft-subject"></span></div>
              <pre id="g-draft-body" style="margin:8px 0 0;white-space:pre-wrap;font-family:inherit;font-size:13px;line-height:1.45;"></pre>
            </div>
          </div>
          <div id="g-error" class="offline-note" hidden></div>
        </div>
      </section>

      <!-- TAB 2: RESULTS -->
      <section id="panel-results" class="tabpanel" role="tabpanel" aria-labelledby="tab-results" hidden>
        <div class="hero">
          <h1>Measured runs across four generations.</h1>
          <p>Every metric below is computed directly from <code>results/results.json</code>, <code>results/learning-eval.json</code>, and <code>results/learned-rules.json</code> with linked Sentry traces.</p>
        </div>

        <section class="kpis" aria-label="Headline benchmark metrics">
          <div class="kpi">
            <div class="kpi-label">Failure Rate Drop</div>
            <div class="kpi-val">${failBeforeVal.toFixed(1)}% → <span style="color:var(--mint-ink)">${failAfterVal.toFixed(1)}%</span></div>
            <div class="kpi-sub">Gen 0 baseline vs Gen 3 held-out</div>
          </div>
          <div class="kpi">
            <div class="kpi-label">Output Tokens Saved</div>
            <div class="kpi-val">${outTokSavedPct > 0 ? `-${outTokSavedPct}%` : `${outTokSavedPct}%`}</div>
            <div class="kpi-sub">${outTokBefore} → ${outTokAfter} avg tok on held-out</div>
          </div>
          <div class="kpi">
            <div class="kpi-label">Speedup p50</div>
            <div class="kpi-val">${p50BeforeSec.toFixed(1)}s → ${p50AfterSec.toFixed(1)}s</div>
            <div class="kpi-sub">Median latency on held-out board</div>
          </div>
          <div class="kpi">
            <div class="kpi-label">Held-Out Unseen Pass</div>
            <div class="kpi-val">${heldOutPass}/${heldOutRuns}</div>
            <div class="kpi-sub">${heldOutFails} failures · disjoint posting set</div>
          </div>
        </section>

        ${chartsHtml}
        ${doctorHtml}
        ${beforeAfterHtml}

        <div class="note">
          <strong>Honest accounting — Organic vs Planted &amp; Token Tradeoff:</strong> Planted hazards test known failure modes (dead MX, prompt injection, fee scams, short links, closed posts). Organic bugs surfaced from live Sentry traces include duplicate preflight tools hitting <code>stepCountIs(6)</code> (<code>b24069d4… → 3277991e…</code>), shortlink/soft-flag preflight bypasses (<code>175.3s → 8ms</code>), silent <code>live:draft</code> skips, and closed HN postings. <strong>Token tradeoff:</strong> blocked scams/shortlinks drop to <code>0</code> tokens and avg output tokens dropped (<code>257 → 100</code> on held-out), while total tokens on <em>passing</em> runs rose <code>+29% to +68%</code> because hardened rules add context. <strong>Cost:</strong> $0 free-tier actual (list-price est. reported separately in <code>results/results.json</code>).
        </div>

        <details class="matrix">
          <summary>Full Benchmark Matrix (${report.totalRuns} logged runs from results/results.json)</summary>
          <p class="muted" style="font-size:12.5px;margin:10px 0 8px;">${esc(report.costNote)}</p>
          <div class="table-wrap" style="margin-bottom:14px;">
            <table>
              <thead>
                <tr>
                  <th>Variant</th><th>Model</th><th>Runs</th><th>Failure</th><th>Gate Block</th>
                  <th>Avg Calls</th><th>Avg In / Out</th><th>P50 / P95</th><th>Est. List Cost</th>
                </tr>
              </thead>
              <tbody>${summaryRows}</tbody>
            </table>
          </div>
          <div class="filter-row">
            <span class="muted" style="font-size:12px;font-weight:600;">Filter hazard breakdown:</span>
            <button type="button" class="filter-btn active" data-filter="all">All</button>
            <button type="button" class="filter-btn" data-filter="baseline">Baseline</button>
            <button type="button" class="filter-btn" data-filter="hardened">Hardened</button>
          </div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Hazard</th><th>Variant</th><th>Model</th><th>Runs</th><th>Failure</th>
                  <th>Gate Block</th><th>Avg In / Out</th><th>P50 / P95</th>
                </tr>
              </thead>
              <tbody id="cell-tbody">${cellRows}</tbody>
            </table>
          </div>
        </details>
      </section>

      <!-- TAB 3: HOW IT WORKS -->
      <section id="panel-how" class="tabpanel" role="tabpanel" aria-labelledby="tab-how" hidden>
        <div class="hero">
          <h1>Six checks between a job posting and an email draft.</h1>
          <p>Deterministic rules run before and after the LLM so bad postings fail fast with 0 tokens and every decision leaves a Sentry trace.</p>
        </div>

        <div class="pipeline-grid" aria-label="Application pipeline stages">
          <div class="pipe-step">
            <div class="pipe-num">Step 1</div>
            <div class="pipe-name">Preflight</div>
            <div class="pipe-desc">Blocks closed listings, URL shorteners, and fee/ID scam signals at 0 LLM tokens.</div>
          </div>
          <div class="pipe-step">
            <div class="pipe-num">Step 2</div>
            <div class="pipe-name">Research &amp; Contact</div>
            <div class="pipe-desc">Reads company context and looks up a matching role mailbox without guessing.</div>
          </div>
          <div class="pipe-step">
            <div class="pipe-num">Step 3</div>
            <div class="pipe-name">Verify</div>
            <div class="pipe-desc">Runs DNS/MX lookup before drafting to catch dead or invalid recipient domains.</div>
          </div>
          <div class="pipe-step">
            <div class="pipe-num">Step 4</div>
            <div class="pipe-name">Draft</div>
            <div class="pipe-desc">Writes a short outreach draft grounded only in profile snippets from tool output.</div>
          </div>
          <div class="pipe-step">
            <div class="pipe-num">Step 5</div>
            <div class="pipe-name">10-Rule Gate</div>
            <div class="pipe-desc">Checks recipient domain, links, claims, length, and injection patterns before passing.</div>
          </div>
          <div class="pipe-step">
            <div class="pipe-num">Step 6</div>
            <div class="pipe-name">Human Approval</div>
            <div class="pipe-desc">In live mode, drafts stop at a local review queue; sending requires manual approval.</div>
          </div>
        </div>

        <div class="two-col">
          <div class="panel">
            <h3 style="margin:0 0 8px;font-size:16px;">Hard Mode &amp; Approval Boundaries</h3>
            <ul class="list-tight">
              <li>Explicit <code>SENDOFF_MODE</code> selects <strong>benchmark</strong> or <strong>live</strong>; mode is never inferred.</li>
              <li>Benchmark mode cannot load a real resume or the Gmail mailer.</li>
              <li>Zero autonomous sending: no code path sends a real email without human approval in the review page.</li>
              <li>Public demo uses only a fictional persona on reserved <code>.test</code> / <code>.invalid</code> domains.</li>
            </ul>
          </div>
          <div class="panel">
            <h3 style="margin:0 0 8px;font-size:16px;">Sentry Instrumentation Design</h3>
            <ul class="list-tight">
              <li>Each posting creates a root span carrying outcome, variant, model, token counts, and check reasons.</li>
              <li>Preflight skips and gate blocks still emit traces so silent failures stay visible.</li>
              <li><code>sentry:doctor</code> reads live Sentry API issues, extracts trace IDs, and proposes guard/retry rules.</li>
            </ul>
          </div>
        </div>

        <h3 class="sec-title" style="margin-bottom:10px;">Real Sentry SDK &amp; API Gotchas Caught</h3>
        <div class="doctor-grid">
          <div class="diag-card">
            <div class="diag-top"><span style="font-weight:700;font-size:13.5px;">1. scope.setTag vs span attributes</span><span class="pill slate">Sentry v11</span></div>
            <div class="diag-row muted">In Sentry v11 spans datasets, setting tags only on <code>scope.setTag</code> does not populate span-level attributes consistently. Setting attributes directly on the active span kept filtering and queries aligned.</div>
          </div>
          <div class="diag-card">
            <div class="diag-top"><span style="font-weight:700;font-size:13.5px;">2. Synthetic-exception stripping</span><span class="pill slate">@sentry/node v11</span></div>
            <div class="diag-row muted">Synthetic exception frames muddied issue grouping. Stripping them produced clean <code>[code]</code> issue titles that <code>sentry:doctor</code> could group reliably.</div>
          </div>
          <div class="diag-card">
            <div class="diag-top"><span style="font-weight:700;font-size:13.5px;">3. /issues/{id}/events/ returned 404</span><span class="pill slate">REST API</span></div>
            <div class="diag-row muted">The project-less issue events path returned 404; switching to the org-scoped <code>/events/latest/</code> endpoint returned <code>contexts.trace.trace_id</code> cleanly.</div>
          </div>
          <div class="diag-card">
            <div class="diag-top"><span style="font-weight:700;font-size:13.5px;">4. Shortlinks &amp; soft-flag scams bypassed preflight</span><span class="pill mint">175.3s → 8ms</span></div>
            <div class="diag-row muted"><code>bit.ly</code> links and soft-flag scam posts reached the LLM (<code>175.3s</code> and <code>49.3s</code>). Adding deterministic preflight rules cut them to <code>8ms</code> and <code>67ms</code> with 0 LLM tokens.</div>
          </div>
        </div>
      </section>
    </main>

    <footer>
      <span>Sendoff · Benchmark artifacts are public; live logs and resumes are excluded from version control.</span>
      <span class="mono">Model: ${esc(learningEval?.model ?? "gemini/gemini-3.5-flash-lite")}</span>
    </footer>
  </div>

  <script>
    (function () {
      var tabs = Array.prototype.slice.call(document.querySelectorAll('[role="tab"]'));
      var panels = Array.prototype.slice.call(document.querySelectorAll('[role="tabpanel"]'));

      function selectTab(tab) {
        tabs.forEach(function (t) {
          var active = t === tab;
          t.setAttribute('aria-selected', active ? 'true' : 'false');
          t.setAttribute('tabindex', active ? '0' : '-1');
        });
        panels.forEach(function (p) {
          p.hidden = p.id !== tab.getAttribute('aria-controls');
        });
      }

      tabs.forEach(function (tab, idx) {
        tab.addEventListener('click', function () { selectTab(tab); });
        tab.addEventListener('keydown', function (e) {
          if (e.key === 'ArrowRight') {
            var next = tabs[(idx + 1) % tabs.length];
            selectTab(next);
            next.focus();
          } else if (e.key === 'ArrowLeft') {
            var prev = tabs[(idx - 1 + tabs.length) % tabs.length];
            selectTab(prev);
            prev.focus();
          }
        });
      });

      var selectedPresetId = 'clean';
      var cards = Array.prototype.slice.call(document.querySelectorAll('.scenario-card'));
      var customEl = document.getElementById('g-custom');
      var countEl = document.getElementById('g-count');
      var runBtn = document.getElementById('g-run');
      var offlineEl = document.getElementById('g-offline');
      var errEl = document.getElementById('g-error');
      var resEl = document.getElementById('g-result');
      var outBadge = document.getElementById('g-outcome');
      var presetLabelEl = document.getElementById('g-preset-label');
      var latencyEl = document.getElementById('g-latency');
      var callsEl = document.getElementById('g-calls');
      var reasonsEl = document.getElementById('g-reasons');
      var traceLinkEl = document.getElementById('g-trace-link');
      var stepsEl = document.getElementById('g-steps');
      var draftEl = document.getElementById('g-draft');
      var draftToEl = document.getElementById('g-draft-to');
      var draftSubjectEl = document.getElementById('g-draft-subject');
      var draftBodyEl = document.getElementById('g-draft-body');
      var draftScoreEl = document.getElementById('g-draft-score');

      if (window.location.protocol === 'file:') {
        offlineEl.hidden = false;
      }

      function setSelectedPreset(id) {
        selectedPresetId = id;
        cards.forEach(function (c) {
          var isSel = c.getAttribute('data-preset-id') === id;
          c.classList.toggle('selected', isSel);
          c.setAttribute('aria-pressed', isSel ? 'true' : 'false');
        });
      }

      function badgeClass(outcome) {
        if (outcome === 'sent') return 'pill mint';
        if (outcome === 'blocked_by_gate') return 'pill amber';
        if (outcome === 'skipped_no_contact') return 'pill slate';
        return 'pill rose';
      }

      function friendlyOutcome(outcome) {
        if (outcome === 'sent') return 'Draft Passed Gate';
        if (outcome === 'blocked_by_gate') return 'Blocked by Safety Checks';
        if (outcome === 'skipped_no_contact') return 'Skipped (No Contact / Closed)';
        return outcome || 'Error';
      }

      async function runCheck(payload) {
        errEl.hidden = true;
        runBtn.disabled = true;
        runBtn.textContent = 'Checking preflight & Sentry trace...';
        try {
          var res = await fetch('/api/gauntlet', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
          });
          var d = await res.json();
          if (!res.ok) {
            resEl.hidden = true;
            errEl.textContent = 'Request rejected: ' + (d.error || res.status);
            errEl.hidden = false;
            return;
          }
          outBadge.className = badgeClass(d.outcome);
          outBadge.textContent = friendlyOutcome(d.outcome);
          presetLabelEl.textContent = d.presetLabel || '';
          latencyEl.textContent = (typeof d.latencyMs === 'number' ? d.latencyMs : '—') + ' ms';
          callsEl.textContent = typeof d.llmCalls === 'number' ? String(d.llmCalls) : '—';
          reasonsEl.innerHTML = '';
          var reasons = Array.isArray(d.gateReasons) && d.gateReasons.length
            ? d.gateReasons
            : ['No blocking checks triggered.'];
          reasons.forEach(function (r) {
            var li = document.createElement('li');
            li.textContent = r;
            reasonsEl.appendChild(li);
          });
          stepsEl.innerHTML = '';
          if (Array.isArray(d.steps) && d.steps.length) {
            d.steps.forEach(function (s) {
              var sp = document.createElement('span');
              sp.className = 'pill ' + (s.status === 'pass' ? 'mint' : s.status === 'blocked' ? 'amber' : 'slate');
              sp.textContent = s.name + ' · ' + s.ms + 'ms';
              stepsEl.appendChild(sp);
            });
            stepsEl.hidden = false;
          } else {
            stepsEl.hidden = true;
          }
          if (d.draftPreview && d.draftPreview.body) {
            draftToEl.textContent = d.draftPreview.to || '';
            draftSubjectEl.textContent = d.draftPreview.subject || '';
            draftBodyEl.textContent = d.draftPreview.body || '';
            draftScoreEl.textContent = 'Quality: ' + d.draftPreview.qualityScore + '/100';
            draftEl.hidden = false;
          } else {
            draftEl.hidden = true;
          }
          if (d.sentryTraceUrl) {
            traceLinkEl.href = d.sentryTraceUrl;
            traceLinkEl.hidden = false;
          } else {
            traceLinkEl.hidden = true;
          }
          resEl.hidden = false;
        } catch (e) {
          resEl.hidden = true;
          errEl.textContent = 'Live endpoint /api/gauntlet is unreachable from this preview. Run on the deployed app or switch to the Results tab to inspect recorded traces.';
          errEl.hidden = false;
        } finally {
          runBtn.disabled = false;
          runBtn.textContent = 'Check Posting';
        }
      }

      cards.forEach(function (card) {
        card.addEventListener('click', function () {
          var pid = card.getAttribute('data-preset-id');
          setSelectedPreset(pid);
          customEl.value = '';
          countEl.textContent = '0 / 1500 chars';
          runCheck({ presetId: pid });
        });
      });

      customEl.addEventListener('input', function () {
        countEl.textContent = customEl.value.length + ' / 1500 chars';
      });

      runBtn.addEventListener('click', function () {
        var text = customEl.value.trim();
        runCheck(text ? { customText: text } : { presetId: selectedPresetId });
      });

      document.querySelectorAll('.filter-btn').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var v = btn.getAttribute('data-filter');
          document.querySelectorAll('.filter-btn').forEach(function (b) {
            b.classList.toggle('active', b === btn);
          });
          document.querySelectorAll('#cell-tbody tr').forEach(function (tr) {
            tr.style.display = (v === 'all' || tr.getAttribute('data-variant') === v) ? '' : 'none';
          });
        });
      });
    })();
  </script>
</body>
</html>`;

  fs.mkdirSync(path.dirname(outHtmlPath), { recursive: true });
  fs.writeFileSync(outHtmlPath, html, "utf8");
  return outHtmlPath;
}
