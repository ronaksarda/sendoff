# Plan: fix the false claims the benchmark missed

Written 2026-12-22. Deadline 2026-12-27 23:59 PST. Target publish date 2026-12-26.

## What the traces show

- Seven traces were read. All 10 `get_resume_snippets` calls in them used a free-text topic, such as "backend python database API performance metrics". The tool only knows the exact keys `backend`, `observability` and `general`.
- Across the project, Sentry holds 270 `get_resume_snippets` spans from 12 to 22 December. 257 have readable arguments. 254 missed the exact key and silently got the single `general` fact. 3 matched. The rows are in `results/evidence/resume-lookups.json`.
- Each of the seven drafts was sent with an empty `gate.reasons`.
- The miss explains why the model had one fact to work with. It does not alone prove why the model invented the rest. Version B tests that: it changes retrieval and nothing else.

## Versions

| Version | Release | Change |
|---|---|---|
| A | `a-current` | Current hardened agent, plus passive measurement |
| B | `b-retrieval` | The resume tool returns every fact with an ID |
| C | `c-grounded` | B, plus the model picks fact IDs, code inserts the facts, and the gate rejects other claims about past experience |

The measurement runs in all three versions and never changes what the model sees.

## Code changes

1. `src/types.ts`: the version type and the `unsupported_claim` failure type.
2. `src/agent/claims.ts` (new): fact list, claim detector, email assembly for C.
3. `src/agent/tools.ts`: topic-miss attributes and issue in A; full fact list in B and C; structured `submit_draft` in C.
4. `src/agent/gate.ts`: claim and bare-domain rules block only in C during the comparison, so A stays a fair copy of the old agent.
5. `src/agent/pipeline.ts`: pass the version through, record `claims.total` and `claims.unsupported`, raise `claim.unsupported`.
6. `src/sentry.ts`: `release` option and the two new issue codes.
7. `src/bench/grounding.ts` (new): one process per run, so each run has its own release. Interleaved order, resumable, no model fallback.

## Test

- 12 new postings in `data/postings.fake/grounding-board.json`, committed before any version runs on them.
- 3 versions x 2 runs = 72 runs with one model.
- Two numbers are always reported together: emails with an unsupported claim, and legitimate postings that got a correct email.
- The builder labels every claim by hand with the version hidden. Those labels are the result. The detector's own count is reported separately and compared with the labels.

## Stop conditions

- Results are published whatever they say, including anything version C makes worse.
- If time runs short, drop the demo redesign first, then the replay page.
- Nothing is pushed, deployed, uploaded or published without the builder's approval.
