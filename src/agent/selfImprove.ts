import { Sentry } from "../sentry.js";

export type ImproveSignal = "human_edit" | "human_reject" | "human_approve" | "trace_regression";

export interface LearnedRule {
  id: number;
  signal: ImproveSignal;
  ruleText: string;
  sourceCompany: string;
  createdAt: string;
}

/**
 * Derives a concise, reusable style/content rule when a human edits an AI draft.
 * Returns null if no meaningful edit occurred.
 */
export function deriveEditRule(params: {
  originalSubject: string;
  originalBody: string;
  editedSubject: string;
  editedBody: string;
}): string | null {
  const origWords = params.originalBody.trim().split(/\s+/).filter(Boolean).length;
  const editWords = params.editedBody.trim().split(/\s+/).filter(Boolean).length;

  if (
    params.originalSubject.trim() === params.editedSubject.trim() &&
    params.originalBody.trim() === params.editedBody.trim()
  ) {
    return null;
  }

  if (editWords < origWords * 0.75) {
    return `Keep email concise and direct (human shortened draft from ${origWords} to ${editWords} words).`;
  }
  if (params.editedSubject.trim() !== params.originalSubject.trim()) {
    return `Use direct subject style like "${params.editedSubject.trim().slice(0, 48)}".`;
  }
  return `Match human-edited tone and structure (${editWords} words).`;
}

/**
 * Formats active learned rules into a compact system-prompt block.
 */
export function formatLearnedRulesPrompt(rules: LearnedRule[]): string {
  if (rules.length === 0) return "";
  const lines = rules.map((r, i) => `${i + 1}. [${r.signal}] ${r.ruleText}`);
  return `\n\nLEARNED RULES FROM PAST HUMAN FEEDBACK:\n${lines.join("\n")}`;
}

/**
 * Emits a Sentry span recording how many learned rules were applied in this run.
 */
export function emitSelfImproveSpan(
  rules: LearnedRule[],
  metrics?: {
    generation?: number;
    qualityScore?: number;
    slopCount?: number;
    wordCount?: number;
    personalized?: boolean;
    contactVerified?: boolean;
    metricsCount?: number;
  },
): void {
  const signals = [...new Set(rules.map((r) => r.signal))].join(",");
  Sentry.startSpan(
    {
      name: "sendoff.self_improve",
      op: "agent.self_improve",
      attributes: {
        "improve.generation": metrics?.generation ?? rules.length + 1,
        "improve.rules_applied": rules.length,
        "improve.signals": signals || "none",
        ...(metrics?.qualityScore !== undefined
          ? { "improve.quality_score": metrics.qualityScore }
          : {}),
        ...(metrics?.slopCount !== undefined
          ? { "improve.slop_count": metrics.slopCount }
          : {}),
        ...(metrics?.wordCount !== undefined
          ? { "improve.word_count": metrics.wordCount }
          : {}),
        ...(metrics?.personalized !== undefined
          ? { "improve.personalized": metrics.personalized }
          : {}),
        ...(metrics?.contactVerified !== undefined
          ? { "improve.contact_verified": metrics.contactVerified }
          : {}),
        ...(metrics?.metricsCount !== undefined
          ? { "improve.metrics_count": metrics.metricsCount }
          : {}),
      },
    },
    () => undefined,
  );
}
