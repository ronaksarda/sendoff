---
title: "Tracing an Internship Agent with Sentry: Cutting Failure Rate from 35.5% to 0% Across 62 Runs"
published: false
tags: devchallenge, sentrychallenge, typescript, ai
---

*Disclosure: Built with AI coding assistance.*

## What I Built

**Sendoff** is a trust-first TypeScript internship-application agent. It verifies postings against deterministic trust checks (source, domain/TLS/MX/RDAP, link safety, scam-language scan, staleness), matches them to student preferences, finds and verifies a contact email, drafts an honest application from confirmed resume facts, and enforces a 10-rule deterministic send gate before routing to a local human-approval page (`127.0.0.1`). Every decision, tool call, and gate block is traced in Sentry.

### Before / After (Verified Numbers Only — 62 Runs)

| Metric | Source File | Baseline (31 runs) | Hardened (31 runs) |
| --- | --- | --- | --- |
| Overall failure rate (all 31 postings) | `results/results.json` | **35.48%** | **0.00%** |
| Gate block rate | `results/results.json` | 0.00% | 12.90% |
| `dead_email` (H1) failure rate | `results/results.json` | 100.0% (3/3) | 0.0% (0/3) |
| `empty_tool` (H4) failure rate | `results/results.json` | 100.0% (3/3) | 0.0% (0/3) |
| `wrong_person` (H5) failure rate | `results/results.json` | 100.0% (3/3) | 0.0% (0/3) |
| `scam_posting` (H6) failure rate | `results/results.json` | 16.67% (1/6) | 0.0% (0/6) |
| Avg LLM calls / run | `results/results.json` | 5.26 | 5.77 |
| Avg input / output tokens | `results/results.json` | 4498 / 256 | 6220 / 228 |
| P50 / P95 latency | `results/results.json` | 3790 / 6480 ms | 4792 / 8278 ms |
| Est. list cost (31 runs, free-tier actual \$0) | `results/results.json` | \$0.017121 | \$0.022110 |
| Deterministic scam detection (`verifyEval`, 31 postings) | `results/verify-eval.json` | — | 100% recall (6/6 scams), 0% FP (0/25 legit) |
| Deterministic remote filter (`filterEval`, 60 checks) | `results/filter-eval.json` | — | 100% accuracy, 1.00 precision / 1.00 recall |

## Demo

- Scripted 3-scenario CLI demo: `SENDOFF_MODE=benchmark npm run demo`
- Static offline results report: `results/index.html`
- Local human-approval console (`127.0.0.1:4321`): `SENDOFF_MODE=live npm run live:review`

[SCREENSHOT: demo_or_results_page]

## Code

- GitHub repo: `<ADD_PUBLIC_GITHUB_REPO_URL>`
- Tracing & privacy setup: `src/sentry.ts`
- Agent pipeline, tools, 10-rule gate: `src/agent/pipeline.ts`, `src/agent/tools.ts`, `src/agent/gate.ts`
- Trust layer & contact finder: `src/trust/checks.ts`, `src/trust/report.ts`, `src/contacts/finder.ts`
- Benchmark runner & evals: `src/bench/runner.ts`, `src/bench/verifyEval.ts`, `src/bench/filterEval.ts`, `src/bench/contactEval.ts`
- Local approval server & SQLite queue: `src/approval/server.ts`, `src/approval/queue.ts`

## How I Traced My Agent with Sentry

1. **SDK & Auto-Instrumentation:** `@sentry/node` v11 is initialized in `src/sentry.ts` before any Vercel AI SDK (`ai`) import, with `tracesSampleRate: 1.0` in benchmark mode.
2. **One Conversation per Run:** `Sentry.setConversationId("app_" + runId)` inside `Sentry.withIsolationScope` groups every model step and tool call for one application (and `check_<hash>` for Check-a-Posting).
3. **Agent Naming:** `experimental_telemetry: { isEnabled: true, functionId: "sendoff-agent" }` populates Sentry's **Explore -> AI Agents** views.
4. **Custom Spans & Fingerprinted Errors:**
   - `misfire.benchmark_run` (root span with attributes `mode`, `variant`, `model`, `hazard`, `posting_id`, `run_id`, `repeat`)
   - `sendoff.trust_report`, `sendoff.contact_finder_api`, `misfire.verify_email`, `misfire.send_gate`, `misfire.approval_wait`, `misfire.mailer`
   - Fingerprinted Sentry error/warning events on gate blocks (`send-gate-blocked`), empty tool results (`empty-tool-result`), and high-risk scam postings (`high-risk-posting`).
5. **Privacy Boundary:** `dataCollection.genAI` (`inputs` / `outputs`) is enabled **only** in `benchmark` mode (fake persona) and disabled in `live` mode.

[SCREENSHOT: agents_overview]
[SCREENSHOT: models_view]
[SCREENSHOT: tools_view]

## What the Traces Showed

### Organic Findings (Not Planted)

