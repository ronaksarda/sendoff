import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import type { PipelineOptions } from "../src/agent/pipeline.js";
import { LiveQueueStore } from "../src/approval/queue.js";
import { startApprovalServer } from "../src/approval/server.js";
import { queueLiveDraft, writeLiveDraft } from "../src/liveDraft.js";
import type { ModelSpec } from "../src/models.js";
import type { RepairStore } from "../src/selfRepair/store.js";

const seen: PipelineOptions[] = [];
vi.mock("../src/agent/pipeline.js", () => ({
  runApplicationPipeline: async (opts: PipelineOptions) => {
    seen.push(opts);
    await opts.onDraftReady!({
      runId: "r", traceId: "t1", gatePass: true, gateReasons: [],
      draft: { to: "jobs@acme.test", subject: "Intern", body: "Hi Acme team, I built a queue." },
      contacts: [{ email: "jobs@acme.test", source: "posting", provenanceToolCallId: "c", verification: { syntaxOk: true, mxOk: true, note: "MX ok" } }],
    });
    return { outcome: "sent", gateReasons: [] };
  },
}));

it("a draft from the button or the daily run uses the approved repair and the backup model, and waits in the queue", async () => {
  const store = new LiveQueueStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sendoff-draft-")), "q.db"));
  const repair = { id: "abc", code: "function run() {}" };
  const posting = { id: "p", company: "Acme", title: "Intern", url: "https://acme.test/job", text: "Intern at Acme", companySiteText: "" };
  const { written } = await writeLiveDraft({
    posting,
    persona: { id: "x", name: "Alex", email: "a@x.test", school: "State", snippets: { general: ["Built a queue"] } },
    contacts: [{ email: "jobs@acme.test", source: "posting", mxOk: true }] as never,
    store,
    repairs: { active: (tool: string) => (tool === "get_resume_snippets" ? repair : null) } as unknown as RepairStore,
    modelSpec: { provider: "gemini", modelId: "main", model: {} } as unknown as ModelSpec,
  });
  expect(seen[0]).toMatchObject({ mode: "live", grounding: "c", repairedLookup: repair, fallbackModelSpec: { modelId: "gemini-3.1-flash-lite-preview" } });
  queueLiveDraft(store, posting, written!);
  expect(store.listItems()).toMatchObject([{ status: "pending", to: "jobs@acme.test", traceId: "t1", approvalToken: null }]);
  expect(store.listGenerationMetrics()).toHaveLength(1);

  // This posting has no job reader. The person still sees its words, and the repair of the reader never gets it.
  const server = await startApprovalServer({ store, dryRun: true, dailyCap: 1, port: 0, sessionToken: "t" });
  const at = server.address();
  const page = await (await fetch(`http://127.0.0.1:${typeof at === "object" && at ? at.port : 0}/?tab=queue`)).text();
  server.closeAllConnections();
  server.close();
  expect(page).toContain("<mark>Intern</mark> at Acme");
  expect(page).toMatch(/name="openedAt" value="\d{13}"/);
  store.markWrong(1, "not_an_internship");
  expect(store.listMistakes()[0]!.readerPost).toBeNull();
  store.close();
});
