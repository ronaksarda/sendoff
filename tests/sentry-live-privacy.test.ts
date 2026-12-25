import http from "node:http";
import * as Sentry from "@sentry/node";
import { expect, it } from "vitest";
import { buildSentryOptions } from "../src/sentry.js";

it("live mode keeps the text of page addresses and headers out of Sentry", async () => {
  // Joined here, because Sentry also sends the source lines around an error.
  const address = ["jobs", "acme.test"].join("%40");
  const seen: string[] = [];
  Sentry.init({
    ...buildSentryOptions("live", "https://key@o1.ingest.sentry.io/1", "test"),
    transport: () => ({ send: async (envelope) => (seen.push(JSON.stringify(envelope)), {}), flush: async () => true }),
  });
  const server = http.createServer((_req, res) => {
    Sentry.captureException(new Error("probe"));
    res.writeHead(303, { Location: `/?msg=Sent+to+${address}` });
    res.end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const at = server.address();
  const base = `http://127.0.0.1:${typeof at === "object" && at ? at.port : 0}`;
  await fetch(`${base}/?tab=queue&msg=Sent+to+${address}`, { redirect: "manual", headers: { referer: `${base}/?msg=${address}` } });
  await Sentry.flush(2000);
  server.close();
  // Both the page request and the error arrived, so the check below looks at real data.
  expect(seen.join()).toContain("probe");
  expect(seen.join()).toContain("http.server");
  expect(seen.join()).not.toMatch(/jobs(?:%40|@)acme/);
});
