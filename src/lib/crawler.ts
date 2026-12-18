import * as cheerio from "cheerio";
import { ExtractedSignals, optimizeHtmlToContext } from "./optimizer";
import { CrawlPageReport } from "./types";

const TARGET_SUBPATHS = [
  "/about",
  "/about-us",
  "/company",
  "/team",
  "/leadership",
  "/contact",
  "/contact-us",
  "/pricing",
];

const USER_AGENTS = [
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
];

export interface CrawledSiteBundle {
  domain: string;
  baseUrl: string;
  pages: CrawlPageReport[];
  signals: ExtractedSignals[];
  warnings: string[];
  totalRawBytes: number;
  totalCleanedBytes: number;
}

export function normalizeDomain(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .split("/")[0]
    .split("?")[0]
    .trim();
}

export function isValidDomain(domain: string): boolean {
  return /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/i.test(
    domain
  );
}

async function fetchWithTimeout(
  url: string,
  timeoutMs: number
): Promise<{
  ok: boolean;
  status: number | null;
  html: string;
  error?: string;
}> {
  const ua = USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)];
  try {
    const response = await fetch(url, {
      method: "GET",
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        "User-Agent": ua,
        Accept:
          "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
        "Cache-Control": "no-cache",
      },
    });

    const contentType = response.headers.get("content-type") || "";
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        html: "",
        error: `HTTP ${response.status} ${response.statusText}`,
      };
    }

    if (
      contentType &&
      !contentType.includes("text/html") &&
      !contentType.includes("application/xhtml")
    ) {
      return {
        ok: false,
        status: response.status,
        html: "",
        error: `Unsupported content-type: ${contentType}`,
      };
    }

    const html = await response.text();
    return { ok: true, status: response.status, html };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Network fetch failed";
    return {
      ok: false,
      status: null,
      html: "",
      error: message.includes("abort") || message.includes("timeout")
        ? `Request timed out after ${timeoutMs}ms`
        : message,
    };
  }
}

/**
 * Optional headless-browser / reader fallback for JS-heavy SPAs or 403 bot walls.
 * Uses Browserless.io if BROWSERLESS_API_KEY is set, otherwise falls back to r.jina.ai reader.
 */
async function fetchRenderedFallback(url: string): Promise<string | null> {
  const browserlessKey = process.env.BROWSERLESS_API_KEY;
  if (browserlessKey) {
    try {
      const res = await fetch(
        `https://chrome.browserless.io/content?token=${encodeURIComponent(browserlessKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url, waitForTimeout: 1500 }),
          signal: AbortSignal.timeout(15000),
        }
      );
      if (res.ok) {
        return await res.text();
      }
    } catch {
      // Fall through to Jina reader
    }
  }

  try {
    const jinaRes = await fetch(`https://r.jina.ai/${url}`, {
      signal: AbortSignal.timeout(10000),
      headers: { Accept: "text/plain" },
    });
    if (jinaRes.ok) {
      const text = await jinaRes.text();
      if (text && text.length > 150) {
        // Wrap plain markdown in minimal semantic HTML so optimizer handles it uniformly
        return `<html><head><title>${url}</title></head><body><main><p>${text
          .replace(/</g, "&lt;")
          .replace(/\n+/g, "</p><p>")}</p></main></body></html>`;
      }
    }
  } catch {
    // Ignore fallback failure
  }
  return null;
}

function discoverRelevantSubpages(
  homepageHtml: string,
  baseUrl: string,
  maxSubpages: number
): string[] {
  const $ = cheerio.load(homepageHtml);
  const origin = new URL(baseUrl).origin;
  const discovered = new Map<string, number>();

  $("a[href]").each((_, el) => {
    const href = $(el).attr("href")?.trim();
    if (!href || href.startsWith("#") || href.startsWith("mailto:") || href.startsWith("tel:")) {
      return;
    }

    try {
      const resolved = new URL(href, origin);
      if (resolved.origin !== origin) return;
      const path = resolved.pathname.toLowerCase().replace(/\/+$/, "") || "/";
      if (path === "/") return;

      const score = scoreSubpagePath(path, $(el).text().toLowerCase());
      if (score > 0) {
        const cleanUrl = `${origin}${path}`;
        const prev = discovered.get(cleanUrl) || 0;
        if (score > prev) discovered.set(cleanUrl, score);
      }
    } catch {
      // Ignore invalid URLs
    }
  });

  // Sort discovered links by relevance score
  const sorted = Array.from(discovered.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([url]) => url);

  // Add standard fallback subpaths if not enough were discovered
  for (const subpath of TARGET_SUBPATHS) {
    if (sorted.length >= maxSubpages + 2) break;
    const candidate = `${origin}${subpath}`;
    if (!sorted.includes(candidate)) {
      sorted.push(candidate);
    }
  }

  return sorted.slice(0, maxSubpages);
}

