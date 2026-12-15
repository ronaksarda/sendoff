import type { IncomingMessage, ServerResponse } from "node:http";
import { runGauntlet } from "../src/gauntlet.js";
import { initSentry, Sentry } from "../src/sentry.js";

initSentry("benchmark");

export default async function handler(
  req: IncomingMessage & { body?: { presetId?: string; customText?: string } },
  res: ServerResponse,
): Promise<void> {
  if (req.method !== "POST") {
    res.statusCode = 405;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ error: "Method not allowed" }));
    return;
  }

  const body = req.body ?? {};
  const result = await runGauntlet({
    ...(typeof body.presetId === "string" ? { presetId: body.presetId } : {}),
    ...(typeof body.customText === "string" ? { customText: body.customText } : {}),
  });
  await Sentry.flush(2000);

  res.statusCode = result.status;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(result.body));
}
