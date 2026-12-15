import fs from "node:fs";
import path from "node:path";
import { Sentry } from "../sentry.js";
import { politeFetch } from "../sources/politeFetch.js";
import { normalizePostingHash } from "../trust/checks.js";
import { runTrustReport } from "../trust/report.js";
import type { TrustReport } from "../trust/types.js";

const REPORTED_PATH = path.resolve("data/reported.local.json");

export async function handleCheckPosting(input: {
  url?: string;
  text?: string;
  company?: string;
  title?: string;
}): Promise<TrustReport> {
  let text = (input.text ?? "").trim();
  const url = (input.url ?? "").trim();

  if (url && !text) {
    const fetched = await politeFetch(url);
    text = (fetched ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 8000);
  }

  const company =
    (input.company ?? "").trim() ||
    (url ? (() => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return "Unknown"; } })() : "Unknown");
  const title = (input.title ?? "").trim() || "Internship Posting";
  const hash = normalizePostingHash(`${company}\n${title}\n${text}`).slice(0, 12);

  return Sentry.withIsolationScope(async (scope) => {
    scope.setTag("flow", "check_posting");
    Sentry.setConversationId(`check_${hash}`);
    const companyDomain = (() => {
      try {
        return url ? new URL(url).hostname.replace(/^www\./, "") : undefined;
      } catch {
        return undefined;
      }
    })();
    const emailMatch = text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
    return runTrustReport({
      company,
      title,
      url: url || "https://example.invalid/manual",
      text,
      source: "manual",
      ...(companyDomain ? { companyDomain } : {}),
      ...(emailMatch ? { contactEmail: emailMatch[0] } : {}),
    });
  });
}

export function appendReportedPosting(entry: {
  company: string;
  url: string;
  reason: string;
}): void {
  fs.mkdirSync(path.dirname(REPORTED_PATH), { recursive: true });
  let list: unknown[] = [];
  if (fs.existsSync(REPORTED_PATH)) {
    try {
      list = JSON.parse(fs.readFileSync(REPORTED_PATH, "utf8")) as unknown[];
    } catch {
      list = [];
    }
  }
  list.push({ ...entry, reportedAt: new Date().toISOString() });
  fs.writeFileSync(REPORTED_PATH, JSON.stringify(list, null, 2) + "\n", "utf8");
}
