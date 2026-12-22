import { reportAgentIssue, Sentry } from "../sentry.js";
import type { Mode } from "../types.js";

export interface ApprovedLiveEmail {
  id: number;
  to: string;
  subject: string;
  body: string;
  approvalToken: string;
}

export interface GmailSendOptions {
  mode: Mode;
  dryRun: boolean;
  dailyCap: number;
  sendsToday: number;
  clientId?: string;
  clientSecret?: string;
  refreshToken?: string;
}

export const GMAIL_SEND_SCOPE = "https://www.googleapis.com/auth/gmail.send";

async function getAccessToken(opts: GmailSendOptions): Promise<string> {
  if (!opts.clientId || !opts.clientSecret || !opts.refreshToken) {
    throw new Error(
      "Missing Gmail OAuth credentials (GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN).",
    );
  }
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: opts.clientId,
      client_secret: opts.clientSecret,
      refresh_token: opts.refreshToken,
      grant_type: "refresh_token",
    }),
  });
  if (!res.ok) {
    throw new Error(`Gmail OAuth token refresh failed (${res.status}).`);
  }
  const data = (await res.json()) as { access_token: string };
  return data.access_token;
}

export function encodeRfc2822(to: string, subject: string, body: string): string {
  // A line break in a header would let the text add its own headers, such as Bcc.
  const oneLine = (value: string) => value.replace(/[\r\n]+/g, " ").trim();
  const cleanSubject = oneLine(subject);
  const raw = [
    `To: ${oneLine(to)}`,
    `Subject: ${/^[\x20-\x7e]*$/.test(cleanSubject) ? cleanSubject : `=?UTF-8?B?${Buffer.from(cleanSubject, "utf8").toString("base64")}?=`}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "",
    body,
  ].join("\r\n");
  return Buffer.from(raw, "utf8").toString("base64url");
}

/**
 * Sends an email ONLY if it has a valid approvalToken from the local approval page,
 * mode is live, and daily send cap has not been reached.
 */
export async function sendGmailApproved(
  approved: ApprovedLiveEmail,
  opts: GmailSendOptions,
): Promise<{ dryRun: boolean; messageId: string }> {
  if (opts.mode !== "live") {
    throw new Error("Gmail mailer cannot run in benchmark mode.");
  }
  if (!approved || !approved.approvalToken || approved.approvalToken.length < 3) {
    throw new Error("Send refused: email lacks approval from the approval page.");
  }
  if (opts.sendsToday >= opts.dailyCap) {
    reportAgentIssue({
      code: "send.daily_cap",
      level: "error",
      message: "Daily live send cap reached",
      context: { sendsToday: opts.sendsToday, dailyCap: opts.dailyCap },
    });
    throw new Error(`Daily live send cap (${opts.dailyCap}) reached.`);
  }

  return Sentry.startSpan(
    { name: "sendoff.mailer", op: "email.gmail" },
    async () => {
      if (opts.dryRun) {
        return { dryRun: true, messageId: `dry_run_${approved.id}_${Date.now()}` };
      }

      const token = await getAccessToken(opts);
      const raw = encodeRfc2822(approved.to, approved.subject, approved.body);
      const res = await fetch(
        "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ raw }),
        },
      );
      if (!res.ok) {
        const text = await res.text();
        throw new Error(`Gmail send failed (${res.status}): ${text}`);
      }
      const data = (await res.json()) as { id: string };
      return { dryRun: false, messageId: data.id };
    },
  );
}
