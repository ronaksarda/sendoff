// Runs the unchanged Flatline check on recordings from other contest projects. Rules: results/rules/outside-test.md, second round.
// Reads data only. It never runs code from the downloaded projects.
// Usage: node scripts/contestTest.mjs <folder> <private-details.json> [shard/shards]
//   The folder holds <owner>@<repo>/<name>.json, each with a <name>.json.path file that holds its original path.
//   The details file names projects, so keep it out of the repo.
import fs from "node:fs";
import console from "node:console";
import process from "node:process";
import { findFlatTools } from "../skills/flatline/flatline.mjs";
import { extract, readAny } from "./extractCalls.mjs";

const [root, out, shard = "0/1"] = process.argv.slice(2);
const [index, count] = shard.split("/").map(Number);
const check = (calls) => findFlatTools(calls.map((c, i) => ({ ...c, timestamp: String(i).padStart(8, "0") })));
const brief = ({ tool, calls, inputs, sameAnswer, answer, examples }) => ({ tool, calls, inputs, sameAnswer, answer: answer.slice(0, 300), examples: examples.map((e) => e.slice(0, 200)) });

const projects = [];
for (const dir of fs.readdirSync(root).sort().filter((_, i) => i % count === index)) {
  const project = { repo: dir.replace("@", "/"), files: 0, badFiles: 0, calls: 0, tools: 0, judged: 0, flags: [] };
  const all = [];
  const flags = new Map();
  for (const name of fs.readdirSync(`${root}/${dir}`).filter((f) => f.endsWith(".json"))) {
    const file = fs.readFileSync(`${root}/${dir}/${name}.path`, "utf8");
    project.files++;
    let calls = [];
    try {
      calls = extract(readAny(`${root}/${dir}/${name}`)).filter((c) => c.input !== undefined);
    } catch {
      project.badFiles++;
    }
    for (const c of calls) all.push(c);
    for (const t of check(calls)) if (t.flat) flags.set(t.tool, { ...(flags.get(t.tool) ?? brief(t)), files: [...(flags.get(t.tool)?.files ?? []), file] });
  }
  const pooled = check(all);
  project.calls = all.length;
  project.tools = pooled.length;
  project.judged = pooled.filter((t) => t.inputs >= 8).length;
  for (const t of pooled) if (t.flat) flags.set(t.tool, { ...brief(t), files: flags.get(t.tool)?.files ?? [], pooled: true });
  project.flags = [...flags.values()];
  projects.push(project);
}
fs.writeFileSync(out, JSON.stringify(projects, null, 1));
const sum = (f) => projects.reduce((n, p) => n + f(p), 0);
console.log(JSON.stringify({ projects: projects.length, withCalls: projects.filter((p) => p.calls > 0).length, withJudgedTools: projects.filter((p) => p.judged > 0).length, files: sum((p) => p.files), badFiles: sum((p) => p.badFiles), calls: sum((p) => p.calls), tools: sum((p) => p.tools), judged: sum((p) => p.judged), flagged: sum((p) => p.flags.length) }));
