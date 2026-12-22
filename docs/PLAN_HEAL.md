# Plan: a healing loop that starts in Sentry

## Goal

A broken tool that never throws should be found, reproduced, repaired and proven from its own traces. A person approves the repair.

## Steps of `npm run heal`

1. **Find.** Read tool calls from Sentry. `skills/flatline` flags a tool that gives many different inputs the same answer.
2. **Reproduce.** Turn each real input from the traces into a test case. Two thirds are visible to the repair model. The newest third is hidden.
3. **Repair.** Gemini gets the function, the evidence and the visible failures, and writes a new function. It has three attempts.
4. **Prove.** Run each candidate in a separate process with no file, network or environment access. It must pass every visible case, then every hidden case.
5. **Hand over.** Write the candidate, the cases and the report to `results/heal/`. The loop never edits `src/` and never deploys.

Every step is a span in Sentry, so the repair can be traced like any other agent run.

## The rule for a correct lookup

No model judges the result. A case passes when all of these are true:

- Every returned fact is word for word in the resume.
- A topic that shares a word with a fact or its topic name returns only such facts, at least one, with `matched: true`.
- A topic that shares no word returns `matched: false`, no facts, and the list of valid topics. It never looks like a match.

## What this does not prove

- The incident is a replay. I already knew the bug when I wrote the loop.
- It repairs one pure function. It does not repair prompts or whole agents.
- A repaired lookup does not stop the model from inventing claims. Version C handles that in a different way.

## Daily use for a student

- One command, `npm run live`, collects postings, drafts emails and opens the review page.
- One source or one posting that fails must not stop the rest.
- A dry run must not mark an email as sent. An email that is already sent cannot be sent again.
