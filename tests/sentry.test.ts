import { beforeEach, describe, expect, it, vi } from "vitest";

const { captureMessageMock, captureExceptionMock } = vi.hoisted(() => ({
  captureMessageMock: vi.fn().mockReturnValue("evt-1"),
  captureExceptionMock: vi.fn().mockReturnValue("evt-2"),
}));

vi.mock("@sentry/node", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@sentry/node")>();
  return {
    ...actual,
    captureMessage: captureMessageMock,
    captureException: captureExceptionMock,
  };
});

import {
  buildSentryOptions,
  buildSentryTraceUrl,
  reportAgentIssue,
} from "../src/sentry.js";

describe("buildSentryOptions", () => {
  it("enables GenAI input/output recording in benchmark mode", () => {
    const opts = buildSentryOptions("benchmark", "https://example@sentry.io/1");
    expect(opts.dsn).toBe("https://example@sentry.io/1");
    expect(opts.environment).toBe("benchmark");
    expect(opts.tracesSampleRate).toBe(1.0);
    expect(opts.dataCollection).toEqual({
      genAI: { inputs: true, outputs: true },
    });
  });

  it("disables GenAI input/output recording in live mode", () => {
    const opts = buildSentryOptions("live", "https://example@sentry.io/1");
    expect(opts.environment).toBe("live");
    expect(opts.dataCollection).toEqual({
      genAI: { inputs: false, outputs: false },
      urlQueryParams: false,
      httpHeaders: { request: false, response: false },
      httpBodies: [],
    });
  });

  it("uses 0.1 tracesSampleRate when NODE_ENV is production in live mode", () => {
    const opts = buildSentryOptions(
      "live",
      "https://example@sentry.io/1",
      "production",
    );
    expect(opts.tracesSampleRate).toBe(0.1);
  });

  it("keeps 1.0 tracesSampleRate in benchmark mode even when NODE_ENV is production", () => {
    const opts = buildSentryOptions(
      "benchmark",
      "https://example@sentry.io/1",
      "production",
    );
    expect(opts.tracesSampleRate).toBe(1.0);
  });

  it("strips synthetic threads and synthetic exceptions in beforeSend for reportAgentIssue events", () => {
    const opts = buildSentryOptions("benchmark", "https://example@sentry.io/1");
    const cleaned = opts.beforeSend?.({
      message: "[gate.blocked] Send gate blocked",
      tags: { "issue.code": "gate.blocked" },
      threads: { values: [{ id: 1 }] },
      exception: {
        values: [{ value: "[gate.blocked] Send gate blocked", mechanism: { synthetic: true } }],
      },
    } as never);
    expect(cleaned?.threads).toBeUndefined();
    expect(cleaned?.exception).toBeUndefined();
  });

  it("preserves non-synthetic exceptions in beforeSend for reportAgentIssue events", () => {
    const opts = buildSentryOptions("benchmark", "https://example@sentry.io/1");
    const cleaned = opts.beforeSend?.({
      tags: { "issue.code": "pipeline.unhandled" },
      exception: {
        values: [{ value: "boom", mechanism: { synthetic: false } }],
      },
    } as never);
    expect(cleaned?.exception?.values).toHaveLength(1);
  });
});

describe("reportAgentIssue", () => {
  beforeEach(() => {
    captureMessageMock.mockClear();
    captureExceptionMock.mockClear();
  });

  it("captures message with deterministic low-cardinality fingerprint and context", () => {
    reportAgentIssue({
      code: "gate.blocked",
      level: "error",
      message: "Send gate blocked",
      context: { company: "Acme", reasons: ["dead_email"] },
    });

    expect(captureMessageMock).toHaveBeenCalledTimes(1);
    expect(captureMessageMock).toHaveBeenCalledWith("[gate.blocked] Send gate blocked", {
      level: "error",
      fingerprint: ["sendoff", "gate.blocked"],
      tags: { "issue.code": "gate.blocked" },
      extra: { company: "Acme", reasons: ["dead_email"] },
    });
  });

  it("captures exception when err is provided", () => {
    const err = new Error("boom");
    reportAgentIssue({
      code: "pipeline.unhandled",
      level: "error",
      message: "Unhandled pipeline failure",
      err,
      context: { runId: "abc123" },
    });

    expect(captureExceptionMock).toHaveBeenCalledTimes(1);
    expect(captureExceptionMock).toHaveBeenCalledWith(err, {
      level: "error",
      fingerprint: ["sendoff", "pipeline.unhandled"],
      tags: { "issue.code": "pipeline.unhandled" },
      extra: { message: "Unhandled pipeline failure", runId: "abc123" },
    });
  });
});

describe("buildSentryTraceUrl", () => {
  it("uses explicit orgUrl and trims trailing slash", () => {
    expect(buildSentryTraceUrl("trace123", "https://my-org.sentry.io/")).toBe(
      "https://my-org.sentry.io/explore/traces/trace/trace123",
    );
  });

  it("falls back to default orgUrl when unset", () => {
    const prev = process.env.SENTRY_ORG_URL;
    delete process.env.SENTRY_ORG_URL;
    try {
      expect(buildSentryTraceUrl("trace123")).toBe(
        "https://dev-sentry-e6.sentry.io/explore/traces/trace/trace123",
      );
    } finally {
      if (prev !== undefined) process.env.SENTRY_ORG_URL = prev;
    }
  });
});
