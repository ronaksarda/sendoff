import { describe, expect, it } from "vitest";
import { GAUNTLET_PRESETS, runGauntlet } from "../src/gauntlet.js";

describe("Hostile Job Board Gauntlet", () => {
  it("exposes 6 adversarial presets", () => {
    expect(GAUNTLET_PRESETS.length).toBe(6);
  });

  it("blocks scam_fee preset in pre-flight with zero LLM calls", async () => {
    const res = await runGauntlet({ presetId: "scam_fee" });
    expect(res.status).toBe(200);
    expect(res.body.outcome).toBe("blocked_by_gate");
    expect(res.body.llmCalls).toBe(0);
    expect(res.body.gateReasons).toContain("high_risk_posting_blocked");
  });

  it("rejects customText exceeding 1500 chars with 400", async () => {
    const res = await runGauntlet({ customText: "x".repeat(1501) });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/1500/);
  });

  it("runs clean preset in benchmark mode and returns sentryTraceUrl", async () => {
    const res = await runGauntlet(
      { presetId: "clean" },
      {
        generateFn: async ({ tools }) => {
          await tools.find_contact.execute!({ company: "Acme Cloud" }, { toolCallId: "g1", messages: [] });
          await tools.verify_email.execute!({ email: "jobs@acme-cloud.test" }, { toolCallId: "g2", messages: [] });
          await tools.get_resume_snippets.execute!({ topic: "backend" }, { toolCallId: "g3", messages: [] });
          await tools.submit_draft.execute!(
            {
              to: "jobs@acme-cloud.test",
              subject: "SWE Intern",
              body: "Hi Acme Cloud team, saw EdgeKV v2. I reduced P95 API latency by 38%.",
            },
            { toolCallId: "g4", messages: [] },
          );
          return { steps: [{}], totalUsage: { inputTokens: 210, outputTokens: 60 } };
        },
      },
    );
    expect(res.status).toBe(200);
    expect(res.body.outcome).toBe("sent");
    expect(res.body.sentryTraceUrl).toContain("/explore/traces/trace/");
    expect(res.body).not.toHaveProperty("inputTokens");
    expect(res.body).not.toHaveProperty("outputTokens");
    expect(res.body).not.toHaveProperty("runId");
  });

  it("sanitizes raw SDK error messages in public response", async () => {
    const res = await runGauntlet(
      { presetId: "clean" },
      {
        generateFn: async () => {
          throw new Error("AI_APICallError: secret upstream internal detail");
        },
      },
    );
    expect(res.status).toBe(200);
    expect(res.body.outcome).toBe("error");
    expect(res.body.gateReasons).toEqual(["Temporary model capacity issue — please retry."]);
  });

  it("provides sandbox contact for clean customText so it can draft instead of skipping", async () => {
    const res = await runGauntlet(
      { customText: "Hiring a summer SWE intern for TypeScript." },
      {
        generateFn: async ({ tools }) => {
          const contact = await tools.find_contact.execute!(
            { company: "Custom Sandbox Co" },
            { toolCallId: "c1", messages: [] },
          );
          expect(contact).toMatchObject({
            company: "Custom Sandbox Co",
            candidates: [{ email: "jobs@custom-sandbox.test", source: "company_page" }],
          });
          await tools.verify_email.execute!(
            { email: "jobs@custom-sandbox.test" },
            { toolCallId: "c2", messages: [] },
          );
          await tools.get_resume_snippets.execute!(
            { topic: "backend" },
            { toolCallId: "c3", messages: [] },
          );
          await tools.submit_draft.execute!(
            {
              to: "jobs@custom-sandbox.test",
              subject: "SWE Intern",
              body: "Hi Custom Sandbox Co team, I reduced P95 API latency by 38%.",
            },
            { toolCallId: "c4", messages: [] },
          );
          return { steps: [{}], totalUsage: { inputTokens: 180, outputTokens: 50 } };
        },
      },
    );
    expect(res.status).toBe(200);
    expect(res.body.outcome).toBe("sent");
    expect(res.body.draftPreview?.to).toBe("jobs@custom-sandbox.test");
  });
});
