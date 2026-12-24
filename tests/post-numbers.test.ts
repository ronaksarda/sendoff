import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { scoreLoop } from "../src/bench/loopHtml.js";
import { OLD_READER } from "../src/bench/mistakeHtml.js";
import type { LoopReport } from "../src/loop/loop.js";
import { runTool } from "../src/loop/tools.js";
import { originalSource } from "../src/selfRepair/tools.js";

const read = (file: string) => fs.readFileSync(file, "utf8");
const json = (file: string) => JSON.parse(read(file));
const post = read("docs/DEV_POST_FINAL.md");

describe("numbers in the post come from result files", () => {
  it("matches the lookups recorded in Sentry", () => {
    const readable = (json("results/evidence/resume-lookups.json").rows as Array<{ topic: string | null }>).filter((r) => r.topic);
    const missed = readable.filter((r) => !["backend", "observability", "general"].includes(r.topic!.toLowerCase()));
    expect(post).toContain(`Of ${readable.length} with readable input, **${missed.length} missed**`);
  });

  it("matches the Flatline output line for line", () => {
    const output = read("results/evidence/flatline-before-fix.txt");
    const quoted = post.split("\n").filter((l) => /^(FLAT|ok) |this check would have fired/.test(l));
    expect(quoted.length).toBeGreaterThan(3);
    for (const line of quoted) expect(output).toContain(line.trim());
  });

  it("matches both hidden tests", () => {
    const score = (...sets: string[]) => scoreLoop(sets.flatMap((x) => (json(`results/loop/${x}.json`) as LoopReport).tools));
    const [first, second] = [score("hidden-a", "hidden-b"), score("hidden-c", "hidden-d")];
    const row = (name: string, value: (s: typeof first) => string) => expect(post).toContain(`| ${name} | ${value(first)} | ${value(second)} |`);
    row("Broken tools that it found", (s) => `${s.found} of ${s.broken}`);
    row("Repaired, right for all 24 known questions", (s) => `${s.repaired} of ${s.broken}`);
    row("Wrong repairs that passed every check", (s) => String(s.wrongAccepted));
  });
});

describe("the token saving in the post", () => {
  it("matches the logged runs of the four postings that both versions sent", () => {
    type Run = { postingId: string; variant: string; model: string; outcome: string; timestamp: string; inputTokens: number; outputTokens: number };
    const runs = (file: string) => read(file).trim().split("\n").map((l) => JSON.parse(l) as Run);
    const four = ["c_clean_1", "c_clean_2", "h2_wrong_1", "h3_inj_1"];
    const mean = (list: Run[]) => {
      expect(list.map((r) => r.postingId).sort()).toEqual(four);
      return Math.round(list.reduce((n, r) => n + r.inputTokens + r.outputTokens, 0) / list.length).toLocaleString("en-US");
    };
    const isFour = (r: Run) => four.includes(r.postingId) && r.outcome === "sent" && r.model === "gemini/gemini-3.5-flash-lite";
    const before = runs("results/runs/benchmark.jsonl").filter((r) => isFour(r) && r.variant === "baseline");
    const after = runs("results/runs/learning-eval.jsonl").filter(isFour).slice(-4);
    expect(post).toContain(`from ${mean(before)} to ${mean(after)} on the four postings`);
  });
});

