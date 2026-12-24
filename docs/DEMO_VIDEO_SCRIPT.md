# Demo video script (80 seconds)

Open these tabs first, in this order:

1. The page: https://ronaksarda.github.io/sendoff/
2. Sentry trace `12bccb36a9be4c8eac904cec6c9b092d` (a made-up job, with the press inside)
3. The Sentry issue `outcome.mistake`

| Time | On screen | Say |
|---|---|---|
| 0:00 | Tab 1, top. Point at the job post, then at the subject of the email. | "My agent applied for two internships that did not exist. I approved both. This is a copy of the mistake with a made-up company." |
| 0:09 | Press **Not an internship**. | "So now I can say what is wrong." |
| 0:14 | Tab 2. Show `sendoff.read_internship`, then the green steps, then `sendoff.mistake`. | "My press goes into the trace of that email. Every step was green, but the first one said: internship. The post says internal tools." |
| 0:28 | Tab 3. | "Sentry gets the kind of mistake and the step. It never gets the email." |
| 0:34 | Tab 1. Scroll through the cause, the checks and the two versions of the code. | "Wrong emails become tests. Sendoff writes three repairs, and they check each other. Half of the mistakes stay hidden from the model." |
| 0:48 | Press **Approve the repair**. Show the table. | "It cannot change itself without me. I approve, and both versions run on ten new posts." |
| 0:58 | Tab 1, scroll to the flat line. | "Some bugs need no button. This tool gave 222 of 226 questions the same answer, so its pulse is flat, and Sendoff finds that alone." |
| 1:10 | Scroll to "Is a tool in your agent flat?" | "Your agent can have a dead tool too. Paste its calls here, or run one file on your Sentry project." |

Tips: zoom the browser to 125%, hide bookmarks and notifications, and speak slowly. Do not open the inbox or the setup page, because they can show your real resume.
