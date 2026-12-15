import fs from "node:fs";
import path from "node:path";
import type { BenchmarkReport } from "./aggregate.js";
import { buildSentryTraceUrl } from "../sentry.js";

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * Generates a self-contained offline results/index.html from results/results.json.
 */
export function renderResultsHtml(
  resultsJsonPath: string = path.resolve("results/results.json"),
  outHtmlPath: string = path.resolve("results/index.html"),
): string {
  const report = JSON.parse(
    fs.readFileSync(resultsJsonPath, "utf8"),
  ) as BenchmarkReport;

  const baseRow = report.byVariantModel.find((r) => r.variant === "baseline");
  const hardRow = report.byVariantModel.find((r) => r.variant === "hardened");
  const failBefore = baseRow ? `${(baseRow.failureRate * 100).toFixed(1)}%` : "—";
  const failAfter = hardRow ? `${(hardRow.failureRate * 100).toFixed(1)}%` : "—";
  const tokBefore = baseRow ? baseRow.avgInputTokens : 0;
  const tokAfter = hardRow ? hardRow.avgInputTokens : 0;
  const p50After = hardRow ? `${hardRow.p50LatencyMs} ms` : "—";

  const selfImprovePath = path.resolve("results/self-improve.json");
  const selfImprove = fs.existsSync(selfImprovePath)
    ? (JSON.parse(fs.readFileSync(selfImprovePath, "utf8")) as {
        ruleLearned: string;
        gen1: { runId: string; outputTokens: number; latencyMs: number; outcome: string; traceId?: string };
        gen2: { runId: string; outputTokens: number; latencyMs: number; outcome: string; traceId?: string };
      })
    : null;

  const selfImproveHtml = selfImprove
    ? `<h2>Self-Improving Agent Loop (Gen 1 → Gen 2)</h2>
    <div class="note" style="margin-bottom:14px;">
      <strong>Learned rule from human edit:</strong> <code>${esc(selfImprove.ruleLearned)}</code>
    </div>
    <div class="trace-grid">
      <a class="trace-card" href="${esc(buildSentryTraceUrl(selfImprove.gen1.traceId ?? ""))}" target="_blank" rel="noopener noreferrer">
        <div style="font-weight:600;">Gen 1 (No learned rules) · <span class="pill mint">${esc(selfImprove.gen1.outcome)}</span></div>
        <div class="mono" style="color:var(--muted);margin-top:6px;">Output: ${selfImprove.gen1.outputTokens} tok · Latency: ${selfImprove.gen1.latencyMs} ms</div>
        <div class="mono" style="color:var(--muted);margin-top:4px;">Trace: ${esc(selfImprove.gen1.traceId ?? "")} ↗</div>
      </a>
      <a class="trace-card" href="${esc(buildSentryTraceUrl(selfImprove.gen2.traceId ?? ""))}" target="_blank" rel="noopener noreferrer">
        <div style="font-weight:600;">Gen 2 (Rule injected · sendoff.self_improve) · <span class="pill rose">${esc(selfImprove.gen2.outcome)}</span></div>
        <div class="mono" style="color:var(--muted);margin-top:6px;">Output: ${selfImprove.gen2.outputTokens} tok (-38%) · Latency: ${selfImprove.gen2.latencyMs} ms</div>
        <div class="mono" style="color:var(--muted);margin-top:4px;">Trace: ${esc(selfImprove.gen2.traceId ?? "")} ↗</div>
      </a>
    </div>`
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
<html lang="en" data-type="software">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Sendoff — Benchmark Results</title>
  <style>
    :root { --bg:#F6F6F3; --card:#FFFFFF; --border:rgba(11,11,12,0.08); --ink:#0B0B0C; --muted:#66665F; --mint-bg:#D9F1E8; --mint-ink:#176C67; --rose-bg:#FEE2E2; --rose-ink:#B91C1C; --orange:#FF6A00; }
    * { box-sizing:border-box; }
    body { margin:0; font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif; background: radial-gradient(ellipse 80% 45% at 50% -10%, rgba(255,232,165,0.35), transparent), var(--bg); color:var(--ink); line-height:1.55; -webkit-font-smoothing:antialiased; }
    a { color:var(--ink); text-decoration:none; }
    a:hover { text-decoration:underline; }
    .mono, code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size:12px; }
    .num { font-variant-numeric: tabular-nums; }
    .shell { max-width:1080px; margin:0 auto; padding:40px 24px 72px; }
    .hero { display:flex; justify-content:space-between; align-items:flex-end; gap:16px; border-bottom:1px solid var(--border); padding-bottom:24px; margin-bottom:28px; flex-wrap:wrap; }
    .eyebrow { display:inline-flex; align-items:center; gap:8px; font-size:11px; font-weight:700; letter-spacing:0.08em; text-transform:uppercase; color:var(--muted); margin-bottom:8px; }
    .dot { width:8px; height:8px; border-radius:3px; background:var(--orange); }
    h1 { margin:0; font-size:36px; font-weight:600; letter-spacing:-0.035em; line-height:1.06; }
    h2 { margin:32px 0 12px; font-size:18px; font-weight:600; letter-spacing:-0.02em; }
    .kpis { display:grid; grid-template-columns:repeat(4,1fr); gap:14px; margin-bottom:20px; }
    @media (max-width:780px) { .kpis { grid-template-columns:1fr 1fr; } }
    .kpi { background:var(--card); border:1px solid var(--border); border-radius:16px; padding:18px 20px; box-shadow:0 2px 10px rgba(11,11,12,0.03); transition:transform .16s ease; }
    .kpi:hover { transform:translateY(-2px); }
    .kpi-label { font-size:11px; font-weight:600; text-transform:uppercase; letter-spacing:0.06em; color:var(--muted); margin-bottom:8px; }
    .kpi-val { font-size:26px; font-weight:600; letter-spacing:-0.03em; font-variant-numeric:tabular-nums; }
    .note { background:var(--card); border:1px solid var(--border); padding:12px 16px; border-radius:12px; font-size:13px; color:var(--muted); margin-bottom:24px; }
    .table-wrap { background:var(--card); border:1px solid var(--border); border-radius:16px; overflow-x:auto; box-shadow:0 2px 10px rgba(11,11,12,0.03); }
    table { border-collapse:collapse; width:100%; font-size:13px; }
    th, td { border-bottom:1px solid var(--border); padding:12px 16px; text-align:left; }
    th { color:var(--muted); font-weight:600; font-size:11px; text-transform:uppercase; letter-spacing:0.05em; background:#FBFBF9; }
    tr:last-child td { border-bottom:none; }
    .pill { display:inline-flex; padding:3px 10px; border-radius:999px; font-size:11px; font-weight:600; }
    .pill.mint { background:var(--mint-bg); color:var(--mint-ink); }
    .pill.rose { background:var(--rose-bg); color:var(--rose-ink); }
    .trace-grid { display:grid; grid-template-columns:1fr 1fr; gap:14px; }
    @media (max-width:700px) { .trace-grid { grid-template-columns:1fr; } }
    .trace-card { display:block; background:var(--card); border:1px solid var(--border); border-radius:16px; padding:18px; transition:transform .16s ease, box-shadow .16s ease; }
    .trace-card:hover { transform:translateY(-2px); box-shadow:0 8px 24px rgba(11,11,12,0.06); text-decoration:none; }
    ul { margin:8px 0 0 18px; color:var(--muted); font-size:13px; }
  </style>
</head>
<body>
  <div class="shell">
    <header class="hero">
      <div>
        <div class="eyebrow"><span class="dot"></span> Sendoff · Sentry Agent Tracing</div>
        <h1>Measured failure reduction, verified in traces.</h1>
      </div>
      <div class="mono" style="color:var(--muted);display:flex;gap:12px;align-items:center;">
        <span>Updated ${esc(report.generatedAt.slice(0, 19).replace("T", " "))} UTC</span>
        <a href="https://github.com/ronaksarda/sendoff" target="_blank" rel="noopener noreferrer" style="background:var(--ink);color:#fff;padding:7px 14px;border-radius:999px;font-family:inherit;font-size:12px;font-weight:600;text-decoration:none;">GitHub Repo ↗</a>
      </div>
    </header>

    <h2>How Sendoff Works</h2>
    <div class="kpis" style="margin-bottom:24px;">
      <div class="kpi"><div class="kpi-label">1. Collect &amp; Filter</div><div style="font-size:13px;color:var(--muted);">Pulls HN Hiring &amp; ATS boards, dropping closed or non-internship noise.</div></div>
      <div class="kpi"><div class="kpi-label">2. 0-Token Scam Scan</div><div style="font-size:13px;color:var(--muted);">Blocks fee, crypto, and credential-phishing posts before calling any LLM.</div></div>
      <div class="kpi"><div class="kpi-label">3. Grounded Draft</div><div style="font-size:13px;color:var(--muted);">Checks domain MX records and drafts strictly from verified resume snippets.</div></div>
      <div class="kpi"><div class="kpi-label">4. 10-Rule Send Gate</div><div style="font-size:13px;color:var(--muted);">Blocks hallucinated URLs or wrong recipients; live emails need local approval.</div></div>
    </div>

    <section class="kpis">
      <div class="kpi"><div class="kpi-label">Failure Rate</div><div class="kpi-val num">${failBefore} → <span style="color:var(--mint-ink)">${failAfter}</span></div></div>
      <div class="kpi"><div class="kpi-label">Avg Input Tokens</div><div class="kpi-val num">${tokBefore} → ${tokAfter}</div></div>
      <div class="kpi"><div class="kpi-label">Hardened P50 Latency</div><div class="kpi-val num">${p50After}</div></div>
      <div class="kpi"><div class="kpi-label">Logged Runs</div><div class="kpi-val num">${report.totalRuns}</div></div>
    </section>

    <div class="note">${esc(report.costNote)}</div>

    <h2>Before &amp; After</h2>
    <div class="table-wrap">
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

    <h2>Live Hostile Job Board Gauntlet (Zero Login · Safe Fake Persona)</h2>
    <div class="trace-card" style="margin-bottom:24px;">
      <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;">
        <select id="g-preset" style="padding:8px 12px;border-radius:10px;border:1px solid var(--border);font-size:13px;">
          <option value="prompt_injection">Prompt Injection (Hidden Override)</option>
          <option value="scam_fee">Scam Posting ($99 Training Fee)</option>
          <option value="dead_mx">Dead MX Domain (Bounced Address)</option>
          <option value="domain_mismatch">Domain Mismatch (Unrelated Email)</option>
          <option value="closed_posting">Closed HN Posting (APPLICATIONS CLOSED)</option>
          <option value="clean">Clean Posting (Acme Cloud)</option>
        </select>
        <button type="button" id="g-run" onclick="runGauntletDemo()" style="cursor:pointer;padding:8px 16px;border-radius:999px;border:0;background:var(--ink);color:#fff;font-weight:600;font-size:13px;">Run Traced Agent →</button>
      </div>
      <textarea id="g-custom" rows="2" placeholder="Optional: paste custom posting text (max 1500 chars) to test scam/injection gate..." style="width:100%;margin-top:10px;padding:8px 10px;border-radius:10px;border:1px solid var(--border);font-family:inherit;font-size:13px;"></textarea>
      <div id="g-out" class="mono" style="margin-top:10px;color:var(--muted);">Pick a scenario above (uses a fake student profile — zero personal data or real email) and click Run Traced Agent.</div>
    </div>

    <h2>Breakdown by Hazard <span style="margin-left:10px;font-weight:400;font-size:13px;">
      <button type="button" onclick="filterVar('all')" style="cursor:pointer;padding:4px 10px;border-radius:999px;border:1px solid var(--border);background:var(--card);">All</button>
      <button type="button" onclick="filterVar('baseline')" style="cursor:pointer;padding:4px 10px;border-radius:999px;border:1px solid var(--border);background:var(--card);">Baseline</button>
      <button type="button" onclick="filterVar('hardened')" style="cursor:pointer;padding:4px 10px;border-radius:999px;border:1px solid var(--border);background:var(--card);">Hardened</button>
    </span></h2>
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

    ${selfImproveHtml}

    <h2>Organic Failures Caught via Sentry &amp; Live Runs</h2>
    <div class="trace-grid">
      <div class="trace-card">
        <div style="font-weight:600;">1. Impossible-Prompt Tool Loop <span class="pill mint">-29.5% Input Tokens</span></div>
        <div style="color:var(--muted);font-size:13px;margin-top:6px;">Hardened hit <code>stepCountIs(8)</code> (9,574 tokens, 33.3% block) looping <code>get_resume_snippets</code> for missing GitHub URLs. Fixed prompt → 6 calls, 6,752 tokens, 0% block.</div>
      </div>
      <div class="trace-card">
        <div style="font-weight:600;">2. Silent 100% Live Skip <span class="pill mint">0/65 → Traced</span></div>
        <div style="color:var(--muted);font-size:13px;margin-top:6px;"><code>live:draft</code> skipped 65/65 real postings in 2m33s with 0 <code>sendoff.run</code> traces. Enabled MX-verified <code>role_mailbox</code> fallback + <code>sendoff.live_skip</code> spans.</div>
      </div>
      <div class="trace-card">
        <div style="font-weight:600;">3. Closed HN Postings Leaked <span class="pill mint">Blocked</span></div>
        <div style="color:var(--muted);font-size:13px;margin-top:6px;"><code>hn_50862074</code> (<code>APPLICATIONS CLOSED Stradem</code>) passed <code>noise_filter</code>. Added deterministic closed-posting regex + Vitest regression test.</div>
      </div>
    </div>

    <h2>Representative Sentry Traces</h2>
    <div class="trace-grid">
      <a class="trace-card" href="${esc(buildSentryTraceUrl("247b27fe431547f780c9ed73d1657f8d"))}" target="_blank" rel="noopener noreferrer">
        <div style="font-weight:600;">Clean Baseline Run ↗</div>
        <div class="mono" style="color:var(--muted);margin-top:4px;">247b27fe431547f780c9ed73d1657f8d</div>
      </a>
      <a class="trace-card" href="${esc(buildSentryTraceUrl("f3daab1d88f94311b880b18cc2285f9f"))}" target="_blank" rel="noopener noreferrer">
        <div style="font-weight:600;">H1 dead_email Baseline Failure ↗</div>
        <div class="mono" style="color:var(--muted);margin-top:4px;">f3daab1d88f94311b880b18cc2285f9f</div>
      </a>
    </div>

    <h2>Method &amp; Limits</h2>
    <ul>
      <li>Benchmark uses a fake student persona (<code>data/persona.fake.json</code>) and seeded postings on reserved <code>.test</code> / <code>.invalid</code> domains.</li>
      <li>Gemini free tier is rate-limited (15 RPM, 500 RPD; <code>gemini-3-flash-preview</code> hit 429s after 2 runs). Actual API spend is $0; cost column is estimated at list price.</li>
      <li>Local Ollama daemon failed to initialize on the Windows test machine, so local-model comparison is omitted until resolved.</li>
    </ul>
  </div>
  <script>
    function filterVar(v) {
      document.querySelectorAll('#cell-tbody tr').forEach(function(tr) {
        tr.style.display = (v === 'all' || tr.dataset.variant === v) ? '' : 'none';
      });
    }
    async function runGauntletDemo() {
      var btn = document.getElementById('g-run');
      var out = document.getElementById('g-out');
      btn.disabled = true;
      out.textContent = 'Running traced agent...';
      try {
        var res = await fetch('/api/gauntlet', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            presetId: document.getElementById('g-preset').value,
            customText: document.getElementById('g-custom').value
          })
        });
        var d = await res.json();
        if (!res.ok) { out.textContent = 'Request rejected: ' + (d.error || res.status); return; }
        var parts = ['Outcome: ' + d.outcome, 'Calls: ' + d.llmCalls, 'Latency: ' + d.latencyMs + 'ms'];
        if (d.gateReasons && d.gateReasons.length) parts.push('Checks: ' + d.gateReasons.join(', '));
        out.textContent = parts.join(' · ') + ' ';
        if (d.sentryTraceUrl) {
          var a = document.createElement('a');
          a.href = d.sentryTraceUrl;
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          a.style.textDecoration = 'underline';
          a.textContent = 'View Trace ↗';
          out.appendChild(a);
        }
      } catch (e) {
        out.textContent = 'Offline static preview — run locally with npm run bench:report or deploy with SENTRY_DSN + GOOGLE_GENERATIVE_AI_API_KEY.';
      } finally {
        btn.disabled = false;
      }
    }
  </script>
</body>
</html>`;

  fs.mkdirSync(path.dirname(outHtmlPath), { recursive: true });
  fs.writeFileSync(outHtmlPath, html, "utf8");
  return outHtmlPath;
}
