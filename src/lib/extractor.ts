import { CrawledSiteBundle } from "./crawler";
import { estimateTokens } from "./optimizer";
import {
  CompanyIntelligence,
  CompanyIntelligenceSchema,
  LLMProvider,
  LeadershipMember,
  TokenMetrics,
} from "./types";

interface ExtractionOutput {
  intelligence: CompanyIntelligence;
  providerUsed: LLMProvider;
  modelUsed: string;
  promptTokens: number;
  completionTokens: number;
  costUsd: number;
}

const SYSTEM_PROMPT = `You are an elite B2B Lead Enrichment & Intelligence Analyst.
Given token-optimized content extracted from a company's website (homepage and key subpages), extract strictly factual structured intelligence.
Rules:
1. companyName: Official company or product name.
2. overview: Exactly 2 concise, informative sentences describing what the company builds and delivers.
3. targetAudience: Specific Ideal Customer Profile (ICP), e.g. "Backend developers and startups building Postgres-backed applications".
4. contactPoints: Only real public emails found in the context (e.g. contact@, sales@, support@). Do not invent emails.
5. leadership: Real founders, executives, or team members explicitly mentioned in the context with their role and LinkedIn URL if present. Do not invent names.
6. confidenceScore: Honest score between 0.0 and 1.0 reflecting completeness and clarity of extracted data.`;

