import * as cheerio from "cheerio";
import { LeadershipMember } from "./types";

/**
 * Bonus feature: External search integration (Tavily, SerpAPI, or DuckDuckGo HTML fallback)
 * to discover founder/leadership LinkedIn profile URLs when not found on the company website.
 */
export async function searchLeadershipProfiles(
  companyName: string,
  domain: string
): Promise<{ members: LeadershipMember[]; provider: string | null }> {
  const query = `site:linkedin.com/in/ "${companyName}" OR "${domain}" (Founder OR CEO OR CTO OR "Co-Founder")`;

  // 1. Tavily API
  if (process.env.TAVILY_API_KEY) {
    try {
      const res = await fetch("https://api.tavily.com/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(8000),
        body: JSON.stringify({
          api_key: process.env.TAVILY_API_KEY,
          query,
          max_results: 5,
          search_depth: "basic",
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          results?: Array<{ title?: string; url?: string; content?: string }>;
        };
        const members = parseSearchResultsToLeadership(data.results || []);
        if (members.length > 0) {
          return { members, provider: "tavily" };
        }
      }
    } catch {
      // Fall through to next provider
    }
  }

  // 2. SerpAPI
  if (process.env.SERPAPI_API_KEY) {
    try {
      const params = new URLSearchParams({
        q: query,
        api_key: process.env.SERPAPI_API_KEY,
        num: "5",
      });
      const res = await fetch(`https://serpapi.com/search.json?${params}`, {
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          organic_results?: Array<{ title?: string; link?: string; snippet?: string }>;
        };
        const normalized = (data.organic_results || []).map((r) => ({
          title: r.title,
          url: r.link,
          content: r.snippet,
        }));
        const members = parseSearchResultsToLeadership(normalized);
        if (members.length > 0) {
          return { members, provider: "serpapi" };
        }
      }
    } catch {
      // Fall through to DuckDuckGo HTML
    }
  }

  // 3. Zero-key DuckDuckGo HTML search fallback
  try {
    const ddgQuery = encodeURIComponent(
      `site:linkedin.com/in/ ${companyName} founder CEO`
    );
    const res = await fetch(`https://html.duckduckgo.com/html/?q=${ddgQuery}`, {
      signal: AbortSignal.timeout(7000),
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      },
    });
    if (res.ok) {
      const html = await res.text();
      const $ = cheerio.load(html);
      const items: Array<{ title?: string; url?: string; content?: string }> = [];
      $(".result").each((_, el) => {
        const title = $(el).find(".result__a").text().trim();
        const rawHref = $(el).find(".result__a").attr("href") || "";
        const snippet = $(el).find(".result__snippet").text().trim();
        const urlMatch = rawHref.match(/uddg=([^&]+)/);
        const decodedUrl = urlMatch ? decodeURIComponent(urlMatch[1]) : rawHref;
        if (decodedUrl.includes("linkedin.com/in/")) {
          items.push({ title, url: decodedUrl, content: snippet });
        }
      });
      const members = parseSearchResultsToLeadership(items);
      if (members.length > 0) {
        return { members, provider: "duckduckgo" };
      }
    }
  } catch {
    // Gracefully return empty if search is blocked/unavailable
  }

  return { members: [], provider: null };
}

function parseSearchResultsToLeadership(
  results: Array<{ title?: string; url?: string; content?: string }>
): LeadershipMember[] {
  const members: LeadershipMember[] = [];
  const seenUrls = new Set<string>();

  for (const item of results) {
    if (!item.url || !item.url.includes("linkedin.com/in/")) continue;
    const cleanUrl = item.url.split("?")[0].replace(/\/+$/, "");
    if (seenUrls.has(cleanUrl)) continue;
    seenUrls.add(cleanUrl);

    const title = (item.title || "").replace(/\s*\|\s*LinkedIn.*$/i, "").trim();
    const parts = title.split(/\s+[-–—]\s+/);
    const name = parts[0]?.trim();
    const role = parts[1]?.trim() || inferRoleFromText(item.content || title) || "Leadership";

    if (name && name.length >= 3 && name.length <= 50) {
      members.push({
        name,
        role: role.slice(0, 80),
        linkedinUrl: cleanUrl,
        source: "search",
      });
    }
    if (members.length >= 5) break;
  }

  return members;
}

function inferRoleFromText(text: string): string | null {
  const match = text.match(
    /\b(Co-?Founder(?:\s*&\s*(?:CEO|CTO|COO))?|Founder(?:\s*&\s*(?:CEO|CTO))?|Chief Executive Officer|CEO|CTO|COO|VP of [A-Za-z]+|Head of [A-Za-z]+)\b/i
  );
  return match ? match[0] : null;
}
