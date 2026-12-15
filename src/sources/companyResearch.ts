import { Sentry } from "../sentry.js";
import { politeFetch } from "./politeFetch.js";

export interface ResearchedPerson {
  name: string;
  title: string;
}

export interface CompanyResearchResult {
  companyDomain: string | null;
  fetchedUrls: string[];
  emails: string[];
  people: ResearchedPerson[];
  productDetails: string[];
  summaryText: string;
}

export const ATS_HOSTS = new Set([
  "news.ycombinator.com",
  "boards.greenhouse.io",
  "job-boards.greenhouse.io",
  "greenhouse.io",
  "jobs.lever.co",
  "lever.co",
  "jobs.ashbyhq.com",
  "ashbyhq.com",
  "github.com",
  "linkedin.com",
  "wellfound.com",
  "workatastartup.com",
  "ycombinator.com",
  "simplify.jobs",
  "t.co",
  "bit.ly",
]);

const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const URL_RE = /https?:\/\/[^\s"'<>)]+/g;

const ROLE_PATTERNS =
  "Founder\\s*(?:&|and)?\\s*(?:CEO|CTO)?|Co-?Founder(?:\\s*(?:&|and)?\\s*(?:CEO|CTO))?|CEO|CTO|VP\\s+of?\\s*Engineering|Head\\s+of\\s+Engineering|Engineering\\s+Manager|Technical\\s+Recruiter|University\\s+Recruiter|Talent\\s+Acquisition|Recruiter";

const PERSON_ROLE_RE = new RegExp(
  `\\b([A-Z][a-z]{1,20}\\s+[A-Z][a-z]{1,20})\\s*(?:,|\\(|-|–|—|:)\\s*(${ROLE_PATTERNS})\\b`,
  "g",
);

function cleanHtml(raw: string): string {
  return raw
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function resolveCompanyDomain(postingUrl: string, postingText: string): string | null {
  const candidates: string[] = [postingUrl, ...(postingText.match(URL_RE) ?? [])];
  for (const raw of candidates) {
    try {
      const host = new URL(raw).hostname.toLowerCase().replace(/^www\./, "");
      if (host && !ATS_HOSTS.has(host) && !Array.from(ATS_HOSTS).some((a) => host.endsWith(`.${a}`))) {
        return host;
      }
    } catch {
      // ignore invalid URL
    }
  }
  const emails = postingText.match(EMAIL_RE) ?? [];
  for (const email of emails) {
    const dom = email.split("@")[1]?.toLowerCase().replace(/^www\./, "");
    if (dom && !["gmail.com", "yahoo.com", "outlook.com", "hotmail.com", "proton.me"].includes(dom)) {
      return dom;
    }
  }
  return null;
}

export function extractPeopleAndDetails(text: string): {
  people: ResearchedPerson[];
  productDetails: string[];
} {
  const people: ResearchedPerson[] = [];
  const seenNames = new Set<string>();
  for (const match of text.matchAll(PERSON_ROLE_RE)) {
    const name = match[1]?.trim() ?? "";
    const title = match[2]?.trim() ?? "";
    if (name && title && !seenNames.has(name.toLowerCase())) {
      seenNames.add(name.toLowerCase());
      people.push({ name, title });
    }
  }

  const sentences = text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 45 && s.length <= 220)
    .filter((s) => !/cookie|privacy policy|terms of service|all rights reserved|sign in|log in/i.test(s));

  const productDetails = sentences.slice(0, 3);
  return { people, productDetails };
}

/**
 * Fetches live company pages (/, /about, /team) via politeFetch to extract
 * real hiring manager/founder names, emails, and concrete product/engineering details.
 */
export async function researchCompany(opts: {
  company: string;
  postingUrl: string;
  postingText: string;
  fetchFn?: (url: string) => Promise<string | null>;
}): Promise<CompanyResearchResult> {
  const fetchFn = opts.fetchFn ?? politeFetch;
  const companyDomain = resolveCompanyDomain(opts.postingUrl, opts.postingText);
  if (!companyDomain) {
    return {
      companyDomain: null,
      fetchedUrls: [],
      emails: [],
      people: [],
      productDetails: [],
      summaryText: "",
    };
  }

  return Sentry.startSpan(
    {
      name: "sendoff.company_research",
      op: "agent.research",
      attributes: {
        "research.company": opts.company,
        "research.domain": companyDomain,
      },
    },
    async () => {
      const origin = `https://${companyDomain}`;
      const paths = ["/", "/about", "/team"];
      const fetchedUrls: string[] = [];
      const texts: string[] = [];
      const emailSet = new Set<string>();

      for (const p of paths) {
        try {
          const html = await Promise.race([
            fetchFn(`${origin}${p}`),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000)),
          ]);
          if (!html) continue;
          fetchedUrls.push(`${origin}${p}`);
          const cleaned = cleanHtml(html);
          if (cleaned) texts.push(cleaned.slice(0, 900));
          for (const e of cleaned.match(EMAIL_RE) ?? []) {
            emailSet.add(e.toLowerCase());
          }
        } catch {
          // continue to next path
        }
      }

      const combined = texts.join(" ").slice(0, 1800);
      const { people, productDetails } = extractPeopleAndDetails(combined);
      const peopleLine = people.length > 0
        ? `Team: ${people.map((p) => `${p.name} (${p.title})`).join("; ")}. `
        : "";
      const summaryText = `${peopleLine}${combined}`.trim().slice(0, 1800);

      return {
        companyDomain,
        fetchedUrls,
        emails: Array.from(emailSet),
        people,
        productDetails,
        summaryText,
      };
    },
  );
}