function buildContextPrompt(bundle: CrawledSiteBundle): string {
  const allEmails = new Set<string>();
  const allLinkedIn = new Set<string>();
  const allJsonLd: string[] = [];
  const pageSections: string[] = [];

  bundle.signals.forEach((sig, idx) => {
    sig.emails.forEach((e) => allEmails.add(e));
    sig.linkedinUrls.forEach((l) => allLinkedIn.add(l));
    sig.jsonLdBlocks.forEach((j) => allJsonLd.push(j));
    const report = bundle.pages.filter((p) => p.status === "ok")[idx];
    const pathLabel = report?.path || `/page-${idx}`;
    pageSections.push(
      `=== PAGE: ${pathLabel} (${sig.title || "Untitled"}) ===\nMeta: ${
        sig.metaDescription || sig.ogDescription || "N/A"
      }\n${sig.cleanedMarkdown.slice(0, 3500)}`
    );
  });

  return [
    `TARGET DOMAIN: ${bundle.domain}`,
    `DETECTED EMAILS: ${Array.from(allEmails).join(", ") || "None"}`,
    `DETECTED LINKEDIN URLS: ${Array.from(allLinkedIn).join(", ") || "None"}`,
    allJsonLd.length > 0
      ? `STRUCTURED JSON-LD:\n${allJsonLd.slice(0, 2).join("\n").slice(0, 1500)}`
      : "",
    `CLEANED WEBSITE CONTENT:\n${pageSections.join("\n\n").slice(0, 11000)}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

export async function extractStructuredIntelligence(
  bundle: CrawledSiteBundle
): Promise<{ intelligence: CompanyIntelligence; tokenMetrics: TokenMetrics }> {
  const contextPrompt = buildContextPrompt(bundle);
  const estimatedRawTokens = estimateTokens(bundle.totalRawBytes);
  const optimizedTokens = estimateTokens(contextPrompt.length);
  const tokenSavingsPercent =
    estimatedRawTokens > 0
      ? Math.max(
          0,
          Math.min(
            99.9,
            Number(
              (
                ((estimatedRawTokens - optimizedTokens) / estimatedRawTokens) *
                100
              ).toFixed(1)
            )
          )
        )
      : 0;

  let output: ExtractionOutput | null = null;

  if (process.env.OPENAI_API_KEY) {
    output = await tryOpenAI(bundle.domain, contextPrompt);
  }
  if (!output && process.env.GROQ_API_KEY) {
    output = await tryGroq(bundle.domain, contextPrompt);
  }
  if (!output && process.env.ANTHROPIC_API_KEY) {
    output = await tryAnthropic(bundle.domain, contextPrompt);
  }
  if (!output && process.env.GEMINI_API_KEY) {
    output = await tryGemini(bundle.domain, contextPrompt);
  }

  // Deterministic live DOM & JSON-LD intelligence extractor if no LLM key is configured or API failed
  if (!output) {
    output = runHeuristicDomExtraction(bundle, optimizedTokens);
  }

  return {
    intelligence: output.intelligence,
    tokenMetrics: {
      rawHtmlBytes: bundle.totalRawBytes,
      cleanedTextBytes: bundle.totalCleanedBytes,
      estimatedRawTokens,
      optimizedTokens,
      tokenSavingsPercent,
      llmPromptTokens: output.promptTokens,
      llmCompletionTokens: output.completionTokens,
      estimatedCostUsd: Number(output.costUsd.toFixed(6)),
      providerUsed: output.providerUsed,
      modelUsed: output.modelUsed,
    },
  };
}

async function tryOpenAI(
  domain: string,
  contextPrompt: string
): Promise<ExtractionOutput | null> {
  const model = process.env.OPENAI_MODEL || "gpt-4o-mini";
  try {
    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
      },
      signal: AbortSignal.timeout(20000),
      body: JSON.stringify({
        model,
        temperature: 0.1,
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: contextPrompt },
        ],
        response_format: {
          type: "json_schema",
          json_schema: {
            name: "company_intelligence",
            strict: true,
            schema: {
              type: "object",
              additionalProperties: false,
              required: [
                "domain",
                "companyName",
                "overview",
                "targetAudience",
                "contactPoints",
                "leadership",
                "confidenceScore",
              ],
              properties: {
                domain: { type: "string" },
                companyName: { type: "string" },
                overview: { type: "string" },
                targetAudience: { type: "string" },
                contactPoints: { type: "array", items: { type: "string" } },
                leadership: {
                  type: "array",
                  items: {
                    type: "object",
                    additionalProperties: false,
                    required: ["name", "role", "linkedinUrl", "source"],
                    properties: {
                      name: { type: "string" },
                      role: { type: "string" },
                      linkedinUrl: { type: ["string", "null"] },
                      source: { type: "string", enum: ["website", "search"] },
                    },
                  },
                },
                confidenceScore: { type: "number" },
              },
            },
          },
        },
      }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const rawJson = data.choices?.[0]?.message?.content;
    if (!rawJson) return null;
    const parsed = CompanyIntelligenceSchema.parse({
      ...JSON.parse(rawJson),
      domain,
    });
    const promptTokens = data.usage?.prompt_tokens || 0;
    const completionTokens = data.usage?.completion_tokens || 0;
    // gpt-4o-mini: $0.15 / 1M input, $0.60 / 1M output
    const costUsd =
      (promptTokens * 0.15 + completionTokens * 0.6) / 1_000_000;
    return {
      intelligence: parsed,
      providerUsed: "openai",
      modelUsed: model,
      promptTokens,
      completionTokens,
      costUsd,
    };
  } catch {
    return null;
  }
}

async function tryGroq(
  domain: string,
  contextPrompt: string
): Promise<ExtractionOutput | null> {
  const model = process.env.GROQ_MODEL || "llama-3.3-70b-versatile";
  try {
    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${process.env.GROQ_API_KEY}`,
      },
      signal: AbortSignal.timeout(20000),
      body: JSON.stringify({
        model,
        temperature: 0.1,
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content: `${SYSTEM_PROMPT}\nReturn ONLY valid JSON with keys: domain, companyName, overview, targetAudience, contactPoints (string[]), leadership (array of {name, role, linkedinUrl, source: "website"}), confidenceScore (0.0-1.0).`,
          },
          { role: "user", content: contextPrompt },
        ],
      }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const rawJson = data.choices?.[0]?.message?.content;
    if (!rawJson) return null;
    const parsed = CompanyIntelligenceSchema.parse({
      ...JSON.parse(rawJson),
      domain,
    });
    const promptTokens = data.usage?.prompt_tokens || 0;
    const completionTokens = data.usage?.completion_tokens || 0;
    const costUsd =
      (promptTokens * 0.59 + completionTokens * 0.79) / 1_000_000;
    return {
      intelligence: parsed,
      providerUsed: "groq",
      modelUsed: model,
      promptTokens,
      completionTokens,
      costUsd,
    };
  } catch {
    return null;
  }
}

