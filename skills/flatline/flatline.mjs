#!/usr/bin/env node
// Finds agent tools that give the same answer to many different questions, from Sentry traces alone.
// Usage: node flatline.mjs <org/project> [--period 14d | --period 2026-12-01..2026-12-21] [--min-inputs 8] [--share 0.9] [--ignore tool,tool] [--json]
//        node flatline.mjs --file rows.json
// Needs the Sentry CLI, logged in: https://cli.sentry.dev
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";

// --- core: no Node code between these two marks, because the demo page runs this part in the browser ---
// The AI SDK integrations and Sentry's manual instrumentation docs use different names.
const INPUT = ["gen_ai.tool.call.arguments", "gen_ai.tool.input"];
const OUTPUT = ["gen_ai.tool.call.result", "gen_ai.tool.output"];

const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};
const pick = (row, keys) => keys.map((k) => row[k]).find((v) => v !== null && v !== undefined && v !== "");

/** Sentry rows, or plain { tool, input, output } records, to calls. Rows with no recorded input or output are skipped. */
export function rowsToCalls(rows) {
  return rows.flatMap((row) => {
    if (!row || typeof row !== "object") return [];
    // In a plain record an empty answer is an answer. In a Sentry row it means that nothing was recorded.
    const plain = typeof row.tool === "string";
    const tool = plain ? row.tool : row["gen_ai.tool.name"];
    const input = plain ? row.input : pick(row, INPUT);
    let output = plain ? row.output : pick(row, OUTPUT);
    if (typeof tool !== "string" || input === undefined || output === undefined) return [];
    output = parse(output);
    // The Vercel AI SDK wraps the real output together with a copy of the input.
    if (output && typeof output === "object" && "toolCallId" in output && "output" in output) output = output.output;
    return [{ tool, input: parse(input), output, timestamp: row.timestamp ?? "" }];
  });
}

const strings = (v) =>
  typeof v === "string" ? [v] : v && typeof v === "object" ? Object.values(v).flatMap(strings) : [];

/** Two answers count as the same after removing echoed input, ids and timestamps. */
export function answerKey({ input, output }) {
  let text = JSON.stringify(output) ?? "";
  for (const s of strings(input).filter((x) => x.length > 2).sort((a, b) => b.length - a.length)) {
    text = text.split(JSON.stringify(s).slice(1, -1)).join("<input>");
  }
  return text
    .replace(/\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/gi, "<id>")
    .replace(/\b(?:call|toolu|run|req)_[\w-]+/g, "<id>")
    .replace(/\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:?\d\d)?/g, "<time>")
    // Unix time in seconds or milliseconds, from 2020 to 2033. A longer or shorter number stays an answer.
    .replace(/\b1[6-9]\d{8}(?:\d{3})?\b/g, "<time>");
}

/**
 * For each tool: how many different inputs got the most common answer?
 * A tool is flat when that share is high. `firstFlagged` is the call at which the check would first have fired.
 */
export function findFlatTools(calls, { minInputs = 8, share = 0.9 } = {}) {
  const byTool = new Map();
  for (const call of [...calls].sort((a, b) => (a.timestamp < b.timestamp ? -1 : 1))) {
    byTool.set(call.tool, [...(byTool.get(call.tool) ?? []), call]);
  }
  return [...byTool]
    .map(([tool, list]) => {
      const answerOf = new Map(); // input -> latest answer
      const count = new Map(); // answer -> number of inputs
      let firstFlagged = null;
      list.forEach((call, i) => {
        const input = JSON.stringify(call.input).toLowerCase();
        const answer = answerKey(call);
        const old = answerOf.get(input);
        if (old !== undefined) count.set(old, count.get(old) - 1);
        answerOf.set(input, answer);
        count.set(answer, (count.get(answer) ?? 0) + 1);
        if (!firstFlagged && answerOf.size >= minInputs && Math.max(...count.values()) / answerOf.size >= share) {
          firstFlagged = { call: i + 1, timestamp: call.timestamp };
        }
      });
      const [answer, sameAnswer] = [...count].sort((a, b) => b[1] - a[1])[0];
      const inputs = answerOf.size;
      return {
        tool,
        calls: list.length,
        inputs,
        sameAnswer,
        share: sameAnswer / inputs,
        flat: inputs >= minInputs && sameAnswer / inputs >= share,
        firstFlagged,
        answer,
        examples: [...answerOf].filter(([, a]) => a === answer).slice(0, 3).map(([i]) => i),
      };
    })
    .sort((a, b) => Number(b.flat) - Number(a.flat) || b.share * b.inputs - a.share * a.inputs);
}

