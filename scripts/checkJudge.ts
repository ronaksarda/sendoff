// Runs the judge again on every stored repair of the hidden tests, and compares its decision with the known answers. No model is called.
import fs from "node:fs";
import { judge } from "../src/loop/gates.js";
import type { LoopReport } from "../src/loop/loop.js";
import { runTool, type LoopTool } from "../src/loop/tools.js";

for (const set of ["dev", "hidden-a", "hidden-b", "hidden-c", "hidden-d"]) {
  const raw = JSON.parse(fs.readFileSync(`data/loop/${set}.json`, "utf8")) as LoopTool[] | { tools: LoopTool[] };
  const tools = Array.isArray(raw) ? raw : raw.tools;
  const report = JSON.parse(fs.readFileSync(`results/loop/${set}.json`, "utf8")) as LoopReport;
  for (const r of report.tools) {
    const t = tools.find((x) => x.name === r.tool)!;
    if (t.kind !== "flat") continue;
    const inputs = t.questions.map((q) => q.input);
    const old = await runTool(t.broken, inputs, t.data);
    const calls = inputs.map((input, i) => ({ tool: t.name, input, output: old[i]!.value ?? null, timestamp: String(i).padStart(3, "0") }));
    for (const [name, code] of [["reference", t.reference], ["repair", r.newCode]] as const) {
      if (!code) continue;
      const j = await judge(code, calls, t.data);
      console.log(`${set} ${t.name} ${name}${name === "repair" ? ` (right for ${r.toolCorrect.after} of 24)` : ""}: ${j.problems.length ? "refused" : "accepted"}, misses ${j.misses.length}, suspicious ${j.suspicious.length}${j.problems.length ? `. ${j.problems[0]!.slice(0, 160)}` : ""}`);
    }
  }
}
