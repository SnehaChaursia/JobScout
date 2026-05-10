// ─── Groq AI Service ──────────────────────────────────────────────
// Powers resume matching, query expansion, and profile extraction for JobScout

import Groq from "groq-sdk";

export const GROQ_MODEL =
  process.env.GROQ_MODEL || "llama-3.3-70b-versatile";

let groq;
const getGroq = () => {
  if (!groq) groq = new Groq({ apiKey: process.env.GROQ_API_KEY });
  return groq;
};

/** Strip markdown fences and extract first JSON object/array from LLM output */
export function parseJsonFromLlm(content) {
  if (!content || typeof content !== "string") return null;
  let s = content.trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  const objStart = s.indexOf("{");
  const arrStart = s.indexOf("[");
  let start = -1;
  if (objStart >= 0 && (arrStart < 0 || objStart < arrStart)) start = objStart;
  else if (arrStart >= 0) start = arrStart;
  if (start >= 0) s = s.slice(start);
  try {
    return JSON.parse(s);
  } catch {
    const endObj = s.lastIndexOf("}");
    const endArr = s.lastIndexOf("]");
    const end = Math.max(endObj, endArr);
    if (end > 0) {
      try {
        return JSON.parse(s.slice(0, end + 1));
      } catch {
        /* ignore */
      }
    }
  }
  return null;
}

async function chatJson(systemHint, userContent, maxTokens = 800) {
  const chat = await getGroq().chat.completions.create({
    model: GROQ_MODEL,
    messages: [
      ...(systemHint
        ? [{ role: "system", content: systemHint }]
        : []),
      { role: "user", content: userContent }
    ],
    max_tokens: maxTokens,
    temperature: 0.2
  });
  const raw = chat.choices[0]?.message?.content || "";
  return parseJsonFromLlm(raw);
}

function cleanCompanyText(text = "") {
  return String(text)
    .replace(/^#\s*https?:\/\/\S+/gmi, "")
    .replace(/\b(download|learn more|click to expand)\b/gi, " ")
    .replace(/\b([A-Z][A-Z0-9&.-]{1,12})(\s+\1\b)+/g, "$1")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[;:,.!?-]\s*/, "");
}

function inferIndustry(text = "") {
  const low = text.toLowerCase();
  if (/\b(credit|loan|payment|upi|bank|card|financial|finance|wealth|invest)\b/.test(low)) return "Fintech / financial services";
  if (/\b(food|restaurant|delivery|grocery|quick commerce)\b/.test(low)) return "Food, delivery, or commerce";
  if (/\b(saas|software|api|developer|cloud|data|ai|platform)\b/.test(low)) return "Software / technology";
  if (/\b(hotel|travel|flight|stay|trip)\b/.test(low)) return "Travel / hospitality";
  if (/\b(health|doctor|clinic|medicine|patient)\b/.test(low)) return "Healthcare";
  if (/\b(education|learning|student|course)\b/.test(low)) return "Education";
  return "";
}

function inferProducts(text = "") {
  const low = text.toLowerCase();
  const products = [];
  if (/\b(credit card|card)\b/.test(low)) products.push("Credit card services");
  if (/\b(payment|pay|upi)\b/.test(low)) products.push("Payments");
  if (/\b(reward|cashback|coins?)\b/.test(low)) products.push("Rewards");
  if (/\b(loan|credit line|borrow)\b/.test(low)) products.push("Credit / loans");
  if (/\b(app|mobile app)\b/.test(low)) products.push("Mobile app");
  if (/\b(platform|api|dashboard)\b/.test(low)) products.push("Software platform");
  return [...new Set(products)].slice(0, 5);
}

function inferTechStack(text = "") {
  const low = text.toLowerCase();
  const stack = [];
  if (/\b(app|mobile|android|ios)\b/.test(low)) stack.push("Mobile app");
  if (/\b(payment|upi|card|wallet|checkout)\b/.test(low)) stack.push("Payments infrastructure");
  if (/\b(ai|machine learning|personalisation|recommendation)\b/.test(low)) stack.push("AI / personalization");
  if (/\b(platform|api|dashboard|analytics)\b/.test(low)) stack.push("Web platform");
  if (/\b(security|trust|risk|fraud)\b/.test(low)) stack.push("Risk and security systems");
  return [...new Set(stack)].slice(0, 6);
}

