import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { runApplicationPipeline } from "../src/agent/pipeline.js";
import { LiveQueueStore } from "../src/approval/queue.js";
import { startApprovalServer } from "../src/approval/server.js";
import type { Propose } from "../src/loop/repair.js";
import { extractPostingFields } from "../src/matching/extractor.js";
import { judgeReader, MISTAKES, repairReader, reportMistake, withoutPeople, type MistakeKind } from "../src/selfRepair/mistakes.js";
import { RepairStore } from "../src/selfRepair/store.js";
import { originalSource } from "../src/selfRepair/tools.js";
import { Sentry } from "../src/sentry.js";
import { collectHnPostings, readInternships } from "../src/sources/hn.js";

const tmp = (name: string) => fs.mkdtempSync(path.join(os.tmpdir(), `sendoff-${name}-`));
// The rule that was in service until 23 December 2026.
const OLD = 'function run(input) { return { internship: input.post.toLowerCase().includes("intern") }; }';
const GOOD = "function run(input) { return { internship: /\\binterns?\\b|\\binternships?\\b/i.test(input.post) }; }";
const reply = (code: string) => ({ text: `VERDICT: broken\nCAUSE: It looks for letters.\nLESSON: Match words.\n\`\`\`js\n${code}\n\`\`\``, tokens: 1 });
const wrongPosts = ["Acme | Engineer | NYC ¶ We build internal tools.", "Birch | Developer | Oslo ¶ For international clients.", "Cedar | Engineer | Rome ¶ An internal platform team."];
const others = ["Delta | Software Engineer Intern | Remote", "Elm | Engineer | Bonn ¶ We have internal agents.", "Fir | Engineer | Kyiv ¶ We build maps."];

describe("the job reader in the repair loop", () => {
  const run = (propose: Propose, wrong = wrongPosts, store = new RepairStore(tmp("r"))) => repairReader({ wrong, others, source: OLD, original: OLD, model: "m", propose, store });

  it("shows some mistakes to the model, keeps the others for the last check, and lists every other change", async () => {
    const prompts: string[] = [];
    const { proposal } = await run(async (p) => (prompts.push(p), reply(GOOD)));
    expect(proposal).toMatchObject({ status: "pending", tool: "read_internship", questions: 6, mistakes: { shown: 2, hidden: 1, changed: [{ post: others[1], was: true, now: false }] } });
    for (const p of prompts) {
      expect(p).toContain("Acme");
      expect(p).not.toContain("Birch");
    }
  }, 30_000);

  it("refuses a repair that knows only the posts it saw", async () => {
    const learnedByHeart = 'function run(input) { return { internship: input.post.toLowerCase().includes("intern") && !/internal/i.test(input.post) }; }';
    const result = await run(async () => reply(learnedByHeart));
    expect(result.proposal).toBeNull();
    expect(result.vote!.attempts.at(-1)).toMatchObject({ onHidden: true });
  }, 30_000);

  it("refuses a reader that says no to everything, that throws, or that gives no clear answer", async () => {
    const calls = wrongPosts.map((post, i) => ({ tool: "t", input: { post }, output: null, timestamp: String(i) }));
    const problems = async (code: string) => (await judgeReader(code, calls, new Set(wrongPosts))).problems.join();
    expect(await problems("function run() { return { internship: false }; }")).toContain("is an internship");
    expect(await problems("function run() { throw new Error('x'); }")).toContain("for every post");
    expect(await problems("function run() { return { internship: 'no' }; }")).toContain("for every post");
    expect(await problems(OLD)).toContain("3 posts that a person marked as wrong");
    expect(await problems(GOOD)).toBe("");
  }, 30_000);

  it("needs two different posts, and leaves a reader alone that is already right", async () => {
    const never: Propose = () => Promise.reject(new Error("must not be called"));
    expect((await run(never, [wrongPosts[0]!, wrongPosts[0]!])).reason).toContain("needs 2");
    const done = await repairReader({ wrong: wrongPosts, others, source: GOOD, model: "m", propose: never, store: new RepairStore(tmp("r")) });
    expect(done.reason).toContain("already gets these posts right");
  }, 30_000);

  it("takes people out of a post before a model sees it", () => {
    const text = withoutPeople("Contact Jane Doe, jane.doe@acme.test or bob [at] acme [dot] com, https://www.linkedin.com/in/jane or @janedoe. I'm Kim! Ask Zed Quill. Engineer at Acme.", ["Zed Quill"]);
    expect(text).not.toMatch(/Jane|jane|bob|Kim|Zed/);
    expect(text).toContain("Engineer at Acme.");
  });
});

