import { afterEach, describe, expect, it, vi } from "vitest";
import { collectHnPostings, hnTitle as titleOf, readInternships } from "../src/sources/hn.js";

const hnTitle = async (post: string) => titleOf(post, (await readInternships([post], null))[0]!);

describe("Hacker News titles", () => {
  it("does not read 'internal' as an internship", async () => {
    expect(await hnTitle("Birch Cable | Software Engineer (~3 YOE) | Bergen | Full-time ¶ Build internal BI tools.")).toBe("Software Engineer (~3 YOE)");
    expect(await hnTitle("Delta Desk | Applied AI Engineer | REMOTE ¶ Build our internal agents for international clients.")).toBe("Applied AI Engineer");
    expect(await hnTitle("Harbor Loop | Internal Tools Engineer | Oslo ¶ Full-time.")).toBe("Internal Tools Engineer");
  });

  it("does not read past internships as an offer", async () => {
    expect(await hnTitle("Marble Ledger | Software Engineer | Oslo ¶ Equivalent proof of work (internships, open source).")).toBe("Software Engineer");
  });

  it("finds real internships in the header or the text", async () => {
    expect(await hnTitle("Foxglove | Software Engineer Intern | Lisbon | INTERNS")).toBe("Software Engineer Intern");
    expect(await hnTitle("Kestrel | Blockchain Security Engineer | Full-time | INTERNS , REMOTE")).toBe("Blockchain Security Engineer Intern");
    expect(await hnTitle("Orchard | Oslo, Cork | Full-Stack Engineering https://x.test/hn ¶ Summer internships and student positions are also available.")).toBe("Full-Stack Engineering Intern");
  });
});

describe("Hacker News collector", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("skips replies, keeps full links and puts internships first", async () => {
    const reply = { objectID: "3", parent_id: 2, comment_text: "doesn't look like an engineer intern post" };
    const job = { objectID: "2", parent_id: 1, comment_text: "Acme | Engineer | NYC<p>We build internal tools." };
    const intern = {
      objectID: "4",
      parent_id: 1,
      comment_text: 'Beta | Software Engineer Intern | REMOTE | <a href="https:&#x2F;&#x2F;beta.test&#x2F;careers&#x2F;intern" rel="nofollow">https:&#x2F;&#x2F;beta.test&#x2F;car...</a><p>jobs@beta.test',
    };
    vi.stubGlobal("fetch", vi.fn(async (url: string) => ({
      ok: true,
      json: async () => ({ hits: String(url).includes("tags=story") ? [{ objectID: "1", title: "Ask HN: Who is hiring?" }] : [reply, job, intern] }),
    })));
    const postings = await collectHnPostings(1);
    expect(postings).toHaveLength(1);
    expect(postings[0]).toMatchObject({ company: "Beta", title: "Software Engineer Intern", url: "https://beta.test/careers/intern", extractedEmails: ["jobs@beta.test"] });
  });
});
