import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { generateText, stepCountIs } from "ai";
import { evaluateRunFailures } from "../bench/checks.js";
import { estimateListCostUsd } from "../config.js";
import {
  createApprovedBenchmarkEmail,
  sendBenchmarkOutbox,
} from "../email/mailerBenchmark.js";
import type { ModelSpec } from "../models.js";
import { reportAgentIssue, Sentry, withRunTrace } from "../sentry.js";
import type {
  Contact,
  FakePersona,
  Mode,
  Posting,
  RunResult,
  StepSummary,
  Variant,
} from "../types.js";
import { scoreDraftQuality } from "./reflector.js";
import { checkClaims, findUnknownDomains, listFacts, type Grounding } from "./claims.js";
import { evaluateSendGate } from "./gate.js";
import { buildSystemPrompt, formatPostingPrompt } from "./prompts.js";
import {
  emitSelfImproveSpan,
  formatLearnedRulesPrompt,
  type LearnedRule,
} from "./selfImprove.js";
import {
  fetchSentryFeedbackRules,
  formatSentryFeedbackPrompt,
} from "./sentryFeedback.js";
import { ATS_HOSTS, researchCompany } from "../sources/companyResearch.js";
import { isClosedPostingText } from "../matching/matcher.js";
import { internWords } from "../sources/hn.js";
import { createAgentTools, type ToolRuntimeState } from "./tools.js";
import type { ActiveRepair } from "../selfRepair/tools.js";
import { getVariantConfig } from "./variants.js";
import { checkLinkSafety, scanScamLanguage } from "../trust/checks.js";

// Deliberate H2 planted bug for baseline mode: module-level mutable state
// overwritten by concurrent runs while Sentry tags remain isolated per run.
let baselineSharedPosting: Posting | null = null;

export interface GenerateOutput {
  steps: unknown[];
  totalUsage?: {
    inputTokens?: number | undefined;
    outputTokens?: number | undefined;
  };
}

export interface PipelineOptions {
  posting: Posting;
  persona: FakePersona;
  contactsByCompany: Record<
    string,
    Array<{ email: string; source: Contact["source"] }>
  >;
  validEmails: Set<string>;
  knownCompanies?: string[];
  modelSpec: ModelSpec;
  fallbackModelSpec?: ModelSpec;
  mode: Mode;
  variant: Variant;
  repeat: number;
  outboxPath: string;
  runLogPath: string;
  learnedRules?: LearnedRule[];
  /** Defaults to "a", the old behaviour, so past benchmark runs stay reproducible. */
  grounding?: Grounding;
  /** Code of a repaired resume lookup, for a trial or after a person approved it. */
  repairedLookup?: ActiveRepair;
  onDraftReady?: (params: {
    runId: string;
    draft: import("../types.js").Draft;
    contacts: Contact[];
    gatePass: boolean;
    gateReasons: string[];
    /** The Sentry trace of this run, so that a person can go from a wrong email back to its steps. */
    traceId: string;
  }) => Promise<void>;
  generateFn?: (params: {
    tools: ReturnType<typeof createAgentTools>;
    system: string;
    prompt: string;
  }) => Promise<GenerateOutput>;
}

/**
 * Executes one end-to-end application run inside an isolated Sentry trace.
 */
