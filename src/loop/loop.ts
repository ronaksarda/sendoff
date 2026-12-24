import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { generateText, stepCountIs, tool as defineTool } from "ai";
import { z } from "zod";
import type { ModelSpec } from "../models.js";
import { reportAgentIssue, Sentry } from "../sentry.js";
import { answerLevels, findFlatTools, rowsToCalls, type Call, type FlatResult } from "./flatline.js";
import { judge } from "./gates.js";
import { hashSource, loadMemory, saveMemory } from "./memory.js";
import { repairByVote, type Propose, type Repair, type VotedRepair } from "./repair.js";
import { LoopTool, runTool, type ToolInput } from "./tools.js";

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** The free tier allows 15 requests a minute. This hands out one slot at a time. */
function limiter(perMinute: number): (slots?: number) => Promise<void> {
  let next = 0;
  return async (slots = 1) => {
    const at = Math.max(Date.now(), next);
    next = at + (slots * 60_000) / perMinute;
    await sleep(at - Date.now());
  };
}

interface Phase {
  calls: number;
  readFromSentry: number;
  flat: FlatResult | null;
  /** Replies that contain the known answer. For scoring only. */
  correct: number;
  tokens: number;
  ms: number;
  traceIds: string[];
  /** Which answer each call got, as read from Sentry. */
  levels: number[];
}

export interface ToolRecord {
  tool: string;
  kind: LoopTool["kind"];
  realCause: string;
  before: Phase;
  decision: "not_flagged" | "remembered_by_design" | "by_design" | "gave_up" | "repaired" | "rolled_back";
  repair: (Omit<Repair, "code"> & { vote?: VotedRepair["vote"] }) | null;
  healTraceId: string | null;
  after: Phase | null;
  /** The judge's view of the new calls. */
  newTraffic?: { problems: string[]; misses: number };
  /** The repaired tool against the 24 known inputs. For scoring only. */
  toolCorrect: { before: number; after: number | null };
  oldCode: string;
  newCode: string | null;
}

export interface LoopReport {
  runId: string;
  set: string;
  startedAt: string;
  agentModel: string;
  repairModel: string;
  usedMemory: boolean;
  tools: ToolRecord[];
}

const contains = (text: string, expect: string): boolean => text.toLowerCase().includes(expect.toLowerCase());

/** Splits "1. ... 2. ... 3. ..." into its answers, so that an answer counts only at its own question. */
export function splitReply(reply: string, count: number): string[] {
  const parts = reply.split(/^\W{0,4}(?=\d[.):])/m).filter((p) => /^\d[.):]/.test(p));
  return Array.from({ length: count }, (_, i) => parts.find((p) => p.startsWith(String(i + 1))) ?? (parts.length === 0 ? reply : ""));
}

