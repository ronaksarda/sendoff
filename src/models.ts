import { google } from "@ai-sdk/google";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModel } from "ai";

export type ModelProvider = "gemini" | "ollama";

export interface ModelSpec {
  provider: ModelProvider;
  modelId: string;
  model: LanguageModel;
}

/**
 * Creates a Vercel AI SDK LanguageModel for Gemini or local Ollama.
 */
export function getModel(
  provider: ModelProvider,
  modelId?: string,
): ModelSpec {
  if (provider === "gemini") {
    const resolved =
      modelId ?? process.env.GEMINI_MODEL ?? "gemini-3.5-flash-lite";
    return {
      provider,
      modelId: resolved,
      model: google(resolved),
    };
  }

  const baseURL = process.env.OLLAMA_BASE_URL ?? "http://localhost:11434/v1";
  const resolved = modelId ?? process.env.OLLAMA_MODEL ?? "qwen3.5:4b";
  const ollama = createOpenAICompatible({
    name: "ollama",
    baseURL,
  });
  return {
    provider,
    modelId: resolved,
    model: ollama(resolved),
  };
}