const issues: Array<{ message?: string; extra?: object; contexts?: { trace?: { trace_id: string } } }> = [];
const spans: Array<ReturnType<typeof Sentry.spanToJSON>> = [];
beforeAll(() => {
  const client = Sentry.init({ dsn: "https://a@o1.ingest.sentry.io/1", tracesSampleRate: 1, defaultIntegrations: false, beforeSend: (e) => (issues.push(e as never), null), transport: () => ({ send: async () => ({}), flush: async () => true }) });
  client!.on("spanEnd", (span) => void spans.push(Sentry.spanToJSON(span)));
});
afterAll(() => Sentry.close(0));

it("puts a mistake into the trace of the wrong email, with the kind, the step and nothing else", async () => {
  const trace = "0123456789abcdef0123456789abcdef";
  issues.length = 0;
  reportMistake("wrong_person", trace);
  reportMistake("bounced", "");
  await Sentry.flush(500);
  expect(issues[0]!.message).toContain("[outcome.mistake]");
  expect(issues[0]!.extra).toEqual({ kind: "wrong_person", step: "find_contact", traceId: trace });
  expect(issues[0]!.contexts!.trace!.trace_id).toBe(trace);
  const [first, second] = spans.filter((s) => s.name === "sendoff.mistake");
  expect(first).toMatchObject({ trace_id: trace, attributes: { "mistake.kind": "wrong_person", "mistake.step": "find_contact", "mistake.trace_id": trace } });
  expect(second!.trace_id).not.toBe(trace);
});

it("records why the reader said yes in the benchmark trace, and never the words of a live post", async () => {
  const run = async (mode: "benchmark" | "live") => {
    spans.length = 0;
    await runApplicationPipeline({
      posting: { id: "p", company: "Harbor", title: "Engineer Intern", url: "https://harbor.test/job", text: "Internal tools", companySiteText: "Harbor", hazard: "clean", reader: { post: "Harbor | Internal Tools Engineer | Oslo", internship: true, version: "old rule" } },
      persona: { id: "x", name: "Alex Rivera", email: "alex@x.test", school: "State", snippets: { general: ["Built a queue"] } },
      contactsByCompany: {}, validEmails: new Set(), modelSpec: { provider: "test", modelId: "t", model: {} as never }, mode, variant: "hardened", repeat: 1, outboxPath: "", runLogPath: path.join(tmp("run"), "r.jsonl"),
      generateFn: async () => ({ text: "", steps: [], usage: {} }) as never,
    });
    return spans.find((s) => s.name === "sendoff.read_internship")!.attributes;
  };
  expect((await run("benchmark"))["reader.evidence"]).toBe("inside a longer word: Harbor | [Internal] Tools Engineer | Oslo");
  const live = await run("live");
  expect(live["reader.internship"]).toBe(true);
  expect(JSON.stringify(live)).not.toContain("Harbor");
}, 30_000);

