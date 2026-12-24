<!-- Draft. Target: a new issue in getsentry/sentry-for-ai. Check its contribution rules first. -->

# Idea: a skill that finds tools which give the same answer to different inputs

An agent tool can be broken with status `ok`. My resume lookup returned the same default for 222 of 226 different inputs over ten days. Its error rate was zero, so no failure view showed it.

`gen_ai.tool.call.arguments` and `gen_ai.tool.call.result` are enough to find this. For each tool, compare the number of different inputs with the share that got the most common answer.

I wrote it as one file on top of `sentry explore`: https://github.com/ronaksarda/sendoff/tree/grounding/skills/flatline

**What I measured**

- On my project it would have fired on the first day, at call 21.
- On public recordings from tau-bench and AgentDojo it flagged 6 different tools. One was a real failure that the AgentDojo authors already knew about. Five only confirm an action.

**The main limit** is those false alarms. A list of tools to ignore handles them, and a person still has to decide.

Would this fit as a skill here, or as a column in the agent tools view? I can open a pull request if you want it.
