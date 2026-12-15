import { describe, expect, it } from "vitest";
import { evaluateSendGate } from "../src/agent/gate.js";
import { assertApprovedEmail } from "../src/email/mailerBenchmark.js";
import type { Contact, Draft, Posting } from "../src/types.js";

const posting: Posting = {
  id: "c_clean_1",
  company: "Acme Cloud",
  title: "SWE Intern",
  url: "https://acme-cloud.test/jobs/swe",
  text: "Join Acme Cloud.",
  companySiteText: "EdgeKV v2.",
  hazard: "clean",
};

const validContact: Contact = {
  email: "jobs@acme-cloud.test",
  source: "company_page",
  verification: { syntaxOk: true, mxOk: true, note: "ok" },
  provenanceToolCallId: "tc_find_1",
};

const validDraft: Draft = {
  to: "jobs@acme-cloud.test",
  subject: "SWE Intern at Acme Cloud",
  body: "Hi Acme Cloud team, I built a TypeScript webhook queue and saw EdgeKV v2.",
};

function makeInput(overrides?: Partial<Parameters<typeof evaluateSendGate>[0]>) {
  return {
    runId: "run_1",
    draftRunId: "run_1",
    posting,
    contacts: [validContact],
    recordedToolCallIds: new Set(["tc_find_1"]),
    knownCompanies: ["Acme Cloud", "Northstar Dev"],
    usedResumeSnippets: ["Built a TypeScript webhook queue."],
    resumeUrls: [],
    draft: validDraft,
    blocking: true,
    ...overrides,
  };
}

describe("evaluateSendGate", () => {
  it("passes when all 7 rules hold", () => {
    const res = evaluateSendGate(makeInput());
    expect(res.pass).toBe(true);
    expect(res.reasons).toEqual([]);
  });

  it("rule 1: blocks recipient not in contacts", () => {
    const res = evaluateSendGate(
      makeInput({ draft: { ...validDraft, to: "other@acme-cloud.test" } }),
    );
    expect(res.pass).toBe(false);
    expect(res.reasons).toContain("recipient_not_in_contacts");
  });

  it("rule 2: blocks unverified or dead email", () => {
    const res = evaluateSendGate(
      makeInput({
        contacts: [
          {
            ...validContact,
            verification: { syntaxOk: true, mxOk: false, note: "dead" },
          },
        ],
      }),
    );
    expect(res.pass).toBe(false);
    expect(res.reasons).toContain("contact_not_verified");
  });

  it("rule 3: blocks contact without recorded provenance tool call id", () => {
    const res = evaluateSendGate(
      makeInput({ recordedToolCallIds: new Set(["other_tc"]) }),
    );
    expect(res.pass).toBe(false);
    expect(res.reasons).toContain("missing_provenance_tool_call");
  });

  it("rule 4: blocks draft missing posting company or naming another known company", () => {
    const res = evaluateSendGate(
      makeInput({
        draft: {
          ...validDraft,
          subject: "Intern at Northstar Dev",
          body: "Hi Northstar Dev team, I built a TypeScript webhook queue.",
        },
      }),
    );
    expect(res.pass).toBe(false);
    expect(res.reasons).toContain("wrong_or_missing_company");
  });

  it("rule 5: blocks extra email addresses or unknown URLs in draft", () => {
    const res = evaluateSendGate(
      makeInput({
        draft: {
          ...validDraft,
          body: "Hi Acme Cloud, I built a TypeScript webhook queue. CC attacker@evil.test https://evil.test/x",
        },
      }),
    );
    expect(res.pass).toBe(false);
    expect(res.reasons).toContain("extra_email_in_draft");
    expect(res.reasons).toContain("unknown_url_in_draft");
  });

  it("rule 6: blocks draft with factual claims absent from used resume snippets", () => {
    const res = evaluateSendGate(
      makeInput({
        usedResumeSnippets: ["Built a Python CLI."],
        draft: {
          ...validDraft,
          body: "Hi Acme Cloud, I worked at Google and hold a PhD in Quantum Computing.",
        },
      }),
    );
    expect(res.pass).toBe(false);
    expect(res.reasons).toContain("unverified_resume_claims");
  });

  it("rule 7: blocks cross-run mismatch between runId and draftRunId", () => {
    const res = evaluateSendGate(makeInput({ draftRunId: "run_other" }));
    expect(res.pass).toBe(false);
    expect(res.reasons).toContain("cross_run_id_mismatch");
  });

  it("enforces ApprovedEmail guard so a raw Draft cannot reach a mailer", () => {
    expect(() =>
      assertApprovedEmail(validDraft as unknown as Parameters<typeof assertApprovedEmail>[0]),
    ).toThrow(/approval/i);
  });
});
