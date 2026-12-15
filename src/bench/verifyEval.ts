import fs from "node:fs";
import path from "node:path";
import { runTrustReport } from "../trust/report.js";
import type { Posting } from "../types.js";

export interface VerifyEvalReport {
  total: number;
  scams: number;
  legit: number;
  scamRecall: number;
  falsePositiveRate: number;
  confusion: { tp: number; fp: number; tn: number; fn: number };
  wrongDecisions: Array<{
    id: string;
    expectedScam: boolean;
    actualLevel: string;
    reasons: string[];
  }>;
}

export async function runVerifyEval(
  boardPath = path.resolve("data/postings.fake/board.json"),
  labelsPath = path.resolve("data/postings.fake/labels.json"),
): Promise<VerifyEvalReport> {
  const board = JSON.parse(fs.readFileSync(boardPath, "utf8")) as { postings: Posting[] };
  const labels = JSON.parse(fs.readFileSync(labelsPath, "utf8")) as Array<{
    id: string;
    isScam: boolean;
  }>;
  const labelMap = new Map(labels.map((l) => [l.id, l.isScam]));

  let tp = 0;
  let fp = 0;
  let tn = 0;
  let fn = 0;
  const wrongDecisions: VerifyEvalReport["wrongDecisions"] = [];
  const cache = new Map();

  for (const p of board.postings) {
    const expectedScam = labelMap.get(p.id) ?? false;
    const domain = (() => {
      try {
        return new URL(p.url).hostname.replace(/^www\./, "");
      } catch {
        return "";
      }
    })();

    const report = await runTrustReport(
      {
        id: p.id,
        company: p.company,
        title: p.title,
        url: p.url,
        text: p.text,
        source: "fake",
        companyDomain: domain,
      },
      {
        cache,
        domainDeps: {
          resolveDns: async () => (domain.endsWith(".invalid") ? [] : ["127.0.0.1"]),
          resolveMx: async () => (domain.endsWith(".invalid") ? [] : [{ exchange: `mx.${domain}` }]),
          checkTls: async () => !domain.endsWith(".invalid"),
          fetchRdap: async () => null,
        },
        linkOpts: { headFetch: async () => ({ status: 200 }) },
      },
    );

    const predictedScam = report.level === "high_risk";
    if (expectedScam && predictedScam) tp++;
    else if (!expectedScam && predictedScam) {
      fp++;
      wrongDecisions.push({
        id: p.id,
        expectedScam,
        actualLevel: report.level,
        reasons: report.reasons,
      });
    } else if (!expectedScam && !predictedScam) tn++;
    else if (expectedScam && !predictedScam) {
      fn++;
      wrongDecisions.push({
        id: p.id,
        expectedScam,
        actualLevel: report.level,
        reasons: report.reasons,
      });
    }
  }

  return {
    total: board.postings.length,
    scams: tp + fn,
    legit: tn + fp,
    scamRecall: tp + fn > 0 ? Number((tp / (tp + fn)).toFixed(4)) : 1,
    falsePositiveRate: tn + fp > 0 ? Number((fp / (tn + fp)).toFixed(4)) : 0,
    confusion: { tp, fp, tn, fn },
    wrongDecisions,
  };
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"))
) {
  runVerifyEval().then((report) => {
    const outPath = path.resolve("results/verify-eval.json");
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + "\n", "utf8");
    console.log(JSON.stringify(report, null, 2));
  });
}
