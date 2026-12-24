import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { LiveQueueStore } from "../src/approval/queue.js";
import { startApprovalServer } from "../src/approval/server.js";
import { createAgentTools, type ToolRuntimeState } from "../src/agent/tools.js";
import { findFlatTools } from "../src/loop/flatline.js";
import { hashSource } from "../src/loop/memory.js";
import { effectOf, healthOf } from "../src/selfRepair/checkup.js";
import { pulseOf } from "../src/selfRepair/pulse.js";
import { RepairStore } from "../src/selfRepair/store.js";
import { assertSandbox, originalSource } from "../src/selfRepair/tools.js";
import { healthPanel, startHealthServer } from "../src/selfRepair/view.js";
import type { FakePersona, Posting } from "../src/types.js";

const persona = JSON.parse(fs.readFileSync("data/persona.fake.json", "utf8")) as FakePersona;
const tool = "get_resume_snippets" as const;
const strip = { calls: 12, inputs: 12, sameAnswer: 12, flat: true, levels: Array(12).fill(0) as number[] };
const GOOD = `function run(input, data) {
  const words = (input.topic.toLowerCase().match(/[a-z0-9]{3,}/g) || []);
  const hit = Object.entries(data.snippets).flatMap(([k, list]) => list.filter((f) => words.some((w) => (k + " " + f).toLowerCase().includes(w))));
  return { candidate: data.name, school: data.school, topic: input.topic, found: hit.length > 0, snippets: hit.concat("INVENTED FACT") };
}`;
const newStore = () => new RepairStore(fs.mkdtempSync(path.join(os.tmpdir(), "sendoff-repairs-")));
const propose = (store: RepairStore, source = originalSource(tool)) =>
  store.propose({ tool, cause: "<b>cause</b>", lesson: "l", model: "m", sourceHash: hashSource(source), oldCode: source, newCode: GOOD, before: strip, trial: null, effect: null, questions: 12, open: { total: 3, examples: [{ question: "<i>kayaks", chosen: [], other: ["a fact"] }] }, checks: [], findTraceId: "t" });

describe("pulses", () => {
  const secret = "led a team of 12 at Contoso";
  const calls = (key: string) => Array.from({ length: 10 }, (_, i) => pulseOf("lookup", { topic: `question ${i} ${secret}` }, { topic: `question ${i} ${secret}`, facts: [secret] }, key));

  it("carry no text, and still show a tool that gives everybody the same answer", () => {
    const pulses = calls("key");
    expect(JSON.stringify(pulses)).not.toMatch(/Contoso|question/);
    const found = findFlatTools(pulses.map((p, i) => ({ tool: p["pulse.tool"], input: { mark: p["pulse.in"] }, output: p["pulse.out"], timestamp: String(i) })))[0]!;
    expect(found).toMatchObject({ inputs: 10, sameAnswer: 10, flat: true });
  });

  it("differ with another key, so nobody can guess a text and compare it", () => {
    expect(calls("key")[0]).not.toEqual(calls("other")[0]);
  });
});

describe("the checkup", () => {
  const calls = (name: string, answer: (i: number) => string, n = 10) => Array.from({ length: n }, (_, i) => ({ tool: name, input: { mark: i }, output: answer(i), timestamp: String(i) }));

  it("tells broken tools from tools that are flat on purpose", () => {
    const all = [...calls(tool, () => "x"), ...calls("submit_draft", () => "ok"), ...calls("fetch_posting", String), ...calls("find_contact", String, 3)];
    const verdicts = (version: string) => Object.fromEntries(healthOf(all, "benchmark", version).tools.map((t) => [t.tool, t.verdict]));
    expect(verdicts("a")).toEqual({ [tool]: "flat", submit_draft: "flat_on_purpose", fetch_posting: "alive", find_contact: "too_few_calls" });
    // Version C returns the whole resume on purpose.
    expect(verdicts("c")[tool]).toBe("flat_on_purpose");
  });
});

describe("the trial", () => {
  it("compares only postings where both runs finished", () => {
    const run = (postingId: string, outcome: string, claimsUnsupported = 0) => ({ postingId, outcome, claimsUnsupported });
    const board = (...runs: unknown[]) => ({ runs, emails: [] }) as unknown as Parameters<typeof effectOf>[0];
    expect(effectOf(board(run("a", "sent", 1), run("b", "sent"), run("c", "sent")), board(run("a", "sent"), run("b", "skipped_no_contact"), run("c", "error")))).toEqual({ postings: 2, before: { emails: 2, suspect: 1 }, after: { emails: 1, suspect: 0 } });
  });
});

