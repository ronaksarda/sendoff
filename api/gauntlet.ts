import type { IncomingMessage, ServerResponse } from "node:http";
import { runGauntlet } from "../src/gauntlet.js";
import { initSentry, Sentry } from "../src/sentry.js";

initSentry("benchmark");

// ponytail: in-memory per-IP window guards free-tier 15 RPM quota on serverless warm instances;
// upgrade to Upstash/Vercel KV only if traffic scales across many regions.
const WINDOW_MS = 60_000;
const MAX_REQUESTS = 10;
const hits = new Map<string, number[]>();

function isRateLimited(ip: string, now = Date.now()): boolean {
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= MAX_REQUESTS) {
    hits.set(ip, recent);
    return true;
  }
  recent.push(now);
  hits.set(ip, recent);
  return false;
}

export default async function handler(
  req: IncomingMessage & { body?: { presetId?: string; customText?: string; companyName?: string } },
  res: ServerResponse,
): Promise<void> {
  if (req.method !== "POST") {
    res.statusCode = 405;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ error: "Method not allowed" }));
    return;
  }

  const forwarded = req.headers?.["x-forwarded-for"];
  const ip =
    (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(",")[0]?.trim() ||
    req.socket?.remoteAddress ||
    "local";
  if (isRateLimited(ip)) {
    res.statusCode = 429;
    res.setHeader("Retry-After", "10");
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        error: "Rate limit reached (10 checks/min). Retry in a few seconds.",
      }),
    );
    return;
  }

  const body = req.body ?? {};
  const result = await runGauntlet({
    ...(typeof body.presetId === "string" ? { presetId: body.presetId } : {}),
    ...(typeof body.customText === "string" ? { customText: body.customText } : {}),
    ...(typeof body.companyName === "string" ? { companyName: body.companyName } : {}),
  });
  await Sentry.flush(2000);

  res.statusCode = result.status;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(result.body));
}
