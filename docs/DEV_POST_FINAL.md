---
title: "My agent's tool was broken for ten days, and every trace was green"
published: false
tags: devchallenge, sentrychallenge, ai, typescript
---

*This is a submission for the [Sentry Agent Tracing Challenge](https://dev.to/challenges/sentry-2026-12-02)*

<!-- NOT READY TO PUBLISH. Search for TODO. The A/B/C numbers come from results/grounding-report.json after hand labelling. -->

The job ad asked for "TypeScript, AST transforms, and terminal UX". My agent replied in the student's name:

> In my recent TypeScript work, I completed 200+ hours of open-source bug fixes and automated test suites, **helping streamline local repo workflows and AST transforms**.

The student never worked on AST transforms. Those words are from the ad. Every check passed the email, and my benchmark scored 0% failures.

![The job ad, the four resume facts and the email side by side, with the false part marked](TODO-upload/20-ad-facts-email.png)

## What I Built

**Sendoff** is an internship application agent. Plain code blocks scams and dead addresses, a Gemini model drafts the email, and a gate checks it. In live mode, nothing is sent until a person approves it.

The student and the companies here are fictional. The resume has four facts, so a claim is either in them or it is not.

## Demo

- **Live page, no login:** https://sendoff-iota.vercel.app
- **Video:** TODO video link

Paste a posting into the fixed agent, or read three recorded traces. Please do not paste personal data, because the demo stores its text in Sentry.

## Code

https://github.com/ronaksarda/sendoff (MIT)

## How I Traced My Agent with Sentry

Each application is one trace and one conversation. The Vercel AI SDK reports model and tool calls. I add spans for the steps that are plain code:

```text
sendoff.run
├─ sendoff.preflight              scam, closed role and link checks
├─ invoke_agent sendoff-agent
│  ├─ execute_tool get_resume_snippets
│  │  └─ sendoff.resume_lookup    new: what was asked, what came back
│  └─ execute_tool submit_draft
├─ sendoff.send_gate
└─ sendoff.claim_check            new: claims with no source
```

This bug is the reason for the two new spans. A silent fallback is now an attribute that I can search for:

```ts
"resume.topic_requested": topic,
"resume.fallback_used": fallbackUsed,
"resume.facts_returned": snippets.length,
"resume.facts_available": facts.length,
```

## What the Traces Showed

### No errors, one false email

Sentry did not tell me that the email was false. Reading it did. Sentry showed me why.

TODO screenshot: waterfall of trace `01a47c9854364f43a329185b4b2b0adc`. Caption: "No errors, one false email."

I opened the resume tool. The agent had asked for "developer tools CLI performance optimization". The tool knew only `backend`, `observability` and `general`. For anything else, it returned one general fact and did not say so.

TODO screenshot: input and output of `get_resume_snippets`. Caption: "It asked for developer tools. It got the fallback."

I then queried every lookup in the project. Of 257 with readable input, **254 missed**. The model had one fact and a full job ad, and it filled the gap.

### A check that finds this from traces alone

A broken lookup has a simple shape: many different questions, one answer. I wrote a one-file script that reads tool calls from Sentry and compares the two:

```text
FLAT  get_resume_snippets: 222 of 226 different inputs got the same answer
      this check would have fired at call 21, 2026-12-12T17:00:36+00:00
FLAT  submit_draft: 199 of 203 different inputs got the same answer
ok    fetch_posting: 1 of 51 different inputs got the same answer
```

It would have fired on the first day. `submit_draft` is a false alarm, because it only says "accepted".

I already knew my own bug, so I ran the same check on 26,387 public tool calls from other people's agents. It flagged six tools. Five only confirm an action. One was a real failure: in published AgentDojo runs **without any attack**, a prompt injection filter had removed 229 of 420 tool answers. The authors already say in [their paper](https://arxiv.org/html/2406.13352v3) that this filter has too many false positives. The check found it from inputs and answers alone. [All results, including what it missed](https://github.com/ronaksarda/sendoff/blob/main/results/outside/FINDINGS.md).

You can [run it on your project](https://github.com/ronaksarda/sendoff/tree/main/skills/flatline). It needs only Node and the Sentry CLI.

### A repair that is tested on hidden traces

`npm run heal` turns the real inputs from Sentry into test cases. Gemini sees the older two thirds and writes a new lookup. The newest third stays hidden. Plain code decides, and a person approves the result.

| Cases | Old lookup | Repaired lookup |
|---|---|---|
| Shown to the model | 46 of 151 | 151 of 151 |
| Hidden from the model | 16 of 79 | 79 of 79 |

TODO screenshot: the `sendoff.heal` trace `e21c707e6ba24db081590bc45bb369d1`. Caption: "Find, reproduce, repair, prove."

This replays a bug that I understood, and my prompt states the rule for a correct lookup. It shows that the loop works for this kind of tool. It does not show that an agent can repair anything.

### Was the tool the whole problem?

I compared three versions on 12 new postings that ask for skills the student does not have, and 4 that match. I committed the postings first, and each version ran twice on each:

- **A:** the old agent.
- **B:** the tool returns all four facts. Nothing else changes.
- **C:** the model only picks fact IDs, and code inserts the text.

I labelled the sentences by hand, with the versions mixed and hidden. Word-for-word facts, company sentences and closing questions were filled in by a fixed rule.

TODO table from `results/grounding-report.json`, as counts:

| Version | Emails with a false claim | Correct emails | Mean tokens | Median time | Est. cost |
|---|---|---|---|---|---|
| A | TODO | TODO | TODO | TODO | TODO |
| B | TODO | TODO | TODO | TODO | TODO |
| C | TODO | TODO | TODO | TODO | TODO |

TODO: two sentences on what the labels show, including what B did not fix.

### What got worse, and what I cannot prove

- Version C reads stiffer, and it can still be wrong about the company.
- My automatic claim check only matches words. TODO: its counts against my labels.
- This is a small test with made-up postings. Read the numbers as counts, not rates.

## Traces and Screenshots

TODO: the same posting after the fix, a `claim.unsupported` issue, and a scam stopped before any model call.

## Bonus

- **Conversations:** the ad, the tool answer and the email sit in one view, which made the copied words obvious.
- **Broken tool calls:** this one had status `ok` every time. A tool that answers the wrong question is harder to find than one that throws.
- **Wasted tokens:** scam checks ran in code and were also offered to the model. Removing them, together with a shorter prompt, cut mean tokens from 4,901 to 3,983 on the four postings sent both times.

---

Built with AI help for the code, the analysis and this draft. The hand labels are mine.
