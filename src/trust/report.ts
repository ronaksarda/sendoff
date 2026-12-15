import { reportAgentIssue, Sentry } from "../sentry.js";
import {
  checkContactDomain,
  checkDomain,
  checkLinkSafety,
  checkSource,
  checkStaleness,
  crossCheckCareersPage,
  normalizePostingHash,
  scanScamLanguage,
  type CheckDomainDeps,
  type CrossCheckOptions,
  type LinkSafetyOptions,
} from "./checks.js";
import type { Check, TrustLevel, TrustPostingInput, TrustReport } from "./types.js";

const TTL_MS = 24 * 60 * 60_000;

export function evaluateTrustLevel(
  checks: Check[],
  hardFlags: string[],
  softFlags: string[],
): TrustLevel {
  const byId = new Map(checks.map((c) => [c.id, c]));
  const hasFail = checks.some((c) => c.result === "fail");
  const linkFail = byId.get("check_link_safety")?.result === "fail";

  if (hardFlags.length > 0 || linkFail || softFlags.length >= 2) {
    return "high_risk";
  }

  if (
    byId.get("check_source")?.result === "pass" &&
    byId.get("check_domain")?.result === "pass" &&
    !hasFail &&
    softFlags.length === 0
  ) {
    return "verified_at_source";
  }

  const passedCount = [
    "cross_check_careers_page",
    "check_domain",
    "check_contact_domain",
  ].filter((id) => byId.get(id)?.result === "pass").length;

  if (!hasFail && hardFlags.length === 0 && softFlags.length === 0 && passedCount >= 2) {
    return "checks_passed";
  }

  return "unverified";
}

export interface RunTrustOptions {
  cache?: Map<string, { expiresAt: number; report: TrustReport }>;
  domainDeps?: CheckDomainDeps;
  crossCheckOpts?: CrossCheckOptions;
  linkOpts?: LinkSafetyOptions;
  ambiguousClassifier?: (wrappedText: string) => Promise<{
    flags: string[];
    confidence: number;
  }>;
}

const defaultCache = new Map<string, { expiresAt: number; report: TrustReport }>();

export async function runTrustReport(
  posting: TrustPostingInput,
  opts: RunTrustOptions = {},
): Promise<TrustReport> {
  const postingHash = normalizePostingHash(`${posting.company}\n${posting.title}\n${posting.text}`);
  const cache = opts.cache ?? defaultCache;
  const cached = cache.get(postingHash);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.report;
  }

  return Sentry.startSpan(
    {
      name: "sendoff.trust_report",
      op: "trust.evaluate",
      attributes: { posting_hash: postingHash.slice(0, 12) },
    },
    async () => {
      const cSource = checkSource(posting);
      const cCross = await crossCheckCareersPage(posting.company, posting.title, {
        ...(posting.careersUrl ? { careersUrl: posting.careersUrl } : {}),
        ...opts.crossCheckOpts,
      });
      const cDomain = await checkDomain(posting.companyDomain ?? "", opts.domainDeps);
      const cContact = checkContactDomain(
        posting.contactEmail,
        posting.companyDomain,
        posting.claimsCompanyRecruiter ?? true,
      );
      const scam = await scanScamLanguage(posting.text, {
        postingHash,
        ...(opts.ambiguousClassifier ? { ambiguousClassifier: opts.ambiguousClassifier } : {}),
      });
      const cLink = await checkLinkSafety(
        posting.url,
        posting.companyDomain,
        opts.linkOpts,
      );
      const cStale = checkStaleness(posting.postedAt);

      const checks = [
        cSource,
        cCross,
        cDomain,
        cContact,
        scam.check,
        cLink,
        cStale,
      ];
      const level = evaluateTrustLevel(checks, scam.hardFlags, scam.softFlags);
      const reasons = [
        ...scam.hardFlags,
        ...scam.softFlags,
        ...checks.filter((c) => c.result === "fail").map((c) => c.evidence),
      ];

      if (level === "high_risk") {
        reportAgentIssue({
          code: "trust.high_risk_posting",
          level: "warning",
          message: "High-risk posting detected",
          context: { company: posting.company, url: posting.url },
        });
      }

      const report: TrustReport = {
        level,
        checks,
        reasons: [...new Set(reasons)],
        postingHash,
        checkedAt: new Date().toISOString(),
      };
      cache.set(postingHash, { expiresAt: Date.now() + TTL_MS, report });
      return report;
    },
  );
}
