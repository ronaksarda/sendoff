import { describe, expect, it } from "vitest";
import { readingTime, resumeFromForm } from "../src/approval/server.js";
import type { FakePersona } from "../src/types.js";

const old: FakePersona = { id: "live_user", name: "Alex Rivera", email: "alex@x.test", school: "State", links: "github.com/alex", snippets: { general: ["Built a queue", "Fixed bugs"], backend: ["Built a queue"] } };
const form = (bullets: string) => new URLSearchParams({ name: "Alex R", email: "alex@x.test", school: "State", bullets });

describe("saving the resume on the Setup page", () => {
  it("keeps the links, and the topics when no fact changed", () => {
    expect(resumeFromForm(form("Built a queue\r\nFixed bugs"), old)).toEqual({ ...old, name: "Alex R" });
  });

  it("saves each fact once, also when an older save had doubled them", () => {
    const saved = resumeFromForm(form("Built a queue\nBuilt a queue\n\nShipped an app"), old);
    expect(saved.snippets.general).toEqual(["Built a queue", "Shipped an app"]);
    expect(saved.links).toBe("github.com/alex");
    expect(resumeFromForm(form("One fact"), null)).not.toHaveProperty("links");
  });
});

describe("reading time before Approve", () => {
  const body = Array.from({ length: 100 }, () => "word").join(" ");

  it("marks an approval that is faster than anybody reads", () => {
    expect(readingTime("1000", body, 6_000)).toEqual({ "approval.page_open_ms": 5_000, "approval.words": 100, "approval.faster_than_reading": true });
    expect(readingTime("1000", body, 31_000)["approval.faster_than_reading"]).toBe(false);
  });

  it("says nothing without a usable start time", () => {
    for (const start of [null, "", "x", "99999"]) expect(readingTime(start, body, 6_000)).toEqual({});
  });
});
