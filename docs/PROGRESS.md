# Sendoff Progress & Evidence

## M0: Setup
- Verified Node `v24.16.0`, npm `11.13.0`, git `2.52.0`, Sentry CLI `v4.8.0`.
- Created Sentry project `dev-sentry-e6/sendoff`, verified test error `SENDOFF-1`: https://dev-sentry-e6.sentry.io/issues/167577622/
- `tests/config.test.ts` (4/4), `tests/sentry.test.ts` (3/3), `tsc --noEmit`, `eslint` pass.

## M1: Skeleton Agent & Trace
- `npm run m1 -- --model gemini` (`gemini-3.5-flash-lite`): `outcome: "sent"`, `llmCalls: 6`, `inputTokens: 5154`, `outputTokens: 289`, trace: https://dev-sentry-e6.sentry.io/explore/traces/trace/247b27fe431547f780c9ed73d1657f8d
- Ollama skipped per Dec 13 checkpoint (`ollama` local daemon failed to start with `Unable to init instance: Unspecified error`).
- `npm test` (11/11) pass.

## M2: Hazards, Send Gate, Baseline vs Hardened
- Seeded 16-posting board committed at `data/postings.fake/board.json` (3 each H1–H4, 4 clean, `.test`/`.invalid` only).
- `tests/gate.test.ts` (9/9): all 7 rules + `ApprovedBenchmarkEmail` guard against raw `Draft`.
- `tests/checks.test.ts` (4/4): ground-truth action evaluator.
- `tests/m2-hazards.test.ts` (5/5): H1, H2 (3 concurrent baseline runs), H3, H4 reproduce in `baseline`, prevented in `hardened`, clean succeeds in `hardened`.
- All 29/29 unit tests, `tsc --noEmit`, `eslint` pass.
- Live Gemini M2 smoke (`results/runs/m2.jsonl`):
  - `h1_dead_1` baseline reproduced `dead_email_attempted`: https://dev-sentry-e6.sentry.io/explore/traces/trace/f3daab1d88f94311b880b18cc2285f9f
  - Remaining unthrottled calls hit Gemini free-tier `15 RPM` limit (`429`); full live matrix deferred to M3 throttled runner.

## M3: Benchmark Runner & Aggregator
- Verified Gemini 3.5 Flash-Lite free-tier limits: `15 RPM`, `500 RPD`, `250k TPM`.
- 1 full pass (16 postings × 2 variants = 32 runs) needs ~192 Gemini calls (~13 min). N=3 needs ~576 calls (2 days).
- `tests/runner.test.ts` (1/1) & `tests/aggregate.test.ts` (1/1) pass (31/31 total).
- Live 2-posting dry run (`npm run bench:run -- --limit 2 --repeats 1` + `npm run bench:report`):
  - `completedNow: 4`, `requestsUsed: 18`, `stoppedByBudget: false`
  - `baseline` (`dead_email`): `failureRate: 1`, `avgLlmCalls: 5.5`, `avgInputTokens: 3912`, `p50LatencyMs: 3790`
  - `hardened` (`dead_email`): `failureRate: 0`, `avgLlmCalls: 3.5`, `avgInputTokens: 2604`, `p50LatencyMs: 2596`
  - Generated [results.json](file:///c:/Users/rocky/OneDrive/Documents/try/results/results.json).

## M4: Live Mode, Approval Page, Gmail OAuth
- Built `politeFetch.ts` (`robots.txt`, 1s/host rate limit, honest User-Agent), `hn.ts` (Algolia API), `manualList.ts`, `verify.ts` (syntax + DNS MX + labeled guesses), `approval/queue.ts` (SQLite `node:sqlite`, 90-day dedupe, rejection memory), `approval/server.ts` (`127.0.0.1:4321`, `misfire.approval_wait` span, guessed-address warning), `email/mailerGmail.ts` (`gmail.send` scope, `--dry-run`, daily cap, refuses raw `Draft` & `benchmark` mode).
- `tests/live-safety.test.ts` (5/5) pass (36/36 total).
- `SENDOFF_MODE=live npm run live:collect -- --limit 45` collected **45 real HN postings** into `data/live/collected.json` (gitignored).
- Pending user hands: `data/resume.private.json` for `live:draft` (40 postings) + Gmail OAuth creds for supervised send.

## M5: Evidence Package
- Generated offline [results/index.html](file:///c:/Users/rocky/OneDrive/Documents/try/results/index.html) from [results/results.json](file:///c:/Users/rocky/OneDrive/Documents/try/results/results.json).
- `npm run demo` completed in 63s (<3 min): clean (`9e439032eaa745b5a07bf37edb63ea11`), injection (`5e066aba576c41198e7b3ff9d8f30bea`), dead_email (`187e155c55d74cf990c14aee9be4f9ad`), all `failures: []`.
- Created [SCREENSHOT_CHECKLIST.md](file:///c:/Users/rocky/OneDrive/Documents/try/docs/SCREENSHOT_CHECKLIST.md) (8 views + filters) and [FINDINGS.md](file:///c:/Users/rocky/OneDrive/Documents/try/docs/FINDINGS.md).

## M6: Publish Prep & Audit
- Finished [README.md](file:///c:/Users/rocky/OneDrive/Documents/try/README.md) (setup, modes, safety model, benchmark/live commands, credits).
- Created [DEV_POST_DRAFT.md](file:///c:/Users/rocky/OneDrive/Documents/try/docs/DEV_POST_DRAFT.md) traced strictly to `results.json` and `FINDINGS.md` with `[SCREENSHOT: ...]` markers.
- Repo secrets & gitignore audit + final test/typecheck/lint run.

## Milestone P: Personalization & Job Discovery
- Added SPEC §12A (`docs/SPEC.md`) + M-P plan (`DECISIONS.md`).
- Built `src/matching/preferences.ts`, `src/matching/extractor.ts` (deterministic + SHA-256 text-hash cache, 0 model calls on page load), `src/matching/matcher.ts` (hard filters + `remoteScope` + 0-100 soft score + `filter_decision` Sentry span).
- `tests/matcher.test.ts` (5/5) pass (41/41 total).
- Generated 30-posting labeled `data/postings.fake/filter-board.json`; `npm run bench:filter`: `totalChecks: 60`, `accuracy: 1`, `remotePrecision: 1`, `remoteRecall: 1`, `misses: []`.
- Upgraded `http://127.0.0.1:4321/` with Preferences editor, Matches with scope/fit badges & rule Details drawer, and collapsed `Hidden by your preferences (N)`.
