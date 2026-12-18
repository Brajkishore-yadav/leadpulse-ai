import * as cheerio from "cheerio";

export interface ExtractedSignals {
  title: string;
  metaDescription: string;
  ogDescription: string;
  ogSiteName: string;
  emails: string[];
  linkedinUrls: string[];
  jsonLdBlocks: string[];
  cleanedMarkdown: string;
  rawBytes: number;
  cleanedBytes: number;
}

const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const IGNORED_EMAIL_DOMAINS = [
  "example.com",
  "sentry.io",
  "wixpress.com",
  "w3.org",
  "schema.org",
  "yourdomain.com",
  "domain.com",
];

const LINKEDIN_REGEX =
  /https?:\/\/(?:www\.)?linkedin\.com\/(?:in|company)\/[a-zA-Z0-9\-_%]+/gi;

/**
 * Strips CSS, SVGs, scripts, and boilerplate navigation from raw HTML,
 * while preserving valuable structured signals (JSON-LD, meta tags, emails, LinkedIn URLs).
 */
export function optimizeHtmlToContext(html: string): ExtractedSignals {
  const rawBytes = Buffer.byteLength(html, "utf8");
  const $ = cheerio.load(html);

  const title = $("title").first().text().trim();
  const metaDescription =
    $('meta[name="description"]').attr("content")?.trim() || "";
  const ogDescription =
    $('meta[property="og:description"]').attr("content")?.trim() || "";
  const ogSiteName =
    $('meta[property="og:site_name"]').attr("content")?.trim() || "";

  // Extract JSON-LD before stripping scripts
  const jsonLdBlocks: string[] = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).text().trim();
    if (raw && raw.length < 4000) {
      try {
        const parsed = JSON.parse(raw);
        jsonLdBlocks.push(JSON.stringify(parsed));
      } catch {
        // Ignore malformed JSON-LD
      }
    }
  });

  // Extract mailto links and LinkedIn URLs before stripping nav/footer
  const emailSet = new Set<string>();
  const linkedinSet = new Set<string>();

  $('a[href^="mailto:"]').each((_, el) => {
    const href = $(el).attr("href") || "";
    const email = href.replace(/^mailto:/i, "").split("?")[0].trim().toLowerCase();
    if (isValidPublicEmail(email)) {
      emailSet.add(email);
    }
  });

  $("a[href]").each((_, el) => {
    const href = $(el).attr("href") || "";
    if (href.toLowerCase().includes("linkedin.com/")) {
      const cleaned = href.split("?")[0].replace(/\/+$/, "");
      if (cleaned.startsWith("http")) {
        linkedinSet.add(cleaned);
      }
    }
  });

  // Strip heavy non-content elements
  $(
    "script, style, noscript, svg, iframe, canvas, video, audio, picture, source, link, meta"
  ).remove();

  // Extract emails & LinkedIn URLs from body text before removing nav/footer
  const fullBodyText = $("body").text() || "";
  const matchedEmails = fullBodyText.match(EMAIL_REGEX) || [];
  for (const email of matchedEmails) {
    const normalized = email.toLowerCase();
    if (isValidPublicEmail(normalized)) {
      emailSet.add(normalized);
    }
  }

  const matchedLinkedin = html.match(LINKEDIN_REGEX) || [];
  for (const url of matchedLinkedin) {
    linkedinSet.add(url.replace(/\/+$/, ""));
  }

  // Remove navigation, cookie banners, and footer boilerplate to save tokens
  $(
    "nav, footer, header nav, [role='navigation'], [aria-label*='cookie' i], [class*='cookie' i], [id*='cookie' i]"
  ).remove();

  // Build clean markdown-like representation from semantic elements
  const lines: string[] = [];
  const seen = new Set<string>();

  $("h1, h2, h3, h4, p, li").each((_, el) => {
    const tag = el.tagName?.toLowerCase();
    const text = $(el).text().replace(/\s+/g, " ").trim();
    if (!text || text.length < 3 || seen.has(text)) return;
    seen.add(text);

    if (tag === "h1") lines.push(`# ${text}`);
    else if (tag === "h2") lines.push(`## ${text}`);
    else if (tag === "h3" || tag === "h4") lines.push(`### ${text}`);
    else if (tag === "li") lines.push(`- ${text}`);
    else lines.push(text);
  });

  // Fallback if semantic tags were sparse (e.g. div-heavy SPA)
  if (lines.length < 5) {
    const fallbackText = $("body")
      .text()
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 6000);
    if (fallbackText) lines.push(fallbackText);
  }

  const cleanedMarkdown = lines.join("\n").slice(0, 10000);
  const cleanedBytes = Buffer.byteLength(cleanedMarkdown, "utf8");

  return {
    title,
    metaDescription,
    ogDescription,
    ogSiteName,
    emails: Array.from(emailSet).slice(0, 12),
    linkedinUrls: Array.from(linkedinSet).slice(0, 12),
    jsonLdBlocks: jsonLdBlocks.slice(0, 4),
    cleanedMarkdown,
    rawBytes,
    cleanedBytes,
  };
}

function isValidPublicEmail(email: string): boolean {
  if (!email || !email.includes("@") || email.length > 80) return false;
  if (/\.(png|jpg|jpeg|gif|svg|webp|css|js)$/i.test(email)) return false;
  const domain = email.split("@")[1];
  if (!domain || IGNORED_EMAIL_DOMAINS.some((d) => domain.endsWith(d))) {
    return false;
  }
  return true;
}

export function estimateTokens(textOrBytes: number): number {
  return Math.max(1, Math.round(textOrBytes / 4));
}
