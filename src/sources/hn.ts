import type { Posting } from "../types.js";

interface AlgoliaStoryHit {
  objectID: string;
  title?: string;
}

interface AlgoliaCommentHit {
  objectID: string;
  comment_text?: string;
}

const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const URL_RE = /https?:\/\/[^\s<>"']+/g;

function stripHtml(html: string): string {
  return html
    .replace(/<p>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Fetches software/internship postings from the latest HN "Who is hiring?" thread
 * using the public HN Algolia API.
 */
export async function collectHnPostings(limit = 50): Promise<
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

  const results: Array<Posting & { extractedEmails: string[] }> = [];
  for (const hit of commentsData.hits) {
    if (!hit.comment_text) continue;
    const text = stripHtml(hit.comment_text);
    const lower = text.toLowerCase();
    const isSwe =
      lower.includes("software") ||
      lower.includes("engineer") ||
      lower.includes("intern") ||
      lower.includes("developer");
    if (!isSwe) continue;

    const firstLine = text.split("|")[0]?.trim() ?? "Unknown Company";
    const company = firstLine.slice(0, 60).replace(/\s*\(.*$/, "").trim() || "Unknown";
    const urls = text.match(URL_RE) ?? [];
    const emails = text.match(EMAIL_RE) ?? [];
    results.push({
      id: `hn_${hit.objectID}`,
      company,
      title: lower.includes("intern") ? "Software Engineering Intern" : "Software Engineer",
      url: urls[0] ?? `https://news.ycombinator.com/item?id=${hit.objectID}`,
      text,
      companySiteText: text.slice(0, 500),
      extractedEmails: emails,
    });

    if (results.length >= limit) break;
  }

  return results;
}
