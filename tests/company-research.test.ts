import { describe, expect, it } from "vitest";
import { researchCompany } from "../src/sources/companyResearch.js";

describe("researchCompany", () => {
  it("skips ATS hosts, extracts domain from posting text, and parses people + product details", async () => {
    const fetchedUrls: string[] = [];
    const mockFetch = async (url: string): Promise<string | null> => {
      fetchedUrls.push(url);
      if (url === "https://acmeai.dev/") {
        return `<html><body>
          <h1>AcmeAI — Real-time vector indexing for Postgres</h1>
          <p>We build sub-10ms hybrid BM25 + HNSW search pipelines for developer teams.</p>
          <p>Founded by Maya Patel, Founder &amp; CEO and Leo Kim, Head of Engineering.</p>
        </body></html>`;
      }
      if (url === "https://acmeai.dev/about") {
        return `<html><body>
          <p>Contact our team at maya@acmeai.dev for engineering internships.</p>
        </body></html>`;
      }
      return null;
    };

    const res = await researchCompany({
      company: "AcmeAI",
      postingUrl: "https://news.ycombinator.com/item?id=12345",
      postingText: "AcmeAI is hiring SWE interns! See https://acmeai.dev/careers",
      fetchFn: mockFetch,
    });

    expect(res.companyDomain).toBe("acmeai.dev");
    expect(fetchedUrls.some((u) => u.includes("news.ycombinator.com"))).toBe(false);
    expect(res.emails).toContain("maya@acmeai.dev");
    expect(res.people.some((p) => p.name === "Maya Patel" && p.title.includes("Founder"))).toBe(true);
    expect(res.productDetails.length).toBeGreaterThan(0);
    expect(res.summaryText).toContain("hybrid BM25 + HNSW");
  });

  it("uses postingUrl directly when it is the company's own domain", async () => {
    const mockFetch = async (url: string): Promise<string | null> => {
      if (url === "https://vectordb.io/") {
        return `<html><body><p>VectorDB builds distributed Rust storage engines with zero-copy Arrow IPC.</p></body></html>`;
      }
      return null;
    };

    const res = await researchCompany({
      company: "VectorDB",
      postingUrl: "https://vectordb.io/jobs/intern",
      postingText: "SWE Intern in Remote.",
      fetchFn: mockFetch,
    });

    expect(res.companyDomain).toBe("vectordb.io");
    expect(res.summaryText).toContain("distributed Rust storage engines");
  });
});
