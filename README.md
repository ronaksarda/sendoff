# Sendoff

An internship-application AI agent built with **Sentry Agent Tracing**, stress-tested across **7 adversarial failure hazards** (106 benchmark runs) and guarded by a **10-rule deterministic Send Gate** + **0-token scam pre-flight**.

## Architecture & Safety Model
- **Hard mode split (`SENDOFF_MODE=benchmark|live`)**: never inferred; `benchmark` mode cannot load `data/resume.private.json` or `mailerGmail.ts`.
- **No autonomous sending**: the LLM has no `send_email` tool. Live sends require explicit human approval on `http://127.0.0.1:4321` (session + one-time `approvalToken`) and a configurable daily cap (`SENDOFF_DAILY_SEND_CAP=10`).
- **Deterministic 10-rule Send Gate** (`src/agent/gate.ts`): enforces recipient provenance, syntax + MX verification, tool call IDs, target company isolation, zero extra emails/URLs, resume snippet grounding, scam/trust checks, and run ID match.
- **Sentry Agent Tracing + Self-Healing** (`src/sentry.ts`, `src/agent/sentryFeedback.ts`):
  - `sendoff.run` parent span + `app_<runId>` Sentry Conversations + `sendoff-agent` AI SDK telemetry.
  - Low-cardinality `reportAgentIssue` (`["sendoff", code]` fingerprints, synthetic-exception stripping for clean `[code]` titles).
  - Runtime circuit-breakers: `sendoff.scam_scan` (0-token pre-flight), `sendoff.loop_guard` (`agent.loop_aborted`), `sendoff.model_fallback` (429 failover), and `sendoff.sentry_feedback` (queries unresolved Sentry Issues API to inject corrective rules into `hardened` runs).
- **Privacy boundary**: `dataCollection.genAI` (`inputs` / `outputs`) is `true` only in `benchmark` mode (fake persona + `.test`/`.invalid` domains) and `false` in `live` mode.

## Benchmark Results (`results/results.json`, 106 runs)
| Model | Variant | Runs | Failure Rate | Gate Block Rate | Avg LLM Calls | Avg Output Tokens |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| `gemini/gemini-3.5-flash-lite` | `baseline` | 31 | 35.5% | 0.0% | 5.00 | 257 |
| `gemini/gemini-3.5-flash-lite` | `hardened` | 31 | **0.0%** | 29.0% | 4.84 | **197 (-23.3%)** |
| `gemini/gemini-3.1-flash-lite-preview` | `baseline` | 31 | 35.5% | 0.0% | 4.65 | 235 |
| `gemini/gemini-3.1-flash-lite-preview` | `hardened` | 11 | **0.0%** | 0.0% | 4.27 | **152 (-35.3%)** |

## Setup & Verification
```bash
cp .env.example .env   # add SENTRY_DSN and GOOGLE_GENERATIVE_AI_API_KEY
npm install
npm run typecheck
npm run lint
npm test               # 24 files / 91 tests
```

## Benchmark & Zero-Login Gauntlet
```bash
# Run benchmark matrix (resumable JSONL, 15 RPM throttled)
SENDOFF_MODE=benchmark npm run bench:run -- --limit 31 --repeats 1

# Regenerate results/results.json and results/index.html
SENDOFF_MODE=benchmark npm run bench:report
```
- **Zero-Login Gauntlet API:** `api/gauntlet.ts` + `src/gauntlet.ts` runs `hardened` mode on a fake persona with zero Gmail/resume access and returns a live `sentryTraceUrl`.

## Live Mode (Local Only)
```bash
SENDOFF_MODE=live npm run live:collect   # HN Hiring + Greenhouse/Lever + manual URLs
SENDOFF_MODE=live npm run live:draft     # requires gitignored data/resume.private.json
SENDOFF_MODE=live npm run live:review    # local review UI at http://127.0.0.1:4321 (dry-run)
SENDOFF_MODE=live npm run live:review -- --send
```

## Credits
- [Sentry Node SDK (`@sentry/node`)](https://docs.sentry.io/platforms/javascript/guides/node/) & Agent Tracing
- [Vercel AI SDK (`ai`, `@ai-sdk/google`, `@ai-sdk/openai-compatible`)](https://ai-sdk.dev/)
- [Hacker News Algolia API](https://hn.algolia.com/api)
- [Vitest](https://vitest.dev/), [Zod](https://zod.dev/), [TypeScript](https://www.typescriptlang.org/)