function scoreSubpagePath(path: string, linkText: string): number {
  const highPriority = ["about", "company", "team", "leadership", "founders"];
  const medPriority = ["contact", "pricing", "enterprise", "product", "customers"];

  for (const kw of highPriority) {
    if (path.includes(kw) || linkText.includes(kw)) return 3;
  }
  for (const kw of medPriority) {
    if (path.includes(kw) || linkText.includes(kw)) return 2;
  }
  return 0;
}

export async function crawlCompanyDomain(
  rawDomain: string,
  maxSubpages = 4
): Promise<CrawledSiteBundle> {
  const domain = normalizeDomain(rawDomain);
  const warnings: string[] = [];
  const pages: CrawlPageReport[] = [];
  const signals: ExtractedSignals[] = [];

  if (!isValidDomain(domain)) {
    return {
      domain,
      baseUrl: `https://${domain}`,
      pages: [],
      signals: [],
      warnings: [`Invalid domain format: "${rawDomain}"`],
      totalRawBytes: 0,
      totalCleanedBytes: 0,
    };
  }

  const baseUrl = `https://${domain}`;
  const homeStart = Date.now();
  let homeFetch = await fetchWithTimeout(baseUrl, 12000);

  // Try www. fallback if apex failed
  let activeBaseUrl = baseUrl;
  if (!homeFetch.ok && !domain.startsWith("www.")) {
    const wwwUrl = `https://www.${domain}`;
    const wwwFetch = await fetchWithTimeout(wwwUrl, 10000);
    if (wwwFetch.ok) {
      homeFetch = wwwFetch;
      activeBaseUrl = wwwUrl;
    }
  }

  // Bot blocker / JS-rendered SPA fallback
  if (!homeFetch.ok || homeFetch.html.length < 600) {
    const fallbackReason = homeFetch.error || "Minimal HTML shell detected (likely CSR/SPA)";
    const renderedHtml = await fetchRenderedFallback(activeBaseUrl);
    if (renderedHtml) {
      warnings.push(
        `Homepage used headless/reader fallback (${fallbackReason}).`
      );
      homeFetch = { ok: true, status: 200, html: renderedHtml };
    } else if (!homeFetch.ok) {
      warnings.push(`Homepage unreachable: ${homeFetch.error}`);
      pages.push({
        url: activeBaseUrl,
        path: "/",
        status: "error",
        statusCode: homeFetch.status,
        title: null,
        rawBytes: 0,
        cleanedChars: 0,
        durationMs: Date.now() - homeStart,
        error: homeFetch.error,
      });
      return {
        domain,
        baseUrl: activeBaseUrl,
        pages,
        signals,
        warnings,
        totalRawBytes: 0,
        totalCleanedBytes: 0,
      };
    }
  }

  const homeSignals = optimizeHtmlToContext(homeFetch.html);
  signals.push(homeSignals);
  pages.push({
    url: activeBaseUrl,
    path: "/",
    status: "ok",
    statusCode: homeFetch.status,
    title: homeSignals.title || domain,
    rawBytes: homeSignals.rawBytes,
    cleanedChars: homeSignals.cleanedMarkdown.length,
    durationMs: Date.now() - homeStart,
  });

  // Discover & crawl subpages concurrently
  const subpageUrls = discoverRelevantSubpages(
    homeFetch.html,
    activeBaseUrl,
    maxSubpages
  );

  const subpageResults = await Promise.all(
    subpageUrls.map(async (url) => {
      const start = Date.now();
      const path = new URL(url).pathname;
      const res = await fetchWithTimeout(url, 8000);
      if (!res.ok) {
        return {
          report: {
            url,
            path,
            status: "error" as const,
            statusCode: res.status,
            title: null,
            rawBytes: 0,
            cleanedChars: 0,
            durationMs: Date.now() - start,
            error: res.error,
          },
          extracted: null,
        };
      }
      const extracted = optimizeHtmlToContext(res.html);
      return {
        report: {
          url,
          path,
          status: "ok" as const,
          statusCode: res.status,
          title: extracted.title || path,
          rawBytes: extracted.rawBytes,
          cleanedChars: extracted.cleanedMarkdown.length,
          durationMs: Date.now() - start,
        },
        extracted,
      };
    })
  );

  for (const item of subpageResults) {
    pages.push(item.report);
    if (item.extracted) {
      signals.push(item.extracted);
    } else if (item.report.statusCode && item.report.statusCode !== 404) {
      warnings.push(
        `Subpage ${item.report.path} returned ${item.report.error || "error"}.`
      );
    }
  }

  const totalRawBytes = signals.reduce((sum, s) => sum + s.rawBytes, 0);
  const totalCleanedBytes = signals.reduce((sum, s) => sum + s.cleanedBytes, 0);

  return {
    domain,
    baseUrl: activeBaseUrl,
    pages,
    signals,
    warnings,
    totalRawBytes,
    totalCleanedBytes,
  };
}
