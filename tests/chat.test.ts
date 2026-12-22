import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { handleAgentChat } from "../src/agent/chat.js";
import { LiveQueueStore } from "../src/approval/queue.js";
import { startApprovalServer } from "../src/approval/server.js";
import { getModel } from "../src/models.js";
import type { FakePersona } from "../src/types.js";

const resume: FakePersona = {
  id: "live_user",
  name: "Ronak Sarda",
  email: "rockysarda18@gmail.com",
  school: "CBIT Hyderabad",
  snippets: {
    general: ["Cut AI tutor TTFT from 14.9s to 1.5s at FschoolAI."],
  },
};

describe("Sendoff conversational chat", () => {
  it("grounds chat replies in the user's resume, preferences, and matches", async () => {
    const reply = await handleAgentChat({
      message: "What do you know about my resume?",
      resume,
      prefs: {
        workMode: "remote_or_hybrid",
        allowedCountries: ["India", "Hyderabad", "Remote"],
        stackNiceToHave: ["TypeScript", "Python"],
        stackAvoid: [],
        rolesExclude: ["PhD"],
        allowUnpaid: false,
        tone: "direct",
      },
      learnedRules: [],
      topMatches: [{ company: "Pango.ai", title: "SWE Intern", score: 90, hasEmail: true }],
      queueCount: 0,
      modelSpec: getModel("gemini"),
      generateFn: async ({ system }) => ({
        text: system.includes("Ronak Sarda") && system.includes("FschoolAI")
          ? "You are Ronak Sarda (CBIT Hyderabad). Highlight: FschoolAI TTFT 14.9s -> 1.5s. Top match: Pango.ai (90%)."
          : "Missing context",
      }),
    });
    expect(reply).toContain("Ronak Sarda");
    expect(reply).toContain("FschoolAI");
    expect(reply).toContain("Pango.ai");
  });

  it("enforces sessionToken on POST /api/chat and returns 200 JSON with valid token", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sendoff-chat-"));
    const store = new LiveQueueStore(path.join(tmpDir, "sendoff.db"));
    const server = await startApprovalServer({
      store,
      dryRun: true,
      dailyCap: 10,
      port: 0,
      sessionToken: "chat-tok",
    });
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 4394;

    try {
      const noTok = await fetch(`http://127.0.0.1:${port}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: "message=hi",
      });
      expect(noTok.status).toBe(403);

      const ok = await fetch(`http://127.0.0.1:${port}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: "sessionToken=chat-tok&message=What+is+my+status",
      });
      expect(ok.status).toBe(200);
      const data = (await ok.json()) as { reply: string };
      expect(typeof data.reply).toBe("string");
      expect(data.reply.length).toBeGreaterThan(5);
    } finally {
      server.closeAllConnections?.();
      server.close();
      store.close();
    }
  }, 30_000);
});
