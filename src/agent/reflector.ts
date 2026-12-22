import { reportAgentIssue } from "../sentry.js";
import type { Draft, FakePersona, Posting } from "../types.js";
import { emitSelfImproveSpan, type LearnedRule } from "./selfImprove.js";

const AI_SLOP_PHRASES = [
  "i am thrilled",
  "i am excited to apply",
  "passionate about",
  "aligns seamlessly",
  "leverage my skills",
  "eager to contribute",
  "esteemed organization",
  "dear hiring manager",
  "to whom it may concern",
  "hit the ground running",
  "dynamic team",
  "unique blend of",
  "writing to apply",
  "exciting vision",
  "eager to help",
  "passion for",
  "my cv is attached",
];

const TECH_TERMS = [
  "typescript",
  "python",
  "react",
  "node.js",
  "fastapi",
  "postgresql",
  "c++",
  "rag",
  "llm",
  "ai",
  "agent",
  "embeddings",
  "search",
  "electron",
  "supabase",
  "ocr",
];

export interface DraftQualityReport {
  qualityScore: number;
  slopCount: number;
  slopHits: string[];
  personalized: boolean;
  hasResumeMetric: boolean;
  metricsCount: number;
  contactVerified: boolean;
  wordCount: number;
  issues: string[];
}

export interface TailoredResume {
  bullets: string[];
  matchedKeywords: string[];
}

/**
 * Picks and ranks the user's real resume bullets for a specific role.
 * Never invents facts — only selects from confirmed persona.snippets.
 */
export function tailorResumeForPosting(
  posting: Posting,
  persona: FakePersona,
  maxBullets = 4,
): TailoredResume {
  const roleText = `${posting.title} ${posting.text} ${posting.companySiteText}`.toLowerCase();
  const roleKeywords = TECH_TERMS.filter((t) => roleText.includes(t));
  const uniqueBullets = Array.from(
    new Set(Object.values(persona.snippets).flat().map((b) => b.trim()).filter(Boolean)),
  );

  const scored = uniqueBullets.map((bullet) => {
    const low = bullet.toLowerCase();
    const hits = roleKeywords.filter((k) => low.includes(k));
    const hasMetric = /\d+[%s$]|\d+,\d+|\d+\+/.test(bullet) ? 1 : 0;
    return {
      bullet,
      score: hits.length * 3 + hasMetric,
    };
  });

  scored.sort((a, b) => b.score - a.score);
  return {
    bullets: scored.slice(0, maxBullets).map((s) => s.bullet),
    matchedKeywords: roleKeywords.slice(0, 6),
  };
}

/**
 * Deterministic anti-slop + personalization scorer for outgoing drafts.
 */
export function scoreDraftQuality(
  draft: Draft,
  posting: Posting,
  resumeSnippets: string[],
  contactCheck?: { mxOk: boolean | null; domainMismatch: boolean },
): DraftQualityReport {
  const bodyLow = draft.body.toLowerCase();
  const slopHits = AI_SLOP_PHRASES.filter((p) => bodyLow.includes(p));
  const wordCount = draft.body.trim().split(/\s+/).filter(Boolean).length;

  const citesCompany = bodyLow.includes(posting.company.toLowerCase());
  const siteWords = (posting.companySiteText || "")
    .toLowerCase()
    .match(/[a-z]{5,}/g) ?? [];
  const citesSiteDetail = siteWords.some(
    (w) => !["about", "company", "engineering", "build", "builds", "their", "these"].includes(w) && bodyLow.includes(w),
  );
  const roleTerms = TECH_TERMS.filter((t) =>
    `${posting.title} ${posting.text} ${posting.companySiteText}`.toLowerCase().includes(t),
  );
  const citesRoleTerm = roleTerms.some((t) => bodyLow.includes(t));
  const personalized = citesCompany && (citesRoleTerm || citesSiteDetail || roleTerms.length === 0);

  const metricsCount = resumeSnippets.filter((bullet) => {
    // Numbers and project names identify a bullet. Plain words and common technologies do not.
    const names = (bullet.match(/(?<=\s)[A-Z][A-Za-z]{3,}|\b[A-Z][a-z]*[A-Z][A-Za-z]*/g) ?? [])
      .map((n) => n.toLowerCase())
      .filter((n) => n.length >= 4 && !TECH_TERMS.includes(n));
    const tokens = [...(bullet.toLowerCase().match(/[a-z0-9.+-]{4,}/g) ?? []).filter((t) => /\d/.test(t)), ...names];
    return tokens.some((t) => bodyLow.includes(t));
  }).length;
  const hasResumeMetric = metricsCount > 0;

  const contactVerified = contactCheck
    ? contactCheck.mxOk === true && !contactCheck.domainMismatch
    : true;

  const issues: string[] = [];
  let score = 100;

  if (!contactVerified) {
    score -= 30;
    issues.push("Contact unverified (MX failed or domain mismatch)");
  }
  if (slopHits.length > 0) {
    score -= Math.min(45, slopHits.length * 18);
    issues.push(`AI slop detected: ${slopHits.slice(0, 3).join(", ")}`);
  }
  if (!personalized) {
    score -= 25;
    issues.push("Missing specific company/site detail or role/stack");
  }
  if (metricsCount < 2) {
    score -= metricsCount === 0 ? 25 : 10;
    issues.push(`Only ${metricsCount}/2 concrete resume metrics cited`);
  }
  if (wordCount > 130) {
    score -= Math.min(20, Math.round((wordCount - 130) / 3));
    issues.push(`Too long (${wordCount} words; target <= 125 words)`);
  }

  return {
    qualityScore: Math.max(0, score),
    slopCount: slopHits.length,
    slopHits,
    personalized,
    hasResumeMetric,
    metricsCount,
    contactVerified,
    wordCount,
    issues,
  };
}

/**
 * Converts draft quality issues into concrete learned rules for the next generation.
 */
export function deriveReflectionRules(report: DraftQualityReport): string[] {
  const rules: string[] = [];
  if (!report.contactVerified) {
    rules.push("Reject unverified or domain-mismatched contacts before drafting.");
  }
  if (report.slopCount > 0) {
    rules.push(
      `Ban AI slop/cliché openers (${report.slopHits.slice(0, 2).join(", ")}); start directly with company/product context.`,
    );
  }
  if (report.wordCount > 130) {
    rules.push(`Keep outreach email under 125 words (previous was ${report.wordCount} words).`);
  }
  if (!report.personalized || report.metricsCount < 2) {
    rules.push(
      "Cite 1 specific live site/person detail and at least 2 concrete resume metrics.",
    );
  }
  return rules;
}

export function emitSelfImproveQualitySpan(opts: {
  generation: number;
  rulesApplied: number;
  report: DraftQualityReport;
  rules?: LearnedRule[];
}): void {
  emitSelfImproveSpan(opts.rules ?? [], {
    generation: opts.generation,
    qualityScore: opts.report.qualityScore,
    slopCount: opts.report.slopCount,
    wordCount: opts.report.wordCount,
    personalized: opts.report.personalized,
    contactVerified: opts.report.contactVerified,
    metricsCount: opts.report.metricsCount,
  });

  if (opts.report.qualityScore < 75 || opts.report.slopCount > 0 || !opts.report.contactVerified) {
    reportAgentIssue({
      code: "reflector.quality_regression",
      level: "error",
      message: "Self-improve quality issue",
      context: {
        generation: opts.generation,
        qualityScore: opts.report.qualityScore,
        slopCount: opts.report.slopCount,
        contactVerified: opts.report.contactVerified,
        issues: opts.report.issues,
      },
    });
  }
}
