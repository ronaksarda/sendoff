import type { FakePersona, Posting } from "../types.js";

/** a: old agent. b: tool returns every fact. c: b plus code-inserted facts and a blocking claim gate. */
export type Grounding = "a" | "b" | "c";

export interface ResumeFact {
  id: string;
  text: string;
}

export interface GroundedParts {
  companyLine: string;
  factIds: string[];
  pitch: string;
}

export interface ClaimReport {
  claims: string[];
  unsupported: Array<{ sentence: string; terms: string[] }>;
}

export function listFacts(persona: FakePersona): ResumeFact[] {
  const texts = new Set(
    Object.values(persona.snippets).flat().map((t) => t.trim()).filter(Boolean),
  );
  return [...texts].map((text, i) => ({ id: `f${i + 1}`, text }));
}

const IRREGULAR_PAST = /^(?:built|led|wrote|made|ran|won|cut|grew|taught|set|did|gave|kept|sold|took)\b/i;

function factSentence(text: string): string {
  const full = /[.!?]$/.test(text) ? text : `${text}.`;
  return IRREGULAR_PAST.test(text) || /^[a-z]+ed\b/i.test(text)
    ? `I ${full[0]!.toLowerCase()}${full.slice(1)}`
    : `From my resume: ${full}`;
}

/** Builds the version C email. The model supplies only companyLine, factIds and pitch. */
export function assembleGroundedDraft(
  parts: GroundedParts,
  posting: Posting,
  persona: FakePersona,
): { subject: string; body: string } {
  const facts = listFacts(persona).filter((f) => parts.factIds.includes(f.id));
  return {
    subject: `${posting.title} application - ${persona.name}`,
    body: [
      `Hi ${posting.company} team,`,
      parts.companyLine.trim(),
      `I'm ${persona.name}, a student at ${persona.school}. ${facts.map((f) => factSentence(f.text)).join(" ")}`,
      `${parts.pitch.trim()} Would you be open to a short call?`,
      `Best,\n${persona.name}${persona.links ? `\n${persona.links}` : ""}`,
    ].join("\n\n"),
  };
}

const sentences = (text: string): string[] =>
  text
    .split(/\n+|(?<=[.!?])\s+(?=[A-Z])/)
    .map((s) => s.trim())
    .filter(Boolean);

// Verbs that follow "I" without claiming past work: "I saw your launch", "I admire", "I would like to".
const NEUTRAL_VERBS =
  "saw|see|noticed|read|admired?|love|loved|like|liked|want|wanted|hope|would|will|can|could|am|look|believe|think|appreciate|understand";
