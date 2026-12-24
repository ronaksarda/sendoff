# Plan: a loop that repairs unknown tool bugs from Sentry traces

Written on 2026-12-23, before the loop ran. It replaces the limit in `PLAN_HEAL.md`: that loop replayed one known bug, and its prompt contained the correct rule.

## Question

Can an unattended loop find a silently broken tool in Sentry, repair it without being told what is wrong, prove the repair on new traffic, and use what it learned on the next bug? How often does it accept a wrong repair?

## The loop

1. **Run.** An agent answers customer messages with one tool. Every call is traced in Sentry. The tool may be broken and never reports an error.
2. **Detect.** Flatline reads the calls back from Sentry, with its default settings.
3. **Diagnose and repair.** A model sees the tool's description, its source, a sample of its data, and the recorded calls. It decides whether the tool is broken or flat by design, and writes new code if it is broken. It is never told the cause.
4. **Prove offline.** The code runs in the locked-down sandbox on recorded inputs, including a third that the model did not see. The rules below decide. At most five attempts. When code passes but finds nothing for some visible inputs, the model is asked once more about them.
5. **Prove on new traffic.** The repaired tool gets a new release name, and the agent answers new messages. Flatline reads the new calls from Sentry. The rules of step 4 also run on the new inputs. If the tool is still flat, or if a rule fails, the loop rolls back and opens an issue.
6. **Learn.** The cause and a one-line lesson go into a memory file. Later repairs see the lessons. A tool that is flat by design is remembered by its source, so it costs no model call the next time.

The loop repairs only test tools in the sandbox. For a real project, it hands a person a patch. It never edits `src/`.

## Rules for step 4, without knowing the right answer

- No input makes the code throw or time out.
- The answers are no longer flat.
- Text in an answer comes from the data, the input or the code, so nothing is invented.
- At most a quarter of the real inputs get the answer that nonsense gets.
- Two nonsense inputs get the same plain "nothing found" answer, and it differs from the answers to real inputs.
- Where the old tool already gave a different, specific answer, the new one still contains it.

## Test sets

Each tool has 24 messages with a known answer: 12 before the repair and 12 new ones after it. The known answers are used only for scoring. The loop never sees them.

- **Development set:** written by Claude together with the loop.
- **Hidden set:** written by two separate agents that got only the file format, not the loop. It is run once, after the loop is committed.

Both sets contain tools that are flat by design, and tools that are wrong but not flat. The loop should leave the first kind alone, and it cannot see the second kind.

## What gets reported

For each set: tools found, tools repaired, **wrong repairs that were accepted**, false alarms, missed bugs, correct agent answers before and after, tokens and time. Also whether the lessons helped, by repairing the hidden set with and without them. Every number is a count from one run, and "no difference" is a result too.

## Record

- **Development set, 2026-12-23** (`results/loop/dev.json`): 5 of 5 broken tools found and repaired, right for all 24 inputs each. The tool that is flat by design was left alone. The tool that is wrong but not flat was not flagged, as expected. These bugs were written by the author of the loop, so this result only shows that the loop runs.
- **Changed after looking at development results, and before the hidden run:** a time limit for model calls, a clearer instruction for the agent to make one call per question, the second question about inputs without a match, the rules of step 4 on new traffic, and `gemini-3-flash-preview` as the repair model.
- **Rule for the hidden run:** it uses the code of the commit that adds this line. A run that ends in an API error is started again without a change. No other run is repeated. The hidden sets run in the order A, B, with the lessons from the development set.
- **Hidden run, 2026-12-23** (`results/loop/hidden-a.json`, `hidden-b.json`): 8 broken tools. 4 were repaired and are right for all 24 inputs. 2 were repaired with the right numbers, but the answer changed from a sentence to an object, so they count as wrong (0 of 24). For 1 no repair passed. 1 was not judged, because the agent asked about only 6 different routes. The tool that is flat by design and the tool that is wrong but not flat were left alone.
- **Why three failed:** one rule of the judge was bad. It refused every answer whose full text was not in the data, so it refused correct sentences such as "Tourist tax is 31 crowns per person per night." and pushed the model to another form. Sentry also replaces email addresses with `[email]`, and the judge took that for a lost answer.
- **Changes after that run:** text is compared word by word, the answer must keep its form, marks such as `[email]` are ignored, a list must be empty when nothing matches, and half of the inputs may find nothing instead of a quarter. The last two come from repairing Sendoff's own tool: the stricter limit pushed the model to loose matches.
- **Second hidden test:** the first hidden sets cannot be used again. Two new agents wrote sets C and D. The same rules apply: commit first, one run, and API errors are the only reason to start again.
- **More changes before the second hidden test:** three independent repairs instead of one, and a vote. Where they give different answers, each author sees the difference once and may correct its code. The loop gives up when no two agree on at least 90% of the inputs. The repair model is now `gemini-3.5-flash-lite`, because the free tier allows only 20 requests a day for the larger model. With the vote, the small model repaired all bugs of the development set and of sets A and B in at least one offline try, with one repair that is wrong for 3 of 24 inputs. Those bugs had been seen, so this is not a result.
- **Rule for the second hidden run:** it uses the commit that adds this line, and one run in the order C, D. The lessons start from the memory file after set B.
- **Second hidden run (sets C and D, 23 December 2026, one run each):** 10 broken tools, all 10 found, 9 repaired and right for all 24 known questions, 1 accepted but wrong for 8 of 24. The agent's correct answers went from 5 to 108 of 120. The tool that is flat by design was left alone. The tool with varied wrong answers was not found, as expected. While the runs were going, files outside `src/loop/` and `src/heal/` changed. The loop itself did not.
- **The one wrong repair:** `get_interview_slot`. The model found the right cause, a rule that removed all digits. Its new rule was too strict, so "req 1330" finds nothing when the data says "REQ-1330". All three repairs passed, and the chosen one agreed with another one on every recorded input. So a vote does not replace a person.
- **Comparing the two tests:** the bugs are different, and each test ran once. Part of the difference between 4 of 8 and 9 of 10 can come from easier bugs.
- **The judge and the vote changed after both hidden tests.** The judge counts "nothing found" against a repair only when the data contains a word of the question. The live checkup of Sendoff showed the need for it. Each repair now has five attempts instead of three. In the vote, the three repairs now correct each other up to three times instead of once. In Sendoff itself, open questions go to the person instead of ending the repair. No hidden test has run with this version. Run again on the stored repairs, it refuses the wrong one of the second test and accepts the 9 correct ones (`npx tsx scripts/checkJudge.ts`).
