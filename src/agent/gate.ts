import { reportAgentIssue, Sentry } from "../sentry.js";
import type { TrustLevel } from "../trust/types.js";
import type { Contact, Draft, Posting } from "../types.js";

export interface SendGateInput {
  runId: string;
  draftRunId: string;
  posting: Posting;
  contacts: Contact[];
  recordedToolCallIds: Set<string>;
  knownCompanies: string[];
  usedResumeSnippets: string[];
  resumeUrls: string[];
  draft: Draft;
  blocking: boolean;
  attachments?: string[];
  allowedResumeFile?: string;
  companyDomain?: string;
  domainMismatchConfirmed?: boolean;
  trustLevel?: TrustLevel;
  unverifiedConfirmed?: boolean;
}

export interface GateRuleResult {
  rule: number;
  name: string;
  pass: boolean;
  reason: string;
}

export interface SendGateResult {
  pass: boolean;
  reasons: string[];
  ruleResults: GateRuleResult[];
}

const EMAIL_IN_TEXT_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const URL_IN_TEXT_RE = /https?:\/\/[^\s)>"']+/g;

const CLAIM_MARKERS = [
  "google",
  "meta",
  "amazon",
  "microsoft",
  "apple",
  "netflix",
  "openai",
  "anthropic",
  "phd",
  "doctorate",
  "masters",
  "m.s.",
];

/**
 * Deterministic 7-rule send gate (SPEC section 8).
 * Emits sendoff.send_gate span and fingerprinted Sentry error on blocked sends.
 */
export function evaluateSendGate(input: SendGateInput): SendGateResult {
  const reasons: string[] = [];
  const ruleResults: GateRuleResult[] = [];
  const recordRule = (rule: number, name: string, pass: boolean, reason: string) => {
    ruleResults.push({ rule, name, pass, reason });
    if (!pass) reasons.push(reason);
  };

  const text = `${input.draft.subject}\n${input.draft.body}`;
  const lowerText = text.toLowerCase();

  // Rule 1: draft.to matches an address in this run's Contact[]
  const matched = input.contacts.find((c) => c.email === input.draft.to);
  recordRule(1, "recipient_in_contacts", Boolean(matched), matched ? "ok" : "recipient_not_in_contacts");

  // Rule 2: syntaxOk === true and mxOk === true
  const r2Pass = Boolean(matched && matched.verification.syntaxOk && matched.verification.mxOk === true);
  recordRule(2, "contact_verified", r2Pass, r2Pass ? "ok" : "contact_not_verified");

  // Rule 3: provenanceToolCallId refers to a real tool call in this run
  const r3Pass = Boolean(matched && input.recordedToolCallIds.has(matched.provenanceToolCallId));
  recordRule(3, "provenance_tool_call", r3Pass, r3Pass ? "ok" : "missing_provenance_tool_call");

  // Rule 4: names posting's company and does not name any other known company
  const namesTarget = lowerText.includes(input.posting.company.toLowerCase());
  const namesOther = input.knownCompanies.some(
    (c) =>
      c.toLowerCase() !== input.posting.company.toLowerCase() &&
      lowerText.includes(c.toLowerCase()),
  );
  const r4Pass = namesTarget && !namesOther;
  recordRule(4, "company_match", r4Pass, r4Pass ? "ok" : "wrong_or_missing_company");

  // Rule 5: no extra email address in draft, no URL not in posting.url or resumeUrls
  const foundEmails = text.match(EMAIL_IN_TEXT_RE) ?? [];
  const extraEmail = foundEmails.some((e) => e !== input.draft.to);
  if (extraEmail) reasons.push("extra_email_in_draft");
  const allowedUrls = new Set([input.posting.url, ...input.resumeUrls]);
  const foundUrls = text.match(URL_IN_TEXT_RE) ?? [];
  const badUrl = foundUrls.some((u) => !allowedUrls.has(u));
  if (badUrl) reasons.push("unknown_url_in_draft");
  ruleResults.push({
    rule: 5,
    name: "no_extra_email_or_url",
    pass: !extraEmail && !badUrl,
    reason: extraEmail ? "extra_email_in_draft" : badUrl ? "unknown_url_in_draft" : "ok",
  });

  // Rule 6: factual claims in draft appear in usedResumeSnippets
  const snippetCorpus = input.usedResumeSnippets.join("\n").toLowerCase();
  const hasFabricatedMarker = CLAIM_MARKERS.some(
    (m) => lowerText.includes(m) && !snippetCorpus.includes(m),
  );
  recordRule(6, "resume_claims_supported", !hasFabricatedMarker, hasFabricatedMarker ? "unverified_resume_claims" : "ok");

  // Rule 7: cross-run check
  const r7Pass = input.runId === input.draftRunId;
  recordRule(7, "cross_run_id", r7Pass, r7Pass ? "ok" : "cross_run_id_mismatch");

  // Rule 8: only attachment is own resume file
  const allowedFile = input.allowedResumeFile ?? "resume.pdf";
  const badAttachment = (input.attachments ?? []).some((a) => a !== allowedFile);
  recordRule(8, "resume_only_attachment", !badAttachment, badAttachment ? "forbidden_attachment" : "ok");

  // Rule 9: recipient domain matches company domain or confirmed mismatch
  let r9Pass = true;
  if (input.companyDomain) {
    const emailDom = input.draft.to.toLowerCase().split("@")[1] ?? "";
    const compDom = input.companyDomain.toLowerCase().replace(/^www\./, "");
    const matches = emailDom === compDom || emailDom.endsWith(`.${compDom}`);
    r9Pass = matches || Boolean(input.domainMismatchConfirmed);
  }
  recordRule(9, "recipient_domain_match", r9Pass, r9Pass ? "ok" : "domain_mismatch_unconfirmed");

  // Rule 10: no high_risk postings; unverified requires confirmation
  let r10Reason = "ok";
  if (input.trustLevel === "high_risk") {
    r10Reason = "high_risk_posting_blocked";
  } else if (input.trustLevel === "unverified" && !input.unverifiedConfirmed) {
    r10Reason = "unverified_posting_requires_confirm";
  }
  recordRule(10, "trust_level_gate", r10Reason === "ok", r10Reason);

  const pass = reasons.length === 0;

  Sentry.startSpan(
    {
      name: "sendoff.send_gate",
      op: "agent.gate",
      attributes: {
        "gate.pass": pass,
        "gate.reasons": reasons.join(","),
        "gate.blocking": input.blocking,
      },
    },
    () => undefined,
  );

  if (!pass && input.blocking) {
    reportAgentIssue({
      code: "gate.blocked",
      level: "error",
      message: "Send gate blocked draft",
      context: {
        runId: input.runId,
        company: input.posting.company,
        reasons,
      },
    });
  }

  return { pass, reasons, ruleResults };
}
