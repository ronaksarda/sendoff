import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { extractPostingFields, type RemoteScope } from "../matching/extractor.js";
import { evaluatePostingMatch } from "../matching/matcher.js";
import { DEFAULT_PREFERENCES } from "../matching/preferences.js";
import type { Posting } from "../types.js";

export interface LabeledFilterPosting {
  posting: Posting;
  expectedRemoteScope: RemoteScope;
  expectedPassRemoteOnlyIN: boolean;
  expectedPassRemoteOnlyUS: boolean;
}

export interface FilterEvalReport {
  totalChecks: number;
  accuracy: number;
  remotePrecision: number;
  remoteRecall: number;
  misses: Array<{ id: string; profile: string; expected: boolean; actual: boolean; reason: string }>;
}

/**
 * Evaluates deterministic filters against the 30-posting labeled filter board.
 */
export function runFilterEval(
  boardPath = path.resolve("data/postings.fake/filter-board.json"),
): FilterEvalReport {
  const rows = JSON.parse(
    fs.readFileSync(boardPath, "utf8"),
  ) as LabeledFilterPosting[];
  const tmpCache = path.join(os.tmpdir(), `sendoff-eval-cache-${Date.now()}.json`);

  const profiles = [
    { name: "IN_remote_only", prefs: { ...DEFAULT_PREFERENCES, allowedCountries: ["IN"], workMode: "remote_only" as const, allowUnpaid: false }, key: "expectedPassRemoteOnlyIN" as const },
    { name: "US_remote_only", prefs: { ...DEFAULT_PREFERENCES, allowedCountries: ["US"], workMode: "remote_only" as const, allowUnpaid: false }, key: "expectedPassRemoteOnlyUS" as const },
  ];

  let tp = 0;
  let fp = 0;
  let fn = 0;
  let correct = 0;
  let totalChecks = 0;
  const misses: FilterEvalReport["misses"] = [];

  for (const prof of profiles) {
    for (const row of rows) {
      totalChecks++;
      const { fields } = extractPostingFields(row.posting, tmpCache);
      const decision = evaluatePostingMatch(row.posting, fields, prof.prefs);
      const expected = row[prof.key];
      const actual = decision.passed;

      if (actual === expected) correct++;
      else {
        misses.push({
          id: row.posting.id,
          profile: prof.name,
          expected,
          actual,
          reason: decision.reason,
        });
      }

      if (actual && expected) tp++;
      else if (actual && !expected) fp++;
      else if (!actual && expected) fn++;
    }
  }

  try {
    fs.unlinkSync(tmpCache);
  } catch {
    // ignore
  }

  return {
    totalChecks,
    accuracy: Number((correct / totalChecks).toFixed(4)),
    remotePrecision: tp + fp > 0 ? Number((tp / (tp + fp)).toFixed(4)) : 1,
    remoteRecall: tp + fn > 0 ? Number((tp / (tp + fn)).toFixed(4)) : 1,
    misses,
  };
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"))
) {
  const report = runFilterEval();
  const outPath = path.resolve("results/filter-eval.json");
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + "\n", "utf8");
  console.log(JSON.stringify(report, null, 2));
}
