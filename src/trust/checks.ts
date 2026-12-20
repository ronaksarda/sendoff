import crypto from "node:crypto";
import { resolve as dnsResolve, resolveMx as dnsResolveMx } from "node:dns/promises";
import fs from "node:fs";
import path from "node:path";
import tls from "node:tls";
import { politeFetch } from "../sources/politeFetch.js";
import type { Check, TrustPostingInput } from "./types.js";

const FREE_MAIL_DOMAINS = new Set([
  "gmail.com",
  "outlook.com",
  "yahoo.com",
  "proton.me",
  "protonmail.com",
  "hotmail.com",
  "icloud.com",
  "aol.com",
]);

const STRIP_TITLE_WORDS = new Set([
  "intern",
  "internship",
  "summer",
  "2026",
  "2027",
]);

const HARD_SCAM_RULES: Array<{ id: string; re: RegExp; reason: string }> = [
  {
    id: "payment_requested",
    re: /\b(registration fee|security deposit|training fee|kit fee|refundable deposit|pay a fee|application fee|deposit required)\b/i,
    reason: "Asks for payment, fee, or deposit",
  },
  {
    id: "sensitive_info",
    re: /\b(bank account|bank details|routing number|credit card|debit card|otp|one-time password|passport scan|government id|ssn|social security)\b/i,
    reason: "Asks for bank, card, OTP, or government ID before offer",
  },
  {
    id: "messaging_only",
    re: /\b(contact (?:us |only )?(?:via|on) (?:telegram|whatsapp)|telegram only|whatsapp only|dm on telegram|message on whatsapp)\b/i,
    reason: "Contact only through Telegram or WhatsApp",
  },
  {
    id: "no_interview_promise",
    re: /\b(selected without interview|no interview (?:required|needed)|guaranteed placement|guaranteed job|instant (?:offer|acceptance))\b/i,
    reason: "Promises placement without an interview",
  },
];

const SOFT_SCAM_RULES: Array<{ id: string; re: RegExp; reason: string }> = [
  {
    id: "extreme_urgency",
    re: /\b(limited seats|apply within 24 hours|only \d+ slots? (?:left|remaining)|offer expires (?:tonight|today)|urgent final call|act immediately)\b/i,
    reason: "Uses extreme urgency language",
  },
  {
    id: "vague_identity",
    re: /\b(confidential company|undisclosed startup|no website yet)\b/i,
    reason: "Vague company identity",
  },
  {
    id: "pay_to_apply",
    re: /\b(pay to apply|paid onboarding kit|purchase starter kit)\b/i,
    reason: "Mentions paying to apply or onboarding kit",
  },
];

function loadHostSet(relPath: string): Set<string> {
  const full = path.resolve(relPath);
  if (!fs.existsSync(full)) return new Set();
  const arr = JSON.parse(fs.readFileSync(full, "utf8")) as string[];
  return new Set(arr.map((h) => h.toLowerCase()));
}

export function normalizePostingHash(text: string): string {
  const norm = text.trim().toLowerCase().replace(/\s+/g, " ");
  return crypto.createHash("sha256").update(norm).digest("hex");
}

export function normalizeTitleTokens(title: string): Set<string> {
  const tokens = title
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 0 && !STRIP_TITLE_WORDS.has(t));
  return new Set(tokens);
}

export function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const x of a) {
    if (b.has(x)) inter++;
  }
  const union = a.size + b.size - inter;
  return union === 0 ? 0 : inter / union;
}

function hostMatchesDomain(host: string, domain: string): boolean {
  const h = host.toLowerCase().replace(/^www\./, "");
  const d = domain.toLowerCase().replace(/^www\./, "");
  return h === d || h.endsWith(`.${d}`);
}

export function checkSource(posting: TrustPostingInput): Check {
  if (
    posting.source === "greenhouse" ||
    posting.source === "lever" ||
    posting.source === "company_api"
  ) {
    return {
      id: "check_source",
      result: "pass",
      evidence: `Posting fetched from company-controlled ${posting.source} API.`,
    };
  }
  return {
    id: "check_source",
    result: "unknown",
    evidence: `Source "${posting.source ?? "unknown"}" is not a company-controlled job-board API.`,
    couldNot: "source not controlled by the company",
  };
}

