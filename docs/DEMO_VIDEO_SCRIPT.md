# Demo video script (90 seconds)

Record after the labels are done, because the last part needs the real counts.

Open these tabs first, in this order:

1. The demo page
2. Sentry trace `01a47c9854364f43a329185b4b2b0adc`
3. A terminal in the project folder, with the output of the Flatline command already on screen
4. Sentry trace `e21c707e6ba24db081590bc45bb369d1`

| Time | On screen | Say |
|---|---|---|
| 0:00 | Tab 1, first screen. Point at the marked words. | "My job agent sent this in a test. The student never worked on AST transforms. Those words came from the job ad, and every check passed." |
| 0:12 | Tab 2. Scroll the green waterfall. | "This is that run in Sentry. No errors. Everything is green." |
| 0:20 | Click `get_resume_snippets`. Show input, then output. | "But look at the resume tool. The agent asked about developer tools. The tool did not know that topic, so it returned one general fact and said nothing. That happened in 254 of 257 lookups, over ten days." |
| 0:38 | Tab 3. Point at the first `FLAT` line. | "So I wrote a check. Many different questions, one answer. It would have caught this on day one. On other people's public agent runs, it also found a real failure." |
| 0:52 | Tab 4. Point at find, repair and verify. | "This loop turns the traces into tests. Gemini writes a new lookup, and it must pass 79 cases that it never saw. It passed all of them. A person still approves it." |
| 1:08 | Tab 1. Click "Normal posting" and show the marked facts. | "In the fixed agent, the model only picks facts, and code writes them in." |
| 1:18 | Tab 1, the results table. | Read the counts for A, B and C. "This is a small test with made-up postings. The check is free, so try it on your own agent." |

Tips: zoom the browser to 125%, hide bookmarks and notifications, and speak slowly. Record the demo click a second time as a backup, because one model call can be slow.
