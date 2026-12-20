# Sendoff — 2:00 Demo Video Script

Target length: **2:00 (120 seconds)**  
Repo: `https://github.com/ronaksarda/sendoff`  
Pre-open tabs: `[DEPLOY_URL]`, Sentry Issues (`dev-sentry-e6` / `sendoff`, showing 4 clean `[code]` issues), Sentry trace `1e6e28015cc34535936baf2d95df7e70`, and `results/learned-rules.json`.

---

## 0:00–0:20 — Hook (20s)

- **On screen:** Sentry trace `1e6e28015cc34535936baf2d95df7e70` (`h6_scam_6`, UrgentVentures: **175,336 ms**, **3 calls**, **3,172 tokens**), cut briefly to `ho_scam_soft_2` (`7914da25be03403a922f21277d1ae796`: **6,306 ms**, **6 calls**, **scam_applied**).
- **Voiceover:**
  > "This is my internship agent burning 175 seconds on an obvious scam posting. In my 31-run baseline, 35.5% failed—dead emails, fabricated contacts, disguised links. So I wired Sendoff into Sentry both ways: traces catch real bugs, and a Sentry Doctor reads live issues and spans back into the agent."

## 0:20–0:55 — Live Public Demo (35s)

- **On screen:** Open `[DEPLOY_URL]` → **Try It** tab (`POST /api/gauntlet`).
  1. Click **Scam Posting ($99 Training Fee)** → show **40–129 ms**, **0 LLM calls**, `preflight` blocked pill.
  2. Click **Clean Posting (Acme Cloud)** → show **`Draft Passed Gate`**, **`steps[]`** waterfall (`preflight` → `llm_loop` → **`quality_judge (90/100)`**), and the **real generated outreach draft** referencing `EdgeKV v2`.
  3. Click **Inspect Trace ↗** → show live Sentry waterfall (`app_<runId>`, `sendoff.preflight`, 5 clean tool calls, `gen_ai.decide:sendoff.quality_judge`).
- **Voiceover:**
  > "No login required. A scam posting hits `sendoff.preflight` and gets blocked in milliseconds at zero LLM tokens. A clean posting runs through contact lookup, MX check, grounded drafting, our 10-rule gate, and a `gen_ai.decide` quality judge—returning the real draft, every step timing, and a direct Sentry trace link."

## 0:55–1:25 — Real Two-Way Sentry Loop (30s)

- **On screen:**
  1. Show Sentry **Issues** (4 clean active `[code]` issues, 0 generic `reportAgentIssue` titles) + active alert workflows/detectors on `de.sentry.io`.
  2. Show `results/learned-rules.json` (`generation: 4`, `source: "sentry_api"`, `issuesAnalyzed: 4`, `spansScanned: 100`, `duplicatePreflightTraces: []`, real `evidenceTraceIds`, grouped under `doctor_gen_4`).
- **Voiceover:**
  > "`sendoff.sentry_doctor` pulls unresolved issues from `/events/latest/`—because the events list endpoint 404s or omits trace IDs—and scans Sentry's live `spans` dataset. When preflight tools duplicated inside the LLM loop, it caught it live and latched a runtime patch to remove them. All 4 Doctor diagnoses carry allowlisted trace IDs and run inside their own Sentry Conversation."

## 1:25–1:50 — Results & Honest Held-Out Catch (25s)

- **On screen:** Switch to `[DEPLOY_URL]` → **Results** tab (`results/index.html`). Show Gen 0 → Gen 2 → Gen 3 SVG chart and before/after table.
- **Voiceover:**
  > "Gen 0 baseline failed 35.5%. Gen 2 hit 0% failures with lower input and output tokens. Then I doubled the disjoint held-out board to 20 unseen postings—and it caught one real organic miss: `ho_scam_soft_2` slipped past narrow regexes and sent. Widening those two patterns blocked it in 17 milliseconds at zero tokens, keeping 1.00 recall and zero false positives across all 31 verification postings."

## 1:50–2:00 — Close (10s)

- **On screen:** Title card with `[DEPLOY_URL]` and `https://github.com/ronaksarda/sendoff`.
- **Voiceover:**
  > "Nothing sends in live mode without human approval. Try the public gauntlet below, and inspect every trace in the repo."