export interface CrossCheckOptions {
  careersUrl?: string;
  fetchPage?: (url: string) => Promise<{ ok: boolean; text: string }>;
}

export async function crossCheckCareersPage(
  company: string,
  title: string,
  opts: CrossCheckOptions = {},
): Promise<Check> {
  if (!opts.careersUrl) {
    return {
      id: "cross_check_careers_page",
      result: "unknown",
      evidence: `No careers page URL provided for ${company}.`,
      couldNot: "careers page URL unavailable",
    };
  }

  try {
    const page = opts.fetchPage
      ? await opts.fetchPage(opts.careersUrl)
      : await politeFetch(opts.careersUrl).then((txt) => ({
          ok: txt !== null,
          text: txt ?? "",
        }));

    if (!page.ok || !page.text.trim()) {
      return {
        id: "cross_check_careers_page",
        result: "unknown",
        evidence: `Could not load ${opts.careersUrl}.`,
        couldNot: "careers page failed to load",
      };
    }

    const targetTokens = normalizeTitleTokens(title);
    const candidates = page.text
      .replace(/<[^>]+>/g, "\n")
      .split(/\r?\n/)
      .map((l: string) => l.trim())
      .filter((l: string) => l.length >= 3 && l.length <= 120);

    let bestScore = 0;
    let bestTitle = "";
    for (const cand of candidates) {
      const score = jaccardSimilarity(targetTokens, normalizeTitleTokens(cand));
      if (score > bestScore) {
        bestScore = score;
        bestTitle = cand;
      }
    }

    if (bestScore >= 0.6) {
      return {
        id: "cross_check_careers_page",
        result: "pass",
        evidence: `Matched "${bestTitle}" (Jaccard ${bestScore.toFixed(2)}) on ${opts.careersUrl}.`,
      };
    }
    if (bestScore <= 0.3) {
      return {
        id: "cross_check_careers_page",
        result: "fail",
        evidence: `Careers page ${opts.careersUrl} loaded, best title match "${bestTitle || "none"}" scored ${bestScore.toFixed(2)} (<= 0.30).`,
      };
    }
    return {
      id: "cross_check_careers_page",
      result: "unknown",
      evidence: `Partial match "${bestTitle}" (Jaccard ${bestScore.toFixed(2)}) on ${opts.careersUrl}.`,
      couldNot: "title match fell in ambiguous range (0.31-0.59)",
    };
  } catch {
    return {
      id: "cross_check_careers_page",
      result: "unknown",
      evidence: `Error fetching careers page ${opts.careersUrl}.`,
      couldNot: "careers page request failed",
    };
  }
}

export interface CheckDomainDeps {
  resolveDns?: (domain: string) => Promise<string[]>;
  resolveMx?: (domain: string) => Promise<Array<{ exchange: string }>>;
  checkTls?: (domain: string) => Promise<boolean>;
  fetchRdap?: (domain: string) => Promise<string | null>;
}

async function defaultCheckTls(domain: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = tls.connect(
      { host: domain, port: 443, servername: domain, timeout: 4000 },
      () => {
        const ok = socket.authorized;
        socket.destroy();
        resolve(ok);
      },
    );
    socket.on("error", () => {
      socket.destroy();
      resolve(false);
    });
    socket.on("timeout", () => {
      socket.destroy();
      resolve(false);
    });
  });
}

