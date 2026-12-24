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

# Second round: agents from this contest

Run on 2026-12-23. The rules and the project list were committed first, in `e336a74`. Summary: [contest-summary.json](contest-summary.json). Projects and commits: [contest-repos.json](contest-repos.json). Script: [scripts/contestTest.mjs](../../scripts/contestTest.mjs).

**The check found no broken tool.** This round replaces the row "Public logs of 8 contest projects" above.

| | Count |
|---|---|
| Projects with possible recordings | 143 |
| Projects with tool calls that our reader could read | 30 |
| Projects with at least one tool that had 8 or more different inputs | 15 |
| Different call records | 11,909 |
| Tools | 176 |
| Tools that could be judged | 46 |
| Flagged | 7 |
| Broken | 0 |

| Flagged tool | Same answer | Label | Why |
|---|---|---|---|
| grue `send_command` | 153 of 159 | Correct but uniform | In one run, the game rejected the same kind of command again and again. The agent was stuck, not the tool. The author's post also reports loops |
| grue `write_notes` | 258 of 258 | By design | It returns "Notes saved." |
| tau2-bench `transfer_to_human_agents` | 208 of 208 | By design | It only confirms |
| agent-correction-latency `write_file` | 32 of 32 | By design | It only confirms. Judged from the recording, the source was not read |
| cutoff-traced `verify_field` | 8 of 8 | Correct but uniform | Synthetic emails on which every check passed. The recorded input leaves out the checked value |
| pricetruth `compare_prices` | 11 of 11 | Correct but uniform | An empty list means no price difference, and this scenario has none |
| clockfold `A` | 13 of 13 | Not a tool | Our reader took a results table for a tool call. This label was not in the rules |

## What this round shows about the check

- **It missed a known failure.** Tool Hospital reports a tool that failed on every call for hours. The check did not flag it: the most common answer covered 39 of 138 inputs, because the error texts differ and the recordings mix versions. Flatline is for tools that answer calmly and wrongly, not for tools that return many different errors.
- **It could not read CekPesan or the release-notes archivist**, which also describe silent failures. Their files do not hold calls in a format that the reader knows, and CekPesan tested only six messages.
- **Most tools have too few inputs.** 130 of 176 tools could not be judged.
- The project list has flaws. The rule "the only repository in the post" let in tau2-bench, which is a public benchmark and not a contest agent.
- Zero broken tools does not mean that these agents are fine.
