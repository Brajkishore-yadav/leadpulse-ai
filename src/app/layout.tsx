import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "LeadPulse AI — Autonomous Lead Enrichment Agent",
  description:
    "Production-grade autonomous web crawling, DOM token optimization, and structured LLM lead intelligence extraction pipeline.",
  keywords: [
    "Lead Enrichment",
    "AI Agent",
    "Web Scraping",
    "Structured Output",
    "LLM Pipeline",
    "B2B Intelligence",
  ],
  openGraph: {
    title: "LeadPulse AI — Autonomous Lead Enrichment Agent",
    description:
      "Crawl company domains, optimize DOM tokens, and extract structured B2B intelligence with confidence scoring and cost telemetry.",
    type: "website",
  },
  robots: {
    index: true,
    follow: true,
  },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased dark`}
    >
      <body className="min-h-full flex flex-col selection:bg-cyan-500/30 selection:text-cyan-100">
        {children}
      </body>
    </html>
  );
}
