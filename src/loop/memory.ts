import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface Memory {
  /** Learned from repairs that new traffic confirmed. */
  lessons: Array<{ tool: string; cause: string; lesson: string }>;
  /** Tools that are flat on purpose, by a hash of their source. New source means a new look. */
  byDesign: Record<string, { tool: string; reason: string }>;
}

export const hashSource = (source: string): string => crypto.createHash("sha256").update(source).digest("hex").slice(0, 16);

export function loadMemory(file: string): Memory {
  if (!fs.existsSync(file)) return { lessons: [], byDesign: {} };
  return JSON.parse(fs.readFileSync(file, "utf8")) as Memory;
}

export function saveMemory(file: string, memory: Memory): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(memory, null, 2)}\n`);
}
