import { crawlCompanyDomain, normalizeDomain } from "./crawler";
import { extractStructuredIntelligence } from "./extractor";
import { searchLeadershipProfiles } from "./search";
import { EnrichmentResult, PipelineStage } from "./types";

export interface EnrichOptions {
  maxSubpages: number;
  enableSearchEnrichment: boolean;
}

export async function runDomainEnrichment(
  rawDomain: string,
  options: EnrichOptions,
  onStage?: (stage: PipelineStage, message: string) => void
): Promise<EnrichmentResult> {
  const start = Date.now();
  const domain = normalizeDomain(rawDomain);

  try {
    onStage?.("crawling", `Crawling ${domain} and discovering subpages...`);
    const bundle = await crawlCompanyDomain(domain, options.maxSubpages);

    if (bundle.signals.length === 0) {
      onStage?.("failed", `Unable to retrieve content from ${domain}`);
      return {
        domain,
        status: "failed",
        intelligence: null,
        crawledPages: bundle.pages,
        tokenMetrics: {
          rawHtmlBytes: 0,
          cleanedTextBytes: 0,
          estimatedRawTokens: 0,
          optimizedTokens: 0,
          tokenSavingsPercent: 0,
          llmPromptTokens: 0,
          llmCompletionTokens: 0,
          estimatedCostUsd: 0,
          providerUsed: "heuristic-dom",
          modelUsed: "none",
        },
        searchEnriched: false,
        warnings: bundle.warnings,
        error: bundle.warnings[0] || "Failed to crawl target domain.",
        durationMs: Date.now() - start,
        timestamp: new Date().toISOString(),
      };
    }

    onStage?.(
      "optimizing",
      `Stripped boilerplate from ${bundle.signals.length} pages (${Math.round(
        bundle.totalRawBytes / 1024
      )} KB -> ${Math.round(bundle.totalCleanedBytes / 1024)} KB)`
    );

    onStage?.("extracting", `Extracting structured intelligence for ${domain}...`);
    const { intelligence, tokenMetrics } =
      await extractStructuredIntelligence(bundle);

    let searchEnriched = false;
    const hasLinkedInLeadership = intelligence.leadership.some(
      (m) => m.linkedinUrl
    );

    if (options.enableSearchEnrichment && !hasLinkedInLeadership) {
      onStage?.(
        "searching",
        `Searching external LinkedIn profiles for ${intelligence.companyName}...`
      );
      const searchRes = await searchLeadershipProfiles(
        intelligence.companyName,
        domain
      );
      if (searchRes.members.length > 0) {
        searchEnriched = true;
        const existingNames = new Set(
          intelligence.leadership.map((l) => l.name.toLowerCase())
        );
        for (const member of searchRes.members) {
          if (!existingNames.has(member.name.toLowerCase())) {
            intelligence.leadership.push(member);
          }
        }
        // Boost confidence slightly when external leadership is verified
        intelligence.confidenceScore = Number(
          Math.min(0.98, intelligence.confidenceScore + 0.08).toFixed(2)
        );
      }
    }

    const okPages = bundle.pages.filter((p) => p.status === "ok").length;
    const status =
      okPages > 0 && intelligence.overview
        ? bundle.warnings.length > 0
          ? "partial"
          : "success"
        : "partial";

    onStage?.("completed", `Completed enrichment for ${domain}`);
    return {
      domain,
      status,
      intelligence,
      crawledPages: bundle.pages,
      tokenMetrics,
      searchEnriched,
      warnings: bundle.warnings,
      durationMs: Date.now() - start,
      timestamp: new Date().toISOString(),
    };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Unexpected enrichment failure";
    onStage?.("failed", message);
    return {
      domain,
      status: "failed",
      intelligence: null,
      crawledPages: [],
      tokenMetrics: {
        rawHtmlBytes: 0,
        cleanedTextBytes: 0,
        estimatedRawTokens: 0,
        optimizedTokens: 0,
        tokenSavingsPercent: 0,
        llmPromptTokens: 0,
        llmCompletionTokens: 0,
        estimatedCostUsd: 0,
        providerUsed: "heuristic-dom",
        modelUsed: "none",
      },
      searchEnriched: false,
      warnings: [message],
      error: message,
      durationMs: Date.now() - start,
      timestamp: new Date().toISOString(),
    };
  }
}
