# 🚀 JobScout — AI Job Aggregator
> Built with Anakin API + Groq AI at Build with Anakin Hackathon 2026

## What it does
JobScout uses ALL 7 Anakin API features to aggregate, analyze, and match jobs from across the Indian job market.

| Anakin Feature | Used For |
|---|---|
| **Map** | Discover all job URLs on Naukri/Wellfound |
| **Web Scraper** | Bulk extract jobs with custom JSON schema |
| **URL Scraper** | Full job description deep dive |
| **Agentic Search** | Natural language job search across 20+ sources |
| **Browser Sessions** | Scrape LinkedIn behind login |
| **Crawl** | Company website deep dive |
| **Search API** | Real-time fresh job postings |

## Setup (5 minutes)

### 1. Install dependencies
```bash
npm install
```

### 2. Add API keys
```bash
cp .env.example .env
# Edit .env and add your keys:
# ANAKIN_API_KEY=your_key_here
# GROQ_API_KEY=your_key_here (free at groq.com)
```

### 3. Run
```bash
npm run dev
```

### 4. Open
```
http://localhost:3000
```

> **No API keys?** The app runs in Demo Mode with mock data automatically.

## Features
- 🔍 **Smart Search** — Search across Naukri, Wellfound, LinkedIn
- 🤖 **AI Search** — Natural language via Anakin Agentic Search
- 🔥 **Fresh Jobs** — Real-time postings via Anakin Search API
- 🏢 **Company Intel** — Crawl any company website for culture, stack, funding
- 📊 **Resume Match** — AI scores your resume against any job (Groq)

## Stack
- **Backend:** Node.js + Express
- **Frontend:** Vanilla HTML/CSS/JS
- **Scraping:** Anakin API (all 7 features)
- **AI:** Groq (free tier, llama3-8b)
