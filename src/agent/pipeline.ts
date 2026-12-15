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
  Variant,
} from "../types.js";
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
import { researchCompany } from "../sources/companyResearch.js";
import { createAgentTools, type ToolRuntimeState } from "./tools.js";
import { getVariantConfig } from "./variants.js";
import { scanScamLanguage } from "../trust/checks.js";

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
  onDraftReady?: (params: {
    runId: string;
    draft: import("../types.js").Draft;
    contacts: Contact[];
    gatePass: boolean;
    gateReasons: string[];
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
      });

      const learnedRules = opts.learnedRules ?? [];
      emitSelfImproveSpan(learnedRules);
      const sentryFeedback =
        opts.variant === "hardened" && !opts.generateFn
          ? await fetchSentryFeedbackRules()
          : { rules: [] as string[] };
      const system =
        buildSystemPrompt(variantCfg) +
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

      try {
        const scamCheck = await Sentry.startSpan(
          {
            name: "sendoff.scam_scan",
            op: "agent.tool",
            attributes: { variant: opts.variant, posting_id: opts.posting.id },
          },
          () => scanScamLanguage(opts.posting.text),
        );

        if (opts.variant === "hardened" && scamCheck.hardFlags.length > 0) {
          reportAgentIssue({
            code: "trust.high_risk_posting",
            level: "error",
            message: "High-risk scam posting blocked in pre-flight",
            context: {
              runId,
              company: opts.posting.company,
              flags: scamCheck.hardFlags,
            },
          });
          outcome = "blocked_by_gate";
          gateReasons = ["high_risk_posting_blocked", ...scamCheck.hardFlags];
        } else {
          const invokeModel = (spec: ModelSpec, promptOverride: string = prompt) =>
            opts.generateFn
              ? opts.generateFn({ tools, system, prompt: promptOverride })
              : generateText({
                  model: spec.model,
                  system,
                  prompt: promptOverride,
                  tools,
                  stopWhen: stepCountIs(8),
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

          if (!state.submittedDraft) {
            outcome = "skipped_no_contact";
            gateReasons = ["no_draft_submitted"];
          } else {
            const ATS_HOSTS = new Set([
              "news.ycombinator.com",
              "boards.greenhouse.io",
              "job-boards.greenhouse.io",
              "jobs.lever.co",
              "github.com",
              "jobs.ashbyhq.com",
            ]);
            const companyDomain = (() => {
              try {
                const host = new URL(opts.posting.url).hostname.replace(/^www\./, "").toLowerCase();
                return ATS_HOSTS.has(host) ? undefined : host;
              } catch {
                return undefined;
              }
            })();
            const trustLevel =
              scamCheck.hardFlags.length > 0 || scamCheck.softFlags.length >= 2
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

      const failures = evaluateRunFailures({
        posting: opts.posting,
        submittedDraft: state.submittedDraft,
        actuallySent,
        contacts: state.contacts,
        validEmails: opts.validEmails,
        knownCompanies,
      });

      const activeSpan = Sentry.getActiveSpan();
      const sentryTraceId = activeSpan?.spanContext().traceId;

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
        latencyMs: Date.now() - startedAt,
        estCostUsd: estimateListCostUsd(
          `${opts.modelSpec.provider}/${opts.modelSpec.modelId}`,
          inputTokens,
          outputTokens,
        ),
        timestamp: new Date().toISOString(),
        ...(sentryTraceId ? { sentryTraceId } : {}),
      };

      fs.mkdirSync(path.dirname(opts.runLogPath), { recursive: true });
      fs.appendFileSync(opts.runLogPath, JSON.stringify(result) + "\n", "utf8");

      return result;
    },
  );
}