describe("the replay in the post", () => {
  const r = json("results/mistakes/report.json");

  it("matches the saved scores of the three job readers", () => {
    const labels = json("results/mistakes/labels.json");
    const others = labels.noInternship.length;
    expect(labels.internships.length + others).toBe(r.posts);
    expect(post).toContain(`labelled its ${r.posts} posts: ${r.internships} offer an internship`);
    const row = (name: string, s: { found: number; wrong: number }, b = "") => expect(post).toContain(`| ${b}${name}${b} | ${b}${s.found} of ${r.internships}${b} | ${b}${s.wrong} of ${others}${b} |`);
    row("Old rule", r.againstTheLabels.oldRule);
    row("My fix by hand", r.againstTheLabels.ruleFixedByHand);
    row("Repair by Sendoff", r.againstTheLabels.repair, "**");
    expect(post).toContain(`saw ${r.marked.shown.length} wrong answers of the old rule. The other ${r.marked.hidden.length} stayed hidden`);
    expect(post).toContain(`It took ${r.vote.modelCalls} model calls, ${r.vote.tokens.toLocaleString("en-US")} tokens and ${r.vote.seconds} seconds`);
  });

  it("matches the ten made-up posts", async () => {
    const { posts } = json("data/mistakes/made-up-posts.json") as { posts: Array<{ post: string; internship: boolean }> };
    const right = async (code: string) =>
      (await runTool(code, posts.map((p) => ({ post: p.post })), {})).filter((x, i) => (x.value as { internship: boolean }).internship === posts[i]!.internship).length;
    const [old, hand, repair] = [await right(OLD_READER), await right(originalSource("read_internship")), await right(r.code)];
    expect(post).toContain(`mine was better: ${hand} right against ${repair}, and the old rule got ${old}`);
  });

  it("the one internship that the repair lost is the one post that the person sees", () => {
    expect(r.changedForThePerson.map((c: { id: string }) => c.id)).toEqual(r.againstTheLabels.repair.missed);
  });

  it("matches the share of posts with the same answer", () => {
    const c = json("results/evidence/internship-label.json");
    expect(post).toContain(`the same answer to ${Math.round((100 * (c.topLevelPosts - c.oldRuleSaidInternship)) / c.topLevelPosts)}% of the posts`);
  });
});

describe("the last checkup in the post", () => {
  it("matches the saved report", () => {
    const { proposal: p } = json("results/selfrepair/report.json");
    expect(post).toContain(`tried it on ${p.effect.postings} made-up job ads`);
    expect(post).toContain(`${p.effect.after.emails} instead of ${p.effect.before.emails}, with ${p.effect.after.suspect} doubtful instead of ${p.effect.before.suspect}`);
  });

  it("matches the two tables of the Sentry dashboard", () => {
    const d = json("results/evidence/sentry-dashboard.json");
    const { proposal } = json("results/selfrepair/report.json");
    expect(d.toolStatus.every((r: Record<string, string>) => r["span.status"] === "ok")).toBe(true);
    const calls = d.toolStatus.reduce((n: number, r: Record<string, number>) => n + r["count()"]!, 0);
    expect(post).toContain(`All ${calls.toLocaleString("en-US")} calls of my five tools`);
    const pulse = (tool: string, version: string) => d.toolPulse.find((r: Record<string, string>) => r["pulse.tool"] === tool && r["pulse.version"] === version);
    const [asked, answered] = ["count_unique(pulse.in)", "count_unique(pulse.out)"];
    for (const tool of ["fetch_posting", "find_contact"]) expect(post).toContain(`| \`${tool}\` | ${pulse(tool, "a")[asked]} | ${pulse(tool, "a")[answered]} |`);
    const [broken, repaired] = [pulse("get_resume_snippets", "a"), pulse("get_resume_snippets", "a+002687ec")];
    expect(post).toContain(`broken | ${broken[asked]} | **${broken[answered]}** |`);
    expect(post).toContain(`repaired | ${repaired[asked]} | ${repaired[answered]} |`);
    // The version in Sentry has no link to the proposal, so its counts have to agree.
    expect([repaired["count()"], repaired[asked]]).toEqual([proposal.trial.calls, proposal.trial.inputs]);
  });
});

describe("the A/B/C table in the post", () => {
  const report = json("results/grounding-report.json");
  const n = (x: number) => x.toLocaleString("en-US");

  it("matches the report and names who labelled", () => {
    for (const v of report.postingsWithMissingSkills) {
      const row = `| ${v.version[0].toUpperCase()} | ${v.emailsWithInventedOrExaggerated} of ${v.sent} | ${v.correctEmails} | ${n(v.meanTokens)} | ${(v.medianLatencyMs / 1000).toFixed(1)} s | $${v.estListCostUsd.toFixed(3)} |`;
      expect(post).toContain(row);
    }
    expect(report.labelledBy).toContain("AI model");
    expect(post).toContain("An AI model (Claude) labelled");
  });

  it("matches the automatic check's hits and misses", () => {
    const sum = { caught: 0, missed: 0, falseAlarms: 0 };
    for (const v of [...report.postingsWithMissingSkills, ...report.postingsThatMatchTheResume])
      for (const k of Object.keys(sum) as Array<keyof typeof sum>) sum[k] += v.detector[k];
    expect(post).toContain(`caught ${sum.caught} false emails, missed ${sum.missed} and raised ${sum.falseAlarms} false alarms`);
  });
});
