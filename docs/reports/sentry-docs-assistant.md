<!-- Draft. Target: a new issue in getsentry/cli, or `sentry cli feedback` -->

# `sentry docs query` says that `gen_ai.tool.call.arguments` is not a valid attribute

**Version:** sentry 4.8.0, on 2026-12-23

**Command**

```bash
sentry docs query "Is gen_ai.tool.call.arguments a valid Sentry attribute, or should I use gen_ai.tool.input?"
```

**Answer**

The answer contradicts itself and ends with the wrong name:

> ✅ `gen_ai.tool.input` is the valid Sentry attribute for tool call arguments on a `gen_ai.execute_tool` span.
> ❌ `gen_ai.tool.call.arguments` is not a recognized Sentry attribute.

**Expected**

The two pages that it cites say the opposite. The Node.js and Python manual instrumentation pages list `gen_ai.tool.call.arguments`, and mark `gen_ai.tool.input` as "Deprecated. Use `gen_ai.tool.call.arguments` instead". The `sentry-conventions` repository agrees.

**How often**

Two differently worded questions on 22 and 23 December both gave the deprecated names as correct. Repeating the second question returned the same text, which may be a cached answer, so this is not a failure rate. Another wording got "I couldn't produce a fully cited answer".

**Why it matters**

Coding agents are told to use this command for SDK questions. They would write deprecated attribute names. The full answer is in https://github.com/ronaksarda/sendoff/blob/grounding/results/outside/sentry-docs-answer.txt.
