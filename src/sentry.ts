import * as Sentry from "@sentry/node";
import type { Hazard, Mode, Variant } from "./types.js";

export interface SendoffSentryOptions {
  dsn: string | undefined;
  environment: Mode;
  tracesSampleRate: number;
  enableLogs: boolean;
  ignoreSpans: string[];
  beforeSend?: (event: Sentry.ErrorEvent) => Sentry.ErrorEvent | null;
  dataCollection: {
    genAI: {
      inputs: boolean;
      outputs: boolean;
    };
    urlQueryParams?: false;
    httpHeaders?: { request: false; response: false };
    httpBodies?: [];
  };
}

export interface RunTraceMeta {
  runId: string;
  mode: Mode;
  variant: Variant;
  model: string;
  hazard: Hazard;
  postingId: string;
  repeat: number;
  userId?: string;
}

/**
 * Builds Sentry.init options with GenAI privacy enforced by mode.
 */
export function buildSentryOptions(
  mode: Mode,
  dsn: string | undefined,
  nodeEnv: string | undefined = process.env.NODE_ENV,
): SendoffSentryOptions {
  const recordGenAI = mode === "benchmark";
  return {
    dsn,
    environment: mode,
    // Always sample 100% in benchmark/gauntlet mode so public demo trace links never 404 on Vercel.
    tracesSampleRate: mode === "benchmark" ? 1.0 : nodeEnv === "production" ? 0.1 : 1.0,
    enableLogs: true,
    ignoreSpans: ["GET /favicon.ico", "/favicon.ico"],
    beforeSend(event) {
      if (typeof event.tags?.["issue.code"] === "string") {
        if (event.threads) {
          delete event.threads;
        }
        if (
          event.message &&
          event.exception?.values?.every((v) => v.mechanism?.synthetic)
        ) {
          delete event.exception;
        }
      }
      return event;
    },
    dataCollection: {
      genAI: {
        inputs: recordGenAI,
        outputs: recordGenAI,
      },
      // The approval page shows messages such as "Sent to jobs@..." through its address, so live mode keeps addresses and headers out.
      ...(recordGenAI ? {} : { urlQueryParams: false as const, httpHeaders: { request: false as const, response: false as const }, httpBodies: [] as [] }),
    },
  };
}

/**
 * Initializes Sentry before any AI SDK code runs.
 */
export function initSentry(
  mode: Mode,
  dsn: string | undefined = process.env.SENTRY_DSN,
): void {
  if (!dsn) {
    return;
  }
  Sentry.init(buildSentryOptions(mode, dsn));
}

export type AgentIssueCode =
  | "gate.blocked"
  | "contact.empty"
  | "contact.verify_failed"
  | "contact.domain_mismatch"
  | "email.invalid_syntax"
  | "email.no_mx"
  | "email.mx_lookup_failed"
  | "reflector.quality_regression"
  | "trust.high_risk_posting"
  | "rate_limit.429"
  | "send.daily_cap"
  | "outcome.mistake"
  | "pipeline.unhandled"
  | "agent.loop_aborted"
  | "llm.model_fallback"
  | "resume.topic_miss"
  | "claim.unsupported"
  | "tool.flat"
  | "heal.failed";

export interface ReportAgentIssueParams {
  code: AgentIssueCode;
  level: "error" | "warning";
  message: string;
  context?: Record<string, unknown>;
  err?: unknown;
}

const DEFAULT_SENTRY_ORG_URL = "https://dev-sentry-e6.sentry.io";
const recordedIssueCounts = new Map<AgentIssueCode, number>();

export function getRecordedIssueCounts(): Array<{ code: AgentIssueCode; count: number }> {
  return [...recordedIssueCounts.entries()]
    .map(([code, count]) => ({ code, count }))
    .sort((a, b) => b.count - a.count);
}

export function clearRecordedIssueCounts(): void {
  recordedIssueCounts.clear();
}

/**
 * Reports an agent error or operational warning with a low-cardinality
 * fingerprint and structured context so Sentry Issues group cleanly.
 */
export function reportAgentIssue(params: ReportAgentIssueParams): void {
  recordedIssueCounts.set(params.code, (recordedIssueCounts.get(params.code) ?? 0) + 1);
  const fingerprint = ["sendoff", params.code];
  const tags = { "issue.code": params.code };
  if (params.err !== undefined) {
    Sentry.captureException(params.err, {
      level: params.level,
      fingerprint,
      tags,
      extra: {
        message: params.message,
        ...(params.context ?? {}),
      },
    });
    return;
  }
  Sentry.captureMessage(`[${params.code}] ${params.message}`, {
    level: params.level,
    fingerprint,
    tags,
    extra: params.context ?? {},
  });
}

/**
 * Builds a clickable Sentry trace URL from SENTRY_ORG_URL or default org URL.
 */
export function buildSentryTraceUrl(
  traceId: string,
  orgUrl: string | undefined = process.env.SENTRY_ORG_URL,
): string {
  const base = (orgUrl || DEFAULT_SENTRY_ORG_URL).replace(/\/+$/, "");
  return `${base}/explore/traces/trace/${traceId}`;
}

/**
 * Runs a single application attempt inside an isolated Sentry scope with
 * conversation ID and run tags, wrapped in a sendoff.run span.
 */
export async function withRunTrace<T>(
  meta: RunTraceMeta,
  fn: () => Promise<T>,
): Promise<T> {
  return Sentry.withIsolationScope(async (scope) => {
    scope.setTag("mode", meta.mode);
    scope.setTag("variant", meta.variant);
    scope.setTag("model", meta.model);
    scope.setTag("hazard", meta.hazard);
    scope.setTag("posting_id", meta.postingId);
    scope.setTag("run_id", meta.runId);
    scope.setTag("repeat", String(meta.repeat));

    if (meta.userId) {
      scope.setUser({ id: meta.userId });
    }

    Sentry.setConversationId(`app_${meta.runId}`);

    return Sentry.startSpan(
      {
        name: "sendoff.run",
        op: "agent.run",
        attributes: {
          mode: meta.mode,
          variant: meta.variant,
          model: meta.model,
          hazard: meta.hazard,
          posting_id: meta.postingId,
          run_id: meta.runId,
          repeat: meta.repeat,
        },
      },
      fn,
    );
  });
}

export { Sentry };
