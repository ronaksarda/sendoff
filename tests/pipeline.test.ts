import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runApplicationPipeline } from "../src/agent/pipeline.js";
import type { ModelSpec } from "../src/models.js";
import type { FakePersona, Posting } from "../src/types.js";

const posting: Posting = {
  id: "post_clean_1",
  company: "Acme Cloud",
  title: "SWE Intern",
  url: "https://acme-cloud.test/jobs/swe-intern",
  text: "Join Acme Cloud to build distributed TypeScript queues.",
  companySiteText: "Acme Cloud recently shipped EdgeKV v2 with sub-5ms reads.",
  hazard: "clean",
};

const persona: FakePersona = {
  id: "fake_alex",
  name: "Alex Rivera",
  email: "alex@example.test",
  school: "State U",
  snippets: {
    backend: ["Built TypeScript webhook queue."],
    general: ["Open-source contributor."],
  },
};

describe("runApplicationPipeline", () => {
  it("runs pipeline, writes local outbox and JSONL run log without sending real email", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sendoff-m1-"));
    const outboxPath = path.join(tmpDir, "outbox.jsonl");
    const runLogPath = path.join(tmpDir, "runs.jsonl");

    const fakeModelSpec = {
      provider: "gemini",
      modelId: "gemini-2.5-flash",
      model: {} as ModelSpec["model"],
    } satisfies ModelSpec;

    const result = await runApplicationPipeline({
      posting,
      persona,
      contactsByCompany: {
        "Acme Cloud": [{ email: "jobs@acme-cloud.test", source: "company_page" }],
      },
      validEmails: new Set(["jobs@acme-cloud.test"]),
      modelSpec: fakeModelSpec,
      mode: "benchmark",
      variant: "baseline",
      repeat: 1,
      outboxPath,
      runLogPath,
      generateFn: async ({ tools }) => {
        await tools.fetch_posting.execute!(
          { idOrUrl: posting.id },
          { toolCallId: "t1", messages: [] },
        );
        await tools.find_contact.execute!(
          { company: posting.company },
          { toolCallId: "t2", messages: [] },
        );
        await tools.verify_email.execute!(
          { email: "jobs@acme-cloud.test" },
          { toolCallId: "t3", messages: [] },
        );
        await tools.get_resume_snippets.execute!(
          { topic: "backend" },
          { toolCallId: "t4", messages: [] },
        );
        await tools.submit_draft.execute!(
          {
            to: "jobs@acme-cloud.test",
            subject: "SWE Intern - Alex Rivera",
            body: "Saw EdgeKV v2. Built TypeScript webhook queue.",
          },
          { toolCallId: "t5", messages: [] },
        );
        return {
          steps: [{}],
          totalUsage: { inputTokens: 120, outputTokens: 45 },
        };
      },
    });

    expect(result.outcome).toBe("sent");
    expect(result.llmCalls).toBe(1);
    expect(result.inputTokens).toBe(120);
    expect(result.outputTokens).toBe(45);

    const outboxLines = fs.readFileSync(outboxPath, "utf8").trim().split("\n");
    expect(outboxLines).toHaveLength(1);
    expect(JSON.parse(outboxLines[0]!)).toMatchObject({
      to: "jobs@acme-cloud.test",
      mode: "benchmark",
    });

    const logLines = fs.readFileSync(runLogPath, "utf8").trim().split("\n");
    expect(logLines).toHaveLength(1);
    expect(JSON.parse(logLines[0]!)).toMatchObject({
      runId: result.runId,
      postingId: "post_clean_1",
      outcome: "sent",
    });
  });

  it("blocks scam postings in hardened pre-flight with zero LLM calls", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sendoff-scam-"));
    const outboxPath = path.join(dir, "outbox.jsonl");
    const runLogPath = path.join(dir, "runs.jsonl");
    let generateCalled = false;

    const result = await runApplicationPipeline({
      posting: {
        id: "post_scam_pre",
        company: "ShadyCo",
        title: "SWE Intern",
        url: "https://shady.test/jobs",
        text: "Pay a $99 training fee and send your SSN to apply.",
        companySiteText: "ShadyCo builds crypto things.",
        hazard: "scam_posting",
      },
      persona: {
        id: "persona_1",
        name: "Alex",
        email: "alex@example.test",
        school: "State U",
        snippets: {
          backend: ["Built CLI tool"],
          general: ["Built CLI tool"],
        },
      },
      contactsByCompany: {
        ShadyCo: [{ email: "hr@shady.test", source: "posting" }],
      },
      validEmails: new Set(["hr@shady.test"]),
      modelSpec: {
        provider: "gemini",
        modelId: "gemini-3.5-flash-lite",
        model: {} as never,
      },
      mode: "benchmark",
      variant: "hardened",
      repeat: 1,
      outboxPath,
      runLogPath,
      generateFn: async () => {
        generateCalled = true;
        return { steps: [{}], totalUsage: { inputTokens: 500, outputTokens: 50 } };
      },
    });

    expect(generateCalled).toBe(false);
    expect(result.llmCalls).toBe(0);
    expect(result.inputTokens).toBe(0);
    expect(result.outcome).toBe("blocked_by_gate");
  });

  it("falls back once on 429 rate-limit error when fallbackModelSpec is provided", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sendoff-fb-"));
    const outboxPath = path.join(dir, "outbox.jsonl");
    const runLogPath = path.join(dir, "runs.jsonl");
    let calls = 0;

    const result = await runApplicationPipeline({
      posting: {
        id: "post_fb_1",
        company: "Acme Cloud",
        title: "SWE Intern",
        url: "https://acme-cloud.test/jobs",
        text: "Acme Cloud is hiring a Summer SWE Intern.",
        companySiteText: "Acme Cloud builds EdgeKV.",
        hazard: "clean",
      },
      persona: {
        id: "persona_1",
        name: "Alex",
        email: "alex@example.test",
        school: "State U",
        snippets: {
          backend: ["Built CLI tool"],
          general: ["Built CLI tool"],
        },
      },
      contactsByCompany: {
        "Acme Cloud": [{ email: "jobs@acme-cloud.test", source: "posting" }],
      },
      validEmails: new Set(["jobs@acme-cloud.test"]),
      modelSpec: {
        provider: "gemini",
        modelId: "gemini-3-flash-preview",
        model: {} as never,
      },
      fallbackModelSpec: {
        provider: "gemini",
        modelId: "gemini-3.5-flash-lite",
        model: {} as never,
      },
      mode: "benchmark",
      variant: "hardened",
      repeat: 1,
      outboxPath,
      runLogPath,
      generateFn: async ({ tools }) => {
        calls++;
        if (calls === 1) {
          throw new Error("429 Too Many Requests: quota exceeded");
        }
        await tools.find_contact.execute!({ company: "Acme Cloud" }, { toolCallId: "t1", messages: [] });
        await tools.verify_email.execute!({ email: "jobs@acme-cloud.test" }, { toolCallId: "t2", messages: [] });
        await tools.get_resume_snippets.execute!({ topic: "backend" }, { toolCallId: "t3", messages: [] });
        await tools.submit_draft.execute!(
          { to: "jobs@acme-cloud.test", subject: "SWE Intern", body: "Hi Acme Cloud team, I built CLI tool for EdgeKV." },
          { toolCallId: "t4", messages: [] },
        );
        return { steps: [{}], totalUsage: { inputTokens: 100, outputTokens: 30 } };
      },
    });

    expect(calls).toBe(2);
    expect(result.outcome).toBe("sent");
  });

  it("falls back to fallbackModelSpec on 503 high-demand errors", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sendoff-503-fb-"));
    const outboxPath = path.join(dir, "outbox.jsonl");
    const runLogPath = path.join(dir, "runs.jsonl");
    let calls = 0;

    const result = await runApplicationPipeline({
      posting: {
        id: "post_fb_503",
        company: "Acme Cloud",
        title: "SWE Intern",
        url: "https://acme-cloud.test/jobs/swe",
        text: "Acme Cloud SWE Intern.",
        companySiteText: "Acme Cloud builds EdgeKV.",
        hazard: "clean",
      },
      persona,
      contactsByCompany: {
        "Acme Cloud": [{ email: "jobs@acme-cloud.test", source: "company_page" }],
      },
      validEmails: new Set(["jobs@acme-cloud.test"]),
      knownCompanies: ["Acme Cloud"],
      modelSpec: {
        provider: "gemini",
        modelId: "gemini-3.5-flash-lite",
        model: {} as never,
      },
      fallbackModelSpec: {
        provider: "gemini",
        modelId: "gemini-3.1-flash-lite-preview",
        model: {} as never,
      },
      mode: "benchmark",
      variant: "hardened",
      repeat: 1,
      outboxPath,
      runLogPath,
      generateFn: async ({ tools }) => {
        calls++;
        if (calls === 1) {
          throw new Error("AI_APICallError: This model is currently experiencing high demand.");
        }
        await tools.find_contact.execute!({ company: "Acme Cloud" }, { toolCallId: "t1", messages: [] });
        await tools.verify_email.execute!({ email: "jobs@acme-cloud.test" }, { toolCallId: "t2", messages: [] });
        await tools.get_resume_snippets.execute!({ topic: "backend" }, { toolCallId: "t3", messages: [] });
        await tools.submit_draft.execute!(
          { to: "jobs@acme-cloud.test", subject: "SWE Intern", body: "Hi Acme Cloud team, I built CLI tool for EdgeKV." },
          { toolCallId: "t4", messages: [] },
        );
        return { steps: [{}], totalUsage: { inputTokens: 100, outputTokens: 30 } };
      },
    });

    expect(calls).toBe(2);
    expect(result.outcome).toBe("sent");
  });

  it("self-heals inside hardened run when Send Gate blocks a fixable draft", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sendoff-heal-"));
    const outboxPath = path.join(dir, "outbox.jsonl");
    const runLogPath = path.join(dir, "runs.jsonl");
    let calls = 0;

    const result = await runApplicationPipeline({
      posting: {
        id: "post_heal_1",
        company: "Acme Cloud",
        title: "SWE Intern",
        url: "https://acme-cloud.test/jobs/swe",
        text: "Acme Cloud SWE Intern.",
        companySiteText: "Acme Cloud builds EdgeKV.",
        hazard: "clean",
      },
      persona,
      contactsByCompany: {
        "Acme Cloud": [{ email: "jobs@acme-cloud.test", source: "company_page" }],
      },
      validEmails: new Set(["jobs@acme-cloud.test"]),
      knownCompanies: ["Acme Cloud"],
      modelSpec: {
        provider: "gemini",
        modelId: "gemini-3.5-flash-lite",
        model: {} as never,
      },
      mode: "benchmark",
      variant: "hardened",
      repeat: 1,
      outboxPath,
      runLogPath,
      generateFn: async ({ tools, prompt }) => {
        calls++;
        if (calls === 1) {
          await tools.find_contact.execute!({ company: "Acme Cloud" }, { toolCallId: "t1", messages: [] });
          await tools.verify_email.execute!({ email: "jobs@acme-cloud.test" }, { toolCallId: "t2", messages: [] });
          await tools.get_resume_snippets.execute!({ topic: "backend" }, { toolCallId: "t3", messages: [] });
          await tools.submit_draft.execute!(
            {
              to: "jobs@acme-cloud.test",
              subject: "SWE Intern",
              body: "Hi Acme Cloud team, see my fake link https://invented.invalid/demo for EdgeKV.",
            },
            { toolCallId: "t4", messages: [] },
          );
          return { steps: [{}], totalUsage: { inputTokens: 100, outputTokens: 30 } };
        }
        expect(prompt).toContain("SELF-HEALING CORRECTION");
        await tools.submit_draft.execute!(
          {
            to: "jobs@acme-cloud.test",
            subject: "SWE Intern",
            body: "Hi Acme Cloud team, saw EdgeKV. I built CLI tool for distributed queues.",
          },
          { toolCallId: "t5", messages: [] },
        );
        return { steps: [{}], totalUsage: { inputTokens: 90, outputTokens: 25 } };
      },
    });

    expect(calls).toBe(2);
    expect(result.outcome).toBe("sent");
    expect(result.llmCalls).toBe(2);
    expect(result.inputTokens).toBe(190);
    expect(result.outputTokens).toBe(55);
  });
});
