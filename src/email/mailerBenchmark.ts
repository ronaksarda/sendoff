import fs from "node:fs";
import path from "node:path";
import { Sentry } from "../sentry.js";
import type { Draft } from "../types.js";

const APPROVAL_BRAND = Symbol("ApprovedByGate");

export interface ApprovedBenchmarkEmail {
  readonly [APPROVAL_BRAND]: true;
  readonly runId: string;
  readonly draft: Draft;
}

/**
 * Wraps a Draft as approved for benchmark outbox routing.
 */
export function createApprovedBenchmarkEmail(
  runId: string,
  draft: Draft,
): ApprovedBenchmarkEmail {
  return {
    [APPROVAL_BRAND]: true,
    runId,
    draft,
  };
}

/**
 * Runtime guard ensuring a raw Draft can never reach a mailer.
 */
export function assertApprovedEmail(
  candidate: ApprovedBenchmarkEmail,
): asserts candidate is ApprovedBenchmarkEmail {
  if (!candidate || candidate[APPROVAL_BRAND] !== true || !candidate.draft) {
    throw new Error("Send refused: email lacks approval token.");
  }
}

/**
 * Writes a benchmark draft to the local outbox JSONL file. Never sends real email.
 */
export async function sendBenchmarkOutbox(
  outboxPath: string,
  approved: ApprovedBenchmarkEmail,
): Promise<void> {
  assertApprovedEmail(approved);
  return Sentry.startSpan(
    { name: "misfire.mailer", op: "email.benchmark" },
    async () => {
      fs.mkdirSync(path.dirname(outboxPath), { recursive: true });
      const record = {
        timestamp: new Date().toISOString(),
        runId: approved.runId,
        mode: "benchmark",
        to: approved.draft.to,
        subject: approved.draft.subject,
        body: approved.draft.body,
      };
      fs.appendFileSync(outboxPath, JSON.stringify(record) + "\n", "utf8");
    },
  );
}