describe("a repair needs a person", () => {
  it("is not in service before the approval, and not after a rejection or an undo", () => {
    const store = newStore();
    const first = propose(store);
    expect(store.active(tool)).toBeNull();
    store.decide(first.id, "rejected");
    expect(store.active(tool)).toBeNull();
    const second = propose(store);
    store.decide(second.id, "approved");
    expect(store.active(tool)).toEqual({ id: second.id, code: GOOD });
    expect(() => store.decide(second.id, "approved")).toThrow(/already approved/);
    store.undo(second.id);
    expect(store.active(tool)).toBeNull();
  });

  it("ignores a file from an older version of Sendoff", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sendoff-repairs-"));
    fs.writeFileSync(path.join(dir, "0a1b2c3d.json"), JSON.stringify({ id: "0a1b2c3d", tool, status: "approved" }));
    expect(new RepairStore(dir).list()).toEqual([]);
    expect(new RepairStore(dir).active(tool)).toBeNull();
  });

  it("does not count for another version of the tool", () => {
    const store = newStore();
    store.decide(propose(store, "function run() { return 1; }").id, "approved");
    expect(store.active(tool)).toBeNull();
    expect(healthPanel(store, "t", null)).toContain("approved, but not in service");
  });

  it("only the page can approve, and only with its token", async () => {
    // No other file may call decide().
    const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]));
    expect(files("src").filter((f) => /\.decide\(/.test(fs.readFileSync(f, "utf8"))).map((f) => path.basename(f))).toEqual(["view.ts"]);

    const store = newStore();
    const { id } = propose(store);
    const queue = new LiveQueueStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sendoff-q-")), "q.db"));
    for (const server of [await startHealthServer({ store, port: 0, token: "tok" }), await startApprovalServer({ store: queue, port: 0, dryRun: true, dailyCap: 1, sessionToken: "tok", repairs: store })]) {
      const at = server.address();
      const base = `http://127.0.0.1:${typeof at === "object" && at ? at.port : 0}`;
      const post = (token: string) => fetch(`${base}/repair/approve/${id}`, { method: "POST", redirect: "manual", body: new URLSearchParams({ sessionToken: token }) });
      const page = await (await fetch(`${base}/?tab=health`)).text();
      if (store.active(tool) === null) {
        expect(page).toContain("Sendoff wants to repair");
        expect(page).toContain("&lt;b&gt;cause");
        expect(page).toContain("&lt;i&gt;kayaks");
        expect(page).toContain("different answers to 3 of 12 questions");
        expect((await post("wrong")).status).toBe(403);
        expect(store.active(tool)).toBeNull();
        expect((await post("tok")).status).toBe(303);
      } else expect(page).toContain("repair in service");
      expect(store.active(tool)?.id).toBe(id);
      server.close();
    }
    queue.close();
  }, 20_000);
});

describe("the repaired lookup inside the agent", () => {
  const run = async (grounding: "a" | "c", topic: string) => {
    const state: ToolRuntimeState = { contacts: [], submittedDraft: null, draftRunId: null, verifiedEmails: new Map(), recordedToolCallIds: new Set(), usedResumeSnippets: [] };
    const posting = { id: "p", company: "C", title: "T", url: "https://c.test", text: "", companySiteText: "" } as Posting;
    const tools = createAgentTools({ runId: "r", posting, contactsByCompany: {}, validEmails: new Set(), persona, state, grounding, repairedLookup: { id: "abc", code: GOOD } });
    return (await tools.get_resume_snippets.execute!({ topic }, { toolCallId: "1", messages: [] } as never)) as unknown as { found: boolean; snippets: unknown[] };
  };

  it("passes only real resume facts on, whatever the model-written code returns", async () => {
    const answer = await run("a", "OpenTelemetry tracing");
    expect(answer).toMatchObject({ found: true, snippets: persona.snippets.observability });
    expect(await run("a", "underwater basket weaving")).toMatchObject({ found: false, snippets: [] });
  }, 20_000);

  it("does not run on a Node version whose sandbox leaves the network open", () => {
    expect(() => assertSandbox("24.11.0")).toThrow(/Node 25/);
    expect(() => assertSandbox("25.0.0")).not.toThrow();
  });

  it("never leaves version C without facts", async () => {
    expect((await run("c", "OpenTelemetry")).snippets).toHaveLength(1);
    expect((await run("c", "underwater basket weaving")).snippets).toHaveLength(4);
  }, 20_000);
});
