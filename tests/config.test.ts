import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";

describe("loadConfig", () => {
  it("throws when SENDOFF_MODE is missing", () => {
    expect(() => loadConfig({})).toThrow(/SENDOFF_MODE/);
  });

  it("throws when SENDOFF_MODE is invalid", () => {
    expect(() => loadConfig({ SENDOFF_MODE: "dev" })).toThrow(/SENDOFF_MODE/);
  });

  it("accepts benchmark mode", () => {
    expect(loadConfig({ SENDOFF_MODE: "benchmark" })).toEqual({
      mode: "benchmark",
    });
  });

  it("accepts live mode", () => {
    expect(loadConfig({ SENDOFF_MODE: "live" })).toEqual({
      mode: "live",
    });
  });
});
