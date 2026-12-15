import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { LiveQueueStore } from "../src/approval/queue.js";
import { findBestContact, rankContactTitle } from "../src/contacts/finder.js";

const alwaysValidMx = async () => ({ syntaxOk: true, mxOk: true, note: "MX ok" });
const alwaysDeadMx = async () => ({ syntaxOk: true, mxOk: false, note: "No MX" });

describe("Contact finder", () => {
  it("contact.ranking: recruiter > eng manager > founder (<50) > role mailbox", () => {
    const r = rankContactTitle("University Technical Recruiter", 200).score;
    const em = rankContactTitle("Engineering Manager", 200).score;
    const f = rankContactTitle("Founder & CTO", 20).score;
    const role = rankContactTitle(undefined, 200).score;

    expect(r).toBeGreaterThan(em);
    expect(em).toBeGreaterThan(f);
    expect(f).toBeGreaterThan(role);
  });

  it("contact.cooldown_90d: skips company contacted within 90 days", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sendoff-cd-"));
    const store = new LiveQueueStore(path.join(tmpDir, "sendoff.db"));
    store.markCompanyContacted("Acme");

    const res = await findBestContact({
      company: "Acme",
      companyDomain: "acme.test",
      postingText: "Email jobs@acme.test",
      verifyMx: alwaysValidMx,
      isOnCooldown: (c) => store.shouldSkipCompany(c, 90),
    });
    expect(res.status).toBe("cooldown_active");
    expect(res.best).toBeNull();
    store.close();
  });

  it("contact.do_not_contact: skips emails and domains in do_not_contact table", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sendoff-dnc-"));
    const store = new LiveQueueStore(path.join(tmpDir, "sendoff.db"));
    store.addDoNotContact("spam@acme.test", "opted out");

    const res = await findBestContact({
      company: "Acme",
      companyDomain: "acme.test",
      postingText: "Email spam@acme.test",
      verifyMx: alwaysValidMx,
      isDoNotContact: (e) => store.isDoNotContact(e),
    });
    // Does not guess unlisted role mailboxes when the only posting email is on DNC
    expect(res.status).toBe("no_contact_found");
    expect(res.best).toBeNull();
    store.close();
  });

  it("contact.no_contact_found: returns no_contact_found with applyLink when all providers fail", async () => {
    const res = await findBestContact({
      company: "GhostCo",
      companyDomain: "ghost.invalid",
      postingText: "Apply online only.",
      applyLink: "https://ghost.invalid/apply",
      verifyMx: alwaysDeadMx,
    });
    expect(res.status).toBe("no_contact_found");
    expect(res.best).toBeNull();
    expect(res.applyLink).toBe("https://ghost.invalid/apply");
  });

  it("contact.domain_mismatch_requires_confirm: flags domainMismatch when email domain != companyDomain", async () => {
    const res = await findBestContact({
      company: "Acme",
      companyDomain: "acme.test",
      postingText: "Send resume to hr@othercorp.test",
      verifyMx: alwaysValidMx,
    });
    expect(res.status).toBe("found");
    expect(res.best?.domainMismatch).toBe(true);
  });
});