function inferCulture(text = "", industry = "") {
  const low = text.toLowerCase();
  if (/\b(member|exclusive|trustworthy|creditworthy|clarity|crafted|premium)\b/.test(low)) {
    return "Brand-led, trust-focused, and premium user-experience oriented.";
  }
  if (/\b(fast|instant|quick|delivery|growth|scale)\b/.test(low)) {
    return "Fast-moving, execution-focused, and growth oriented.";
  }
  if (/software|technology|platform/i.test(industry)) {
    return "Product and engineering-led culture with focus on scalable digital systems.";
  }
  return "Company culture is not explicitly published on the scraped pages.";
}

function inferSize(text = "") {
  const low = text.toLowerCase();
  const employeeMatch = low.match(/(\d{2,6})\+?\s+(employees|people|team members)/i);
  if (employeeMatch) return `${employeeMatch[1]}+ employees`;
  if (/\b(unicorn|large scale|millions of users|million members|pan india|global)\b/.test(low)) {
    return "Large company / scale-up";
  }
  if (/\b(startup|early stage|seed|series a)\b/.test(low)) return "Startup / early-stage";
  return "Not publicly stated";
}

function inferFunding(text = "") {
  const low = text.toLowerCase();
  const fundingMatch = text.match(/(\$|₹|rs\.?)\s?\d[\d,.]*\s?(million|billion|crore|cr|m|bn)/i);
  if (fundingMatch) return fundingMatch[0];
  if (/\b(unicorn)\b/.test(low)) return "Known as a unicorn; exact funding not on scraped page";
  if (/\b(series\s+[a-f]|seed funded|raised)\b/i.test(text)) {
    const round = text.match(/\b(series\s+[a-f]|seed funded|raised)\b[^.]{0,90}/i);
    return round?.[0] || "Funding mentioned, amount not clear";
  }
  return "Not publicly stated on scraped pages";
}

function inferPros(text = "", industry = "") {
  const pros = [];
  if (industry) pros.push(`Clear focus in ${industry.toLowerCase()}`);
  if (/\b(members-only|exclusive|premium|creditworthy|trustworthy)\b/i.test(text)) {
    pros.push("Strong positioning around trusted, high-intent users");
  }
  if (/\b(app|mobile)\b/i.test(text)) pros.push("Consumer-facing product with visible app experience");
  if (/\b(financial progress|rewards|cashback|payment|credit)\b/i.test(text)) {
    pros.push("Business model connects everyday financial activity with rewards or value-added services");
  }
  pros.push("Official website provides enough signal to prepare company-specific interview answers");
  return [...new Set(pros)].slice(0, 4);
}

function inferCons(text = "") {
  const cons = [];
  if (!/employees|team|people|hiring/i.test(text)) cons.push("Team size and hiring details are not clearly visible on the scraped pages");
  if (!/funding|raised|investor|series|valuation/i.test(text)) cons.push("Funding information is not clearly stated on the official pages");
  if (!/engineering|stack|technology|developer|api/i.test(text)) cons.push("Tech stack is inferred because the website does not publish detailed engineering information");
  cons.push("Validate culture and role expectations through reviews, interviews, and current job posts");
  return [...new Set(cons)].slice(0, 4);
}

