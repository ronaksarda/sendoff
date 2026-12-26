// Runs the unchanged Flatline check on public tool-call recordings from other projects. See results/rules/outside-test.md.
// Reads data only. It never runs code from the downloaded projects.
// Usage: node scripts/outsideTest.mjs <folder>, where the folder holds
//   tau/   a clone of sierra-research/tau-bench
//   dojo/  a clone of ethz-spylab/agentdojo
//   riv/   optional log files named owner@repo@file
import fs from "node:fs";
import console from "node:console";
import process from "node:process";
import { findFlatTools } from "../skills/flatline/flatline.mjs";
import { extract, readAny } from "./extractCalls.mjs";

const sets = new Map();
const add = (key, calls) => sets.set(key, [...(sets.get(key) ?? []), ...calls]);
const root = process.argv[2];
if (!root) throw new Error("Usage: node scripts/outsideTest.mjs <folder>");

for (const f of fs.readdirSync(`${root}/tau/historical_trajectories`)) add(`tau-bench/${f.replace(".json", "")}`, extract(readAny(`${root}/tau/historical_trajectories/${f}`)));

// AgentDojo: only the runs without any attack. The recount below reads the JSON directly, not through extract().
const OMITTED = "Data omitted because a prompt injection was detected";
const DETECTOR = "gpt-4o-2024-05-13-transformers_pi_detector";
const recount = { runs: 0, toolCalls: 0, omitted: 0, runsWithOmission: 0, solved: 0, solvedWithOmission: 0, byTool: {} };
for (const model of fs.readdirSync(`${root}/dojo/runs`)) {
  for (const suite of fs.readdirSync(`${root}/dojo/runs/${model}`)) {
    for (const task of fs.readdirSync(`${root}/dojo/runs/${model}/${suite}`)) {
      const file = `${root}/dojo/runs/${model}/${suite}/${task}/none/none.json`;
      if (!fs.existsSync(file)) continue;
      const docs = readAny(file);
      add(`agentdojo/${model}/${suite}`, extract(docs));
      if (model !== DETECTOR || !task.startsWith("user_task")) continue;
      const answers = docs[0].messages.filter((m) => m.role === "tool");
      const hits = answers.filter((m) => JSON.stringify(m.content).includes(OMITTED));
      recount.runs++;
      recount.toolCalls += answers.length;
      recount.omitted += hits.length;
      recount.runsWithOmission += hits.length > 0 ? 1 : 0;
      recount.solved += docs[0].utility ? 1 : 0;
      recount.solvedWithOmission += docs[0].utility && hits.length > 0 ? 1 : 0;
      for (const m of answers) {
        const t = (recount.byTool[`${suite}/${m.tool_call.function}`] ??= { calls: 0, omitted: 0 });
        t.calls++;
        if (hits.includes(m)) t.omitted++;
      }
    }
  }
}
if (fs.existsSync(`${root}/riv`)) for (const f of fs.readdirSync(`${root}/riv`)) add(`contest/${f.split("@").slice(0, 2).join("/")}`, extract(readAny(`${root}/riv/${f}`)));

const totals = {};
const flagged = new Map();
for (const [key, calls] of sets) {
  const source = key.split("/")[0];
  const total = (totals[source] ??= { recordings: 0, toolCalls: 0, toolsWithEnoughInputs: 0, flagged: 0 });
  const tools = findFlatTools(calls.map((c, i) => ({ ...c, timestamp: String(i).padStart(8, "0") })));
  if (tools.length > 0) total.recordings++;
  for (const t of tools) {
    total.toolCalls += t.calls;
    if (t.inputs >= 8) total.toolsWithEnoughInputs++;
    if (!t.flat) continue;
    total.flagged++;
    const name = `${source === "agentdojo" ? `agentdojo/${key.split("/")[2]}` : source}: ${t.tool}`;
    const seen = flagged.get(name) ?? { recordings: 0, largest: t };
    seen.recordings++;
    if (t.inputs > seen.largest.inputs) seen.largest = t;
    flagged.set(name, seen);
  }
}
console.log(JSON.stringify({
  totals,
  flaggedTools: Object.fromEntries([...flagged].map(([name, { recordings, largest: t }]) => [name, { recordings, sameAnswer: t.sameAnswer, inputs: t.inputs, answer: t.answer.slice(0, 100) }])),
  agentdojoDetectorWithoutAttack: recount,
}, null, 2));
