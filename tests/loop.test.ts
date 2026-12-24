import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { findFlatTools, type Call } from "../src/loop/flatline.js";
import { judge } from "../src/loop/gates.js";
import { splitReply } from "../src/loop/loop.js";
import { buildPrompt, parseReply, repair, repairByVote } from "../src/loop/repair.js";
import { repairFile } from "../src/loop/repairFile.js";
import { LoopTool, runTool } from "../src/loop/tools.js";
import { fetchWithTimeout } from "../src/models.js";

const tools = LoopTool.array().parse(JSON.parse(fs.readFileSync("data/loop/dev.json", "utf8")));
const get = (name: string): LoopTool => tools.find((t) => t.name === name)!;
async function record(t: LoopTool): Promise<Call[]> {
  const inputs = t.questions.slice(0, 12).map((q) => q.input);
  const out = await runTool(t.broken, inputs, t.data);
  return inputs.map((input, i) => ({ tool: t.name, input, output: out[i]!.value ?? null, timestamp: String(i).padStart(3, "0") }));
}
const visible = (t: LoopTool) => ({ name: t.name, description: t.description, parameters: t.parameters, data: t.data, source: t.broken });
const reply = (code: string, verdict = "broken") => ({ text: `VERDICT: ${verdict}\nCAUSE: c\nLESSON: l\n\`\`\`js\n${code}\n\`\`\``, tokens: 1 });

describe("judging a repair without the right answer", () => {
  it.each(tools.filter((t) => t.kind === "flat").map((t) => t.name))("accepts the correct version of %s and refuses the broken one", async (name) => {
    const t = get(name);
    const calls = await record(t);
    expect((await judge(t.reference, calls, t.data)).problems).toEqual([]);
    expect((await judge(t.broken, calls, t.data)).problems).not.toEqual([]);
  }, 30_000);

  it("refuses invented text, code that throws, and a default that looks like a match", async () => {
    const t = get("get_order_status");
    const calls = await record(t);
    const problems = async (code: string) => (await judge(code, calls, t.data)).problems.join(" ");
    expect(await problems(`function run(input) { return { status: "arrives on day " + input.order_id.length + input.order_id.slice(-2) }; }`)).toMatch(/neither the data nor the input/);
    expect(await problems(`function run(input, data) { return data.orders.find((o) => o.id === input.order_id).status; }`)).toMatch(/throws/);
    expect(await problems(`function run(input, data) { return data.orders[input.order_id.length % 3]; }`)).toMatch(/nothing get different answers|same answer as nonsense/);
  }, 30_000);
});

describe("what the hidden test of 23 December taught the judge", () => {
  const data = { teams: ["Payments", "Search", "Identity", "Mobile", "Billing", "Growth", "Data", "Support", "Legal"].map((team, i) => ({ team, person: `Person${i}`, email: `p${i}@quill.example` })) };
  const good = `function run(input, data) { const r = data.teams.find((t) => t.team.toLowerCase() === input.team.toLowerCase()); return r ? r.person + " is on call for " + r.team + " (" + r.email + ")." : "No on-call entry for that team."; }`;
  const calls: Call[] = data.teams.map((t, i) => ({ tool: "on_call", input: { team: t.team }, output: i === 0 ? "Person0 is on call for Payments ([email])." : "No on-call entry for that team.", timestamp: String(i) }));

  it("accepts a sentence that code builds from the data, also when Sentry hid the address", async () => {
    expect((await judge(good, calls, data)).problems).toEqual([]);
  }, 30_000);

  it("refuses an answer in another form", async () => {
    const object = good.replace(/r\.person \+[^:]*"\)\."/, "{ person: r.person, team: r.team, email: r.email }");
    expect(object).not.toBe(good);
    expect((await judge(object, calls, data)).problems.join(" ")).toMatch(/Keep the form of the answer/);
  }, 30_000);
});

