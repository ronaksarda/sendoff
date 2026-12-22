# Sendoff

My job agent scored 0% failures. Then its emails were checked against the resume, and some of them were not true.

![The job ad, the four resume facts and the false email side by side](docs/screenshots/20-ad-facts-email.png)

Sendoff is an internship application agent in TypeScript. It reads a posting, blocks scams and dead addresses, finds a contact, and drafts an email. It never sends without human approval. Every run is traced with Sentry Agent Tracing.

This repo is my entry for the DEV Sentry Agent Tracing Challenge. The student and all benchmark postings are fictional.

- Live demo and recorded traces: https://sendoff-iota.vercel.app
- Post: [docs/DEV_POST_FINAL.md](docs/DEV_POST_FINAL.md)
- Plan for the comparison: [docs/PLAN_GROUNDING.md](docs/PLAN_GROUNDING.md)

## Quick start

You need Node 24 and a Gemini API key. A Sentry DSN is optional.

```bash
npm install
cp .env.example .env    # set SENDOFF_MODE=benchmark and GOOGLE_GENERATIVE_AI_API_KEY
npm run demo
```

`npm test` runs the test suite without any key.

## What went wrong

The resume tool knew three exact topic names. The model asked for free text, such as "developer tools CLI performance optimization". On a miss, the tool returned one generic fact and reported nothing. In Sentry, 254 of 257 readable lookups missed ([evidence](results/evidence/resume-lookups.json)). The model then filled the gap, sometimes with words from the job ad. No check compared the email with the resume.

| Version | Sentry release | What changes |
|---|---|---|
| A | `a-current` | The old agent |
| B | `b-retrieval` | The tool returns every resume fact with an ID |
| C | `c-grounded` | The model picks fact IDs, code inserts the facts, and other claims about the past are refused |

The code is in [src/agent/claims.ts](src/agent/claims.ts) and [src/agent/tools.ts](src/agent/tools.ts). The demo and live mode use version C.

## Check your own agent

A lookup that silently fails gives many different questions the same answer. [skills/flatline](skills/flatline/SKILL.md) finds that in Sentry traces. It is one file with no dependencies, and needs Node 20 or later and the [Sentry CLI](https://cli.sentry.dev), logged in.

```bash
node skills/flatline/flatline.mjs <org>/<project> --period 14d
```

On the calls from before the fix, it flags the resume tool: 222 of 226 different inputs got the same answer ([output](results/evidence/flatline-before-fix.txt)). It also flags tools that are flat by design, such as `submit_draft`, so read each result before you act on it.

To use it as an agent skill, copy the `skills/flatline` folder into your agent's skills folder.

## Repeat the comparison

```bash
npm run bench:grounding          # 96 runs, about 45 minutes, continues where it stopped
npm run bench:grounding:sheet    # writes a sheet that hides the version
npm run bench:grounding:report   # merges your labels into results/grounding-report.json
```

A run that ends in an API error is repeated. No other run is repeated or removed.

## Use it with your own resume

This runs only on your computer. In live mode, Sentry does not record prompts or model output.

1. Set `SENDOFF_MODE=live` in `.env`.
2. Run `npm run live:collect` to fetch postings. To add your own, put their links in `data/manual-urls.txt` first.
3. Run `npm run live:review`, open http://127.0.0.1:4321 and fill in Setup.
4. Draft from the Matches tab, then read, edit and approve each email.

Without `--send`, nothing leaves your computer, so you can copy the draft into your own mail app. Approving in this mode still marks the posting as handled. Sending from the app needs your own Gmail OAuth values.

## Safety rules

- The model has no send tool. Live sending needs a person to approve each email, and the checks run again on the final text.
- `SENDOFF_MODE` must be `benchmark` or `live`. Benchmark mode cannot load a real resume or the Gmail mailer.
- Benchmark mode stores prompts and outputs in Sentry, including text pasted into the public demo. Do not paste personal data there.

## Limits

- The benchmark is small and synthetic.
- The claim detector matches words. It misses some false claims, for example two real facts merged into one. Hand labels decide the result.
- Version C gives stiffer emails, because the facts are inserted word for word.

Built with AI help. MIT license, see [LICENSE](LICENSE).
