import { describe, expect, it } from "vitest";
import { loopHtml, scoreLoop } from "../src/bench/loopHtml.js";
import type { LoopReport, ToolRecord } from "../src/loop/loop.js";

const phase = (correct: number, flat = false): ToolRecord["before"] => ({
  calls: 12, readFromSentry: 12, correct, tokens: 1, ms: 1, traceIds: [], levels: [0, 0, 1],
  flat: { tool: "t", calls: 12, inputs: 12, sameAnswer: flat ? 12 : 1, share: flat ? 1 : 0, flat, answer: "{}" },
});
const record = (over: Partial<ToolRecord>): ToolRecord => ({
  tool: "t", kind: "flat", realCause: "c", before: phase(0, true), decision: "repaired", repair: null, healTraceId: null, after: phase(12), toolCorrect: { before: 0, after: 24 }, oldCode: "a < b", newCode: "<script>", ...over,
});

describe("scoring the loop", () => {
  const tools = [
    record({}),
    record({ toolCorrect: { before: 0, after: 20 }, after: phase(9) }),
    record({ decision: "gave_up", newCode: null, after: null }),
    record({ kind: "by_design", decision: "repaired" }),
    record({ kind: "hidden_wrong", decision: "not_flagged", before: phase(1), after: null, newCode: null }),
  ];

  it("counts an accepted wrong repair as wrong, and a change to a healthy tool too", () => {
    expect(scoreLoop(tools)).toEqual({ broken: 3, found: 3, repaired: 1, wrongAccepted: 2, notRepaired: 1, invisible: 1, byDesign: 1, byDesignChanged: 1, agentBefore: 0, agentAfter: 33, questions: 36 });
  });

  it("escapes model-written code and shows wrong repairs openly", () => {
    const html = loopHtml([{ startedAt: "2026-12-23T00:00:00Z", tools } as LoopReport]);
    expect(html).not.toContain("<script>");
    expect(html).toContain("Accepted, but wrong for 4 of 24 inputs");
    expect(html).toContain("That is why a person approves each one");
    const both = loopHtml([{ startedAt: "", tools } as unknown as LoopReport], [{ startedAt: "", tools: [record({ tool: "second" })] } as unknown as LoopReport]);
    expect(both).toMatch(/1 of 3<\/td><td>1 of 1/);
    expect(both).toContain("Second test");
  });
});
