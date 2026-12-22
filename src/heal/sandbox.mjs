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
const out = script.runInContext(context, { timeout: 5000 });
// Never convert the result: an object from the context could run code out here during the conversion.
if (typeof out !== "string") process.exit(1);
process.stdout.write(out);
