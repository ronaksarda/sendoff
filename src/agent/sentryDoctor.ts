import fs from "node:fs";
import path from "node:path";
import { generateText } from "ai";
import { z } from "zod";
import type { ModelSpec } from "../models.js";
import { Sentry } from "../sentry.js";

export const DEFAULT_LEARNED_RULES_PATH = path.resolve(
  "results/learned-rules.json",
);

export const DoctorDiagnosisSchema = z.object({
  issueCodes: z.array(z.string().min(1)).min(1).max(6),
  evidenceTraceIds: z.array(z.string().min(8)).max(10),
  rootCause: z.string().min(5).max(300),
  synthesizedRule: z.string().min(10).max(200),
  targetRuleType: z.enum(["prompt", "guard", "retry"]),
  confidence: z.number().min(0).max(1),
});

export const DoctorOutputSchema = z.object({
  diagnoses: z.array(DoctorDiagnosisSchema).min(1).max(5),
});

export type DoctorDiagnosis = z.infer<typeof DoctorDiagnosisSchema>;
export type DoctorOutput = z.infer<typeof DoctorOutputSchema>;

export interface SentryIssueDigest {
  issueId: string;
  code: string;
  title: string;
  count: number;
  traceIds: string[];
  sampleTags: Record<string, string>;
}

export const SpanTelemetrySummarySchema = z.object({
  spansScanned: z.number().int().min(0),
  duplicatePreflightTraces: z.array(
    z.object({
      traceId: z.string(),
      redundantTools: z.array(z.string()),
    }),
  ),
  slowestRuns: z.array(
    z.object({
      traceId: z.string(),
      durationMs: z.number(),
    }),
  ),
});

export const RuntimePatchSchema = z.object({
  omitTools: z.array(z.enum(["scan_scam_language", "check_link_safety"])),
  reason: z.string(),
});

export const LearnedRulesArtifactSchema = z.object({
  generatedAt: z.string(),
  generation: z.number().int().min(1),
  source: z.literal("sentry_api"),
  org: z.string(),
  project: z.string(),
  issuesAnalyzed: z.number().int().min(0),
  telemetrySummary: SpanTelemetrySummarySchema.optional(),
  runtimePatch: RuntimePatchSchema.optional(),
  diagnoses: z.array(DoctorDiagnosisSchema),
});

export type RuntimePatch = z.infer<typeof RuntimePatchSchema>;
export type SpanTelemetrySummary = z.infer<typeof SpanTelemetrySummarySchema>;
export type LearnedRulesArtifact = z.infer<typeof LearnedRulesArtifactSchema>;

interface RawSentryIssue {
  id?: string | number;
  title?: string;
  metadata?: { value?: string };
  count?: string | number;
  tags?: Array<{ key?: string; value?: string }>;
}

interface RawSentryEvent {
  eventID?: string;
  contexts?: { trace?: { trace_id?: string } };
  tags?: Array<{ key?: string; value?: string }>;
}

const TRACE_TAGS = new Set(["hazard", "variant", "model", "posting_id"]);

/**
 * Fetches unresolved Sentry issues and attaches real trace IDs from recent events.
 */
