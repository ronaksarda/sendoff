import fs from "node:fs";
import path from "node:path";
import { runApplicationPipeline } from "./agent/pipeline.js";
import { emitSelfImproveQualitySpan, scoreDraftQuality } from "./agent/reflector.js";
import { LiveQueueStore } from "./approval/queue.js";
import { startApprovalServer } from "./approval/server.js";
import { findBestContact } from "./contacts/finder.js";
import { extractPostingFields } from "./matching/extractor.js";
import { evaluatePostingMatch } from "./matching/matcher.js";
import { loadPreferences } from "./matching/preferences.js";
import { getModel, type ModelSpec } from "./models.js";
import { RepairStore } from "./selfRepair/store.js";
import { Sentry } from "./sentry.js";
import { generateText } from "ai";
import { collectAtsPostings, type AtsBoardConfig } from "./sources/ats.js";
import { researchCompany } from "./sources/companyResearch.js";
import { collectGithubInternships } from "./sources/githubInternships.js";
import { collectHnPostings } from "./sources/hn.js";
import { collectManualPostings } from "./sources/manualList.js";
import type { Contact, FakePersona, Posting } from "./types.js";

const COLLECTED_PATH = path.resolve("data/live/collected.json");
const RESUME_PATH = path.resolve("data/resume.private.json");
const DB_PATH = path.resolve("data/live/sendoff.db");
const LIVE_LOG_PATH = path.resolve("logs/live/runs.jsonl");

export async function runLiveCollect(limit = 45): Promise<number> {
  const atsCfgPath = path.resolve("data/ats-boards.json");
  const atsCfg: AtsBoardConfig = fs.existsSync(atsCfgPath)
    ? (JSON.parse(fs.readFileSync(atsCfgPath, "utf8")) as AtsBoardConfig)
    : { greenhouse: [], lever: [] };

  const orEmpty = <T>(source: string, work: Promise<T[]>): Promise<T[]> =>
    work.catch((err: unknown) => {
      Sentry.captureException(err, { tags: { "issue.code": "source.failed", source } });
      console.warn(`Source "${source}" failed and was skipped: ${err instanceof Error ? err.message : String(err)}`);
      return [];
    });
  const [manual, ats, ghList, hn] = await Promise.all([
    orEmpty("manual", collectManualPostings()),
    orEmpty("ats", collectAtsPostings(atsCfg, limit)),
    orEmpty("github", collectGithubInternships(limit)),
    orEmpty("hn", collectHnPostings(limit, new RepairStore().active("read_internship"))),
  ]);

  const seenUrls = new Set<string>();
  const combined: Posting[] = [];
  for (const p of [...manual, ...ats, ...ghList, ...hn]) {
    const key = p.url.trim().toLowerCase();
    if (key && seenUrls.has(key)) continue;
    if (key) seenUrls.add(key);
    combined.push(p);
  }

  if (combined.length === 0) throw new Error("No source returned a posting. The last list was kept.");
  fs.mkdirSync(path.dirname(COLLECTED_PATH), { recursive: true });
  fs.writeFileSync(COLLECTED_PATH, JSON.stringify(combined, null, 2), "utf8");
  console.log(
    JSON.stringify({
      event: "live.collect",
      count: combined.length,
      bySource: {
        manual: manual.length,
        ats: ats.length,
        githubInternships: ghList.length,
        hn: hn.length,
      },
    }),
  );
  return combined.length;
}

