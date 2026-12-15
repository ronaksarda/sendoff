# Competitor Research: AI Internship & Job Auto-Apply Agents (2025–2026)

## 1. Simplify (`simplify.jobs`)
- **URLs:** https://simplify.jobs | https://github.com/SimplifyJobs/Summer2027-Internships | https://github.com/SimplifyJobs/New-Grad-Positions
- **Discovery:** Internal aggregated feed + high-signal GitHub internship/new-grad trackers (with Pitt CSC / Coder Quad) listing direct ATS links, locations, and sponsorship.
- **Matching & Tailoring:** Profile/skill matching, missing-keyword detection on job boards, AI resume/cover letter/essay generation (paid Simplify+ tier).
- **Application Mechanism:** Free **Copilot** Chrome extension autofills 100+ ATS portals (Workday, Greenhouse, Lever, Ashby, iCIMS, etc.) with human clicking Submit; paid **Autopilot** (~20 credits/week) submits cloud-side on supported ATSs.
- **Issues:** Autopilot fails/pauses on complex CAPTCHAs (reCAPTCHA, hCaptcha, Cloudflare) and rigid custom portals (Workday).

## 2. Jobright.ai (`jobright.ai`)
- **URLs:** https://jobright.ai | https://github.com/jobright-ai/2026-Software-Engineer-Internship
- **Discovery:** Indexes company career pages, ATS portals, and public job boards; maintains public GitHub internship repos; surfaces LinkedIn "Insider Connections" for referrals.
- **Matching & Tailoring:** Orion AI Copilot explains match %, resume gaps, and generates ATS-tailored resumes per JD.
- **Application Mechanism:** Assisted Autofill Chrome extension on Greenhouse/Lever/Workday/iCIMS; user reviews tailored docs and clicks Submit manually.
- **Issues:** Avoids headless-IP blacklists, but still pauses when Workday/Taleo triggers Cloudflare/reCAPTCHA/hCaptcha.

## 3. Massive (`usemassive.com`)
- **URLs:** https://usemassive.com
- **Discovery:** Crawls ATSs (Greenhouse, Lever, Ashby, Workday, iCIMS), job boards, and startup databases (*Massive100*), with visa-sponsorship filters.
- **Matching & Tailoring:** Daily swipe/autopilot queue; generates tailored resume/cover letter per JD + outreach messages routed via proxy inbox (*Neuronmail*).
- **Application Mechanism:** Cloud Autopilot submits forms on career sites (~200/month on Massive+).
- **Issues:** CAPTCHAs halt cloud runs; Workday multi-page questions mispopulate/loop; high-volume patterns trigger ATS spam filters and low conversion.

## 4. LazyApply (`lazyapply.com`)
- **URLs:** https://lazyapply.com
- **Discovery:** Runs on user's open LinkedIn Easy Apply, Indeed, and ZipRecruiter search feeds.
- **Matching & Tailoring:** Basic title/location/cap filters; submits a single static master resume across listings.
- **Application Mechanism:** Chrome extension rapidly injects DOM inputs and submits 15–100+ apps/day.
- **Issues:** Violates LinkedIn/Indeed ToS -> 24–48h locks or permanent account bans; brittle DOM selectors; ~1–3% callback rate.

## 5. AIHawk (`Jobs_Applier_AI_Agent`)
- **URLs:** https://github.com/feder-cr/Jobs_Applier_AI_Agent
- **Discovery:** Originally LinkedIn Easy Apply; refactored into modular Markdown plugins for LinkedIn + Workday/Lever.
- **Matching & Tailoring:** Parses PDF resume + YAML profile; LLM scores JDs (1–5) and generates tailored docs/answers.
- **Application Mechanism:** Local Python Playwright + CLI/MCP; shifted from unattended mass-apply to visible browser + human confirmation before submit.
- **Issues:** Faced LinkedIn ToS/DMCA pressure; Cloudflare/Akamai CAPTCHAs and soft-bans; unattended LLM hallucinations on screening questions.

## 6. Sonara (`sonara.ai`)
- **URLs:** https://sonara.ai *(relaunched by BOLD LLC after Feb 2024 shutdown)*
- **Discovery:** Scans job boards + BOLD ecosystem listings into a daily reviewable queue.
- **Matching & Tailoring:** Matches master resume + questionnaire prefs; submits static/lightly tweaked resume.
- **Application Mechanism:** Cloud headless browsers (Puppeteer/Playwright) submitting ~15/day.
- **Issues:** Cloud IP fingerprinting triggers Cloudflare/reCAPTCHA; Workday MFA/account creation breaks; ~2–4% callback rate.

---

## How Sendoff Should Adopt the Best Parts (Without the Failures)
1. **Discovery (Adopt):** Add **SimplifyJobs / Jobright-AI GitHub internship JSON/README feeds** + **Greenhouse & Lever public ATS APIs** (`boards-api.greenhouse.io`, `api.lever.co`) alongside HN + manual URLs — clean, ToS-safe, direct ATS links, zero LinkedIn scraping.
2. **Matching (Already built, keep):** Deterministic SHA-256 extractor + hard/soft filters (`src/matching/`) + `TrustReport` scam/link checks (`src/trust/`).
3. **Outreach & Apply (Differentiator):** Every competitor converged on **human-in-the-loop before final submit** because unattended bots hallucinate, hit CAPTCHAs, and get banned. Sendoff keeps its 10-rule gate + local approval page (`127.0.0.1`), and can optionally add a **review-assisted ATS link opener** (pre-filled answers copied/exported for Greenhouse/Lever) instead of headless form-spamming.
