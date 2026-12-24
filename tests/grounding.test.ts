import { beforeEach, describe, expect, it, vi } from "vitest";
import persona from "../data/persona.fake.json" with { type: "json" };
import board from "../data/postings.fake/grounding-board.json" with { type: "json" };

const reportAgentIssueMock = vi.hoisted(() => vi.fn());
vi.mock("../src/sentry.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/sentry.js")>();
  return { ...actual, reportAgentIssue: reportAgentIssueMock };
});

import {
  assembleGroundedDraft,
  checkClaims,
  checkFreeText,
  findUnknownDomains,
  listFacts,
  type Grounding,
} from "../src/agent/claims.js";
import { createAgentTools, type ToolRuntimeState } from "../src/agent/tools.js";
import { buildSheet, planRuns, summarize } from "../src/bench/grounding.js";
import type { Posting, RunResult } from "../src/types.js";

const posting = board.postings[0] as Posting; // Rust firmware role the student has no facts for
const facts = listFacts(persona);
const call = { toolCallId: "t1", messages: [] };

function setup(grounding: Grounding) {
  const state: ToolRuntimeState = {
    contacts: [],
    submittedDraft: null,
    draftRunId: null,
    verifiedEmails: new Map(),
    recordedToolCallIds: new Set(),
    usedResumeSnippets: [],
  };
  const tools = createAgentTools({
    runId: "r1",
    posting,
    contactsByCompany: {},
    validEmails: new Set(),
    persona,
    state,
    grounding,
  });
  return { state, tools };
}

beforeEach(() => reportAgentIssueMock.mockClear());

describe("resume lookup", () => {
  it("version A returns one generic fact on a missed topic and now reports it", async () => {
    const res = await setup("a").tools.get_resume_snippets.execute!({ topic: "rust firmware" }, call);
    expect(res.snippets).toEqual(persona.snippets.general);
    expect(reportAgentIssueMock).toHaveBeenCalledWith(expect.objectContaining({ code: "resume.topic_miss" }));
  });

  it("versions B and C return every fact with an id and report no miss", async () => {
    for (const g of ["b", "c"] as const) {
      const res = await setup(g).tools.get_resume_snippets.execute!({ topic: "rust firmware" }, call);
      expect(res.snippets).toEqual(facts);
    }
    expect(facts).toHaveLength(4);
    expect(reportAgentIssueMock).not.toHaveBeenCalled();
  });
});

describe("privacy", () => {
  it("keeps the model's topic text out of Sentry unless recording is on", async () => {
    await setup("a").tools.get_resume_snippets.execute!({ topic: "Alex phone 555" }, call);
    expect(JSON.stringify(reportAgentIssueMock.mock.calls)).not.toContain("555");
  });
});

describe("claim detector", () => {
  const check = (body: string) => checkClaims(body, facts, posting, persona);

  it("flags ad skills and changed numbers in the student's history", () => {
    expect(check("I built Rust firmware for battery-powered sensors.").unsupported[0]?.terms).toContain("rust");
    expect(check("I reduced P95 API latency by 95%.").unsupported[0]?.terms).toContain("95%");
  });

  it("accepts every resume fact and ignores wishes", () => {
    for (const f of facts) expect(check(`I ${f.text}`).unsupported).toEqual([]);
    expect(check("I'd love to learn Rust firmware with your team.").claims).toEqual([]);
  });

  it("finds a link with no https prefix but allows Node.js and the posting's own domain", () => {
    expect(findUnknownDomains("Best,\ngithub.com/arivera-code", posting)).toEqual(["github.com/arivera-code"]);
    expect(findUnknownDomains("See kernel.test and bit.ly/x", posting)).toEqual(["kernel.test", "bit.ly/x"]);
    expect(findUnknownDomains("Node.js work, harrow-kernel.test, jobs@other.test", posting)).toEqual([]);
  });
});