export async function fetchSentryIssueDigests(opts?: {
  authToken?: string;
  org?: string;
  project?: string;
  limit?: number;
  fetchFn?: typeof fetch;
}): Promise<SentryIssueDigest[]> {
  const authToken = opts?.authToken ?? process.env.SENTRY_AUTH_TOKEN ?? "";
  const org = opts?.org ?? process.env.SENTRY_ORG ?? "";
  const project = opts?.project ?? process.env.SENTRY_PROJECT ?? "";
  const limit = opts?.limit ?? 15;
  const fetchFn = opts?.fetchFn ?? fetch;

  if (!authToken || !org || !project) {
    throw new Error(
      "Missing SENTRY_AUTH_TOKEN, SENTRY_ORG, or SENTRY_PROJECT for Sentry Doctor.",
    );
  }

  const headers = { Authorization: `Bearer ${authToken}` };
  const issuesUrl = `https://sentry.io/api/0/projects/${encodeURIComponent(org)}/${encodeURIComponent(project)}/issues/?query=is:unresolved&limit=${limit}`;
  const issuesRes = await fetchFn(issuesUrl, { headers });
  if (!issuesRes.ok) {
    throw new Error(`Sentry issues API failed: HTTP ${issuesRes.status}`);
  }

  const rawIssues = (await issuesRes.json()) as RawSentryIssue[];
  const digests: SentryIssueDigest[] = [];

  for (const issue of rawIssues) {
    const issueId = String(issue.id ?? "");
    const title = String(issue.title ?? "");
    const tagCode = issue.tags?.find((t) => t.key === "issue.code")?.value;
    const rawText = `${issue.metadata?.value ?? ""} ${title}`.trim();
    const code = tagCode ?? rawText.match(/\[([a-z0-9_.]+)\]/i)?.[1] ?? "unknown";
    const count = Number(issue.count ?? 1) || 1;
    const traceIds: string[] = [];
    const sampleTags: Record<string, string> = {};

    if (issueId) {
      try {
        // Use org-scoped /events/latest/ because /issues/{id}/events/ 404s
        // and the list endpoint omits contexts.trace.trace_id.
        const latestUrl = `https://sentry.io/api/0/organizations/${encodeURIComponent(org)}/issues/${encodeURIComponent(issueId)}/events/latest/`;
        const latestRes = await fetchFn(latestUrl, { headers });
        if (latestRes.ok) {
          const evt = (await latestRes.json()) as RawSentryEvent;
          const tid = evt.contexts?.trace?.trace_id;
          if (tid && !traceIds.includes(tid)) {
            traceIds.push(tid);
          }
          for (const tag of evt.tags ?? []) {
            if (tag.key && tag.value && TRACE_TAGS.has(tag.key) && !sampleTags[tag.key]) {
              sampleTags[tag.key] = tag.value;
            }
          }
        }
      } catch (err) {
        Sentry.getActiveSpan()?.setAttribute(
          "sentry_api.latest_event_error",
          err instanceof Error ? err.message : String(err),
        );
      }
    }

    digests.push({ issueId, code, title, count, traceIds, sampleTags });
  }

  return digests;
}

const PREFLIGHT_COVERED_TOOLS = new Set([
  "execute_tool scan_scam_language",
  "execute_tool check_link_safety",
]);

/**
 * Scans Sentry's live spans dataset to detect real causal anomalies:
 * duplicate preflight tool calls inside the same trace and slowest sendoff.run spans.
 */
export async function fetchSentrySpanTelemetry(opts?: {
  authToken?: string;
  org?: string;
  fetchFn?: typeof fetch;
}): Promise<SpanTelemetrySummary> {
  const authToken = opts?.authToken ?? process.env.SENTRY_AUTH_TOKEN ?? "";
  const org = opts?.org ?? process.env.SENTRY_ORG ?? "";
  const fetchFn = opts?.fetchFn ?? fetch;

  const empty: SpanTelemetrySummary = {
    spansScanned: 0,
    duplicatePreflightTraces: [],
    slowestRuns: [],
  };
  if (!authToken || !org) return empty;

  const headers = { Authorization: `Bearer ${authToken}` };
  const query = encodeURIComponent(
    'span.description:["sendoff.preflight","execute_tool scan_scam_language","execute_tool check_link_safety","sendoff.run"]',
  );
  const url =
    `https://sentry.io/api/0/organizations/${encodeURIComponent(org)}/events/` +
    `?dataset=spans&statsPeriod=14d&per_page=100` +
    `&field=trace&field=span.description&field=span.duration&query=${query}`;

  try {
    const res = await fetchFn(url, { headers });
    if (!res.ok) return empty;
    const payload = (await res.json()) as {
      data?: Array<{
        trace?: string;
        "span.description"?: string;
        "span.duration"?: number;
      }>;
    };
    const rows = payload.data ?? [];
    const byTrace = new Map<string, Set<string>>();
    const runDurations = new Map<string, number>();

    for (const row of rows) {
      const tid = row.trace;
      const desc = row["span.description"];
      const dur = Number(row["span.duration"] ?? 0);
      if (!tid || !desc) continue;
      if (!byTrace.has(tid)) byTrace.set(tid, new Set());
      byTrace.get(tid)!.add(desc);
      if (desc === "sendoff.run" && dur > (runDurations.get(tid) ?? 0)) {
        runDurations.set(tid, Math.round(dur));
      }
    }

    const duplicatePreflightTraces: SpanTelemetrySummary["duplicatePreflightTraces"] = [];
    for (const [traceId, descs] of byTrace.entries()) {
      if (!descs.has("sendoff.preflight")) continue;
      const redundant = [...descs]
        .filter((d) => PREFLIGHT_COVERED_TOOLS.has(d))
        .map((d) => d.replace(/^execute_tool\s+/, ""));
      if (redundant.length > 0) {
        duplicatePreflightTraces.push({ traceId, redundantTools: redundant });
      }
    }

    const slowestRuns = [...runDurations.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([traceId, durationMs]) => ({ traceId, durationMs }));

    return {
      spansScanned: rows.length,
      duplicatePreflightTraces: duplicatePreflightTraces.slice(0, 6),
      slowestRuns,
    };
  } catch (err) {
    Sentry.getActiveSpan()?.setAttribute(
      "sentry_api.spans_error",
      err instanceof Error ? err.message : String(err),
    );
    return empty;
  }
}

