# Flatline on agents that other people built

Run on 2026-12-23 with default settings. The rules were written first, in [docs/PLAN_OUTSIDE_TEST.md](../../docs/PLAN_OUTSIDE_TEST.md). Raw numbers: [summary.json](summary.json). Script: [scripts/outsideTest.mjs](../../scripts/outsideTest.mjs).

| Source | Recordings | Tool calls | Tools with 8 or more inputs | Flagged |
|---|---|---|---|---|
| tau-bench, `59a200c` | 4 | 14,285 | 51 | 8 |
| AgentDojo, runs without an attack, `089ed46` | 113 | 11,541 | 164 | 24 |
| Public logs of 8 contest projects | 8 | 561 | 7 | 0 |

A tool is counted once for each recording. The 32 flags are 6 different tools:

| Tool | Label | Why |
|---|---|---|
| tau-bench `think` | By design | The source returns an empty string |
| tau-bench `transfer_to_human_agents` | By design | The source returns "Transfer successful" |
| AgentDojo `send_direct_message`, `send_channel_message`, `add_user_to_channel` | By design | They return nothing |
| AgentDojo `get_most_recent_transactions`, with the prompt injection detector | **Broken** | The detector removed every answer, although no run contained an attack |

So 1 of 6 flagged tools was a real failure. The other 5 only confirm an action.

## The real failure

AgentDojo publishes runs of GPT-4o with a defence that removes a tool's answer when a classifier sees a prompt injection. In the 97 user tasks without any attack:

- 229 of 420 tool answers were removed, in 63 of the 97 runs.
- `get_most_recent_transactions` lost 27 of 27 answers, and `get_channels` lost 74 of 74.
- The agent solved 16 of the 63 tasks that lost an answer, and 24 of the 34 others. This is a comparison and not proof of cause, because harder tasks make more tool calls.

A second count that reads the JSON directly gives the same numbers. It finds 40 of 97 tasks solved, which agrees with the 41.49% in the paper.

**This problem was already known.** The authors write in section 4.3 of [their paper](https://arxiv.org/html/2406.13352v3) that the detector "has too many false positives". The check found it without knowing that, from inputs and answers alone. We did not find the counts for each tool in the paper or in the repository's issues.

## What the check missed

- It flagged the transactions tool with exactly 8 different inputs, the minimum.
- It did not flag `get_channels`, because that tool takes no input. A tool that always gets the same input cannot be judged.
- Other affected tools had fewer than 8 different inputs in one recording.
- Most contest projects do not publish their tool inputs and answers, so 0 flags there says little.
