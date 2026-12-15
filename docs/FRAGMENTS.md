# The Quiet Liar

Leading word candidate: **exit-zero lie**. When an agent does not crash, prints clean JSON, and quietly burns your job hunt behind your back.

---

Unit tests pass. TypeScript is green. Exit code is 0. And the agent still skipped 65 real jobs in 153 seconds without firing a single LLM call or leaving a single error.

---

My system prompt asked for "2 concrete metrics and a GitHub URL from snippets." My fake student profile had no GitHub URL. So the model did what an obedient intern does when you ask for a file that is not on the drive: it ran `get_resume_snippets` eight times in a row, burned 9,574 tokens, and hit the step wall.

---

> "This model is currently experiencing high demand."

Meanwhile, Google threw 503s, `gemini-3-flash-preview` threw 429s after two runs, and Sentry grouped half my alerts under `"reportAgentIssue"` because the SDK attached a synthetic stack frame pointing at my own logger.

---

I stopped trusting the agent's exit code and made Sentry a runtime organ instead of a dashboard. Now `sendoff.sentry_feedback` reads unresolved Sentry issues before drafting, `sendoff.self_heal_retry` catches a failed Send Gate and fixes the draft inside the same trace, and `sendoff.scam_scan` kills `$99 training fee` scams in 2.90 milliseconds with zero tokens.

---

Finding which companies are actually hiring right now before everyone else grabs the spot is a bigger headache than tailoring the resume. Companies do not hire constantly; they hire in sudden bursts. Why pay some wrapper app when I can build an agent that hunts those openings, researches the company, and drafts straight to HR?

---

Two bugs pissed me off the most when I opened Sentry:
- Chasing a ghost GitHub URL for 8 steps straight instead of moving on with what existed.
- Letting `APPLICATIONS CLOSED` (`hn_50862074`) sneak past the filter and burning loops on a dead door.

---

Leading word candidate 2: **ghost-chasing**. Every wasted token was the agent hammering a closed door or looking for a URL that did not exist.
