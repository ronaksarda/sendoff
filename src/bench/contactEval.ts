import fs from "node:fs";
import path from "node:path";
import { findBestContact } from "../contacts/finder.js";
import type { Contact, Posting } from "../types.js";

export interface ContactEvalReport {
  totalPostings: number;
  foundCount: number;
  noContactCount: number;
  byProvider: Record<string, number>;
}

export async function runContactEval(
  boardPath = path.resolve("data/postings.fake/board.json"),
): Promise<ContactEvalReport> {
  const board = JSON.parse(fs.readFileSync(boardPath, "utf8")) as {
    postings: Posting[];
    contactsByCompany: Record<string, Array<{ email: string; source: Contact["source"] }>>;
    validEmails: string[];
  };
  const validSet = new Set(board.validEmails);
  const byProvider: Record<string, number> = {};
  let foundCount = 0;
  let noContactCount = 0;

  for (const p of board.postings) {
    const domain = (() => {
      try {
        return new URL(p.url).hostname.replace(/^www\./, "");
      } catch {
        return "";
      }
    })();
    const listed = board.contactsByCompany[p.company] ?? [];
    const postingText = `${p.text}\n${listed.filter((c) => c.source === "posting").map((c) => c.email).join(" ")}`;
    const companyPageText = `${p.companySiteText}\n${listed.filter((c) => c.source === "company_page").map((c) => c.email).join(" ")}`;

    const res = await findBestContact({
      company: p.company,
      companyDomain: domain,
      postingText,
      companyPageText,
      applyLink: p.url,
      verifyMx: async (email) => ({
        syntaxOk: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email),
        mxOk: validSet.has(email),
        note: validSet.has(email) ? "MX ok" : "No MX",
      }),
    });

    if (res.status === "found" && res.providerUsed) {
      foundCount++;
      byProvider[res.providerUsed] = (byProvider[res.providerUsed] ?? 0) + 1;
    } else {
      noContactCount++;
    }
  }

  return {
    totalPostings: board.postings.length,
    foundCount,
    noContactCount,
    byProvider,
  };
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"))
) {
  runContactEval().then((report) => {
    const outPath = path.resolve("results/contact-eval.json");
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + "\n", "utf8");
    console.log(JSON.stringify(report, null, 2));
  });
}
