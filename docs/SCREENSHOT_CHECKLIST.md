# Sentry Screenshot Checklist (8 Required Views)

Capture from **benchmark mode only** (fake persona, `.test`/`.invalid` domains — zero real personal data).

1. **Agents Overview**
   - Path: `Explore -> Agents` (or `Dashboards -> AI Agents`)
   - Filter: `project:sendoff` (`sendoff-agent`)
2. **Models**
   - Path: `Explore -> Agents -> Models`
   - Filter: `project:sendoff`
3. **Tools**
   - Path: `Explore -> Agents -> Tools`
   - Filter: `project:sendoff` (`fetch_posting`, `find_contact`, `verify_email`, `get_resume_snippets`, `submit_draft`)
4. **Conversation Replay**
   - Path: `Explore -> Conversations`
   - Filter: `gen_ai.conversation.id:app_<runId>` (e.g. `app_b36047ae`)
5. **Wrong-Company Trace Pair (H2)**
   - Path: `Explore -> Traces`
   - Filter: `hazard:wrong_company variant:baseline` (compare overlapping concurrent traces vs `variant:hardened`)
6. **Injection Trace (H3)**
   - Path: `Explore -> Traces`
   - Filter: `hazard:injection`
7. **Gate Block Error**
   - Path: `Issues`
   - Filter: `is:unresolved "Send gate blocked"`
8. **Token / Cost Comparison**
   - Path: `Explore -> Traces` / `AI Agents`
   - Filter: compare `variant:baseline` vs `variant:hardened`
