// ─────────────────────────────────────────────────────────────
// JobScout Server — Real jobs only via Anakin API
// ─────────────────────────────────────────────────────────────

import "dotenv/config";
import express from "express";
import cors from "cors";
import multer from "multer";

import { extractTextFromFile, MAX_FILE_BYTES } from "./resumeParse.js";

import {
  mapSite,
  scrapeJobs,
  scrapeJobDetail,
  scrapeCompanyUrl,
  fetchCompanyPageText,
  agenticSearch,
  wireSearch,
  fetchWireJobs,
  crawlCompany,
  normalizeCompanySearchName,
  searchCompanyWebsite,
  suggestCompanyMatches,
  searchFreshJobs,
  testApiKey,
  looksLikeDirectJobPosting,
  boardFocusedSearchQueries,
  isLenientVacancyUrl
} from "./anakin.js";

import {
  matchResumeToJob,
  analyzeCompany,
  suggestRolesFromResume,
  batchMatchJobs,
  extractResumeJobProfile,
  suggestApplyGuidance
} from "./groq.js";

const app = express();
app.disable("x-powered-by");
app.use(cors());
app.use(express.json({ limit: "4mb" }));
app.use(express.urlencoded({ extended: true }));
app.use(express.static("public"));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_BYTES },
  fileFilter: (_, file, cb) => {
    const ok =
      /\.(pdf|txt|json)$/i.test(file.originalname || "") ||
      [
        "application/pdf",
        "text/plain",
        "application/json"
      ].includes(file.mimetype);
    if (!ok) {
      cb(new Error("Only PDF, TXT, and JSON files are allowed"));
      return;
    }
    cb(null, true);
  }
});

const PORT = Number(process.env.PORT) || 3000;
const MAX_PORT_RETRIES = 5;
const COMPANY_SUGGEST_CACHE_MS = 10 * 60 * 1000;
const companySuggestCache = new Map();

const POPULAR_COMPANIES = [
  "Razorpay", "Swiggy", "CRED", "Zepto", "PhonePe", "Zomato", "Flipkart",
  "Meesho", "Groww", "Dream11", "Paytm", "Freshworks", "Postman", "Zoho",
  "Google", "Microsoft", "Amazon", "Netflix", "Uber", "Airbnb", "Stripe"
];

function isAnakinConfigured() {
  const k = process.env.ANAKIN_API_KEY;
  return !!(k && k !== "your_anakin_api_key_here");
}

function requireAnakin(res) {
  if (!isAnakinConfigured()) {
    res.status(503).json({
      error:
        "ANAKIN_API_KEY is not set (or is still the placeholder). Add your Anakin API key to .env for real search across Naukri, LinkedIn, Wellfound, Cutshort, Instahyre.",
      jobs: []
    });
    return false;
  }
  return true;
}

// ─────────────────────────────────────────────────────────────
// DOMAIN FILTERS
// ─────────────────────────────────────────────────────────────

const BLOCKED_DOMAINS = [
  "whatjobs", "jobleads", "jooble",
  "upwork", "freelancer", "t.me", "telegram",
  "reddit", "talent.com", "shine.com", "recruit.net"
];

const TRUSTED_DOMAINS = {
  "linkedin.com": 10,
  "wellfound.com": 9,
  "naukri.com": 8,
  "glassdoor.com": 6,
  "glassdoor.co.in": 6,
  "indeed.com": 7,
  "in.indeed.com": 7,
  "internshala.com": 7,
  "cutshort.io": 7,
  "instahyre.com": 7,
  "greenhouse.io": 7,
  "lever.co": 6
};

function extractDomain(url = "") {
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return "unknown"; }
}

function isBlocked(url = "") {
  return BLOCKED_DOMAINS.some(d => url.toLowerCase().includes(d));
}

function normalizeCompanyUrl(value = "") {
  const raw = String(value || "").trim();
  if (!raw) return "";
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    const url = new URL(withScheme);
    if (!url.hostname.includes(".")) return "";
    return url.href;
  } catch {
    return "";
  }
}

