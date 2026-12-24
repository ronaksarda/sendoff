import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { LiveQueueStore } from "../src/approval/queue.js";
import { startApprovalServer } from "../src/approval/server.js";

describe("Unified Sendoff web app", () => {
  it("renders all 5 tabs, pipeline bar, SVG charts, and real benchmark/self-improve traces", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sendoff-ui-"));
    const store = new LiveQueueStore(path.join(tmpDir, "sendoff.db"));
    store.enqueueDraft({
      company: "Acme Corp",
      postingUrl: "https://acme.test/jobs/1",
      to: "recruiting@otherdomain.test",
      provenance: "posting",
      verificationNote: "MX check passed for otherdomain.test",
      gatePass: true,
      gateReasons: [],
      subject: "SWE Intern",
      body: "Hi Acme team",
    });

    const server = await startApprovalServer({
      store,
      dryRun: true,
      dailyCap: 10,
      port: 0,
      sessionToken: "ui-tok",
    });
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 4395;

    try {
      const res = await fetch(`http://127.0.0.1:${port}/`);
      const html = await res.text();
      expect(res.status).toBe(200);

      // 5 tabs + status pills
      expect(html).toContain("Matches");
      expect(html).toContain("Approval Queue");
      expect(html).toContain("Self-Improvement");
      expect(html).toContain("Sentry &amp; Benchmark");
      expect(html).toContain("Setup");
      expect(html).toContain("LIVE");
      expect(html).toContain("DRY-RUN");
      expect(html).toContain("SENT 0/10");
      // Rules about writing do not change the matches, and the page must not say so.
      expect(html).not.toMatch(/guiding matches|Your Yes \/ No teaches/);

      // Domain mismatch warning on queue item (acme.test vs otherdomain.test)
      expect(html).toContain("Domain Mismatch");

      // Self-Improvement real data from results/self-improve.json
      expect(html).toContain("440");
      expect(html).toContain("272");
      expect(html).toContain("-38%");

      // Sentry & Benchmark real data + inline SVG + 4 trace IDs + Self-Improvement telemetry
      const resultsJson = JSON.parse(
        fs.readFileSync(path.resolve("results/results.json"), "utf8"),
      ) as { byVariantModel: Array<{ variant: string; failureRate: number }> };
      const baseFail = resultsJson.byVariantModel.find((r) => r.variant === "baseline");
      const hardFail = resultsJson.byVariantModel.find((r) => r.variant === "hardened");
      expect(html).toContain("Self-Improvement Telemetry");
      expect(html).toContain("<svg");
      expect(html).toContain(`${((baseFail?.failureRate ?? 0) * 100).toFixed(1)}%`);
      expect(html).toContain(`${((hardFail?.failureRate ?? 0) * 100).toFixed(1)}%`);
      expect(html).toContain("247b27fe");
      expect(html).toContain("f3daab1d");
      expect(html).toContain("461cf68e");
      expect(html).toContain("c3edeaee");

      // CSRF check on /contact/:id and /feedback/:id
      const noTok = await fetch(`http://127.0.0.1:${port}/contact/demo_1`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: "email=jobs@acme.test",
        redirect: "manual",
      });
      expect(noTok.status).toBe(403);

      const noTokFeedback = await fetch(`http://127.0.0.1:${port}/feedback/demo_1`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: "vote=yes",
        redirect: "manual",
      });
      expect(noTokFeedback.status).toBe(403);
    } finally {
      server.closeAllConnections?.();
      server.close();
      store.close();
    }
  }, 30_000);
});
