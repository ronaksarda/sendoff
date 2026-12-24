// Exports the calls of the broken resume tool from before the fix, for the "Run it on my broken agent" button.
// Only this tool: its inputs were already public in results/heal/cases.json, and other tools can hold text that visitors pasted.
// Usage: node scripts/exportFlatlineCalls.mjs
import console from "node:console";
import fs from "node:fs";
import { fetchRows, findFlatTools, rowsToCalls } from "../skills/flatline/flatline.mjs";

const rows = await fetchRows("dev-sentry-e6/sendoff", "2026-12-10T00:00:00Z..2026-12-22T00:00:00Z", ["get_resume_snippets"]);
const calls = rowsToCalls(rows);
if (calls.length === 0) throw new Error("Sentry returned no calls. The old file was kept.");
fs.writeFileSync("results/evidence/flatline-calls.json", `[\n${calls.map((c) => JSON.stringify(c)).join(",\n")}\n]\n`);
console.log(findFlatTools(calls).map((t) => `${t.tool}: ${t.sameAnswer} of ${t.inputs}, ${t.calls} calls`).join("\n"));