describe("the repair step", () => {
  it("never shows the model the known answers, the cause or the hidden calls", async () => {
    const t = get("get_shipping_price");
    const calls = await record(t);
    const propose = vi.fn().mockResolvedValueOnce(reply(t.broken)).mockResolvedValueOnce(reply(t.reference));
    const result = await repair(visible(t), findFlatTools(calls)[0]!, calls, [], propose);
    expect(result).toMatchObject({ outcome: "repaired", attempts: [{ onHidden: false }, { onHidden: false, problems: [] }, { onHidden: true, problems: [] }] });
    const prompts = propose.mock.calls.map((c) => c[0] as string);
    expect(prompts[1]).toContain("Your last version is not good enough yet");
    for (const p of prompts) {
      expect(p).not.toContain(t.cause);
      expect(p).not.toContain(t.reference);
      for (const c of calls.slice(8)) expect(p).not.toContain(JSON.stringify(c.input));
    }
  }, 30_000);

  it("leaves a tool alone when it is flat by design", async () => {
    const t = get("save_feedback");
    const calls = await record(t);
    const result = await repair(visible(t), findFlatTools(calls)[0]!, calls, [], async () => reply("", "by_design"));
    expect(result).toMatchObject({ outcome: "by_design", code: null });
  }, 30_000);

  it("asks again about inputs that still find nothing, and keeps the better version", async () => {
    const t = get("get_order_status");
    const calls = await record(t);
    const noBareNumber = `function run(input, data) { return /a/i.test(input.order_id) ? real(input, data) : { found: false }; }\n${t.reference.replace("function run(", "function real(")}`;
    const propose = vi.fn().mockResolvedValueOnce(reply(noBareNumber)).mockResolvedValueOnce(reply(t.reference));
    expect(await repair(visible(t), findFlatTools(calls)[0]!, calls, [], propose)).toMatchObject({ outcome: "repaired", code: t.reference, attempts: [{ misses: 2 }, { misses: 0 }, { misses: 0, onHidden: true }] });
    expect(propose.mock.calls[1]![0]).toContain("still get");
  }, 30_000);

  it("gives up after five refused versions", async () => {
    const t = get("get_return_window");
    const calls = await record(t);
    const propose = vi.fn().mockResolvedValue(reply(t.broken));
    expect((await repair(visible(t), findFlatTools(calls)[0]!, calls, [], propose)).outcome).toBe("gave_up");
    expect(propose).toHaveBeenCalledTimes(5);
  }, 30_000);

  it("accepts an honest nothing, and counts a miss only when data knows a word of the question", async () => {
    const data = { "REQ-1042": "Tuesday", "REQ-1187": "Monday", garden: "Friday" };
    const code = 'function run(input, data) { const day = data[input.q]; return day ? { found: true, day } : { found: false, day: null }; }';
    const calls = (qs: string[]) => qs.map((q, i) => ({ tool: "t", input: { q }, output: { day: "always" }, timestamp: String(i) }));
    const unknown = ["pottery", "kayaks", "violin lessons", "origami", "falconry"];
    const honest = await judge(code, calls(["REQ-1042", "REQ-1187", "garden", ...unknown]), data);
    expect(honest).toMatchObject({ problems: [], suspicious: [] });
    expect(honest.misses).toHaveLength(5);
    // Now the same code is too strict: data has these numbers, in another spelling.
    const strict = await judge(code, calls(["REQ-1042", "REQ-1187", "garden", "req 1042", "1187", "the garden", ...unknown.slice(0, 2)]), data);
    expect(strict.suspicious).toHaveLength(3);
    expect(strict.problems[0]).toContain("although data contains words of the question");
  }, 30_000);

  it("does not call a default answer specific because the question stands in it", async () => {
    const data = { name: "Alex", facts: ["Built a TypeScript queue"] };
    const code = 'function run(input, data) { return { name: data.name, topic: input.topic, facts: [] }; }';
    const calls = ["Alex", "TypeScript", "kayaks"].map((topic, i) => ({ tool: "t", input: { topic }, output: { name: "Alex", topic, facts: data.facts }, timestamp: String(i) }));
    expect((await judge(code, calls, data)).problems.filter((p) => p.includes("specific"))).toEqual([]);
  }, 30_000);

  it("keeps the repair that the others confirm, and gives up when no two agree", async () => {
    const t = get("get_shipping_price");
    const calls = await record(t);
    const flat = findFlatTools(calls)[0]!;
    // Reads "700 g" as 700 kg, so it answers grams wrongly.
    const wrong = t.reference.replace("n / 1000 : n", "n / 100 : n");
    const other = t.reference.replace("n / 1000 : n", "n / 500 : n").replace("parseFloat(input", "3 + parseFloat(input");
    const run = (codes: string[], askPerson = false) => { let i = 0; return repairByVote(visible(t), flat, calls, [], async () => reply(codes[i++ % codes.length]!), askPerson); };
    expect(await run([wrong, t.reference, t.reference])).toMatchObject({ outcome: "repaired", code: t.reference, vote: { passed: 3, agreement: 1 } });
    expect((await run([wrong, t.reference, other])).outcome).toBe("gave_up");
    const asked = await run([wrong, t.reference, other], true);
    expect(asked.outcome).toBe("repaired");
    expect(asked.open.total).toBeGreaterThan(0);
    expect(asked.open.examples[0]!.chosen).not.toBe(asked.open.examples[0]!.other);
  }, 60_000);

  it("reads the reply and passes lessons on", () => {
    expect(parseReply("**VERDICT:** broken\n**CAUSE:** x\nLESSON: y\n```javascript\nexport function run() {}\n```")).toEqual({ verdict: "broken", cause: "x", lesson: "y", code: "function run() {}" });
    expect(parseReply("no idea").verdict).toBeNull();
    const t = get("get_stock");
    const flat = { tool: t.name, calls: 12, inputs: 12, sameAnswer: 12, share: 1, flat: true, answer: "{}" };
    expect(buildPrompt(visible(t), flat, [], [{ tool: "a", cause: "b", lesson: "Compare ids without spaces." }])).toContain("Compare ids without spaces.");
  });
});

