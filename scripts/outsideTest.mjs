// Runs the unchanged Flatline check on public tool-call recordings from other projects. See docs/PLAN_OUTSIDE_TEST.md.
// Reads data only. It never runs code from the downloaded projects.
// Usage: node scripts/outsideTest.mjs <folder>, where the folder holds
//   tau/   a clone of sierra-research/tau-bench
//   dojo/  a clone of ethz-spylab/agentdojo
//   riv/   optional log files named owner@repo@file
import fs from "node:fs";
import console from "node:console";
import process from "node:process";
import { findFlatTools } from "../skills/flatline/flatline.mjs";

const tryParse=(s)=>{if(typeof s!=="string")return s;try{return JSON.parse(s)}catch{return s}};
const text=(c)=>Array.isArray(c)?c.map(x=>x?.text??x?.content??JSON.stringify(x)).join("\n"):c;
// Any object tree -> calls {tool,input,output}. Handles OpenAI and Anthropic messages, and flat log records.
function extract(root){
  const out=[];
  const messages=(list)=>{const open=new Map();let last=[];
    for(const m of list){if(!m||typeof m!=="object")continue;
      if(m.role==="assistant"||m.tool_calls){last=[];for(const t of m.tool_calls??[]){const f=t.function;const tool=typeof f==="string"?f:f?.name??t.name;const input=tryParse(typeof f==="string"?t.args:f?.arguments??t.args??t.arguments);if(tool){const c={tool,input,id:t.id};last.push(c);if(t.id)open.set(t.id,c)}}
        if(Array.isArray(m.content))for(const b of m.content)if(b?.type==="tool_use"){const c={tool:b.name,input:b.input,id:b.id};open.set(b.id,c);last.push(c)}}
      if(m.role==="tool"){const c=open.get(m.tool_call_id??m.tool_call?.id)??last.find(x=>!x.done&&(!m.name||m.name===x.tool));if(c&&!c.done){c.done=true;out.push({tool:c.tool,input:c.input,output:tryParse(m.error?{error:m.error,content:text(m.content)}:text(m.content))})}}
      if(Array.isArray(m.content))for(const b of m.content)if(b?.type==="tool_result"){const c=open.get(b.tool_use_id);if(c&&!c.done){c.done=true;out.push({tool:c.tool,input:c.input,output:tryParse(text(b.content))})}}
    }};
  const items=(list)=>{const open=new Map();for(const x of list){const m=x?.payload??x;if(m?.type==="function_call"||m?.type==="tool_use"||m?.type==="tool-call")open.set(m.call_id??m.id??m.toolCallId,{tool:m.name??m.toolName,input:tryParse(m.arguments??m.input??m.args)});
    if(m?.type==="function_call_output"||m?.type==="tool_result"||m?.type==="tool-result"){const c=open.get(m.call_id??m.tool_use_id??m.toolCallId);if(c){out.push({...c,output:tryParse(text(m.output?.value??m.output??m.content??m.result))})}}}};
  const walk=(v,d=0)=>{if(!v||typeof v!=="object"||d>12)return;
    if(Array.isArray(v)){if(v.some(m=>/^(function_call|tool_use|tool-call)$/.test((m?.payload??m)?.type)))items(v);else if(v.some(m=>m?.role==="tool"||m?.role==="assistant"))messages(v);else v.forEach(x=>walk(x,d+1));return}
    const tool=v["gen_ai.tool.name"]??v.tool??v.tool_name??v.toolName??(("arguments" in v||"args" in v||"input" in v)?v.name:undefined);
    const has=(k)=>k.find(x=>v[x]!==undefined&&v[x]!==null);
    const i=has(["gen_ai.tool.call.arguments","gen_ai.tool.input","args","arguments","input","tool_input","params","tool_args","parameters","arguments_json","argument"]),o=has(["gen_ai.tool.call.result","gen_ai.tool.output","result","output","tool_output","response","observation","result_preview","tool_result","return_value","returned","out"]);
    if(typeof tool==="string"&&i&&o){out.push({tool,input:tryParse(v[i]),output:tryParse(v[o])});return}
    Object.values(v).forEach(x=>walk(x,d+1))};
  walk(root);return out}
const readAny=(f)=>{const s=fs.readFileSync(f,"utf8");try{return [JSON.parse(s)]}catch{return s.split(/\r?\n/).flatMap(l=>{try{return [JSON.parse(l)]}catch{return[]}})}};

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
