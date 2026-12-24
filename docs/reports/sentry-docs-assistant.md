<!-- Posted on 2026-12-24: https://github.com/getsentry/toolkit/issues/3512 -->

# docs query: answers with deprecated gen_ai.tool.input, because fetch_doc_page cuts the page before the answer

`sentry docs query` recommends an attribute that the docs mark as deprecated. The docs are right. I think the helper never gets to read the part of the page with the answer.

**Version:** sentry 4.8.0 on Windows 11, checked again on 2026-12-24

### Steps

```bash
sentry docs query "Which attribute holds the input of a tool on a gen_ai.execute_tool span?"
```

### Actual

> The attribute that holds the tool input on a `gen_ai.execute_tool` span is **`gen_ai.tool.input`**.

It cites [Manual Instrumentation for Node.js](https://docs.sentry.io/platforms/javascript/guides/node/agent-tracing/manual-instrumentation/) and uses the old name in its code example.

### Expected

`gen_ai.tool.call.arguments`. The cited page says about `gen_ai.tool.input`: "**Deprecated.** Use `gen_ai.tool.call.arguments` instead."

### Likely cause

`fetch_doc_page` in [`apps/docs-mcp/src/agent/tools.ts`](https://github.com/getsentry/toolkit/blob/33288d3/apps/docs-mcp/src/agent/tools.ts#L22) keeps the first 25,000 characters of a page (`MAX_PAGE_CHARS`). The comment above it says that the tail is usually changelog or reference. On these two pages, the tail is the answer:

| Page (`.md`) | Length | First `gen_ai.tool.call.arguments` | First `gen_ai.tool.input` |
|---|---|---|---|
| Node.js manual instrumentation | 58,188 | 30,390 | 33,161 |
| Python manual instrumentation | 59,076 | 31,434 | 34,412 |

The whole "Execute Tool Span" section comes after the cut. So the model gets a page about the topic without the answer, plus a note that text is missing. It then seems to fill in the older name from memory and cite the page. The citation check passes, because the page was fetched.

I read this from the code on `main` and measured the pages. I can't see the deployed Worker or its traces, so please check the fetch span of such a query.

### How often

I saw the old name for differently worded questions on 22, 23 and 24 December. Another wording returned "I couldn't produce a fully cited answer". This is a handful of tries, not a failure rate. One older answer in full is [here](https://github.com/ronaksarda/sendoff/blob/main/results/outside/sentry-docs-answer.txt).

### Possible fix

- Let `fetch_doc_page` take a heading or an offset, and list the headings after the cut, so the model can ask for "Execute Tool Span".
- Tell the model to say so when the answer may be in the missing part.

Could you please fix this, or tell me which way you prefer? I'm happy to try a pull request with a test.

I'm a student, and I found this while tracing my own agent with Sentry. An AI assistant helped me trace the cause and write this up.

P.S. My agent writes internship applications. It once applied to two companies that had no internship, because it read "**intern**al tools" as an offer. So this time the job board got checked first: no internship at Sentry right now. If one opens, I would love to apply, and a human will press Send.
