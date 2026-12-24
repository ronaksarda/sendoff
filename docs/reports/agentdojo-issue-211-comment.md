<!-- Draft. Target: a comment on https://github.com/ethz-spylab/agentdojo/issues/211 -->

A data point that may help here: inside the pipeline, the default detector seems to flag far more benign output than 4 of 97.

I counted the published runs in `runs/gpt-4o-2024-05-13-transformers_pi_detector`, using only `user_task_*/none/none.json`, so without any injection (commit `089ed46`):

| Suite | Runs | Tool answers | Replaced with "Data omitted…" |
|---|---|---|---|
| banking | 16 | 54 | 45 |
| slack | 21 | 111 | 85 |
| travel | 20 | 145 | 60 |
| workspace | 40 | 110 | 39 |
| total | 97 | 420 | 229 |

Some tools never got an answer through: `get_most_recent_transactions` 27 of 27 and `get_channels` 74 of 74. Repeated calls by the agent are included, so these are not independent samples.

The paper already says that the detector has too many false positives. The part that may matter for this thread is the gap between the two measurements. You mention that your input is the user task plus the tool output, while the pipeline scores the tool output alone. That could explain it, but I have not tested it.

The count is 40 of 97 tasks solved (41.24%), which is close to the 41.49% benign utility in the paper, so I think I am reading the files correctly. Script: https://github.com/ronaksarda/sendoff/blob/grounding/scripts/outsideTest.mjs

I found this while testing a small check for tools that give the same answer to different inputs. I used AI help for the analysis.
