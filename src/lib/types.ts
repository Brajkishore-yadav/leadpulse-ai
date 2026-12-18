import { z } from "zod";

export const LeadershipMemberSchema = z.object({
  name: z.string().min(1),
  role: z.string().min(1),
  linkedinUrl: z.string().url().nullable().optional(),
  source: z.enum(["website", "search"]).default("website"),
});

export const CompanyIntelligenceSchema = z.object({
  domain: z.string().min(1),
  companyName: z.string().min(1),
  overview: z
    .string()
    .min(1)
    .describe("Concise 2-sentence summary of what the company does."),
  targetAudience: z
    .string()
    .min(1)
    .describe("Ideal Customer Profile (ICP) and target audience."),
  contactPoints: z
    .array(z.string())
    .describe("Generic or public contact emails found on the site."),
  leadership: z
    .array(LeadershipMemberSchema)
    .describe("Key leadership or team members with roles and LinkedIn URLs."),
  confidenceScore: z
    .number()
    .min(0)
    .max(1)
    .describe("Confidence score from 0.0 to 1.0 for data completeness."),
});

export type LeadershipMember = z.infer<typeof LeadershipMemberSchema>;
export type CompanyIntelligence = z.infer<typeof CompanyIntelligenceSchema>;

export interface CrawlPageReport {
  url: string;
  path: string;
  status: "ok" | "error" | "skipped";
  statusCode: number | null;
  title: string | null;
  rawBytes: number;
  cleanedChars: number;
  durationMs: number;
  error?: string;
}

export type LLMProvider =
  | "openai"
  | "groq"
  | "anthropic"
  | "gemini"
  | "heuristic-dom";

export interface TokenMetrics {
  rawHtmlBytes: number;
  cleanedTextBytes: number;
  estimatedRawTokens: number;
  optimizedTokens: number;
  tokenSavingsPercent: number;
  llmPromptTokens: number;
  llmCompletionTokens: number;
  estimatedCostUsd: number;
  providerUsed: LLMProvider;
  modelUsed: string;
}

export interface EnrichmentResult {
  domain: string;
  status: "success" | "partial" | "failed";
  intelligence: CompanyIntelligence | null;
  crawledPages: CrawlPageReport[];
  tokenMetrics: TokenMetrics;
  searchEnriched: boolean;
  warnings: string[];
  error?: string;
  durationMs: number;
  timestamp: string;
}

export type PipelineStage =
  | "queued"
  | "crawling"
  | "optimizing"
  | "extracting"
  | "searching"
  | "completed"
  | "failed";

export interface StreamEvent {
  type: "stage" | "result" | "batch_complete" | "error";
  domain?: string;
  stage?: PipelineStage;
  message?: string;
  result?: EnrichmentResult;
  results?: EnrichmentResult[];
}

export const EnrichRequestSchema = z.object({
  domains: z
    .array(z.string().trim().min(1))
    .min(1, "Provide at least one company domain.")
    .max(15, "Maximum 15 domains per batch."),
  options: z
    .object({
      maxSubpages: z.number().int().min(1).max(8).default(4),
      enableSearchEnrichment: z.boolean().default(true),
    })
    .optional(),
});

export type EnrichRequest = z.infer<typeof EnrichRequestSchema>;
