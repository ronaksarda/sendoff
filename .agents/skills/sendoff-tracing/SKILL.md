---
name: sendoff-tracing
description: Use whenever adding or changing Sentry tracing, spans, tags, errors or privacy settings in Sendoff.
---
# Sendoff tracing conventions
- Before changing setup, read the current Sentry docs (start at https://docs.sentry.io/llms.txt and the Node agent tracing page). Do not rely on memory.
- One Sentry conversation per application: setConversationId with app_<runId>, called before any AI call.
- Tags go on the isolation scope, never from shared module state: mode, variant, model, hazard, posting_id, run_id, repeat.
- Deterministic checks (verification, gate, contact lookup) must appear in traces as tool calls or as spans under the agent run, so judges see them next to model calls.
- Keep span names as listed in docs/SPEC.md section 11. Gate blocks, failed contact/MX checks, and self-improve quality regressions must call `Sentry.captureMessage(..., { level: "error", fingerprint: [...] })` (not only warning) so Sentry Issues tracks them.
- Live mode records no model inputs or outputs.
- HTTP POST handlers that emit Sentry events must call `await Sentry.flush(2000)` before redirecting.
- After any tracing change: run one run, open the trace, and report which fields are present or missing with the trace link. Never claim a trace looks right without looking.
