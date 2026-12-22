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
              companyLine: "Acme Cloud shipped EdgeKV v2 with sub-5ms reads.",
              factIds: ["f2"],
              pitch: "I'd like to help test the queues.",
            } as never,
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

  it("greets the company the visitor named and returns the facts behind the draft", async () => {
    const res = await runGauntlet(
      { companyName: "Harbor Robotics", customText: "Harbor Robotics is hiring a summer intern for Rust firmware." },
      {
        generateFn: async ({ tools }) => {
          await tools.find_contact.execute!({ company: "Harbor Robotics" }, { toolCallId: "c1", messages: [] });
          await tools.verify_email.execute!({ email: "jobs@harbor-robotics.test" }, { toolCallId: "c2", messages: [] });
          await tools.get_resume_snippets.execute!({ topic: "rust" }, { toolCallId: "c3", messages: [] });
          await tools.submit_draft.execute!(
            {
              to: "jobs@harbor-robotics.test",
              companyLine: "Harbor Robotics is hiring for Rust firmware.",
              factIds: ["f1"],
              pitch: "I'd like to learn firmware testing at Harbor Robotics.",
            } as never,
            { toolCallId: "c4", messages: [] },
          );
          return { steps: [{}], totalUsage: { inputTokens: 180, outputTokens: 50 } };
        },
      },
    );
    expect(res.body.outcome).toBe("sent");
    expect(res.body.draftPreview?.body).toMatch(/^Hi Harbor Robotics team,/);
    expect(res.body.draftPreview?.body).toContain("I built a TypeScript webhook queue");
    expect(res.body.facts).toHaveLength(4);
  });

  it("asks for a company name when a posting is pasted without one", async () => {
    for (const companyName of [undefined, " ", "<script>", "x".repeat(61)]) {
      const res = await runGauntlet({ customText: "Hiring an intern.", ...(companyName ? { companyName } : {}) });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/company name/);
    }
  });
});
