---
title: "Act I: My Agent Skipped 65 Real Jobs. Act II: It Looped 8 Times for a URL That Did Not Exist. Act III: Sentry Traces Caught Everything."
published: false
tags: devchallenge, sentrychallenge, typescript, ai
---

*This is a submission for the [Sentry Agent Tracing Challenge](https://dev.to/challenges/sentry-2026-12-02).*
*Disclosure: Built with AI coding assistance (Google Antigravity).*

## The Setup: A Stage Full of Silent Lies

I built **Sendoff**, a TypeScript internship application agent. It pulls real postings from Hacker News, GitHub trackers, Greenhouse, and Lever, verifies domain MX records, drafts outreach strictly from resume snippets, learns from human edits (`sendoff.self_improve`), and guards every outbound email behind a 10-rule deterministic Send Gate and local human approval (`127.0.0.1`).

In unit tests, Sendoff looked like a clean hero. In production and under adversarial hazards, it was a tragedy. Nothing crashed. Exit codes stayed `0`. Console logs looked calm.

Then I wired up **Sentry Agent Tracing** (`@sentry/node` v11 + Vercel AI SDK telemetry) across 106 benchmark runs and 135 real job postings. Every lie came out in the wash.

---

## Act I: The 8-Step Impossible Loop (+29.5% Token Burn)

On `wrong_company` runs, `hardened` mode kept hitting `stepCountIs(8)`: 8 LLM calls, 9,574 input tokens, and a 33.3% gate block rate.

**What Sentry showed:** Inside the `app_<runId>` conversation trace, `sendoff-agent` was calling `get_resume_snippets` over and over with the exact same arguments until the step cap killed it.

**The root cause:** My system prompt demanded "2 concrete metrics + a GitHub URL from snippets." My fake benchmark persona (`data/persona.fake.json`) did not have a GitHub URL. The model took me literally and kept digging for a ghost.

**The fix:** Made GitHub optional in `src/agent/prompts.ts` and added a runtime `sendoff.loop_guard` (`agent.loop_aborted`) circuit breaker in `src/agent/tools.ts` that kills duplicate tool calls on sight.

**The payoff:** `8 -> 6` LLM calls, `9,574 -> 6,752` input tokens (-29.5%), `0%` gate blocks.

Trace: [Hardened wrong_company post-fix](https://dev-sentry-e6.sentry.io/explore/traces/trace/22687c8a47954963bde1b0f171ad4694)

![Hardened wrong_company linear trace in Sentry](https://raw.githubusercontent.com/ronaksarda/sendoff/main/docs/screenshots/04-loop-fix-hardened.png)

---

## Act II: Sixty-Five Ghosts and Zero Traces

I ran `live:draft --limit 40` against 135 real scraped postings. The script ran for 2 minutes and 33 seconds, printed `{"queued": 0, "skipped": 65}`, and exited clean.

**What Sentry showed:** Nothing. Zero `sendoff.run` traces. Not even an error.

**The root cause:** Two silent bugs hiding in plain sight:
1. ATS postings rarely list a raw recruiter email, and `live.ts` forgot to pass `allowGuessedMailbox: true` even when `researchCompany` already found the company domain.
2. Skipped postings returned before starting any Sentry span.
3. Even worse, a closed HN posting (`APPLICATIONS CLOSED Stradem`, `hn_50862074`) slipped straight past the noise filter.

**The fix:** Enabled MX-verified `role_mailbox` fallback, emitted `sendoff.live_skip` spans with `skip_reason` on every skip, and added closed-posting detection to `src/matching/matcher.ts`.

![Dead-email baseline failure trace in Sentry](https://raw.githubusercontent.com/ronaksarda/sendoff/main/docs/screenshots/05-dead-email-baseline-fail.png)

---

## Act III: Zero-Token Pre-Flight and Closed-Loop Self-Healing

Two final cuts turned Sentry from a passive logger into an active guardrail:

1. **0-Token Scam Pre-Flight (`sendoff.scam_scan`):** Running scam checks as an LLM tool burned an extra round-trip on every posting. Moving `scanScamLanguage` into a traced deterministic pre-flight span blocks fee, crypto, and credential-phishing postings with **0 LLM calls and 0 tokens**.
   - Scam pre-flight trace: [h6_scam_4 (0 calls, 0 tokens)](https://dev-sentry-e6.sentry.io/explore/traces/trace/fa2f6c4b53084d56b4155e6a71f0a9a6)
   - Dead-email baseline failure: [h1_dead_3 (sent to dead .invalid address)](https://dev-sentry-e6.sentry.io/explore/traces/trace/f679ea63d50b48f9a15de7f540d635d4)
   - Wrong-person gate block: [h5_person_3](https://dev-sentry-e6.sentry.io/explore/traces/trace/e833d875ce624498b15d763ee4ddd25c)
2. **Cross-Run + Intra-Run Self-Healing (`sendoff.sentry_feedback` + `sendoff.self_heal_retry`):** Before `hardened` runs draft anything, Sendoff queries the live Sentry Issues API (`is:unresolved`), maps low-cardinality `issue.code` tags (`gate.blocked`, `contact.empty`, `agent.loop_aborted`, `trust.high_risk_posting`), and injects corrective rules into the prompt. If the Send Gate still catches a fixable drafting mistake (`unknown_url_in_draft`, `missing_resume_grounding`), `sendoff.self_heal_retry` feeds the exact violation back for 1 targeted correction pass inside the same Sentry trace.
3. **Clean Issue Grouping (`beforeSend`):** `@sentry/node` v11 attaches a synthetic exception to `captureMessage` whose top frame was `reportAgentIssue`, so Sentry grouped different failures under `"reportAgentIssue"`. Stripping synthetic frames in `beforeSend` restored clean `[code]` titles.

![0-token scam pre-flight trace in Sentry](https://raw.githubusercontent.com/ronaksarda/sendoff/main/docs/screenshots/03-scam-scan-0-tokens.png)

![Sentry AI Agents Overview dashboard](https://raw.githubusercontent.com/ronaksarda/sendoff/main/docs/screenshots/06-ai-agents-overview.png)

---

## Privacy Proof: Benchmark vs Live Mode

I never want real resume text or private emails in Sentry. `SENDOFF_MODE=benchmark|live` controls `dataCollection.genAI` (`inputs` and `outputs`):
- `benchmark`: `true` (fake persona + `.test`/`.invalid` domains, full prompt visibility for debugging).
- `live`: `false` (strictly redacted; only span timings, tool names, and low-cardinality tags leave the machine).

![Clean fingerprinted Sentry issues feed](https://raw.githubusercontent.com/ronaksarda/sendoff/main/docs/screenshots/01-issues-list.png)

![SENDOFF-13 gate.blocked issue detail](https://raw.githubusercontent.com/ronaksarda/sendoff/main/docs/screenshots/02-sendoff-13-gate-blocked.png)

---

## The Scoreboard (106 Runs, 2 Models, 7 Hazards)

| Model | Variant | Runs | Failure Rate | Gate Block Rate | Avg LLM Calls | Avg Output Tokens |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| `gemini/gemini-3.5-flash-lite` | `baseline` | 31 | 35.5% | 0.0% | 5.00 | 257 |
| `gemini/gemini-3.5-flash-lite` | `hardened` | 31 | **0.0%** | 29.0% | 4.84 | **197 (-23.3%)** |
| `gemini/gemini-3.1-flash-lite-preview` | `baseline` | 31 | 35.5% | 0.0% | 4.65 | 235 |
| `gemini/gemini-3.1-flash-lite-preview` | `hardened` | 11 | **0.0%** | 0.0% | 4.27 | **152 (-35.3%)** |

*`gemini/gemini-3-flash-preview` hit 429 rate limits after 2 baseline runs (100% failure, 9,240 avg input tokens). Added `sendoff.model_fallback` in `src/agent/pipeline.ts` to fail over automatically on 429 and 503 high-demand spikes.*

---

## Try It Safely (Zero Login, Fake Persona Only)

- **Code and Interactive Results (`results/index.html`):** https://github.com/ronaksarda/sendoff
- **Zero-Login Gauntlet API (`api/gauntlet.ts`):** Runs `hardened` mode on a fake student profile with zero Gmail or private resume access, sanitizes provider errors, and returns a clickable Sentry trace link.

## Method and Limits
- Benchmark runs use `data/persona.fake.json` and reserved `.test`/`.invalid` domains.
- Gemini free tier enforces 15 RPM and 500 RPD.
- Local Ollama failed to initialize on the Windows test box, so local-model runs were omitted.