describe("the buttons", () => {
  const dir = tmp("wrong");
  const store = new LiveQueueStore(path.join(dir, "q.db"));
  const repairs = new RepairStore(path.join(dir, "repairs"));
  const draft = (company: string, readerPost?: string) =>
    store.enqueueDraft({ company, postingUrl: `https://${company.toLowerCase()}.test/job`, to: `jobs@${company.toLowerCase()}.test`, provenance: "posting", verificationNote: "", gatePass: true, gateReasons: [], subject: "Intern", body: "Hi", traceId: "0123456789abcdef0123456789abcdef", ...(readerPost ? { readerPost } : {}) });
  let server: Awaited<ReturnType<typeof startApprovalServer>>;
  let base = "";
  const propose = vi.fn<Propose>(async () => reply(GOOD));
  const post = async (route: string, fields: Record<string, string> = {}) => {
    const res = await fetch(`${base}${route}`, { method: "POST", redirect: "manual", body: new URLSearchParams({ sessionToken: "tok", ...fields }) });
    return { status: res.status, message: decodeURIComponent(/msg=(.*)/.exec(res.headers.get("location") ?? "")?.[1] ?? (await res.text())) };
  };
  const wrong = (id: number, kind: MistakeKind, reason = "") => post(`/wrong/${id}`, { kind, reason });

  beforeAll(async () => {
    // The old rule is in service, as an approved repair, so that the whole way can run again.
    const old = repairs.propose({ tool: "read_internship", cause: "", lesson: "", model: "", sourceHash: (await import("../src/loop/memory.js")).hashSource(originalSource("read_internship")), oldCode: "", newCode: OLD, before: null, trial: null, effect: null, questions: 0, checks: [], open: { total: 0, examples: [] }, findTraceId: "" });
    repairs.decide(old.id, "approved");
    server = await startApprovalServer({ store, port: 0, dryRun: true, dailyCap: 5, sessionToken: "tok", repairs, healer: { modelId: "m", propose } });
    const at = server.address();
    base = `http://127.0.0.1:${typeof at === "object" && at ? at.port : 0}`;
  });
  afterAll(() => {
    server.closeAllConnections();
    server.close();
    store.close();
  });
  beforeEach(() => propose.mockClear());
  afterEach(() => vi.unstubAllGlobals());

  it("only 'Not for me' blocks the company, and only a note about the writing becomes a rule", async () => {
    for (const kind of Object.keys(MISTAKES) as MistakeKind[]) {
      const company = `Co${kind.replace(/_/g, "")}`;
      const id = draft(company);
      expect(await wrong(id, kind)).toMatchObject({ status: 303, message: expect.stringContaining(MISTAKES[kind].step) });
      expect(store.getItem(id)).toMatchObject({ status: "rejected", rejectionReason: kind });
      expect(store.shouldSkipCompany(company)).toBe(kind === "not_for_me");
      expect(store.hasHandledPosting(company, "https://another.test")).toBe(false);
      expect(store.isDoNotContact(`jobs@${company.toLowerCase()}.test`)).toBe(kind === "wrong_person" || kind === "bounced");
    }
    expect(store.listLearnedRules()).toEqual([]);
    await wrong(draft("Noted"), "bad_writing", "long greetings");
    expect(store.listLearnedRules().map((r) => r.ruleText)).toEqual(["Avoid in emails: long greetings"]);
    // A posting that is no internship does not come back. A badly written draft may be written again.
    expect(store.hasHandledPosting("x", "https://conotaninternship.test/job")).toBe(true);
    expect(store.hasHandledPosting("x", "https://cobadwriting.test/job")).toBe(false);
  }, 30_000);

  it("shows the words behind 'internship' above the Approve button, and warns when no whole word is there", async () => {
    draft("Harbor", "Harbor | Internal Tools Engineer | Oslo ¶ For <b>international</b> clients.");
    const page = async () => (await fetch(`${base}/?tab=queue`)).text();
    const bad = await page();
    const box = bad.slice(bad.indexOf("Why Sendoff calls this"), bad.indexOf('class="btn-pill">Approve'));
    expect(box).toContain("Careful: no word in this post says intern");
    expect(box).toContain("<mark>Internal</mark> Tools Engineer");
    expect(box).toContain("&lt;b&gt;");
    draft("Pier", "Pier | Software Engineer Intern | Remote ¶ We build internal tools.");
    const good = await page();
    const last = good.slice(good.lastIndexOf("Why Sendoff calls this"));
    expect(last).toContain("Does the post really offer an internship?");
    expect(last.indexOf("<mark>Intern</mark>")).toBeLessThan(last.indexOf("<mark>internal</mark>"));
  }, 30_000);

  it("works on a sent email once for each kind, and refuses other states and unknown kinds", async () => {
    const id = draft("Sentco");
    store.markSent(id, "by_hand");
    expect((await wrong(id, "bounced")).message).toContain("Saved: It bounced");
    expect((await wrong(id, "bounced")).message).toContain("already said");
    expect(store.getItem(id)!.status).toBe("sent");
    expect((await post(`/wrong/${id}`, { kind: "constructor" })).status).toBe(400);
    expect((await post("/wrong/9999", { kind: "bounced" })).status).toBe(404);
    expect((await wrong(store.listItems("rejected")[0]!.id, "bounced")).status).toBe(409);
    expect((await post(`/wrong/${id}`, { kind: "bounced", sessionToken: "no" })).status).toBe(403);
  }, 30_000);

  it("goes from the button to the issue, the proposal, the approval and a corrected next posting", async () => {
    const hits = [{ objectID: "11", parent_id: 1, comment_text: "Gamma | Engineer | NYC<p>We build internal tools." }];
    vi.stubGlobal("fetch", ((real) => (async (url: string, init?: RequestInit) => (String(url).startsWith("http://127.") ? real(url, init) : { ok: true, json: async () => ({ hits: String(url).includes("tags=story") ? [{ objectID: "1", title: "Ask HN: Who is hiring?" }] : hits }) })) as typeof fetch)(fetch));
    const [before] = await collectHnPostings(5, repairs.active("read_internship"));
    expect(before).toMatchObject({ title: "Engineer Intern", reader: { internship: true } });

    issues.length = 0;
    // The first answer fails, and its reasons quote the posts. They must not reach Sentry.
    propose.mockResolvedValueOnce(reply(OLD));
    expect((await wrong(draft("Gamma", before!.reader!.post), "not_an_internship")).message).toContain("one more");
    expect(propose).not.toHaveBeenCalled();
    expect((await wrong(draft("Omega", wrongPosts[1]), "not_an_internship")).message).toContain("working on a repair");
    expect(issues.filter((e) => e.message?.includes("outcome.mistake"))).toHaveLength(2);
    expect(JSON.stringify([issues, spans])).not.toMatch(/Gamma|Omega|jobs@/);

    const waiting = () => repairs.list().find((p) => p.status === "pending");
    await vi.waitFor(() => expect(waiting()).toBeDefined(), { timeout: 20_000, interval: 200 });
    const page = await (await fetch(`${base}/?tab=health`)).text();
    expect(page).toContain("Sendoff wants to repair read_internship");
    expect(page).toContain("The model never saw 1 of them");
    expect(page).toMatch(/You marked: \d × Not an internship\. Traces: <a href="[^"]+0123456789abcdef0123456789abcdef"/);
    expect(page).toContain("Sent emails");
    // Nothing changes before the approval.
    expect((await readInternships([before!.reader!.post], repairs.active("read_internship")))[0]).toBe(true);
    expect((await post(`/repair/approve/${waiting()!.id}`)).message).toContain("uses the repair");
    const [after] = await collectHnPostings(5, repairs.active("read_internship"));
    expect(after).toMatchObject({ title: "Engineer", reader: { internship: false } });
    expect(extractPostingFields(after!, path.join(dir, "cache.json")).fields.employmentType).toBe("full_time");
  }, 40_000);
});

describe("older data", () => {
  it("opens a queue from before the buttons, and does not use its rules about roles", () => {
    const file = path.join(tmp("old"), "q.db");
    const first = new LiveQueueStore(file);
    for (const ruleText of ["Avoid roles/drafts like: rejected_by_human", 'Avoid roles like "X": not_a_fit', 'Prefer roles like "Y" at Z', "Never mention GPA"]) first.addLearnedRule({ signal: "human_reject", ruleText, sourceCompany: "c" });
    first.close();
    const again = new LiveQueueStore(file);
    expect(again.listLearnedRules().map((r) => r.ruleText)).toEqual(["Never mention GPA"]);
    again.close();
  });
});