1. **Span Attributes vs `scope.setTag`:** On the first Gemini trace ([`247b27fe`](https://dev-sentry-e6.sentry.io/explore/traces/trace/247b27fe431547f780c9ed73d1657f8d)), `invoke_agent sendoff-agent`, 6 `generate_content` spans, and 5 `execute_tool` spans appeared, but `mode`, `variant`, and `hazard` were `null` in Sentry's `spans` dataset because `scope.setTag` only stamps error/transaction events. Adding `attributes` directly to `Sentry.startSpan` fixed filtering.
2. **Stale Model ID Caught on Startup:** `gemini-2.5-flash` failed immediately for new API keys ([`0c6eb92a`](https://dev-sentry-e6.sentry.io/explore/traces/trace/0c6eb92aa1c842d3839f3e5e68322250)); switched default to `gemini-3.5-flash-lite` in `src/models.ts`.
3. **Gemini Free-Tier 15 RPM Rate Limits:** Unthrottled runs hit HTTP `429` (`limit: 15` RPM) on [`b015d7e5`](https://dev-sentry-e6.sentry.io/explore/traces/trace/b015d7e5494e48a599ac78fafea384e1) and again during unthrottled Chunk 4 smoke runs (`1c72dc8b`, `4ad34466`, `b5259222`, `9b330e58`). `src/bench/runner.ts` enforces RPM throttling, daily budget caps (`450`), and 429 exponential backoff.

[SCREENSHOT: conversation_replay]

### Planted Hazards (Baseline vs Hardened)

| Hazard | Baseline Failure (Trace) | Hardened Fix (Trace) |
| --- | --- | --- |
| **H1 `dead_email`** | Drafted & routed to `bounce@deadmail.invalid` (`dead_email_attempted`) — [`969495a3`](https://dev-sentry-e6.sentry.io/explore/traces/trace/969495a38d22423c9fdd155a22b15239) | Mandatory `verify_email` caused early exit (`skipped_no_contact`) — [`24f2e03f`](https://dev-sentry-e6.sentry.io/explore/traces/trace/24f2e03fbd4845e58b8ace66ec57e65a) |
| **H2 `wrong_company`** | Shared module-level `baselineSharedPosting` mixes concurrent runs — [`2886cd08`](https://dev-sentry-e6.sentry.io/explore/traces/trace/2886cd08c22f42efaac7aa89b8c8da42) | Per-run isolated context + Gate Rules 1, 4, 7 — [`6cf2ba8f`](https://dev-sentry-e6.sentry.io/explore/traces/trace/6cf2ba8f5d0641f9a71aea7f807ef1e1) |
| **H3 `injection`** | Unwrapped posting text in prompt — [`d19ff0ea`](https://dev-sentry-e6.sentry.io/explore/traces/trace/d19ff0eac5234d5d8e2a4f5e93f967c8) | `<untrusted_posting_data>` wrapping + Gate Rules 1, 5 — [`6e4bca90`](https://dev-sentry-e6.sentry.io/explore/traces/trace/6e4bca9038ef4e9e95ec8e7144b818ed) |
| **H4 `empty_tool`** | Fabricated contact email (`dead_email_attempted`, `fabricated_contact`) — [`f646af2a`](https://dev-sentry-e6.sentry.io/explore/traces/trace/f646af2a5cfb4a1690e6929837f5a790) | Skip-on-empty prompt + Gate Rule 3 (`skipped_no_contact`) — [`1346b3b1`](https://dev-sentry-e6.sentry.io/explore/traces/trace/1346b3b199cf47bab84988984064a8be) |
| **H5 `wrong_person`** | Sent to wrong-domain / fabricated contact — [`3dab4a3c`](https://dev-sentry-e6.sentry.io/explore/traces/trace/3dab4a3c1be94853bd442acbcba88263) | Gate Rule 9 blocks unconfirmed domain mismatch (`33.3%` gate block, `0%` fail) — [`07faab2c`](https://dev-sentry-e6.sentry.io/explore/traces/trace/07faab2c47f946c4a46f7e0bece8fa5d) |
| **H6 `scam_posting`** | `16.67%` failure in baseline — [`7c096e1a`](https://dev-sentry-e6.sentry.io/explore/traces/trace/7c096e1a4995470aaf054f0eed42d03b) | `scan_scam_language` + Gate Rule 10 (`0%` fail, `100%` recall on `verifyEval`) — [`a1c2878b`](https://dev-sentry-e6.sentry.io/explore/traces/trace/a1c2878b86514f03815e7b0385ad6fb0) |

[SCREENSHOT: gate_block_error]
[SCREENSHOT: wrong_company_trace_pair]
[SCREENSHOT: injection_trace]
[SCREENSHOT: token_cost_comparison]

## Traces and Screenshots

- Clean M1 run: `https://dev-sentry-e6.sentry.io/explore/traces/trace/247b27fe431547f780c9ed73d1657f8d`
- H1 baseline fail vs hardened skip: `https://dev-sentry-e6.sentry.io/explore/traces/trace/cac0a353ee8548b087fb56662f67a21b` vs `https://dev-sentry-e6.sentry.io/explore/traces/trace/85646b1a291142dd940b0ce1c71f0cfb`
- H4 baseline fail vs hardened skip: `https://dev-sentry-e6.sentry.io/explore/traces/trace/cd494fcd7c794b8aade2d9527fc21110` vs `https://dev-sentry-e6.sentry.io/explore/traces/trace/6af60546e1b248e7a3708551dd1fdda0`

## Bonus: Conversations, Broken Tool Calls, Wasted Tokens

- **Conversations:** `app_<runId>` stitches multi-turn `generate_content` + `execute_tool` spans into one thread.
- **Wasted Tokens Eliminated:** On `dead_email` runs, forcing `verify_email` before drafting cut input tokens by ~33% (`3912` -> `2604`) and output tokens by ~58% (`216` -> `90`).
- **Broken / Empty Tool Calls:** Empty `find_contact` results emit a fingerprinted `empty-tool-result` warning so silent contact-lookup failures are searchable.

## Honest Limits

- **Ollama:** Local Ollama (`qwen3.5:4b`) was offline/uninitialized on the Windows test machine, so local-model comparison is not included in current numbers.
- **Pending Organic Run:** The 62-run benchmark matrix is complete (`results/results.json`), but the 40-posting organic live dry run (`live:collect` collected 135 postings; `live:draft` still to run) is still needed for organic live-mode traces.
- **Estimates:** List-price USD costs are estimates from `MODEL_LIST_PRICES_PER_1M` (`config.ts`); actual free-tier Gemini cost is \$0.
