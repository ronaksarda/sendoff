import { politeFetch } from "./politeFetch.js";
import type { Posting } from "../types.js";

const INTERN_RE = /\b(interns?|internships?|co-ops?|coops?|students?)\b/i;
const SWE_RE = /\b(software|engineer|developer|swe|backend|frontend|fullstack|full-stack|ml|ai|systems|platform|data|infrastructure)\b/i;

export interface AtsPosting extends Posting {
  source: "greenhouse" | "lever";
  postedAt?: string;
}

export interface AtsBoardConfig {
  greenhouse: string[];
  lever: string[];
}

export async function fetchGreenhouseBoard(
  boardToken: string,
  fetchFn: (url: string) => Promise<string | null> = politeFetch,
): Promise<AtsPosting[]> {
  const url = `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(boardToken)}/jobs?content=true`;
  const raw = await fetchFn(url);
  if (!raw) return [];
  const data = JSON.parse(raw) as {
    jobs?: Array<{
      id: number | string;
      title: string;
      absolute_url: string;
      location?: { name?: string };
      content?: string;
      updated_at?: string;
    }>;
  };
  const out: AtsPosting[] = [];
  for (const j of data.jobs ?? []) {
    if (!INTERN_RE.test(j.title) || !SWE_RE.test(j.title)) continue;
    const text = (j.content ?? "")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 3000);
    out.push({
      id: `gh_${boardToken}_${j.id}`,
      company: boardToken,
      title: j.title,
      url: j.absolute_url,
      text: `${j.title} (${j.location?.name ?? "Remote/Unspecified"}). ${text}`,
      companySiteText: "",
      source: "greenhouse",
      ...(j.updated_at ? { postedAt: j.updated_at } : {}),
    });
  }
  return out;
}

export async function fetchLeverBoard(
  company: string,
  fetchFn: (url: string) => Promise<string | null> = politeFetch,
): Promise<AtsPosting[]> {
  const url = `https://api.lever.co/v0/postings/${encodeURIComponent(company)}?mode=json`;
  const raw = await fetchFn(url);
  if (!raw) return [];
  const jobs = JSON.parse(raw) as Array<{
    id: string;
    text: string;
    hostedUrl: string;
    descriptionPlain?: string;
    categories?: { location?: string; commitment?: string };
    createdAt?: number;
  }>;
  const out: AtsPosting[] = [];
  for (const j of jobs) {
    if (!INTERN_RE.test(j.text) || !SWE_RE.test(j.text)) continue;
    out.push({
      id: `lv_${company}_${j.id}`,
      company,
      title: j.text,
      url: j.hostedUrl,
      text: `${j.text} (${j.categories?.location ?? "Unspecified"}). ${(j.descriptionPlain ?? "").slice(0, 3000)}`,
      companySiteText: "",
      source: "lever",
      ...(j.createdAt ? { postedAt: new Date(j.createdAt).toISOString() } : {}),
    });
  }
  return out;
}

export async function collectAtsPostings(
  cfg: AtsBoardConfig,
  limit = 40,
  fetchFn: (url: string) => Promise<string | null> = politeFetch,
): Promise<AtsPosting[]> {
  const results: AtsPosting[] = [];
  for (const token of cfg.greenhouse) {
    if (results.length >= limit) break;
    try {
      results.push(...(await fetchGreenhouseBoard(token, fetchFn)));
    } catch {
      // skip unreachable board
    }
  }
  for (const company of cfg.lever) {
    if (results.length >= limit) break;
    try {
      results.push(...(await fetchLeverBoard(company, fetchFn)));
    } catch {
      // skip unreachable board
    }
  }
  return results.slice(0, limit);
}