async function tryAnthropic(
  domain: string,
  contextPrompt: string
): Promise<ExtractionOutput | null> {
  const model = process.env.ANTHROPIC_MODEL || "claude-3-5-haiku-latest";
  try {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": process.env.ANTHROPIC_API_KEY!,
        "anthropic-version": "2023-06-01",
      },
      signal: AbortSignal.timeout(20000),
      body: JSON.stringify({
        model,
        max_tokens: 1024,
        system: SYSTEM_PROMPT,
        tools: [
          {
            name: "record_company_intelligence",
            description: "Record structured company lead enrichment data.",
            input_schema: {
              type: "object",
              required: [
                "domain",
                "companyName",
                "overview",
                "targetAudience",
                "contactPoints",
                "leadership",
                "confidenceScore",
              ],
              properties: {
                domain: { type: "string" },
                companyName: { type: "string" },
                overview: { type: "string" },
                targetAudience: { type: "string" },
                contactPoints: { type: "array", items: { type: "string" } },
                leadership: {
                  type: "array",
                  items: {
                    type: "object",
                    required: ["name", "role"],
                    properties: {
                      name: { type: "string" },
                      role: { type: "string" },
                      linkedinUrl: { type: ["string", "null"] },
                      source: { type: "string", enum: ["website", "search"] },
                    },
                  },
                },
                confidenceScore: { type: "number" },
              },
            },
          },
        ],
        tool_choice: { type: "tool", name: "record_company_intelligence" },
        messages: [{ role: "user", content: contextPrompt }],
      }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      content?: Array<{ type?: string; input?: Record<string, unknown> }>;
      usage?: { input_tokens?: number; output_tokens?: number };
    };
    const toolBlock = data.content?.find((c) => c.type === "tool_use");
    if (!toolBlock?.input) return null;
    const parsed = CompanyIntelligenceSchema.parse({
      ...toolBlock.input,
      domain,
    });
    const promptTokens = data.usage?.input_tokens || 0;
    const completionTokens = data.usage?.output_tokens || 0;
    const costUsd = (promptTokens * 0.8 + completionTokens * 4.0) / 1_000_000;
    return {
      intelligence: parsed,
      providerUsed: "anthropic",
      modelUsed: model,
      promptTokens,
      completionTokens,
      costUsd,
    };
  } catch {
    return null;
  }
}

async function tryGemini(
  domain: string,
  contextPrompt: string
): Promise<ExtractionOutput | null> {
  const model = process.env.GEMINI_MODEL || "gemini-2.5-flash";
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(
        process.env.GEMINI_API_KEY!
      )}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(20000),
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
          contents: [{ role: "user", parts: [{ text: contextPrompt }] }],
          generationConfig: {
            temperature: 0.1,
            responseMimeType: "application/json",
          },
        }),
      }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string }> };
      }>;
      usageMetadata?: {
        promptTokenCount?: number;
        candidatesTokenCount?: number;
      };
    };
    const rawJson = data.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawJson) return null;
    const parsed = CompanyIntelligenceSchema.parse({
      ...JSON.parse(rawJson),
      domain,
    });
    const promptTokens = data.usageMetadata?.promptTokenCount || 0;
    const completionTokens = data.usageMetadata?.candidatesTokenCount || 0;
    const costUsd =
      (promptTokens * 0.15 + completionTokens * 0.6) / 1_000_000;
    return {
      intelligence: parsed,
      providerUsed: "gemini",
      modelUsed: model,
      promptTokens,
      completionTokens,
      costUsd,
    };
  } catch {
    return null;
  }
}

/**
 * Deterministic live DOM & JSON-LD intelligence extractor.
 * Extracts real signals directly from crawled HTML without any hardcoded mocks.
 */
