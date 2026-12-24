---
title: "My agent applied for two internships that didn't exist. Now a wrong email becomes a test."
published: false
tags: devchallenge, sentrychallenge, ai, typescript
---

*This is a submission for the [Sentry Agent Tracing Challenge](https://dev.to/challenges/sentry-2026-12-02)*

On 13 December, my agent sent two internship applications. I had read and approved both. Neither company offered an internship.

My job reader looked for the letters "intern", and "We build **intern**al tools" has them. This is a made-up copy of the mistake:

![A job post for a backend engineer next to an internship application for it, with six buttons that ask what is wrong](https://raw.githubusercontent.com/ronaksarda/sendoff/main/docs/screenshots/30-wrong-email.png)

No step failed. I had checked the writing, not the job.

## What I Built

**Sendoff** is an internship application agent. Plain code blocks scams and dead addresses, a Gemini model drafts the email, and a gate checks it. No real email leaves without my approval.

Now I can also say what is wrong. One press puts the mistake into the Sentry trace of that email, with the name of the step behind it. For the job reader, the wrong emails become tests, and Sendoff writes a repair that has to pass them. Then it asks me. **It cannot send an email or change itself without a person.**

## Demo

- **Live page, no login:** https://ronaksarda.github.io/sendoff/
- **Video, 80 seconds, with captions:** https://ronaksarda.github.io/sendoff/demo.mp4

Press what is wrong, look at the trace, and approve the repair. Your browser then runs both job readers on ten posts.

## Code

https://github.com/ronaksarda/sendoff (MIT)

## How I Traced My Agent with Sentry

Each application is one trace and one conversation. The Vercel AI SDK reports model and tool calls. I add spans for the steps that are plain code:

```text
sendoff.run
├─ sendoff.read_internship        "is this an internship?"
├─ invoke_agent sendoff-agent
│  ├─ execute_tool get_resume_snippets
│  │  └─ sendoff.pulse            two marks: the question, the answer
│  └─ execute_tool submit_draft
├─ sendoff.send_gate
└─ sendoff.claim_check
sendoff.mistake                   my press, after I read the email
```

I read an email long after its trace has ended. So each draft keeps its trace ID, and the press continues that trace:

```ts
Sentry.continueTrace({ sentryTrace: `${traceId}--1`, baggage: undefined }, () =>
  Sentry.startSpan({ name: "sendoff.mistake", attributes: { "mistake.kind": kind, "mistake.step": step } }, report));
```

In live mode, Sentry gets only the kind, the step and the trace ID.

## What the Traces Showed

### Green steps, and the first one was wrong

![Sentry trace of the application: every span is green, and the last span, sendoff.mistake, is red and names the step read_internship](https://raw.githubusercontent.com/ronaksarda/sendoff/main/docs/screenshots/31-mistake-trace.png)
*The made-up application and my press, in one trace: `12bccb36a9be4c8eac904cec6c9b092d`.*

The trace could not tell me that the email was wrong. After I said so, it told me where. `sendoff.read_internship` answered yes, and every later step did its work correctly for a job that was not there.

My flat-tool check missed this: the old rule gave the same answer to 85% of the posts in the hiring thread, so it looked alive.

### From one press to a repair

I replayed the incident on the real hiring thread. Before any repair ran, an AI model labelled its 227 posts: 10 offer an internship. The repairing model saw 12 wrong answers of the old rule. The other 12 stayed hidden for the last check.

| Job reader | Real internships found | Other posts marked as internships |
|---|---|---|
| Old rule | 10 of 10 | 24 of 217 |
| My fix by hand | 8 of 10 | 0 of 217 |
| **Repair by Sendoff** | **9 of 10** | **0 of 217** |

![The repair on the live page: its cause, its checks, and the old and new code side by side](https://raw.githubusercontent.com/ronaksarda/sendoff/main/docs/screenshots/36-repair.png)

On the thread, the repair beat my fix by one post. On ten made-up posts, mine was better: 9 right against 7, and the old rule got 5. The repair forgot the plural "internships". It took 7 model calls, 37,355 tokens and 13 seconds. The one real internship it lost is the one post the approval page shows me.

### A dead tool needs no button

The same agent had a second silent bug. It asked its resume tool for "developer tools CLI performance optimization". The tool knew only `backend`, `observability` and `general`. For anything else, it returned one general fact and did not say so. The model filled the gap with words from the job ad.

![The job ad, the four resume facts and the email side by side, with the false part marked](https://raw.githubusercontent.com/ronaksarda/sendoff/main/docs/screenshots/20-ad-facts-email.png)

I queried every lookup in the project. Of 257 with readable input, **254 missed**. A small script finds this shape in any project:

```text
FLAT  get_resume_snippets: 222 of 226 different inputs got the same answer
      this check would have fired at call 21, 2026-12-12T17:00:36+00:00
FLAT  submit_draft: 199 of 203 different inputs got the same answer
ok    fetch_posting: 1 of 51 different inputs got the same answer
```

`submit_draft` only says "accepted", so a flat tool is a question and not a verdict. [Run it on your project](https://github.com/ronaksarda/sendoff/tree/main/skills/flatline) with Node and the Sentry CLI.

Now each call also sends `sendoff.pulse`: one keyed hash of the question and one of the answer. Sentry never gets my resume, and two `count_unique` columns on a dashboard show a dead tool without any script. All 2,199 calls of my five tools have status `ok`. The pulse disagrees:

| Tool | Different questions | Different answers |
|---|---|---|
| `fetch_posting` | 29 | 29 |
| `find_contact` | 29 | 28 |
| `get_resume_snippets`, broken | 30 | **1** |
| `get_resume_snippets`, repaired | 30 | 3 |

![Sentry dashboard: every tool has status ok, but the resume tool answered 30 different questions with one answer](https://raw.githubusercontent.com/ronaksarda/sendoff/main/docs/screenshots/37-dashboard.png)
*Versions with a plus are repairs on trial.*

Sendoff wrote that repair in its last checkup and tried it on 24 made-up job ads. The tool is alive again, but the emails hardly changed: 10 instead of 11, with 2 doubtful instead of 3. It waits for me.

### Can it repair a bug that nobody explained?

Other AI agents hid bugs in new tools for me, without knowing how my repair works. After the first test I corrected my checks, froze the code, and new agents hid new bugs:

| Hidden bugs, one run each | First test | Second test |
|---|---|---|
| Broken tools that it found | 7 of 8 | 10 of 10 |
| Repaired, right for all 24 known questions | 4 of 8 | 9 of 10 |
| Wrong repairs that passed every check | 2 | 1 |

The bugs differ, so part of the gain can be luck. The last wrong repair passed every check, and two of three agreed. **That is why a person presses the button.** I changed the checks again after both tests, so the present version has no hidden test.

### Performance: time, tokens and cost

Three versions, 12 postings that ask for skills the student does not have, two runs each:

| Version | Emails with a false claim | Correct emails | Mean tokens | Median time | Est. cost, 24 runs |
|---|---|---|---|---|---|
| A | 13 of 24 | 11 | 4,663 | 17.6 s | $0.048 |
| B | 11 of 24 | 13 | 4,380 | 13.1 s | $0.045 |
| C | 0 of 24 | 24 | 4,683 | 16.1 s | $0.043 |

A is the old agent. In B, the resume tool returns every fact, and the model still made false claims in 11 of 24 emails. In C, the model only picks fact IDs, and code inserts the text. Live mode uses C. An AI model (Claude) labelled the sentences with the version hidden ([labels](https://github.com/ronaksarda/sendoff/blob/main/results/labels/grounding-labels.json)).

### What I cannot prove

- The replay is a bug that I had already fixed by hand.
- AI models made all labels. No person checked them.
- C has no false claims partly by design, and its emails read stiffer. My automatic claim check matches words: it caught 20 false emails, missed 6 and raised 8 false alarms.
- Small tests: read counts, not rates.

## Traces and Screenshots

![The span sendoff.read_internship in the same trace, with the attribute internship set to true](https://raw.githubusercontent.com/ronaksarda/sendoff/main/docs/screenshots/32-wrong-step.png)
*The step that the mistake names. No error, wrong answer.*

![Sentry conversation: five tool calls, zero errors, and the agent says that the application was submitted successfully](https://raw.githubusercontent.com/ronaksarda/sendoff/main/docs/screenshots/35-conversation.png)
*The same application as a conversation. The agent reports success.*

![Sentry issue tool.flat: 17 different inputs, 17 times the same answer, tool get_resume_snippets](https://raw.githubusercontent.com/ronaksarda/sendoff/main/docs/screenshots/34-flat-issue.png)
*The checkup opens this issue when a tool is flat.*

## Bonus

- **Conversations:** the ad, the tool answer and the email in one view made the copied words obvious.
- **Broken tool calls:** both tools had status `ok` every time. A wrong answer is harder to find than an error.
- **Wasted tokens:** scam checks ran in code and were also offered to the model. Removing them and shortening the prompt cut mean tokens from 4,901 to 3,983 on the four postings sent both times.

---

Built with AI help for the code, the analysis, the labels and this draft.
