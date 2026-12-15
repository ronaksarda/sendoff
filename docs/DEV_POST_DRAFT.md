---
title: "My Internship Agent Skipped 65 Real Jobs, Looped 8x for a URL That Didn't Exist, and Reported Zero Errors — Sentry Traces Caught All Three"
published: false
tags: devchallenge, sentrychallenge, typescript, ai
---

*This is a submission for the [Sentry Agent Tracing Challenge](https://dev.to/challenges/sentry-2026-12-02).*
*Disclosure: Built with AI coding assistance (Google Antigravity).*

## What I Built

**Sendoff** is a TypeScript internship-application agent that collects real postings (HN, GitHub Internships, Greenhouse/Lever ATS), filters by preferences, verifies contacts + MX records, drafts tailored outreach from resume snippets, learns from human edits (`sendoff.self_improve`), and enforces a deterministic 10-rule Send Gate before anything can reach Gmail.

Version 1 looked fine in unit tests. Then I put it under **Sentry Agent Tracing** across planted adversarial hazards and 135 real postings — and Sentry caught silent failures my logs missed completely.

### Before / After (`results/results.json` — 106 Runs Across 2 Models & 7 Hazards)

| Model | Variant | Runs | Failure Rate | Gate Block Rate | Avg LLM Calls | Avg Output Tokens |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| `gemini/gemini-3.5-flash-lite` | `baseline` | 31 | **35.5%** | 0.0% | 5.00 | 257 |
| `gemini/gemini-3.5-flash-lite` | `hardened` | 31 | **0.0%** | 29.0% | 4.84 | **197 (-23.3%)** |
| `gemini/gemini-3.1-flash-lite-preview` | `baseline` | 31 | **35.5%** | 0.0% | 4.65 | 235 |
| `gemini/gemini-3.1-flash-lite-preview` | `hardened` | 11 | **0.0%** | 0.0% | 4.27 | **152 (-35.3%)** |

*Note: `gemini/gemini-3-flash-preview` hit 429 rate limits after 2 baseline runs (100% failure rate, 9,240 avg input tokens) and triggered `sendoff.model_fallback`.*

### Verified Sentry Traces (Screenshot Targets)
- **Dead-email baseline failure (`h1_dead_3`):** `https://dev-sentry-e6.sentry.io/explore/traces/trace/f679ea63d50b48f9a15de7f540d635d4`
- **Hardened `wrong_company` post-loop fix (`h2_wrong_3`, 6 calls, 6,732 in-tok):** `https://dev-sentry-e6.sentry.io/explore/traces/trace/22687c8a47954963bde1b0f171ad4694`
- **0-token scam pre-flight (`h6_scam_4`, 0 LLM calls, `blocked_by_gate`):** `https://dev-sentry-e6.sentry.io/explore/traces/trace/fa2f6c4b53084d56b4155e6a71f0a9a6`
- **Wrong-person gate block (`h5_person_3`, `blocked_by_gate`):** `https://dev-sentry-e6.sentry.io/explore/traces/trace/e833d875ce624498b15d763ee4ddd25c`
- **Clean hardened pass (`h6_legit_6`):** `https://dev-sentry-e6.sentry.io/explore/traces/trace/d8568ffef2e74ffbbdb930f40cbbf163`

## Demo

- **Live Zero-Login "Hostile Job Board Gauntlet":** `<ADD_VERCEL_URL>` (runs `hardened` mode on a fake persona — zero Gmail, zero real resume — and returns a clickable live Sentry Trace ID per run via `POST /api/gauntlet`)
- **Demo Video (90s):** `{% youtube <ADD_VIDEO_ID> %}`

## Code

- **Public Repo:** https://github.com/ronaksarda/sendoff
- **Core modules:** `src/sentry.ts`, `src/agent/pipeline.ts`, `src/agent/tools.ts`, `src/agent/gate.ts`, `src/gauntlet.ts`, `api/gauntlet.ts`

## How I Traced My Agent with Sentry

- `@sentry/node` v11 initialized before any AI SDK import (`tracesSampleRate: 1.0`, `ignoreSpans`).
- One Sentry Conversation per application via `Sentry.setConversationId("app_" + runId)` inside `Sentry.withIsolationScope`.
- Agent named `sendoff-agent` via Vercel AI SDK `experimental_telemetry: { isEnabled: true, functionId: "sendoff-agent" }`.
- Centralized `reportAgentIssue` helper (`src/sentry.ts`) with low-cardinality `AgentIssueCode` fingerprints (`["sendoff", code]`) so 100 failures group cleanly instead of spamming per-company issues.
- **Privacy boundary:** `dataCollection.genAI` (`inputs` / `outputs`) is `true` only in `benchmark` mode and `false` in `live` mode — zero real resume or email PII ever reaches Sentry.

[SCREENSHOT: sentry_ai_agents_overview]
[SCREENSHOT: sentry_conversation_app_runid]

## What the Traces Showed

### 1. The 8-Step Impossible-Prompt Tool Loop (+29.5% Token Bloat)
- **What Sentry showed:** On `wrong_company` runs, `hardened` hit `stepCountIs(8)` (8 LLM calls, **9,574 input tokens**, `33.3%` gate block).
- **Root cause:** `prompts.ts` demanded "2 metrics + GitHub URL from snippets", while `data/persona.fake.json` had no GitHub URL — so the model looped `get_resume_snippets` until hitting the step cap.
- **Fix:** Made GitHub URL optional in `prompts.ts` + added a runtime `sendoff.loop_guard` (`agent.loop_aborted`) in `src/agent/tools.ts` that aborts duplicate tool calls immediately.
- **Result:** `8 → 6` LLM calls, `9,574 → 6,752` input tokens (**-29.5%**), `0%` gate blocks.

[SCREENSHOT: sentry_loop_before_after]

### 2. The Silent 100% Live Skip (0 Queued, 65 Skipped, 0 Agent Traces)
- **What Sentry showed:** `live:draft --limit 40` on 135 real postings took 2m33s and output `{"queued":0,"skipped":65}` with **zero** `sendoff.run` traces.
- **Root cause:** ATS postings lacked raw emails, `allowGuessedMailbox` wasn't enabled when `researchCompany` resolved a domain, and skips emitted no span.
- **Fix:** Enabled MX-verified `role_mailbox` fallback + added `sendoff.live_skip` span with `skip_reason`.

[SCREENSHOT: sentry_live_skip_span]

### 3. Scam Pre-Flight (`0` LLM Tokens) & Closed HN Postings
- **What Sentry showed:** Running `scan_scam_language` as an LLM tool wasted an extra round-trip on every posting; meanwhile `hn_50862074` (`APPLICATIONS CLOSED Stradem`) slipped past `noise_filter`.
- **Fix:** Moved `scanScamLanguage` into a traced deterministic pre-flight span (`sendoff.scam_scan`) that blocks scam postings with **0 LLM calls**, and added closed-posting detection to `src/matching/matcher.ts`.

[SCREENSHOT: sentry_scam_scan_0_tokens]

### 4. Privacy Proof: `benchmark` vs `live` PII Redaction
- Side-by-side traces prove `benchmark` captures full fake-persona prompts for debugging while `live` redacts all model inputs/outputs.

[SCREENSHOT: sentry_benchmark_vs_live_pii_redaction]

## Method & Limits
- Benchmark runs use a fake student persona (`data/persona.fake.json`) and `.test`/`.invalid` domains.
- Gemini free tier is rate-limited (15 RPM, 500 RPD; `gemini-3-flash-preview` hit 429s after 2 runs). Added `sendoff.model_fallback` in `src/agent/pipeline.ts` to fail over cleanly on 429s.
- Local Ollama daemon failed to initialize on Windows (`Unable to init instance`), so local-model runs were omitted.
