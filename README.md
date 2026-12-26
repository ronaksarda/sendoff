# Sendoff

My agent applied for two internships that didn't exist, and I had approved both. Now a wrong email becomes a test, and Sendoff repairs itself only when I approve.

![A job post for a backend engineer next to an internship application for it, with six buttons that ask what is wrong](docs/screenshots/30-wrong-email.png)

Sendoff is an internship application agent in TypeScript. It reads a posting, blocks scams and dead addresses, finds a contact, and drafts an email. It never sends without human approval. Every run is traced with Sentry Agent Tracing.

Two silent bugs shaped it. The job reader took "internal tools" for an internship, which only a person could see. And for ten days, the resume tool gave almost every question the same answer, which nobody saw because nothing threw an error. Sendoff now has a button for the first kind and a check for the second. Both end with a repair that waits for a person.

This repo is my entry for the DEV Sentry Agent Tracing Challenge. The student and all benchmark postings are fictional.

- Page with recorded traces: https://ronaksarda.github.io/sendoff/
- Video, 80 seconds: [docs/demo.mp4](docs/demo.mp4)
- Post: [docs/DEV_POST_FINAL.md](docs/DEV_POST_FINAL.md)
- Rules of the tests: [the comparison](results/rules/grounding.md), [the repair loop](results/rules/loop.md)

## Quick start

You need Node 24 and a Gemini API key. A Sentry DSN is optional.

```bash
npm install
cp .env.example .env    # set SENDOFF_MODE=benchmark and GOOGLE_GENERATIVE_AI_API_KEY
npm run demo
```

`npm test` runs the test suite without any key.

## When an email is wrong

For a draft from a Hacker News post, the page shows the words behind "this is an internship" above the Approve button. It warns when the letters "intern" only stand inside another word, such as "internal". The benchmark trace has the same words in `reader.evidence`. For live posts, they stay out of Sentry.

Each draft and each sent email has six buttons. A press puts the issue `outcome.mistake` and a span into the Sentry trace of that email. Sentry gets the kind, the step and the trace ID, and no name, address or text ([mistakes.ts](src/selfRepair/mistakes.ts)).

| Button | Step | What follows |
|---|---|---|
| Not an internship | `read_internship` | After two different posts, Sendoff writes a repair of its job reader and shows it under Health |
| Wrong person | `find_contact` | The address goes on the do-not-contact list |
| False claim | `get_resume_snippets` | Counted under Health |
| It bounced | `verify_email` | The address goes on the do-not-contact list |
| Bad writing | `submit_draft` | Your note becomes a writing rule |
| Not for me | `matching` | The company is left out |

A repair of the job reader must get all marked posts right. The model never sees every second one. Every other post whose answer changes is shown to you. In live mode, the marked posts go to Gemini for the repair, without the email addresses and names that Sendoff can find.

`scripts/replayMistakes.ts` replayed the real incident once on a public hiring thread of 227 posts ([report](results/mistakes/report.json), [labels](results/mistakes/labels.json)). The old rule was wrong about 24 posts. The repair was wrong about none of them and found 9 of 10 real internships. My own fix found 8. On ten made-up posts, my fix was better: 9 right against 7.

## The checkup

```bash
npm run checkup                  # reads the pulses of the last 14 days from Sentry
npm run checkup -- --with-runs   # benchmark only: sends the fictional student through 24 postings first
npm run checkup:review           # opens the page where you approve or reject a repair
```

