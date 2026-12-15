import fs from "node:fs";
import path from "node:path";
import type { Posting } from "../types.js";
import { politeFetch } from "./politeFetch.js";

/**
 * Reads data/manual-urls.txt and fetches each URL politely.
 */
export async function collectManualPostings(
  filePath: string = path.resolve("data/manual-urls.txt"),
): Promise<Array<Posting & { extractedEmails: string[] }>> {
  if (!fs.existsSync(filePath)) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(
      filePath,
      "# Add one internship posting URL per line\n",
      "utf8",
    );
    return [];
  }

  const urls = fs
    .readFileSync(filePath, "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("#"));

  const postings: Array<Posting & { extractedEmails: string[] }> = [];
  for (let i = 0; i < urls.length; i++) {
    const url = urls[i]!;
    const html = await politeFetch(url);
    if (!html) continue;
    const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    const host = new URL(url).hostname.replace(/^www\./, "");
    const emails =
      text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) ?? [];
    postings.push({
      id: `manual_${i + 1}`,
      company: host,
      title: "Software Engineering Intern",
      url,
      text: text.slice(0, 2000),
      companySiteText: text.slice(0, 600),
      extractedEmails: emails,
    });
  }
  return postings;
}
