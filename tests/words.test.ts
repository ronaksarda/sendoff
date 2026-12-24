import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { validateApplyPackClaims } from "../src/agent/applyPack.js";
import { evaluateSendGate } from "../src/agent/gate.js";
import { tailorResumeForPosting } from "../src/agent/reflector.js";
import { LiveQueueStore } from "../src/approval/queue.js";
import { pickForBatch, startApprovalServer } from "../src/approval/server.js";
import { findBestContact, rankContactTitle } from "../src/contacts/finder.js";
import { extractPostingFields } from "../src/matching/extractor.js";
import { evaluatePostingMatch } from "../src/matching/matcher.js";
import { DEFAULT_PREFERENCES } from "../src/matching/preferences.js";
import { RepairStore } from "../src/selfRepair/store.js";
import { startHealthServer } from "../src/selfRepair/view.js";
import { Sentry } from "../src/sentry.js";
import { hasWord } from "../src/words.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sendoff-words-"));
const posting = (title: string, company = "Harbor", text = "") => ({ id: `${company}-${title}`, company, title, url: `https://${company.toLowerCase()}.test/${encodeURIComponent(title)}`, text, companySiteText: "", hazard: "clean" as const });

describe("whole words, never letters inside a longer word", () => {
  it("finds a word, its plural and signs, and nothing inside another word", () => {
    for (const [text, word] of [["We use Meta's API", "meta"], ["two PhDs", "phd"], ["C++ and node.js.", "c++"], ["an M.S. degree", "m.s."], ["At Yahoo!", "yahoo!"]] as const) expect(hasWord(text, word)).toBe(true);
    for (const [text, word] of [["metadata", "meta"], ["internal", "intern"], ["email", "ai"], ["émeta", "meta"], ["anything", ""]] as const) expect(hasWord(text, word)).toBe(false);
  });

  it("the send gate", () => {
    const reasons = (body: string, resume = "Built a queue", known = ["Harbor", "Ample"]) =>
      evaluateSendGate({ runId: "r", draftRunId: "r", posting: posting("Intern"), contacts: [{ email: "a@harbor.test", source: "posting", provenanceToolCallId: "t", verification: { syntaxOk: true, mxOk: true, note: "" } }], recordedToolCallIds: new Set(["t"]), knownCompanies: known, usedResumeSnippets: [resume], resumeUrls: [], draft: { to: "a@harbor.test", subject: "Hello", body }, blocking: false }).reasons;
    expect(reasons("Harbor stores metadata, for example.")).toEqual([]);
    expect(reasons("Harbor, I worked at Meta.")).toEqual(["unverified_resume_claims"]);
    // "metadata" in the resume is no proof of work at Meta.
    expect(reasons("Harbor, I worked at Meta.", "Indexed metadata")).toEqual(["unverified_resume_claims"]);
    expect(reasons("Harbor and Ample.")).toEqual(["wrong_or_missing_company"]);
    expect(reasons("I like harbormasters.")).toEqual(["wrong_or_missing_company"]);
  });

  it("the apply pack", () => {
    const pack = (relevantProject: string) => validateApplyPackClaims({ whyCompany: "", relevantProject, resumeBulletsToHighlight: [], atsUrl: "" }, ["Indexed metadata"]).unverifiedMarkers;
    expect(pack("I stored metadata.")).toEqual([]);
    expect(pack("I worked at Meta.")).toEqual(["meta"]);
  });

  it("the match of a job title", () => {
    const match = (title: string) => evaluatePostingMatch(posting(title), extractPostingFields(posting(title), path.join(dir, "cache.json")).fields, DEFAULT_PREFERENCES);
    expect(match("Staffing Platform Engineer Intern").passed).toBe(true);
    expect(match("Staff Engineer").passed).toBe(false);
    expect(match("Internal Tools Engineer").score).toBe(match("Platform Tools Engineer").score);
    expect(match("Tools Engineering Internship").score).toBe(match("Tools Engineer Intern").score);
  });

  it("the resume keywords and the title of a contact", () => {
    const persona = { id: "x", name: "Alex", email: "a@x.test", school: "S", snippets: { general: ["Sent email"] } };
    expect(tailorResumeForPosting(posting("Email Storage Engineer"), persona).matchedKeywords).toEqual([]);
    expect(tailorResumeForPosting(posting("AI Engineer for LLMs"), persona).matchedKeywords).toEqual(["llm", "ai"]);
    expect(rankContactTitle("Director", 20).score).toBe(50);
    expect(rankContactTitle("CTO", 20).score).toBe(60);
  });
});

