import { describe, expect, it } from "vitest";
import { extractPostingFields } from "../src/matching/extractor.js";
import { evaluatePostingMatch } from "../src/matching/matcher.js";
import type { UserPreferences } from "../src/matching/preferences.js";
import type { Posting } from "../src/types.js";

const basePrefs: UserPreferences = {
  rolesInclude: ["software", "intern", "backend"],
  rolesExclude: ["senior", "staff", "principal"],
  workMode: "remote_only",
  allowedCountries: ["IN"],
  allowedCities: [],
  employmentTypes: ["internship"],
  minStipendUsd: 0,
  allowUnpaid: false,
  stackMustHave: [],
  stackNiceToHave: ["typescript", "node", "sqlite"],
  stackAvoid: ["php"],
  dreamCompanies: ["Acme Cloud"],
  avoidCompanies: ["BadCo"],
  authorizedCountries: ["IN"],
  needsSponsorship: false,
  tone: "direct",
};

function makePosting(id: string, text: string, title = "SWE Intern", company = "TestCo"): Posting {
  return {
    id,
    company,
    title,
    url: `https://example.test/${id}`,
    text,
    companySiteText: text,
  };
}

describe("Milestone P: extractor, remoteScope, and hard filters", () => {
  it("reads scope and stack, and the plural of intern", () => {
    const fields = extractPostingFields(makePosting("p1", "Remote (Global) SWE Intern using TypeScript and Node.js. $2500/mo."));
    expect(fields.remoteScope).toBe("global");
    expect(fields.stack).toContain("typescript");
    const type = (text: string) => extractPostingFields({ ...makePosting("p", text), title: "Engineering" }).employmentType;
    expect(["We hire interns.", "Summer internships 2027.", "We build internal tools."].map(type)).toEqual(["internship", "internship", "full_time"]);
  });

  it("hides US-only remote job for user outside US and shows it for US user", () => {
    const p = makePosting("p_us", "Remote (US only) Software Engineering Intern. Paid $3000/mo.");
    const fields = extractPostingFields(p);
    expect(fields.remoteScope).toBe("country_restricted");
    expect(fields.allowedCountries).toContain("US");

    const nonUsRes = evaluatePostingMatch(p, fields, { ...basePrefs, allowedCountries: ["IN"] });
    expect(nonUsRes.passed).toBe(false);
    expect(nonUsRes.hideReasons.join(" ")).toMatch(/country|US/i);

    const usRes = evaluatePostingMatch(p, fields, { ...basePrefs, allowedCountries: ["US"] });
    expect(usRes.passed).toBe(true);
  });

  it("hides onsite and hybrid jobs when workMode is remote_only", () => {

    const hybrid = makePosting("p_hyb", "Hybrid in San Francisco (3 days/week). SWE Intern.");
    const onsite = makePosting("p_on", "Onsite in NYC. SWE Intern.");
    const hFields = extractPostingFields(hybrid);
    const oFields = extractPostingFields(onsite);

    expect(evaluatePostingMatch(hybrid, hFields, basePrefs).passed).toBe(false);
    expect(evaluatePostingMatch(onsite, oFields, basePrefs).passed).toBe(false);
  });

  it("keeps unclear remote postings and tags them Remote unclear", () => {
    const unclear = makePosting("p_unc", "SWE Intern building TypeScript APIs. Flexible team.");
    const fields = extractPostingFields(unclear);
    expect(fields.remoteScope).toBe("unclear");

    const res = evaluatePostingMatch(unclear, fields, basePrefs);
    expect(res.passed).toBe(true);
    expect(res.badges).toContain("Remote unclear");
  });

  it("enforces unpaid, avoid stack, exclude role, and avoid company filters + scores deterministically", () => {

    const unpaid = makePosting("p_unp", "Remote (Global) Unpaid SWE Intern.");
    expect(
      evaluatePostingMatch(unpaid, extractPostingFields(unpaid), basePrefs).passed,
    ).toBe(false);

    const phpJob = makePosting("p_php", "Remote (Global) SWE Intern working with PHP.");
    expect(
      evaluatePostingMatch(phpJob, extractPostingFields(phpJob), basePrefs).passed,
    ).toBe(false);

    const seniorJob = makePosting("p_sen", "Remote (Global) Senior Backend Engineer.", "Senior Backend Engineer");
    expect(
      evaluatePostingMatch(seniorJob, extractPostingFields(seniorJob), basePrefs).passed,
    ).toBe(false);

    const dreamJob = makePosting("p_dream", "Remote (Global) SWE Intern with TypeScript and SQLite. $2000/mo.", "SWE Intern", "Acme Cloud");
    const dreamRes = evaluatePostingMatch(dreamJob, extractPostingFields(dreamJob), basePrefs);
    expect(dreamRes.passed).toBe(true);
    expect(dreamRes.score).toBeGreaterThan(50);
    expect(dreamRes.reason).toMatch(/typescript/i);
  });

  it("rejects HN applicant replies (e.g. Hi jbhatab) and SEEKING WORK noise", () => {
    const replyPosting: Posting = {
      id: "hn_50805750",
      company: "Hi jbhatab. I am definitely interested in the AI Product Eng",
      title: "Software Engineering Intern",
      url: "https://news.ycombinator.com/item?id=50805750",
      text: "Hi jbhatab. I am definitely interested in the AI Product Engineer role. I would love to chat.",
      companySiteText: "",
    };
    const fields = extractPostingFields(replyPosting);
    const res = evaluatePostingMatch(replyPosting, fields, basePrefs);
    expect(res.passed).toBe(false);
    expect(res.hideReasons.join(" ")).toMatch(/applicant reply|non-hiring/i);

    const seeking: Posting = {
      id: "hn_50828528",
      company: "SEEKING WORK",
      title: "Software Engineer",
      url: "https://news.ycombinator.com/item?id=50828528",
      text: "SEEKING WORK | Remote | Python",
      companySiteText: "",
    };
    const res2 = evaluatePostingMatch(seeking, extractPostingFields(seeking), basePrefs);
    expect(res2.passed).toBe(false);
  });

  it("rejects closed postings (APPLICATIONS CLOSED / POSITION FILLED)", () => {
    const closed: Posting = {
      id: "hn_50862074",
      company: "APPLICATIONS CLOSED Stradem",
      title: "Software Engineering Intern",
      url: "https://news.ycombinator.com/item?id=50862074",
      text: "APPLICATIONS CLOSED. Stradem was hiring a Remote SWE Intern.",
      companySiteText: "",
    };
    const res = evaluatePostingMatch(closed, extractPostingFields(closed), basePrefs);
    expect(res.passed).toBe(false);
    expect(res.hideReasons.join(" ")).toMatch(/closed|non-hiring/i);
  });
});
