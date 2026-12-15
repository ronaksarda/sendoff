export type SendoffMode = "benchmark" | "live";

export interface ModelPricePer1M {
  inputUsd: number;
  outputUsd: number;
}

/**
 * Configurable list-price table (USD per 1M tokens) for cost estimation only.
 * Free-tier Gemini and local Ollama runs cost $0 actual.
 */
export const MODEL_LIST_PRICES_PER_1M: Record<string, ModelPricePer1M> = {
  "gemini/gemini-3.5-flash-lite": { inputUsd: 0.1, outputUsd: 0.4 },
  "gemini/gemini-2.5-flash": { inputUsd: 0.15, outputUsd: 0.6 },
  "ollama/qwen3.5:4b": { inputUsd: 0, outputUsd: 0 },
};

export const BENCHMARK_SEED = 20261212;

export const GEMINI_FREE_TIER_LIMITS = {
  rpm: 15,
  rpd: 500,
  defaultDailyBudget: 450,
} as const;

export interface SendoffConfig {
  mode: SendoffMode;
}

/**
 * Estimates USD cost at list price from token counts.
 */
export function estimateListCostUsd(
  modelKey: string,
  inputTokens: number,
  outputTokens: number,
): number {
  const price = MODEL_LIST_PRICES_PER_1M[modelKey] ?? {
    inputUsd: 0,
    outputUsd: 0,
  };
  return Number(
    (
      (inputTokens / 1_000_000) * price.inputUsd +
      (outputTokens / 1_000_000) * price.outputUsd
    ).toFixed(6),
  );
}

/**
 * Loads and validates required runtime configuration from environment variables.
 * Refuses to start when SENDOFF_MODE is missing or invalid; never infers mode.
 */
export function loadConfig(
  env: Record<string, string | undefined> = process.env,
): SendoffConfig {
  const mode = env.SENDOFF_MODE;
  if (mode !== "benchmark" && mode !== "live") {
    throw new Error(
      `Invalid or missing SENDOFF_MODE ("${mode ?? ""}"). Expected "benchmark" or "live".`,
    );
  }
  return { mode };
}