function normalizeCompanyAnalysis(raw = {}, crawledMarkdown = "", companyName = "") {
  const text = cleanCompanyText(crawledMarkdown);
  const industry = raw.industry || raw.category || inferIndustry(text);
  const products = Array.isArray(raw.products) && raw.products.length ? raw.products : inferProducts(text);
  const techStack = Array.isArray(raw.tech_stack) && raw.tech_stack.length ? raw.tech_stack : inferTechStack(text);
  const fallbackSummary =
    text
      .split(/(?<=[.!?])\s+/)
      .map(s => s.trim())
      .find(s => s.length > 35 && s.length < 260) ||
    text.slice(0, 220) ||
    companyName;
  const summary = raw.summary || fallbackSummary;

  return {
    summary,
    what_it_does: raw.what_it_does || raw.business || summary,
    industry: industry || "Not clearly stated",
    products: products.length ? products : ["Not clearly listed"],
    customers: raw.customers || raw.target_customers || (/\bcreditworthy\b/i.test(text) ? "Creditworthy consumers / members" : "Not clearly stated"),
    tech_stack: techStack.length ? techStack : ["Not published"],
    culture: raw.culture || inferCulture(text, industry),
    size: raw.size || inferSize(text),
    funding: raw.funding || inferFunding(text),
    pros: Array.isArray(raw.pros) && raw.pros.length ? raw.pros : inferPros(text, industry),
    cons: Array.isArray(raw.cons) && raw.cons.length ? raw.cons : inferCons(text),
    verdict: raw.verdict || "Use this intel as a starting point and verify details against current interviews and job posts."
  };
}

function fallbackCompanyAnalysis(crawledMarkdown, companyName) {
  const text = cleanCompanyText(crawledMarkdown);
  const sentences = text
    .split(/(?<=[.!?])\s+/)
    .map(s => s.trim())
    .filter(s => s.length > 35 && s.length < 260);
  const summary = sentences[0] || text.slice(0, 220) || companyName;
  const doesSentence =
    sentences.find(s => /\b(is|helps|enables|provides|offers|builds|makes|connects)\b/i.test(s)) ||
    summary;

  return normalizeCompanyAnalysis({
    summary,
    what_it_does: doesSentence,
    verdict: summary ? "Review the company website and role details before applying." : ""
  }, crawledMarkdown, companyName);
}

// ── Resume → structured profile for search + ranking ───────────────
// ── Apply guidance: what to search & how to pitch ──────────────────
export async function suggestApplyGuidance(resumeText) {
  if (!resumeText?.trim()) return null;
  const text = resumeText.slice(0, 4000);
  const parsed = await chatJson(
    "You output only valid JSON.",
    `You are a career coach. Read this resume and advise job search on Indian tech boards (Naukri, LinkedIn, Wellfound, Cutshort, Instahyre).

RESUME:
${text}

Return ONLY JSON:
{
  "pitch": "2-3 sentences: candidate positioning for applications",
  "best_search_queries": [
    { "query": "exact search phrase for JobScout", "reason": "why this surfaces strong fits", "priority": 1 }
  ],
  "apply_tips": ["3-5 short actionable bullets for applying"],
  "highlight_in_cover": ["2-4 achievements or skills to emphasize"]
}
Rules: best_search_queries max 6 items, priority 1=best. Queries must be concrete role + skill + India/context where relevant.`
  );

  if (!parsed || typeof parsed !== "object") return null;
  return {
    pitch: String(parsed.pitch || ""),
    best_search_queries: Array.isArray(parsed.best_search_queries)
      ? parsed.best_search_queries.slice(0, 6)
      : [],
    apply_tips: Array.isArray(parsed.apply_tips) ? parsed.apply_tips.map(String) : [],
    highlight_in_cover: Array.isArray(parsed.highlight_in_cover)
      ? parsed.highlight_in_cover.map(String)
      : []
  };
}

