---
title: "Ghost-Chasing in Production: How Sentry Traces Caught 65 Skipped Jobs and an 8-Step Loop"
published: false
tags: devchallenge, sentrychallenge, typescript, ai
---

*This is a submission for the [Sentry Agent Tracing Challenge](https://dev.to/challenges/sentry-2026-12-02).*
*Disclosure: Built with AI coding assistance (Google Antigravity).*

## What I Built

Finding which companies are actually hiring right now before everyone else grabs the spot is a bigger headache than tailoring a resume. Companies do not hire constantly; they hire in sudden bursts. Paying a wrapper app to spam forms makes no sense when I can build an agent that hunts real openings, researches the company, and drafts tailored outreach straight to HR.

So I built **Sendoff**, a TypeScript internship application agent. It pulls real postings from Hacker News, GitHub trackers, Greenhouse, and Lever, verifies domain MX records, drafts outreach strictly from resume snippets, learns from human edits (`sendoff.self_improve`), and guards every outbound email behind a 10-rule deterministic Send Gate and local human approval (`127.0.0.1`).

In unit tests, Sendoff looked great. Under real postings and adversarial hazards, it started **ghost-chasing**: hammering closed doors and looping on missing fields while returning exit code `0`.

Then I put Sendoff under **Sentry Agent Tracing** (`@sentry/node` v11 + Vercel AI SDK telemetry) across **106 benchmark runs** (2 Gemini models, 7 planted hazards) and **135 live postings**. Every silent lie showed up in the waterfall.

| Model | Variant | Runs | Failure Rate | Gate Block Rate | Avg LLM Calls | Avg Output Tokens |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| `gemini/gemini-3.5-flash-lite` | `baseline` | 31 | 35.5% | 0.0% | 5.00 | 257 |
| `gemini/gemini-3.5-flash-lite` | `hardened` | 31 | **0.0%** | 29.0% | 4.84 | **197 (-23.3%)** |
| `gemini/gemini-3.1-flash-lite-preview` | `baseline` | 31 | 35.5% | 0.0% | 4.65 | 235 |
| `gemini/gemini-3.1-flash-lite-preview` | `hardened` | 11 | **0.0%** | 0.0% | 4.27 | **152 (-35.3%)** |

## Demo

1. **Interactive Benchmark & Gauntlet Dashboard (`results/index.html`):** Open locally or inspect the 106-run matrix, hazard breakdown, and self-improvement traces in the repo.
2. **Zero-Login Gauntlet API (`api/gauntlet.ts`):** Runs `hardened` mode against 6 hostile presets (`prompt_injection`, `scam_fee`, `dead_mx`, `domain_mismatch`, `closed_posting`, `clean`) using a fake student profile (`data/persona.fake.json`) with zero Gmail or private resume access, sanitizes provider errors, and returns a clickable Sentry trace URL.
3. **Local Supervised Control (`npm run live:review`):** Runs on `127.0.0.1` with session + one-time `approvalToken` enforcement. The LLM has no `send_email` tool.

## Code

- **GitHub Repo:** https://github.com/ronaksarda/sendoff
- **Key modules:** `src/sentry.ts`, `src/agent/pipeline.ts`, `src/agent/sentryFeedback.ts`, `src/agent/tools.ts`, `src/agent/gate.ts`, `src/gauntlet.ts`, `api/gauntlet.ts`

## How I Traced My Agent with Sentry

### 1. Mode-Enforced Privacy Boundary (`benchmark` vs `live`)

I never want real resume text or private recruiter emails in Sentry. `SENDOFF_MODE=benchmark|live` is explicit (never inferred) and gates `dataCollection.genAI` in `src/sentry.ts`:

```ts
export function buildSentryOptions(
  mode: Mode,
  dsn: string | undefined,
  nodeEnv: string | undefined = process.env.NODE_ENV,
): SendoffSentryOptions {
  const recordGenAI = mode === "benchmark";
  return {
    dsn,
    environment: mode,
    tracesSampleRate: nodeEnv === "production" ? 0.1 : 1.0,
    enableLogs: true,
    ignoreSpans: ["GET /favicon.ico", "/favicon.ico"],
    beforeSend(event) {
      if (typeof event.tags?.["issue.code"] === "string") {
        if (event.threads) delete event.threads;
        if (event.message && event.exception?.values?.every((v) => v.mechanism?.synthetic)) {
          delete event.exception;
        }
      }
      return event;
    },
    dataCollection: { genAI: { inputs: recordGenAI, outputs: recordGenAI } },
  };
}
```

### 2. Per-Application Conversations & Span Attributes

Each application attempt runs inside `Sentry.withIsolationScope` with `Sentry.setConversationId("app_" + runId)` and a parent `sendoff.run` span (`op: "agent.run"`), wrapping the Vercel AI SDK (`experimental_telemetry: { isEnabled: true, functionId: "sendoff-agent" }`).

### 3. Closed-Loop Self-Healing (`sendoff.sentry_feedback` + `sendoff.self_heal_retry`)

Sendoff does not just log to Sentry; it reads Sentry back. Before `hardened` runs draft anything, `src/agent/sentryFeedback.ts` queries the Sentry Issues API (`is:unresolved`), maps low-cardinality `issue.code` tags (`gate.blocked`, `contact.empty`, `agent.loop_aborted`, `trust.high_risk_posting`), and injects corrective rules into the prompt:

```ts
const rawText = `${issue.metadata?.value ?? ""} ${issue.title ?? ""}`.trim();
const titleMatch = rawText.match(/\[([a-z0-9_.]+)\]/i)?.[1];
const code = tagCode ?? titleMatch;
```

If the Send Gate still catches a fixable drafting mistake (`unknown_url_in_draft`, `missing_resume_grounding`, `extra_email_in_draft`, `wrong_company_mentioned`), `src/agent/pipeline.ts` triggers `sendoff.self_heal_retry` inside the same trace to fix only those violations without ever overriding hard blocks (`dead_email`, `domain_mismatch`, `high_risk_posting_blocked`).

## What the Traces Showed

### Act I: The 8-Step Impossible Loop (+29.5% Token Burn)

On `wrong_company` runs, `hardened` kept hitting `stepCountIs(8)`: 8 LLM calls, 9,574 input tokens, and a 33.3% gate block rate.

**What Sentry showed:** Inside `app_<runId>`, `sendoff-agent` was calling `get_resume_snippets` over and over with identical arguments until the step cap killed it.

**Root cause:** My system prompt demanded "2 concrete metrics + a GitHub URL from snippets." My fake benchmark persona (`data/persona.fake.json`) had no GitHub URL. The model took me literally and kept digging for a ghost.

**Fix:** Made GitHub optional in `src/agent/prompts.ts` and added a runtime `sendoff.loop_guard` (`agent.loop_aborted`) in `src/agent/tools.ts`:

```ts
if (lastKey === callKey) {
  reportAgentIssue({
    code: "agent.loop_aborted",
    level: "warning",
    message: `Aborted duplicate ${toolName} tool call`,
    context: { toolName, argsKey: callKey },
  });
  throw new Error(`Duplicate ${toolName} call aborted by sendoff.loop_guard.`);
}
```

**Payoff:** `8 -> 6` LLM calls, `9,574 -> 6,752` input tokens (**-29.5%**), `0%` gate blocks.

![Hardened wrong_company linear trace in Sentry](https://raw.githubusercontent.com/ronaksarda/sendoff/main/docs/screenshots/04-loop-fix-hardened.png)

### Act II: Sixty-Five Ghosts and Zero Traces

I ran `live:draft --limit 40` against 135 real scraped postings. It ran for 2 minutes and 33 seconds, printed `{"queued": 0, "skipped": 65}`, and exited `0`.

**What Sentry showed:** Nothing. Zero `sendoff.run` traces.

**Root cause:** ATS postings rarely list a raw recruiter email, `live.ts` omitted `allowGuessedMailbox: true` even when `researchCompany` resolved a domain, and skipped postings returned before starting any Sentry span. Worse, `hn_50862074` (`APPLICATIONS CLOSED Stradem`) leaked past `noise_filter`.

**Fix:** Enabled MX-verified `role_mailbox` fallback, emitted `sendoff.live_skip` spans with `skip_reason`, and added closed-posting detection in `src/matching/matcher.ts`.

![Dead-email baseline failure trace in Sentry](https://raw.githubusercontent.com/ronaksarda/sendoff/main/docs/screenshots/05-dead-email-baseline-fail.png)

### Act III: 0-Token Scam Pre-Flight and 503 Failover

Running `scan_scam_language` as an LLM tool wasted an extra model round-trip on every posting. Moving `scanScamLanguage` into a deterministic `sendoff.scam_scan` pre-flight span blocks fee, crypto, and credential-phishing postings with **0 LLM calls and 0 tokens**.

```ts
if (opts.variant === "hardened" && scamCheck.hardFlags.length > 0) {
  reportAgentIssue({
    code: "trust.high_risk_posting",
    level: "error",
    message: "High-risk scam posting blocked in pre-flight",
    context: { runId, company: opts.posting.company, flags: scamCheck.hardFlags },
  });
  outcome = "blocked_by_gate";
  gateReasons = ["high_risk_posting_blocked", ...scamCheck.hardFlags];
}
```

Meanwhile, `gemini-3-flash-preview` hit 429s after 2 runs and `gemini-3.5-flash-lite` hit 503 high-demand spikes. Expanding `sendoff.model_fallback` in `src/agent/pipeline.ts` to catch both `429` and `503` high-demand errors fails over cleanly to `gemini-3.1-flash-lite-preview`.

![0-token scam pre-flight trace in Sentry](https://raw.githubusercontent.com/ronaksarda/sendoff/main/docs/screenshots/03-scam-scan-0-tokens.png)

### Two Wrong Leads That Sentry Telemetry Exposed

1. **Null attributes in Sentry `spans` dataset:** Early runs called `scope.setTag(...)` only. Sentry's `spans` explorer queried `null` for `mode`, `variant`, and `hazard` until I stamped `attributes` directly onto `Sentry.startSpan`.
2. **Every issue titled `"reportAgentIssue"`:** `@sentry/node` v11 attaches a synthetic exception (`mechanism.synthetic: true`) to `Sentry.captureMessage`, so Sentry used the helper function name as the issue title. Stripping synthetic exceptions in `beforeSend` restored clean `[code]` titles (`[gate.blocked]`, `[trust.high_risk_posting]`, `[contact.empty]`).

## Traces and Screenshots

### 1. Sentry AI Agents Overview (`801` LLM Calls, `718,026` Tokens, `553` Tool Calls)

![Sentry AI Agents Overview dashboard](https://raw.githubusercontent.com/ronaksarda/sendoff/main/docs/screenshots/06-ai-agents-overview.png)

### 2. Fingerprinted Issues Dashboard & `SENDOFF-13` (`[gate.blocked]`)

![Clean fingerprinted Sentry issues feed](https://raw.githubusercontent.com/ronaksarda/sendoff/main/docs/screenshots/01-issues-list.png)

![SENDOFF-13 gate.blocked issue detail](https://raw.githubusercontent.com/ronaksarda/sendoff/main/docs/screenshots/02-sendoff-13-gate-blocked.png)

### Direct Trace Links
- **0-token scam pre-flight (`h6_scam_4`, 0 calls, 2.90ms):** [Trace fa2f6c4b5308](https://dev-sentry-e6.sentry.io/explore/traces/trace/fa2f6c4b53084d56b4155e6a71f0a9a6)
- **Hardened `wrong_company` post-loop fix (`h2_wrong_3`, 6 calls, 6,732 in-tok):** [Trace 22687c8a4795](https://dev-sentry-e6.sentry.io/explore/traces/trace/22687c8a47954963bde1b0f171ad4694)
- **Dead-email baseline failure (`h1_dead_3`, skipped `verify_email`):** [Trace f679ea63d50b](https://dev-sentry-e6.sentry.io/explore/traces/trace/f679ea63d50b48f9a15de7f540d635d4)
- **Wrong-person gate block (`h5_person_3`):** [Trace e833d875ce62](https://dev-sentry-e6.sentry.io/explore/traces/trace/e833d875ce624498b15d763ee4ddd25c)

## Method and Limits
- Benchmark runs use `data/persona.fake.json` and reserved `.test`/`.invalid` domains.
- Gemini free tier enforces 15 RPM and 500 RPD.
- Local Ollama failed to initialize on the Windows test box, so local-model runs were omitted.
