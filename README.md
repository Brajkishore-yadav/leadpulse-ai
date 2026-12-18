# LeadPulse AI — Autonomous Lead Enrichment Agent

A production-grade full-stack **Next.js (App Router + TypeScript + Tailwind CSS)** web application and companion **Python Playwright + Pydantic CLI agent** for autonomous B2B lead enrichment.

## Features Implemented
1. **Automated Browsing & Subpage Discovery**: Crawls target homepages and automatically discovers & fetches `/about`, `/team`, `/company`, `/leadership`, `/contact`, and `/pricing` pages with headless/reader fallback for JS-rendered SPAs.
2. **Context Pre-Processing & Token Optimization**: Strips `<script>`, `<style>`, `<svg>`, `<nav>`, `<footer>`, and cookie banners while preserving JSON-LD, meta tags, `mailto:` emails, and LinkedIn URLs—typically reducing token volume by 80–95%.
3. **Structured Output Extraction**: Uses strict Zod schemas (and Pydantic in `python-agent/`) to extract:
   - `companyName`
   - `overview` (2-sentence summary)
   - `targetAudience` (ICP)
   - `contactPoints` (public emails)
   - `leadership` (name, role, LinkedIn URL, source)
   - `confidenceScore` (`0.0` – `1.0`)
4. **Resilience & Fallbacks**: Per-domain error isolation for 404s, 403 bot walls, timeouts, and DNS errors. Supports OpenAI, Groq, Anthropic, Gemini, and a zero-key Live DOM + JSON-LD fallback.
5. **Bonus Capabilities**:
   - External LinkedIn search enrichment (Tavily, SerpAPI, or DuckDuckGo HTML fallback).
   - Real-time Server-Sent Events (SSE) progress streaming.
   - Token savings % and estimated USD API cost telemetry per domain.
   - One-click `output.json` and `output.csv` export.

## Local Development (Next.js)
```bash
cp .env.example .env.local
npm install
npm run dev
```
Open [http://localhost:3000](http://localhost:3000).

## Python CLI Companion (`python-agent/`)
```bash
cd python-agent
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
playwright install chromium
python main.py --domains postman.com supabase.com vapi.ai --out output.json
```

## Deploy to Vercel
```bash
npx vercel login
npx vercel --prod
```
