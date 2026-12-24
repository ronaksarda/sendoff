import { checkEmailSyntax, guessCompanyEmails, verifyEmailMx } from "../email/verify.js";
import { reportAgentIssue, Sentry } from "../sentry.js";
import { hasWord } from "../words.js";

export type ContactProvider =
  | "posting"
  | "company_page"
  | "finder_api"
  | "role_mailbox"
  | "manual";

export interface ContactCandidate {
  email: string;
  name?: string;
  title?: string;
  source: ContactProvider;
  rankScore: number;
  whyThisPerson: string;
  domainMismatch: boolean;
  syntaxOk: boolean;
  mxOk: boolean | null;
  verificationNote: string;
}

export interface FindContactInput {
  company: string;
  companyDomain?: string;
  companySize?: number;
  postingText: string;
  companyPageText?: string;
  companyPagePeople?: Array<{ name: string; title: string }>;
  applyLink?: string;
  manualContact?: { name?: string; title?: string; email: string };
  allowGuessedMailbox?: boolean;
  allowFinderApi?: boolean;
  finderApiKey?: string;
  finderApiFetch?: (domain: string, apiKey: string) => Promise<
    Array<{ email: string; name?: string; title?: string }>
  >;
  verifyMx?: (email: string) => Promise<{
    syntaxOk: boolean;
    mxOk: boolean | null;
    note: string;
  }>;
  isDoNotContact?: (email: string) => boolean;
  isOnCooldown?: (company: string) => boolean;
}

export interface FindContactResult {
  status: "found" | "no_contact_found" | "cooldown_active";
  providerUsed: ContactProvider | null;
  best: ContactCandidate | null;
  candidates: ContactCandidate[];
  applyLink?: string;
  creditsUsed: number;
}

const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

export function rankContactTitle(title?: string, companySize?: number): {
  score: number;
  why: string;
} {
  const t = (title ?? "").toLowerCase();
  if (
    t.includes("university") ||
    t.includes("campus") ||
    t.includes("technical recruiter") ||
    t.includes("recruiter") ||
    t.includes("talent acquisition")
  ) {
    return { score: 100, why: `Recruiting/talent role (${title})` };
  }
  if (t.includes("engineering manager") || t.includes("head of engineering") || t.includes("vp engineering")) {
    return { score: 80, why: `Engineering leadership (${title})` };
  }
  if ((t.includes("founder") || hasWord(t, "ceo") || hasWord(t, "cto")) && (companySize ?? 999) < 50) {
    return { score: 60, why: `Founder at small company (<50 people): ${title}` };
  }
  if (!title) {
    return { score: 40, why: "Role mailbox or listed contact" };
  }
  return { score: 50, why: `Listed contact (${title})` };
}

export function isDomainMismatch(email: string, companyDomain?: string): boolean {
  if (!companyDomain) return false;
  const emailDom = email.toLowerCase().split("@")[1] ?? "";
  const compDom = companyDomain.toLowerCase().replace(/^www\./, "");
  return emailDom !== compDom && !emailDom.endsWith(`.${compDom}`);
}

