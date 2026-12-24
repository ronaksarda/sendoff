import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { answerKey } from "../loop/flatline.js";
import { Sentry } from "../sentry.js";
import type { Mode } from "../types.js";

const KEY_FILE = path.resolve("data/live/pulse.key");
let liveKey: string | undefined;

/** Live marks use a secret key that stays on this computer, so nobody can guess a resume topic and compare its mark. */
function keyFor(mode: Mode): string {
  if (mode === "benchmark") return "benchmark";
  if (!liveKey) {
    if (!fs.existsSync(KEY_FILE)) {
      fs.mkdirSync(path.dirname(KEY_FILE), { recursive: true });
      fs.writeFileSync(KEY_FILE, crypto.randomBytes(32).toString("hex"), { mode: 0o600 });
    }
    liveKey = fs.readFileSync(KEY_FILE, "utf8").trim();
  }
  return liveKey;
}

export interface Pulse {
  "pulse.tool": string;
  "pulse.in": string;
  "pulse.out": string;
}

/**
 * Two short marks for one tool call. Equal answers give equal marks, and the text cannot be read back.
 * That is enough to see a tool that gives everybody the same answer, and Sentry never gets the resume.
 */
export function pulseOf(tool: string, input: unknown, output: unknown, key: string): Pulse {
  const mark = (text: string): string => crypto.createHmac("sha256", key).update(text).digest("hex").slice(0, 12);
  return {
    "pulse.tool": tool,
    "pulse.in": mark(JSON.stringify(input ?? null).toLowerCase()),
    "pulse.out": mark(answerKey({ tool, input, output, timestamp: "" })),
  };
}

type Executable = { execute?: ((input: never, options: never) => unknown) | undefined };

/** Adds a pulse to every call of every tool. A problem with the pulse never breaks the tool. */
export function withPulse<T extends Record<string, Executable>>(tools: T, mode: Mode, version: string): T {
  return Object.fromEntries(
    Object.entries(tools).map(([name, tool]) => {
      const execute = tool.execute;
      if (!execute) return [name, tool];
      return [
        name,
        {
          ...tool,
          execute: async (input: never, options: never) => {
            const output = await execute(input, options);
            try {
              Sentry.startSpan({ name: `sendoff.pulse ${name}`, op: "agent.pulse", attributes: { ...pulseOf(name, input, output, keyFor(mode)), "pulse.version": version } }, () => undefined);
            } catch (err) {
              Sentry.captureException(err);
            }
            return output;
          },
        },
      ];
    }),
  ) as T;
}