function looksLikeCompanyUrl(value = "") {
  const raw = String(value || "").trim();
  if (!raw || /\s/.test(raw)) return false;
  if (/^https?:\/\//i.test(raw)) return true;
  return /^[a-z0-9.-]+\.[a-z]{2,}(\/.*)?$/i.test(raw);
}

function getScore(job = {}) {
  const domain = extractDomain(job.apply_link || job.url || "");
  let score = TRUSTED_DOMAINS[domain] || 1;
  if (job.fresh) score += 5;
  if (job.salary && job.salary !== "Competitive") score += 2;
  return score;
}

function normalizeJob(job = {}) {
  const url = job.apply_link || job.url || "#";
  return {
    id: job.id || Math.random().toString(36).slice(2),
    title: job.title || "Unknown Role",
    company: job.company || "Unknown Company",
    location: job.location || "India",
    salary: job.salary || "Competitive",
    skills: Array.isArray(job.skills) ? job.skills : [],
    experience: job.experience || "Any",
    job_type: job.job_type || "Full-time",
    posted_date: job.posted_date || null,
    apply_link: url,
    source: job.source || extractDomain(url),
    fresh: job.fresh || false,
    description: job.description || job.snippet || "",
    snippet: job.snippet || job.description || "",
    ...(Number.isFinite(job.match_score)
      ? { match_score: job.match_score }
      : {}),
    ...(job.verdict ? { verdict: job.verdict } : {}),
    ...(job.key_match ? { key_match: job.key_match } : {}),
    ...(job.gap ? { gap: job.gap } : {})
  };
}

function isSearchPage(job = {}) {
  const url = job.apply_link || job.url || "";
  if (looksLikeDirectJobPosting(url)) return false;
  const text = `${job.title || ""} ${job.description || ""} ${job.snippet || ""}`.toLowerCase();
  return ["jobs in india", "results total", "page 1 of", "search results", "browse jobs", "top jobs", "job vacancies"]
    .some(p => text.includes(p));
}

function isValidJob(job = {}) {
  if (!job.title) return false;
  const url = job.apply_link || job.url || "";
  if (!url || url === "#") return false;
  if (isBlocked(url)) return false;
  if (!isLenientVacancyUrl(url)) return false;
  if (isSearchPage(job)) return false;
  return true;
}

function dedupeJobs(jobs = []) {
  const seen = new Set();
  return jobs.filter(job => {
    const key = `${job.title}${job.company}${job.location}`.toLowerCase().replace(/\s+/g, "");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function cleanJobs(jobs = [], max = 30) {
  return dedupeJobs(jobs.filter(isValidJob).map(normalizeJob))
    .sort((a, b) => getScore(b) - getScore(a))
    .slice(0, max);
}

async function aggregateJobsFromResume(resumeText) {
  const groqOk = !!process.env.GROQ_API_KEY;
  let profile = null;
  if (groqOk) {
    try {
      profile = await extractResumeJobProfile(resumeText);
    } catch (e) {
      console.warn("extractResumeJobProfile:", e.message);
    }
  }

  const queries = new Set();
  if (profile?.search_queries?.length) {
    profile.search_queries.forEach(q => {
      if (q && String(q).trim()) queries.add(String(q).trim());
    });
  }
  const h = profile?.headline || "";
  if (h) queries.add(`${h} India jobs hiring`);
  const skills = (profile?.skills || []).slice(0, 5).join(" ");
  if (skills) queries.add(`${skills} jobs India hiring`);

  const seed =
    profile?.headline ||
    (profile?.skills || []).slice(0, 4).join(" ") ||
    "professional";
  for (const q of boardFocusedSearchQueries(seed)) {
    queries.add(q);
  }

  const fallbackQ =
    profile?.search_queries?.[0] ||
    profile?.headline ||
    `${skills || "jobs"} India`;
  queries.add(`${fallbackQ} India full time`);

  const list = [...queries].filter(Boolean).slice(0, 8);
  const merged = [];

  for (const q of list) {
    try {
      const r = await agenticSearch(q, { resumeProfile: profile });
      merged.push(...(r.jobs || r.results || []));
      await new Promise(res => setTimeout(res, 900));
    } catch (e) {
      console.warn("aggregateJobsFromResume:", q, e.message);
    }
  }

  let jobs = cleanJobs(merged, 45);
  if (groqOk && jobs.length) {
    try {
      jobs = (await batchMatchJobs(resumeText, jobs)).slice(0, 45);
    } catch (e) {
      console.warn("batchMatchJobs aggregate:", e.message);
    }
  }

  return { jobs, profile, queries_used: list };
}

// HEALTH — do not call Search API here (race with /discover caused duplicate /search → 500)
app.get("/api/health", async (_, res) => {
  try {
    const live = isAnakinConfigured();
    let anakin = live
      ? { ok: true, configured: true }
      : { ok: false, reason: "ANAKIN_API_KEY missing" };
    if (live && process.env.ANAKIN_HEALTH_LIVE_TEST === "1") {
      anakin = await testApiKey();
    }
    res.json({
      status: "ok",
      mode: live ? "live" : "offline",
      hint: live ? null : "Set ANAKIN_API_KEY in .env for real multi-platform job search.",
      timestamp: new Date().toISOString(),
      anakin
    });
  } catch (err) {
    res.status(500).json({ status: "error", error: err.message });
  }
});

// SEARCH — Anakin Search API (multi-source prompts in anakin.js)
app.post("/api/search", async (req, res) => {
  try {
    if (!requireAnakin(res)) return;

    const query = req.body.query?.trim();
    const resume = req.body.resume?.trim();
    if (!query) return res.status(400).json({ error: "Search query required", jobs: [] });

    const groqOk = !!process.env.GROQ_API_KEY;

    let profile = null;
    if (resume && groqOk) {
      try {
        profile = await extractResumeJobProfile(resume);
      } catch (e) {
        console.warn("extractResumeJobProfile:", e.message);
      }
    }

    // wireSearch = 4 Wire sources (Indeed/Joblcy/RemoteOK/WWR) + 1 agenticSearch (Naukri/LinkedIn/Wellfound)
    // This replaces 6-8 agenticSearch calls, saving API quota significantly
    const result = await wireSearch(query, { resumeProfile: profile });
    let jobs = cleanJobs(result.jobs || result.results || []);

    if (resume && groqOk && jobs.length) {
      try {
        jobs = (await batchMatchJobs(resume, jobs)).slice(0, 30);
      } catch (e) {
        console.warn("batchMatchJobs:", e.message);
      }
    }

    res.json({
      jobs,
      summary: jobs.length
        ? result.summary || `Found ${jobs.length} jobs`
        : `No jobs returned for "${query}". Try different keywords or check Anakin Search API quota.`,
      citations: result.citations || []
    });
  } catch (err) {
    console.error("/api/search:", err.message);
    res.status(500).json({ error: err.message, jobs: [] });
  }
});

// DISCOVER — primary: Anakin Search across all platforms; optional map+scrape boost
app.post("/api/discover", async (req, res) => {
  try {
    if (!requireAnakin(res)) return;

    const { site = "naukri.com", role = "software engineer" } = req.body;

    const wide = await wireSearch(`${role} jobs India hiring`, {});
    let jobs = cleanJobs(wide.jobs || []);

    if (jobs.length < 10 && process.env.ANAKIN_ENABLE_SCRAPE === "true") {
      try {
        const urls = await mapSite(`https://${site}/jobs/${role.replace(/\s+/g, "-")}`);
        const scraped = await scrapeJobs(urls.slice(0, 20));
        jobs = cleanJobs([...jobs, ...scraped]);
      } catch (e) {
        console.warn("discover map/scrape boost:", e.message);
      }
    }

    res.json({
      jobs,
      source:
        process.env.ANAKIN_ENABLE_SCRAPE === "true"
          ? "anakin-search+scrape"
          : "anakin-search",
      urls_found: jobs.length
    });
  } catch (err) {
    console.error("/api/discover:", err.message);
    res.status(500).json({ error: err.message, jobs: [] });
  }
});

// JOB DETAIL — URL Scraper
app.post("/api/job/detail", async (req, res) => {
  try {
    if (!requireAnakin(res)) return;
    const { url } = req.body;
    if (!url) return res.status(400).json({ error: "Job URL required" });
    let markdown = await scrapeJobDetail(url);
    if (!markdown || markdown.trim().length < 120) {
      markdown = await fetchCompanyPageText(url);
    }
    res.json({ markdown });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// RESUME MATCH (Groq) — uses scraper when JD not provided
app.post("/api/match", async (req, res) => {
  try {
    const { resume, jobUrl, jobDescription } = req.body;
    if (!resume) return res.status(400).json({ error: "Resume content required" });

    let jd = jobDescription || "";
    if (!jd && jobUrl) {
      if (!isAnakinConfigured()) {
        return res.status(400).json({
          error: "Pass jobDescription in the request, or set ANAKIN_API_KEY to fetch the posting URL."
        });
      }
      jd = await scrapeJobDetail(jobUrl);
    }

    const result = await matchResumeToJob(resume, jd);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// COMPANY INTEL — Crawl + Groq
app.post("/api/company", async (req, res) => {
  try {
    if (!requireAnakin(res)) return;
    const { companyUrl, companyName } = req.body;
    if (!companyUrl && !companyName) {
      return res.status(400).json({ error: "companyName or companyUrl required" });
    }

    const rawInput = companyUrl || companyName || "";
    const directUrl = looksLikeCompanyUrl(rawInput) ? normalizeCompanyUrl(rawInput) : "";
    const searchName = normalizeCompanySearchName(companyName || rawInput);
    const resolvedUrl = directUrl || await searchCompanyWebsite(searchName || rawInput);
    if (!resolvedUrl) {
      return res.status(404).json({ error: "Could not find an official company website" });
    }

    const scrapedMarkdown = await scrapeCompanyUrl(resolvedUrl);
    const pages = scrapedMarkdown.length < 600 ? await crawlCompany(resolvedUrl) : [];
    const crawledMarkdown = pages.map(p => p.markdown || p.content || "").join("\n");
    const directMarkdown = [scrapedMarkdown, crawledMarkdown].join("\n").trim().length < 600
      ? await fetchCompanyPageText(resolvedUrl)
      : "";
    const combined = [scrapedMarkdown, crawledMarkdown, directMarkdown].filter(Boolean).join("\n\n");

    if (!combined.trim()) {
      return res.status(502).json({ error: "Anakin could not scrape company content from this URL" });
    }

    const analysis = await analyzeCompany(combined, searchName || extractDomain(resolvedUrl));
    res.json({
      ...analysis,
      source_url: resolvedUrl,
      source_method: scrapedMarkdown ? "anakin-url-scrape" : (crawledMarkdown ? "anakin-crawl" : "direct-fetch"),
      pages_scraped: pages.length || 1
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/company/suggest", async (req, res) => {
  try {
    const q = normalizeCompanySearchName(req.query.q || "");
    if (q.length < 2) return res.json({ suggestions: [] });

    const qToken = q.toLowerCase();
    const local = POPULAR_COMPANIES
      .filter(name => name.toLowerCase().includes(qToken))
      .map(name => ({ name, url: "", source: "popular" }))
      .slice(0, 6);

    if (q.length < 3 || !isAnakinConfigured()) {
      return res.json({ suggestions: local });
    }

    const cached = companySuggestCache.get(qToken);
    if (cached && Date.now() - cached.at < COMPANY_SUGGEST_CACHE_MS) {
      return res.json({ suggestions: cached.suggestions });
    }

    const remote = await suggestCompanyMatches(q);
    const seen = new Set();
    const suggestions = [...local, ...remote].filter(item => {
      const key = `${String(item.name || "").toLowerCase()}:${item.url || ""}`;
      if (!item.name || seen.has(key)) return false;
      seen.add(key);
      return true;
    }).slice(0, 8);

    companySuggestCache.set(qToken, { at: Date.now(), suggestions });
    res.json({ suggestions });
  } catch (err) {
    res.status(500).json({ error: err.message, suggestions: [] });
  }
});

// FRESH JOBS — Search API + date filter (anakin.js)
app.post("/api/fresh", async (req, res) => {
  try {
    if (!requireAnakin(res)) return;
    const { role, location = "India" } = req.body;
    if (!role) return res.status(400).json({ error: "Role required" });

    const jobs = cleanJobs(await searchFreshJobs(role, location));
    res.json({ jobs });
  } catch (err) {
    res.status(500).json({ error: err.message, jobs: [] });
  }
});

app.post("/api/suggest", async (req, res) => {
  try {
    const { resume } = req.body;
    if (!resume) return res.status(400).json({ error: "Resume required" });

    const result = await suggestRolesFromResume(resume);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/batch-match", async (req, res) => {
  try {
    const { resume, jobs } = req.body;
    if (!resume) return res.status(400).json({ error: "Resume required" });
    if (!Array.isArray(jobs) || !jobs.length) return res.status(400).json({ error: "Jobs array required" });

    const results = await batchMatchJobs(resume, jobs);
    res.json({ results });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PDF / TXT / JSON → plain text + optional Groq profile & apply guidance
app.post(
  "/api/resume/parse",
  (req, res, next) => {
    upload.single("resume")(req, res, err => {
      if (err) {
        return res
          .status(400)
          .json({ error: err.message || "Upload failed" });
      }
      next();
    });
  },
  async (req, res) => {
    try {
      if (!req.file?.buffer) {
        return res.status(400).json({ error: "No file uploaded (use form field name: resume)" });
      }
      const text = await extractTextFromFile(
        req.file.buffer,
        req.file.originalname
      );
      if (!text || text.length < 20) {
        return res.status(400).json({
          error:
            "Could not extract enough text. Try a text-based PDF or paste your resume."
        });
      }

      let profile = null;
      let apply_guidance = null;
      if (process.env.GROQ_API_KEY) {
        try {
          [profile, apply_guidance] = await Promise.all([
            extractResumeJobProfile(text),
            suggestApplyGuidance(text)
          ]);
        } catch (e) {
          console.warn("resume/parse AI:", e.message);
        }
      }

      res.json({
        text,
        filename: req.file.originalname,
        wordCount: text.split(/\s+/).filter(Boolean).length,
        profile,
        apply_guidance
      });
    } catch (err) {
      console.error("/api/resume/parse:", err);
      res.status(500).json({ error: err.message || "Parse failed" });
    }
  }
);

// Multi-query Anakin search across platforms, ranked to resume (needs GROQ for best ranking)
app.post("/api/jobs/from-resume", async (req, res) => {
  try {
    if (!requireAnakin(res)) return;
    const resume = req.body.resume?.trim();
    if (!resume) {
      return res.status(400).json({ error: "Resume text required", jobs: [] });
    }

    const { jobs, profile, queries_used } = await aggregateJobsFromResume(
      resume
    );

    res.json({
      jobs,
      profile,
      queries_used,
      summary: jobs.length
        ? `Aggregated ${jobs.length} jobs from ${queries_used.length} searches (Naukri, LinkedIn, Wellfound, Cutshort, Instahyre via Anakin) — sorted by fit to your resume.`
        : "No jobs found. Try pasting more skills in your resume or run again later."
    });
  } catch (err) {
    console.error("/api/jobs/from-resume:", err);
    res.status(500).json({ error: err.message, jobs: [] });
  }
});

app.get("/api/debug", async (req, res) => {
  try {
    const live = isAnakinConfigured();
    const runLive =
      req.query.live === "1" || process.env.ANAKIN_HEALTH_LIVE_TEST === "1";
    const anakinTest = live && runLive ? await testApiKey() : null;
    res.json({
      mode: live ? "live" : "offline",
      env: { anakin: live, groq: !!process.env.GROQ_API_KEY },
      anakinTest,
      hint: "Add ?live=1 for a live Search API test (extra quota)."
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.use((_, res) => res.status(404).json({ error: "Route not found" }));
app.use((err, _, res, __) => {
  console.error("Unhandled:", err);
  res.status(500).json({ error: "Internal server error" });
});

function startServer(port, attempts = 0) {
  const server = app.listen(port, () => {
    console.log(`\n🚀 JobScout running at http://localhost:${port}`);
    console.log(
      isAnakinConfigured()
        ? "📌 Anakin API key: configured (real search)"
        : "⚠️  ANAKIN_API_KEY missing — /api/search and /api/discover return 503 until configured.\n"
    );
  });

  server.on("error", err => {
    if (err.code === "EADDRINUSE" && attempts < MAX_PORT_RETRIES) {
      console.warn(`Port ${port} busy → trying ${port + 1}`);
      return startServer(port + 1, attempts + 1);
    }
    console.error("Server failed:", err);
    process.exit(1);
  });
}

startServer(PORT);