it("matches each answer to its own question", () => {
  expect(splitReply("1. in transit\n2. I do not know\n3. delivered", 3)).toEqual(["1. in transit\n", "2. I do not know\n", "3. delivered"]);
  expect(splitReply("It is delivered.", 1)).toEqual(["It is delivered."]);
});

it("turns a model call that hangs into an error that the AI SDK repeats", async () => {
  const hang = ((_: unknown, init?: RequestInit) => new Promise((_ok, fail) => init!.signal!.addEventListener("abort", () => fail(init!.signal!.reason)))) as typeof fetch;
  await expect(fetchWithTimeout(20, hang)("https://x.example")).rejects.toMatchObject({ name: "TypeError", message: "fetch failed", cause: { name: "TimeoutError" } });
});

describe("repairing a tool from your own files", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sendoff-repair-"));
  const t = get("get_order_status");
  const source = path.join(dir, "orders.js");
  const data = path.join(dir, "data.json");
  fs.writeFileSync(source, t.broken);
  fs.writeFileSync(data, JSON.stringify(t.data));
  const run = async (rows: unknown[], code = t.reference) =>
    repairFile({ tool: t.name, description: t.description, source, data, rows, memoryFile: path.join(dir, "none.json"), propose: async () => reply(code) });

  it("writes a proposal next to the file and leaves the file alone", async () => {
    const result = await run(await record(t));
    expect(fs.readFileSync(result.proposal!, "utf8")).toContain(t.reference);
    expect(fs.readFileSync(source, "utf8")).toBe(t.broken);
    // A later run that fails must not leave the old proposal behind.
    expect((await run(await record(t), t.broken)).proposal).toBeNull();
    expect(fs.existsSync(path.join(dir, "orders.proposed.js"))).toBe(false);
  }, 30_000);

  it("explains calls that it cannot use", async () => {
    await expect(run([])).rejects.toThrow(/No recorded calls/);
  });
});
