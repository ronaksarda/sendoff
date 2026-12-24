---
name: flatline
description: Find agent tools that are silently broken, using Sentry traces. Use when an AI agent gives wrong or invented answers but its traces show no errors, when a tool might return a fallback, an empty list or a default for every input, or before trusting an agent benchmark.
---

# Flatline

A tool that throws is easy to find. A tool that answers every question the same way, with status `ok`, is not. This check compares how many different inputs a tool got with how many different answers it gave.

## Run it

You need Node 20 or later and the [Sentry CLI](https://cli.sentry.dev), logged in. AI spans must record tool inputs and outputs.

```bash
node flatline.mjs <org>/<project> --period 14d
```

The path is relative to this skill's folder. Exit code 0 means no flat tool, 1 means at least one, and 2 means the check could not run. Add `--json` for machine-readable output.

Without Sentry, save the calls as a JSON list of `{ "tool", "input", "output" }` and use `--file calls.json`. The [demo page](https://ronaksarda.github.io/sendoff/) runs the same check in the browser.

## Read the result

For each `FLAT` tool, read the answer and the example inputs, then decide:

1. **It only confirms**, such as `submit` or `save`. This is normal. Add it to `--ignore`.
2. **It always returns its whole list**, because the list is small. This is normal if the agent knows that nothing was filtered.
3. **It classifies**, and most inputs belong in one class. This can be normal. Check a few inputs that should differ.
4. **It should look something up.** Treat it as broken until shown otherwise. Read the tool's code and look for:
   - an exact-key lookup that falls back to a default
   - a `catch` that returns an empty list or a default object
   - a filter argument that is ignored
   - a cache key that leaves out the input

## Fix it

- Return an explicit miss with the valid options, for example `{ found: false, topics: [...] }`. Do not return a default as if it matched.
- Record on the span what was asked, whether a fallback ran, and how many results came back.
- Check what the agent did with the wrong answers. Fixing the tool does not repair the output it already caused, and may not stop the model from inventing details.

## Limits

- It needs at least 8 different inputs per tool. Change this with `--min-inputs`.
- It reads the newest 1,000 calls per tool.
- It cannot see a tool that gives different wrong answers.
- Calls from before and after a fix are mixed in one period. Use a date range to look at one version, for example `--period 2026-12-01..2026-12-21`.
- Tool inputs and outputs can contain private data. The script prints them only to your terminal. Do not paste them into public places.
