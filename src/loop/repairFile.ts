import fs from "node:fs";
import path from "node:path";
import { findFlatTools, rowsToCalls, type Call, type FlatResult } from "./flatline.js";
import { loadMemory } from "./memory.js";
import { repairByVote, type Propose, type Repair } from "./repair.js";

export interface RepairFileOptions {
  tool: string;
  description: string;
  /** Plain JavaScript with `function run(input, data)`. */
  source: string;
  data: string | null;
  rows: unknown[];
  memoryFile: string;
  propose: Propose;
}

/**
 * Repairs a tool of your own project. It writes `<source>.proposed.js` and a report next to your file.
 * Your file stays as it is, because a person decides.
 */
export async function repairFile(opts: RepairFileOptions): Promise<{ flat: FlatResult; repair: Repair | null; proposal: string | null }> {
  const source = fs.readFileSync(opts.source, "utf8");
  if (!/function run\s*\(/.test(source)) throw new Error(`${opts.source} needs a function run(input, data) that returns the answer of the tool.`);
  const calls: Call[] = rowsToCalls(opts.rows).filter((c) => c.tool === opts.tool && c.input !== null && typeof c.input === "object");
  if (calls.length === 0) throw new Error(`No recorded calls of "${opts.tool}" with an input object and an output.`);
  const flat = findFlatTools(calls)[0]!;
  if (!flat.flat) return { flat, repair: null, proposal: null };

  const parameters = Object.fromEntries(Object.keys(calls[0]!.input as object).map((k) => [k, "text"]));
  const data = opts.data ? (JSON.parse(fs.readFileSync(opts.data, "utf8")) as unknown) : {};
  const result = await repairByVote({ name: opts.tool, description: opts.description, parameters, data, source }, flat, calls, loadMemory(opts.memoryFile).lessons, opts.propose);
  const base = path.join(path.dirname(opts.source), path.basename(opts.source, path.extname(opts.source)));
  const proposal = `${base}.proposed.js`;
  // An old proposal must not look like the result of this run.
  fs.rmSync(proposal, { force: true });
  if (result.code) fs.writeFileSync(proposal, `// Proposal. Read it before you use it.\n// Cause: ${result.cause.replace(/\s+/g, " ")}\n${result.code}\n`);
  return { flat, repair: result, proposal: result.code ? proposal : null };
}