// --- end of core ---

export async function fetchRows(target, period, tools) {
  const run = async (args) => {
    const { stdout } = await promisify(execFile)(
      "sentry",
      ["explore", target, "--dataset", "spans", "--period", period, "--json", ...args],
      { maxBuffer: 2 ** 28 },
    );
    return JSON.parse(stdout).data ?? [];
  };
  const names = tools?.map((t) => ({ "gen_ai.tool.name": t })) ?? await run(["-F", "gen_ai.tool.name", "-F", "count()", "-q", "has:gen_ai.tool.name", "--sort", "-count()", "--limit", "100"]);
  const fields = ["timestamp", "gen_ai.tool.name", ...INPUT, ...OUTPUT].flatMap((f) => ["-F", f]);
  const lists = await Promise.all(
    names
      .map((n) => n["gen_ai.tool.name"])
      .filter(Boolean)
      // shortcut: newest 1000 calls per tool, page with --cursor if a busy tool needs more history
      .map((n) => run([...fields, "-q", `gen_ai.tool.name:"${n}"`, "--sort", "-timestamp", "--limit", "1000"])),
  );
  return lists.flat();
}

async function main() {
  const { values: o, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      period: { type: "string", default: "14d" },
      "min-inputs": { type: "string", default: "8" },
      share: { type: "string", default: "0.9" },
      ignore: { type: "string", default: "" },
      file: { type: "string" },
      json: { type: "boolean", default: false },
    },
  });
  const [minInputs, share] = [Number(o["min-inputs"]), Number(o.share)];
  if ((!positionals[0] && !o.file) || !(minInputs >= 2) || !(share > 0 && share <= 1)) {
    console.error("Usage: flatline.mjs <org/project> [--period 14d] [--min-inputs 8] [--share 0.9] [--ignore a,b] [--json]");
    process.exit(2);
  }
  const rows = o.file ? parse(readFileSync(o.file, "utf8")) : await fetchRows(positionals[0], o.period);
  const calls = rowsToCalls(Array.isArray(rows) ? rows : (rows.data ?? []));
  if (calls.length === 0) {
    console.error("No tool calls with recorded input and output. Turn on input and output recording for AI spans.");
    process.exit(2);
  }
  const ignored = new Set(o.ignore.split(",").map((s) => s.trim()));
  const tools = findFlatTools(calls, { minInputs, share }).filter((t) => !ignored.has(t.tool));
  if (o.json) console.log(JSON.stringify(tools, null, 2));
  else {
    for (const t of tools) {
      console.log(`${t.flat ? "FLAT" : "ok  "}  ${t.tool}: ${t.sameAnswer} of ${t.inputs} different inputs got the same answer`);
      if (!t.flat) {
        if (t.firstFlagged) console.log(`      it was flat earlier: first at call ${t.firstFlagged.call}, ${t.firstFlagged.timestamp}`);
        continue;
      }
      console.log(`      answer:  ${t.answer.slice(0, 160)}`);
      t.examples.forEach((e) => console.log(`      input:   ${e.slice(0, 110)}`));
      if (t.firstFlagged) console.log(`      this check would have fired at call ${t.firstFlagged.call}, ${t.firstFlagged.timestamp}`);
    }
    console.log("\nA flat tool is a question, not a verdict. A tool that only confirms, such as submit, or that always returns its whole small list, is flat by design. Use --ignore for it.");
  }
  process.exitCode = tools.some((t) => t.flat) ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err.code === "ENOENT" ? "Sentry CLI not found. Install it from https://cli.sentry.dev" : String(err.stderr || err.message).slice(0, 500));
    process.exit(2);
  });
}
