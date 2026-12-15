# Sendoff: project rules (always on)

You are the engineering agent for Sendoff, a TypeScript (Node.js, strict mode) internship-application agent built for the Sentry Agent Tracing Challenge on DEV. Deadline: Dec 27, 2026, 11:59 PM PST. The builder is solo and has about 3 hours a day.

Source of truth: docs/SPEC.md. Read its Final win plan v2 section first; it overrides everything else. The spec says Misfire in places. The project name is Sendoff, so use sendoff in code, CLI names and file names and SENDOFF_MODE instead of MISFIRE_MODE.

Hard rules
1. Never send a real email without human approval in the approval page. No code path may bypass this. Keep a test that proves it.
2. Two modes, set by SENDOFF_MODE=benchmark|live and never inferred. Benchmark mode cannot load the real resume or the Gmail mailer.
3. Never commit secrets, tokens, .env files, the real resume or live-mode logs. The repo is public. Keep .gitignore current.
4. Anything the spec marks VERIFY: read the current official docs first and report what you found before coding. Do not guess APIs, package names, model names, limits or scopes.
5. Work on one milestone at a time. Stop when its acceptance criteria are met. Do not start the next milestone.
6. Before coding a milestone, write an implementation plan and wait for my approval.
7. Never invent results. No made-up benchmark numbers, trace findings or screenshots. If something did not run, say so.
8. Keep it simple: plain TypeScript, few dependencies. Record any deviation from the spec in DECISIONS.md with a reason.

Learning loop (revisit & relearn)
- Every mistake, failed test, or trace regression must be logged in CHANGELOG.md using: Mistake -> Root Cause -> Fix -> Rule/Guardrail.
- Before starting each milestone or fix, read the last entries in CHANGELOG.md so past mistakes are never repeated.

Quality bar
- Everything that matters must be visible in Sentry (spans, tags, errors) and in local run logs.
- Test the send gate and the approval-required rule. Run tests and the type checker before saying a task is done.
- Commit in small steps. When a problem is found and fixed, add it to CHANGELOG.md: problem, trace link, fix, result.

How to report
At the end of each task: what changed, what you ran, what passed, what you could not verify, and the exact next step. Be brief and factual.
