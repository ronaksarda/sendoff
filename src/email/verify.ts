import { Resolver, resolveMx } from "node:dns/promises";
import { reportAgentIssue, Sentry } from "../sentry.js";
import type { Contact } from "../types.js";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function checkEmailSyntax(email: string): boolean {
  return EMAIL_RE.test(email.trim());
}

/**
 * Checks email syntax and domain MX record.
 * MX only proves the domain accepts mail, never that the mailbox exists.
 */
export async function verifyEmailMx(email: string): Promise<{
  syntaxOk: boolean;
  mxOk: boolean | null;
  note: string;
}> {
  const clean = email.trim().toLowerCase();
  const syntaxOk = checkEmailSyntax(clean);
  const domain = clean.split("@")[1] ?? "invalid";

  return Sentry.startSpan(
    {
      name: "sendoff.email_verify",
      op: "email.verify",
      attributes: {
        "email.domain": domain,
        "email.syntax_ok": syntaxOk,
      },
    },
    async () => {
      if (!syntaxOk) {
        reportAgentIssue({
          code: "email.invalid_syntax",
          level: "warning",
          message: "Email verification failed: invalid syntax",
          context: { domain },
        });
        return {
          syntaxOk: false,
          mxOk: false,
          note: "Invalid email syntax.",
        };
      }
      try {
        let records;
        try {
          records = await resolveMx(domain);
        } catch {
          const resolver = new Resolver();
          resolver.setServers(["8.8.8.8", "1.1.1.1"]);
          records = await resolver.resolveMx(domain);
        }
        const mxOk = records.length > 0;
        if (!mxOk) {
          reportAgentIssue({
            code: "email.no_mx",
            level: "warning",
            message: "Email verification failed: no MX records",
            context: { domain },
          });
        }
        return {
          syntaxOk: true,
          mxOk,
          note: mxOk
            ? "Syntax valid and domain MX accepts mail. MX does not prove mailbox exists."
            : "No MX records found for domain.",
        };
      } catch {
        reportAgentIssue({
          code: "email.mx_lookup_failed",
          level: "warning",
          message: "Email verification failed: MX lookup failed",
          context: { domain },
        });
        return {
          syntaxOk: true,
          mxOk: false,
          note: "DNS MX lookup failed or domain has no mail exchanger.",
        };
      }
    },
  );
}

/**
 * Generates pattern-based contact guesses labeled source: "guessed".
 */
export function guessCompanyEmails(
  domain: string,
): Array<{ email: string; source: Contact["source"] }> {
  const clean = domain.replace(/^www\./, "").toLowerCase();
  return [
    { email: `careers@${clean}`, source: "guessed" },
    { email: `jobs@${clean}`, source: "guessed" },
    { email: `recruiting@${clean}`, source: "guessed" },
  ];
}
