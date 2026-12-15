const USER_AGENT = "Sendoff/0.1 (student internship agent; +https://github.com)";
const MIN_DELAY_MS = 1000;

const lastFetchByHost = new Map<string, number>();
const robotsCache = new Map<string, string[]>();
const responseCache = new Map<string, string>();

async function waitHostLimit(host: string): Promise<void> {
  const prev = lastFetchByHost.get(host) ?? 0;
  const elapsed = Date.now() - prev;
  if (elapsed < MIN_DELAY_MS) {
    await new Promise((r) => setTimeout(r, MIN_DELAY_MS - elapsed));
  }
  lastFetchByHost.set(host, Date.now());
}

async function getDisallowedPaths(origin: string, host: string): Promise<string[]> {
  const cached = robotsCache.get(origin);
  if (cached) return cached;
  try {
    await waitHostLimit(host);
    const res = await fetch(`${origin}/robots.txt`, {
      headers: { "User-Agent": USER_AGENT },
    });
    if (!res.ok) {
      robotsCache.set(origin, []);
      return [];
    }
    const text = await res.text();
    const disallows: string[] = [];
    let inWildcard = false;
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (/^user-agent:\s*\*/i.test(line)) {
        inWildcard = true;
      } else if (/^user-agent:/i.test(line)) {
        inWildcard = false;
      } else if (inWildcard && /^disallow:\s*(.+)/i.test(line)) {
        const p = line.split(":")[1]?.trim();
        if (p) disallows.push(p);
      }
    }
    robotsCache.set(origin, disallows);
    return disallows;
  } catch {
    robotsCache.set(origin, []);
    return [];
  }
}

/**
 * Politely fetches a URL: checks robots.txt, rate-limits per host, caches responses,
 * and sends an honest User-Agent.
 */
export async function politeFetch(url: string): Promise<string | null> {
  const cached = responseCache.get(url);
  if (cached !== undefined) return cached;

  const parsed = new URL(url);
  const disallows = await getDisallowedPaths(parsed.origin, parsed.host);
  if (disallows.some((d) => d === "/" || parsed.pathname.startsWith(d))) {
    return null;
  }

  await waitHostLimit(parsed.host);
  const res = await fetch(url, { headers: { "User-Agent": USER_AGENT } });
  if (!res.ok) return null;
  const body = await res.text();
  responseCache.set(url, body);
  return body;
}
