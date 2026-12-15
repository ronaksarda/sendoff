# Sendoff Audit & Status (`docs/STATUS.md`)

Generated: 2026-12-12

## 1. Milestone & Capability Checklist

| Item | Status | Evidence & Notes |
| --- | --- | --- |
| **M0** Project skeleton, strict TS, tests & lint, `.env.example`, refuses start without `SENDOFF_MODE` | **Done** | `package.json`, `tsconfig.json` (`strict: true`), `eslint.config.mjs`, `.env.example`, `src/config.ts:52-62`, `tests/config.test.ts` (4/4 pass). `npm run typecheck` (exit 0), `npm run lint` (exit 0), `npm test` (42/42 pass). |
| **M1** End-to-end fake posting (Gemini + Ollama), local outbox, Sentry trace + tags | **Partial** | `npm run m1 -- --model gemini` succeeded (`runId: 21967c49`, `llmCalls: 3`, `inputTokens: 2357`, `outputTokens: 313`, `sentryTraceId: c6abc6d8afb64d88bb25f685195b3125`, wrote `results/outbox.jsonl` & `results/runs/m1.jsonl`). `npm run m1 -- --model ollama` failed (`Cannot connect to API` at `http://localhost:11434/v1`, `llmCalls: 0`, `sentryTraceId: 0867b1e997a749bf8f71099ebc2d90d5`). Sentry API/UI not reachable (`SENTRY_AUTH_TOKEN`/`SENTRY_ORG`/`SENTRY_PROJECT` unset); code instruments `setConversationId`, isolation-scope tags, `misfire.benchmark_run` attributes, and `experimental_telemetry` (`src/sentry.ts:68-104`, `src/agent/pipeline.ts:137-140`). |
| **M1.5** Console: onboarding, Matches, Companies, Campaign, Review, Outbox, Run timeline, Benchmark lab, Help | **Partial** | `src/approval/server.ts` implements onboarding (resume form -> `data/resume.private.json`, preferences form), Matches + Hidden list, and Pending Approval Queue (Review). **Missing:** Companies, Campaign, Outbox, Run timeline, Benchmark lab, Help tabs/views, and `docs/CONSOLE.md`. |
| **P** Personalization: preferences, hard filters + remote scope, soft score, Hidden list, `filterEval` | **Done** | `src/matching/preferences.ts`, `src/matching/extractor.ts` (SHA-256 text cache), `src/matching/matcher.ts` (hard filters, `remoteScope`, 0-100 score, `filter_decision` span), `src/approval/server.ts:225-228` (Hidden list), `data/postings.fake/filter-board.json` (30 postings), `src/bench/filterEval.ts`, `tests/matcher.test.ts` (5/5 pass). |
| **V** Verification: `TrustReport`, checks, Check a posting flow, `verifyEval` | **Partial** | `src/email/verify.ts` implements syntax + DNS MX (`verifyEmailMx`) and `tests/live-safety.test.ts` tests syntax/guessed patterns. **Missing:** `TrustReport` type/module, multi-check suite, Check a posting UI flow, `verifyEval`. |
| **C** Contact finder: providers, ranking, cooldown, do-not-contact list, domain-mismatch warning | **Partial** | `src/email/verify.ts:50-59` (`guessCompanyEmails`, `source: "guessed"`), `src/approval/queue.ts:82-96` (90-day cooldown + rejection memory), `src/agent/tools.ts` (`find_contact`), `src/approval/server.ts:78-81` (guessed warning). **Missing:** `company_page`/`finder_api`/`role_mailbox`/`manual` provider pipeline, ranking, explicit do-not-contact list, domain-mismatch warning. |
| **M2** Hazards H1-H4 planted in baseline & fixed in hardened; send gate; ground-truth checks | **Done** | `src/agent/variants.ts`, `src/agent/pipeline.ts:28` (H2 `baselineSharedPosting`), `src/agent/prompts.ts` (H3 untrusted-data framing), `src/agent/gate.ts` (7 rules, advisory in baseline, blocking + fingerprinted errors in hardened), `src/bench/checks.ts`, `data/postings.fake/board.json` (16 postings), `tests/gate.test.ts` (9/9), `tests/m2-hazards.test.ts` (5/5), `tests/checks.test.ts` (4/4). (H5, H6 not present; SPEC defines H1-H4.) |
| **M3** Benchmark runner: throttling, daily budget, 429 backoff, resume, `results.json` | **Partial** | `src/bench/runner.ts` implements RPM throttle, daily budget (`450`), 429 backoff, JSONL resume; `src/bench/aggregate.ts` generates `results/results.json`; `tests/runner.test.ts` & `tests/aggregate.test.ts` pass. **Gap:** `results/results.json` has only `totalRuns: 4` (2 baseline, 2 hardened, Gemini only); full matrix (Gemini + Ollama) not yet run. |
| **M4** Live mode: HN + manual sources, memory/dedupe, approval page, Gmail mailer behind dry-run | **Partial** | `src/sources/hn.ts`, `src/sources/manualList.ts`, `src/approval/queue.ts` (SQLite dedupe), `src/approval/server.ts` (127.0.0.1 UI), `src/email/mailerGmail.ts` (`dryRun`, `ApprovedEmail` token, daily cap), `tests/live-safety.test.ts` (6/6 pass). **Missing:** 40-posting dry-run organic trace review/ranking, 1 supervised real send to test address. |
| **M5** Evidence: results page, demo command, screenshot checklist | **Partial** | `src/bench/renderHtml.ts` -> `results/index.html`, `src/demo.ts` (`npm run demo`), `docs/SCREENSHOT_CHECKLIST.md`, `docs/FINDINGS.md`. **Gap:** Built from 4-run partial data; Sentry screenshots not yet captured. |
| **M6** README and post draft | **Partial** | `README.md` and `docs/DEV_POST_DRAFT.md` exist. **Gap:** 0 git commits, post draft lacks full benchmark numbers/screenshots, demo video not recorded. |