function runHeuristicDomExtraction(
  bundle: CrawledSiteBundle,
  optimizedTokens: number
): ExtractionOutput {
  const home = bundle.signals[0];
  const allEmails = Array.from(
    new Set(bundle.signals.flatMap((s) => s.emails))
  ).slice(0, 8);
  const allLinkedIn = Array.from(
    new Set(bundle.signals.flatMap((s) => s.linkedinUrls))
  );

  // Derive company name from ogSiteName, title, or domain
  const rawTitle = home?.ogSiteName || home?.title || bundle.domain;
  const companyName =
    rawTitle
      .split(/\s*[|\-–—:]\s*/)[0]
      ?.trim()
      .slice(0, 50) || bundle.domain.split(".")[0];

  // Build concise 2-sentence overview from real meta descriptions & H1/paragraph copy
  const metaDesc = home?.metaDescription || home?.ogDescription || "";
  const heroParagraphs = bundle.signals
    .flatMap((s) => s.cleanedMarkdown.split("\n"))
    .filter(
      (line) =>
        !line.startsWith("#") &&
        !line.startsWith("-") &&
        line.length > 45 &&
        line.length < 280
    );

  const sentence1 =
    metaDesc ||
    heroParagraphs[0] ||
    `${companyName} operates a web platform accessible at ${bundle.domain}.`;
  const sentence2 =
    heroParagraphs.find(
      (p) => p !== sentence1 && !sentence1.includes(p.slice(0, 25))
    ) ||
    `Their public site highlights capabilities across ${
      bundle.pages.filter((p) => p.status === "ok").length
    } discovered pages.`;

  const overview = `${ensurePeriod(sentence1)} ${ensurePeriod(sentence2)}`.trim();

  // Infer Target Audience / ICP from real copy keywords
  const combinedText = bundle.signals
    .map((s) => s.cleanedMarkdown.toLowerCase())
    .join(" ");
  const targetAudience = inferTargetAudience(combinedText);

  // Extract leadership from JSON-LD Person entities or LinkedIn /in/ URLs on the site
  const leadership: LeadershipMember[] = [];
  const seenNames = new Set<string>();

  for (const rawLd of bundle.signals.flatMap((s) => s.jsonLdBlocks)) {
    try {
      const parsed = JSON.parse(rawLd);
      const items = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of items) {
        if (item?.["@type"] === "Person" && item.name) {
          const name = String(item.name).trim();
          if (!seenNames.has(name)) {
            seenNames.add(name);
            leadership.push({
              name,
              role: String(item.jobTitle || "Leadership").trim(),
              linkedinUrl: null,
              source: "website",
            });
          }
        }
      }
    } catch {
      // Ignore
    }
  }

  for (const url of allLinkedIn) {
    if (url.includes("/in/")) {
      const slug = url.split("/in/")[1]?.replace(/\/+$/, "") || "";
      const readableName = slug
        .split("-")
        .filter((part) => !/^\d+$/.test(part) && part.length > 1)
        .slice(0, 3)
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(" ");
      if (readableName && !seenNames.has(readableName)) {
        seenNames.add(readableName);
        leadership.push({
          name: readableName,
          role: "Team / Leadership",
          linkedinUrl: url,
          source: "website",
        });
      }
    }
  }

  // Honest confidence scoring based on real extracted completeness
  let score = 0.25;
  if (metaDesc.length > 20) score += 0.2;
  if (bundle.pages.filter((p) => p.status === "ok").length >= 2) score += 0.15;
  if (allEmails.length > 0) score += 0.15;
  if (leadership.length > 0) score += 0.15;
  if (heroParagraphs.length >= 2) score += 0.1;

  return {
    intelligence: {
      domain: bundle.domain,
      companyName,
      overview,
      targetAudience,
      contactPoints: allEmails,
      leadership: leadership.slice(0, 6),
      confidenceScore: Number(Math.min(0.95, score).toFixed(2)),
    },
    providerUsed: "heuristic-dom",
    modelUsed: "dom-jsonld-extractor-v1",
    promptTokens: optimizedTokens,
    completionTokens: 0,
    costUsd: 0,
  };
}

function ensurePeriod(s: string): string {
  const trimmed = s.trim();
  if (!trimmed) return "";
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

function inferTargetAudience(text: string): string {
  const signals: Array<{ kw: RegExp; label: string }> = [
    {
      kw: /\b(voice ai|voice agent|telephony|call center|phone agent)\b/i,
      label: "AI engineers and product teams building voice AI agents",
    },
    {
      kw: /\b(postgres|database|backend|auth|row level security|realtime)\b/i,
      label: "Developers and startups building scalable backend applications",
    },
    {
      kw: /\b(api platform|api testing|api client|collections|postman|openapi)\b/i,
      label: "Software developers, QA engineers, and API platform teams",
    },
    {
      kw: /\b(enterprise|soc 2|sso|compliance|security teams)\b/i,
      label: "Enterprise engineering and IT operations teams",
    },
    {
      kw: /\b(developer|sdk|api|cli|documentation|github)\b/i,
      label: "Software developers and technical product teams",
    },
    {
      kw: /\b(marketing|sales|crm|revenue|leads|pipeline)\b/i,
      label: "B2B sales, marketing, and revenue operations teams",
    },
  ];

  const matched = signals.filter((s) => s.kw.test(text)).map((s) => s.label);
  if (matched.length > 0) {
    return matched[0];
  }
  return "Businesses and technical teams evaluating solutions in this domain";
}
