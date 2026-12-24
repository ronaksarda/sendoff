import fs from "node:fs";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { MISTAKE_UI, mistakeHtml, mistakeScript, type MistakeExample, type MistakeReport } from "../src/bench/mistakeHtml.js";
import type { Replay } from "../src/bench/renderHtml.js";
import { MISTAKES } from "../src/selfRepair/mistakes.js";
import { originalSource } from "../src/selfRepair/tools.js";

const read = <T>(file: string): T => JSON.parse(fs.readFileSync(file, "utf8")) as T;
const example = read<MistakeExample>("results/mistakes/example.json");
const trace = read<Replay[]>("results/evidence/replays.json").find((r) => r.id === "mistake")!;
const score = { saidInternship: 1, found: 1, wrong: 0 };
const report: MistakeReport = { ranAt: "", model: "m", posts: 5, internships: 2, marked: { total: 2, shown: ["1"], hidden: ["2"] }, cause: "<b>x</b>", code: originalSource("read_internship"), vote: { passed: 3, disputed: 0 }, changedForThePerson: [], openForThePerson: { total: 0 }, againstTheLabels: { oldRule: score, ruleFixedByHand: score, repair: score }, traceId: null };

describe("the first screen of the page", () => {
  it("has every button, and marks the wrong step and the press in the recorded trace", () => {
    const html = mistakeHtml(example, trace, report);
    for (const kind of Object.keys(MISTAKES)) expect(html).toContain(`data-kind="${kind}"`);
    expect(html.match(/class="wrongstep"/g)).toHaveLength(2);
    expect(html).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(trace.traceId).toBe(example.traceId);
  });

  it("offers no approval when no repair passed", () => {
    const none = { ...report, code: null, vote: null, againstTheLabels: { ...report.againstTheLabels, repair: null } };
    expect(mistakeHtml(example, trace, none)).not.toContain('id="useit"');
    expect(mistakeScript(none)).toContain("repair: null");
  });

  it("runs both readers on the made-up posts without Node or the network", () => {
    const context = vm.createContext({});
    vm.runInContext(mistakeScript(report), context);
    const right = (name: string) => vm.runInContext(`madeUp.filter(function (p) { return readers.${name}({ post: p.post }).internship === p.internship; }).length`, context) as number;
    expect(right("old")).toBe(5);
    expect(right("repair")).toBeGreaterThan(5);
    expect(() => new vm.Script(`function add(){}\n${MISTAKE_UI}`)).not.toThrow();
  });
});
