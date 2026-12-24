// Runs the repair step alone, without an agent and without Sentry. It shows which model is good enough, and if lessons help.
// Use a hidden set only after its one run of the full loop.
// Usage: npx tsx scripts/tryRepair.ts <model-id> [set.json] [memory.json]
import "dotenv/config";
import fs from "node:fs";
import { generateText } from "ai";
import { findFlatTools, type Call } from "../src/loop/flatline.js";
import { loadMemory } from "../src/loop/memory.js";
import { repairByVote } from "../src/loop/repair.js";
import { LoopTool, runTool } from "../src/loop/tools.js";
import { getModel } from "../src/models.js";

const { model, modelId } = getModel("gemini", process.argv[2], 60_000);
const tools = LoopTool.array().parse(JSON.parse(fs.readFileSync(process.argv[3] ?? "data/loop/dev.json", "utf8")));
let next = 0;
// The free tier allows 15 requests a minute.
const slot = async (): Promise<void> => {
  const at = Math.max(Date.now(), next);
  next = at + 4300;
  await new Promise((r) => setTimeout(r, at - Date.now()));
};
const lessons = process.argv[4] ? loadMemory(process.argv[4]).lessons : [];
await Promise.all(
  tools.filter((t) => t.kind !== "hidden_wrong").map(async (t, n) => {
    await new Promise((r) => setTimeout(r, n * 1000));
    const all = t.questions.map((q) => q.input);
    const out = await runTool(t.broken, all.slice(0, 12), t.data);
    const calls: Call[] = out.map((r, i) => ({ tool: t.name, input: all[i], output: r.value ?? null, timestamp: String(i).padStart(3, "0") }));
    const started = Date.now();
    try {
      const fix = await repairByVote({ name: t.name, description: t.description, parameters: t.parameters, data: t.data, source: t.broken }, findFlatTools(calls)[0]!, calls, lessons, async (prompt) => {
        await slot();
        const res = await generateText({ model, prompt, maxRetries: 2 });
        return { text: res.text, tokens: res.totalUsage.totalTokens ?? 0 };
      });
      const right = fix.code ? (await runTool(fix.code, all, t.data)).filter((r, i) => JSON.stringify(r.value ?? null).toLowerCase().includes(t.questions[i]!.expect.toLowerCase())).length : null;
      console.log(JSON.stringify({ modelId, lessons: lessons.length, tool: t.name, kind: t.kind, outcome: fix.outcome, right, tokens: fix.tokens, seconds: Math.round((Date.now() - started) / 1000), vote: fix.vote, attempts: fix.attempts.map((a) => a.problems[0]?.slice(0, 300) ?? "passed") }));
    } catch (err) {
      console.log(JSON.stringify({ modelId, tool: t.name, error: String(err).slice(0, 300) }));
    }
  }),
);
