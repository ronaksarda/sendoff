import { runTool } from "../loop/tools.js";
import { assertSandbox, originalSource, type ActiveRepair } from "../selfRepair/tools.js";
import type { Posting } from "../types.js";

interface AlgoliaStoryHit {
  objectID: string;
  title?: string;
}

interface AlgoliaCommentHit {
  objectID: string;
  parent_id?: number | string;
  comment_text?: string;
}

const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const URL_RE = /https?:\/\/[^\s<>"']+/g;

export function stripHtml(html: string): string {
  return html
    .replace(/<p>/gi, " ¶ ")
    // The visible link text is shortened, so keep the real address.
    .replace(/<a\s[^>]*href="([^"]+)"[^>]*>[\s\S]*?<\/a>/gi, " $1 ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#x27;/g, "'")
    .replace(/&#x2F;/gi, "/")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

const INTERN = /\binterns?\b|\binternships?\b/i;
export interface InternWord {
  before: string;
  word: string;
  after: string;
  /** False for "internal" or "international". */
  whole: boolean;
}

/** Every word of the post with the letters "intern", in its context, so that a person can check the yes or no of the reader. Whole words come first. */
export function internWords(post: string): InternWord[] {
  return [...post.matchAll(/\w*intern\w*/gi)]
    .map((m) => ({
      before: post.slice(Math.max(0, m.index - 70), m.index).split("¶").at(-1)!.trimStart(),
      word: m[0],
      after: post.slice(m.index + m[0].length, m.index + m[0].length + 70).split("¶")[0]!.trimEnd(),
      whole: /^intern(?:ship)?s?$/i.test(m[0]),
    }))
    .sort((a, b) => Number(b.whole) - Number(a.whole));
}

const ROLE = /engineer|developer|programmer|scientist|architect|full.?stack|back.?end|front.?end|\bSRE\b/i;

/**
 * Asks the job reader for each post. The reader returns one yes or no, so repaired code cannot bring text into an email.
 * A post without a clear answer stops the source, because a default answer would hide the problem.
 */
export async function readInternships(posts: string[], repaired: ActiveRepair | null): Promise<boolean[]> {
  if (repaired) assertSandbox();
  const answers = await runTool(repaired?.code ?? originalSource("read_internship"), posts.map((post) => ({ post })), {});
  return answers.map((a) => {
    const internship = (a.value as { internship?: unknown } | null | undefined)?.internship;
    if (typeof internship !== "boolean") throw new Error(`The job reader${repaired ? ` (repair ${repaired.id})` : ""} gave no answer: ${a.error ?? "wrong form"}`);
    return internship;
  });
}

/** Reads the role from the header of the post. */
export function hnTitle(text: string, internship: boolean): string {
  const [header = ""] = text.split("¶");
  const parts = header
    .split("|")
    .slice(1)
    .map((s) => s.replace(/https?:\/\/\S+/g, "").replace(/\s+/g, " ").trim())
    .filter((s) => s.length > 0 && s.length <= 90);
  const internRole = parts.find((s) => INTERN.test(s) && ROLE.test(s));
  if (internship && internRole) return internRole;
  const role = parts.find((s) => ROLE.test(s) && !INTERN.test(s)) ?? "Software Engineer";
  return internship ? `${role} Intern` : role;
}

/**
 * Fetches software/internship postings from the latest HN "Who is hiring?" thread
 * using the public HN Algolia API.
 */
export async function collectHnPostings(limit = 50, repaired: ActiveRepair | null = null): Promise<
  Array<Posting & { extractedEmails: string[] }>
> {
  const storyRes = await fetch(
    "https://hn.algolia.com/api/v1/search_by_date?tags=story&query=Ask%20HN%20Who%20is%20hiring",
  );
  if (!storyRes.ok) {
    throw new Error(`HN Algolia story search failed (${storyRes.status}).`);
  }
  const storyData = (await storyRes.json()) as { hits: AlgoliaStoryHit[] };
  const thread = storyData.hits.find((h) =>
    (h.title ?? "").toLowerCase().includes("who is hiring"),
  );
  if (!thread) {
    return [];
  }

  const commentsRes = await fetch(
    `https://hn.algolia.com/api/v1/search_by_date?tags=comment,story_${thread.objectID}&hitsPerPage=1000`,
  );
  if (!commentsRes.ok) {
    throw new Error(`HN Algolia comments fetch failed (${commentsRes.status}).`);
  }
  const commentsData = (await commentsRes.json()) as {
    hits: AlgoliaCommentHit[];
  };

  const found: Array<{ id: string; raw: string; text: string }> = [];
  for (const hit of commentsData.hits) {
    // Replies to a post are not postings.
    if (!hit.comment_text || String(hit.parent_id) !== thread.objectID) continue;
    const raw = stripHtml(hit.comment_text);
    const text = raw.replace(/\s*¶\s*/g, " ").trim();
    const lower = text.toLowerCase();
    const isSwe =
      lower.includes("software") ||
      lower.includes("engineer") ||
      INTERN.test(text) ||
      lower.includes("developer");
    if (isSwe) found.push({ id: hit.objectID, raw, text });
  }

  const internships = await readInternships(found.map((f) => f.raw), repaired);
  const results = found.map(({ id, raw, text }, i): Posting & { reader: NonNullable<Posting["reader"]>; extractedEmails: string[] } => {
    const internship = internships[i]!;
    const firstLine = raw.split(/[|¶]/)[0]?.trim() ?? "Unknown Company";
    const company = firstLine.slice(0, 60).replace(/\s*\(.*$/, "").trim() || "Unknown";
    const urls = text.match(URL_RE) ?? [];
    const emails = text.match(EMAIL_RE) ?? [];
    return {
      id: `hn_${id}`,
      company,
      title: hnTitle(raw, internship),
      url: urls[0] ?? `https://news.ycombinator.com/item?id=${id}`,
      text,
      companySiteText: text.slice(0, 500),
      extractedEmails: emails,
      reader: { post: raw, internship, version: repaired?.id ?? "original" },
    };
  });

  // Internships first, so the limit never cuts them off.
  return results
    .sort((a, b) => Number(b.reader.internship) - Number(a.reader.internship))
    .slice(0, limit);
}
