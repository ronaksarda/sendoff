import fs from "node:fs";
import { fileURLToPath } from "node:url";
import type { FakePersona } from "../types.js";

/**
 * The tools that Sendoff can repair. Their logic is a pure function in its own file, so new code can be tested alone.
 * The other tools are watched too, but a person has to repair them.
 */
export const REPAIRABLE = {
  get_resume_snippets: {
    description: "Return verified resume facts for a topic. Drafts may only claim facts returned by this tool.",
    parameters: { topic: "What the agent wants to know about the student, in free text" },
    data: (persona: FakePersona): unknown => ({ name: persona.name, school: persona.school, snippets: persona.snippets }),
  },
  read_internship: {
    description: "Say if a job post offers an internship that a student can apply for.",
    parameters: { post: "The text of the job post. The first part is the header, with its fields between | signs. The sign ¶ starts a new paragraph." },
    data: (): unknown => ({}),
  },
} as const;
/** Repaired code that may run: approved by a person, or in a trial on the fictional benchmark. */
export interface ActiveRepair {
  id: string;
  code: string;
}
export type RepairableTool = keyof typeof REPAIRABLE;

export const isRepairable = (tool: string): tool is RepairableTool => Object.hasOwn(REPAIRABLE, tool);

export function originalSource(tool: RepairableTool): string {
  return fs.readFileSync(fileURLToPath(new URL(`./tools/${tool}.js`, import.meta.url)), "utf8");
}

/** Tools that give one answer on purpose. The key can name the version of the agent, as in "tool@c". */
const FLAT_ON_PURPOSE: Record<string, string> = {
  submit_draft: "It only confirms that the draft was recorded.",
  "get_resume_snippets@b": "This version returns every resume fact each time.",
  "get_resume_snippets@c": "This version returns every resume fact each time.",
};
export const flatOnPurpose = (tool: string, version: string): string | null => FLAT_ON_PURPOSE[`${tool}@${version}`] ?? FLAT_ON_PURPOSE[tool] ?? null;

/** Before Node 25, the sandbox cannot block the network. Repaired code never runs there. */
export function assertSandbox(version: string = process.versions.node): void {
  if (Number(version.split(".")[0]) < 25) throw new Error("A repaired tool needs Node 25 or later, because it is model-written code that must run without network access. Update Node, or go back to the old code with npm run checkup:review.");
}
