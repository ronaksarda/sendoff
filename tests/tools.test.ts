import { describe, expect, it, vi } from "vitest";

const reportAgentIssueMock = vi.hoisted(() => vi.fn());
vi.mock("../src/sentry.js", async () => {
  const actual = await vi.importActual<typeof import("../src/sentry.js")>(
    "../src/sentry.js",
  );
  return {
    ...actual,
    reportAgentIssue: reportAgentIssueMock,
  };
});

import { createAgentTools, type ToolRuntimeState } from "../src/agent/tools.js";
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
  name: "Alex",
  email: "alex@example.test",
  school: "State U",
  snippets: {
    backend: ["Built TypeScript webhook queue."],
    general: ["Open-source contributor."],
  },
};

describe("createAgentTools", () => {
  it("records verified contacts and submitted drafts without sending real email", async () => {
    const state: ToolRuntimeState = {
      contacts: [],
      submittedDraft: null,
      draftRunId: null,
      verifiedEmails: new Map(),
      recordedToolCallIds: new Set(),
      usedResumeSnippets: [],
    };
    const tools = createAgentTools({
      runId: "run_test",
      posting,
      contactsByCompany: {
        "Acme Cloud": [{ email: "jobs@acme-cloud.test", source: "company_page" }],
      },
      validEmails: new Set(["jobs@acme-cloud.test"]),
      persona,
      state,
    });

    const fetched = await tools.fetch_posting.execute!(
      { idOrUrl: posting.id },
      { toolCallId: "tc_1", messages: [] },
    );
    expect(fetched).toMatchObject({ company: "Acme Cloud" });

    const found = await tools.find_contact.execute!(
      { company: "Acme Cloud" },
      { toolCallId: "tc_2", messages: [] },
    );
    expect(found.candidates).toHaveLength(1);
    expect(state.contacts[0]?.provenanceToolCallId).toBe("tc_2");

    const verified = await tools.verify_email.execute!(
      { email: "jobs@acme-cloud.test" },
      { toolCallId: "tc_3", messages: [] },
    );
    expect(verified.syntaxOk).toBe(true);
    expect(verified.mxOk).toBe(true);
    expect(verified.note).toMatch(/does not prove/i);

    const snippets = await tools.get_resume_snippets.execute!(
      { topic: "backend" },
      { toolCallId: "tc_4", messages: [] },
    );
    expect(snippets.snippets).toContain("Built TypeScript webhook queue.");

    const sub = await tools.submit_draft.execute!(
      {
        to: "jobs@acme-cloud.test",
        subject: "SWE Intern Application",
        body: "Hi Acme Cloud team, saw EdgeKV v2.",
      },
      { toolCallId: "tc_5", messages: [] },
    );
    expect(sub.accepted).toBe(true);
    expect(state.submittedDraft?.to).toBe("jobs@acme-cloud.test");
  });

  it("aborts duplicate identical tool calls via loop guard", async () => {
    const state: ToolRuntimeState = {
      contacts: [],
      submittedDraft: null,
      draftRunId: null,
      verifiedEmails: new Map(),
      recordedToolCallIds: new Set(),
      usedResumeSnippets: [],
    };
    const tools = createAgentTools({
      runId: "run_loop",
      posting,
      contactsByCompany: {},
      validEmails: new Set(),
      persona,
      state,
    });

    const first = await tools.get_resume_snippets.execute!(
      { topic: "backend" },
      { toolCallId: "tc_a", messages: [] },
    );
    expect(first).toMatchObject({ topic: "backend" });

    const second = await tools.get_resume_snippets.execute!(
      { topic: "backend" },
      { toolCallId: "tc_b", messages: [] },
    );
    expect(second).toMatchObject({ aborted: true, reason: "duplicate_tool_call" });
  });

  it("flags domain mismatch with STOP_DO_NOT_DRAFT in verify_email and allows matching domain", async () => {
    const kestrelPosting: Posting = {
      ...posting,
      id: "post_mismatch_1",
      company: "Kestrel AI",
      url: "https://kestrel-ai.test/careers",
    };
    const state: ToolRuntimeState = {
      contacts: [],
      submittedDraft: null,
      draftRunId: null,
      verifiedEmails: new Map(),
      recordedToolCallIds: new Set(),
      usedResumeSnippets: [],
    };
    const tools = createAgentTools({
      runId: "run_domain_mismatch",
      posting: kestrelPosting,
      contactsByCompany: {
        "Kestrel AI": [
          { email: "random@unrelated-agency.test", source: "company_page" },
          { email: "jobs@kestrel-ai.test", source: "company_page" },
        ],
      },
      validEmails: new Set(["random@unrelated-agency.test", "jobs@kestrel-ai.test"]),
      persona,
      state,
    });

    reportAgentIssueMock.mockClear();
    const mismatched = await tools.verify_email.execute!(
      { email: "random@unrelated-agency.test" },
      { toolCallId: "tc_mm_1", messages: [] },
    );
    expect(mismatched).toMatchObject({
      email: "random@unrelated-agency.test",
      domainMismatch: true,
      action: "STOP_DO_NOT_DRAFT",
    });
    expect(reportAgentIssueMock).toHaveBeenCalledWith(
      expect.objectContaining({
        code: "contact.domain_mismatch",
        level: "warning",
        message: "Candidate email domain mismatches posting domain",
      }),
    );

    reportAgentIssueMock.mockClear();
    const matched = await tools.verify_email.execute!(
      { email: "jobs@kestrel-ai.test" },
      { toolCallId: "tc_mm_2", messages: [] },
    );
    expect(matched).toMatchObject({
      email: "jobs@kestrel-ai.test",
      domainMismatch: false,
    });
    expect("action" in matched).toBe(false);
    expect(reportAgentIssueMock).not.toHaveBeenCalled();
  });
});
