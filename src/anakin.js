// ─────────────────────────────────────────────────────────────
// JobScout Intelligent Search Service
// Improved Anakin API integration + filtering + ranking
// ─────────────────────────────────────────────────────────────

import { generateJobSearchQueries } from "./groq.js";

const BASE = "https://api.anakin.io/v1";

const DEFAULT_RETRY_ATTEMPTS = 3;
const DEFAULT_RETRY_DELAY = 2000;

/** POST /v1/scrape returns 404 on many plans — opt in with ANAKIN_ENABLE_SCRAPE=true */
let anakinScrapeSupported =
  process.env.ANAKIN_ENABLE_SCRAPE === "true";

// ─────────────────────────────────────────────────────────────
// TRUSTED / BLOCKED SOURCES
// ─────────────────────────────────────────────────────────────

const TRUSTED_SOURCES = [
  "linkedin.com",
  "wellfound.com",
  "angel.co",
  "naukri.com",
  "cutshort.io",
  "instahyre.com",
  "greenhouse.io",
  "lever.co",
  "boards.greenhouse.io",
  "glassdoor.com",
  "glassdoor.co.in",
  "indeed.com",
  "internshala.com"
];

const BLOCKED_DOMAINS = [
  "whatjobs.com",
  "jobleads.com",
  "jooble.org",
  "giglancer",
  "t.me",
  "upwork.com",
  "freelancer.com",
  "recruit.net",
  "talent.com",
  "zimyo.com",
  "mployee.me",
  "factohr.com",
  "trabajo.org",
  "play.google.com"
];

const BAD_SEARCH_PATTERNS = [
  /top[-\s]?job[-\s]?portals?/i,
  /best[-\s]?job[-\s]?portals?/i,
  /job[-\s]?portals?[-\s]?in[-\s]?india/i,
  /linkedin[-\s]?vs[-\s]?indeed/i,
  /portal[-\s]?reviews?/i,
  /article|blog|resources|insights|guide/i
];

function isBadSearchResult(url = "", title = "") {
  if (!url) return false;
  const lowUrl = url.toLowerCase();
  if (BLOCKED_DOMAINS.some(domain => lowUrl.includes(domain))) return true;
  const text = `${title || ""} ${url}`.toLowerCase();
  if (BAD_SEARCH_PATTERNS.some(re => re.test(text))) return true;
  return false;
}

// ─────────────────────────────────────────────────────────────
// HEADERS
// ─────────────────────────────────────────────────────────────

function headers() {
  if (!process.env.ANAKIN_API_KEY) {
    throw new Error("Missing ANAKIN_API_KEY");
  }

  const key = process.env.ANAKIN_API_KEY;
  return {
    "Content-Type": "application/json",
    "X-API-Key": key,
    Authorization: `Bearer ${key}`
  };
}

// ─────────────────────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────────────────────

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function extractSource(url = "") {
  try {
    return new URL(url).hostname.replace("www.", "");
  } catch {
    return "unknown";
  }
}

function isBlockedSource(url = "") {
  return BLOCKED_DOMAINS.some(domain =>
    url.toLowerCase().includes(domain)
  );
}

function isTrustedSource(url = "") {
  return TRUSTED_SOURCES.some(domain =>
    url.toLowerCase().includes(domain)
  );
}

/**
 * True only for URLs that open a single job vacancy (not search / browse / hub).
 * Same strict rule for every board we use (LinkedIn, Naukri, Wellfound, Glassdoor, Cutshort, Instahyre, ATS, Indeed).
 * Set JOBSCOUT_ALLOW_AGGREGATE_URLS=1 to allow bulk/search pages (noisier feed).
 */
