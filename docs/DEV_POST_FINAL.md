---
title: "My agent applied for two internships that didn't exist. Every step was green."
published: true
tags: devchallenge, sentrychallenge, ai, typescript
cover_image: https://raw.githubusercontent.com/ronaksarda/sendoff/main/docs/screenshots/38-cover.png
---

*This is a submission for the [Sentry Agent Tracing Challenge](https://dev.to/challenges/sentry-2026-12-02)*

> *"One may smile, and smile, and be a villain."*
> Hamlet, about a man who looked fine from the outside.

On 13 December, my agent wrote two internship applications. They were polite and they read well. I checked both, pressed Approve, and they went out.

Neither company had an internship.

Here is a copy of the mistake, with a made-up company and a made-up student. Read the job post on the left. Then read the email.

![A job post for a backend engineer next to an internship application for it, with six buttons that ask what is wrong](https://raw.githubusercontent.com/ronaksarda/sendoff/main/docs/screenshots/30-wrong-email.png)

The post says "We build **intern**al tools". My code looked for the letters "intern", and there they were.

Nothing crashed. No step failed. This post is about finding a bug that smiles at you, and about giving the agent a way to learn from it.

## What I Built

**Sendoff** helps a student apply for internships. It reads job posts, throws out scams, finds a contact, and writes a short email from the facts in your resume. Then it stops and waits. **Nothing is sent until a person presses Approve.**

New for this challenge: you can also press what is *wrong* with an email. Sendoff finds the step behind the mistake, writes a repair for its job reader, tests it, and asks you again.

It is written in TypeScript with the Vercel AI SDK and Gemini 3.5 Flash-Lite. It runs on your computer, with Node and a free Gemini key.

## Demo

{% embed https://youtu.be/VuuuIpE-Rwk %}

*80 seconds, captions, no sound.*

**Try it, no login:** https://ronaksarda.github.io/sendoff/

Press what is wrong with the email, follow the mistake, and approve the repair. The old and the new code then run in your browser.

## Code

{% embed https://github.com/ronaksarda/sendoff %}

## How I Traced My Agent with Sentry

One application is one trace and one conversation. The AI SDK reports model calls, tool calls and tokens. I added spans for the steps that are plain code, because plain code made the mistake:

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

The last line is the useful one. I read an email after its trace has ended. So each email remembers its trace ID, and my press goes back into that same trace:

```ts
Sentry.continueTrace({ sentryTrace: `${traceId}--1`, baggage: undefined }, () =>
  Sentry.startSpan({ name: "sendoff.mistake", attributes: { "mistake.kind": kind, "mistake.step": step } }, report));
```

With my real resume, Sentry gets only the kind of mistake, the step and the trace ID.

## What the Traces Showed

### Act I: The step that smiled

![Sentry trace of the application: every span is green, and the last span, sendoff.mistake, is red and names the step read_internship](https://raw.githubusercontent.com/ronaksarda/sendoff/main/docs/screenshots/31-mistake-trace.png)
*One trace. Everything is green until the last line, which is me.*

Sentry could not know that the email was wrong. Once I said so, the trace showed where it began: `sendoff.read_internship`, the first step. It answered "yes, an internship" in half a millisecond.

And I had approved it, because the page showed me a good email and no reason. A reader of this post, [inkandchoice](https://dev.to/inkandchoice), told me: "Approve the derivation, not the result." So now the reason stands above the button:

![The approval page: a yellow box above the Approve button says that no word in the post says intern, and marks the word internal](https://raw.githubusercontent.com/ronaksarda/sendoff/main/docs/screenshots/39-proof.png)
*The same mistake today.*

### Act II: The repair

I replayed the incident on the real hiring thread. Before any repair ran, an AI model labelled its 227 posts: 10 offer an internship. The repairing model saw 12 wrong answers of the old rule. The other 12 stayed hidden, like exam questions.

| Job reader | Real internships found | Other posts marked as internships |
|---|---|---|
| Old rule | 10 of 10 | 24 of 217 |
| My fix by hand | 8 of 10 | 0 of 217 |
| **Repair by Sendoff** | **9 of 10** | **0 of 217** |

![The repair on the live page: its cause, its checks, and the old and new code side by side](https://raw.githubusercontent.com/ronaksarda/sendoff/main/docs/screenshots/36-repair.png)

It beat me by one post. Then I tried ten made-up posts, and mine was better: 9 right against 7, and the old rule got 5. The repair had forgotten that "internships" is also a word. It took 7 model calls, 37,355 tokens and 13 seconds, and it still needs a person to read it. So that is the rule: **Sendoff cannot change itself without me.**

Then I found the same mistake in five more files. My send gate blocked "metadata", because it contains "meta". All of them now share one whole-word check.

### Act III: The tool that always said the same thing

The second bug was quieter. My agent asks a tool for facts from the resume. The tool knew three topics. For anything else it handed back one general fact and did not mention it, so the model filled the gap with words from the job ad.

![The job ad, the four resume facts and the email side by side, with the false part marked](https://raw.githubusercontent.com/ronaksarda/sendoff/main/docs/screenshots/20-ad-facts-email.png)

I pulled every lookup out of Sentry. Of 257 with readable input, **254 missed**. For ten days nobody noticed, because all 2,199 calls of my five tools have the status `ok`.

So I stopped asking "did it fail?" and asked "does it ever change its answer?" Each call now sends Sentry a small pulse: one hash of the question, one of the answer. A dashboard counts the different ones:

![Sentry dashboard: every tool has status ok, but the resume tool answered 30 different questions with one answer](https://raw.githubusercontent.com/ronaksarda/sendoff/main/docs/screenshots/37-dashboard.png)
*Top: every tool is ok. Bottom: one of them is dead. Versions with a plus are repairs on trial.*

| Tool | Different questions | Different answers |
|---|---|---|
| `fetch_posting` | 29 | 29 |
| `find_contact` | 29 | 28 |
| `get_resume_snippets`, broken | 30 | **1** |
| `get_resume_snippets`, repaired | 30 | 3 |

Sendoff wrote that repair too, and tried it on 24 made-up job ads. The tool is alive again, but the emails hardly changed: 10 instead of 11, with 2 doubtful instead of 3. I have not approved it.

**You can check your own agent today.** [One file](https://github.com/ronaksarda/sendoff/tree/main/skills/flatline), Node and the Sentry CLI. On mine it says:

```text
FLAT  get_resume_snippets: 222 of 226 different inputs got the same answer
      this check would have fired at call 21, 2026-12-12T17:00:36+00:00
FLAT  submit_draft: 199 of 203 different inputs got the same answer
ok    fetch_posting: 1 of 51 different inputs got the same answer
```

`submit_draft` only ever says "accepted", so a flat tool is a question, not a verdict.

### Act IV: Bugs it had never seen

Was the repair loop only good at my own bugs? I asked other AI agents to hide new ones, without knowing how it works. After the first test I corrected my checks, and new agents hid new bugs:

| Hidden bugs, one run each | First test | Second test |
|---|---|---|
| Broken tools that it found | 7 of 8 | 10 of 10 |
| Repaired, right for all 24 known questions | 4 of 8 | 9 of 10 |
| Wrong repairs that passed every check | 2 | 1 |

The last row is why a person holds the button. I changed the checks again afterwards, so today's version has no hidden test.

### How it performs: time, tokens and cost

Twelve job ads ask for skills the student does not have. Each version of the agent answered each one twice:

| Version | Emails with a false claim | Correct emails | Mean tokens | Median time | Est. cost, 24 runs |
|---|---|---|---|---|---|
| A | 13 of 24 | 11 | 4,663 | 17.6 s | $0.048 |
| B | 11 of 24 | 13 | 4,380 | 13.1 s | $0.045 |
| C | 0 of 24 | 24 | 4,683 | 16.1 s | $0.043 |

A is the old agent. B gets every resume fact, and still makes things up. In C, the model may only choose facts, and code writes them into the email word for word. I use C for real emails. An AI model (Claude) labelled the emails without seeing the version ([labels](https://github.com/ronaksarda/sendoff/blob/main/results/labels/grounding-labels.json)).

### Where it still fails

- I had already fixed the internship bug by hand. The repair is a replay.
- AI models made all the labels. No person checked them.
- C is safe partly by design, and its emails read stiffer. My automatic claim check caught 20 false emails, missed 6 and raised 8 false alarms.
- Only Hacker News posts show the reason, and only their reader is repaired from a button.
- These are small tests.

## Traces and Screenshots

![The span sendoff.read_internship in the same trace, with the attribute internship set to true](https://raw.githubusercontent.com/ronaksarda/sendoff/main/docs/screenshots/32-wrong-step.png)
*The villain of Act I: no error, wrong answer.*

![Sentry issue tool.flat: 17 different inputs, 17 times the same answer, tool get_resume_snippets](https://raw.githubusercontent.com/ronaksarda/sendoff/main/docs/screenshots/34-flat-issue.png)
*Sendoff opens this issue when one of its tools goes flat.*

## Bonus

![Sentry conversation: five tool calls, zero errors, and the agent says that the application was submitted successfully](https://raw.githubusercontent.com/ronaksarda/sendoff/main/docs/screenshots/35-conversation.png)

- **Conversations:** five tool calls, no errors, and a cheerful last line about an internship that does not exist.
- **Broken tool calls:** both broken steps reported `ok` every time. A wrong answer is harder to find than an error.
- **A bug in Sentry's docs helper:** `sentry docs query` recommended a deprecated attribute. Its code cuts the page before the answer, so it seems to guess, like my tool in Act III. [I reported it](https://github.com/getsentry/toolkit/issues/3512).
- **Wasted tokens:** scam checks ran in code and were also offered to the model. Removing them and shortening the prompt cut mean tokens from 4,901 to 3,983 on the four postings sent both times.

---

Built with AI help for the code, the analysis, the labels and this draft.
