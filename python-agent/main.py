"""Autonomous Lead Enrichment Agent (Python CLI companion)."""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import re
from typing import List, Literal, Optional
from urllib.parse import urljoin, urlparse

from bs4 import BeautifulSoup
from dotenv import load_dotenv
from openai import OpenAI
from playwright.async_api import async_playwright
from pydantic import BaseModel, Field

load_dotenv()

TARGET_SUBPATHS = ("/about", "/company", "/team", "/leadership", "/contact", "/pricing")
EMAIL_RE = re.compile(r"[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}")


class LeadershipMember(BaseModel):
    name: str
    role: str
    linkedin_url: Optional[str] = None
    source: Literal["website", "search"] = "website"


class CompanyIntelligence(BaseModel):
    domain: str
    company_name: str
    overview: str = Field(description="Concise 2-sentence summary of what they do.")
    target_audience: str = Field(description="Ideal Customer Profile (ICP).")
    contact_points: List[str] = Field(default_factory=list)
    leadership: List[LeadershipMember] = Field(default_factory=list)
    confidence_score: float = Field(ge=0.0, le=1.0)


def clean_html(html: str) -> tuple[str, list[str], list[str]]:
    soup = BeautifulSoup(html, "html.parser")
    emails = set(EMAIL_RE.findall(soup.get_text(" ")))
    linkedin_urls = {
        a["href"].split("?")[0]
        for a in soup.find_all("a", href=True)
        if "linkedin.com/" in a["href"].lower()
    }
    for tag in soup(["script", "style", "noscript", "svg", "nav", "footer", "iframe"]):
        tag.decompose()
    lines = [
        line.strip()
        for line in soup.get_text("\n").splitlines()
        if len(line.strip()) > 3
    ]
    return "\n".join(lines)[:9000], sorted(emails)[:10], sorted(linkedin_urls)[:10]


async def crawl_domain(domain: str) -> dict:
    base_url = f"https://{domain.strip().lstrip('https://').lstrip('http://').rstrip('/')}"
    collected_text: list[str] = []
    all_emails: set[str] = set()
    all_linkedin: set[str] = set()

    async with async_playwright() as p:
        browser = await p.chromium.launch(headless=True)
        context = await browser.new_context()
        page = await context.new_page()

        try:
            await page.goto(base_url, wait_until="domcontentloaded", timeout=15000)
            html = await page.content()
            text, emails, linkedin = clean_html(html)
            collected_text.append(f"=== / ===\n{text}")
            all_emails.update(emails)
            all_linkedin.update(linkedin)

            soup = BeautifulSoup(html, "html.parser")
            origin = f"{urlparse(page.url).scheme}://{urlparse(page.url).netloc}"
            candidate_urls = [urljoin(origin, path) for path in TARGET_SUBPATHS]

            for a in soup.find_all("a", href=True):
                href = urljoin(origin, a["href"])
                if href.startswith(origin) and any(k in href.lower() for k in TARGET_SUBPATHS):
                    if href not in candidate_urls:
                        candidate_urls.insert(0, href)

            for sub_url in candidate_urls[:4]:
                try:
                    resp = await page.goto(sub_url, wait_until="domcontentloaded", timeout=10000)
                    if resp and resp.ok:
                        sub_html = await page.content()
                        s_text, s_emails, s_li = clean_html(sub_html)
                        collected_text.append(f"=== {urlparse(sub_url).path} ===\n{s_text[:2500]}")
                        all_emails.update(s_emails)
                        all_linkedin.update(s_li)
                except Exception:
                    continue
        finally:
            await browser.close()

    return {
        "domain": domain,
        "context": "\n\n".join(collected_text)[:12000],
        "emails": sorted(all_emails),
        "linkedin": sorted(all_linkedin),
    }


def extract_with_llm(bundle: dict) -> CompanyIntelligence:
    api_key = os.getenv("OPENAI_API_KEY")
    if not api_key:
        raise RuntimeError("OPENAI_API_KEY is required in .env to run LLM extraction.")

    client = OpenAI(api_key=api_key)
    completion = client.beta.chat.completions.parse(
        model=os.getenv("OPENAI_MODEL", "gpt-4o-mini"),
        messages=[
            {
                "role": "system",
                "content": "Extract strictly factual B2B lead intelligence from the cleaned site text.",
            },
            {
                "role": "user",
                "content": (
                    f"Domain: {bundle['domain']}\n"
                    f"Emails: {', '.join(bundle['emails'])}\n"
                    f"LinkedIn URLs: {', '.join(bundle['linkedin'])}\n\n"
                    f"{bundle['context']}"
                ),
            },
        ],
        response_format=CompanyIntelligence,
    )
    parsed = completion.choices[0].message.parsed
    assert parsed is not None
    return parsed


async def main() -> None:
    parser = argparse.ArgumentParser(description="Autonomous Lead Enrichment Agent")
    parser.add_argument(
        "--domains",
        nargs="+",
        default=["postman.com", "supabase.com", "vapi.ai"],
        help="Target company domains",
    )
    parser.add_argument("--out", default="output.json", help="Output JSON file path")
    args = parser.parse_args()

    results = []
    for domain in args.domains:
        try:
            bundle = await crawl_domain(domain)
            intel = extract_with_llm(bundle)
            results.append(intel.model_dump())
            print(f"[OK] {domain} (confidence={intel.confidence_score})")
        except Exception as exc:
            print(f"[ERR] {domain}: {exc}")
            results.append({"domain": domain, "error": str(exc)})

    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(results, f, indent=2)
    print(f"Saved {len(results)} records to {args.out}")


if __name__ == "__main__":
    asyncio.run(main())