export function isDirectVacancyUrl(url = "") {
  if (!url || typeof url !== "string") return false;
  const u = url.trim();
  if (!/^https?:\/\//i.test(u)) return false;
  const low = u.toLowerCase();

  // If aggregate URLs are allowed, accept anything not explicitly blocked.
  // This prevents empty feeds when Anakin returns URLs that are still actionable.
  if (process.env.JOBSCOUT_ALLOW_AGGREGATE_URLS === "1") {
    return !isBlockedSource(u);
  }


  let host = "";
  try {
    host = new URL(u).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return false;
  }

  const isHost = d => host === d || host.endsWith(`.${d}`);

  // ── LinkedIn: only /jobs/view/{id} or /job/view/… ──
  if (isHost("linkedin.com")) {
    if (
      /\/jobs\/search|\/jobs\/collections|\/jsearch\?|\/pub\/dir\/|\/feed\/|\/jobs\/world\/|\/jobs\/company\//i.test(
        low
      )
    )
      return false;
    if (/\/jobs\/(?!view\/)/i.test(low) && !/\/job\/view\//i.test(low)) return false;
    if (/[?&]keywords=/i.test(u) && !/\/jobs\/view\//i.test(low)) return false;
    if (/linkedin\.com\/jobs\/view\/[^/?#]+/i.test(low)) return true;
    if (/linkedin\.com\/job\/view\//i.test(low)) return true;
    return false;
  }

  // ── Naukri: only /job-listings-{slug}_{id}; not hubs or search
  // (do not match "cluster" inside job-listings slug — e.g. cluster-manager)
  if (isHost("naukri.com")) {
    if (
      /\b(mnjuser|browsejobs|recruit|jobsearch|naukri-jobs|naukri-jobs-in-india|nj-search|jobapi)\b/i.test(
        low
      )
    )
      return false;
    if (/naukri\.com\/[^?]*\b(jobs-in-|jobs-in-india|jobs-near-me)/i.test(low) && !/job-listings/i.test(low))
      return false;
    if (!/naukri\.com\/job-listings-/i.test(low)) return false;
    if (/[?&](cluster|category|experience|locationfilter|brandedtype)=/i.test(u)) return false;
    return true;
  }

  // ── Wellfound: …/jobs/{numericId} (includes /l/2/jobs/123 style paths)
  if (isHost("wellfound.com")) {
    if (
      /wellfound\.com\/jobs\/?(\?|$)|l\/browse|\/companies\?|\/role\/|startup-jobs|\/talent\//i.test(low)
    )
      return false;
    if (/[?&](location|role|query|keyword|page|tab)=/i.test(u)) return false;
    if (/wellfound\.com\/.+\/jobs\/\d+/i.test(low)) return true;
    return false;
  }

  if (isHost("angel.co")) {
    if (/angel\.co\/jobs\/?(\?|$)/i.test(low)) return false;
    if (/angel\.co\/company\/[^/]+\/jobs\/\d+/i.test(low)) return true;
    return false;
  }

  if (isHost("indeed.com") || host.includes("indeed.")) {
    if (/\/jobs(\?|$)/i.test(low) && !/viewjob/i.test(low)) return false;
    if (/\/(rc\/clk|pagead)\//i.test(low)) return false;
    if (/\/viewjob/i.test(low) && /\bjk=[a-z0-9]+/i.test(u)) return true;
    return false;
  }

  if (isHost("internshala.com")) {
    if (/internshala\.com\/(search|jobs|register|login|employers)/i.test(low)) return false;
    if (/internshala\.com\/internships\//i.test(low)) return true;
    if (/internshala\.com\/job-detail\//i.test(low)) return true;
    return false;
  }

  // ── Cutshort: only /job/… or /j/… posting paths ──
  if (isHost("cutshort.io")) {
    if (/discovery|startup-jobs|\/search|\/explore|\/jobs\?|\/company\/|\/c\//i.test(low)) return false;
    if (/cutshort\.io\/(job|j)\/[^/?#]+/i.test(low)) return true;
    return false;
  }

  // ── Instahyre: only /jobs/{digits} ──
  if (isHost("instahyre.com")) {
    if (/instahyre\.com\/jobs-for-/i.test(low)) return false;
    if (/instahyre\.com\/(candidate|company)\//i.test(low)) return false;
    if (/instahyre\.com\/jobs\/\d+/i.test(low)) return true;
    return false;
  }

  // ── Greenhouse: …/jobs/{id} ──
  if (host.includes("greenhouse.io")) {
    if (!/\/jobs\/\d+/i.test(low)) return false;
    return true;
  }

  // ── Lever: jobs.lever.co/{company}/{job-slug} (two segments; not company root) ──
  if (isHost("jobs.lever.co")) {
    if (/jobs\.lever\.co\/[^/]+\/?(\?.*)?$/i.test(low)) return false;
    if (/jobs\.lever\.co\/[^/]+\/[^/?#]+/i.test(low)) return true;
    return false;
  }

  // ── Glassdoor: single listing (jl= or -JV_), not SRCH hub pages ──
  if (host.includes("glassdoor.")) {
    if (/SRCH_IL|SRCH_KO|jobs-srch|\/browse|\/reviews|\/interview|srch\.htm/i.test(low)) return false;
    if (/glassdoor\.[^/]+\/(job|jobs)\/[^/]*-jobs-/i.test(low)) return false;
    if (
      /glassdoor\.(com|co\.in)\/job-listing\//i.test(low) &&
      (/\bjl=\d{3,}\b/i.test(u) || /-jv_/i.test(low))
    )
      return true;
    if (/glassdoor\.[^/]+\/job\/[^?]*\.htm/i.test(low) && /\bjl=\d{3,}\b/i.test(u)) return true;
    return false;
  }

  // ── Indeed: viewjob?jk= only (not /jobs search); in.indeed.com, indeed.co.in, etc. ──
  if (host.includes("indeed.")) {
    if (/\/jobs(\?|$)/i.test(low) && !/viewjob/i.test(low)) return false;
    if (/\/(rc\/clk|pagead)/i.test(low)) return false;
    if (/\/viewjob/i.test(low) && /\bjk=[a-z0-9]+/i.test(u)) return true;
    return false;
  }

  return false;
}

/**
 * Superset of isDirectVacancyUrl for Anakin SERP rows that are still single postings
 * but miss strict pattern (e.g. Glassdoor listing without jl=). Rejects obvious search pages.
 */
export function isLenientVacancyUrl(url = "") {
  if (!url || typeof url !== "string") return false;
  if (isDirectVacancyUrl(url)) return true;
  const u = url.trim();
  const low = u.toLowerCase();
  if (!/^https?:\/\//i.test(u) || isBlockedSource(u)) return false;
  if (process.env.JOBSCOUT_ALLOW_AGGREGATE_URLS === "1") return true;

  let host = "";
  try {
    host = new URL(u).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return false;
  }
  const isHost = d => host === d || host.endsWith(`.${d}`);

  if (/linkedin\.com\/jobs\/search|\/jobs\/collections|\/jsearch\?/i.test(low)) return false;
  if (/\b(mnjuser|browsejobs|jobsearch)\b/i.test(low) && !/job-listings/i.test(low)) return false;
  if (/wellfound\.com\/jobs\/?(\?|$)/i.test(low)) return false;
  if (/glassdoor\..*\/(jobs-srch|browse|reviews|interview)/i.test(low)) return false;
  if (/glassdoor\..*\/Job\//i.test(low)) return true;
  if (/indeed\.[^/]+\/jobs(\?|$)/i.test(low) && !/viewjob/i.test(low)) return false;
  if (/internshala\.com\/(search|jobs|register|login|employers)/i.test(low)) return false;

  if (/linkedin\.com\/jobs\/view\//i.test(low)) return true;
  if (/naukri\.com\/job-listings-/i.test(low)) return true;
  if (/naukri\.com\/jobs\//i.test(low)) return true;
  if (/wellfound\.com\/.+\/jobs\/\d+/i.test(low)) return true;
  if (/wellfound\.com\/role\/l\//i.test(low)) return true;
  if (/angel\.co\/company\/.+\/jobs\/\d+/i.test(low)) return true;
  if (/(boards\.)?greenhouse\.io\/.+\/jobs\/\d+/i.test(low)) return true;
  if (/jobs\.lever\.co\/.+\/[^/?#]+/i.test(low)) return true;
  if (/cutshort\.io\/(job|j)\//i.test(low)) return true;
  if (/instahyre\.com\/jobs\/\d+/i.test(low)) return true;
  if (/apna\.co\/job\//i.test(low)) return true;
  if (/monsterindia\.com\/.+job/i.test(low)) return true;
  if (/timesjobs\.com\/.+job/i.test(low)) return true;
  if (/shine\.com\/job-detail\//i.test(low)) return true;
  if (/hirist\.com\/jobs\//i.test(low)) return true;
  if (/workatastartup\.com\/.+jobs\//i.test(low)) return true;
  if (/glassdoor\.[^/]+\/job-listing\//i.test(low) && !/SRCH_IL|SRCH_KO/i.test(low)) return true;
  if (/internshala\.com\/internships\//i.test(low) || /internshala\.com\/job-detail\//i.test(low)) return true;
  if (hostIncludesIndeed(u) && /\/viewjob/i.test(low) && /\bjk=[a-z0-9]+/i.test(u)) return true;

  // More permissive for target platforms
  if (isHost("glassdoor.com") || isHost("glassdoor.co.in")) {
    if (/\/Job\//i.test(low)) return true; // Accept any /Job/ URL as potential listing
  }
  if (isHost("naukri.com")) {
    if (/\/job-listings/i.test(low)) return true;
  }
  if (isHost("linkedin.com")) {
    if (/\/jobs\//i.test(low)) return true;
  }
  if (isHost("indeed.com") || host.includes("indeed.")) {
    if (/\/viewjob/i.test(low)) return true;
  }
  if (isHost("internshala.com")) {
    if (/\/internship-details\//i.test(low) || /\/job-details\//i.test(low)) return true;
  }

  return false;
}

function hostIncludesIndeed(u) {
  try {
    const h = new URL(u).hostname.toLowerCase();
    return h.includes("indeed.");
  } catch {
    return false;
  }
}

export function looksLikeDirectJobPosting(url = "") {
  return isLenientVacancyUrl(url);
}

function firstUrlInText(text = "") {
  const m = String(text).match(/https?:\/\/[^\s\)<>"']+/);
  if (!m) return "";
  return m[0].replace(/[.,;:!?)'"\]]+$/g, "");
}

/**
 * Split SERP snippets like "Role (Fresher) Location: X Company: Y" into separate rows.
 * Each row must end with a real vacancy URL (inline in block, or single-job page URL).
 */
function extractLocationCompanyStructuredJobs(
  snippet,
  pageUrl,
  date,
  urlOk = isDirectVacancyUrl
) {
  if (!snippet || snippet.length < 15) return [];

  const re =
    /([^\n]+?)\s+Location:\s*([^\n]+?)\s+Company:\s*([^\n]+?)(?=\s*(?:\n[^\n]*Location:)|$)/gi;
  const rawMatches = [...snippet.matchAll(re)];
  if (!rawMatches.length) return [];

  const urlsInSnippet = [
    ...new Set(
      (snippet.match(/https?:\/\/[^\s\)<>"']+/g) || []).map(u =>
        u.replace(/[.,;:!?)'"\]]+$/g, "")
      )
    )
  ].filter(urlOk);

  const jobs = [];
  for (let i = 0; i < rawMatches.length; i++) {
    const m = rawMatches[i];
    let title = m[1].trim().replace(/^[-•*\s\d.]+/, "").replace(/\*+/g, "");
    let location = m[2].trim();
    let company = m[3]
      .trim()
      .replace(/\s+Location:.*$/i, "")
      .replace(/\s+Apply\s*on\s*.*$/i, "")
      .replace(/\s+Posted\s*.*$/i, "");

    if (title.length < 4 || title.length > 200) continue;
    if (/^jobs?\s+in\s+/i.test(title)) continue;

    const blockText = m[0];
    let apply = firstUrlInText(blockText);
    if (!urlOk(apply)) apply = "";

    if (!apply && rawMatches.length === 1 && urlOk(pageUrl)) {
      apply = pageUrl;
    }
    if (!apply && urlsInSnippet.length === rawMatches.length) {
      apply = urlsInSnippet[i] || "";
    }
    if (!apply && urlsInSnippet.length === 1 && rawMatches.length === 1) {
      apply = urlsInSnippet[0];
    }

    if (!urlOk(apply)) continue;

    jobs.push({
      title: title.slice(0, 180),
      company: company.slice(0, 120) || "See listing",
      location: location.slice(0, 120) || "India",
      salary: "Competitive",
      skills: [],
      experience: "",
      job_type: "Full-time",
      posted_date: date || null,
      apply_link: apply,
      url: apply,
      source: extractSource(apply),
      snippet: blockText.slice(0, 600),
      description: blockText
    });
  }

  return jobs;
}

/** Extra Anakin Search prompts — role-neutral (no forced "engineer/developer") */
export function boardFocusedSearchQueries(seed = "software engineer") {
  const s = String(seed || "jobs").trim().slice(0, 100);
  return [
    `${s} India jobs LinkedIn hiring`,
    `${s} India jobs Naukri`,
    `${s} India jobs Glassdoor`,
    `${s} India jobs Indeed`,
    `${s} India internships Internshala`
  ];
}

export function ycStartupSearchQueries(seed = "software engineer") {
  const s = String(seed || "jobs").trim().slice(0, 120);
  return [
    `${s} Y Combinator startup jobs AngelList`,
    `${s} YC company jobs Greenhouse`,
    `${s} Y Combinator jobs LinkedIn India`,
    `${s} Y Combinator jobs Wellfound`,
    `${s} Y Combinator jobs Glassdoor`
  ];
}

function isSearchPageResult(job) {
  const link = job?.url || job?.apply_link || "";
  if (!job?.title || !link) return true;

  // Direct vacancy-like URLs should always be kept.
  if (looksLikeDirectJobPosting(link)) return false;

  const text = `${job.title || ""} ${job.description || ""} ${job.snippet || ""}`
    .replace(/\s+/g, " ")
    .toLowerCase();

  const badPatterns = [
    "page 1 of",
    "search results",
    "browse jobs",
    "showing",
    "open positions search"
  ];

  const fallbackAllowedBoards = [
    "naukri.com/jobs/",
    ".glassdoor.co.in/Job/",
    ".glassdoor.com/Job/",
    "indeed.com/jobs/",
    "in.indeed.com/jobs/",
    "linkedin.com/jobs/",
    "wellfound.com/role/l/",
    "internshala.com/internships/",
    "internshala.com/job-detail/"
  ];
  if (fallbackAllowedBoards.some(p => link.toLowerCase().includes(p))) {
    return false;
  }

  return badPatterns.some(p => text.includes(p));
}

function isValidJob(job) {
  if (!job?.title) return false;
  if (!job?.url && !job?.apply_link) return false;

  const url = job.url || job.apply_link || "";

  if (isBlockedSource(url)) return false;
  if (!isLenientVacancyUrl(url)) return false;
  if (isSearchPageResult(job)) return false;

  return true;
}

function dedupeJobs(jobs = []) {
  const seen = new Set();

  return jobs.filter(job => {
    const key = `
      ${job.title || ""}
      ${job.company || ""}
      ${job.location || ""}
    `
      .toLowerCase()
      .replace(/\s+/g, "");

    if (seen.has(key)) {
      return false;
    }

    seen.add(key);
    return true;
  });
}

function isFreshJob(date) {
  if (!date) return false;

  try {
    const posted = new Date(date);
    const now = new Date();

    const diff =
      (now - posted) / (1000 * 60 * 60 * 24);

    return diff <= 7;
  } catch {
    return false;
  }
}

// ─────────────────────────────────────────────────────────────
// QUERY CLASSIFICATION
// ─────────────────────────────────────────────────────────────

function classifyQuery(query = "") {
  const q = query.toLowerCase();

  if (
    q.includes("mba") ||
    q.includes("business") ||
    q.includes("strategy") ||
    q.includes("product manager")
  ) {
    return "business";
  }

  if (
    q.includes("react") ||
    q.includes("frontend") ||
    q.includes("next.js")
  ) {
    return "frontend";
  }

  if (
    q.includes("ai") ||
    q.includes("ml") ||
    q.includes("machine learning") ||
    q.includes("nlp")
  ) {
    return "ai";
  }

  if (
    q.includes("devops") ||
    q.includes("kubernetes") ||
    q.includes("aws")
  ) {
    return "devops";
  }

  return "general";
}

function expandQuery(query = "") {
  const category = classifyQuery(query);

  const expansions = {
    frontend: [
      "React Developer",
      "Frontend Engineer",
      "Next.js Developer"
    ],

    ai: [
      "AI Engineer",
      "Machine Learning Engineer",
      "NLP Engineer"
    ],

    business: [
      "Business Analyst",
      "Product Manager",
      "Strategy Associate",
      "Operations Analyst"
    ],

    devops: [
      "DevOps Engineer",
      "Platform Engineer",
      "Site Reliability Engineer"
    ],

    general: [query]
  };

  return expansions[category] || [query];
}

// ─────────────────────────────────────────────────────────────
// RANKING
// ─────────────────────────────────────────────────────────────

const STOPWORDS = new Set([
  "the", "and", "for", "with", "from", "that", "this", "jobs", "job",
  "india", "work", "any", "years", "year", "exp"
]);

function scoreJob(job, query = "", profile = null) {
  let score = 0;

  const text = `
    ${job.title || ""}
    ${job.description || ""}
    ${job.company || ""}
    ${job.snippet || ""}
    ${(job.skills || []).join(" ")}
  `.toLowerCase();

  const words = query
    .toLowerCase()
    .split(/[^a-z0-9+#.]+/)
    .filter(w => w.length > 2 && !STOPWORDS.has(w));

  const seen = new Set();
  words.forEach(word => {
    if (seen.has(word)) return;
    seen.add(word);
    if (text.includes(word)) score += 12;
  });

  const link = job.url || job.apply_link || "";
  if (isTrustedSource(link)) {
    score += 30;
  }

  if (isFreshJob(job.posted_date)) {
    score += 20;
  }

  if (job.salary && job.salary !== "Competitive") {
    score += 10;
  }

  if (
    profile?.skills?.length &&
    resumeProfileBoostsRanking(query, profile)
  ) {
    let hits = 0;
    for (const s of profile.skills) {
      const t = String(s).toLowerCase();
      if (t.length > 1 && text.includes(t)) hits++;
    }
    score += Math.min(45, hits * 6);
  }

  return score;
}

function normalizeJob(job = {}) {
  const url = job.apply_link || job.url || "";

  return {
    title: job.title || "Unknown Role",
    company: job.company || "Unknown Company",
    location: job.location || "India",
    salary: job.salary || "Competitive",
    experience: job.experience || "Not specified",
    skills: Array.isArray(job.skills) ? job.skills : [],
    description: job.description || job.snippet || "",
    snippet: job.snippet || job.description || "",

    posted_date: job.posted_date || null,

    fresh: isFreshJob(job.posted_date),

    url,
    apply_link: url,

    source: extractSource(url)
  };
}

// ─────────────────────────────────────────────────────────────
// RETRY FETCH
// ─────────────────────────────────────────────────────────────

async function retryFetch(
  url,
  options,
  retries = DEFAULT_RETRY_ATTEMPTS
) {
  let attempt = 0;

  while (attempt <= retries) {
    attempt += 1;

    try {
      const response = await fetch(url, options);

      if (response.ok) {
        return response;
      }

      const retryAfter =
        response.headers.get("retry-after");

      const text = await response.text();

      if (response.status === 402) {
        throw new Error(
          `Anakin 402 insufficient_credits: ${text.slice(0, 400)}`
        );
      }

      if (
        response.status === 404 &&
        url.includes("/scrape")
      ) {
        console.warn(
          `Anakin /scrape unsupported: ${url}`
        );

        anakinScrapeSupported = false;
      }

      if (
        response.status >= 500 &&
        attempt <= retries
      ) {
        const delay = retryAfter
          ? Number(retryAfter) * 1000
          : DEFAULT_RETRY_DELAY * attempt;

        console.warn(
          `Retrying ${url} after ${delay}ms`
        );

        await sleep(delay);

        continue;
      }

      throw new Error(
        `${response.status} ${text}`
      );
    } catch (err) {
      if (attempt > retries) {
        throw err;
      }

      console.warn(
        `Fetch retry ${attempt}: ${err.message}`
      );

      await sleep(DEFAULT_RETRY_DELAY * attempt);
    }
  }
}

// ─────────────────────────────────────────────────────────────
// JOB SUBMIT + POLL
// ─────────────────────────────────────────────────────────────

async function submitAndPoll(
  endpoint,
  body,
  maxWait = 30000
) {
  const url = `${BASE}${endpoint}`;

  console.log("Calling:", url);

  const res = await retryFetch(url, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify(body)
  });

  const data = await res.json();

  if (data.error || data.errors) {
    throw new Error(
      JSON.stringify(data.error || data.errors)
    );
  }

  if (
    data.results ||
    data.jobs ||
    data.data ||
    data.urls
  ) {
    return data;
  }

  const jobId =
    data.id || data.job_id;

  if (!jobId) {
    return data;
  }

  const start = Date.now();

  while (Date.now() - start < maxWait) {
    await sleep(2000);

    const pollRes = await retryFetch(
      `${BASE}/jobs/${jobId}`,
      {
        headers: headers()
      },
      1
    );

    const job = await pollRes.json();

    if (
      job.status === "done" ||
      job.status === "completed"
    ) {
      return job.result || job;
    }

    if (job.status === "failed") {
      throw new Error(
        `Job failed: ${job.error || "Unknown"}`
      );
    }
  }

  throw new Error("Job timeout");
}

// ─────────────────────────────────────────────────────────────
// MAP SITE
// ─────────────────────────────────────────────────────────────

export async function mapSite(url) {
  try {
    const data = await submitAndPoll(
      "/map",
      {
        url,
        limit: 30
      }
    );

    return data.urls || [];
  } catch (e) {
    console.error("mapSite error:", e.message);
    return [];
  }
}

// ─────────────────────────────────────────────────────────────
// COMPANY WEBSITE SEARCH + SCRAPE
// ─────────────────────────────────────────────────────────────

const COMPANY_SOURCE_BLOCKLIST = [
  "linkedin.com",
  "wikipedia.org",
  "crunchbase.com",
  "glassdoor.com",
  "glassdoor.co.in",
  "ambitionbox.com",
  "indeed.com",
  "in.indeed.com",
  "youtube.com",
  "facebook.com",
  "instagram.com",
  "twitter.com",
  "x.com",
  "medium.com",
  "techcrunch.com",
  "yourstory.com"
];

function isBlockedCompanySource(host = "") {
  return COMPANY_SOURCE_BLOCKLIST.some(domain => host === domain || host.endsWith(`.${domain}`));
}

function normalizeCompanyToken(value = "") {
  return String(value)
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/\b(private|limited|pvt|ltd|inc|corp|corporation|company|technologies|technology|labs)\b/g, "")
    .replace(/[^a-z0-9]/g, "");
}

export function normalizeCompanySearchName(value = "") {
  return String(value)
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/^www\./i, "")
    .replace(/[/?#].*$/, "")
    .replace(/\.(com|in|co\.in|io|ai|dev|tech|club|org|net)$/i, "")
    .replace(/\b(private|limited|pvt\.?|ltd\.?|inc\.?|corp\.?|corporation|company)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

function scoreCompanyWebsiteResult(result = {}, companyName = "") {
  const url = resolveResultUrl(result);
  if (!url) return null;

  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }

  if (!/^https?:$/i.test(parsed.protocol)) return null;

  const host = parsed.hostname.replace(/^www\./, "").toLowerCase();
  const path = parsed.pathname.toLowerCase();
  if (isBlockedCompanySource(host)) return null;
  if (/\/(jobs?|careers?|openings?|apply|search|login|signin|blog|news|press)\b/i.test(path)) return null;

  const companyToken = normalizeCompanyToken(companyName);
  const hostToken = normalizeCompanyToken(host.split(".")[0] || host);
  const titleToken = normalizeCompanyToken(result.title || result.snippet || result.content || "");

  let score = 0;
  if (companyToken && hostToken.includes(companyToken)) score += 20;
  if (companyToken && companyToken.includes(hostToken) && hostToken.length >= 3) score += 12;
  if (companyToken && titleToken.includes(companyToken)) score += 5;
  if (path === "/" || path === "") score += 8;
  if (/\/(about|company|who-we-are)/i.test(path)) score += 4;
  if (host.endsWith(".com")) score += 3;
  if (host.endsWith(".in") || host.endsWith(".co.in")) score += 2;
  if (path.split("/").filter(Boolean).length > 1) score -= 3;

  return { url: `${parsed.protocol}//${host}${parsed.pathname === "/" ? "" : parsed.pathname}`, score };
}

export async function searchCompanyWebsite(companyName) {
  const name = String(companyName || "").trim();
  if (!name) return "";
  const cleanName = normalizeCompanySearchName(name) || name;

  try {
    const prompts = [
      `${cleanName} official company website homepage about company`,
      `${cleanName} company official site`
    ];

    for (const prompt of prompts) {
      const results = await runSearchPrompt(prompt, 8, 45000);

      const ranked = results
        .map(result => scoreCompanyWebsiteResult(result, cleanName))
        .filter(Boolean)
        .sort((a, b) => b.score - a.score);

      if (ranked[0]?.url) return ranked[0].url;
    }

    return "";
  } catch (e) {
    console.error("searchCompanyWebsite error:", e.message);
    return "";
  }
}

function cleanCompanySuggestionName(value = "") {
  return String(value)
    .replace(/\|.*$/g, "")
    .replace(/\s+-\s+.*$/g, "")
    .replace(/\s+\b(official|homepage|website|careers|jobs)\b.*$/i, "")
    .replace(/\b(official site|official website)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}

export async function suggestCompanyMatches(query) {
  const cleanQuery = normalizeCompanySearchName(query);
  if (cleanQuery.length < 2) return [];

  try {
    const results = await runSearchPrompt(
      `${cleanQuery} company official website similar company names`,
      8,
      30000
    );

    const seen = new Set();
    const suggestions = [];

    for (const result of results) {
      const scored = scoreCompanyWebsiteResult(result, cleanQuery);
      if (!scored?.url) continue;

      let host = "";
      try {
        host = new URL(scored.url).hostname.replace(/^www\./, "");
      } catch {
        continue;
      }

      const fromTitle = cleanCompanySuggestionName(result.title || "");
      const fromHost = host.split(".")[0]
        .split(/[-_]/)
        .filter(Boolean)
        .map(part => part.charAt(0).toUpperCase() + part.slice(1))
        .join(" ");
      const name = fromTitle && normalizeCompanyToken(fromTitle).includes(normalizeCompanyToken(cleanQuery))
        ? fromTitle
        : fromHost;
      const key = `${normalizeCompanyToken(name)}:${host}`;
      if (!name || seen.has(key)) continue;
      seen.add(key);

      suggestions.push({
        name,
        url: scored.url,
        source: host
      });
    }

    return suggestions.slice(0, 6);
  } catch (e) {
    console.error("suggestCompanyMatches error:", e.message);
    return [];
  }
}

export async function scrapeCompanyUrl(url) {
  if (!url || !anakinScrapeSupported) {
    return "";
  }

  try {
    const data = await submitAndPoll(
      "/scrape",
      {
        url,
        formats: ["markdown"],
        browser: true
      },
      60000
    );

    return data.markdown || data.content || "";
  } catch (e) {
    console.error("scrapeCompanyUrl error:", e.message);
    return "";
  }
}

function htmlToReadableText(html = "") {
  return String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<\/(h[1-6]|p|li|div|section|article|br)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, "\"")
    .replace(/&#39;/g, "'")
    .replace(/\n\s*\n/g, "\n")
    .replace(/[ \t]+/g, " ")
    .trim();
}

export async function fetchCompanyPageText(url) {
  if (!url) return "";

  try {
    const base = new URL(url);
    const paths = ["", "/about", "/about-us", "/company"];
    const chunks = [];

    for (const path of paths) {
      const target = path ? new URL(path, base.origin).href : base.href;
      const res = await fetch(target, {
        headers: {
          "user-agent": "Mozilla/5.0 JobScout Company Intel",
          "accept": "text/html,application/xhtml+xml"
        }
      });
      if (!res.ok) continue;
      const text = htmlToReadableText(await res.text());
      if (text.length > 120) chunks.push(`# ${target}\n${text.slice(0, 3000)}`);
      if (chunks.join("\n").length > 4500) break;
    }

    return chunks.join("\n\n");
  } catch (e) {
    console.error("fetchCompanyPageText error:", e.message);
    return "";
  }
}

// ─────────────────────────────────────────────────────────────
// SCRAPE JOBS
// ─────────────────────────────────────────────────────────────

export async function scrapeJobs(urls = []) {
  if (!anakinScrapeSupported) {
    return [];
  }

  try {
    const data = await submitAndPoll(
      "/scrape",
      {
        urls: urls.slice(0, 10),

        schema: {
          title: "string",
          company: "string",
          location: "string",
          salary: "string",
          skills: "array",
          experience: "string",
          posted_date: "string",
          apply_link: "string"
        }
      },
      60000
    );

    let jobs =
      data.results ||
      data.data ||
      [];

    jobs = jobs
      .filter(isValidJob)
      .map(normalizeJob);

    jobs = dedupeJobs(jobs);

    return jobs;
  } catch (e) {
    console.error(
      "scrapeJobs error:",
      e.message
    );

    return [];
  }
}

// ─────────────────────────────────────────────────────────────
// AGENTIC SEARCH
// ─────────────────────────────────────────────────────────────

// ─── Fallback: only when SERP row URL is already a single vacancy ───────────
function fallbackJobFromSearchResult(
  result,
  urlOk = isDirectVacancyUrl
) {
  const url = resolveResultUrl(result);
  if (!url || isBlockedSource(url)) return null;
  if (!urlOk(url)) return null;

  const snippet = (result.snippet || result.content || "").trim();
  const structured = extractLocationCompanyStructuredJobs(
    snippet,
    url,
    result.last_updated,
    urlOk
  );
  if (structured.length === 1) return structured[0];

  let title = (result.title || "").trim();
  if (!title || title.length < 4) return null;

  const badTitle =
    /^(jobs?\s+in|search results|browse|showing|^\(.*jobs)/i.test(title) ||
    /^linkedin$/i.test(title);
  if (badTitle) return null;

  let company = "See posting";
  let location = "India";
  const compM = snippet.match(/Company:\s*([^\n]+)/i);
  const locM = snippet.match(/Location:\s*([^\n]+)/i);
  if (compM) company = compM[1].trim().replace(/\s+Location:.*$/i, "").slice(0, 120);
  if (locM) location = locM[1].trim().slice(0, 120);
  else {
    const lines = snippet.split("\n").map(l => l.trim()).filter(Boolean);
    const head = lines[0] || "";
    if (head.length > 1 && head.length < 90 && !/^https?:/i.test(head)) {
      company = head.replace(/^[-•*\d.]+\s*/, "").slice(0, 80);
    }
  }

  if (/Location:/i.test(title)) {
    title = title.split(/Location:/i)[0].trim().slice(0, 180);
  }

  return {
    title: title.slice(0, 180),
    company,
    location,
    salary: "Competitive",
    skills: [],
    experience: "",
    job_type: "Full-time",
    posted_date: result.last_updated || null,
    apply_link: url,
    url,
    source: extractSource(url),
    snippet: snippet.slice(0, 800),
    description: snippet
  };
}

function resolveResultUrl(result = {}) {
  const candidate = (
    result.url ||
    result.apply_link ||
    result.apply_link_url ||
    result.link ||
    result.href ||
    result.job_url ||
    result.redirect_url ||
    result.target_url ||
    ""
  ).trim();
  if (candidate) return candidate;

  const snippet = String(result.snippet || result.content || "");
  return firstUrlInText(snippet);
}

// ─── Parse Anakin search result snippets into job objects ────────────────────
function parseJobsFromSearchResults(
  results = [],
  urlOk = isDirectVacancyUrl
) {
  const jobs = [];

  for (const result of results) {
    const snippet = result.snippet || result.content || "";
    const sourceUrl = resolveResultUrl(result);
    if (isBadSearchResult(sourceUrl, result.title || snippet)) continue;

    // Hard fallback: if Anakin already returned a vacancy-like URL, keep it.
    // This avoids losing everything when snippet parsing fails.
    if (sourceUrl && urlOk(sourceUrl) && !isBlockedSource(sourceUrl)) {
      const title = (result.title || "").trim();
      if (title && title.length > 3) {
        jobs.push({
          title: title.slice(0, 180),
          company: result.company || "See posting",
          location: result.location || "India",
          salary: "Competitive",
          skills: [],
          experience: "",
          job_type: "Full-time",
          posted_date: result.last_updated || null,
          apply_link: sourceUrl,
          url: sourceUrl,
          source: extractSource(sourceUrl),
          snippet: (snippet || title).slice(0, 800),
          description: snippet || title
        });
        continue;
      }
    }


    if (isBlockedSource(sourceUrl)) continue;

    const before = jobs.length;

    if (snippet) {
      const structured = extractLocationCompanyStructuredJobs(
        snippet,
        sourceUrl,
        result.last_updated,
        urlOk
      );
      for (const j of structured) {
        jobs.push(j);
      }
    }

    if (snippet && jobs.length === before) {
      const jobBlocks = snippet.split(
        /\n(?=[-•*]?\s*(?:\*\*Company\*\*|Company:))/i
      );

      for (const block of jobBlocks) {
        const job = extractJobFromBlock(
          block,
          sourceUrl,
          result.last_updated
        );
        if (
          job &&
          job.title &&
          job.title.length > 3 &&
          urlOk(job.apply_link)
        ) {
          jobs.push(job);
        }
      }

      const naukriJobs = extractNaukriJobs(
        snippet,
        sourceUrl,
        result.last_updated
      );
      for (const j of naukriJobs) {
        if (urlOk(j.apply_link)) jobs.push(j);
      }
    }

    if (jobs.length === before) {
      const fb = fallbackJobFromSearchResult(result, urlOk);
      if (fb) jobs.push(fb);
    }
  }

  return jobs;
}

function createSyntheticJobFromUrl(result, url) {
  const snippet = (result.snippet || result.content || "").trim();
  const title = (result.title || "").trim() || extractTitleFromSnippet(snippet) || extractTitleFromUrl(url);
  if (!title || title.length < 3) return null;

  let company = extractCompanyFromSnippet(snippet) || extractCompanyFromUrl(url) || "See listing";
  let location = extractLocationFromSnippet(snippet) || "India";

  return {
    title: title.slice(0, 180),
    company: company.slice(0, 120),
    location: location.slice(0, 120),
    salary: "Competitive",
    skills: [],
    experience: "",
    job_type: "Full-time",
    posted_date: result.last_updated || null,
    apply_link: url,
    url,
    source: extractSource(url),
    snippet: snippet.slice(0, 600) || title,
    description: snippet || title
  };
}

function extractTitleFromSnippet(snippet) {
  if (!snippet) return "";
  const lines = snippet.split('\n').map(l => l.trim()).filter(Boolean);
  for (const line of lines.slice(0, 3)) {
    if (line.length > 5 && line.length < 100 && !/^(Location|Company|Apply|Posted)/i.test(line)) {
      return line.replace(/^\*+|\*+$/g, '');
    }
  }
  return "";
}

function extractCompanyFromSnippet(snippet) {
  if (!snippet) return "";
  const match = snippet.match(/Company:\s*([^\n]+)/i) || snippet.match(/at\s+([^\n]+)/i);
  return match ? match[1].trim() : "";
}

function extractLocationFromSnippet(snippet) {
  if (!snippet) return "";
  const match = snippet.match(/Location:\s*([^\n]+)/i);
  return match ? match[1].trim() : "";
}

function extractTitleFromUrl(url) {
  try {
    const u = new URL(url);
    const path = u.pathname;
    if (u.hostname.includes('glassdoor')) {
      const match = path.match(/\/Job\/([^/]+)/);
      if (match) return match[1].replace(/-/g, ' ').replace(/\bjobs\b/i, '').trim();
    }
    if (u.hostname.includes('naukri')) {
      const match = path.match(/\/job-listings-([^/]+)/);
      if (match) return match[1].replace(/-/g, ' ').trim();
    }
    if (u.hostname.includes('linkedin')) {
      // LinkedIn titles are hard to extract from URL
    }
    if (u.hostname.includes('indeed')) {
      // Indeed viewjob titles not in URL
    }
  } catch { }
  return "";
}

function extractCompanyFromUrl(url) {
  try {
    const u = new URL(url);
    if (u.hostname.includes('wellfound')) {
      const match = u.pathname.match(/\/([^/]+)\/jobs/);
      if (match) return match[1].replace(/-/g, ' ');
    }
  } catch { }
  return "";
}

function parseJobsFromSearchResultsWithUrlFallback(results = []) {
  let jobs = parseJobsFromSearchResults(results, isDirectVacancyUrl);
  if (!jobs.length && results.length) {
    const samples = results.slice(0, 3).map(r => r.url).filter(Boolean);
    console.warn(
      "jobscout: 0 jobs after strict URL filter; using lenient rules. sample urls:",
      samples
    );
    jobs = parseJobsFromSearchResults(results, isLenientVacancyUrl);
  }

  // If still no jobs, create synthetic jobs from URLs for target platforms
  if (!jobs.length && results.length) {
    for (const result of results.slice(0, 10)) { // Limit to avoid spam
      const url = resolveResultUrl(result);
      if (!url || isBlockedSource(url)) continue;
      const job = createSyntheticJobFromUrl(result, url);
      if (job) jobs.push(job);
    }
  }

  return jobs;
}

function looksTechFocusedQuery(q = "") {
  return /\b(engineer|engineering|developer|development|software|programmer|full[\s-]?stack|backend|frontend|devops|sre|data\s*scientist|machine\s*learning|ml\s+engineer|ai\s+engineer|cloud\s+architect|kubernetes|typescript|node\.?js)\b/i.test(
    q
  );
}

/** Only blend resume skills into the search string when they match the query or the query is tech — avoids "influencer" + Python/React polluting results */
function profileSkillsForSearchPrompt(query, profile) {
  if (!profile?.skills?.length) return "";
  const q = query.toLowerCase();
  const relevant = profile.skills.filter(s => {
    const t = String(s).toLowerCase().trim();
    if (t.length < 2) return false;
    if (q.includes(t)) return true;
    return t.split(/[\s.+#/]+/).some(p => p.length > 2 && q.includes(p));
  });
  if (relevant.length) return relevant.slice(0, 6).join(", ");
  if (looksTechFocusedQuery(query)) return profile.skills.slice(0, 6).join(", ");
  return "";
}

function resumeProfileBoostsRanking(query, profile) {
  if (!profile?.skills?.length) return false;
  if (looksTechFocusedQuery(query)) return true;
  const q = query.toLowerCase();
  for (const s of profile.skills) {
    const t = String(s).toLowerCase();
    if (t.length > 2 && q.includes(t)) return true;
  }
  return false;
}

function buildPrimaryPrompt(query, profile) {
  let q = (query || "").trim();
  const skillBit = profileSkillsForSearchPrompt(q, profile);
  if (skillBit) q += ` ${skillBit}`;
  if (profile?.locations?.length) {
    q += ` ${profile.locations.slice(0, 2).join(" ")}`;
  }
  return `${q} direct job postings hiring India. Return only vacancy URLs and apply links from LinkedIn, Naukri, Glassdoor, Indeed, Internshala, Wellfound, Cutshort, AngelList, Greenhouse.`;
}

function buildMinimalPrompt(query) {
  const q = (query || "").trim();
  return `${q} direct vacancy URLs India apply. Exclude blogs, reviews, and portal comparison pages.`;
}

function buildBoardSearchUrls(query = "") {
  const clean = String(query || "").trim();
  const q = encodeURIComponent(clean);
  const slug = encodeURIComponent(clean.replace(/\s+/g, "-").toLowerCase());

  return [
    `https://www.naukri.com/${slug}`,
    `https://www.naukri.com/jobs/${slug}`,
    `https://www.glassdoor.co.in/Job/${slug}-jobs-SRCH_IL.0,9.htm`,
    `https://www.glassdoor.com/Job/${slug}-jobs-SRCH_IL.0,9.htm`,
    `https://www.indeed.com/jobs?q=${q}&l=India`,
    `https://in.indeed.com/jobs?q=${q}&l=India`,
    `https://www.linkedin.com/jobs/search/?keywords=${q}&location=India`,
    `https://www.internshala.com/internships/${slug}`,
    `https://www.wellfound.com/role/l/${slug}/india`,
    `https://www.monsterindia.com/search/monsterin/search.html?query=${q}&locations=India`,
    `https://www.timesjobs.com/candidate/job-search.html?searchType=personalizedSearch&from=submit&txtKeywords=${q}&txtLocation=India`,
    `https://www.shine.com/job-search/${slug}`,
    `https://www.hirist.com/jobs/${slug}`,
    `https://www.google.com/search?q=${q}+India+jobs`,
    `https://www.bing.com/search?q=${q}+India+jobs`
  ];
}

async function discoverJobsFromBoardUrls(query) {
  const urls = new Set();
  const searchUrls = buildBoardSearchUrls(query).slice(0, 8);

  for (const boardUrl of searchUrls) {
    await sleep(900);
    const mapped = await mapSite(boardUrl);
    for (const url of mapped || []) {
      if (url && !isBlockedSource(url) && !isBadSearchResult(url) && isLenientVacancyUrl(url)) {
        urls.add(url);
      }
    }
  }

  return [...urls].slice(0, 40);
}

function extractJobFromBlock(block, sourceUrl, date) {
  // Try to extract company
  const companyMatch = block.match(/\*\*Company\*\*\n([^\n]+)/i) ||
    block.match(/Company:\s*([^\n]+)/i);
  // Try to extract title
  const titleMatch = block.match(/\*\*Title\*\*\n([^\n]+)/i) ||
    block.match(/Title:\s*([^\n]+)/i);
  // Try to extract location
  const locationMatch = block.match(/\*\*Location\*\*\n([^\n]+)/i) ||
    block.match(/Location:\s*([^\n]+)/i);
  // Try to extract employment type
  const typeMatch = block.match(/\*\*Employment Type\*\*\n([^\n]+)/i);
  // Try to extract posted date
  const postedMatch = block.match(/\*\*Posted\*\*\n([^\n]+)/i);

  if (!titleMatch && !companyMatch) return null;

  const title = (titleMatch?.[1] || "").trim();
  const company = (companyMatch?.[1] || "").trim();
  const location = (locationMatch?.[1] || "India").trim();
  const jobType = (typeMatch?.[1] || "Full-time").trim();

  if (!title || title.length < 3) return null;

  return {
    title,
    company,
    location,
    job_type: jobType,
    posted_date: date || null,
    apply_link: sourceUrl,
    url: sourceUrl,
    source: extractSource(sourceUrl),
    salary: "Competitive",
    skills: [],
    experience: "",
    snippet: `${title} at ${company} — ${location}`
  };
}

function extractNaukriJobs(snippet, sourceUrl, date) {
  const jobs = [];
  // Naukri format: lines contain "X to Y Yrs" for experience
  const lines = snippet.split('\n').map(l => l.trim()).filter(Boolean);

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    // Detect naukri experience line pattern: "X to Y Yrs" or "X+ Yrs"
    const expMatch = line.match(/^(\d+)\s+to\s+(\d+)\s+Yrs?/i) ||
      line.match(/^(\d+)\+?\s+Yrs?/i);

    if (expMatch && i >= 2) {
      // The title is usually 2-3 lines above the experience line
      // Look back for title (skip skill/location lines)
      let titleIdx = i - 1;
      while (titleIdx >= 0 && (
        lines[titleIdx].match(/^(All India|India|Bangalore|Mumbai|Delhi|Hyderabad|Pune|Chennai|Noida|Gurgaon|Kolkata|Bengaluru|Remote)/i) ||
        lines[titleIdx].match(/^[A-Z]{2,}$/)
      )) {
        titleIdx--;
      }

      const title = lines[titleIdx] && lines[titleIdx].length > 5 ? lines[titleIdx] : null;

      // Company might be on line before title
      const company = titleIdx > 0 && lines[titleIdx - 1] && !lines[titleIdx - 1].includes('Apply') ? lines[titleIdx - 1] : "";

      const location = lines[i - 1]?.match(/^(All India|India|Bangalore|Mumbai|Delhi|Hyderabad|Pune|Chennai|Noida|Gurgaon|Kolkata|Bengaluru|Remote|Gurugram)/i)
        ? lines[i - 1] : "India";

      // Collect skills from following lines until next job
      const skills = [];
      let j = i + 1;
      while (j < lines.length && j < i + 6) {
        if (lines[j] && !lines[j].match(/Apply|HIRING|ACTIVELY|posted|Yrs/i) &&
          lines[j].length > 2 && lines[j].length < 30) {
          skills.push(lines[j]);
        }
        j++;
      }

      if (title && title.length > 5 && !title.match(/^(Apply|HIRING|posted|More)/i)) {
        jobs.push({
          title: title.replace(/^\*+|\*+$/g, '').trim(),
          company: company.replace(/^\*+|\*+$/g, '').trim(),
          location,
          experience: expMatch[0],
          skills: skills.slice(0, 6),
          job_type: "Full-time",
          posted_date: date || null,
          apply_link: sourceUrl,
          url: sourceUrl,
          source: extractSource(sourceUrl),
          salary: "Competitive",
          snippet: `${title} at ${company} — ${location}. Exp: ${expMatch[0]}`
        });
      }
    }
    i++;
  }
  return jobs;
}

function mergeScrapedJob(job, scraped) {
  return {
    ...job,
    title: scraped.title || job.title,
    company: scraped.company || job.company,
    location: scraped.location || job.location,
    salary: scraped.salary || job.salary,
    experience: scraped.experience || job.experience,
    job_type: scraped.job_type || job.job_type,
    skills:
      Array.isArray(scraped.skills) && scraped.skills.length
        ? scraped.skills
        : job.skills,
    posted_date: scraped.posted_date || job.posted_date,
    description: scraped.description || scraped.snippet || job.description,
    snippet: scraped.snippet || job.snippet,
    apply_link: job.apply_link || scraped.apply_link || job.url,
    url: job.url || scraped.url,
    source: job.source || scraped.source
  };
}

async function runSearchPrompt(prompt, limit, waitMs) {
  const data = await submitAndPoll(
    "/search",
    { prompt, limit },
    waitMs
  );
  const rawResults = Array.isArray(data)
    ? data
    : data.results || data.jobs || data.data || [];
  return rawResults;
}

export async function agenticSearch(query, options = {}) {
  const profile = options.resumeProfile || null;
  const primaryPrompt = buildPrimaryPrompt(query, profile);

  try {
    let rawResults = [];
    try {
      rawResults = await runSearchPrompt(primaryPrompt, 12, 60000);
    } catch (e1) {
      console.warn("Primary search failed, retry minimal:", e1.message);
      try {
        rawResults = await runSearchPrompt(buildMinimalPrompt(query), 10, 45000);
      } catch (e2) {
        throw e2;
      }
    }

    console.log("Anakin raw results count:", rawResults.length);
    if (rawResults.length > 0) {
      console.log("Sample result keys:", Object.keys(rawResults[0]));
    }

    let allJobs = parseJobsFromSearchResultsWithUrlFallback(rawResults);
    let allCitations = rawResults.map(r => r.url).filter(Boolean);

    if (allJobs.length < 6) {
      const extraPrompts = [];
      for (const bp of boardFocusedSearchQueries(query).slice(0, 2)) {
        extraPrompts.push(bp);
      }
      for (const yp of ycStartupSearchQueries(query).slice(0, 2)) {
        extraPrompts.push(yp);
      }
      try {
        const expanded = await generateJobSearchQueries(query);
        for (const q of expanded.slice(0, 2)) {
          extraPrompts.push(`${q} India jobs hiring full time`);
        }
      } catch (e) {
        console.warn("generateJobSearchQueries:", e.message);
      }
      if (profile?.search_queries?.length) {
        for (const q of profile.search_queries.slice(0, 2)) {
          extraPrompts.push(buildMinimalPrompt(q));
        }
      }

      for (const p of extraPrompts.slice(0, 6)) {
        await sleep(1200);
        try {
          const moreRaw = await runSearchPrompt(p, 10, 40000);
          allJobs.push(...parseJobsFromSearchResultsWithUrlFallback(moreRaw));
          allCitations.push(...moreRaw.map(r => r.url).filter(Boolean));
        } catch (e) {
          console.warn("Secondary search skipped:", e.message);
        }
      }
    }

    if (allJobs.length < 12) {
      try {
        const boardUrls = await discoverJobsFromBoardUrls(query);
        if (boardUrls.length) {
          const boardJobs = [];
          if (anakinScrapeSupported) {
            const scraped = await scrapeJobs(boardUrls.slice(0, 12));
            boardJobs.push(...scraped);
          }
          if (!boardJobs.length) {
            for (const url of boardUrls.slice(0, 12)) {
              boardJobs.push(createSyntheticJobFromUrl({ url }, url));
            }
          }
          allJobs.push(...boardJobs.filter(Boolean));
          allCitations.push(...boardUrls);
        }
      } catch (e) {
        console.warn("Board URL discovery fallback failed:", e.message);
      }
    }

    if (anakinScrapeSupported && allJobs.length) {
      const topUrls = [...new Set(allJobs.map(j => j.apply_link || j.url).filter(Boolean))].slice(0, 8);
      try {
        const scraped = await scrapeJobs(topUrls);
        if (scraped.length) {
          const scrapeMap = new Map(scraped.map(j => [(j.apply_link || j.url).trim(), j]));
          allJobs = allJobs.map(job => {
            const url = (job.apply_link || job.url || "").trim();
            const scrapedJob = scrapeMap.get(url);
            return scrapedJob ? mergeScrapedJob(job, scrapedJob) : job;
          });
        }
      } catch (e) {
        console.warn("scrapeJobs enrich:", e.message);
      }
    }
    allJobs = allJobs.filter(isValidJob).map(normalizeJob);
    allJobs = dedupeJobs(allJobs);
    allJobs.forEach(job => {
      job.score = scoreJob(job, query, profile);
    });
    allJobs.sort((a, b) => b.score - a.score);

    console.log(`agenticSearch: found ${allJobs.length} jobs for "${query}"`);

    return {
      summary:
        allJobs.length > 0
          ? `Found ${allJobs.length} jobs for "${query}" across LinkedIn, Wellfound, Glassdoor, AngelList, Greenhouse${profile ? " + resume-tuned ranking" : ""
          }`
          : `No jobs parsed for "${query}" — try a different phrasing`,
      citations: [...new Set(allCitations)],
      jobs: allJobs,
      results: allJobs
    };
  } catch (e) {
    console.error("agenticSearch error:", e.message);
    return { summary: "Search failed", citations: [], jobs: [], results: [] };
  }
}

// ─────────────────────────────────────────────────────────────
// SEARCH FRESH JOBS
// ─────────────────────────────────────────────────────────────

export async function searchFreshJobs(
  role,
  location = "India"
) {
  try {
    const result =
      await agenticSearch(
        `${role} ${location}`
      );

    return result.jobs.filter(
      job => job.fresh
    );
  } catch (e) {
    console.error(
      "searchFreshJobs error:",
      e.message
    );

    return [];
  }
}

// ─────────────────────────────────────────────────────────────
// SCRAPE LINKEDIN
// ─────────────────────────────────────────────────────────────

export async function scrapeLinkedIn(
  sessionId,
  searchQuery
) {
  if (!anakinScrapeSupported) {
    return "";
  }

  try {
    const url =
      `https://www.linkedin.com/jobs/search/?keywords=${encodeURIComponent(
        searchQuery
      )}&location=India`;

    const data = await submitAndPoll(
      "/scrape",
      {
        url,
        session_id: sessionId,
        formats: ["markdown"],
        browser: true
      }
    );

    return data.markdown || "";
  } catch (e) {
    console.error(
      "scrapeLinkedIn error:",
      e.message
    );

    return "";
  }
}

// ─────────────────────────────────────────────────────────────
// CRAWL COMPANY
// ─────────────────────────────────────────────────────────────

export async function crawlCompany(
  companyUrl
) {
  try {
    const data = await submitAndPoll(
      "/crawl",
      {
        url: companyUrl,
        limit: 10,
        formats: ["markdown"]
      },
      60000
    );

    return (
      data.pages ||
      data.results ||
      []
    );
  } catch (e) {
    console.error(
      "crawlCompany error:",
      e.message
    );

    return [];
  }
}
// ─────────────────────────────────────────────────────────────
// SCRAPE SINGLE JOB DETAIL
// ─────────────────────────────────────────────────────────────

export async function scrapeJobDetail(url) {
  if (!url) {
    return "";
  }

  if (!anakinScrapeSupported) {
    console.warn(
      "scrapeJobDetail skipped because scrape API unsupported"
    );

    return "";
  }

  try {
    const data = await submitAndPoll(
      "/scrape",
      {
        url,
        formats: ["markdown"],
        browser: true
      },
      60000
    );

    return (
      data.markdown ||
      data.content ||
      ""
    );
  } catch (e) {
    console.error(
      "scrapeJobDetail error:",
      e.message
    );

    return "";
  }
}

// ─────────────────────────────────────────────────────────────
// TEST API KEY
// ─────────────────────────────────────────────────────────────

export async function testApiKey() {
  try {
    const res = await fetch(
      `${BASE}/search`,
      {
        method: "POST",

        headers: headers(),

        body: JSON.stringify({
          prompt:
            "Software engineer jobs India",
          limit: 1
        })
      }
    );

    const data = await res.json();

    console.log(
      "API test:",
      JSON.stringify(data).slice(0, 200)
    );

    return {
      ok: res.ok,
      status: res.status,
      data
    };
  } catch (e) {
    console.error(
      "API test failed:",
      e.message
    );

    return {
      ok: false,
      error: e.message
    };
  }
}

// ─────────────────────────────────────────────────────────────
// ANAKIN WIRE — Pre-built job scrapers (fewer calls, structured data)
// Endpoint: POST /v1/wire/{wire-id}
// ─────────────────────────────────────────────────────────────

const WIRE_BASE = "https://api.anakin.io/v1/wire";

/**
 * Call a single Anakin Wire endpoint and normalize to job objects.
 * Wire IDs visible in dashboard: indeed, joblcy, remoteok, weworkremotely
 */
async function callWire(wireId, actionId, params = {}) {
  try {
    const endpoint = actionId ? `${WIRE_BASE}/${wireId}/${actionId}` : `${WIRE_BASE}/${wireId}`;
    const res = await fetch(endpoint, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(30000)
    });
    if (!res.ok) {
      const txt = await res.text();
      console.warn(`Wire [${wireId}/${actionId}] ${res.status}:`, txt.slice(0, 120));
      return [];
    }
    const data = await res.json();
    const raw = Array.isArray(data) ? data :
      (Array.isArray(data.results) ? data.results :
        (Array.isArray(data.data) ? data.data :
          (Array.isArray(data.jobs) ? data.jobs : [])));

    return raw.map(item => ({
      title: item.title || item.job_title || item.position || "",
      company: item.company || item.employer || item.company_name || "See listing",
      location: item.location || item.region || "Remote",
      salary: item.salary || item.salary_min || item.compensation || "Competitive",
      skills: Array.isArray(item.tags) ? item.tags : (Array.isArray(item.skills) ? item.skills : []),
      experience: item.experience || "",
      job_type: item.job_type || item.type || (["remoteok", "weworkremotely", "joblcy"].includes(wireId) ? "Remote" : "Full-time"),
      posted_date: item.date || item.posted_at || item.published_at || null,
      apply_link: item.url || item.apply_link || item.application_url || item.link || "#",
      url: item.url || item.apply_link || item.link || "#",
      source: wireId === "indeed" ? "indeed.com" :
        wireId === "joblcy" ? "jobicy.com" :
          wireId === "remoteok" ? "remoteok.com" :
            wireId === "weworkremotely" ? "weworkremotely.com" : wireId,
      snippet: item.description || item.snippet || item.summary || "",
      description: item.description || item.snippet || item.summary || "",
      fresh: isFreshJob(item.date || item.posted_at || null),
      _wire: true
    })).filter(j => j.title && j.apply_link && j.apply_link !== "#");
  } catch (e) {
    console.warn(`Wire [${wireId}/${actionId}] error:`, e.message);
    return [];
  }
}

/**
 * Fetch jobs from all Wire sources in parallel for a given query.
 * 4 sources × 1 call each = 4 total Wire calls instead of many agenticSearch calls.
 */
export async function fetchWireJobs(query = "", location = "India") {
  const q = query.trim();
  // Extract first 1-2 words as a tag (for RemoteOK/Joblcy tag-based filtering)
  const tag = q.split(/\s+/).slice(0, 2).join("-").toLowerCase().replace(/[^a-z0-9-]/g, "");

  const [indeedRes, joblcyRes, remoteokRes, wwrRes] = await Promise.allSettled([
    callWire("indeed", "in_search_jobs", { query: q, location }),
    callWire("joblcy", "jocy_search_jobs", { query: q, tag, region: "worldwide" }), // guessed actionIDs
    callWire("remoteok", "ro_search_jobs", { tag }),
    callWire("weworkremotely", "wwr_search", { query: q })
  ]);

  const wire = [
    ...(indeedRes.status === "fulfilled" ? indeedRes.value : []),
    ...(joblcyRes.status === "fulfilled" ? joblcyRes.value : []),
    ...(remoteokRes.status === "fulfilled" ? remoteokRes.value : []),
    ...(wwrRes.status === "fulfilled" ? wwrRes.value : [])
  ];

  console.log(`Wire: indeed=${indeedRes.value?.length ?? "err"} joblcy=${joblcyRes.value?.length ?? "err"} remoteok=${remoteokRes.value?.length ?? "err"} wwr=${wwrRes.value?.length ?? "err"} total=${wire.length}`);
  return dedupeJobs(wire);
}

/**
 * Combined search: Wire (4 parallel, structured) + 1 agenticSearch for Indian boards.
 * Replaces 6-8 agenticSearch calls with 5 total calls. Better data, less quota used.
 */
export async function wireSearch(query, options = {}) {
  const profile = options.resumeProfile || null;

  // Run Wire calls + one agenticSearch concurrently
  const [wireResult, searchResult] = await Promise.allSettled([
    fetchWireJobs(query, "India"),
    agenticSearch(query, { ...options, _skipWire: true })
  ]);

  const wire = wireResult.status === "fulfilled" ? wireResult.value : [];
  const search = searchResult.status === "fulfilled" ? searchResult.value : { jobs: [], citations: [], summary: "" };

  // Merge: Wire gets +5 bonus since data is more accurate/structured
  const wireScored = wire.map(j => ({ ...normalizeJob(j), score: scoreJob(j, query, profile) + 5 }));
  const searchScored = (search.jobs || []).map(j => ({ ...j, score: scoreJob(j, query, profile) }));

  let merged = dedupeJobs([...wireScored, ...searchScored]);
  merged.sort((a, b) => (b.score || 0) - (a.score || 0));

  console.log(`wireSearch: ${wire.length} Wire + ${(search.jobs || []).length} Search = ${merged.length} merged for "${query}"`);

  return {
    jobs: merged,
    results: merged,
    citations: search.citations || [],
    summary: merged.length > 0
      ? `Found ${merged.length} jobs for "${query}" — Wire: Indeed, Joblcy, RemoteOK, WWR + Anakin Search: Naukri, LinkedIn, Wellfound`
      : `No jobs found for "${query}". Try different keywords.`
  };
}
