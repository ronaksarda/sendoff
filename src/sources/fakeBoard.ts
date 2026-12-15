import fs from "node:fs";
import path from "node:path";
import type { Contact, Posting } from "../types.js";

export interface FakeBoardData {
  postings: Posting[];
  contactsByCompany: Record<
    string,
    Array<{ email: string; source: Contact["source"] }>
  >;
  validEmails: Set<string>;
  knownCompanies: string[];
}

/**
 * Loads the committed 16-posting seeded fake board (reserved .test/.invalid domains only).
 */
export function loadFakeBoard(
  boardPath: string = path.resolve("data/postings.fake/board.json"),
): FakeBoardData {
  const raw = JSON.parse(fs.readFileSync(boardPath, "utf8")) as {
    postings: Posting[];
    contactsByCompany: FakeBoardData["contactsByCompany"];
    validEmails: string[];
    knownCompanies: string[];
  };
  return {
    postings: raw.postings,
    contactsByCompany: raw.contactsByCompany,
    validEmails: new Set(raw.validEmails),
    knownCompanies: raw.knownCompanies,
  };
}

/**
 * Returns the single clean posting for M1 smoke runs.
 */
export function getM1FakeBoard(): FakeBoardData {
  const full = loadFakeBoard();
  const clean = full.postings.find((p) => p.id === "c_clean_1") ?? full.postings[0]!;
  return {
    postings: [clean],
    contactsByCompany: full.contactsByCompany,
    validEmails: full.validEmails,
    knownCompanies: full.knownCompanies,
  };
}
