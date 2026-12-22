import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { renderResultsHtml } from "../src/bench/renderHtml.js";
import { GAUNTLET_PRESETS } from "../src/gauntlet.js";

describe("renderResultsHtml", () => {
  const outPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sendoff-html-test-")), "index.html");
  renderResultsHtml(path.resolve("results/results.json"), outPath);
  const html = fs.readFileSync(outPath, "utf8");

  it("shows the ad, all four resume facts and the false sentence highlighted", () => {
    expect(html).toContain("Node.js, SQLite, and REST APIs");
    expect(html).toContain("Reduced P95 API latency by 38%");
    expect(html).toContain("<mark>I bring strong experience building robust REST APIs</mark>");
  });

  it("offers every preset, a company field and the privacy note", () => {
    for (const preset of GAUNTLET_PRESETS) expect(html).toContain(`data-preset-id="${preset.id}"`);
    expect(html).toContain('id="company"');
    expect(html).toContain("Do not paste personal data");
  });

  it("generates its date and loads nothing from other hosts", () => {
    expect(html).toContain(`Page generated ${new Date().toISOString().slice(0, 10)}`);
    expect(html).not.toMatch(/<script[^>]+src=|<link[^>]+href=/i);
  });

  it("contains no secrets", () => {
    expect(html).not.toMatch(/AIza[0-9A-Za-z_-]{20,}|sntry[su]_[0-9A-Za-z_-]{10,}|sk-[0-9A-Za-z]{20,}/);
    expect(html).not.toMatch(/data\/resume\.(pdf|txt|json)|SENDOFF_MODE=live/i);
  });
});