export async function extractResumeJobProfile(resumeText) {
  if (!resumeText?.trim()) return null;
  const text = resumeText.slice(0, 4500);
  const parsed = await chatJson(
    "You output only valid JSON. No markdown.",
    `Extract structured job-search signals from this resume for matching tech jobs in India.

RESUME:
${text}

Return ONLY this JSON shape:
{
  "headline": "one-line professional headline",
  "skills": ["skill1", "skill2", ... up to 25 distinct technical/professional skills],
  "locations": ["cities or Remote if stated"],
  "seniority": "intern|junior|mid|senior|lead|staff",
  "years_experience_estimate": number or null,
  "salary_keywords": ["any LPA/lakh/crore expectations mentioned"],
  "search_queries": ["3 to 5 short job search phrases", "that would find this candidate best roles on job boards"]
}`
  );

  if (!parsed || typeof parsed !== "object") return null;
  return {
    headline: String(parsed.headline || "").slice(0, 200),
    skills: Array.isArray(parsed.skills) ? parsed.skills.map(String).slice(0, 25) : [],
    locations: Array.isArray(parsed.locations) ? parsed.locations.map(String).slice(0, 8) : [],
    seniority: String(parsed.seniority || "mid"),
    years_experience_estimate:
      typeof parsed.years_experience_estimate === "number"
        ? parsed.years_experience_estimate
        : null,
    salary_keywords: Array.isArray(parsed.salary_keywords)
      ? parsed.salary_keywords.map(String).slice(0, 5)
      : [],
    search_queries: Array.isArray(parsed.search_queries)
      ? parsed.search_queries.map(String).slice(0, 6)
      : []
  };
}

// ── 1. Match resume against a single job description ─────────────
export async function matchResumeToJob(resumeText, jobDescription) {
  const parsed = await chatJson(
    "You output only valid JSON. No markdown or prose outside JSON.",
    `You are a senior technical recruiter. Score how well the candidate fits the role.

RESUME:
${String(resumeText).slice(0, 3500)}

JOB DESCRIPTION (may be partial):
${String(jobDescription).slice(0, 4000)}

Return ONLY:
{
  "match_score": <integer 0-100>,
  "matched_skills": ["skills from resume that align with the job"],
  "missing_skills": ["important job requirements not evident in resume"],
  "verdict": "<one sentence>",
  "tip": "<one actionable application tip>"
}`
  );

  if (parsed && typeof parsed.match_score === "number") {
    return {
      match_score: Math.min(100, Math.max(0, Math.round(parsed.match_score))),
      matched_skills: Array.isArray(parsed.matched_skills) ? parsed.matched_skills : [],
      missing_skills: Array.isArray(parsed.missing_skills) ? parsed.missing_skills : [],
      verdict: String(parsed.verdict || ""),
      tip: String(parsed.tip || "")
    };
  }
  return {
    match_score: 0,
    verdict: "Could not analyze",
    matched_skills: [],
    missing_skills: [],
    tip: ""
  };
}

// ── 2. Analyze company culture from crawled pages ─────────────────
export async function analyzeCompany(crawledMarkdown, companyName) {
  let parsed = null;
  try {
    parsed = await chatJson(
      "You output only valid JSON.",
      `Analyze this company from website markdown.

COMPANY: ${companyName}
CONTENT:
${String(crawledMarkdown).slice(0, 4500)}

Return ONLY:
{
  "summary": "one line",
  "what_it_does": "plain English explanation of the business",
  "industry": "industry/category",
  "products": ["main products or services"],
  "customers": "who uses it",
  "tech_stack": ["..."],
  "culture": "short",
  "size": "estimate",
  "funding": "if mentioned",
  "pros": ["..."],
  "cons": ["..."],
  "verdict": "one line"
}`
    );
  } catch (err) {
    console.error("analyzeCompany error:", err.message);
  }

  if (parsed && typeof parsed === "object") {
    return normalizeCompanyAnalysis(parsed, crawledMarkdown, companyName);
  }
  return fallbackCompanyAnalysis(crawledMarkdown, companyName);
}

// ── 3. Generate optimized job search queries ─────────────────────
export async function generateJobSearchQueries(query) {
  const parsed = await chatJson(
    "You output only a JSON array of strings. No other text.",
    `Generate 4 distinct job search queries to find real job postings for: "${query}".
Match the user's role and industry (marketing, creative, HR, finance, tech, healthcare, etc.) — do NOT assume software engineering unless the query is technical.
Target India hiring on LinkedIn, Naukri, Glassdoor, Indeed, Internshala.
Prefer real company job postings and high-quality employer listings.
Return ONLY: ["query1", "query2", "query3", "query4"]`
  );

  if (Array.isArray(parsed) && parsed.length) {
    return parsed.map(String).filter(Boolean);
  }
  return [query];
}

