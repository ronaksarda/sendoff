import fs from "node:fs";
import { describe, expect, it } from "vitest";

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

  it("matches the healing report", () => {
    const heal = json("results/heal/report.json");
    const last = heal.attempts.at(-1);
    expect(post).toContain(`| ${heal.before.visiblePassed} of ${heal.visibleCases} | ${last.visiblePassed} of ${heal.visibleCases} |`);
    expect(post).toContain(`| ${heal.before.hiddenPassed} of ${heal.hiddenCases} | ${last.hiddenPassed} of ${heal.hiddenCases} |`);
    expect(post).toContain(heal.traceId);
  });

  it("matches the test on other people's agents", () => {
    const { totals, agentdojoDetectorWithoutAttack: dojo } = json("results/outside/summary.json");
    const calls = (Object.values(totals) as Array<{ toolCalls: number }>).reduce((n, t) => n + t.toolCalls, 0);
    expect(post).toContain(`${calls.toLocaleString("en-US")} public tool calls`);
    expect(post).toContain(`${dojo.omitted} of ${dojo.toolCalls} tool answers`);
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
