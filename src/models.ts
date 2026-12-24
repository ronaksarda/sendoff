import { createGoogleGenerativeAI, google } from "@ai-sdk/google";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModel } from "ai";

export type ModelProvider = "gemini" | "ollama";

export interface ModelSpec {
  provider: ModelProvider;
  modelId: string;
  model: LanguageModel;
}

/**
 * A fetch that stops waiting. "fetch failed" with a cause is the error that the AI SDK repeats.
 * It reads the whole body, so it does not fit streaming.
 */
export function fetchWithTimeout(ms: number, base: typeof fetch = fetch): typeof fetch {
  return async (input, init) => {
    const timeout = AbortSignal.timeout(ms);
    try {
      const res = await base(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout });
      return new Response(await res.arrayBuffer(), { status: res.status, statusText: res.statusText, headers: res.headers });
    } catch (err) {
      if (timeout.aborted) throw new TypeError("fetch failed", { cause: err });
      throw err;
    }
  };
}

/**
 * Creates a Vercel AI SDK LanguageModel for Gemini or local Ollama.
 */
export function getModel(
  provider: ModelProvider,
  modelId?: string,
  timeoutMs?: number,
): ModelSpec {
  if (provider === "gemini") {
    const resolved =
      modelId ?? process.env.GEMINI_MODEL ?? "gemini-3.5-flash-lite";
    return {
      provider,
      modelId: resolved,
      model: (timeoutMs ? createGoogleGenerativeAI({ fetch: fetchWithTimeout(timeoutMs) }) : google)(resolved),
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