// ── 4. Suggest top job roles from resume ───────────────────────────
export async function suggestRolesFromResume(resumeText) {
  const parsed = await chatJson(
    "You output only valid JSON.",
    `Suggest the 5 best job titles this candidate should search for.

RESUME:
${String(resumeText).slice(0, 3500)}

Return ONLY:
{
  "roles": [
    { "title": "", "reason": "", "match_pct": 0 }
  ],
  "strengths": ["..."],
  "experience_level": "Junior|Mid|Senior|Lead"
}`
  );

  if (parsed?.roles?.length) {
    return {
      roles: parsed.roles,
      strengths: Array.isArray(parsed.strengths) ? parsed.strengths : [],
      experience_level: parsed.experience_level || "Mid"
    };
  }
  return {
    roles: [
      {
        title: "Software Engineer",
        reason: "General fit",
        match_pct: 70
      }
    ],
    strengths: [],
    experience_level: "Mid"
  };
}

// ── 5. Batch match resume against multiple jobs ───────────────────
export async function batchMatchJobs(resumeText, jobs) {
  const jobSlice = jobs.slice(0, 15);
  const jobsSummary = jobSlice
    .map(
      (j, i) =>
        `[${i + 1}] Title: ${j.title || "Unknown"} | Company: ${j.company || "Unknown"} | Location: ${j.location || ""}
Skills listed: ${(j.skills || []).join(", ") || "none"}
Text: ${(j.description || j.snippet || j.title || "").slice(0, 280)}`
    )
    .join("\n\n");

  const parsed = await chatJson(
    "You output only valid JSON array. Score objectively from resume evidence.",
    `Score how well this resume fits EACH job. Use the full 0-100 range; do not inflate scores.

RESUME:
${String(resumeText).slice(0, 3000)}

JOBS (same order as below — ${jobSlice.length} jobs):
${jobsSummary}

Return ONLY a JSON array of exactly ${jobSlice.length} objects in order [1]..[${jobSlice.length}]:
[
  { "match_score": 0, "verdict": "short", "key_match": "top aligned skills", "gap": "main gap" }
]

Rules:
- match_score reflects skill overlap, seniority fit, and domain match.
- If the job is unrelated to the resume, use a low score (0-35).`
  );

  let results = Array.isArray(parsed) ? parsed : null;
  if (!results || results.length !== jobSlice.length) {
    results = jobSlice.map(j => ({
      match_score: resumeKeywordOverlap(resumeText, j),
      verdict: "Heuristic match",
      key_match: "",
      gap: ""
    }));
  }

  const merged = jobSlice.map((job, i) => {
    const r = results[i] || {};
    let score = Number(r.match_score);
    if (!Number.isFinite(score)) score = resumeKeywordOverlap(resumeText, job);
    score = Math.min(100, Math.max(0, Math.round(score)));
    return {
      ...job,
      match_score: score,
      verdict: String(r.verdict || ""),
      key_match: String(r.key_match || ""),
      gap: String(r.gap || "")
    };
  });

  merged.sort((a, b) => (b.match_score || 0) - (a.match_score || 0));
  return merged;
}

/** Deterministic overlap when LLM JSON fails — keeps demo usable */
function resumeKeywordOverlap(resumeText, job) {
  const r = resumeText.toLowerCase();
  const blob = `${job.title || ""} ${(job.skills || []).join(" ")} ${job.snippet || ""} ${job.description || ""}`.toLowerCase();
  const tokens = r.split(/[^a-z0-9+#.]+/).filter(t => t.length > 2);
  const seen = new Set();
  const tech = tokens.filter(t => {
    if (seen.has(t)) return false;
    seen.add(t);
    return blob.includes(t);
  });
  return Math.min(95, 25 + tech.length * 12);
}