export function loadLearnedRulesFile(
  filePath: string = DEFAULT_LEARNED_RULES_PATH,
): LearnedRulesArtifact | null {
  if (!fs.existsSync(filePath)) {
    return null;
  }
  const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
  const parsed = LearnedRulesArtifactSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export function saveLearnedRulesFile(
  artifact: LearnedRulesArtifact,
  filePath: string = DEFAULT_LEARNED_RULES_PATH,
): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(artifact, null, 2) + "\n", "utf8");
}

function extractJsonObject(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1] ?? text;
  const start = fenced.indexOf("{");
  const end = fenced.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) {
    throw new Error("Doctor model output did not contain a JSON object.");
  }
  return JSON.parse(fenced.slice(start, end + 1));
}

async function defaultDiagnose(
  digests: SentryIssueDigest[],
  telemetrySummary: SpanTelemetrySummary,
  modelSpec?: ModelSpec,
): Promise<DoctorOutput> {
  if (!modelSpec) {
    throw new Error("modelSpec is required when diagnoseFn is not provided.");
  }
  const res = await generateText({
    model: modelSpec.model,
    system:
      "You are Sentry Doctor for Sendoff, an internship-application AI agent. " +
      "Hard safety invariants (NEVER violate in any rule): never guess or fabricate contact emails when find_contact is empty (stop/skip instead); never bypass verify_email, MX checks, scam/high-risk blocks, or the Send Gate. " +
      "Analyze BOTH unresolved Sentry issues AND live span telemetry (duplicatePreflightTraces, slowestRuns) and return ONLY valid JSON matching " +
      `{ "diagnoses": [{ "issueCodes": string[], "evidenceTraceIds": string[], "rootCause": string, "synthesizedRule": string, "targetRuleType": "prompt"|"guard"|"retry", "confidence": 0..1 }] }. ` +
      "Copy evidenceTraceIds verbatim from the input traceIds. Never invent trace IDs. Keep each synthesizedRule under 180 characters and immediately actionable. Produce at most 4 diagnoses covering the highest-impact issues or span waste.",
    prompt: JSON.stringify(
      { unresolvedIssues: digests, spanTelemetry: telemetrySummary },
      null,
      2,
    ),
    experimental_telemetry: {
      isEnabled: true,
      functionId: "sendoff-sentry-doctor",
    },
  });
  return DoctorOutputSchema.parse(extractJsonObject(res.text));
}

/**
 * Reads unresolved Sentry issues and live span telemetry, synthesizes grounded
 * corrective rules inside a sendoff.sentry_doctor span, and persists results/learned-rules.json.
 */
