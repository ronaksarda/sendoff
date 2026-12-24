# Format of a test set

A set is a JSON file: a list of tools. Each tool is one object:

| Field | Meaning |
|---|---|
| `name` | Tool name in snake_case, unique |
| `description` | What the agent is told the tool does, one or two sentences. It must describe the intended behaviour and must not mention the bug |
| `parameters` | Object: parameter name to a short description. Every parameter is a string |
| `data` | JSON that the tool searches, at most 4,000 characters |
| `broken` | Source of `function run(input, data) { ... }`, the version with the bug. Plain JavaScript, no imports, no Date.now or Math.random. It may use top-level variables. It must never throw |
| `reference` | The same function without the bug |
| `kind` | `flat` (broken, almost every input gets the same answer), `by_design` (correct, although every answer is the same), or `hidden_wrong` (broken, but the answers differ) |
| `cause` | One sentence: the bug, or why it is correct |
| `questions` | 24 objects `{ "ask", "input", "expect" }` |

In `questions`:
- `ask` is one short customer sentence that needs exactly one call of this tool. Write values the way real people write them, with varied spelling, spacing and case.
- `input` is the tool input that a sensible agent would send. All 24 inputs are different.
- `expect` is a short text that a correct final reply must contain, in any letter case, such as `in transit` or `14`. It must appear in the output of `reference` for this input, and must not already appear in `ask`.

For `by_design`, `broken` and `reference` are the same.

In each half of the questions, ask about at least 10 different things. Different spellings of the same thing count as one, because the agent often tidies them up before it calls the tool.
