import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { LiveQueueStore } from "../src/approval/queue.js";
import { startApprovalServer } from "../src/approval/server.js";
import { encodeRfc2822, sendGmailApproved, type ApprovedLiveEmail } from "../src/email/mailerGmail.js";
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

    store.markWrong(id, "not_for_me");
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
    expect(() => store.approveItem(id2, "Intern", "Second click")).toThrow(/not waiting for approval/);
    store.close();
  });

  it("keeps a dry run in the queue, lets the student mark it as sent, and never handles an item twice", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sendoff-dry-"));
    const store = new LiveQueueStore(path.join(dir, "sendoff.db"));
    const id = store.enqueueDraft({
      company: "Acme",
      postingUrl: "https://acme.test/job",
      to: "jobs@acme.test",
      provenance: "posting",
      verificationNote: "MX ok",
      gatePass: true,
      gateReasons: [],
      subject: "Intern",
      body: "Hi Acme team, I completed 200+ hours of open-source TypeScript bug fixes.",
    });
    const server = await startApprovalServer({ store, dryRun: true, dailyCap: 10, port: 0, sessionToken: "tok-1" });
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const post = (route: string, extra = "") =>
      fetch(`http://127.0.0.1:${port}/${route}/${id}`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: `sessionToken=tok-1${extra}`,
        redirect: "manual",
      });
    try {
      const approve = await post("approve");
      expect(approve.status).toBe(303);
      expect(store.getItem(id)).toMatchObject({ status: "pending", approvalToken: null });
      expect(store.getTodaySendCount()).toBe(0);
      expect(store.shouldSkipCompany("Acme", 90)).toBe(false);

      expect((await post("sent")).status).toBe(303);
      expect(store.getItem(id)?.status).toBe("sent");
      expect((await post("approve")).status).toBe(409);
      expect(store.getTodaySendCount()).toBe(1);
    } finally {
      server.closeAllConnections?.();
      server.close();
      store.close();
    }
  }, 30_000);

  it("refuses an approval over the daily limit or for a company that was already contacted", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sendoff-cap-"));
    const store = new LiveQueueStore(path.join(dir, "sendoff.db"));
    const add = (company: string) =>
      store.enqueueDraft({
        company,
        postingUrl: `https://${company.toLowerCase()}.test/job`,
        to: `jobs@${company.toLowerCase()}.test`,
        provenance: "posting",
        verificationNote: "MX ok",
        gatePass: true,
        gateReasons: [],
        subject: "Intern",
        body: `Hi ${company} team, I completed 200+ hours of open-source TypeScript bug fixes.`,
      });
    const [sending, waiting, first, second] = [add("Alpha"), add("Beta"), add("Gamma"), add("Gamma")];
    const server = await startApprovalServer({ store, dryRun: true, dailyCap: 1, port: 0, sessionToken: "tok-2" });
    store.approveItem(sending, "Intern", "On its way");
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const approve = async (id: number) => {
      const res = await fetch(`http://127.0.0.1:${port}/approve/${id}`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: "sessionToken=tok-2",
        redirect: "manual",
      });
      return `${res.status} ${await res.text()}`;
    };
    try {
      expect(await approve(waiting)).toMatch(/^409 .*daily limit/);
      store.markSent(first, "by_hand");
      expect(await approve(second)).toMatch(/^409 .*already contacted/);
      expect(store.getItem(waiting)?.status).toBe("pending");
    } finally {
      server.closeAllConnections?.();
      server.close();
      store.close();
    }
  }, 30_000);

  it("puts an email that was on its way during a crash back in the queue, with a warning and no approval", async () => {
    const store = new LiveQueueStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sendoff-crash-")), "sendoff.db"));
    const id = store.enqueueDraft({ company: "Acme", postingUrl: "https://acme.test/job", to: "jobs@acme.test", provenance: "posting", verificationNote: "MX ok", gatePass: true, gateReasons: [], subject: "Intern", body: "Hi Acme team" });
    store.approveItem(id, "Intern", "Hi Acme team, edited");
    const server = await startApprovalServer({ store, dryRun: true, dailyCap: 1, port: 0, sessionToken: "tok-3" });
    const addr = server.address();
    try {
      expect(store.getItem(id)).toMatchObject({ status: "pending", approvalToken: null, sendUnclear: true, body: "Hi Acme team, edited" });
      expect(store.getTodaySendCount()).toBe(0);
      const page = await (await fetch(`http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}/?tab=queue`)).text();
      expect(page).toContain("It may have been sent");
    } finally {
      server.closeAllConnections();
      server.close();
      store.close();
    }
  }, 30_000);

  it("does not let a subject add email headers", () => {
    const raw = Buffer.from(encodeRfc2822("a@b.test", "Hi\r\nBcc: x@evil.test", "Body"), "base64url").toString("utf8");
    expect(raw.split("\r\n\r\n")[0]).not.toMatch(/^Bcc:/m);
    const accented = Buffer.from(encodeRfc2822("a@b.test", "Café intern", "Body"), "base64url").toString("utf8");
    expect(accented).toContain("Subject: =?UTF-8?B?");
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
      const noTok = await fetch(`http://127.0.0.1:${port}/onboarding`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: "workMode=remote_only",
        redirect: "manual",
      });
      expect(noTok.status).toBe(403);
      // An odd address gets an answer. It does not hang, and the server keeps running.
      const raw = (route: string, method: string) =>
        new Promise<number>((resolve, reject) => {
          http.request({ host: "127.0.0.1", port, path: route, method, headers: { "x-sendoff-token": "test-secret-tok" }, timeout: 5000 }, (r) => { r.resume(); resolve(r.statusCode!); }).on("timeout", () => reject(new Error("no answer"))).on("error", reject).end();
        });
      expect(await raw("//", "GET")).toBe(404);
      expect(await raw("/feedback/%", "POST")).toBe(500);
      expect(await raw("/favicon.ico", "GET")).toBe(204);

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
