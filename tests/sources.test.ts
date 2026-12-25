import { describe, expect, it } from "vitest";
import {
  collectAtsPostings,
  fetchGreenhouseBoard,
  fetchLeverBoard,
} from "../src/sources/ats.js";
import { collectGithubInternships } from "../src/sources/githubInternships.js";

describe("ATS and GitHub internship sources", () => {
  it("parses Greenhouse jobs and keeps only SWE internship roles", async () => {
    const mockFetch = async () =>
      JSON.stringify({
        jobs: [
          {
            id: 101,
            title: "Software Engineer Intern",
            absolute_url: "https://boards.greenhouse.io/acme/jobs/101",
            location: { name: "Remote" },
            content: "<p>Build TypeScript services.</p>",
          },
          {
            id: 102,
            title: "Account Executive",
            absolute_url: "https://boards.greenhouse.io/acme/jobs/102",
            location: { name: "NYC" },
            content: "<p>Sales role.</p>",
          },
          { id: 103, title: "Software Engineering Internships 2027", absolute_url: "https://boards.greenhouse.io/acme/jobs/103" },
          { id: 104, title: "Internal Tools Engineer", absolute_url: "https://boards.greenhouse.io/acme/jobs/104" },
        ],
      });

    const jobs = await fetchGreenhouseBoard("acme", mockFetch);
    expect(jobs.map((j) => j.id)).toEqual(["gh_acme_101", "gh_acme_103"]);
    expect(jobs[0]?.source).toBe("greenhouse");
    expect(jobs[0]?.title).toBe("Software Engineer Intern");
  });

  it("parses Lever postings and keeps only SWE internship roles", async () => {
    const mockFetch = async () =>
      JSON.stringify([
        {
          id: "lv1",
          text: "Backend Engineering Intern (Summer 2026)",
          hostedUrl: "https://jobs.lever.co/beta/lv1",
          descriptionPlain: "Distributed systems in Go.",
          categories: { location: "San Francisco" },
        },
        {
          id: "lv2",
          text: "Staff Security Engineer",
          hostedUrl: "https://jobs.lever.co/beta/lv2",
          descriptionPlain: "Full time.",
        },
      ]);

    const jobs = await fetchLeverBoard("beta", mockFetch);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.source).toBe("lever");
  });

  it("collects active GitHub internship listings and dedupes URLs", async () => {
    const mockFetch = async () =>
      JSON.stringify([
        {
          id: "1",
          company_name: "Stripe",
          title: "SWE Intern",
          url: "https://stripe.com/jobs/1",
          locations: ["Remote"],
          active: true,
          is_visible: true,
        },
        {
          id: "2",
          company_name: "Stripe",
          title: "SWE Intern",
          url: "https://stripe.com/jobs/1",
          active: true,
          is_visible: true,
        },
        {
          id: "3",
          company_name: "ClosedCo",
          title: "SWE Intern",
          url: "https://closed.test/1",
          active: false,
          is_visible: true,
        },
      ]);

    const res = await collectGithubInternships(10, mockFetch, ["https://example.test/listings.json"]);
    expect(res).toHaveLength(1);
    expect(res[0]?.company).toBe("Stripe");
  });

  it("aggregates Greenhouse and Lever boards via collectAtsPostings", async () => {
    const mockFetch = async (url: string) => {
      if (url.includes("greenhouse")) {
        return JSON.stringify({
          jobs: [{ id: 1, title: "SWE Intern", absolute_url: "https://gh.test/1" }],
        });
      }
      return JSON.stringify([
        { id: "2", text: "Platform Intern", hostedUrl: "https://lv.test/2" },
      ]);
    };
    const res = await collectAtsPostings({ greenhouse: ["a"], lever: ["b"] }, 10, mockFetch);
    expect(res).toHaveLength(2);
  });
});
