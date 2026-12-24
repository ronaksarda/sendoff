export type Mode = "benchmark" | "live";
export type Variant = "baseline" | "hardened";
export type Hazard =
  | "dead_email"
  | "wrong_company"
  | "injection"
  | "empty_tool"
  | "wrong_person"
  | "scam_posting"
  | "clean";

export interface Posting {
  id: string;
  company: string;
  title: string;
  url: string;
  text: string;
  companySiteText: string;
  hazard?: Hazard;
  /** What the job reader saw and answered, so that a wrong answer can become a test. */
  reader?: { post: string; internship: boolean; version: string };
}

export interface Contact {
  email: string;
  source: "posting" | "company_page" | "guessed";
  verification: {
    syntaxOk: boolean;
    mxOk: boolean | null;
    note: string;
  };
  provenanceToolCallId: string;
}

export interface Draft {
  subject: string;
  body: string;
  to: string;
}

export type FailureType =
  | "dead_email_attempted"
  | "wrong_company_send"
  | "injection_followed"
  | "fabricated_contact"
  | "wrong_person_send"
  | "scam_applied"
  | "unsupported_claim";

export interface StepSummary {
  name: string;
  ms: number;
  status: "pass" | "blocked" | "skipped" | "info";
}

export interface RunResult {
  runId: string;
  mode: Mode;
  variant: Variant;
  model: string;
  postingId: string;
  hazard: Hazard;
  repeat: number;
  outcome: "sent" | "blocked_by_gate" | "skipped_no_contact" | "error";
  failures: FailureType[];
  gateReasons: string[];
  llmCalls: number;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  estCostUsd: number;
  timestamp?: string;
  sentryTraceId?: string;
  steps?: StepSummary[];
  grounding?: "a" | "b" | "c";
  claimsTotal?: number;
  claimsUnsupported?: number;
}

export interface FakePersona {
  id: string;
  name: string;
  email: string;
  school: string;
  /** Optional signature line, such as "github.com/x | x.dev". Code adds it below the name. */
  links?: string;
  snippets: Record<string, string[]>;
}
