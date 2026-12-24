import { Sentry } from "../sentry.js";
import type { Posting } from "../types.js";
import type { ExtractedPostingFields } from "./extractor.js";
import { hasWord } from "../words.js";
import type { UserPreferences } from "./preferences.js";

export interface MatchDecision {
  postingId: string;
  passed: boolean;
  score: number;
  reason: string;
  hideReasons: string[];
  badges: string[];
  matchedSkills: string[];
  ruleChecks: Array<{ rule: string; passed: boolean; detail: string }>;
}

const CLOSED_POSTING_RE =
  /\b(applications?\s+closed|position\s+filled|no\s+longer\s+accepting|hiring\s+paused)\b/i;

/**
 * Returns true when a posting header announces applications are closed/filled.
 */
export function isClosedPostingText(company: string, text: string): boolean {
  return CLOSED_POSTING_RE.test(`${company} ${text.slice(0, 140)}`.toLowerCase());
}

/**
 * Deterministic hard-filter + soft-score matcher with Sentry filter_decision spans.
 */
export function evaluatePostingMatch(
  posting: Posting,
  fields: ExtractedPostingFields,
  prefs: UserPreferences,
): MatchDecision {
  const ruleChecks: MatchDecision["ruleChecks"] = [];
  const hideReasons: string[] = [];
  const badges: string[] = [fields.workMode, fields.remoteScope];

  const lowerCompany = posting.company.toLowerCase();
  const lowerHead = `${posting.company} ${posting.text.slice(0, 140)}`.toLowerCase();

  // 0. Noise / HN applicant reply / closed posting filter
  const isClosed = isClosedPostingText(posting.company, posting.text);
  const isNoise =
    isClosed ||
    /^(hi|hello|hey)[\s,.!]|^seeking work\b|^location:\s/i.test(posting.company.trim()) ||
    /came across your .* post|read your post about|i am definitely interested in|looking for (an |a )?(swe|software|ai).*internship/i.test(lowerHead);
  ruleChecks.push({
    rule: "noise_filter",
    passed: !isNoise,
    detail: isClosed
      ? "Closed / filled posting"
      : isNoise
        ? "Applicant reply / non-hiring comment"
        : "Valid hiring post",
  });
  if (isNoise) {
    hideReasons.push(
      isClosed ? "Closed / non-hiring post" : "Applicant reply / non-hiring post",
    );
  }

  // 1. Work mode
  let workModeOk = true;
  if (prefs.workMode === "remote_only") {
    workModeOk = fields.workMode === "remote" || fields.remoteScope === "unclear";
  } else if (prefs.workMode === "remote_or_hybrid") {
    workModeOk = fields.workMode !== "onsite";
  }
  ruleChecks.push({
    rule: "work_mode",
    passed: workModeOk,
    detail: `Posting workMode=${fields.workMode}, pref=${prefs.workMode}`,
  });
  if (!workModeOk) {
    hideReasons.push(`Work mode is ${fields.workMode} (pref: ${prefs.workMode})`);
  }

  // 2. Remote country eligibility
  let countryOk = true;
  if (fields.remoteScope === "country_restricted") {
    const userCountries = new Set(prefs.allowedCountries.map((c) => c.toUpperCase()));
    countryOk = fields.allowedCountries.some((c) =>
      userCountries.has(c.toUpperCase()),
    );
  }
  ruleChecks.push({
    rule: "remote_country",
    passed: countryOk,
    detail:
      fields.allowedCountries.length > 0
        ? `Allowed: ${fields.allowedCountries.join(", ")}`
        : `Scope: ${fields.remoteScope}`,
  });
  if (!countryOk) {
    hideReasons.push(
      `Remote restricted to ${fields.allowedCountries.join(", ")} (yours: ${prefs.allowedCountries.join(", ")})`,
    );
  }

  if (fields.remoteScope === "unclear") {
    badges.push("Remote unclear");
  }

  // 3. Role exclude/include
  const excludedRole = prefs.rolesExclude.find((kw) => hasWord(posting.title, kw));
  const roleOk = !excludedRole;
  ruleChecks.push({
    rule: "role_exclude",
    passed: roleOk,
    detail: excludedRole ? `Excluded keyword: ${excludedRole}` : "Role allowed",
  });
  if (!roleOk) {
    hideReasons.push(`Role matches excluded keyword "${excludedRole}"`);
  }

  // 4. Employment type
  const typeOk = prefs.employmentTypes.includes(fields.employmentType);
  ruleChecks.push({
    rule: "employment_type",
    passed: typeOk,
    detail: `Type: ${fields.employmentType}`,
  });
  if (!typeOk) {
    hideReasons.push(`Employment type ${fields.employmentType} not selected`);
  }

  // 5. Pay / Unpaid
  const payOk =
    (!fields.isUnpaid || prefs.allowUnpaid) &&
    (fields.payMinUsd === null || fields.payMinUsd >= prefs.minStipendUsd);
  ruleChecks.push({
    rule: "pay",
    passed: payOk,
    detail: fields.isUnpaid ? "Unpaid" : `Pay: ${fields.payMinUsd ?? "unspecified"}`,
  });
  if (!payOk) {
    hideReasons.push(
      fields.isUnpaid ? "Unpaid role" : `Pay below $${prefs.minStipendUsd}`,
    );
  }

  // 6. Stack avoid & must-have
  const avoidedStack = prefs.stackAvoid.find((s) =>
    fields.stack.includes(s.toLowerCase()),
  );
  const missingMust = prefs.stackMustHave.filter(
    (s) => !fields.stack.includes(s.toLowerCase()),
  );
  const stackOk = !avoidedStack && missingMust.length === 0;
  ruleChecks.push({
    rule: "stack",
    passed: stackOk,
    detail: avoidedStack
      ? `Avoided stack: ${avoidedStack}`
      : missingMust.length > 0
        ? `Missing must-have: ${missingMust.join(", ")}`
        : "Stack ok",
  });
  if (!stackOk) {
    hideReasons.push(
      avoidedStack
        ? `Uses avoided stack: ${avoidedStack}`
        : `Missing must-have stack: ${missingMust.join(", ")}`,
    );
  }

  // 7. Company avoid & sponsorship
  const companyAvoided = prefs.avoidCompanies.some(
    (c) => c.toLowerCase() === lowerCompany,
  );
  const sponsorBlocked = prefs.needsSponsorship && fields.requiresNoSponsorship;
  const companyOk = !companyAvoided && !sponsorBlocked;
  ruleChecks.push({
    rule: "company_and_auth",
    passed: companyOk,
    detail: companyAvoided
      ? "Avoided company"
      : sponsorBlocked
        ? "No sponsorship offered"
        : "OK",
  });
  if (!companyOk) {
    hideReasons.push(
      companyAvoided ? "Company in avoid list" : "No visa sponsorship",
    );
  }

  const passed = hideReasons.length === 0;

  // Deterministic soft score 0..100
  const matchedSkills = fields.stack.filter((s) =>
    prefs.stackNiceToHave.map((x) => x.toLowerCase()).includes(s),
  );
  const roleHits = prefs.rolesInclude.filter((kw) =>
    // "engineer" also stands for "engineering", and "intern" for "internship", but never for "internal".
    [kw, `${kw}ing`, `${kw}ship`].some((form) => hasWord(posting.title, form)),
  );
  const isDream = prefs.dreamCompanies.some(
    (c) => c.toLowerCase() === lowerCompany,
  );

  let score = 25;
  const extractedEmails = (posting as Posting & { extractedEmails?: string[] }).extractedEmails ?? [];
  const hasDirectEmail =
    extractedEmails.length > 0 ||
    /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/.test(posting.text);
  const isStartupDirect =
    /\b(founder|co-?founder|ceo|cto|yc|y combinator|seed|series a|small team|founding)\b/i.test(
      `${posting.text} ${posting.companySiteText}`,
    );
  const isAtsHost = /greenhouse\.io|lever\.co|ashbyhq\.com|workday|icims|smartrecruiters/i.test(
    posting.url,
  );

  if (hasDirectEmail) {
    score += 35;
    badges.push("Direct Email");
  } else if (isAtsHost) {
    score -= 15;
    badges.push("ATS Only (No Email)");
  }
  if (isStartupDirect) score += 15;
  score += Math.min(20, matchedSkills.length * 7);
  score += Math.min(10, roleHits.length * 5);
  if (isDream) score += 10;
  if (fields.remoteScope === "global") score += 5;
  score = Math.min(100, Math.max(0, score));

  const reasonParts: string[] = [];
  reasonParts.push(
    hasDirectEmail
      ? "Direct email reachable"
      : isAtsHost
        ? "ATS portal only (no direct email)"
        : "No direct email listed",
  );
  if (isStartupDirect) reasonParts.push("Startup/founder access");
  if (matchedSkills.length > 0) {
    reasonParts.push(`Skills: ${matchedSkills.join(", ")}`);
  }
  reasonParts.push(`Scope: ${fields.remoteScope}`);
  const reason = passed ? reasonParts.join(" · ") : hideReasons[0]!;

  Sentry.startSpan(
    {
      name: "filter_decision",
      op: "agent.filter",
      attributes: {
        rule: passed ? "all_passed" : hideReasons[0]!,
        result: passed ? "pass" : "hide",
        "filter.remote_scope": fields.remoteScope,
      },
    },
    () => undefined,
  );

  return {
    postingId: posting.id,
    passed,
    score,
    reason,
    hideReasons,
    badges,
    matchedSkills,
    ruleChecks,
  };
}