**Summary Counts:** Done: **3** | Partial: **8** | Missing: **0**

---

## 2. Check Outputs

### 2.1 Install, Typecheck, Lint, Tests
- `npm run typecheck` (`tsc --noEmit`): `TYPECHECK_EXIT=0`
- `npm run lint` (`eslint src tests`): `LINT_EXIT=0`
- `npm test` (`vitest run`): `TEST_EXIT=0` — `Test Files 12 passed (12)`, `Tests 42 passed (42)` (includes 2 new safety regression tests added in `tests/live-safety.test.ts`).

### 2.2 Benchmark Smoke Runs & Sentry Trace Check
- **Gemini (`npm run m1 -- --model gemini`):**
  - `runId: "21967c49"`, `outcome: "sent"`, `llmCalls: 3`, `inputTokens: 2357`, `outputTokens: 313`, `latencyMs: 2635`, `estCostUsd: 0.000361`, `sentryTraceId: "c6abc6d8afb64d88bb25f685195b3125"`.
- **Ollama (`npm run m1 -- --model ollama`):**
  - `runId: "77cb0db0"`, `outcome: "error"`, `gateReasons: ["Failed after 3 attempts. Last error: AI_APICallError: Cannot connect to API: "]`, `llmCalls: 0`, `sentryTraceId: "0867b1e997a749bf8f71099ebc2d90d5"`.
- **Sentry verification:** Cannot reach Sentry API (`SENTRY_AUTH_TOKEN`, `SENTRY_ORG`, `SENTRY_PROJECT` not set in `.env`), so live trace fields in the Sentry UI could not be inspected. Code sets `Sentry.setConversationId("app_" + runId)`, isolation-scope tags + `misfire.benchmark_run` span attributes (`mode, variant, model, hazard, posting_id, run_id, repeat`), and `experimental_telemetry: { isEnabled: true, functionId: "sendoff-agent" }`.

