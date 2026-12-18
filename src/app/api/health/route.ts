import { NextResponse } from "next/server";

export async function GET() {
  const activeLlm = process.env.OPENAI_API_KEY
    ? "OpenAI (gpt-4o-mini)"
    : process.env.GROQ_API_KEY
      ? "Groq (llama-3.3-70b-versatile)"
      : process.env.ANTHROPIC_API_KEY
        ? "Anthropic (claude-3-5-haiku)"
        : process.env.GEMINI_API_KEY
          ? "Gemini (gemini-2.5-flash)"
          : "Live DOM + JSON-LD Extractor (No API Key Required)";

  const activeSearch = process.env.TAVILY_API_KEY
    ? "Tavily Search API"
    : process.env.SERPAPI_API_KEY
      ? "SerpAPI"
      : "DuckDuckGo HTML Fallback";

  return NextResponse.json({
    status: "ok",
    activeLlm,
    activeSearch,
    browserlessEnabled: Boolean(process.env.BROWSERLESS_API_KEY),
  });
}
