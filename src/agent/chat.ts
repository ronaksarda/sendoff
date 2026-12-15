import { generateText } from "ai";
import type { LearnedRule } from "./selfImprove.js";
import type { UserPreferences } from "../matching/preferences.js";
import type { ModelSpec } from "../models.js";
import { Sentry } from "../sentry.js";
import type { FakePersona } from "../types.js";

export interface ChatMatchSummary {
  company: string;
  title: string;
  score: number;
  hasEmail: boolean;
}

export interface AgentChatInput {
  message: string;
  resume: FakePersona | null;
  prefs: UserPreferences;
  learnedRules: LearnedRule[];
  topMatches: ChatMatchSummary[];
  queueCount: number;
  modelSpec: ModelSpec;
  generateFn?: (opts: { system: string; prompt: string }) => Promise<{ text: string }>;
}

function buildFallbackReply(input: AgentChatInput): string {
  const r = input.resume;
  const resumeLine = r
    ? `Profile: ${r.name} (${r.school}, ${r.email}). Top bullets: ${Object.values(r.snippets).flat().slice(0, 3).join(" | ")}`
    : "No resume saved yet (open Setup to add your resume).";
  const prefLine = `Preferences: ${input.prefs.workMode}, countries [${input.prefs.allowedCountries.join(", ")}], stack [${input.prefs.stackNiceToHave.join(", ")}].`;
  const matchLine =
    input.topMatches.length > 0
      ? `Top matches (${input.topMatches.length}): ${input.topMatches
          .slice(0, 5)
          .map((m) => `${m.company} — ${m.title} (${m.score}%, ${m.hasEmail ? "email found" : "ATS only"})`)
          .join("; ")}.`
      : "No matching roles right now.";
  const rulesLine = `Gen ${input.learnedRules.length + 1} (${input.learnedRules.length} learned rules, ${input.queueCount} pending in queue).`;
  return `${resumeLine}\n\n${prefLine}\n\n${matchLine}\n\n${rulesLine}`;
}

/**
 * Conversational assistant grounded in the user's resume, preferences, matches, and learned rules.
 */
export async function handleAgentChat(input: AgentChatInput): Promise<string> {
  const resumeText = input.resume
    ? `Name: ${input.resume.name}\nEmail: ${input.resume.email}\nSchool: ${input.resume.school}\nBullets:\n${Object.values(input.resume.snippets).flat().map((b) => `- ${b}`).join("\n")}`
    : "No resume saved yet.";

  const system = [
    "You are Sendoff, a concise, honest internship-application assistant.",
    "Answer ONLY using the grounded user profile, preferences, matches, and learned rules below. Never invent facts or claim emails were sent without approval.",
    `\nUSER RESUME:\n${resumeText}`,
    `\nPREFERENCES:\nworkMode=${input.prefs.workMode}, countries=${input.prefs.allowedCountries.join(",")}, want=${input.prefs.stackNiceToHave.join(",")}, exclude=${input.prefs.rolesExclude.join(",")}`,
    `\nTOP MATCHES:\n${input.topMatches.slice(0, 8).map((m) => `- ${m.company} | ${m.title} | ${m.score}% | ${m.hasEmail ? "has_email" : "ats_only"}`).join("\n")}`,
    `\nLEARNED RULES (Gen ${input.learnedRules.length + 1}):\n${input.learnedRules.map((r) => `- [${r.signal}] ${r.ruleText}`).join("\n") || "none"}`,
    `\nQUEUE: ${input.queueCount} pending drafts.`,
  ].join("\n");

  return Sentry.startSpan(
    {
      name: "sendoff.chat",
      op: "gen_ai.chat",
      attributes: {
        "chat.has_resume": Boolean(input.resume),
        "chat.generation": input.learnedRules.length + 1,
        "chat.matches_count": input.topMatches.length,
      },
    },
    async () => {
      try {
        if (input.generateFn) {
          const out = await input.generateFn({ system, prompt: input.message });
          return out.text.trim() || buildFallbackReply(input);
        }
        if (!process.env.GOOGLE_GENERATIVE_AI_API_KEY) {
          return buildFallbackReply(input);
        }
        const out = await generateText({
          model: input.modelSpec.model,
          system,
          prompt: input.message,
        });
        return out.text.trim() || buildFallbackReply(input);
      } catch {
        return buildFallbackReply(input);
      }
    },
  );
}
