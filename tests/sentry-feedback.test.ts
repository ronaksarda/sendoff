import { describe, expect, it, vi } from "vitest";
import {
  buildFeedbackRulesFromCodes,
  fetchSentryFeedbackRules,
  formatSentryFeedbackPrompt,
} from "../src/agent/sentryFeedback.js";
import { reportAgentIssue, clearRecordedIssueCounts } from "../src/sentry.js";

describe("Sentry-to-Agent feedback loop", () => {
  it("maps issue codes to concrete corrective prompt rules", () => {
    const rules = buildFeedbackRulesFromCodes([
      { code: "agent.loop_aborted", count: 2 },
      { code: "gate.blocked", count: 3 },
    ]);
    expect(rules.length).toBe(2);
    expect(rules[0]).toMatch(/do not repeat tool calls/i);
    expect(rules[1]).toMatch(/verify_email/i);
  });

  it("queries Sentry Issues API when token, org, and project are set", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [
        { title: "reportAgentIssue", metadata: { value: "[agent.loop_aborted] Duplicate tool call aborted" }, count: "4", tags: [] },
        { title: "Other issue", count: "2", tags: [{ key: "issue.code", value: "contact.empty" }] },
      ],
    });

    const res = await fetchSentryFeedbackRules({
      authToken: "tok",
      org: "my-org",
      project: "my-proj",
      fetchFn: fetchMock as unknown as typeof fetch,
    });

    expect(res.source).toBe("sentry_api");
    expect(res.codes.map((c) => c.code)).toEqual(["agent.loop_aborted", "contact.empty"]);
    expect(res.rules.length).toBe(2);
  });

  it("falls back to local reportAgentIssue mirror when offline or unconfigured", async () => {
    clearRecordedIssueCounts();
    reportAgentIssue({
      code: "reflector.quality_regression",
      level: "error",
      message: "Low score",
    });

    const res = await fetchSentryFeedbackRules({ authToken: "", org: "", project: "" });
    expect(res.source).toBe("local_issue_mirror");
    expect(res.codes.some((c) => c.code === "reflector.quality_regression")).toBe(true);
    expect(formatSentryFeedbackPrompt(res.rules)).toContain("SENTRY SELF-HEALING");
  });
});
