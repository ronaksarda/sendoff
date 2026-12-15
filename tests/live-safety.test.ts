import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { LiveQueueStore } from "../src/approval/queue.js";
import { startApprovalServer } from "../src/approval/server.js";
import { sendGmailApproved, type ApprovedLiveEmail } from "../src/email/mailerGmail.js";
import { checkEmailSyntax, guessCompanyEmails } from "../src/email/verify.js";

describe("M4 live safety, queue dedupe, and verify", () => {
  it("refuses to send in benchmark mode", async () => {
    const fakeApproved = {
      id: 1,
      to: "a@example.test",
      subject: "Hi",
      body: "Body",
      approvalToken: "tok",
    } as ApprovedLiveEmail;

    await expect(
      sendGmailApproved(fakeApproved, { mode: "benchmark", dryRun: true, dailyCap: 10, sendsToday: 0 }),
    ).rejects.toThrow(/benchmark/i);
  });

  it("refuses any Draft lacking approvalToken from the approval page", async () => {
    const rawDraft = {
      to: "a@example.test",
      subject: "Hi",
      body: "Body",
    } as unknown as ApprovedLiveEmail;

    await expect(
      sendGmailApproved(rawDraft, { mode: "live", dryRun: true, dailyCap: 10, sendsToday: 0 }),
    ).rejects.toThrow(/approval/i);
  });

  it("enforces daily send cap", async () => {
    const approved: ApprovedLiveEmail = {
      id: 1,
      to: "a@example.test",
      subject: "Hi",
      body: "Body",
      approvalToken: "tok_123",
    };

    await expect(
      sendGmailApproved(approved, { mode: "live", dryRun: true, dailyCap: 10, sendsToday: 10 }),
    ).rejects.toThrow(/cap/i);
  });

  it("dedupes companies within 90 days and skips rejected companies in SQLite", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sendoff-q-"));
    const dbPath = path.join(tmpDir, "sendoff.db");
    const store = new LiveQueueStore(dbPath);

    expect(store.shouldSkipCompany("Acme Corp", 90)).toBe(false);
    store.markCompanyContacted("Acme Corp");
    expect(store.shouldSkipCompany("Acme Corp", 90)).toBe(true);

    const id = store.enqueueDraft({
      company: "Beta Labs",
      postingUrl: "https://beta.test/job",
      to: "jobs@beta.test",
      provenance: "guessed",
      verificationNote: "MX ok",
      gatePass: true,
      gateReasons: [],
      subject: "Intern",
      body: "Hi Beta Labs",
    });

    store.rejectItem(id, "unpaid role");
    expect(store.shouldSkipCompany("Beta Labs", 90)).toBe(true);

    const id2 = store.enqueueDraft({
      company: "Gamma Inc",
      postingUrl: "https://gamma.test/job",
      to: "jobs@gamma.test",
      provenance: "company_page",
      verificationNote: "MX ok",
      gatePass: true,
      gateReasons: [],
      subject: "Intern",
      body: "Hi Gamma Inc",
    });

    const approved = store.approveItem(id2, "Intern", "Edited body");
    expect(approved.approvalToken.length).toBeGreaterThan(10);
    expect(approved.body).toBe("Edited body");
    store.close();
  });

  it("validates email syntax and generates labeled guessed patterns", () => {
    expect(checkEmailSyntax("jobs@acme.test")).toBe(true);
    expect(checkEmailSyntax("not-an-email")).toBe(false);
    const guesses = guessCompanyEmails("acme.test");
    expect(guesses.every((g) => g.source === "guessed")).toBe(true);
    expect(guesses.map((g) => g.email)).toContain("careers@acme.test");
  });

  it("refuses POST without sessionToken and refuses approving failed-gate items", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sendoff-srv-"));
    const dbPath = path.join(tmpDir, "sendoff.db");
    const store = new LiveQueueStore(dbPath);
    const id = store.enqueueDraft({
      company: "Acme",
      postingUrl: "https://acme.test/job",
      to: "jobs@acme.test",
      provenance: "posting",
      verificationNote: "MX ok",
      gatePass: false,
      gateReasons: ["contact_not_verified"],
      subject: "Hi",
      body: "Acme body",
    });

    const server = await startApprovalServer({
      store,
      dryRun: true,
      dailyCap: 10,
      port: 0,
      sessionToken: "test-secret-tok",
    });
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 4398;

    try {
      const noTok = await fetch(`http://127.0.0.1:${port}/preferences`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: "workMode=remote_only",
        redirect: "manual",
      });
      expect(noTok.status).toBe(403);

      const badGate = await fetch(`http://127.0.0.1:${port}/approve/${id}`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: "sessionToken=test-secret-tok&subject=Hi&body=Acme+body",
        redirect: "manual",
      });
      expect(badGate.status).toBe(400);
      expect(store.getItem(id)?.status).toBe("pending");
      expect(store.hasHandledPosting("Acme", "https://acme.test/job")).toBe(true);
      expect(store.hasHandledPosting("OtherCo", "https://other.test/job")).toBe(false);
    } finally {
      server.closeAllConnections?.();
      server.close();
      store.close();
    }
  });
});
