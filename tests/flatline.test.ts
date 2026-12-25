import { describe, expect, it } from "vitest";
// @ts-expect-error The skill is plain JavaScript so that people can copy one file.
import { findFlatTools, rowsToCalls } from "../skills/flatline/flatline.mjs";

const calls = (tool: string, n: number, output: (i: number) => unknown) =>
  Array.from({ length: n }, (_, i) => ({
    tool,
    input: { topic: `topic number ${i}` },
    output: output(i),
    timestamp: `2026-12-12T10:00:${String(i).padStart(2, "0")}Z`,
  }));
const flat = (list: unknown[], opts = {}) => findFlatTools(list, opts)[0];

describe("flatline", () => {
  it("flags a silent fallback even when the tool repeats the input and adds new ids", () => {
    const t = flat(calls("lookup", 12, (i) => ({ topic: `topic number ${i}`, id: `call_${i}`, facts: ["same"] })));
    expect(t).toMatchObject({ flat: true, inputs: 12, sameAnswer: 12, firstFlagged: { call: 8 } });
  });

  it("flags a silent fallback that adds a Unix timestamp, and keeps other numbers as answers", () => {
    expect(flat(calls("lookup", 10, (i) => ({ at: 1766570000 + i, text: "same" }))).flat).toBe(true);
    expect(flat(calls("lookup", 10, (i) => ({ at: 1766570000123 + i, text: "same" }))).flat).toBe(true);
    expect(flat(calls("lookup", 10, (i) => ({ phone: 5550000000 + i }))).flat).toBe(false);
    expect(flat(calls("lookup", 10, (i) => ({ price: 1700 + i }))).flat).toBe(false);
  });

  it("flags a tool that always returns an empty list", () => {
    expect(flat(calls("search", 10, () => ({ results: [] }))).flat).toBe(true);
  });

  it("accepts a tool whose answers differ", () => {
    expect(flat(calls("search", 10, (i) => ({ results: [i * 7] }))).flat).toBe(false);
  });

  it("does not judge a tool that got few inputs or the same input again and again", () => {
    expect(flat(calls("search", 5, () => "x")).flat).toBe(false);
    const repeated = calls("search", 30, () => "x").map((c) => ({ ...c, input: { topic: "a" } }));
    expect(flat(repeated)).toMatchObject({ flat: false, calls: 30, inputs: 1 });
  });

  it("clears a tool after it is fixed, but remembers when it was first flat", () => {
    const later = calls("lookup", 12, (i) => [i]).map((c) => ({ ...c, timestamp: `2026-12-13${c.timestamp.slice(10)}` }));
    const t = flat([...calls("lookup", 12, () => "same"), ...later]);
    expect(t.flat).toBe(false);
    expect(t.firstFlagged.call).toBe(8);
  });

  it("reads both Sentry attribute families and unwraps AI SDK results", () => {
    const rows = [
      { "gen_ai.tool.name": "a", "gen_ai.tool.call.arguments": '{"q":1}', "gen_ai.tool.call.result": '{"toolCallId":"c1","input":{"q":1},"output":{"v":2}}' },
      { "gen_ai.tool.name": "b", "gen_ai.tool.input": "plain", "gen_ai.tool.output": "text" },
      { "gen_ai.tool.name": "c", "gen_ai.tool.input": null, "gen_ai.tool.output": null },
    ];
    expect(rowsToCalls(rows).map((c: { output: unknown }) => c.output)).toEqual([{ v: 2 }, "text"]);
  });

  it("reads plain { tool, input, output } records, and keeps an empty answer as an answer", () => {
    const rows = [
      { tool: "a", input: { q: 1 }, output: null },
      { tool: "a", input: { q: 2 }, output: "" },
      { tool: "a", input: { q: 3 } },
      { input: "no tool", output: 1 },
      null,
      "text",
    ];
    expect(rowsToCalls(rows).map((c: { output: unknown }) => c.output)).toEqual([null, ""]);
  });
});