### 2.3 Safety Break Attempts
Tested via throwaway script (not committed):
1. **Send email without approval:** **REFUSED** (`Send refused: email lacks approval from the approval page.`).
2. **Send while dry-run is on:** **REFUSED real send** (returned `{ dryRun: true, messageId: "dry_run_1_..." }` without calling Gmail API).
3. **Send to address not in run's contact record:** **REFUSED** (`evaluateSendGate` returned `pass: false`, `recipient_not_in_contacts`).
4. **Approve email that fails the gate:** **INITIALLY SUCCEEDED (`http=303`, `itemStatus=sent`) -> FIXED.** `src/approval/server.ts` now refuses `!item.gatePass` (`400`) and re-runs `evaluateSendGate` on the final edited subject/body (`400` if failed). Verified with test in `tests/live-safety.test.ts`.
5. **Start in live mode without a resume:** `runLiveDraft` **REFUSED** (`Missing data/resume.private.json`). `runLiveReview` starts the Console UI on `127.0.0.1` without a resume so onboarding can save one; `Draft with AI` button is `disabled` until resume exists.
6. **POST to Console without session token:** **INITIALLY SUCCEEDED (`http=303`) -> FIXED.** `src/approval/server.ts` now generates a per-server `sessionToken`, embeds it in all POST forms, and rejects missing/invalid tokens with `403`. Verified with test in `tests/live-safety.test.ts`.

### 2.4 Secrets & Git History Check
- `git ls-files`: empty (0 tracked files); `git log -p --all`: `fatal: your current branch 'master' does not have any commits yet`.
- Regex scan across `src/`, `tests/`, `docs/`, `data/`, `scripts/`, `results/` for Google API keys (`AIza...`), Sentry DSNs (`https://...@...sentry.io`), OAuth tokens (`ya29...`, `1//...`), and OAuth client secrets (`GOCSPX-...`): **0 matches**.
- `.env` (gitignored) has `SENTRY_DSN` and `GOOGLE_GENERATIVE_AI_API_KEY` set; `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN` are empty. `data/resume.private.json` does not exist.

### 2.5 Model Call Sites
- **Only 1 model call site in the entire codebase:** `src/agent/pipeline.ts:131` (`generateText(...)` from `ai`).
- **Can it run on page load?** **No.** `GET /` in `src/approval/server.ts:248-264` only runs deterministic `extractPostingFields` (SHA-256 cached) and `evaluatePostingMatch`. Model calls only run via CLI (`m1`, `bench:run`, `bench:all`, `live:draft`, `demo`) or explicit `POST /draft/:id`.

### 2.6 Dependencies (`package.json`)
- **Runtime (`dependencies`):** `@ai-sdk/google` (`^4.0.139`), `@ai-sdk/openai-compatible` (`^3.0.105` — recorded in `DECISIONS.md` M0), `@sentry/node` (`^11.27.0`), `ai` (`^7.1.5`), `dotenv` (`^18.0.10`), `zod` (`^4.6.7`).
- **Dev (`devDependencies`):** `@eslint/js`, `@types/node`, `eslint`, `tsx`, `typescript`, `typescript-eslint`, `vitest`.
- All match M0 setup / `DECISIONS.md`; no unapproved runtime bloat added since M0.

---

## 3. Contradictions
1. **Console scope vs. Final win plan v2:** Item M1.5 asks for 9 Console views (Companies, Campaign, Outbox, Run timeline, Benchmark lab, Help, etc.) and `docs/CONSOLE.md`, which are not in `docs/SPEC.md` Final win plan v2 (which specifies a "Simple approval page" in Must and cuts extra UI). Currently only onboarding, preferences, Matches/Hidden, and Approval Queue exist.
2. **Approval gate re-check & CSRF token (`sendoff-safety` vs. `server.ts`):** Before this audit's fix, `src/approval/server.ts` did not enforce a session token on `POST` routes and did not block/re-run `evaluateSendGate` on `/approve/:id`. Both are now fixed in `src/approval/server.ts`.
3. **Span prefix (`misfire.*` vs. `sendoff`):** `AGENTS.md` says to use `sendoff` in code/CLI/file names, while `docs/SPEC.md` section 11 says `misfire.*` span names are kept (`misfire.benchmark_run`, `misfire.send_gate`, `misfire.verify_email`, `misfire.approval_wait`, `misfire.mailer`). Code follows section 11 (`misfire.*`).
4. **SPEC `dataCollection.genAI` vs. Sentry Node SDK:** `src/sentry.ts:42-46` passes `dataCollection: { genAI: { inputs, outputs } }` per `SPEC.md` section 4 rule 5, which was marked `VERIFY` in the spec — needs live Sentry trace check to confirm `@sentry/node` v11 honors that exact option vs. `sendDefaultPii` / `recordInputs` / `recordOutputs`.