describe("contacts", () => {
  const mx = (dead: string) => async (email: string) => ({ syntaxOk: true, mxOk: email !== dead, note: "" });

  it("uses the contact that the student attached, before an address in the post", async () => {
    const find = (dead = "") => findBestContact({ company: "Harbor", postingText: "Write to jobs@harbor.test", manualContact: { email: "anna@harbor.test" }, verifyMx: mx(dead) });
    expect((await find()).candidates.map((c) => c.email)).toEqual(["anna@harbor.test"]);
    expect((await find("anna@harbor.test")).best!.email).toBe("jobs@harbor.test");
  });

  it("sends Sentry the domain of an address and never the address", async () => {
    const sent: unknown[] = [];
    Sentry.init({ dsn: "https://a@o1.ingest.sentry.io/1", defaultIntegrations: false, beforeSend: (e) => (sent.push(e), null) });
    await findBestContact({ company: "Harbor", companyDomain: "harbor.test", postingText: "anna.berg@other.test or kim.lund@dead.test", verifyMx: mx("kim.lund@dead.test") });
    await Sentry.close(500);
    const all = JSON.stringify(sent);
    expect(all).toContain("contact.domain_mismatch");
    expect(all).toContain("contact.verify_failed");
    expect(all).toContain("dead.test");
    expect(all).not.toMatch(/anna|berg|kim|lund/);
  });
});

it("does not draft a post again after 'Not an internship', or a second email to one company", () => {
  const store = new LiveQueueStore(path.join(dir, "batch.db"));
  const add = (p: ReturnType<typeof posting>) => store.enqueueDraft({ company: p.company, postingUrl: p.url, to: "a@b.test", provenance: "posting", verificationNote: "", gatePass: true, gateReasons: [], subject: "s", body: "b" });
  const [marked, waiting, fresh] = ["Marked", "Waiting", "Fresh"].map((c) => posting("Software Engineer Intern", c, `Write to jobs@${c.toLowerCase()}.test`));
  store.markWrong(add(marked!), "not_an_internship");
  add(waiting!);
  expect(pickForBatch([marked!, waiting!, fresh!], store, DEFAULT_PREFERENCES).map((p) => p.company)).toEqual(["Fresh"]);
  store.close();
});

it("refuses both local pages under a foreign host name, so a website cannot read the key of the buttons", async () => {
  const store = new LiveQueueStore(path.join(dir, "host.db"));
  const repairs = new RepairStore(path.join(dir, "repairs"));
  const servers = [await startApprovalServer({ store, port: 0, dryRun: true, dailyCap: 1, sessionToken: "SECRETKEY", repairs }), await startHealthServer({ store: repairs, port: 0, token: "SECRETKEY" })];
  const ask = (port: number, host: string, method = "GET") =>
    new Promise<{ status: number | undefined; body: string }>((resolve, reject) => {
      const req = http.request({ port, host: "127.0.0.1", path: "/", method, headers: { host } }, (res) => {
        let body = "";
        res.on("data", (c) => (body += c)).on("end", () => resolve({ status: res.statusCode, body }));
      });
      req.on("error", reject).end();
    });
  for (const server of servers) {
    const { port } = server.address() as { port: number };
    for (const host of ["evil.test", `evil.test:${port}`, "127.0.0.1.evil.test", "localhost.evil.test"]) {
      const res = await ask(port, host);
      expect(res.status).toBe(403);
      expect(res.body).not.toContain("SECRETKEY");
    }
    expect((await ask(port, "evil.test", "POST")).status).toBe(403);
    for (const host of [`127.0.0.1:${port}`, `localhost:${port}`]) expect((await ask(port, host)).status).toBe(200);
    server.closeAllConnections();
    server.close();
  }
  store.close();
}, 30_000);
