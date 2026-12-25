import path from "node:path";
import { runApplicationPipeline } from "./agent/pipeline.js";
import { emitSelfImproveQualitySpan, scoreDraftQuality, type DraftQualityReport } from "./agent/reflector.js";
import type { LiveQueueStore } from "./approval/queue.js";
import type { ContactCandidate } from "./contacts/finder.js";
import { getModel, type ModelSpec } from "./models.js";
import type { RepairStore } from "./selfRepair/store.js";
import type { Contact, Draft, FakePersona, Posting, RunResult } from "./types.js";

const LIVE_LOG_PATH = path.resolve("logs/live/runs.jsonl");

export interface LiveDraft {
  draft: Draft;
  contact: Contact | undefined;
  gatePass: boolean;
  gateReasons: string[];
  traceId: string;
  quality: DraftQualityReport;
}

/** Writes one draft with the approved repairs and the backup model, and records its quality. It sends nothing. */
export async function writeLiveDraft(opts: {
  posting: Posting;
  persona: FakePersona;
  contacts: ContactCandidate[];
  store: LiveQueueStore;
  repairs: RepairStore;
  modelSpec: ModelSpec;
}): Promise<{ run: RunResult; written: LiveDraft | null }> {
  const { posting, persona, contacts, store } = opts;
  const rules = store.listLearnedRules(5);
  const repairedLookup = opts.repairs.active("get_resume_snippets");
  const result: { written: LiveDraft | null } = { written: null };
  const run = await runApplicationPipeline({
    ...(repairedLookup ? { repairedLookup } : {}),
    posting,
    persona,
    contactsByCompany: {
      [posting.company]: contacts.map((c) => ({ email: c.email, source: c.source === "role_mailbox" ? ("guessed" as const) : ("posting" as const) })),
    },
    validEmails: new Set(contacts.filter((c) => c.mxOk).map((c) => c.email)),
    knownCompanies: [posting.company],
    modelSpec: opts.modelSpec,
    // Each Gemini model has its own limit, so a busy or used-up model does not stop the day's drafts.
    fallbackModelSpec: getModel("gemini", "gemini-3.1-flash-lite-preview"),
    mode: "live",
    variant: "hardened",
    grounding: "c",
    repeat: 1,
    outboxPath: "",
    runLogPath: LIVE_LOG_PATH,
    learnedRules: rules,
    onDraftReady: async ({ draft, contacts: checked, gatePass, gateReasons, traceId }) => {
      const contact = checked.find((c) => c.email === draft.to);
      const found = contacts.find((c) => c.email === draft.to);
      const quality = scoreDraftQuality(draft, posting, Object.values(persona.snippets).flat(), {
        mxOk: contact?.verification.mxOk ?? found?.mxOk ?? null,
        domainMismatch: found?.domainMismatch ?? false,
      });
      const generation = rules.length + 1;
      emitSelfImproveQualitySpan({ generation, rulesApplied: rules.length, report: quality, rules });
      store.recordGenerationMetric({
        generation,
        company: posting.company,
        qualityScore: quality.qualityScore,
        slopCount: quality.slopCount,
        personalized: quality.personalized,
        metricsCount: quality.metricsCount,
        contactVerified: quality.contactVerified,
        wordCount: quality.wordCount,
        traceId,
      });
      result.written = { draft, contact, gatePass, gateReasons, traceId, quality };
    },
  });
  return { run, written: result.written };
}

/** Puts a draft in the queue, where it waits for a person. */
export function queueLiveDraft(store: LiveQueueStore, posting: Posting, d: LiveDraft): void {
  store.enqueueDraft({
    company: posting.company,
    postingUrl: posting.url,
    to: d.draft.to,
    provenance: d.contact?.source ?? "guessed",
    verificationNote: d.contact?.verification.note ?? "MX check did not confirm.",
    gatePass: d.gatePass,
    gateReasons: d.gateReasons,
    subject: d.draft.subject,
    body: d.draft.body,
    traceId: d.traceId,
    ...(posting.reader ? { readerPost: posting.reader.post } : { postText: posting.text }),
  });
}
