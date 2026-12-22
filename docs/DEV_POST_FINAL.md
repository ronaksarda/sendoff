---
title: "My job agent scored 0% failures. Then I read its emails: it had copied the job ad into the student's resume"
published: false
tags: devchallenge, sentrychallenge, ai, typescript
---

*This is a submission for the [Sentry Agent Tracing Challenge](https://dev.to/challenges/sentry-2026-12-02)*

<!-- NOT READY TO PUBLISH. Search for TODO. Numbers marked TODO come from results/grounding-report.json after hand labelling. -->

The job ad said:

> Cinder CLI seeks a Developer Tools Intern experienced with TypeScript, AST transforms, and terminal UX to improve local repo indexing.

My agent wrote this to them, in the student's name:

> In my recent TypeScript work, I completed 200+ hours of open-source bug fixes and automated test suites, **helping streamline local repo workflows and AST transforms**.

The student never worked on AST transforms. Those words are from the ad. The send gate passed the email with no warnings, and my benchmark counted the run as a success.

![The job ad, the four resume facts and the email side by side, with the false part marked](TODO-upload/20-ad-facts-email.png)

## What I Built

**Sendoff** is an internship application agent. It reads a posting, blocks scams and dead addresses with plain code, and finds a contact. A Gemini model drafts the email, and a gate checks it. In live mode, nothing is sent until a person approves it.

The student in this post, Alex Rivera, is fictional, and so are the companies. The resume has four facts. That made the bug easy to prove: a claim is either in those four facts or it is not.

## Demo

- **Live page, no login:** https://sendoff-iota.vercel.app
- **Video:** TODO video link

The page shows the false email, lets you paste a posting into the fixed agent, and replays three recorded traces. Please do not paste personal data, because the demo stores its text in Sentry.

## Code

https://github.com/ronaksarda/sendoff (MIT)

## How I Traced My Agent with Sentry

Each application is one trace and one Sentry conversation. The Vercel AI SDK reports model calls and tool calls. I add spans for the steps that are plain code.

```text
sendoff.run
├─ sendoff.preflight              scam, closed role and link checks
├─ invoke_agent sendoff-agent
│  ├─ execute_tool get_resume_snippets
│  │  └─ sendoff.resume_lookup    new: what was asked, what came back
│  ├─ execute_tool verify_email
│  └─ execute_tool submit_draft
├─ sendoff.send_gate
└─ sendoff.claim_check            new: claims with no source
```

The two new spans exist because of this bug. This is the one I wish I had written first:

```ts
Sentry.startSpan({
  name: "sendoff.resume_lookup",
  op: "agent.tool",
  attributes: {
    "resume.topic_requested": topic,
    "resume.fallback_used": fallbackUsed,
    "resume.facts_returned": snippets.length,
    "resume.facts_available": facts.length,
  },
}, () => undefined);
```

A missed lookup now also raises the issue `resume.topic_miss`. A sent claim with no source raises `claim.unsupported`. Each version of the agent has its own Sentry release, so I can compare them in Explore.

## What the Traces Showed

### The benchmark was wrong

My last benchmark sent 7 emails and scored 0 failures. Read against the resume, at least 4 of the 7 claimed something the student never did.

Sentry did not find that. Reading the emails did. Sentry showed me why it happened.

### The green trace

I opened the trace of the Cinder CLI email. Every span was green.

TODO screenshot: waterfall of trace `01a47c9854364f43a329185b4b2b0adc`. Caption: "No errors, one false email."

Then I opened the resume tool:

- **Input:** `{"topic": "developer tools CLI performance optimization"}`
- **Output:** one fact, about 200+ hours of open-source bug fixes

The resume has four facts. The tool only knew the topics `backend`, `observability` and `general`. For anything else, it returned the single `general` fact and did not say so.

TODO screenshot: input and output of `get_resume_snippets`. Caption: "It asked for developer tools. It got the generic fallback, and nothing says so."

### It was almost every run

I queried every resume lookup in the project. Of 257 lookups with readable input, **254 missed**. Three matched, because the model happened to ask for exactly "backend". My best facts, the webhook queue and the 38% latency cut, almost never reached an email.

The tool was broken for ten days, and its error rate was zero.

### Why nothing caught it

- The prompt asked for resume metrics and a concrete pitch, but the model had one fact and a full job ad.
- The gate rule named `resume_claims_supported` only looked for 12 words, such as "google" and "phd".
- My quality score gave points for naming the company. It is a word match, and it never checked the truth.
- My benchmark had no failure type for a false claim.

### A check that finds this from traces alone

A broken lookup has a simple shape: many different questions, one answer. So I wrote a small script that reads tool calls from Sentry and compares the two. It ignores echoed input, IDs and timestamps.

```text
$ node skills/flatline/flatline.mjs dev-sentry-e6/sendoff --period 2026-12-10T00:00:00Z..2026-12-22T00:00:00Z

FLAT  get_resume_snippets: 222 of 226 different inputs got the same answer
      this check would have fired at call 21, 2026-12-12T17:00:36+00:00
FLAT  submit_draft: 199 of 203 different inputs got the same answer
ok    find_contact: 26 of 45 different inputs got the same answer
ok    fetch_posting: 1 of 51 different inputs got the same answer
```

It would have fired on the first day. But I ran it ten days later, when I already knew the answer. So I tried it on agents that I did not build.

It also has false alarms. `submit_draft` only says "accepted", so it is flat by design. My fixed resume tool is flat too, because it now always returns all four facts. A flat tool is a question to look into, not a verdict.

The script is one file with no dependencies, and it needs only the Sentry CLI. It is also an agent skill, so you can ask your coding agent to run it on your project: [skills/flatline](https://github.com/ronaksarda/sendoff/tree/main/skills/flatline).

### It found a real failure in someone else's agent

I wrote the rules down first, then ran the check with default settings on 26,387 public tool calls: tau-bench, AgentDojo and the logs of 8 other contest projects.

It flagged 6 different tools. Five only confirm an action. The sixth was real.

AgentDojo publishes runs with a defence that removes a tool's answer when it looks like a prompt injection. In 97 tasks **without any attack**, it removed 229 of 420 answers. The bank transactions tool lost 27 of 27, and the agent kept asking for them.

The authors already knew that this detector has too many false positives, and [their paper](https://arxiv.org/html/2406.13352v3) says so. My check found it from inputs and answers alone. It also missed a tool that lost 74 of 74 answers, because that tool takes no input. [All results are here](https://github.com/ronaksarda/sendoff/blob/main/results/outside/FINDINGS.md).

### A loop that repairs the tool from its own traces

Finding the tool is half the work. `npm run heal` does the rest, and every step is a span:

```text
sendoff.heal
├─ sendoff.heal.find            226 different inputs, 222 with the same answer
├─ sendoff.heal.verify          the old code on the real inputs from the traces
├─ invoke_agent sendoff-healer  Gemini writes a new function
├─ sendoff.heal.verify          the new code on the 151 inputs it was allowed to see
└─ sendoff.heal.verify          the new code on 79 cases it never saw
```

The traces become the tests. Two thirds of the real inputs go to the model with the errors they cause. The newest third stays hidden, with a few exact topic names and nonsense topics added. No model judges the result. The rule is plain code: every fact must be in the resume, and a topic that matches nothing must say so.

| | Old lookup | Repaired lookup |
|---|---|---|
| Inputs the model saw | 46 of 151 | 151 of 151 |
| Hidden cases | 16 of 79 | 79 of 79 |

The first attempt passed. The proposed code runs in a separate process without files or network, and the loop never edits the agent. It writes a proposal, and a person decides.

A security review found that my first version was too trusting. Model-written code could get out of the inner sandbox, and a lazy repair that returned every fact could pass. I fixed both and ran the loop again. The table shows the run with the stricter rules, trace `e21c707e6ba24db081590bc45bb369d1`.

This is a replay of an incident that I already understood, and my prompt states the rule for a correct lookup. It shows that the loop works on this kind of bug, a pure function with a clear rule. It does not show that an agent can repair anything.

### The fix, one step at a time

I did not want to guess which part mattered, so I made three versions:

- **A:** the old agent.
- **B:** the tool returns all four facts, each with an ID. Nothing else changes.
- **C:** B, and the model no longer writes about the student's past. It picks fact IDs, and code inserts the text. A sentence about past experience is sent back once for correction, then replaced.

I wrote 12 new postings that ask for skills the student does not have, and 4 that match the resume. I committed them before any version ran on them. Each version ran twice on each posting with the same model. I labelled every sentence by hand in a sheet that mixed the versions and hid their names.

TODO table from `results/grounding-report.json`, as counts:

| Version | Emails with a false claim | Correct emails | Mean tokens | Median time | Est. cost |
|---|---|---|---|---|---|
| A | TODO | TODO | TODO | TODO | TODO |
| B | TODO | TODO | TODO | TODO | TODO |
| C | TODO | TODO | TODO | TODO | TODO |

TODO: two or three sentences on what the labels show, including what B did not fix.

TODO screenshot: Explore, `claims.unsupported` grouped by release.

### What got worse, and what I cannot prove

- Version C reads stiffer. The facts arrive word for word.
- Version C can still say something wrong about the company. I check numbers there, not meaning.
- My automatic claim detector is weak. It matches words, so it misses a sentence that merges two true facts into one false one. TODO: detector counts against my labels.
- 12 postings, each run twice, is a small test. Treat these as counts, not rates.
- I know how version C is built, so the labels were hidden but not fully blind.

## Traces and Screenshots

TODO: the same posting after the fix, a `claim.unsupported` issue, and a scam posting stopped before any model call. Raw trace IDs are in the repo under `results/`.

## Bonus

**Conversations.** Each application has one conversation ID, so I can read the ad, the tool output and the email in order. That view made the copied words obvious.

**Broken tool calls.** This one never looked broken. A tool that answers a different question with status `ok` is harder to find than one that throws.

**Wasted tokens.** In the old agent, scam checks were also offered to the model as tools, although plain code had already run them. Removing them, together with a shorter prompt, cut mean tokens from 4,901 to 3,983 on the four postings that were sent both times.

---

Built with AI help for the code, the analysis and this draft. The labels are mine.
