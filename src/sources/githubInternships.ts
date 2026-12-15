import { politeFetch } from "./politeFetch.js";
import type { Posting } from "../types.js";

const SIMPLIFY_LISTINGS_URLS = [
  "https://raw.githubusercontent.com/SimplifyJobs/Summer2026-Internships/dev/.github/scripts/listings.json",
  "https://raw.githubusercontent.com/SimplifyJobs/Summer2027-Internships/dev/.github/scripts/listings.json",
];

export interface SimplifyListing {
  id?: string;
  company_name: string;
  title: string;
  url: string;
  locations?: string[];
  active?: boolean;
  is_visible?: boolean;
  date_posted?: number;
  sponsorship?: string;
}

export async function collectGithubInternships(
  limit = 30,
  fetchFn: (url: string) => Promise<string | null> = politeFetch,
  feedUrls: string[] = SIMPLIFY_LISTINGS_URLS,
): Promise<Posting[]> {
  const out: Posting[] = [];
  const seenUrls = new Set<string>();

  for (const feedUrl of feedUrls) {
    if (out.length >= limit) break;
    let raw: string | null = null;
    try {
      raw = await fetchFn(feedUrl);
    } catch {
      continue;
    }
    if (!raw) continue;

    let items: SimplifyListing[];
    try {
      items = JSON.parse(raw) as SimplifyListing[];
    } catch {
      continue;
    }

    for (const item of items) {
      if (out.length >= limit) break;
      if (item.active === false || item.is_visible === false) continue;
      if (!item.url || seenUrls.has(item.url)) continue;
      seenUrls.add(item.url);

      const locs = (item.locations ?? []).join(", ") || "Unspecified";
      const sponsor = item.sponsorship ? ` | Sponsorship: ${item.sponsorship}` : "";
      out.push({
        id: `gh_list_${item.id ?? out.length + 1}`,
        company: item.company_name,
        title: item.title,
        url: item.url,
        text: `${item.company_name} — ${item.title} (${locs}${sponsor}). Apply: ${item.url}`,
        companySiteText: "",
      });
    }
  }

  return out;
}
