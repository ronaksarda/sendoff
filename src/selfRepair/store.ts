import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { hashSource } from "../loop/memory.js";
import { isRepairable, originalSource, type ActiveRepair, type RepairableTool } from "./tools.js";

export interface PulseStrip {
  calls: number;
  inputs: number;
  sameAnswer: number;
  flat: boolean;
  /** Which answer each call got, in time order. */
  levels: number[];
}

/** Emails that the agent wrote for the same postings, and how many of them hold a claim that the word check cannot find in the resume. */
export interface TrialEffect {
  postings: number;
  before: { emails: number; suspect: number };
  after: { emails: number; suspect: number };
}

export interface RepairProposal {
  id: string;
  tool: RepairableTool;
  status: "pending" | "approved" | "rejected";
  createdAt: string;
  decidedAt: string | null;
  cause: string;
  lesson: string;
  model: string;
  /** The code that ran when the bug was found. An approval counts only for this version. */
  sourceHash: string;
  oldCode: string;
  newCode: string;
  /** The pulse before the repair. A repair that starts from marked mistakes has none. */
  before: PulseStrip | null;
  /** New code on the fictional benchmark, before anyone approves it. */
  trial: PulseStrip | null;
  effect: TrialEffect | null;
  /** Different recorded questions in the proof. */
  questions: number;
  checks: string[];
  /** For a repair that starts from mistakes: how many the model saw, and every other post whose answer changes. */
  mistakes?: { shown: number; hidden: number; changed: Array<{ post: string; was: boolean; now: boolean }> };
  /** Questions that the three repairs answer differently. A person has to look at these. */
  open: { total: number; examples: Array<{ question: string; chosen: string[]; other: string[] }> };
  findTraceId: string;
}

/** Proposals as files, one per repair. Only `decide` can make a repair active, and only the review page calls it. */
export class RepairStore {
  constructor(private readonly dir: string = path.resolve("data/repairs")) {}

  private file(id: string): string {
    if (!/^[a-f0-9]{8}$/.test(id)) throw new Error("Invalid repair id.");
    return path.join(this.dir, `${id}.json`);
  }

  list(): RepairProposal[] {
    if (!fs.existsSync(this.dir)) return [];
    return fs
      .readdirSync(this.dir)
      .filter((f) => /^[a-f0-9]{8}\.json$/.test(f))
      .map((f) => JSON.parse(fs.readFileSync(path.join(this.dir, f), "utf8")) as RepairProposal)
      // A file from an older version of Sendoff must not break the approval page.
      .filter((p) => p.open !== undefined)
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  }

  private write(p: RepairProposal): void {
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(this.file(p.id), `${JSON.stringify(p, null, 1)}\n`);
  }

  /** A new proposal always waits. It replaces an older one that waits for the same tool. */
  propose(p: Omit<RepairProposal, "id" | "status" | "createdAt" | "decidedAt">): RepairProposal {
    for (const old of this.list()) {
      if (old.tool === p.tool && old.status === "pending") this.write({ ...old, status: "rejected", decidedAt: new Date().toISOString() });
    }
    const proposal: RepairProposal = { ...p, id: crypto.randomBytes(4).toString("hex"), status: "pending", createdAt: new Date().toISOString(), decidedAt: null };
    this.write(proposal);
    return proposal;
  }

  decide(id: string, decision: "approved" | "rejected"): RepairProposal {
    const p = this.list().find((x) => x.id === id);
    if (!p) throw new Error("This repair does not exist.");
    if (p.status !== "pending") throw new Error(`This repair is already ${p.status}.`);
    const decided = { ...p, status: decision, decidedAt: new Date().toISOString() };
    this.write(decided);
    return decided;
  }

  /** Takes an approved repair out of service again. */
  undo(id: string): void {
    const p = this.list().find((x) => x.id === id);
    if (p?.status !== "approved") throw new Error("Only an approved repair can be undone.");
    this.write({ ...p, status: "rejected", decidedAt: new Date().toISOString() });
  }

  /** The code in service, or null for the original. A repair of an older source is not used. */
  active(tool: string): ActiveRepair | null {
    if (!isRepairable(tool)) return null;
    const p = this.list().find((x) => x.tool === tool && x.status === "approved");
    return p && p.sourceHash === hashSource(originalSource(tool)) ? { id: p.id, code: p.newCode } : null;
  }
}
