// Prints the result of loop runs. Usage: npx tsx scripts/loopSummary.ts results/loop/dev.json [more.json]
import fs from "node:fs";
import { scoreLoop } from "../src/bench/loopHtml.js";
import type { LoopReport } from "../src/loop/loop.js";

const tools = process.argv.slice(2).flatMap((f) => (JSON.parse(fs.readFileSync(f, "utf8")) as LoopReport).tools);
for (const t of tools) {
  console.log(`${t.tool} (${t.kind}): ${t.decision}. Agent ${t.before.correct} -> ${t.after?.correct ?? "-"} of 12. Tool ${t.toolCorrect.before} -> ${t.toolCorrect.after ?? "-"} of 24. Healer tokens ${t.repair?.tokens ?? 0}. New calls without a match: ${t.newTraffic?.misses ?? "-"}`);
}
console.log(JSON.stringify(scoreLoop(tools), null, 1));
