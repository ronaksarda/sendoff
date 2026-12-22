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
