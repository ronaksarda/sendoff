import "dotenv/config";

interface SentryIssue {
  id: string;
  shortId: string;
  title: string;
  level: string;
  status: string;
  count: string;
  lastSeen: string;
}

interface SentryOrgResponse {
  links?: {
    regionUrl?: string;
  };
}

interface SentrySpanRow {
  id?: string;
  trace?: string;
  timestamp?: string;
  "span.op"?: string;
  "span.description"?: string;
  "gen_ai.conversation.id"?: string | null;
  "project.name"?: string;
}

interface SentryEventsResponse {
  data?: SentrySpanRow[];
}

const CODE_PREFIX_PATTERN = /^\[[a-z0-9_.-]+\]\s/i;
const DEFAULT_SENTRY_API = "https://sentry.io";

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

async function fetchJson<T>(url: string, token: string): Promise<{ status: number; data: T }> {
  const response = await fetch(url, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
    },
  });

  if (!response.ok) {
    throw new Error(`Sentry GET failed (HTTP ${response.status}) for ${new URL(url).pathname}`);
  }

  const data = (await response.json()) as T;
  return { status: response.status, data };
}

async function resolveRegionUrl(org: string, token: string): Promise<string> {
  const url = `${DEFAULT_SENTRY_API}/api/0/organizations/${encodeURIComponent(org)}/`;
  const { data } = await fetchJson<SentryOrgResponse>(url, token);
  const regionUrl = data.links?.regionUrl?.trim();
  return regionUrl && regionUrl.startsWith("https://") ? regionUrl : DEFAULT_SENTRY_API;
}

async function main(): Promise<void> {
  const token = requireEnv("SENTRY_AUTH_TOKEN");
  const org = requireEnv("SENTRY_ORG");
  const project = requireEnv("SENTRY_PROJECT");

  const regionUrl = await resolveRegionUrl(org, token);

  const issuesUrl = `${regionUrl}/api/0/projects/${encodeURIComponent(org)}/${encodeURIComponent(project)}/issues/?query=is:unresolved&limit=100`;
  const issuesResult = await fetchJson<SentryIssue[]>(issuesUrl, token);
  const issues = issuesResult.data;

  const genericIssues = issues.filter((issue) => issue.title.trim() === "reportAgentIssue");
  const cleanCodeIssues = issues.filter((issue) => CODE_PREFIX_PATTERN.test(issue.title.trim()));
  const otherIssues = issues.filter(
    (issue) =>
      issue.title.trim() !== "reportAgentIssue" && !CODE_PREFIX_PATTERN.test(issue.title.trim()),
  );

  const spanQuery = `span.op:gen_ai.generate_content project:${project}`;
  const spanParams = new URLSearchParams();
  spanParams.set("dataset", "spans");
  for (const field of [
    "span.op",
    "span.description",
    "gen_ai.conversation.id",
    "trace",
    "timestamp",
    "project.name",
  ]) {
    spanParams.append("field", field);
  }
  spanParams.set("query", spanQuery);
  spanParams.set("sort", "-timestamp");
  spanParams.set("per_page", "20");
  spanParams.set("statsPeriod", "14d");

  const spansUrl = `${regionUrl}/api/0/organizations/${encodeURIComponent(org)}/events/?${spanParams.toString()}`;
  const spansResult = await fetchJson<SentryEventsResponse>(spansUrl, token);
  const spans = Array.isArray(spansResult.data.data) ? spansResult.data.data : [];

  const spansWithConversationId = spans.filter((span) => {
    const conversationId = span["gen_ai.conversation.id"];
    return typeof conversationId === "string" && conversationId.trim().length > 0;
  });
  const missingConversationId = spans.length - spansWithConversationId.length;

  console.log(`Sentry Health Check (${org}/${project} @ ${new URL(regionUrl).host})`);
  console.log(`- Unresolved issues: ${issues.length} (HTTP ${issuesResult.status})`);
  console.log(`- Generic "reportAgentIssue" titles: ${genericIssues.length}`);
  console.log(`- Active [code] issues: ${cleanCodeIssues.length}`);
  if (otherIssues.length > 0) {
    console.log(`- Other unresolved issues: ${otherIssues.length}`);
  }
  for (const issue of issues) {
    console.log(`  - ${issue.shortId} (${issue.id}) [${issue.level}] x${issue.count}: ${issue.title}`);
  }

  console.log(
    `- Latest gen_ai.generate_content spans (14d): ${spans.length} checked, ${spansWithConversationId.length} with gen_ai.conversation.id, ${missingConversationId} missing (HTTP ${spansResult.status})`,
  );
  if (spans.length > 0) {
    const latest = spans[0];
    if (latest) {
      console.log(
        `  - Latest span: ${latest.timestamp ?? "unknown"} trace=${latest.trace ?? "none"} conversation_id=${latest["gen_ai.conversation.id"] ?? "MISSING"}`,
      );
    }
  }

  const failures: string[] = [];
  if (genericIssues.length > 0) {
    failures.push(`Found ${genericIssues.length} unresolved generic "reportAgentIssue" issue(s).`);
  }
  if (spans.length > 0 && missingConversationId > 0) {
    failures.push(
      `Found ${missingConversationId}/${spans.length} recent gen_ai.generate_content span(s) missing gen_ai.conversation.id.`,
    );
  }

  if (failures.length > 0) {
    for (const failure of failures) {
      console.error(`FAIL: ${failure}`);
    }
    process.exit(1);
  }

  console.log("PASS: Sentry health checks passed.");
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`ERROR: ${message}`);
  process.exit(1);
});