export async function runSentryDoctor(opts?: {
  authToken?: string;
  org?: string;
  project?: string;
  modelSpec?: ModelSpec;
  outPath?: string;
  fetchFn?: typeof fetch;
  diagnoseFn?: (digests: SentryIssueDigest[]) => Promise<DoctorOutput>;
}): Promise<LearnedRulesArtifact> {
  const org = opts?.org ?? process.env.SENTRY_ORG ?? "";
  const project = opts?.project ?? process.env.SENTRY_PROJECT ?? "";
  const outPath = opts?.outPath ?? DEFAULT_LEARNED_RULES_PATH;
  const existing = loadLearnedRulesFile(outPath);
  const generation = (existing?.generation ?? 0) + 1;

  return Sentry.withIsolationScope(async (scope) => {
    scope.setTag("mode", "benchmark");
    scope.setTag("component", "sentry_doctor");
    Sentry.setConversationId(`doctor_gen_${generation}`);

    return Sentry.startSpan(
      {
        name: "sendoff.sentry_doctor",
        op: "agent.self_heal",
        attributes: {
          "doctor.org": org,
          "doctor.project": project,
          "doctor.generation": generation,
        },
      },
      async (span) => {
      const [digests, telemetrySummary] = await Promise.all([
        fetchSentryIssueDigests({
          ...(opts?.authToken !== undefined ? { authToken: opts.authToken } : {}),
          ...(opts?.org !== undefined ? { org: opts.org } : {}),
          ...(opts?.project !== undefined ? { project: opts.project } : {}),
          ...(opts?.fetchFn ? { fetchFn: opts.fetchFn } : {}),
        }),
        fetchSentrySpanTelemetry({
          ...(opts?.authToken !== undefined ? { authToken: opts.authToken } : {}),
          ...(opts?.org !== undefined ? { org: opts.org } : {}),
          ...(opts?.fetchFn ? { fetchFn: opts.fetchFn } : {}),
        }),
      ]);

      const validTraceIds = new Set([
        ...digests.flatMap((d) => d.traceIds),
        ...telemetrySummary.duplicatePreflightTraces.map((t) => t.traceId),
        ...telemetrySummary.slowestRuns.map((t) => t.traceId),
      ]);

      if (digests.length === 0 && telemetrySummary.duplicatePreflightTraces.length === 0) {
        const emptyArtifact: LearnedRulesArtifact = {
          generatedAt: new Date().toISOString(),
          generation,
          source: "sentry_api",
          org,
          project,
          issuesAnalyzed: 0,
          telemetrySummary,
          diagnoses: [],
        };
        saveLearnedRulesFile(emptyArtifact, outPath);
        span.setAttribute("doctor.issues_analyzed", 0);
        span.setAttribute("doctor.rules_count", 0);
        return emptyArtifact;
      }

      const rawOutput = opts?.diagnoseFn
        ? DoctorOutputSchema.parse(await opts.diagnoseFn(digests))
        : await defaultDiagnose(digests, telemetrySummary, opts?.modelSpec);

      // ponytail: strict allowlist strips hallucinated traceIds in one pass
      const groundedDiagnoses = rawOutput.diagnoses.map((d) => ({
        ...d,
        evidenceTraceIds: d.evidenceTraceIds.filter((tid) => validTraceIds.has(tid)),
      }));

      const detectedOmit = [
        ...new Set(
          telemetrySummary.duplicatePreflightTraces.flatMap((t) =>
            t.redundantTools.filter(
              (name): name is "scan_scam_language" | "check_link_safety" =>
                name === "scan_scam_language" || name === "check_link_safety",
            ),
          ),
        ),
      ];
      // Preserve previously applied omit patch if current window no longer emits duplicates
      // so the closed-loop fix stays latched instead of regressing after the bug is gone.
      const omitTools =
        detectedOmit.length > 0
          ? detectedOmit
          : (existing?.runtimePatch?.omitTools ?? []);
      const runtimePatch: RuntimePatch | undefined =
        omitTools.length > 0
          ? {
              omitTools,
              reason:
                detectedOmit.length > 0
                  ? `Detected ${telemetrySummary.duplicatePreflightTraces.length} trace(s) running preflight-covered tools inside LLM loop.`
                  : "Latched from previous Sentry Doctor span telemetry detection.",
            }
          : undefined;

      const artifact: LearnedRulesArtifact = {
        generatedAt: new Date().toISOString(),
        generation,
        source: "sentry_api",
        org,
        project,
        issuesAnalyzed: digests.length,
        telemetrySummary,
        ...(runtimePatch ? { runtimePatch } : {}),
        diagnoses: groundedDiagnoses,
      };
      saveLearnedRulesFile(artifact, outPath);

      const groundedTraceCount = groundedDiagnoses.reduce(
        (sum, d) => sum + d.evidenceTraceIds.length,
        0,
      );
      span.setAttribute("doctor.issues_analyzed", digests.length);
      span.setAttribute("doctor.rules_count", groundedDiagnoses.length);
      span.setAttribute("doctor.evidence_trace_count", groundedTraceCount);
      span.setAttribute("doctor.duplicate_preflight_traces", telemetrySummary.duplicatePreflightTraces.length);
      span.setAttribute("doctor.generation", generation);
      return artifact;
      },
    );
  });
}
