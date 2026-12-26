# Plan: test Flatline on agents that other people built

Written on 2026-12-23, before any outside result was seen.

## Question

Does the check find real, silent tool failures outside this project, and how often is it wrong?

## Rules

- Use the default settings: at least 8 different inputs, and at least 90% with the same answer. Do not tune them after seeing results.
- Use only public recorded tool calls. Read them as data. Do not run code from the downloaded projects.
- Report every flagged tool, not only the interesting ones.
- For each flagged tool, read the recorded answers and the tool's source code, and choose one label:
  - **Broken:** the tool should give different answers, and the source or the recording shows why it did not.
  - **By design:** it only confirms, or its answer does not depend on the input.
  - **Correct but uniform:** the answer is right, for example when every search has no result.
  - **Unclear:** the evidence is not enough.
- Count the tools that were checked and not flagged. They show how noisy the check is. They do not prove that those tools work.
- Contact nobody and open no issue without the owner's approval.
- Publish the result if nothing is found.

# Second round: agents from this contest

Written on 2026-12-23, before any of these recordings was downloaded. Only file names and sizes were read. The rules above still apply. This round replaces the row "Public logs of 8 contest projects", because the names of those 8 projects were not saved and may repeat here.

- **Projects:** every repository in `results/outside/contest-repos.json`, at the commit listed there. The list was made by code from the 476 posts with the tag `sentrychallenge` on 2026-12-23. A repository is in it when it belongs to the author (the owner has the author's GitHub or DEV name, or it is the only repository in the post) and has at least one JSON or JSONL file whose path suggests a recording. This project is left out.
- **Limits:** files up to 20 MB, and up to 50 MB for each repository, in alphabetical order.
- **Reading the calls:** `extract()` in `scripts/outsideTest.mjs`, unchanged. A project whose format it cannot read counts as "not readable", not as "no problem".
- **Grouping:** the check runs on all calls of a project together, and on each file alone, because a file can hold one version of the agent. A flagged tool counts once for each project.
- **Fewer than 8 different inputs:** the tool counts as "could not judge".
- **Labels:** the four labels above. A broken tool is also marked **known** if the author's post or repository describes the failure, or if the author built the failure on purpose. Otherwise it is marked **new**.
- **Already known before the test:** the posts of Tool Hospital, Candle Agent, CekPesan and the release-notes archivist were read. Tool Hospital reports a tool that failed on every call, and CekPesan reports a lookup that never matched. A flag there confirms a known failure.
- **New failures:** the public findings give only the count. They name no project until the owner has told its author.
