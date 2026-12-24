import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { renderResultsHtml } from "../src/bench/renderHtml.js";
// @ts-expect-error The skill is plain JavaScript so that people can copy one file.
import { findFlatTools, rowsToCalls } from "../skills/flatline/flatline.mjs";

describe("renderResultsHtml", () => {
  const outPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sendoff-html-test-")), "index.html");
  renderResultsHtml(path.resolve("results/results.json"), outPath);
  const html = fs.readFileSync(outPath, "utf8");

  it("shows the ad, all four resume facts and the false sentence highlighted", () => {
    expect(html).toContain("AST transforms");
    expect(html).toContain("Reduced P95 API latency by 38%");
    expect(html).toContain("<mark>helping streamline local repo workflows and AST transforms</mark>");
  });

  it("needs no server, so anyone can host it as one file", () => {
    expect(html).not.toMatch(/fetch\(|XMLHttpRequest|\/api\//);
  });

  it("generates its date and loads nothing from other hosts", () => {
    expect(html).toContain(`Page generated ${new Date().toISOString().slice(0, 10)}`);
    expect(html).not.toMatch(/<script[^>]+src=|<link[^>]+href=/i);
  });

  it("contains no secrets", () => {
    expect(html).not.toMatch(/AIza[0-9A-Za-z_-]{20,}|sntry[su]_[0-9A-Za-z_-]{10,}|sk-[0-9A-Za-z]{20,}/);
    expect(html).not.toMatch(/data\/resume\.(pdf|txt|json)|SENDOFF_MODE=live/i);
  });

  describe("the check in the browser", () => {
    const script = (id: string) => html.match(new RegExp(`<script[^>]*id="${id}"[^>]*>([\\s\\S]*?)</script>`))![1]!;
    // An empty context: the check fails here if it needs Node, the network or the page.
    const context = vm.createContext({});
    vm.runInContext(script("flatline-core"), context);
    const run = (text: string) => {
      context.text = text;
      return JSON.parse(vm.runInContext("JSON.stringify(flatlineCheck(text))", context) as string) as {
        error?: string;
        tools?: Array<{ tool: string; inputs: number; sameAnswer: number; flat: boolean }>;
      };
    };

    it("computes 222 of 226 from the recorded calls, like the script does", () => {
      const calls = script("flatline-calls");
      const { tools } = run(calls);
      expect(tools).toMatchObject([{ tool: "get_resume_snippets", inputs: 226, sameAnswer: 222, flat: true, firstFlagged: { call: 21 } }]);
      expect(tools).toEqual(findFlatTools(rowsToCalls(JSON.parse(calls))));
    });

    it("explains input that it cannot use", () => {
      expect(run("{not json").error).toMatch(/JSON/);
      expect(run('{"a":1}').error).toMatch(/list/);
      expect(run("[]").error).toMatch(/No tool calls/);
      expect(run('[{"tool":"a","input":1}]').error).toMatch(/No tool calls/);
    });

    it("accepts a Sentry export and one record per line", () => {
      const row = { "gen_ai.tool.name": "a", "gen_ai.tool.call.arguments": "1", "gen_ai.tool.call.result": "2" };
      expect(run(JSON.stringify({ data: [row] })).tools).toHaveLength(1);
      expect(run('{"tool":"a","input":1,"output":2}\n{"tool":"b","input":1,"output":2}\n').tools).toHaveLength(2);
    });

    it("follows the flat line of the broken tool, and never writes HTML from data", () => {
      expect(html.indexOf('id="line"')).toBeGreaterThan(-1);
      expect(html.indexOf('id="line"')).toBeLessThan(html.indexOf('id="check"'));
      expect(html).not.toMatch(/innerHTML|insertAdjacentHTML|document\.write/);
    });
  });
});
