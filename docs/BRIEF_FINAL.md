# Brief: finish the Sendoff entry

This is the working prompt for the last stretch. It turns the owner's short notes into exact tasks. Deadline: 27 December 2026, 11:59 PM PST, which is 28 December, 1:29 PM in India. Target: publish on 26 December.

## Goal

A judge who reads for two minutes should remember one sentence: *my agent's tool was broken for ten days, and every trace was green.* Everything in the post, the video and the demo's first screen supports that sentence or is cut.

## What the judges score

| Criterion | What we show | Evidence |
|---|---|---|
| Meaningful use of Agent Tracing | Sentry finds the broken tool, supplies the test cases and records the repair | `results/heal/report.json`, `results/evidence/` |
| Clear explanation of the traces | One false email, followed through one trace to one tool answer | Trace `01a47c9854364f43a329185b4b2b0adc` |
| Originality | Traces become hidden tests for the repair, and the check also worked on another project's data | `results/outside/FINDINGS.md` |

## Order of the story

1. The job ad and the false email, side by side.
2. The green trace, and the tool answer that gives it away.
3. 254 of 257 lookups missed, and no error.
4. The check that finds it, and the same check on other people's agents.
5. The repair that is tested on hidden cases.
6. Versions A, B and C with the owner's labels.
7. What got worse and what is not proven.

## Tasks

| Task | Who | Skill or tool | Done when |
|---|---|---|---|
| Label 236 sentences | Owner | `results/labels/grounding-sheet.html` | `grounding-labels.json` is saved |
| Fill in the results | Claude | `npm run bench:grounding:report` | Every number in the post comes from `results/` |
| Cut the post to about 1,100 words | Claude | The contest template | All required headings are there, with no repeated point |
| Sentry screenshots, 5 to 7 | Both | Browser pane, after the owner signs in | Each one is cropped, readable and has a caption |
| Video, 75 to 100 seconds | Owner | `docs/DEMO_VIDEO_SCRIPT.md` | The link replaces the TODO in the post |
| Finish the older-posting run | Claude | `npm run bench:grounding -- --older` | 51 of 51 runs, after the daily quota resets |
| Push the branch | Claude, after approval | git | The report links open |
| Post the three reports | Claude, after approval of the exact text | `docs/reports/` | The owner has approved each one |
| Ask developers to try the check | Owner | `docs/OUTREACH.md` | Messages are sent by the owner |
| Merge, deploy, publish | Claude, after approval | git, Vercel, DEV | The owner has approved each step |

## Rules that do not change

- Never invent a number, trace ID, quote or screenshot.
- The owner labels every sentence. Claude explains the rules and never fills in a label that needs judgement.
- No real email is sent without approval in the approval page.
- Do not change the frozen comparison, its postings or its prompts.
- Do not claim to be first. Say what was already known, including the AgentDojo authors' own remark.
- Publish the result that the labels give, even if it is worse than the automatic check suggests.
- Ask before each public step: reports, merge, deploy, upload and publish.

## Prompt check for Claude Opus 5.6

Checked on 2026-12-23 against [Anthropic's guide](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5-6).

- Sendoff's own prompts run on Gemini, so the guide does not apply to them. Changing them would also break the comparison.
- `AGENTS.md` and `skills/flatline/SKILL.md` can be read by Claude. The guide says to change a prompt only for a problem that was seen, and that Claude Code does not need its texts.
- Nothing was changed, because the owner has not confirmed a problem.
