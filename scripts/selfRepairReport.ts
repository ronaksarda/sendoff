// Collects the files of one `npm run checkup -- --with-runs` into results/selfrepair/report.json for the public page.
import fs from "node:fs";
import type { SelfRepairReport, RunCounts } from "../src/bench/selfRepairHtml.js";
import type { BoardRun, Health } from "../src/selfRepair/checkup.js";
import { RepairStore, type PulseStrip } from "../src/selfRepair/store.js";

const read = <T>(file: string): T => JSON.parse(fs.readFileSync(file, "utf8")) as T;
const counts = (b: BoardRun, strip: PulseStrip): RunCounts => {
  const done = b.runs.filter((r) => r.outcome !== "error");
  return {
    runs: b.runs.length,
    lookups: strip.calls,
    emails: b.emails.length,
    flaggedEmails: done.filter((r) => (r.claimsUnsupported ?? 0) > 0).length,
    meanTokens: Math.round(done.reduce((n, r) => n + r.inputTokens + r.outputTokens, 0) / Math.max(1, done.length)),
  };
};

const id = process.argv[2];
const proposal = new RepairStore().list().find((p) => (id ? p.id === id : true));
if (!proposal?.trial) throw new Error("No repair with a trial found.");
const health = read<Health>("data/repairs/health.json");
const before = read<BoardRun>("results/selfrepair/before.json");
const report: SelfRepairReport = {
  checkedAt: health.checkedAt,
  agentModel: before.runs[0]!.model,
  proposal,
  before: counts(before, proposal.before),
  trial: counts(read<BoardRun>("results/selfrepair/trial.json"), proposal.trial),
};
fs.writeFileSync("results/selfrepair/report.json", `${JSON.stringify(report, null, 1)}\n`);
console.log(JSON.stringify({ ...report, proposal: { ...proposal, oldCode: "", newCode: "" } }, null, 1));
