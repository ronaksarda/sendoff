import { z } from "zod";
import { runSandboxed } from "../heal/heal.js";

export const LoopTool = z.object({
  name: z.string().regex(/^[a-z][a-z_]+$/),
  description: z.string().min(20),
  parameters: z.record(z.string(), z.string()),
  data: z.unknown(),
  broken: z.string().includes("function run("),
  reference: z.string().includes("function run("),
  kind: z.enum(["flat", "by_design", "hidden_wrong"]),
  cause: z.string(),
  questions: z.array(z.object({ ask: z.string(), input: z.record(z.string(), z.string()), expect: z.string().min(1) })).length(24),
});
export type LoopTool = z.infer<typeof LoopTool>;
export type ToolInput = Record<string, string>;
export interface ToolResult {
  value?: unknown;
  error?: string;
}

/** Runs `run(input, data)` for each input, in order and in one sandboxed process, so that a bug in a cache shows up. */
export function runTool(code: string, inputs: ToolInput[], data: unknown): Promise<ToolResult[]> {
  // The sandbox calls lookupResume(topic, snippets). This maps it to the general form.
  return runSandboxed(`${code}\nfunction lookupResume(input, data) { return run(input, data); }`, inputs as never, data as never);
}
