export type CheckResult = "pass" | "fail" | "unknown";

export interface Check {
  id: string;
  result: CheckResult;
  evidence: string;
  couldNot?: string;
}

export type TrustLevel =
  | "verified_at_source"
  | "checks_passed"
  | "unverified"
  | "high_risk";

export interface TrustReport {
  level: TrustLevel;
  checks: Check[];
  reasons: string[];
  postingHash: string;
  checkedAt: string;
}

export interface TrustPostingInput {
  id?: string;
  company: string;
  title: string;
  url: string;
  text: string;
  source?: "greenhouse" | "lever" | "company_api" | "hn" | "manual" | "fake";
  companyDomain?: string;
  careersUrl?: string;
  contactEmail?: string;
  claimsCompanyRecruiter?: boolean;
  postedAt?: string;
}
