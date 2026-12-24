import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { generateApplyPack, validateApplyPackClaims } from "../src/agent/applyPack.js";
import { LiveQueueStore } from "../src/approval/queue.js";
import { startApprovalServer } from "../src/approval/server.js";
import { getModel } from "../src/models.js";
import type { FakePersona, Posting } from "../src/types.js";

describe("ATS Apply Pack", () => {
  const persona: FakePersona = {
    id: "p1",
    name: "Alex",
    email: "alex@univ.test",
    school: "State Univ",
    snippets: {
      general: ["Built TypeScript REST APIs with SQLite WAL"],
    },
  };

  const posting: Posting = {
    id: "gh_acme_1",
    company: "Acme",
    title: "SWE Intern",
    url: "https://boards.greenhouse.io/acme/jobs/1",
    text: "Acme seeks a TypeScript SWE Intern.",
    companySiteText: "Acme builds developer observability.",
  };

  it("refuses unverified resume claims (e.g. Google/PhD not in snippets)", async () => {
    const badCheck = validateApplyPackClaims(
      {
        whyCompany: "Acme observability is great.",
        relevantProject: "I previously worked at Google and completed a PhD.",
        resumeBulletsToHighlight: ["Built TypeScript REST APIs"],
        atsUrl: posting.url,
      },
      persona.snippets.general!,
    );
    expect(badCheck.ok).toBe(false);
    expect(badCheck.unverifiedMarkers).toContain("google");
    expect(badCheck.unverifiedMarkers).toContain("phd");

    await expect(
      generateApplyPack({
        posting,
        persona,
        modelSpec: getModel("gemini"),
        mode: "benchmark",
        generateFn: async () => ({
          text: JSON.stringify({
            whyCompany: "Love Acme.",
            relevantProject: "Worked at Meta on ads.",
            resumeBulletsToHighlight: ["TypeScript APIs"],
          }),
        }),
      }),
    ).rejects.toThrow(/unverified resume claims/i);
  });

  it("persists ApplyPack in SQLite and renders on GET / with zero model calls", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sendoff-pack-"));
    const store = new LiveQueueStore(path.join(tmpDir, "sendoff.db"));
    const pack = await generateApplyPack({
      posting,
      persona,
      modelSpec: getModel("gemini"),
      mode: "benchmark",
      generateFn: async () => ({
        text: JSON.stringify({
          whyCompany: "Acme builds developer observability.",
          relevantProject: "Built TypeScript REST APIs with SQLite WAL.",
          resumeBulletsToHighlight: ["Built TypeScript REST APIs with SQLite WAL"],
        }),
      }),
    });

    const id = store.enqueueDraft({
      company: posting.company,
      postingUrl: posting.url,
      to: "ats-manual-submit@local.invalid",
      provenance: "posting",
      verificationNote: "ATS Apply Pack only",
      gatePass: false,
      gateReasons: ["ats_pack_manual_submit_only"],
      subject: "SWE Intern at Acme",
      body: pack.whyCompany,
      applyPack: pack,
    });

    const saved = store.getItem(id);
    expect(saved?.applyPack?.whyCompany).toBe("Acme builds developer observability.");
    expect(saved?.applyPack?.atsUrl).toBe(posting.url);

    const server = await startApprovalServer({
      store,
      dryRun: true,
      dailyCap: 10,
      port: 0,
      sessionToken: "tok",
    });
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 4397;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/`);
      const html = await res.text();
      expect(res.status).toBe(200);
      expect(html).toContain("ATS Apply Pack");
      expect(html).toContain("Open ATS");
      expect(html).toContain("Acme builds developer observability.");
    } finally {
      server.closeAllConnections?.();
      server.close();
      store.close();
    }
  }, 30_000);
});
