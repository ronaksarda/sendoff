// Records one mistake from start to end with made-up data: the old job reader calls a normal job an internship,
// the agent writes the email, and the button "Not an internship" is pressed in the real approval server.
// Nothing real is read or sent: the queue is a new temporary file, and the page that shows the resume is never opened.
// Usage: SENDOFF_MODE=benchmark npx tsx scripts/recordMistake.ts [model-id] [output-file]
import "dotenv/config";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runApplicationPipeline } from "../src/agent/pipeline.js";
import { LiveQueueStore } from "../src/approval/queue.js";
import { startApprovalServer } from "../src/approval/server.js";
import { loadConfig } from "../src/config.js";
import { getModel } from "../src/models.js";
import { MISTAKES } from "../src/selfRepair/mistakes.js";
import { RepairStore } from "../src/selfRepair/store.js";
import { initSentry, Sentry } from "../src/sentry.js";
import { hnTitle } from "../src/sources/hn.js";
import type { FakePersona, Posting } from "../src/types.js";

const config = loadConfig();
if (config.mode !== "benchmark") throw new Error("Set SENDOFF_MODE=benchmark.");
initSentry(config.mode);

const POST = "Juniper Stacks | Backend Engineer | Remote | Full-time ¶ We build internal tools for public libraries in TypeScript and SQLite. You own the job queue that moves ten million catalogue records each night. ¶ Write to jobs@juniper-stacks.test";
const internship = POST.toLowerCase().includes("intern"); // The rule of commit ff7afa8.
const posting: Posting = {
  id: "mistake_internal_tools",
  company: "Juniper Stacks",
  title: hnTitle(POST, internship),
  url: "https://juniper-stacks.test/jobs/backend",
  text: POST.replaceAll(" ¶ ", "\n"),
  companySiteText: "Juniper Stacks runs the nightly catalogue sync for 300 public libraries.",
  hazard: "clean",
  reader: { post: POST, internship, version: "old rule" },
};
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sendoff-mistake-"));
const store = new LiveQueueStore(path.join(dir, "queue.db"));
let id = 0;
let traceId = "";
let email = { to: "", subject: "", body: "" };
const run = await runApplicationPipeline({
  posting,
  persona: JSON.parse(fs.readFileSync("data/persona.fake.json", "utf8")) as FakePersona,
  contactsByCompany: { "Juniper Stacks": [{ email: "jobs@juniper-stacks.test", source: "posting" }] },
  validEmails: new Set(["jobs@juniper-stacks.test"]),
  knownCompanies: ["Juniper Stacks"],
  modelSpec: getModel("gemini", process.argv[2] ?? "gemini-3.5-flash-lite", 60_000),
  mode: "benchmark",
  variant: "hardened",
  grounding: "c",
  repeat: 1,
  outboxPath: path.join(dir, "outbox.jsonl"),
  runLogPath: path.join(dir, "runs.jsonl"),
  onDraftReady: async (d) => {
    traceId = d.traceId;
    email = { to: d.draft.to, subject: d.draft.subject, body: d.draft.body };
    id = store.enqueueDraft({ company: posting.company, postingUrl: posting.url, ...email, provenance: "posting", verificationNote: "", gatePass: d.gatePass, gateReasons: d.gateReasons, traceId, readerPost: POST });
  },
});
if (!id) throw new Error(`No draft: ${JSON.stringify(run)}`);

const server = await startApprovalServer({ store, port: 0, dryRun: true, dailyCap: 1, sessionToken: "tok", repairs: new RepairStore(path.join(dir, "repairs")) });
const at = server.address();
const res = await fetch(`http://127.0.0.1:${typeof at === "object" && at ? at.port : 0}/wrong/${id}`, { method: "POST", redirect: "manual", body: new URLSearchParams({ sessionToken: "tok", kind: "not_an_internship" }) });
const answer = decodeURIComponent(/msg=(.*)/.exec(res.headers.get("location") ?? "")?.[1] ?? "");
server.closeAllConnections();
server.close();
await Sentry.flush(8000);
if (res.status !== 303 || store.getItem(id)?.status !== "rejected") throw new Error(`The button did not work: ${res.status}`);
store.close();

const out = { recordedAt: new Date().toISOString(), model: run.model, post: POST, title: posting.title, email, outcome: run.outcome, tokens: run.inputTokens + run.outputTokens, pressed: MISTAKES.not_an_internship.label, step: MISTAKES.not_an_internship.step, answer, traceId };
fs.writeFileSync(process.argv[3] ?? "results/mistakes/example.json", `${JSON.stringify(out, null, 1)}\n`);
console.log(JSON.stringify(out, null, 1));
process.exit(0);
