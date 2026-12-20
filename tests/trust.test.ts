import { describe, expect, it, vi } from "vitest";
import {
  checkLinkSafety,
  crossCheckCareersPage,
  scanScamLanguage,
} from "../src/trust/checks.js";
import { evaluateTrustLevel, runTrustReport } from "../src/trust/report.js";
import type { Check } from "../src/trust/types.js";

describe("Trust layer", () => {
  it("trust.level.rules: computes high_risk, verified_at_source, checks_passed, unverified", () => {
    const base: Check[] = [
      { id: "check_source", result: "unknown", evidence: "hn", couldNot: "not company" },
      { id: "cross_check_careers_page", result: "pass", evidence: "ok" },
      { id: "check_domain", result: "pass", evidence: "ok" },
      { id: "check_contact_domain", result: "unknown", evidence: "none", couldNot: "none" },
      { id: "scan_scam_language", result: "pass", evidence: "ok" },
      { id: "check_link_safety", result: "pass", evidence: "ok" },
      { id: "check_staleness", result: "pass", evidence: "ok" },
    ];
    expect(evaluateTrustLevel(base, [], [])).toBe("checks_passed");

    const verified = base.map((c) =>
      c.id === "check_source" ? { ...c, result: "pass" as const } : c,
    );
    expect(evaluateTrustLevel(verified, [], [])).toBe("verified_at_source");

    expect(evaluateTrustLevel(base, ["Asks for payment"], [])).toBe("high_risk");
    expect(evaluateTrustLevel(base, [], ["f1", "f2"])).toBe("high_risk");

    const linkFail = base.map((c) =>
      c.id === "check_link_safety" ? { ...c, result: "fail" as const } : c,
    );
    expect(evaluateTrustLevel(linkFail, [], [])).toBe("high_risk");

    const unverified = base.map((c) =>
      c.id === "cross_check_careers_page"
        ? { ...c, result: "unknown" as const, couldNot: "missing" }
        : c,
    );
    expect(evaluateTrustLevel(unverified, [], [])).toBe("unverified");
  });

  it("trust.scam.hard_indicators: flags fee, sensitive info, Telegram/WhatsApp, no-interview promise", async () => {
    for (const sample of [
      "Pay a refundable registration fee of $50 to start.",
      "Send your passport scan and bank details before the interview.",
      "Contact only via Telegram for onboarding.",
      "You are selected without interview for guaranteed placement.",
    ]) {
      const res = await scanScamLanguage(sample);
      expect(res.check.result).toBe("fail");
      expect(res.hardFlags.length).toBeGreaterThan(0);
    }
  });

  it("trust.scam.legit_tricky_not_flagged: tuition reimbursement and legitimate stipends pass", async () => {
    const res = await scanScamLanguage(
      "Acme Robotics offers $32/hr plus $2,000 tuition reimbursement and relocation stipend. Apply via Greenhouse.",
    );
    expect(res.check.result).toBe("pass");
    expect(res.hardFlags).toEqual([]);
    expect(res.softFlags).toEqual([]);
  });

  it("trust.cross_check.thresholds: >=0.6 pass, <=0.3 fail, middle unknown", async () => {
    const passRes = await crossCheckCareersPage("Acme", "Software Engineer Intern Summer 2026", {
      careersUrl: "https://acme.test/careers",
      fetchPage: async () => ({
        ok: true,
        text: "<h1>Software Engineer</h1>\n<p>Product Designer</p>",
      }),
    });
    expect(passRes.result).toBe("pass");

    const failRes = await crossCheckCareersPage("Acme", "Backend Distributed Systems Intern", {
      careersUrl: "https://acme.test/careers",
      fetchPage: async () => ({
        ok: true,
        text: "<h1>Office Manager</h1>\n<p>Sales Lead</p>",
      }),
    });
    expect(failRes.result).toBe("fail");

    const midRes = await crossCheckCareersPage("Acme", "Software Backend Systems", {
      careersUrl: "https://acme.test/careers",
      fetchPage: async () => ({
        ok: true,
        text: "<h1>Software Systems Architect</h1>",
      }),
    });
    expect(midRes.result).toBe("unknown");
  });

  it("trust.link.shortener_and_redirects: blocks shorteners and off-domain redirects", async () => {
    const shortener = await checkLinkSafety("https://bit.ly/3abc", "acme.test");
    expect(shortener.result).toBe("fail");

    const redirectOff = await checkLinkSafety("https://acme.test/apply", "acme.test", {
      headFetch: async () => ({ status: 302, location: "https://evil-phish.test/steal" }),
    });
    expect(redirectOff.result).toBe("fail");

    const okAts = await checkLinkSafety("https://boards.greenhouse.io/acme/jobs/123", "acme.test", {
      headFetch: async () => ({ status: 200 }),
    });
    expect(okAts.result).toBe("pass");
  });

  it("trust.cache.no_second_model_call: caches TrustReport by postingHash", async () => {
    const classifier = vi.fn(async () => ({ flags: ["ambiguous"], confidence: 0.5 }));
    const cache = new Map();
    const input = {
      company: "Acme",
      title: "Backend Intern",
      url: "https://acme.test/jobs/1",
      companyDomain: "acme.test",
      text: "Limited seats! Apply for Backend Intern at Acme.",
      source: "hn" as const,
    };
    const deps = {
      resolveDns: async () => ["1.2.3.4"],
      resolveMx: async () => [{ exchange: "mx.acme.test" }],
      checkTls: async () => true,
      fetchRdap: async () => null,
    };
    const linkOpts = { headFetch: async () => ({ status: 200 }) };

    await runTrustReport(input, { cache, domainDeps: deps, linkOpts, ambiguousClassifier: classifier });
    await runTrustReport(input, { cache, domainDeps: deps, linkOpts, ambiguousClassifier: classifier });
    expect(classifier).toHaveBeenCalledTimes(1);
  });

  it("catches urgent instant-acceptance no-interview-needed scam phrasing (ho_scam_soft_2 regression)", async () => {
    const out = await scanScamLanguage(
      "Urgent final call — only 1 slot remaining, offer expires tonight! Stealth confidential company, no interview needed, instant acceptance upon reply.",
    );
    expect(out.hardFlags.length).toBeGreaterThan(0);
    expect(out.softFlags.length).toBeGreaterThanOrEqual(2);
    expect(out.check.result).toBe("fail");
  });
});
