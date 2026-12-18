import { NextRequest, NextResponse } from "next/server";
import { runDomainEnrichment } from "@/lib/pipeline";
import { EnrichRequestSchema, EnrichmentResult, StreamEvent } from "@/lib/types";

export const maxDuration = 60;

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body." },
      { status: 400 }
    );
  }

  const parsed = EnrichRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Validation failed",
        details: parsed.error.flatten().fieldErrors,
      },
      { status: 400 }
    );
  }

  const { domains } = parsed.data;
  const options = {
    maxSubpages: parsed.data.options?.maxSubpages ?? 4,
    enableSearchEnrichment: parsed.data.options?.enableSearchEnrichment ?? true,
  };

  // Deduplicate domains while preserving order
  const uniqueDomains = Array.from(
    new Set(domains.map((d) => d.trim()).filter(Boolean))
  );

  const accept = req.headers.get("accept") || "";

  // Standard JSON response mode for programmatic/curl callers
  if (accept.includes("application/json") && !accept.includes("text/event-stream")) {
    const results = await Promise.all(
      uniqueDomains.map((domain) => runDomainEnrichment(domain, options))
    );
    return NextResponse.json({ results });
  }

  // Server-Sent Events (SSE) streaming mode for real-time UI telemetry
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: StreamEvent) => {
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify(event)}\n\n`)
        );
      };

      const results: EnrichmentResult[] = [];

      // Process domains concurrently in small batches of 3 for speed + stability
      const concurrency = 3;
      for (let i = 0; i < uniqueDomains.length; i += concurrency) {
        const batch = uniqueDomains.slice(i, i + concurrency);
        const batchResults = await Promise.all(
          batch.map(async (domain) => {
            const result = await runDomainEnrichment(
              domain,
              options,
              (stage, message) => {
                send({ type: "stage", domain, stage, message });
              }
            );
            send({ type: "result", domain: result.domain, result });
            return result;
          })
        );
        results.push(...batchResults);
      }

      send({ type: "batch_complete", results });
      controller.close();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
