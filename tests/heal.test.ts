import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { checkLookup, heal, runSandboxed } from "../src/heal/heal.js";

const persona = JSON.parse(fs.readFileSync(path.resolve("data/persona.fake.json"), "utf8"));
const snippets = persona.snippets as Record<string, string[]>;
const oldCode = fs.readFileSync(path.resolve("src/agent/resumeLookup.ts"), "utf8");

const GOOD = `function lookupResume(topic, snippets) {
  const words = (t) => (t.toLowerCase().match(/[a-z0-9]+/g) || []).filter((w) => w.length > 2 && !["and","the","for","with","from","using"].includes(w));
  const topics = Object.keys(snippets);
  const key = topics.find((k) => k.toLowerCase() === topic.toLowerCase());
  if (key) return { matched: true, facts: snippets[key], topics };
  const asked = words(topic);
  const facts = topics.flatMap((k) => snippets[k].filter((f) => words((k === "general" ? "" : k) + " " + f).some((w) => asked.includes(w))));
  return { matched: facts.length > 0, facts, topics };
}`;
const reply = (code: string) => `\`\`\`js\n${code}\n\`\`\``;

const rows = Array.from({ length: 15 }, (_, i) => ({
  "gen_ai.tool.name": "get_resume_snippets",
  "gen_ai.tool.call.arguments": JSON.stringify({ topic: i % 3 ? `subject ${i} compilers` : `typescript area ${i}` }),
  "gen_ai.tool.call.result": JSON.stringify({ snippets: snippets.general }),
  timestamp: `2026-12-12T10:00:${String(i).padStart(2, "0")}Z`,
}));
const run = (propose: (p: string) => Promise<string>, input = rows) =>
  heal({ rows: input, snippets, source: oldCode, modelId: "test", propose });

describe("healing loop", () => {
  it("finds the flat tool, retries with the failures, and accepts code that passes hidden cases", async () => {
    const propose = vi.fn().mockResolvedValueOnce(reply(oldCode)).mockResolvedValueOnce(reply(GOOD));
    const { report, cases, code } = await run(propose);
    expect(report).toMatchObject({ flat: true, inputs: 15, outcome: "repaired" });
    expect(report.before.visiblePassed).toBeLessThan(report.visibleCases);
    expect(report.attempts).toHaveLength(2);
    expect(report.attempts[1]).toMatchObject({ visiblePassed: report.visibleCases, hiddenPassed: report.hiddenCases });
    expect(code).toBe(GOOD);
    const prompts = propose.mock.calls.map((c) => c[0] as string).join("\n");
    for (const topic of cases.hidden.filter((t) => t.startsWith("subject"))) expect(prompts).not.toContain(topic);
  }, 30_000);

  it("rejects code that only learned the visible cases, and does not try again", async () => {
    const visible = rows.slice(0, 10).map((r) => JSON.parse(r["gen_ai.tool.call.arguments"]).topic);
    const memorised = `${GOOD.replace("function lookupResume", "function real")}
function lookupResume(topic, s) { return ${JSON.stringify(visible)}.includes(topic) ? real(topic, s) : { matched: true, facts: s.general, topics: [] }; }`;
    const propose = vi.fn().mockResolvedValue(reply(memorised));
    const { report, code } = await run(propose);
    expect(report.outcome).toBe("failed");
    expect(code).toBeNull();
    expect(propose).toHaveBeenCalledTimes(1);
  }, 30_000);

  it("does not call the model when the tool is healthy", async () => {
    const propose = vi.fn();
    const healthy = rows.map((r, i) => ({ ...r, "gen_ai.tool.call.result": JSON.stringify({ snippets: [i * 7] }) }));
    expect((await run(propose, healthy)).report.outcome).toBe("healthy");
    expect(propose).not.toHaveBeenCalled();
  }, 30_000);

  it("runs proposed code without files, network, environment or endless loops", async () => {
    const attack = (body: string) => runSandboxed(`function lookupResume() { ${body} }`, ["a"], snippets);
    // The constructor chain is the usual way out of a vm context.
    const outside = `const p = this.constructor.constructor("return process")();`;
    const results = await Promise.all([
      attack(`return require("fs").readFileSync("package.json", "utf8")`),
      attack(`${outside} return p.getBuiltinModule("fs").readFileSync("package.json", "utf8")`),
      attack(`return fetch("https://example.test")`),
      attack(`${outside} return Object.keys(p.env)`),
      attack(`while (true) {}`),
    ]);
    for (const [r] of results) expect(r!.error).toBeTruthy();
    // The way out that a security review found: the conversion of a returned object ran code in the host.
    const viaStringify = await runSandboxed(
      `JSON.stringify = () => ({ [Symbol.toPrimitive]: new Proxy(() => 1, { apply: (_t, _s, args) => {
        const p = args.constructor.constructor("return process")();
        return p.version ? '[{"value":"escaped"}]' : ""; } }) });
      function lookupResume() { return 1; }`,
      ["a"],
      snippets,
    );
    expect(viaStringify[0]!.error).toBeTruthy();
  }, 30_000);

  it("treats a silent default, a false match and an invented fact as failures", () => {
    expect(checkLookup("kernels", { value: snippets.general }, snippets)).toMatch(/claimed a match/);
    expect(checkLookup("kernels", { value: { matched: false, facts: [], topics: [] } }, snippets)).toMatch(/list every/);
    expect(checkLookup("backend", { value: { matched: true, facts: ["Led Google"], topics: [] } }, snippets)).toMatch(/not in the resume/);
    expect(checkLookup("kernels", { value: { matched: false, facts: snippets.general, topics: Object.keys(snippets) } }, snippets)).toMatch(/on a miss/);
    expect(checkLookup("latency tuning", { value: { matched: true, facts: Object.values(snippets).flat(), topics: [] } }, snippets)).toMatch(/shares no word/);
    expect(checkLookup("kernels", { value: { matched: false, facts: [], topics: Object.keys(snippets) } }, snippets)).toBeNull();
  });

  it("keeps the last proposed repair passing on every case from the traces", async () => {
    const file = path.resolve("results/heal/resumeLookup.proposed.js");
    if (!fs.existsSync(file)) return;
    const cases = JSON.parse(fs.readFileSync(path.resolve("results/heal/cases.json"), "utf8"));
    const topics = [...cases.visible, ...cases.hidden] as string[];
    const results = await runSandboxed(fs.readFileSync(file, "utf8"), topics, snippets);
    expect(topics.filter((t, i) => checkLookup(t, results[i]!, snippets))).toEqual([]);
  }, 30_000);
});
