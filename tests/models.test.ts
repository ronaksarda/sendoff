import { describe, expect, it } from "vitest";
import { getModel, type ModelSpec } from "../src/models.js";

describe("getModel", () => {
  it("creates a Gemini language model", () => {
    const spec: ModelSpec = getModel("gemini", "gemini-3.5-flash-lite");
    expect(spec.provider).toBe("gemini");
    expect(spec.modelId).toBe("gemini-3.5-flash-lite");
    expect(spec.model).toBeDefined();
  });

  it("creates an Ollama OpenAI-compatible language model", () => {
    const spec: ModelSpec = getModel("ollama", "qwen3.5:4b");
    expect(spec.provider).toBe("ollama");
    expect(spec.modelId).toBe("qwen3.5:4b");
    expect(spec.model).toBeDefined();
  });
});
