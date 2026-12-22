# Messages for developers

The owner sends these. Send each one to a person whose project fits, and change the first line so that it is about their work. Do not ask for likes and do not trade reactions.

## To another person in the challenge

> Hi! I read your post about [their agent]. I made a small script that reads your Sentry traces and lists tools that give the same answer to many different inputs. It found a bug that I had missed for ten days. Would you try it on your project? It takes about two minutes and needs the Sentry CLI:
>
> `node flatline.mjs <org>/<project> --period 14d`
>
> https://github.com/ronaksarda/sendoff/tree/main/skills/flatline
>
> It prints tool inputs to your terminal only, so please don't paste private data back. A false alarm is useful to me too. May I quote your answer in my post?

## To a developer community

> My agent's resume tool returned the same fallback for 222 of 226 different questions. Its error rate was 0%, so I did not notice for ten days. I wrote a one-file check that finds this in Sentry traces. I would like to know where it gives false alarms. Has anyone seen a tool fail like this?
>
> https://github.com/ronaksarda/sendoff/tree/main/skills/flatline

## What to record

For each reply: who, what the tool list showed, whether a flagged tool was really broken, and whether they agreed to be quoted. Put a quote in the post only with permission.
