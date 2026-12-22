// Runs one lookup function on many inputs. Started by heal.ts with Node's permission model and an empty environment.
import vm from "node:vm";
import process from "node:process";

let input = "";
for await (const chunk of process.stdin) input += chunk;
const { code, topics, snippets } = JSON.parse(input);

const context = vm.createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false } });
const script = new vm.Script(`${code}
JSON.stringify(${JSON.stringify(topics)}.map((topic) => {
  try { return { value: lookupResume(topic, ${JSON.stringify(snippets)}) }; }
  catch (err) { return { error: String(err).slice(0, 200) }; }
}))`);
process.stdout.write(String(script.runInContext(context, { timeout: 5000 })));