export async function findBestContact(
  input: FindContactInput,
): Promise<FindContactResult> {
  if (input.isOnCooldown?.(input.company)) {
    return {
      status: "cooldown_active",
      providerUsed: null,
      best: null,
      candidates: [],
      ...(input.applyLink ? { applyLink: input.applyLink } : {}),
      creditsUsed: 0,
    };
  }

  const verifyFn = input.verifyMx ?? verifyEmailMx;
  const checkDnc = input.isDoNotContact ?? (() => false);
  let creditsUsed = 0;

  function matchResearchedPerson(email: string): { name?: string; title?: string } {
    const local = (email.split("@")[0] ?? "").toLowerCase();
    for (const person of input.companyPagePeople ?? []) {
      const parts = person.name.toLowerCase().split(/\s+/);
      if (parts.some((p) => p.length >= 2 && local.includes(p))) {
        return { name: person.name, title: person.title };
      }
    }
    return {};
  }

  async function buildCandidate(
    raw: { email: string; name?: string; title?: string },
    source: ContactProvider,
  ): Promise<ContactCandidate | null> {
    const email = raw.email.trim().toLowerCase();
    if (!checkEmailSyntax(email) || checkDnc(email)) return null;
    const v = await verifyFn(email);
    const domain = email.split("@")[1] ?? "unknown";
    if (!v.syntaxOk || v.mxOk === false) {
      if (!domain.endsWith(".invalid")) {
        reportAgentIssue({
          code: "contact.verify_failed",
          level: "warning",
          message: "Contact verification failed",
          // The address belongs to a person, so Sentry gets only its domain.
          context: {
            domain,
            note: v.note,
            reason: v.mxOk === false ? "dead_mx" : "invalid_syntax",
          },
        });
      }
      return null;
    }
    const personMatch = !raw.name ? matchResearchedPerson(email) : {};
    const resolvedName = raw.name ?? personMatch.name;
    const resolvedTitle = raw.title ?? personMatch.title;
    const ranked = rankContactTitle(resolvedTitle, input.companySize);
    const mismatch = isDomainMismatch(email, input.companyDomain);
    if (mismatch) {
      reportAgentIssue({
        code: "contact.domain_mismatch",
        level: "error",
        message: "Contact domain mismatch",
        context: { domain, companyDomain: input.companyDomain ?? "unknown" },
      });
    }
    return {
      email,
      ...(resolvedName ? { name: resolvedName } : {}),
      ...(resolvedTitle ? { title: resolvedTitle } : {}),
      source,
      rankScore: ranked.score,
      whyThisPerson:
        source === "role_mailbox"
          ? `Role mailbox (${email.split("@")[0]}@) on company domain`
          : ranked.why,
      domainMismatch: mismatch,
      syntaxOk: v.syntaxOk,
      mxOk: v.mxOk,
      verificationNote: v.note,
    };
  }

  // Provider 1: manual. The student chose this contact, so it goes before every address that code found.
  if (input.manualContact) {
    const c = await buildCandidate(input.manualContact, "manual");
    if (c) {
      return {
        status: "found",
        providerUsed: "manual",
        best: c,
        candidates: [c],
        ...(input.applyLink ? { applyLink: input.applyLink } : {}),
        creditsUsed,
      };
    }
  }

  // Provider 2: posting (deterministic extraction)
  const postingEmails = [...new Set(input.postingText.match(EMAIL_RE) ?? [])];
  if (postingEmails.length > 0) {
    const built = (
      await Promise.all(postingEmails.map((email) => buildCandidate({ email }, "posting")))
    ).filter((c): c is ContactCandidate => c !== null);
    if (built.length > 0) {
      built.sort((a, b) => b.rankScore - a.rankScore);
      return {
        status: "found",
        providerUsed: "posting",
        best: built[0]!,
        candidates: built,
        ...(input.applyLink ? { applyLink: input.applyLink } : {}),
        creditsUsed,
      };
    }
  }

  // Provider 3: company_page
  if (input.companyPageText) {
    const pageEmails = [...new Set(input.companyPageText.match(EMAIL_RE) ?? [])];
    const built = (
      await Promise.all(pageEmails.map((email) => buildCandidate({ email }, "company_page")))
    ).filter((c): c is ContactCandidate => c !== null);
    if (built.length > 0) {
      built.sort((a, b) => b.rankScore - a.rankScore);
      return {
        status: "found",
        providerUsed: "company_page",
        best: built[0]!,
        candidates: built,
        ...(input.applyLink ? { applyLink: input.applyLink } : {}),
        creditsUsed,
      };
    }
  }

  // Provider 4: finder_api (disabled unless explicitly clicked + key present)
  if (input.allowFinderApi && input.finderApiKey && input.companyDomain && input.finderApiFetch) {
    const found = await Sentry.startSpan(
      { name: "sendoff.contact_finder_api", op: "contact.finder_api" },
      async () => input.finderApiFetch!(input.companyDomain!, input.finderApiKey!),
    );
    creditsUsed += found.length;
    const built = (
      await Promise.all(found.map((entry) => buildCandidate(entry, "finder_api")))
    ).filter((c): c is ContactCandidate => c !== null);
    if (built.length > 0) {
      built.sort((a, b) => b.rankScore - a.rankScore);
      return {
        status: "found",
        providerUsed: "finder_api",
        best: built[0]!,
        candidates: built,
        ...(input.applyLink ? { applyLink: input.applyLink } : {}),
        creditsUsed,
      };
    }
  }

  // Provider 5: role_mailbox (disabled by default; never guess unlisted emails unless explicitly requested)
  if (input.allowGuessedMailbox && input.companyDomain) {
    const guesses = [
      ...guessCompanyEmails(input.companyDomain),
      { email: `talent@${input.companyDomain.replace(/^www\./, "").toLowerCase()}`, source: "guessed" as const },
    ];
    const built = (
      await Promise.all(guesses.map((g) => buildCandidate({ email: g.email }, "role_mailbox")))
    ).filter((c): c is ContactCandidate => c !== null);
    if (built.length > 0) {
      return {
        status: "found",
        providerUsed: "role_mailbox",
        best: built[0]!,
        candidates: built,
        ...(input.applyLink ? { applyLink: input.applyLink } : {}),
        creditsUsed,
      };
    }
  }

  reportAgentIssue({
    code: "contact.empty",
    level: "error",
    message: "No reachable verified contact found",
    context: { company: input.company, companyDomain: input.companyDomain },
  });

  return {
    status: "no_contact_found",
    providerUsed: null,
    best: null,
    candidates: [],
    ...(input.applyLink ? { applyLink: input.applyLink } : {}),
    creditsUsed,
  };
}
