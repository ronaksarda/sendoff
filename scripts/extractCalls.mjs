// Finds tool calls in recordings of many formats. Shared by outsideTest.mjs and contestTest.mjs. It reads data only.
import fs from "node:fs";

const tryParse=(s)=>{if(typeof s!=="string")return s;try{return JSON.parse(s)}catch{return s}};
const text=(c)=>Array.isArray(c)?c.map(x=>x?.text??x?.content??JSON.stringify(x)).join("\n"):c;
// Any object tree -> calls {tool,input,output}. Handles OpenAI and Anthropic messages, and flat log records.
export function extract(root){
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
export const readAny=(f)=>{const s=fs.readFileSync(f,"utf8");try{return [JSON.parse(s)]}catch{return s.split(/\r?\n/).flatMap(l=>{try{return [JSON.parse(l)]}catch{return[]}})}};
