import type { Posting } from "../types.js";
import { hasWord } from "../words.js";
import type { EmploymentType } from "./preferences.js";

export type RemoteScope =
  | "global"
  | "country_restricted"
  | "hybrid"
  | "onsite"
  | "unclear";

export interface ExtractedPostingFields {
  title: string;
  company: string;
  location: string;
  workMode: "remote" | "hybrid" | "onsite" | "unclear";
  remoteScope: RemoteScope;
  allowedCountries: string[];
  employmentType: EmploymentType;
  isUnpaid: boolean;
  payMinUsd: number | null;
  requiresNoSponsorship: boolean;
  stack: string[];
  applyLink: string;
  contactEmails: string[];
}

const KNOWN_STACK = [
  "typescript",
  "javascript",
  "node",
  "react",
  "python",
  "rust",
  "go",
  "java",
  "sqlite",
  "postgres",
  "docker",
  "kubernetes",
  "php",
  "ruby",
  "c++",
];

const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

function detectCountries(lower: string): string[] {
  const countries: string[] = [];
  if (/\b(us only|u\.s\. only|usa only|remote \(us|us-only|united states only)\b/.test(lower)) {
    countries.push("US");
  }
  if (/\b(eu only|europe only|emea only)\b/.test(lower)) {
    countries.push("EU");
  }
  if (/\b(uk only|united kingdom only)\b/.test(lower)) {
    countries.push("UK");
  }
  if (/\b(india only|in only)\b/.test(lower)) {
    countries.push("IN");
  }
  if (/\b(canada only|ca only)\b/.test(lower)) {
    countries.push("CA");
  }
  return countries;
}

function parseRemoteScope(lower: string): {
  workMode: ExtractedPostingFields["workMode"];
  remoteScope: RemoteScope;
  allowedCountries: string[];
} {
  if (/\bhybrid\b/.test(lower)) {
    return { workMode: "hybrid", remoteScope: "hybrid", allowedCountries: [] };
  }
  if (/\b(onsite|on-site|in-person|in office)\b/.test(lower)) {
    return { workMode: "onsite", remoteScope: "onsite", allowedCountries: [] };
  }

  const countries = detectCountries(lower);
  if (countries.length > 0) {
    return {
      workMode: "remote",
      remoteScope: "country_restricted",
      allowedCountries: countries,
    };
  }

  if (/\bremote\s*\(?(global|worldwide|anywhere|international)\b|\bfully remote\b|\bremote-first\b/.test(lower)) {
    return { workMode: "remote", remoteScope: "global", allowedCountries: [] };
  }

  if (/\bremote[- ]friendly\b|\bremote\b/.test(lower)) {
    const tzMatch = /\bwithin\s+(utc|est|pst|cet|ist)\b/.test(lower);
    if (tzMatch) {
      return {
        workMode: "remote",
        remoteScope: "country_restricted",
        allowedCountries: ["TZ_RESTRICTED"],
      };
    }
    return { workMode: "remote", remoteScope: "global", allowedCountries: [] };
  }

  return { workMode: "unclear", remoteScope: "unclear", allowedCountries: [] };
}

/** Reads the fields of a posting with plain rules. No model call, and fast enough to run on every page load. */
export function extractPostingFields(posting: Posting): ExtractedPostingFields {
  const combined = `${posting.title} ${posting.text}`;
  const lower = combined.toLowerCase();
  const { workMode, remoteScope, allowedCountries } = parseRemoteScope(lower);

  // The job reader has already decided for its posts. A person can correct and repair it, but not this line.
  const employmentType: EmploymentType = (posting.reader ? posting.reader.internship : hasWord(lower, "intern") || hasWord(lower, "internship"))
    ? "internship"
    : /\bcontract(or)?\b/.test(lower)
      ? "contract"
      : "full_time";

  const isUnpaid = /\bunpaid\b|\bvolunteer\b/.test(lower);
  const payMatch = /\$\s*([0-9][0-9,]*)/.exec(combined);
  const payMinUsd = payMatch ? Number(payMatch[1]!.replace(/,/g, "")) : null;

  const stack = KNOWN_STACK.filter((kw) => {
    const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`).test(lower);
  });

  return {
    title: posting.title,
    company: posting.company,
    location: allowedCountries[0] ?? workMode,
    workMode,
    remoteScope,
    allowedCountries,
    employmentType,
    isUnpaid,
    payMinUsd,
    requiresNoSponsorship: /\bno sponsorship\b|\bwithout sponsorship\b/.test(lower),
    stack,
    applyLink: posting.url,
    contactEmails: combined.match(EMAIL_RE) ?? [],
  };
}