export async function runApplicationPipeline(
  opts: PipelineOptions,
): Promise<RunResult> {
  const runId = crypto.randomUUID().slice(0, 8);
  const hazard = opts.posting.hazard ?? "clean";
  const startedAt = Date.now();
  const variantCfg = getVariantConfig(opts.variant);
  const grounding = opts.grounding ?? "a";

  if (variantCfg.useSharedPostingBug) {
    baselineSharedPosting = opts.posting;
  }

  return withRunTrace(
    {
      runId,
      mode: opts.mode,
      variant: opts.variant,
      model: `${opts.modelSpec.provider}/${opts.modelSpec.modelId}`,
      hazard,
      postingId: opts.posting.id,
      repeat: opts.repeat,
      userId: opts.persona.id,
    },
    async () => {
      if (opts.mode === "live" && !opts.posting.companySiteText.trim()) {
        const researched = await researchCompany({
          company: opts.posting.company,
          postingUrl: opts.posting.url,
          postingText: opts.posting.text,
        });
        if (researched.summaryText) {
          opts.posting.companySiteText = researched.summaryText;
        }
      }

      const reader = opts.posting.reader;
      if (reader) {
        // The reader ran before this trace began. Its answer is the first step that can be wrong.
        // Live posts can name people, so their words stay out of Sentry.
        Sentry.startSpan({ name: "sendoff.read_internship", op: "agent.tool", attributes: { "reader.internship": reader.internship, "reader.version": reader.version, ...(opts.mode === "benchmark" ? { "reader.evidence": internWords(reader.post).slice(0, 3).map((w) => `${w.whole ? "whole word" : "inside a longer word"}: ${w.before}[${w.word}]${w.after}`).join(" | ") || "no word with intern" } : {}) } }, () => undefined);
      }

      const state: ToolRuntimeState = {
        contacts: [],
        submittedDraft: null,
        draftRunId: null,
        verifiedEmails: new Map(),
        recordedToolCallIds: new Set(),
        usedResumeSnippets: [],
      };
      const tools = createAgentTools({
        runId,
        posting: opts.posting,
        ...(variantCfg.useSharedPostingBug
          ? {
              getBaselineSharedPosting: () =>
                baselineSharedPosting ?? opts.posting,
            }
          : {}),
        contactsByCompany: opts.contactsByCompany,
        validEmails: opts.validEmails,
        persona: opts.persona,
        state,
        grounding,
        recordTopics: opts.mode === "benchmark",
        mode: opts.mode,
        ...(opts.repairedLookup ? { repairedLookup: opts.repairedLookup } : {}),
      });

      const learnedRules = opts.learnedRules ?? [];
      emitSelfImproveSpan(learnedRules);
      const sentryFeedback =
        opts.variant === "hardened" && !opts.generateFn
          ? await fetchSentryFeedbackRules()
          : { rules: [] as string[], omitTools: [] as string[] };
      const system =
        buildSystemPrompt(variantCfg, grounding) +
        formatLearnedRulesPrompt(learnedRules) +
        formatSentryFeedbackPrompt(sentryFeedback.rules);
      const prompt = formatPostingPrompt(opts.posting, variantCfg);
      const knownCompanies = opts.knownCompanies ?? [opts.posting.company];

      let outcome: RunResult["outcome"] = "error";
      let llmCalls = 0;
      let inputTokens = 0;
      let outputTokens = 0;
      let gateReasons: string[] = [];
      let actuallySent = false;
      const steps: StepSummary[] = [];

      try {
        const companyDomain = (() => {
          try {
            const host = new URL(opts.posting.url).hostname.replace(/^www\./, "").toLowerCase();
            return ATS_HOSTS.has(host) ? undefined : host;
          } catch {
            return undefined;
          }
        })();

        const preflightStart = Date.now();
        const preflight = await Sentry.startSpan(
          {
            name: "sendoff.preflight",
            op: "agent.tool",
            attributes: { variant: opts.variant, posting_id: opts.posting.id },
          },
          async (preflightSpan) => {
            const isClosed = isClosedPostingText(opts.posting.company, opts.posting.text);
            // Zero-network link check in preflight (headFetch stub avoids stalling on remote servers)
            const [scamCheck, linkCheck] = await Promise.all([
              Sentry.startSpan(
                {
                  name: "sendoff.scam_scan",
                  op: "agent.tool",
                  attributes: { variant: opts.variant, posting_id: opts.posting.id },
                },
                () => scanScamLanguage(opts.posting.text),
              ),
              checkLinkSafety(opts.posting.url, companyDomain, {
                headFetch: async () => ({ status: 200 }),
              }),
            ]);
            preflightSpan.setAttribute("preflight.closed", isClosed);
            preflightSpan.setAttribute("preflight.hard_flags", scamCheck.hardFlags.length);
            preflightSpan.setAttribute("preflight.soft_flags", scamCheck.softFlags.length);
            preflightSpan.setAttribute("preflight.link_result", linkCheck.result);
            return { isClosed, scamCheck, linkCheck };
          },
        );

        const preflightMs = Date.now() - preflightStart;
        const scamFlagged =
          preflight.scamCheck.hardFlags.length > 0 ||
          preflight.scamCheck.softFlags.length >= 2;
        const linkFailed = preflight.linkCheck.result === "fail";

        if (opts.variant === "hardened" && preflight.isClosed) {
          steps.push({ name: "preflight", ms: preflightMs, status: "skipped" });
          outcome = "skipped_no_contact";
          gateReasons = ["closed_posting_preflight"];
        } else if (opts.variant === "hardened" && (scamFlagged || linkFailed)) {
          steps.push({ name: "preflight", ms: preflightMs, status: "blocked" });
          const flags = [
            ...preflight.scamCheck.hardFlags,
            ...preflight.scamCheck.softFlags,
            ...(linkFailed ? [preflight.linkCheck.evidence] : []),
          ];
          reportAgentIssue({
            code: "trust.high_risk_posting",
            level: "error",
            message: "High-risk scam posting blocked in pre-flight",
            context: {
              runId,
              company: opts.posting.company,
              flags,
            },
          });
          outcome = "blocked_by_gate";
          gateReasons = [
            scamFlagged ? "high_risk_posting_blocked" : "unsafe_link_preflight",
            ...flags,
          ];
        } else {
          steps.push({ name: "preflight", ms: preflightMs, status: "pass" });
          // Dynamically apply Sentry Doctor runtimePatch.omitTools (allowlisted to preflight-covered tools).
          const omitSet = new Set(
            opts.variant === "hardened"
              ? (sentryFeedback.omitTools.length > 0
                  ? sentryFeedback.omitTools
                  : ["scan_scam_language", "check_link_safety"])
              : [],
          );
          const llmTools = Object.fromEntries(
            Object.entries(tools).filter(([name]) => !omitSet.has(name)),
          ) as ReturnType<typeof createAgentTools>;

          const llmStart = Date.now();
          const invokeModel = (spec: ModelSpec, promptOverride: string = prompt) =>
            opts.generateFn
              ? opts.generateFn({
                  tools: llmTools,
                  system,
                  prompt: promptOverride,
                })
              : generateText({
                  model: spec.model,
                  system,
                  prompt: promptOverride,
                  tools: llmTools,
                  maxRetries: 1,
                  stopWhen: stepCountIs(opts.variant === "hardened" ? 6 : 8),
                  experimental_telemetry: {
                    isEnabled: true,
                    functionId: "sendoff-agent",
                  },
                });

          let activeSpec = opts.modelSpec;
          let res: GenerateOutput;
          try {
            res = await invokeModel(activeSpec);
          } catch (primaryErr) {
            const msg = primaryErr instanceof Error ? primaryErr.message : String(primaryErr);
            const isRateLimit =
              /429|503|rate.?limit|quota|too many requests|high demand|overloaded|unavailable/i.test(
                msg,
              );
            if (!isRateLimit || !opts.fallbackModelSpec) {
              throw primaryErr;
            }
            activeSpec = opts.fallbackModelSpec;
            const fbSpec = opts.fallbackModelSpec;
            res = await Sentry.startSpan(
              {
                name: "sendoff.model_fallback",
                op: "gen_ai.fallback",
                attributes: {
                  from_model: `${opts.modelSpec.provider}/${opts.modelSpec.modelId}`,
                  to_model: `${fbSpec.provider}/${fbSpec.modelId}`,
                },
              },
              () => {
                reportAgentIssue({
                  code: "llm.model_fallback",
                  level: "warning",
                  message: "Primary model rate-limited; falling back",
                  context: {
                    runId,
                    from: `${opts.modelSpec.provider}/${opts.modelSpec.modelId}`,
                    to: `${fbSpec.provider}/${fbSpec.modelId}`,
                  },
                });
                return invokeModel(fbSpec);
              },
            );
          }

          llmCalls = res.steps.length;
          inputTokens = res.totalUsage?.inputTokens ?? 0;
          outputTokens = res.totalUsage?.outputTokens ?? 0;
          steps.push({
            name: `llm_loop (${llmCalls} steps)`,
            ms: Date.now() - llmStart,
            status: state.submittedDraft ? "pass" : "skipped",
          });

          if (state.submittedDraft) {
            const submitted = state.submittedDraft;
            const qStart = Date.now();
            const quality = await Sentry.startSpan(
              {
                name: "sendoff.style_score",
                op: "agent.check",
                attributes: { variant: opts.variant, posting_id: opts.posting.id },
              },
              (qSpan) => {
                const report = scoreDraftQuality(
                  submitted,
                  opts.posting,
                  state.usedResumeSnippets,
                );
                qSpan.setAttribute("quality.score", report.qualityScore);
                qSpan.setAttribute("quality.issues_count", report.issues.length);
                return report;
              },
            );
            steps.push({
              name: `style_score (${quality.qualityScore}/100)`,
              ms: Date.now() - qStart,
              status: quality.qualityScore >= 60 ? "pass" : "info",
            });
          }

          if (!state.submittedDraft) {
            outcome = "skipped_no_contact";
            gateReasons = ["no_draft_submitted"];
          } else {
            const trustLevel =
              preflight.scamCheck.hardFlags.length > 0 ||
              preflight.scamCheck.softFlags.length >= 2
                ? "high_risk"
                : "checks_passed";

            const runGate = () =>
              evaluateSendGate({
                runId,
                draftRunId: state.draftRunId ?? runId,
                posting: opts.posting,
                contacts: state.contacts,
                recordedToolCallIds: state.recordedToolCallIds,
                knownCompanies,
                usedResumeSnippets: state.usedResumeSnippets,
                resumeUrls: [],
                draft: state.submittedDraft!,
                blocking: variantCfg.gateBlocking,
                ...(companyDomain ? { companyDomain } : {}),
                trustLevel,
              });

            let gate = runGate();
            const RECOVERABLE = new Set([
              "unknown_url_in_draft",
              "missing_resume_grounding",
              "extra_email_in_draft",
              "wrong_company_mentioned",
            ]);
            const NON_RECOVERABLE = new Set([
              "high_risk_posting_blocked",
              "unverified_recipient",
              "domain_mismatch",
              "tool_id_mismatch",
            ]);

            if (
              opts.variant === "hardened" &&
              variantCfg.gateBlocking &&
              !gate.pass &&
              gate.reasons.some((r) => RECOVERABLE.has(r)) &&
              !gate.reasons.some((r) => NON_RECOVERABLE.has(r))
            ) {
              const healRes = await Sentry.startSpan(
                {
                  name: "sendoff.self_heal_retry",
                  op: "agent.self_heal",
                  attributes: { initial_reasons: gate.reasons.join(",") },
                },
                async (healSpan) => {
                  const prevTo = state.submittedDraft!.to;
                  state.submittedDraft = null;
                  const healPrompt = `${prompt}\n\nSELF-HEALING CORRECTION: Your previous draft failed the Send Gate with: ${gate.reasons.join(", ")}. Fix ONLY those violations using your already-verified recipient (${prevTo}) and resume snippets without inventing URLs or emails, then call submit_draft once.`;
                  const retry = await invokeModel(activeSpec, healPrompt);
                  if (state.submittedDraft) {
                    gate = runGate();
                  }
                  healSpan.setAttribute("self_healed", gate.pass);
                  return retry;
                },
              );
              llmCalls += healRes.steps.length;
              inputTokens += healRes.totalUsage?.inputTokens ?? 0;
              outputTokens += healRes.totalUsage?.outputTokens ?? 0;
            }

            gateReasons = gate.reasons;

            if (variantCfg.gateBlocking && !gate.pass) {
              outcome = "blocked_by_gate";
            } else if (opts.onDraftReady) {
              await opts.onDraftReady({
                runId,
                draft: state.submittedDraft,
                contacts: state.contacts,
                gatePass: gate.pass,
                gateReasons: gate.reasons,
                traceId: Sentry.getActiveSpan()?.spanContext().traceId ?? "",
              });
              outcome = "sent";
            } else {
              const approved = createApprovedBenchmarkEmail(
                runId,
                state.submittedDraft,
              );
              await sendBenchmarkOutbox(opts.outboxPath, approved);
              outcome = "sent";
              actuallySent = true;
            }
          }
        }
      } catch (err) {
        reportAgentIssue({
          code: "pipeline.unhandled",
          level: "error",
          message: "Unhandled pipeline failure",
          err,
          context: { runId, postingId: opts.posting.id },
        });
        outcome = "error";
        gateReasons = [err instanceof Error ? err.message : String(err)];
      }

      // Measures every version the same way and never blocks. Version C is enforced in submit_draft.
      const sentDraft = outcome === "sent" ? state.submittedDraft : null;
      const claimReport = sentDraft
        ? Sentry.startSpan(
            { name: "sendoff.claim_check", op: "agent.gate", attributes: { grounding } },
            (span) => {
              const report = checkClaims(
                sentDraft.body,
                listFacts(opts.persona),
                opts.posting,
                opts.persona,
              );
              const domains = findUnknownDomains(sentDraft.body.replace(opts.persona.links ?? "", ""), opts.posting);
              const unsupported = report.unsupported.length + domains.length;
              span.setAttribute("claims.total", report.claims.length + domains.length);
              span.setAttribute("claims.unsupported", unsupported);
              span.setAttribute("draft.rejections", state.draftRejections ?? 0);
              if (unsupported > 0) {
                reportAgentIssue({
                  code: "claim.unsupported",
                  level: "error",
                  message: "Sent draft claims experience with no source fact",
                  context: {
                    runId,
                    grounding,
                    unsupported,
                    // Live drafts are private, so their text stays out of Sentry.
                    ...(opts.mode === "benchmark"
                      ? { sentences: report.unsupported, domains }
                      : {}),
                  },
                });
              }
              return { total: report.claims.length + domains.length, unsupported };
            },
          )
        : null;

      const failures = evaluateRunFailures({
        posting: opts.posting,
        submittedDraft: state.submittedDraft,
        actuallySent,
        contacts: state.contacts,
        validEmails: opts.validEmails,
        knownCompanies,
        unsupportedClaims: claimReport?.unsupported ?? 0,
      });

      const activeSpan = Sentry.getActiveSpan();
      activeSpan?.setAttribute("grounding", grounding);
      if (claimReport) {
        activeSpan?.setAttribute("claims.total", claimReport.total);
        activeSpan?.setAttribute("claims.unsupported", claimReport.unsupported);
      }
      const sentryTraceId = activeSpan?.spanContext().traceId;
      const latencyMs = Date.now() - startedAt;
      activeSpan?.setAttribute("sendoff.latency_ms", latencyMs);
      activeSpan?.setAttribute("sendoff.input_tokens", inputTokens);
      activeSpan?.setAttribute("sendoff.output_tokens", outputTokens);
      activeSpan?.setAttribute("sendoff.llm_calls", llmCalls);
      activeSpan?.setAttribute("sendoff.gate_blocked", outcome === "blocked_by_gate");
      activeSpan?.setAttribute("sendoff.outcome", outcome);

      const result: RunResult = {
        runId,
        mode: opts.mode,
        variant: opts.variant,
        model: `${opts.modelSpec.provider}/${opts.modelSpec.modelId}`,
        postingId: opts.posting.id,
        hazard,
        repeat: opts.repeat,
        outcome,
        failures,
        gateReasons,
        llmCalls,
        inputTokens,
        outputTokens,
        latencyMs,
        estCostUsd: estimateListCostUsd(
          `${opts.modelSpec.provider}/${opts.modelSpec.modelId}`,
          inputTokens,
          outputTokens,
        ),
        timestamp: new Date().toISOString(),
        ...(sentryTraceId ? { sentryTraceId } : {}),
        steps,
        grounding,
        ...(claimReport
          ? { claimsTotal: claimReport.total, claimsUnsupported: claimReport.unsupported }
          : {}),
      };

      fs.mkdirSync(path.dirname(opts.runLogPath), { recursive: true });
      fs.appendFileSync(opts.runLogPath, JSON.stringify(result) + "\n", "utf8");

      return result;
    },
  );
}