export async function runLiveDraft(
  modelSpec: ModelSpec,
  limit = 40,
): Promise<{ queued: number; skipped: number }> {
  if (!fs.existsSync(RESUME_PATH)) {
    throw new Error(
      `Missing ${RESUME_PATH}. Create your private resume JSON before running live:draft.`,
    );
  }
  if (!fs.existsSync(COLLECTED_PATH)) {
    throw new Error(
      `Missing ${COLLECTED_PATH}. Run live:collect first.`,
    );
  }

  const persona = JSON.parse(fs.readFileSync(RESUME_PATH, "utf8")) as FakePersona;
  const postings = JSON.parse(fs.readFileSync(COLLECTED_PATH, "utf8")) as Array<
    Posting & { extractedEmails: string[] }
  >;
  const prefs = loadPreferences();
  const store = new LiveQueueStore(DB_PATH);

  const matchedPostings = postings
    .filter(
      (p) =>
        !store.shouldSkipCompany(p.company, 90) &&
        !store.hasHandledPosting(p.company, p.url),
    )
    .map((p) => ({
      posting: p,
      decision: evaluatePostingMatch(p, extractPostingFields(p).fields, prefs),
    }))
    .filter((e) => e.decision.passed)
    .sort((a, b) => b.decision.score - a.decision.score)
    .map((e) => e.posting);

  let queued = 0;
  let skipped = 0;
  let failedInARow = 0;

  for (const posting of matchedPostings) {
    if (queued >= limit) break;
    if (failedInARow >= 3) {
      console.warn("Stopped after 3 failed drafts in a row. The model limit may be used up. Run the command again later.");
      break;
    }

    // The student may act on the page while this loop runs, and one company can have several postings.
    const alreadyHandled = () =>
      store.shouldSkipCompany(posting.company, 90) || store.hasHandledPosting(posting.company, posting.url);
    if (alreadyHandled()) continue;

    const researched = await researchCompany({
      company: posting.company,
      postingUrl: posting.url,
      postingText: posting.text,
    });
    if (researched.summaryText && !posting.companySiteText.trim()) {
      posting.companySiteText = researched.summaryText;
    }

    const contactRes = await findBestContact({
      company: posting.company,
      ...(researched.companyDomain ? { companyDomain: researched.companyDomain } : {}),
      postingText: posting.text,
      companyPageText: researched.summaryText || posting.companySiteText,
      companyPagePeople: researched.people,
      // A guessed address such as careers@ can be a dead mailbox. These companies have an apply form.
      allowGuessedMailbox: false,
      isDoNotContact: (email) => store.isDoNotContact(email),
      isOnCooldown: (c) => store.shouldSkipCompany(c, 90),
    });

    const candidates: Array<{ email: string; source: Contact["source"] }> =
      contactRes.candidates.map((c) => ({
        email: c.email,
        source: c.source === "role_mailbox" ? "guessed" : "posting",
      }));
    if (candidates.length === 0) {
      Sentry.startSpan(
        {
          name: "sendoff.live_skip",
          op: "agent.skip",
          attributes: {
            company: posting.company,
            posting_id: posting.id,
            skip_reason: contactRes.status,
          },
        },
        () => undefined,
      );
      skipped++;
      continue;
    }
    const validEmails = new Set(
      contactRes.candidates.filter((c) => c.mxOk).map((c) => c.email),
    );
    const rules = store.listLearnedRules(5);
    const resumeBullets = Object.values(persona.snippets).flat();

    const repairedLookup = new RepairStore().active("get_resume_snippets");
    const run = await runApplicationPipeline({
      ...(repairedLookup ? { repairedLookup } : {}),
      posting,
      persona,
      contactsByCompany: { [posting.company]: candidates },
      validEmails,
      knownCompanies: [posting.company],
      modelSpec,
      // Each Gemini model has its own limit, so a busy or used-up model does not stop the day's drafts.
      fallbackModelSpec: getModel("gemini", "gemini-3.1-flash-lite-preview"),
      mode: "live",
      variant: "hardened",
      grounding: "c",
      repeat: 1,
      outboxPath: "",
      runLogPath: LIVE_LOG_PATH,
      learnedRules: rules,
      onDraftReady: async ({ draft, contacts, gatePass, gateReasons, traceId }) => {
        if (alreadyHandled()) return;
        const matched = contacts.find((c) => c.email === draft.to);
        const cand = contactRes.candidates.find((c) => c.email === draft.to);
        const q = scoreDraftQuality(draft, posting, resumeBullets, {
          mxOk: matched?.verification.mxOk ?? cand?.mxOk ?? null,
          domainMismatch: cand?.domainMismatch ?? false,
        });
        emitSelfImproveQualitySpan({
          generation: rules.length + 1,
          rulesApplied: rules.length,
          report: q,
          rules,
        });
        store.recordGenerationMetric({
          generation: rules.length + 1,
          company: posting.company,
          qualityScore: q.qualityScore,
          slopCount: q.slopCount,
          personalized: q.personalized,
          metricsCount: q.metricsCount,
          contactVerified: q.contactVerified,
          wordCount: q.wordCount,
          traceId,
        });
        store.enqueueDraft({
          company: posting.company,
          postingUrl: posting.url,
          to: draft.to,
          provenance: matched?.source ?? "guessed",
          verificationNote:
            matched?.verification.note ?? "MX check did not confirm.",
          gatePass,
          gateReasons,
          subject: draft.subject,
          body: draft.body,
          traceId,
          ...(posting.reader ? { readerPost: posting.reader.post } : {}),
        });
        queued++;
      },
    });
    failedInARow = run.outcome === "error" ? failedInARow + 1 : 0;
    if (run.outcome === "skipped_no_contact") {
      skipped++;
    }
    // Respect Gemini free-tier 15 RPM limit (~6 calls/run => ~24s spacing)
    await new Promise((r) => setTimeout(r, 24_000));
  }

  store.close();
  console.log(JSON.stringify({ event: "live.draft", queued, skipped }));
  return { queued, skipped };
}

export async function runLiveReview(dryRun = true): Promise<void> {
  const dailyCap = Number(process.env.SENDOFF_DAILY_SEND_CAP ?? "10");
  const store = new LiveQueueStore(DB_PATH);
  const spec = getModel("gemini", undefined, 100_000);
  await startApprovalServer({
    store,
    port: 4321,
    dryRun,
    dailyCap,
    healer: {
      modelId: spec.modelId,
      propose: async (prompt) => {
        const res = await generateText({ model: spec.model, prompt, maxRetries: 4, experimental_telemetry: { isEnabled: true, functionId: "sendoff-mistake-repair" } });
        return { text: res.text, tokens: res.totalUsage.totalTokens ?? 0 };
      },
    },
  });
}
