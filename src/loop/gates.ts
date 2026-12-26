import { findFlatTools, type Call } from "./flatline.js";
import { runTool, type ToolInput } from "./tools.js";

/** Values that no data set contains. A good tool says "nothing found" to both in the same way. */
const NONSENSE = ["zzqxv", "vlorpaq"];
const MIN_INPUTS = 8;

const leaves = (v: unknown): string[] =>
  typeof v === "string" ? [v] : v && typeof v === "object" ? Object.values(v).flatMap(leaves) : [];
/** A message inside a list looks like a result to the agent. */
const hasFilledList = (v: unknown): boolean => (Array.isArray(v) ? v.some((x) => typeof x === "string") : v !== null && typeof v === "object" && Object.values(v).some(hasFilledList));
const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
/** Words that say nothing about what was asked. */
const COMMON = new Set(["with", "from", "that", "this", "your", "about", "have", "using", "and", "the", "for"]);
/** Does data contain a word of this input? Then "nothing found" needs an explanation. Without one, it is honest. */
function dataKnows(input: ToolInput, words: Set<string>, squeezed: string): boolean {
  return wordsOf(Object.values(input).join(" ")).some((w) => (/\d/.test(w) ? w.length > 2 && squeezed.includes(w) : w.length > 3 && !COMMON.has(w) && words.has(w)));
}
const removeEcho = (output: unknown, input: ToolInput): string =>
  Object.values(input).reduce((text, v) => text.split(JSON.stringify(v).slice(1, -1)).join("<input>"), JSON.stringify(output) ?? "null");

/** The same answer, field by field, where a field may repeat its own input. "TypeScript" also stands in the facts, so text alone cannot decide this. */
function sameButEcho(a: Call, b: Call): boolean {
  const [x, y] = [leaves(a.output), leaves(b.output)];
  const [p, q] = [a, b].map((c) => new Set(Object.values(c.input as ToolInput)));
  return x.length > 0 && x.length === y.length && x.every((v, i) => v === y[i] || (p!.has(v) && q!.has(y[i]!)));
}

export interface GateReport {
  problems: string[];
  /** Real inputs that still get the "nothing found" answer. */
  misses: string[];
  /** The misses for which data contains a word of the question. */
  suspicious: string[];
  inputs: number;
}

/**
 * Judges new code without knowing any right answer. The rules are in results/rules/loop.md, step 4.
 * `calls` are recorded calls of the old tool.
 */
export async function judge(code: string, calls: Call[], data: unknown): Promise<GateReport> {
  const seen = new Map(calls.map((c) => [JSON.stringify(c.input).toLowerCase(), c]));
  const list = [...seen.values()];
  const inputs = list.map((c) => c.input as ToolInput);
  const probes = NONSENSE.map((word) => Object.fromEntries(Object.keys(inputs[0] ?? {}).map((k) => [k, word])));
  // The probes run first and last, so that a tool with a leaking cache cannot pass.
  const results = await runTool(code, [probes[0]!, ...inputs, probes[1]!], data);
  const [first, last] = [results[0]!, results.at(-1)!];
  const answers = results.slice(1, -1);
  const problems: string[] = [];
  const show = (i: number): string => `${JSON.stringify(inputs[i])} -> ${JSON.stringify(answers[i]!.value ?? null).slice(0, 200)}`;

  const thrown = answers.findIndex((r) => r.error);
  if (thrown >= 0) return { problems: [`It throws for ${JSON.stringify(inputs[thrown])}: ${answers[thrown]!.error}`], misses: [], suspicious: [], inputs: inputs.length };
  if (first.error || last.error) return { problems: [`It throws for an input that matches nothing: ${first.error ?? last.error}`], misses: [], suspicious: [], inputs: inputs.length };

  const nothing = removeEcho(first.value, probes[0]!);
  if (nothing !== removeEcho(last.value, probes[1]!)) problems.push(`Two inputs that match nothing get different answers: ${nothing.slice(0, 200)} and ${removeEcho(last.value, probes[1]!).slice(0, 200)}`);

  if (hasFilledList(first.value)) problems.push(`When nothing matches, a list in the answer must be empty. Now it is ${JSON.stringify(first.value).slice(0, 200)}`);

  const missed = answers.flatMap((r, i) => (removeEcho(r.value, inputs[i]!) === nothing ? [i] : []));
  // An agent often asks for things that do not exist, so a miss counts against the code only when data knows a word of the question.
  const dataText = JSON.stringify(data) ?? "";
  const words = new Set(wordsOf(dataText));
  const squeezed = wordsOf(dataText).join("");
  const suspicious = missed.filter((i) => dataKnows(inputs[i]!, words, squeezed));
  if (suspicious.length > Math.max(2, inputs.length / 10)) problems.push(`${suspicious.length} of ${inputs.length} real inputs find nothing, although data contains words of the question: ${suspicious.slice(0, 5).map(show).join("; ")}`);

  if (inputs.length >= MIN_INPUTS) {
    const flat = findFlatTools(inputs.map((input, i) => ({ tool: "t", input, output: answers[i]!.value ?? null, timestamp: "" })))[0];
    if (flat?.flat) problems.push(`Still flat: ${flat.sameAnswer} of ${flat.inputs} inputs get ${flat.answer.slice(0, 200)}`);
  }

  // Word by word, because code may build a sentence such as "The tax is 31 crowns" from the data and its own text.
  const known = new Set(wordsOf(`${JSON.stringify(data)} ${code}`));
  answers.forEach((r, i) => {
    const own = new Set(wordsOf(JSON.stringify(inputs[i])));
    const made = wordsOf(leaves(r.value).join(" ")).find((w) => !known.has(w) && !own.has(w));
    if (made && !problems.some((p) => p.startsWith("Text"))) problems.push(`Text that is in neither the data nor the input: "${made.slice(0, 100)}" in ${show(i)}`);
  });

  const shape = (v: unknown): string => (Array.isArray(v) ? "a list" : v === null ? "null" : typeof v);
  const shapes = new Set(list.map((c) => shape(c.output)));
  const other = answers.findIndex((r) => !shapes.has(shape(r.value ?? null)));
  if (other >= 0) problems.push(`The agent used to get ${[...shapes].join(" or ")} from this tool. Now it gets ${shape(answers[other]!.value ?? null)}: ${show(other)}. Keep the form of the answer.`);

  // Where the old tool gave its own, specific answer, the new one must still contain it.
  // It is specific when no other input got it, both as recorded and with the input's own words taken out.
  const raw = list.map((c) => JSON.stringify(c.output));
  const old = list.map((c) => removeEcho(c.output, c.input as ToolInput));
  list.forEach((c, i) => {
    if ([raw, old].some((all) => all.filter((o) => o === all[i]).length > 1)) return;
    if (list.some((other, j) => j !== i && sameButEcho(c, other))) return;
    const now = new Set(wordsOf(JSON.stringify(answers[i]!.value ?? null)));
    // Sentry replaces personal data with a mark such as [email] or [Filtered].
    if (wordsOf(leaves(c.output).join(" ").replace(/\[\w+\]/g, " ")).some((w) => !now.has(w))) problems.push(`The old answer was specific and is lost: ${show(i)}, before ${JSON.stringify(c.output).slice(0, 200)}`);
  });
  return { problems: problems.slice(0, 6), misses: missed.map((i) => JSON.stringify(inputs[i])), suspicious: suspicious.map((i) => JSON.stringify(inputs[i])), inputs: inputs.length };
}
