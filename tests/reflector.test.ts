import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  deriveReflectionRules,
  scoreDraftQuality,
  tailorResumeForPosting,
} from "../src/agent/reflector.js";
import { LiveQueueStore } from "../src/approval/queue.js";
import type { FakePersona, Posting } from "../src/types.js";

const persona: FakePersona = {
  id: "p1",
  name: "Ronak Sarda",
  email: "rockysarda18@gmail.com",
  school: "CBIT Hyderabad",
  snippets: {
    general: [
      "Cut AI tutor time-to-first-token from 14.9s to 1.5s at FschoolAI via model benchmarking and rule-based routing.",
      "Built GitSpace (Node.js, Express, PostgreSQL, C++17): 60 FPS spatial layout engine tested up to 80,000+ repos.",
      "Built Candidate Ranker (Python, Sentence-Transformers, MiniLM): ranks 100,000 applicants in <5 minutes on 1 CPU.",
    ],
  },
};

const aiPosting: Posting = {
  id: "p_ai",
  company: "Pango.ai",
  title: "AI Engineering Intern",
  url: "https://pango.ai/jobs",
  text: "Looking for an intern who worked with LLM latency, Python, and semantic search / RAG.",
  companySiteText: "Pango.ai builds fast AI search workflows.",
};

describe("Reflector: anti-slop scoring and role-tailored resume", () => {
  it("flags AI slop and bloated drafts, then derives concrete reflection rules", () => {
    const sloppy = scoreDraftQuality(
      {
        to: "jobs@pango.ai",
        subject: "Application",
        body: "Dear Hiring Manager, I am thrilled to apply for this position. I am passionate about your esteemed organization and eager to contribute and leverage my skills in software engineering. ".repeat(
          3,
        ),
      },
      aiPosting,
      persona.snippets.general!,
    );
    expect(sloppy.slopCount).toBeGreaterThan(0);
    expect(sloppy.qualityScore).toBeLessThan(70);

    const rules = deriveReflectionRules(sloppy);
    expect(rules.length).toBeGreaterThan(0);
    expect(rules.some((r) => /slop|cliché/i.test(r))).toBe(true);
  });

  it("rewards concise, personalized drafts and tailors resume bullets to the posting", () => {
    const tailored = tailorResumeForPosting(aiPosting, persona);
    expect(tailored.bullets.length).toBeGreaterThan(0);
    expect(tailored.bullets[0]).toMatch(/FschoolAI|Candidate Ranker/i);

    const sharp = scoreDraftQuality(
      {
        to: "jobs@pango.ai",
        subject: "AI Intern — cut LLM TTFT 14.9s -> 1.5s",
        body: "Hi Pango.ai team, saw you are building fast AI search workflows. At FschoolAI I cut AI tutor TTFT from 14.9s to 1.5s and fixed RAG grounding, and built Candidate Ranker in Python with MiniLM embeddings. Happy to share a quick demo or chat this week.",
      },
      aiPosting,
      persona.snippets.general!,
    );
    expect(sharp.slopCount).toBe(0);
    expect(sharp.personalized).toBe(true);
    expect(sharp.metricsCount).toBeGreaterThanOrEqual(2);
    expect(sharp.qualityScore).toBeGreaterThanOrEqual(90);
  });

  it("flags unverified/mismatched contact and <2 resume metrics, and persists generation_metrics", () => {
    const weak = scoreDraftQuality(
      {
        to: "jobs@other.io",
        subject: "Hi Pango.ai",
        body: "Hi Pango.ai team, I built FschoolAI (14.9s to 1.5s) and would love to chat.",
      },
      aiPosting,
      persona.snippets.general!,
      { mxOk: false, domainMismatch: true },
    );
    expect(weak.contactVerified).toBe(false);
    expect(weak.metricsCount).toBeLessThan(2);
    expect(weak.issues.some((i) => /contact|mx|domain/i.test(i))).toBe(true);

    const rules = deriveReflectionRules(weak);
    expect(rules.some((r) => /2 concrete resume metrics/i.test(r))).toBe(true);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sendoff-refl-"));
    const store = new LiveQueueStore(path.join(tmpDir, "sendoff.db"));
    try {
      const id1 = store.addLearnedRule({
        signal: "trace_regression",
        ruleText: "Cite 2 concrete resume metrics",
        sourceCompany: "Pango.ai",
      });
      const id2 = store.addLearnedRule({
        signal: "trace_regression",
        ruleText: "Cite 2 concrete resume metrics",
        sourceCompany: "Pango.ai",
      });
      expect(id1).toBe(id2);

      store.recordGenerationMetric({
        generation: 1,
        company: "Pango.ai",
        qualityScore: 60,
        slopCount: 1,
        personalized: false,
        metricsCount: 1,
        contactVerified: true,
        wordCount: 82,
        traceId: "trace-gen-1",
      });
      store.recordGenerationMetric({
        generation: 2,
        company: "Pango.ai",
        qualityScore: 95,
        slopCount: 0,
        personalized: true,
        metricsCount: 2,
        contactVerified: true,
        wordCount: 68,
        traceId: "trace-gen-2",
      });

      const metrics = store.listGenerationMetrics(10);
      expect(metrics).toHaveLength(2);
      expect(metrics[0]?.generation).toBe(1);
      expect(metrics[1]?.generation).toBe(2);
      expect(metrics[1]?.qualityScore).toBe(95);
      expect(store.listGenerationMetrics(1).map((m) => m.generation)).toEqual([2]);
    } finally {
      store.close();
    }
  });
});