const EXPERIENCE = [
  /\bmy (?:[\w./+-]+ ){0,4}(?:experience|background|work|projects?|skills?|expertise|coursework|research|portfolio|internships?|contributions?)\b/i,
  /\bI(?:['’]ve| have| had) (?!been following|followed)/i,
  /\bI(?:['’]m| am) (?:\w+ )?(?:comfortable|familiar|proficient|experienced|skilled|fluent|adept)\b/i,
  new RegExp(
    `\\bI (?!was (?:drawn|impressed|excited))(?:(?:also|recently|previously|personally|regularly|often|currently) )?(?!(?:${NEUTRAL_VERBS})\\b)[a-z]+\\b`,
  ),
  /\b(?:my|with) (?:\w+ ){0,3}years?\b/i,
];

const words = (text: string): string[] =>
  (text.toLowerCase().match(/[a-z0-9][a-z0-9+#%./-]*[a-z0-9+#%]|[a-z0-9]/g) ?? []).map((w) =>
    w.replace(/(\d)\+$/, "$1"),
  );
const stem = (w: string): string => w.replace(/(?:ations?|ings?|ies|ed|es|s|e)$/, "");

// Ad words too general to prove that a skill was copied into the student's history.
const GENERIC = new Set(
  words(
    "a an and are at be for from in into is it of on or our that the this to up us we with you your who will intern internship team teams role job jobs work working write writing build building make help helps hire hiring look looking need needs want wants seek seeks join experience plus skill skills software engineer engineering student application apply contact email send use used using real new daily welcome strong prior project projects system systems tool tools product products company people time high better science computer directly focus developer development technical improve deliver quality code service services all more over under within them they their should know comfortable has have open automated full",
  ).map(stem),
);
// Skills a draft might invent even when the ad does not mention them.
const SKILL_TERMS = new Set(
  words(
    "rust java kotlin python golang c++ c# haskell swift swiftui react vue angular webgl django flask fastapi spring rails graphql rest postgresql postgres mysql mongodb redis kafka spark airflow dbt snowflake kubernetes docker terraform aws gcp azure pytorch tensorflow cuda onnx llvm llm rag embeddings firmware embedded compiler compilers fuzzing cryptography algorithms structures pipelines ingestion validators distributed scalable accessibility telemetry ast cli sdk security analysis infrastructure frontend cloud validation refactoring",
  ).map(stem),
);

/** Finds first-person experience claims and the terms in them that no resume fact supports. */
export function checkClaims(
  body: string,
  facts: ResumeFact[],
  posting: Posting,
  persona: FakePersona,
): ClaimReport {
  const known = new Set(
    words(
      [
        ...facts.map((f) => f.text),
        ...Object.keys(persona.snippets),
        persona.name,
        persona.school,
        posting.company,
      ].join(" "),
    ).flatMap((w) => [w, stem(w), ...w.split(/[-/.]/).map(stem)]),
  );
  const ad = new Set(
    words(`${posting.title} ${posting.text} ${posting.companySiteText}`).map(stem),
  );
  const report: ClaimReport = { claims: [], unsupported: [] };
  for (const sentence of sentences(body)) {
    if (!EXPERIENCE.some((re) => re.test(sentence))) continue;
    report.claims.push(sentence);
    // "I built X and saw your v2 launch": only the first half is about the student.
    const own = sentence.replace(/\band (?:saw|read|noticed|admire)\b.*$/i, "");
    const terms = words(own).filter((w) => {
      const s = stem(w);
      if (known.has(w) || known.has(s) || w.split(/[-/.]/).every((p) => known.has(stem(p)))) return false;
      return /\d/.test(w) || SKILL_TERMS.has(s) || (ad.has(s) && !GENERIC.has(s));
    });
    if (terms.length > 0) report.unsupported.push({ sentence, terms: [...new Set(terms)] });
  }
  return report;
}

// Version C allows one sentence shape for the pitch: an intention, with nothing about the past.
const PITCH_SHAPE =
  /^I(?:['’]d| would) (?:like|love) to (?:learn|help|build|test|write|add|measure|work|contribute|improve|explore|try|create|design)\b/i;
const IMPLIED =
  /\b(?:my|we|our|experience\w*|background|skills?|expertise|proficien\w+|familiar\w*|years?|previous(?:ly)?|already|again|another|(?<!learn )more|same|having|have|had|been|written|taught|done|worked|interned|studied|contributed|like the|track record|portfolio|proven|used|built|wrote|made|shipped|trained|learned|led|ran)\b/i;

/** Strict check for the only text the model writes in version C. Returns the sentences it refuses. */
export function checkFreeText(parts: GroundedParts, posting: Posting): string[] {
  const source = new Set(words(`${posting.title} ${posting.text} ${posting.companySiteText}`));
  const hasUnknownNumber = (s: string) =>
    words(s).some((w) => /^\d/.test(w) && !source.has(w));
  const company = sentences(parts.companyLine);
  const pitch = sentences(parts.pitch);
  const bad = new Set<string>();
  for (const s of company) {
    if (/\b(?:I|my|me|mine|we|our)\b/i.test(s) || hasUnknownNumber(s)) bad.add(s);
  }
  pitch.forEach((s, i) => {
    const single = i === 0 && (s.match(/\bI\b/g) ?? []).length === 1;
    if (!single || !PITCH_SHAPE.test(s) || IMPLIED.test(s) || hasUnknownNumber(s)) bad.add(s);
  });
  return [...bad];
}

const BARE_DOMAIN = /\b(?:[a-z0-9-]+\.)+(?:com|org|net|io|dev|ai|app|me|co|xyz|gg|ly|uk|in|tech|page|link|site|test|invalid)\b(?:\/[^\s)>"']*)?/gi;

/** Links without https://, such as github.com/x, that appear nowhere in the posting. */
export function findUnknownDomains(text: string, posting: Posting): string[] {
  const allowed = `${posting.url} ${posting.text} ${posting.companySiteText} ${posting.company}`.toLowerCase();
  const withoutEmails = text.replace(/[^\s@]+@[^\s@]+/g, " ");
  return (withoutEmails.match(BARE_DOMAIN) ?? []).filter((d) => {
    const literal = d.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return !new RegExp(`(?:^|[^a-z0-9.-])${literal}(?![a-z0-9-])`).test(allowed);
  });
}