You need the [Sentry CLI](https://cli.sentry.dev), logged in, and Node 25 or later.

1. **Pulse.** Each tool call adds a span with two short marks, one for the question and one for the answer. Equal answers give equal marks. The marks are keyed hashes. In live mode the key stays on your computer, so Sentry never gets your resume ([pulse.ts](src/selfRepair/pulse.ts)).
2. **Check.** A tool is flat when at least 90% of 8 or more different questions got the same answer. Sendoff knows which of its tools are flat on purpose. For the others it opens the Sentry issue `tool.flat`.
3. **Cause.** A model gets the code and the recorded calls. Nobody tells it what is wrong.
4. **Proof.** Three independent repairs run in a locked-down process on the recorded calls, including a third that the model did not see. Where they disagree, each one sees the other answers and may correct itself. The questions that stay open go to you.
5. **Trial.** The repaired tool runs in the benchmark with the fictional student. You see how many emails the agent still writes, and how many of them look doubtful.
6. **Approval.** The repair waits in the Health tab with its code, cause and checks. It goes into service only when you approve it, and you can go back at any time.

Live mode does steps 1 and 2 with your own marks. Steps 3 to 5 always use the fictional student, so your resume never goes into a repair prompt. The proof uses every question that Sentry still has from the last 14 days, not only the new ones. Today, the checkup can repair one tool: the resume lookup. The buttons can repair the job reader. The other tools are watched, and a person has to repair them.

## What went wrong

The resume tool knew three exact topic names. The model asked for free text, such as "developer tools CLI performance optimization". On a miss, the tool returned one generic fact and reported nothing. In Sentry, 254 of 257 readable lookups missed ([evidence](results/evidence/resume-lookups.json)). The model then filled the gap, sometimes with words from the job ad. No check compared the email with the resume.

| Version | Sentry release | What changes |
|---|---|---|
| A | `a-current` | The old agent |
| B | `b-retrieval` | The tool returns every resume fact with an ID |
| C | `c-grounded` | The model picks fact IDs, code inserts the facts, and other claims about the past are refused |

A tool that works was not enough: version B still made false claims in 11 of 24 emails, and version C in none ([report](results/grounding-report.json)). The code is in [src/agent/claims.ts](src/agent/claims.ts) and [src/agent/tools.ts](src/agent/tools.ts). Live mode uses version C.

## Check your own agent

A lookup that silently fails gives many different questions the same answer. [skills/flatline](skills/flatline/SKILL.md) finds that in Sentry traces. It is one file with no dependencies, and needs Node 20 or later and the [Sentry CLI](https://cli.sentry.dev), logged in.

```bash
node skills/flatline/flatline.mjs <org>/<project> --period 14d
```

On the calls from before the fix, it flags the resume tool: 222 of 226 different inputs got the same answer ([output](results/evidence/flatline-before-fix.txt)). It also flags tools that are flat by design, such as `submit_draft`, so read each result before you act on it.

On 26,387 public tool calls from other projects, it flagged 6 different tools. One was a real failure in published AgentDojo runs, which the authors already knew about. Five only confirm an action. See [the findings](results/outside/FINDINGS.md).

To use it as an agent skill, copy the `skills/flatline` folder into your agent's skills folder.

## Repair your own tool

When Flatline finds a broken tool, `npm run repair` looks for the cause and writes a proposal. It needs a Gemini key, Node 25 or later, and the tool's logic in one plain JavaScript file with `function run(input, data)`.

```bash
npm run repair -- --tool find_room --source find_room.js --data rooms.json --project <org>/<project> --about "Returns the floor and seats of a meeting room"
```

Use `--calls calls.json` instead of `--project` for a file with `{ tool, input, output }` records. The command sends the calls and the start of your data to Gemini. The new code must pass on recorded calls, including a third that the model did not see. The proposal goes to `find_room.proposed.js`, and your file stays as it is. The checks do not know the right answers, so read the proposal before you use it.

## The first healing loop

This older command came before the checkup, and its prompt contains the rule for a correct lookup. `npm run heal` starts from Sentry and ends with a proposal for a person to review:

1. It finds a tool that gives different inputs the same answer.
2. It turns the real inputs from the traces into test cases, and hides the newest third.
3. Gemini writes a new function. It has three attempts.
4. The code runs in a separate, locked-down process. It must pass every visible case and every hidden case.
5. The proposal, the cases and the report go to `results/heal/`. Nothing in `src/` changes.

On the traces from before the fix, the old lookup passed 62 of 230 cases and the proposed one passed all 230 ([report](results/heal/report.json), [code](results/heal/resumeLookup.proposed.js)). To repeat it, use Node 25 or later. Older versions cannot block network access for the proposed code.

```bash
npm run heal -- --period 2026-12-10T00:00:00Z..2026-12-22T00:00:00Z
```

The incident is a replay, and the loop repairs one kind of bug. The limits are in [results/rules/heal.md](results/rules/heal.md).

## Repeat the comparison

```bash
npm run bench:grounding          # 96 runs, about 45 minutes, continues where it stopped
npm run bench:grounding:sheet    # writes a sheet that hides the version
npm run bench:grounding:report   # merges the labels into results/grounding-report.json
```

A run that ends in an API error is repeated. No other run is repeated or removed.

## Use it with your own resume

This runs only on your computer. In live mode, Sentry does not record prompts or model output.

1. Set `SENDOFF_MODE=live` in `.env`.
2. Run `npm run live:review`, open http://127.0.0.1:4321 and fill in Setup. Stop it with Ctrl+C.
3. Each day, run `npm run live`. It opens the same page, collects new postings and writes up to 10 drafts. To add your own postings, put their links in `data/manual-urls.txt` first.
4. Read, edit and approve each email in the queue.

Without `--send`, no email is sent. Copy the draft into your own mail app and press **I sent this myself**, so that Sendoff does not contact the company again. Sending from the app needs your own Gmail OAuth values.

## Safety rules

- The model has no send tool. Live sending needs a person to approve each email, and the checks run again on the final text.
- Model-written code runs only in a separate process without files, network or environment. It goes into service only through the button on the review page. Tests cover both ([approval](tests/self-repair.test.ts), [sandbox](tests/heal.test.ts)).
- `SENDOFF_MODE` must be `benchmark` or `live`. Benchmark mode cannot load a real resume or the Gmail mailer.
- Benchmark mode stores prompts and outputs in Sentry.

## Limits

- The check finds a tool that gives everybody the same answer. It does not see wrong answers that are all different.
- The checks of a repair do not know the right answers. In the hidden tests, some wrong repairs passed them ([results](results/rules/loop.md)). Read the code before you approve it.
- The benchmark is small and synthetic.
- The claim detector matches words. It misses some false claims, for example two real facts merged into one. The labels in `results/labels/` decide the result. An AI model made them with the version hidden, and no person has checked them.
- Version C gives stiffer emails, because the facts are inserted word for word.

Built with AI help. MIT license, see [LICENSE](LICENSE).
