# Demo video script (90 seconds)

Open these tabs first: the demo page, the Sentry trace `01a47c9854364f43a329185b4b2b0adc`, and the Results section of the demo page.

| Time | On screen | Say |
|---|---|---|
| 0:00 | Demo page, first screen. Point at the marked sentence. | "My job agent wrote this. The student never worked on AST transforms. Those words came from the job ad, and every check passed." |
| 0:12 | Paste a made-up posting with a company name. Click Check. | "This is the fixed version, live. It may only pick facts from the resume. Each fact is marked with its source." |
| 0:30 | Sentry waterfall, all green. Click `get_resume_snippets`. | "Here is the old run in Sentry. No errors. But look at the resume tool. The agent asked for developer tools and CLI performance." |
| 0:42 | Tool output with one fact. | "The tool did not know that topic. It returned one generic fact out of four, and it said nothing. That happened in 254 of 257 lookups." |
| 0:55 | The same posting after the fix. | "Now the tool returns every fact. The model picks fact numbers, and code inserts the text." |
| 1:15 | Results table. | Read the hand-labelled counts for A, B and C. Then name one limit: "This is a small test with made-up postings." |

Do not record the video before the labels are done, because the last part needs the real counts.
