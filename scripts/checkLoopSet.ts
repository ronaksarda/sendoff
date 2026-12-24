// Checks a test set for the loop against data/loop/FORMAT.md. Usage: npx tsx scripts/checkLoopSet.ts data/loop/<file>.json
import fs from "node:fs";
import { LoopTool, runTool } from "../src/loop/tools.js";
import { findFlatTools } from "../src/loop/flatline.js";

const problems: string[] = [];
const tools = LoopTool.array().parse(JSON.parse(fs.readFileSync(process.argv[2]!, "utf8")));
await Promise.all(
  tools.map(async (t) => {
    const say = (p: string): number => problems.push(`${t.name}: ${p}`);
    const inputs = t.questions.map((q) => q.input);
    if (new Set(inputs.map((i) => JSON.stringify(i).toLowerCase())).size !== 24) say("needs 24 different inputs");
    if (JSON.stringify(t.data).length > 4000) say("data is longer than 4,000 characters");
    const [good, bad] = await Promise.all([runTool(t.reference, inputs, t.data), runTool(t.broken, inputs, t.data)]);
    const right = (r: (typeof good)[number], i: number): boolean => JSON.stringify(r.value ?? null).toLowerCase().includes(t.questions[i]!.expect.toLowerCase());
    good.forEach((r, i) => right(r, i) || say(`reference fails question ${i + 1}: ${JSON.stringify(r).slice(0, 150)}`));
    t.questions.forEach((q, i) => q.ask.toLowerCase().includes(q.expect.toLowerCase()) && say(`question ${i + 1} already contains the expected answer`));
    if (bad.some((r) => r.error)) say(`the broken version throws: ${bad.find((r) => r.error)!.error}`);
    const wrong = bad.filter((r, i) => !right(r, i)).length;
    const flat = [0, 12].map((from) => findFlatTools(inputs.slice(from, from + 12).map((input, i) => ({ tool: t.name, input, output: bad[from + i]!.value ?? null, timestamp: "" })))[0]!.flat);
    if (t.kind === "flat" && !flat.every(Boolean)) say("is not flat on both halves of the questions");
    if (t.kind === "hidden_wrong" && flat.some(Boolean)) say("is flat, so it should have kind flat");
    if (t.kind !== "by_design" && wrong < 8) say(`only ${wrong} of 24 questions fail with the bug`);
    if (t.kind === "by_design" && (t.broken !== t.reference || !flat.every(Boolean))) say("by_design must be flat and the same in both versions");
    console.log(`${t.name}: ${t.kind}, ${wrong} of 24 wrong with the bug`);
  }),
);
console.log(problems.length ? problems.join("\n") : "The set is valid.");
process.exitCode = problems.length ? 1 : 0;
