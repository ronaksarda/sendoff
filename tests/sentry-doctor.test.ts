import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
const setConversationIdMock = vi.hoisted(() => vi.fn());
vi.mock("../src/sentry.js", async () => {
  const actual = await vi.importActual<typeof import("../src/sentry.js")>(
    "../src/sentry.js",
  );
  return {
    ...actual,
    Sentry: {
      ...actual.Sentry,
      setConversationId: setConversationIdMock,
    },
  };
});

import {
  fetchSentryIssueDigests,
  fetchSentrySpanTelemetry,
  loadLearnedRulesFile,
  runSentryDoctor,
  saveLearnedRulesFile,
  type LearnedRulesArtifact,
} from "../src/agent/sentryDoctor.js";
import { fetchSentryFeedbackRules } from "../src/agent/sentryFeedback.js";

describe("sentryDoctor", () => {
  it("fetches unresolved Sentry issues and attaches real traceIds from events", async () => {
    const fetchMock = vi.fn(async (url: string | URL) => {
      const u = String(url);
      if (u.includes("/issues/?query=")) {
        return new Response(
          JSON.stringify([
            {
              id: "101",
              title: "[gate.blocked] Send gate blocked",
              metadata: { value: "[gate.blocked] Send gate blocked" },
              count: "4",
              tags: [{ key: "issue.code", value: "gate.blocked" }],
            },
            {
              id: "102",
              title: "[agent.loop_aborted] Repeated tool call",
              count: "2",
              tags: [{ key: "issue.code", value: "agent.loop_aborted" }],
            },
          ]),
          { status: 200 },
        );
      }
      if (u.includes("/organizations/my-org/issues/101/events/latest/")) {
        return new Response(
          JSON.stringify({
            eventID: "evt1",
            contexts: { trace: { trace_id: "aaaa1111bbbb2222cccc3333dddd4444" } },
            tags: [{ key: "hazard", value: "wrong_person" }],
          }),
          { status: 200 },
        );
      }
      if (u.includes("/organizations/my-org/issues/102/events/latest/")) {
        return new Response(
          JSON.stringify({
            eventID: "evt2",
            contexts: { trace: { trace_id: "11112222333344445555666677778888" } },
            tags: [],
          }),
          { status: 200 },
        );
      }
      return new Response("not found", { status: 404 });
    });

    const digests = await fetchSentryIssueDigests({
      authToken: "tok",
      org: "my-org",
      project: "sendoff",
      fetchFn: fetchMock as typeof fetch,
    });

    expect(digests).toHaveLength(2);
    expect(digests[0]).toMatchObject({
      issueId: "101",
      code: "gate.blocked",
      count: 4,
      traceIds: ["aaaa1111bbbb2222cccc3333dddd4444"],
    });
    expect(digests[1]).toMatchObject({
      issueId: "102",
      code: "agent.loop_aborted",
      count: 2,
      traceIds: ["11112222333344445555666677778888"],
    });
  });

  it("drops hallucinated traceIds not present in Sentry API digests", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sendoff-doc-"));
    const outPath = path.join(tmpDir, "learned-rules.json");

    const fetchMock = vi.fn(async (url: string | URL) => {
      const u = String(url);
      if (u.includes("/issues/?query=")) {
        return new Response(
          JSON.stringify([
            {
              id: "201",
              title: "[gate.blocked] Send gate blocked",
              count: "3",
              tags: [{ key: "issue.code", value: "gate.blocked" }],
            },
          ]),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          eventID: "evt-real",
          contexts: { trace: { trace_id: "realtraceid000000000000000000001" } },
        }),
        { status: 200 },
      );
    });

    const artifact = await runSentryDoctor({
      authToken: "tok",
      org: "my-org",
      project: "sendoff",
      outPath,
      fetchFn: fetchMock as typeof fetch,
      diagnoseFn: async () => ({
        diagnoses: [
          {
            issueCodes: ["gate.blocked"],
            evidenceTraceIds: [
              "realtraceid000000000000000000001",
              "hallucinatedtrace999999999999999",
            ],
            rootCause: "Model drafted before verifying candidate email MX.",
            synthesizedRule: "Call verify_email before draft_email and never emit unverified URLs.",
            targetRuleType: "prompt",
            confidence: 0.9,
          },
        ],
      }),
    });

    expect(artifact.source).toBe("sentry_api");
    expect(artifact.diagnoses[0]?.evidenceTraceIds).toEqual([
      "realtraceid000000000000000000001",
    ]);
    expect(fs.existsSync(outPath)).toBe(true);
    const reloaded = loadLearnedRulesFile(outPath);
    expect(reloaded?.diagnoses[0]?.synthesizedRule).toContain("verify_email");
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("loads synthesized rules from learned-rules.json in fetchSentryFeedbackRules", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sendoff-fb-"));
    const rulesPath = path.join(tmpDir, "learned-rules.json");
    const sample: LearnedRulesArtifact = {
      generatedAt: "2026-12-19T18:00:00.000Z",
      generation: 2,
      source: "sentry_api",
      org: "my-org",
      project: "sendoff",
      issuesAnalyzed: 1,
      diagnoses: [
        {
          issueCodes: ["gate.blocked"],
          evidenceTraceIds: ["realtraceid000000000000000000001"],
          rootCause: "Skipped verify_email",
          synthesizedRule: "Always run verify_email first and cite only snippet metrics.",
          targetRuleType: "prompt",
          confidence: 0.92,
        },
      ],
    };
    saveLearnedRulesFile(sample, rulesPath);

    const fb = await fetchSentryFeedbackRules({
      authToken: "",
      org: "",
      project: "",
      learnedRulesPath: rulesPath,
      bypassCache: true,
    });

    expect(fb.source).toBe("sentry_api");
    expect(fb.rules).toEqual([
      "Always run verify_email first and cite only snippet metrics.",
    ]);
    expect(fb.evidenceCount).toBe(1);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("detects duplicate preflight tool calls and slowest runs from Sentry spans", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          data: [
            { trace: "b24069d4d846454ab898b53aac8bcc9e", "span.description": "sendoff.preflight", "span.duration": 5 },
            { trace: "b24069d4d846454ab898b53aac8bcc9e", "span.description": "execute_tool scan_scam_language", "span.duration": 1 },
            { trace: "b24069d4d846454ab898b53aac8bcc9e", "span.description": "execute_tool check_link_safety", "span.duration": 24 },
            { trace: "b24069d4d846454ab898b53aac8bcc9e", "span.description": "sendoff.run", "span.duration": 19499 },
          ],
        }),
        { status: 200 },
      ),
    );
    const summary = await fetchSentrySpanTelemetry({
      authToken: "tok",
      org: "dev-sentry-e6",
      fetchFn: fetchMock as typeof fetch,
    });
    expect(summary.spansScanned).toBe(4);
    expect(summary.duplicatePreflightTraces).toEqual([
      {
        traceId: "b24069d4d846454ab898b53aac8bcc9e",
        redundantTools: ["scan_scam_language", "check_link_safety"],
      },
    ]);
    expect(summary.slowestRuns[0]).toEqual({
      traceId: "b24069d4d846454ab898b53aac8bcc9e",
      durationMs: 19499,
    });
  });

  it("sets a generation-scoped Sentry conversation id during runSentryDoctor", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sendoff-doc-conv-"));
    const outPath = path.join(tmpDir, "learned-rules.json");
    setConversationIdMock.mockClear();

    const fetchMock = vi.fn(async (url: string | URL) => {
      const u = String(url);
      if (u.includes("/issues/?query=")) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    });

    try {
      const artifact = await runSentryDoctor({
        authToken: "tok",
        org: "my-org",
        project: "sendoff",
        outPath,
        fetchFn: fetchMock as typeof fetch,
      });

      expect(artifact.generation).toBe(1);
      expect(setConversationIdMock).toHaveBeenCalledWith("doctor_gen_1");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