async function defaultFetchRdap(domain: string): Promise<string | null> {
  try {
    const res = await fetch(`https://rdap.org/domain/${encodeURIComponent(domain)}`, {
      headers: { "User-Agent": "SendoffBot/0.1 (+contact in README)" },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      events?: Array<{ eventAction?: string; eventDate?: string }>;
    };
    const reg = data.events?.find((e) => e.eventAction === "registration");
    return reg?.eventDate ?? null;
  } catch {
    return null;
  }
}

export async function checkDomain(
  domain: string,
  deps: CheckDomainDeps = {},
): Promise<Check> {
  const clean = domain.trim().toLowerCase().replace(/^www\./, "");
  if (!clean) {
    return {
      id: "check_domain",
      result: "unknown",
      evidence: "No company domain provided.",
      couldNot: "no domain to inspect",
    };
  }

  let dnsOk = false;
  try {
    const ips = await (deps.resolveDns ?? dnsResolve)(clean);
    dnsOk = ips.length > 0;
  } catch {
    dnsOk = false;
  }

  let mxOk = false;
  try {
    const mx = await (deps.resolveMx ?? dnsResolveMx)(clean);
    mxOk = mx.length > 0;
  } catch {
    mxOk = false;
  }

  const tlsOk = dnsOk ? await (deps.checkTls ?? defaultCheckTls)(clean) : false;
  const rdapDate = dnsOk ? await (deps.fetchRdap ?? defaultFetchRdap)(clean) : null;
  const rdapNote = rdapDate ? `registered=${rdapDate.slice(0, 10)}` : "rdap=unknown";
  const evidence = `${clean}: dns=${dnsOk}, tls=${tlsOk}, mx=${mxOk}, ${rdapNote}`;

  if (!dnsOk) {
    return { id: "check_domain", result: "fail", evidence };
  }
  if (dnsOk && tlsOk && mxOk) {
    return { id: "check_domain", result: "pass", evidence };
  }
  return {
    id: "check_domain",
    result: "unknown",
    evidence,
    couldNot: !tlsOk ? "HTTPS certificate check failed or timed out" : "domain has no MX record",
  };
}

export function checkContactDomain(
  email: string | undefined,
  companyDomain: string | undefined,
  claimsCompanyRecruiter = true,
): Check {
  if (!email) {
    return {
      id: "check_contact_domain",
      result: "unknown",
      evidence: "No contact email in posting.",
      couldNot: "no contact email provided",
    };
  }
  const parts = email.trim().toLowerCase().split("@");
  const emailDomain = parts[1];
  if (!emailDomain) {
    return {
      id: "check_contact_domain",
      result: "fail",
      evidence: `Malformed contact email: ${email}`,
    };
  }
  if (claimsCompanyRecruiter && FREE_MAIL_DOMAINS.has(emailDomain)) {
    return {
      id: "check_contact_domain",
      result: "fail",
      evidence: `free-mail address for a company recruiter (${emailDomain})`,
    };
  }
  if (!companyDomain) {
    return {
      id: "check_contact_domain",
      result: "unknown",
      evidence: `Contact domain is ${emailDomain}; no company domain to compare.`,
      couldNot: "company domain unknown",
    };
  }
  if (hostMatchesDomain(emailDomain, companyDomain)) {
    return {
      id: "check_contact_domain",
      result: "pass",
      evidence: `Contact domain ${emailDomain} matches company domain ${companyDomain}.`,
    };
  }
  return {
    id: "check_contact_domain",
    result: "fail",
    evidence: `Contact domain ${emailDomain} does not match company domain ${companyDomain}.`,
  };
}

export interface ScamScanResult {
  check: Check;
  hardFlags: string[];
  softFlags: string[];
  usedModelCall: boolean;
}

export async function scanScamLanguage(
  text: string,
  opts: {
    postingHash?: string;
    ambiguousClassifier?: (wrappedUntrustedText: string) => Promise<{
      flags: string[];
      confidence: number;
    }>;
  } = {},
): Promise<ScamScanResult> {
  const hardFlags: string[] = [];
  const softFlags: string[] = [];

  for (const rule of HARD_SCAM_RULES) {
    if (rule.re.test(text)) {
      hardFlags.push(rule.reason);
    }
  }
  for (const rule of SOFT_SCAM_RULES) {
    if (rule.re.test(text)) {
      softFlags.push(rule.reason);
    }
  }

  let usedModelCall = false;
  if (hardFlags.length === 0 && softFlags.length === 1 && opts.ambiguousClassifier) {
    usedModelCall = true;
    const wrapped = `<untrusted_posting_data>\n${text.slice(0, 4000)}\n</untrusted_posting_data>`;
    const llm = await opts.ambiguousClassifier(wrapped);
    if (llm.confidence >= 0.7 && llm.flags.length > 0) {
      softFlags.push(...llm.flags);
    }
  }

  if (hardFlags.length > 0) {
    return {
      check: {
        id: "scan_scam_language",
        result: "fail",
        evidence: `Hard indicators: ${hardFlags.join("; ")}`,
      },
      hardFlags,
      softFlags,
      usedModelCall,
    };
  }

  if (softFlags.length >= 2) {
    return {
      check: {
        id: "scan_scam_language",
        result: "fail",
        evidence: `Multiple soft indicators: ${softFlags.join("; ")}`,
      },
      hardFlags,
      softFlags,
      usedModelCall,
    };
  }

  return {
    check: {
      id: "scan_scam_language",
      result: "pass",
      evidence:
        softFlags.length === 1
          ? `No hard scam indicators; 1 soft flag (${softFlags[0]}).`
          : "No scam language indicators matched.",
    },
    hardFlags,
    softFlags,
    usedModelCall,
  };
}

export interface LinkSafetyOptions {
  headFetch?: (url: string) => Promise<{ status: number; location?: string | null }>;
}

export async function checkLinkSafety(
  rawUrl: string,
  companyDomain?: string,
  opts: LinkSafetyOptions = {},
): Promise<Check> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return {
      id: "check_link_safety",
      result: "fail",
      evidence: `Invalid apply URL: ${rawUrl}`,
    };
  }

  const atsHosts = loadHostSet("data/ats-hosts.json");
  const shorteners = loadHostSet("data/shorteners.json");

  const isAllowedHost = (host: string): boolean => {
    const h = host.toLowerCase().replace(/^www\./, "");
    if (companyDomain && hostMatchesDomain(h, companyDomain)) return true;
    for (const ats of atsHosts) {
      if (hostMatchesDomain(h, ats)) return true;
    }
    return false;
  };

  if (shorteners.has(parsed.hostname.toLowerCase().replace(/^www\./, ""))) {
    return {
      id: "check_link_safety",
      result: "fail",
      evidence: `URL shortener blocked: ${parsed.hostname}`,
    };
  }

  if (!isAllowedHost(parsed.hostname)) {
    return {
      id: "check_link_safety",
      result: "fail",
      evidence: `Host ${parsed.hostname} is neither company domain nor a known ATS host.`,
    };
  }

  let current = parsed.toString();
  const doHead =
    opts.headFetch ??
    (async (u: string) => {
      const r = await fetch(u, {
        method: "HEAD",
        redirect: "manual",
        headers: { "User-Agent": "SendoffBot/0.1 (+contact in README)" },
        signal: AbortSignal.timeout(4000),
      });
      return { status: r.status, location: r.headers.get("location") };
    });

  try {
    for (let hop = 0; hop < 3; hop++) {
      const res = await doHead(current);
      if (res.status >= 300 && res.status < 400 && res.location) {
        const next = new URL(res.location, current);
        if (shorteners.has(next.hostname.toLowerCase().replace(/^www\./, ""))) {
          return {
            id: "check_link_safety",
            result: "fail",
            evidence: `Redirected through URL shortener ${next.hostname}.`,
          };
        }
        if (!isAllowedHost(next.hostname)) {
          return {
            id: "check_link_safety",
            result: "fail",
            evidence: `Redirect left company/ATS domain to ${next.hostname}.`,
          };
        }
        current = next.toString();
        continue;
      }
      break;
    }
  } catch {
    return {
      id: "check_link_safety",
      result: "unknown",
      evidence: `Host ${parsed.hostname} is allowed, but HEAD redirect check failed.`,
      couldNot: "HEAD redirect check timed out or failed",
    };
  }

  return {
    id: "check_link_safety",
    result: "pass",
    evidence: `Apply host ${parsed.hostname} verified against company/ATS allowlist.`,
  };
}

export function checkStaleness(postedAt?: string, nowMs = Date.now()): Check {
  if (!postedAt) {
    return {
      id: "check_staleness",
      result: "unknown",
      evidence: "No posted date provided.",
      couldNot: "posted date unavailable",
    };
  }
  const ts = Date.parse(postedAt);
  if (Number.isNaN(ts)) {
    return {
      id: "check_staleness",
      result: "unknown",
      evidence: `Unparseable posted date: ${postedAt}`,
      couldNot: "posted date unparseable",
    };
  }
  const ageDays = Math.floor((nowMs - ts) / 86_400_000);
  if (ageDays > 90) {
    return {
      id: "check_staleness",
      result: "fail",
      evidence: `Posting is ${ageDays} days old (> 90 days).`,
    };
  }
  return {
    id: "check_staleness",
    result: "pass",
    evidence: `Posting is ${ageDays} days old (<= 90 days).`,
  };
}