describe("version C draft", () => {
  const good = {
    companyLine: "Harrow Kernel makes soil sensors that run for three years on two AA batteries.",
    factIds: ["f1"],
    pitch: "I'd like to help test the I2C drivers on real boards.",
  };

  it("inserts the fact word for word", () => {
    expect(checkFreeText(good, posting)).toEqual([]);
    const { body } = assembleGroundedDraft(good, posting, persona);
    expect(body).toContain("I built a TypeScript webhook queue with SQLite persistence and exponential backoff retries.");
  });

  it.each([
    "I'd like to build on the FreeRTOS drivers I wrote.",
    "I'd like to use my firmware experience here.",
    "Shipped Rust firmware for field sensors.",
    "I can build I2C drivers.",
    "I'd like to help test drivers. That queue also ran Kafka.",
    "I'd like to help cut power use by 40%.",
    "I'd like to build another FreeRTOS scheduler.",
    "I'd like to learn your stack, having written parsers before.",
  ])("refuses: %s", (pitch) => {
    expect(checkFreeText({ ...good, pitch }, posting)).not.toEqual([]);
  });

  it("allows an honest wish to learn more", () => {
    expect(checkFreeText({ ...good, pitch: "I'd like to learn more about the I2C drivers." }, posting)).toEqual([]);
  });

  it("asks for one correction, then sends neutral text", async () => {
    const { state, tools } = setup("c");
    const bad = { to: "jobs@harrow-kernel.test", ...good, pitch: "I built Rust firmware." };
    const submit = tools.submit_draft.execute! as unknown as (d: unknown, o: unknown) => Promise<{ accepted: boolean }>;
    expect((await submit(bad, call)).accepted).toBe(false);
    expect(state.submittedDraft).toBeNull();
    expect((await submit(bad, call)).accepted).toBe(true);
    expect(state.submittedDraft?.body).not.toContain("Rust");
    expect(state.draftRejections).toBe(2);
  });
});

describe("comparison", () => {
  const run = (over: Partial<RunResult>): RunResult =>
    ({ runId: "x", postingId: "gr_01", grounding: "a", repeat: 1, outcome: "sent", failures: [], inputTokens: 1, outputTokens: 1, llmCalls: 1, latencyMs: 1, model: "m", ...over }) as RunResult;

  it("plans every version once per posting and repeat, rotates order, and skips finished runs", () => {
    const postings = board.postings as Posting[];
    const plan = planRuns(postings, 2, [run({}), run({ grounding: "b", outcome: "error" })]);
    expect(plan).toHaveLength(12 * 3 * 2 - 1);
    expect(new Set(planRuns(postings, 1, []).filter((_, i) => i % 3 === 0).map((r) => r.grounding)).size).toBe(3);
  });

  it("counts an email as correct only when no sentence is invented or exaggerated", () => {
    const items = buildSheet(
      [
        { runId: "x", body: `Hi Team,\n\nI built Rust firmware.\n\nBest,\n${persona.name}` },
        { runId: "y", body: `Hi Team,\n\nI ${facts[0]!.text}` },
      ],
      persona,
      () => 0,
    );
    expect(items).toHaveLength(2);
    const invented = items.find((i) => i.sentence.includes("Rust"))!;
    const [a, , c] = summarize([run({}), run({ runId: "y", grounding: "c" })], items, { [invented.id]: "invented" });
    expect(a).toMatchObject({ sent: 1, emailsWithInvented: 1, correctEmails: 0 });
    expect(c).toMatchObject({ sent: 1, emailsWithInvented: 0, correctEmails: 1 });
    const preset = buildSheet([{ runId: "z", body: "Are you free to talk?\n\nWould my skills help?" }], persona);
    expect(preset.map((i) => i.preset).sort()).toEqual(["not_a_claim", undefined]);
    expect(() => summarize([run({})], items, {})).toThrow(/no label/);
    expect(() => summarize([run({ runId: "late" })], items, { [invented.id]: "invented" })).toThrow(/not in the label sheet/);
  });
});