export async function runLoop(opts: { file: string; target: string; agent: ModelSpec; healer: ModelSpec; memoryFile: string | null; outFile: string }): Promise<LoopReport> {
  if (Number(process.versions.node.split(".")[0]) < 25) throw new Error("The loop needs Node 25 or later, because it runs model-written code without network access.");
  const tools = LoopTool.array().parse(JSON.parse(fs.readFileSync(opts.file, "utf8")));
  const runId = Date.now().toString(36);
  const agentSlot = limiter(13);
  const healSlot = limiter(12);
  const memory = opts.memoryFile ? loadMemory(opts.memoryFile) : { lessons: [], byDesign: {} };
  const report: LoopReport = { runId, set: path.basename(opts.file, ".json"), startedAt: new Date().toISOString(), agentModel: opts.agent.modelId, repairModel: opts.healer.modelId, usedMemory: opts.memoryFile !== null, tools: [] };

  /** One agent answers three customers in one message. Every tool call becomes a span in Sentry. */
  const runAgent = async (t: LoopTool, code: string, version: string, questions: LoopTool["questions"]): Promise<Phase> => {
    const history: ToolInput[] = [];
    const phase: Phase = { calls: 0, readFromSentry: 0, flat: null, correct: 0, tokens: 0, ms: 0, traceIds: [], levels: [] };
    const groups = Array.from({ length: Math.ceil(questions.length / 3) }, (_, i) => questions.slice(i * 3, i * 3 + 3));
    await Promise.all(
      groups.map(async (group, n) => {
        await agentSlot(2);
        const started = Date.now();
        await Sentry.withIsolationScope(async (scope) => {
          scope.setAttributes({ "loop.run": runId, "loop.tool": t.name, "loop.version": version });
          scope.setTag("loop.version", version);
          Sentry.setConversationId(`loop_${runId}_${t.name}_${version}_${n}`);
          await Sentry.startSpan({ name: `sendoff.loop.agent ${t.name} ${version}`, op: "agent.run", forceTransaction: true }, async (span) => {
            phase.traceIds.push(span.spanContext().traceId);
            const res = await generateText({
              model: opts.agent.model,
              maxRetries: 5,
              stopWhen: stepCountIs(4),
              system: `You are a service desk agent. This message has ${group.length} questions. The tool handles one question at a time, so make ${group.length} separate calls, one for each question, all in the same step. Then answer as a numbered list, one short line for each question. Use only what the tool returned. If the tool did not give the answer, write that you do not know.`,
              prompt: group.map((q, i) => `${i + 1}. ${q.ask}`).join("\n"),
              tools: {
                [t.name]: defineTool({
                  description: t.description,
                  inputSchema: z.object(Object.fromEntries(Object.entries(t.parameters).map(([k, d]) => [k, z.string().describe(d)]))),
                  execute: async (input) => {
                    const upTo = history.push(input as ToolInput);
                    phase.calls++;
                    const result = (await runTool(code, history.slice(0, upTo), t.data)).at(-1)!;
                    if (result.error) throw new Error(result.error);
                    return result.value ?? null;
                  },
                }),
              },
              experimental_telemetry: { isEnabled: true, functionId: "loop-agent" },
            });
            const lines = splitReply(res.text, group.length);
            const good = group.filter((q, i) => contains(lines[i]!, q.expect)).length;
            phase.correct += good;
            phase.tokens += res.totalUsage.totalTokens ?? 0;
          });
        });
        phase.ms += Date.now() - started;
      }),
    );
    return phase;
  };

  /** Reads the calls back from Sentry. The loop decides on these, and not on what it saw locally. */
  const log = (step: string, info: object): void => console.log(JSON.stringify({ at: new Date().toISOString().slice(11, 19), step, ...info }));
  const readCalls = async (t: LoopTool, version: string, expected: number): Promise<Call[]> => {
    const fields = ["timestamp", "gen_ai.tool.name", "gen_ai.tool.call.arguments", "gen_ai.tool.call.result"].flatMap((f) => ["-F", f]);
    let calls: Call[] = [];
    for (const wait of [15, 15, 20, 30, 40, 60]) {
      await sleep(wait * 1000);
      const { stdout } = await promisify(execFile)("sentry", ["explore", opts.target, "--dataset", "spans", "--period", "1h", "--json", ...fields, "-q", `gen_ai.tool.name:"${t.name}" gen_ai.conversation.id:"loop_${runId}_${t.name}_${version}_*"`, "--sort", "-timestamp", "--limit", "100"], { maxBuffer: 2 ** 26 });
      calls = rowsToCalls((JSON.parse(stdout) as { data?: unknown[] }).data ?? []);
      if (calls.length >= expected) break;
    }
    return calls;
  };

  const observe = async (t: LoopTool, code: string, version: string, questions: LoopTool["questions"]): Promise<{ phase: Phase; calls: Call[] }> => {
    const phase = await runAgent(t, code, version, questions);
    await Sentry.flush(5000);
    const calls = await readCalls(t, version, phase.calls);
    phase.readFromSentry = calls.length;
    phase.levels = answerLevels(calls);
    log("read", { tool: t.name, version, read: calls.length, made: phase.calls });
    phase.flat = calls.length > 0 ? findFlatTools(calls)[0]! : null;
    return { phase, calls };
  };
  const score = async (code: string, t: LoopTool): Promise<number> =>
    (await runTool(code, t.questions.map((q) => q.input), t.data)).filter((r, i) => contains(JSON.stringify(r.value ?? null), t.questions[i]!.expect)).length;

  const propose: Propose = async (prompt) => {
    await healSlot();
    const res = await generateText({ model: opts.healer.model, maxRetries: 5, prompt, experimental_telemetry: { isEnabled: true, functionId: "loop-healer" } });
    log("proposal", { tokens: res.totalUsage.totalTokens });
    return { text: res.text, tokens: res.totalUsage.totalTokens ?? 0 };
  };

  const seen = await Promise.all(tools.map((t) => observe(t, t.broken, "v1", t.questions.slice(0, 12))));

  // One tool after the other, so that a lesson can help with the next tool.
  for (const [i, t] of tools.entries()) {
    const { phase, calls } = seen[i]!;
    const record: ToolRecord = { tool: t.name, kind: t.kind, realCause: t.cause, before: phase, decision: "not_flagged", repair: null, healTraceId: null, after: null, toolCorrect: { before: await score(t.broken, t), after: null }, oldCode: t.broken, newCode: null };
    report.tools.push(record);
    const known = memory.byDesign[hashSource(t.broken)];
    if (known) record.decision = "remembered_by_design";
    else if (phase.flat?.flat) {
      await Sentry.withIsolationScope(async (scope) => {
        scope.setAttributes({ "loop.run": runId, "loop.tool": t.name });
        Sentry.setConversationId(`loop_${runId}_${t.name}_heal`);
        await Sentry.startSpan({ name: `sendoff.loop.heal ${t.name}`, op: "agent.run", forceTransaction: true }, async (root) => {
          record.healTraceId = root.spanContext().traceId;
          reportAgentIssue({ code: "tool.flat", level: "error", message: "A tool gives the same answer to different inputs", context: { tool: t.name, inputs: phase.flat!.inputs, sameAnswer: phase.flat!.sameAnswer, loopRun: runId } });
          const visible = { name: t.name, description: t.description, parameters: t.parameters, data: t.data, source: t.broken };
          const { code, ...fix } = await repairByVote(visible, phase.flat!, calls, memory.lessons, propose);
          record.repair = fix;
          record.decision = fix.outcome;
          log("judged", { tool: t.name, outcome: fix.outcome, problems: fix.attempts.map((a) => a.problems[0] ?? "passed") });
          if (fix.outcome === "by_design") memory.byDesign[hashSource(t.broken)] = { tool: t.name, reason: fix.cause };
          if (code) {
            record.newCode = code;
            record.toolCorrect.after = await score(code, t);
            // New traffic decides. The code and its lesson count only when the traces agree.
            const next = await observe(t, code, "v2", t.questions.slice(12));
            record.after = next.phase;
            // The same rules as before, on inputs that did not exist when the code was written.
            const proof = await judge(code, next.calls, t.data);
            record.newTraffic = { problems: proof.problems, misses: proof.misses.length };
            if (next.phase.flat?.flat || next.phase.readFromSentry < 8 || proof.problems.length > 0) record.decision = "rolled_back";
            else if (fix.lesson) memory.lessons.push({ tool: t.name, cause: fix.cause, lesson: fix.lesson });
          }
          if (["gave_up", "rolled_back"].includes(record.decision)) reportAgentIssue({ code: "heal.failed", level: "error", message: "No repair was confirmed", context: { tool: t.name, loopRun: runId } });
          root.setAttributes({ "loop.decision": record.decision, "loop.attempts": fix.attempts.length, "loop.cause": fix.cause });
        });
      });
    }
    log("decided", { tool: t.name, decision: record.decision, attempts: record.repair?.attempts.length ?? 0 });
    if (opts.memoryFile) saveMemory(opts.memoryFile, memory);
    fs.mkdirSync(path.dirname(opts.outFile), { recursive: true });
    fs.writeFileSync(opts.outFile, `${JSON.stringify(report, null, 1)}\n`);
  }
  await Sentry.flush(5000);
  return report;
}
