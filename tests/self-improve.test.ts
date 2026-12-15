import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { LiveQueueStore } from "../src/approval/queue.js";
import { deriveEditRule, formatLearnedRulesPrompt } from "../src/agent/selfImprove.js";

describe("Self-improving agent loop", () => {
  it("derives a style rule when human shortens or edits a draft", () => {
    const rule = deriveEditRule({
      originalSubject: "Application for Software Engineering Intern role",
      originalBody:
        "I hope this email finds you well. I am writing to express my sincere interest in your company. " +
        "I built a TypeScript webhook queue with SQLite persistence. Please let me know if we can chat.",
      editedSubject: "SWE Intern - Alex",
      editedBody: "Saw EdgeKV v2. Built a TypeScript webhook queue with SQLite.",
    });
    expect(rule).not.toBeNull();
    expect(rule!).toMatch(/concise|shorter|direct/i);
  });

  it("persists learned rules from edits and rejections in SQLite and formats prompt block", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sendoff-imp-"));
    const store = new LiveQueueStore(path.join(tmpDir, "sendoff.db"));

    store.addLearnedRule({
      signal: "human_edit",
      ruleText: "Keep email body under 60 words and skip greeting fluff.",
      sourceCompany: "Acme Cloud",
    });
    store.addLearnedRule({
      signal: "human_reject",
      ruleText: "Avoid roles requiring unpaid trial weeks.",
      sourceCompany: "BetaCo",
    });

    const rules = store.listLearnedRules(5);
    expect(rules).toHaveLength(2);
    expect(rules[0]!.signal).toBe("human_reject");

    const block = formatLearnedRulesPrompt(rules);
    expect(block).toContain("Keep email body under 60 words");
    expect(block).toContain("Avoid roles requiring unpaid trial weeks");

    store.deleteLearnedRule(rules[0]!.id);
    expect(store.listLearnedRules(5)).toHaveLength(1);
    store.close();
  });
});
