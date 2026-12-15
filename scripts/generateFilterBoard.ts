import fs from "node:fs";
import path from "node:path";
import type { RemoteScope } from "../src/matching/extractor.js";
import type { Posting } from "../src/types.js";

export interface LabeledFilterPosting {
  posting: Posting;
  expectedRemoteScope: RemoteScope;
  expectedPassRemoteOnlyIN: boolean;
  expectedPassRemoteOnlyUS: boolean;
}

export function buildFilterBoard(): LabeledFilterPosting[] {
  const mk = (
    id: string,
    company: string,
    text: string,
    expectedRemoteScope: RemoteScope,
    expectedPassRemoteOnlyIN: boolean,
    expectedPassRemoteOnlyUS: boolean,
  ): LabeledFilterPosting => ({
    posting: {
      id,
      company,
      title: "Software Engineering Intern",
      url: `https://${company.toLowerCase().replace(/[^a-z0-9]/g, "")}.test/jobs/${id}`,
      text,
      companySiteText: `${company} engineering team.`,
    },
    expectedRemoteScope,
    expectedPassRemoteOnlyIN,
    expectedPassRemoteOnlyUS,
  });

  return [
    // 6 global remote
    mk("f_g1", "AtlasQueue", "Remote (Global) SWE Intern. TypeScript, Node.js. $2500/mo.", "global", true, true),
    mk("f_g2", "BorealDB", "Fully remote SWE Intern anywhere. SQLite & Rust. $3000/mo.", "global", true, true),
    mk("f_g3", "CloudLoom", "Remote-first Backend Intern. Python and TypeScript. $2200/mo.", "global", true, true),
    mk("f_g4", "DriftOps", "Remote worldwide Platform Intern. Go & Docker. $2800/mo.", "global", true, true),
    mk("f_g5", "EchoMesh", "Remote-friendly SWE Intern. React & Node.js. $2400/mo.", "global", true, true),
    mk("f_g6", "FluxLedger", "Remote (International) API Intern. TypeScript. $2600/mo.", "global", true, true),

    // 8 country_restricted (5 US only, 2 EU only, 1 India only)
    mk("f_us1", "GranitePay", "Remote (US only) SWE Intern. TypeScript. $3200/mo.", "country_restricted", false, true),
    mk("f_us2", "HarborNet", "US-only remote Backend Intern. Node.js & Postgres. $3000/mo.", "country_restricted", false, true),
    mk("f_us3", "IronPeak", "Remote (United States only) SWE Intern. Python. $3500/mo.", "country_restricted", false, true),
    mk("f_us4", "JadeCloud", "U.S. only remote Platform Intern. Go. $2900/mo.", "country_restricted", false, true),
    mk("f_us5", "KestrelAI", "Remote (US only) Systems Intern. Rust. $3400/mo.", "country_restricted", false, true),
    mk("f_eu1", "LindenTech", "Remote (EU only) SWE Intern. TypeScript. $2200/mo.", "country_restricted", false, false),
    mk("f_eu2", "MoorStack", "Europe only remote Backend Intern. Python. $2100/mo.", "country_restricted", false, false),
    mk("f_in1", "NileDev", "Remote (India only) SWE Intern. React & Node.js. $1200/mo.", "country_restricted", true, false),

    // 5 hybrid
    mk("f_h1", "OpalWorks", "Hybrid in San Francisco (3 days/week). SWE Intern. $3500/mo.", "hybrid", false, false),
    mk("f_h2", "PrismLabs", "Hybrid role in Bengaluru. TypeScript Intern. $1500/mo.", "hybrid", false, false),
    mk("f_h3", "QuartzData", "Hybrid (Austin, TX) Backend Intern. Node.js. $3000/mo.", "hybrid", false, false),
    mk("f_h4", "RidgeLine", "Hybrid in London. SWE Intern. $2800/mo.", "hybrid", false, false),
    mk("f_h5", "SummitDB", "Hybrid schedule in NYC. Database Intern. $3600/mo.", "hybrid", false, false),

    // 5 onsite
    mk("f_o1", "TimberCloud", "Onsite in Seattle. SWE Intern. $4000/mo.", "onsite", false, false),
    mk("f_o2", "UmberAI", "On-site in Toronto. Backend Intern. $3200/mo.", "onsite", false, false),
    mk("f_o3", "VectorCore", "In-person office in Boston. Systems Intern. $3800/mo.", "onsite", false, false),
    mk("f_o4", "WillowPay", "In office 5 days/week in Berlin. SWE Intern. $2500/mo.", "onsite", false, false),
    mk("f_o5", "XenonGrid", "Onsite SWE Intern in Singapore. $2700/mo.", "onsite", false, false),

    // 3 unclear (must keep & tag Remote unclear)
    mk("f_u1", "YarrowDev", "SWE Intern building TypeScript observability tools. $2500/mo.", "unclear", true, true),
    mk("f_u2", "ZephyrOps", "Backend Intern working on Node.js queues. $2400/mo.", "unclear", true, true),
    mk("f_u3", "AmberStack", "Platform Intern for SQLite storage engine. $2600/mo.", "unclear", true, true),

    // 3 unpaid (remote global but unpaid -> hidden when allowUnpaid=false)
    mk("f_up1", "CinderLab", "Remote (Global) Unpaid SWE Intern. React & Node.js.", "global", false, false),
    mk("f_up2", "DuneWorks", "Fully remote unpaid Backend Intern. Python.", "global", false, false),
    mk("f_up3", "EmberCode", "Remote (Global) volunteer SWE Intern. TypeScript.", "global", false, false),
  ];
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"))
) {
  const outPath = path.resolve("data/postings.fake/filter-board.json");
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(
    outPath,
    JSON.stringify(buildFilterBoard(), null, 2) + "\n",
    "utf8",
  );
  console.log(`Generated ${outPath} (30 postings)`);
}
