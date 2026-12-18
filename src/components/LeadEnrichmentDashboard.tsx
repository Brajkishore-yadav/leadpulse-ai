"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  ArrowRight,
  ArrowUpRight,
  Check,
  CheckCircle2,
  Copy,
  FileJson,
  FileSpreadsheet,
  Globe,
  Layers,
  LayoutGrid,
  Loader2,
  Mail,
  Plus,
  Search,
  Sparkles,
  Table2,
  Terminal,
  Users,
  X,
  XCircle,
} from "lucide-react";
import type {
  EnrichmentResult,
  PipelineStage,
  StreamEvent,
} from "@/lib/types";

const TEST_TARGETS = ["postman.com", "supabase.com", "vapi.ai"];

interface HealthInfo {
  status: string;
  activeLlm: string;
  activeSearch: string;
  browserlessEnabled: boolean;
}

interface LiveDomainState {
  domain: string;
  stage: PipelineStage;
  message: string;
}

const STAGE_SHORT: Record<PipelineStage, string> = {
  queued: "Queued",
  crawling: "Crawling pages",
  optimizing: "Stripping DOM",
  extracting: "Extracting schema",
  searching: "LinkedIn lookup",
  completed: "Done",
  failed: "Failed",
};

export default function LeadEnrichmentDashboard() {
  const [domainInput, setDomainInput] = useState("");
  const [domains, setDomains] = useState<string[]>(TEST_TARGETS);
  const [maxSubpages, setMaxSubpages] = useState<number>(4);
  const [enableSearchEnrichment, setEnableSearchEnrichment] =
    useState<boolean>(true);
  const [isRunning, setIsRunning] = useState<boolean>(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);
  const [liveStates, setLiveStates] = useState<Record<string, LiveDomainState>>(
    {}
  );
  const [results, setResults] = useState<EnrichmentResult[]>([]);
  const [selectedDomain, setSelectedDomain] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<"dossier" | "table">("dossier");
  const [detailTab, setDetailTab] = useState<"overview" | "telemetry">(
    "overview"
  );
  const [copiedEmail, setCopiedEmail] = useState<string | null>(null);
  const [health, setHealth] = useState<HealthInfo | null>(null);

  useEffect(() => {
    fetch("/api/health")
      .then((r) => (r.ok ? r.json() : null))
      .then((data: HealthInfo | null) => {
        if (data) setHealth(data);
      })
      .catch(() => {});
  }, []);

  const activeResult = useMemo(() => {
    if (results.length === 0) return null;
    return results.find((r) => r.domain === selectedDomain) || results[0];
  }, [results, selectedDomain]);

  const parseAndAddDomains = (raw: string) => {
    setFormError(null);
    const candidates = raw
      .split(/[\s,;]+/)
      .map((item) =>
        item
          .trim()
          .toLowerCase()
          .replace(/^https?:\/\//, "")
          .replace(/^www\./, "")
          .split("/")[0]
      )
      .filter(Boolean);

    if (candidates.length === 0) {
      setFormError("Enter a valid domain such as stripe.com or linear.app.");
      return;
    }

    const validRegex =
      /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/i;
    const invalid = candidates.filter((d) => !validRegex.test(d));
    if (invalid.length > 0) {
      setFormError(`Invalid domain format: ${invalid.join(", ")}`);
      return;
    }

    const merged = Array.from(new Set([...domains, ...candidates])).slice(0, 15);
    setDomains(merged);
    setDomainInput("");
  };

  const removeDomain = (target: string) => {
    setDomains((prev) => prev.filter((d) => d !== target));
  };

  const runEnrichment = async (overrideDomains?: string[]) => {
    const pendingFromInput = domainInput.trim()
      ? domainInput
          .split(/[\s,;]+/)
          .map((s) =>
            s
              .trim()
              .toLowerCase()
              .replace(/^https?:\/\//, "")
              .replace(/^www\./, "")
              .split("/")[0]
          )
          .filter(Boolean)
      : [];

    if (pendingFromInput.length > 0) {
      parseAndAddDomains(domainInput);
    }

    const targetList =
      overrideDomains ||
      Array.from(new Set([...domains, ...pendingFromInput]));

    if (targetList.length === 0) {
      setFormError("Add at least one company domain to start enrichment.");
      return;
    }

    setIsRunning(true);
    setApiError(null);
    setFormError(null);
    setResults([]);
    setSelectedDomain(null);

    const initialLive: Record<string, LiveDomainState> = {};
    for (const d of targetList) {
      initialLive[d] = {
        domain: d,
        stage: "queued",
        message: "Queued for worker",
      };
    }
    setLiveStates(initialLive);

    try {
      const response = await fetch("/api/enrich", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
        body: JSON.stringify({
          domains: targetList,
          options: {
            maxSubpages,
            enableSearchEnrichment,
          },
        }),
      });

      if (!response.ok || !response.body) {
        const errBody = await response.json().catch(() => ({}));
        throw new Error(
          errBody.error || `Enrichment request failed (${response.status})`
        );
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const lines = buffer.split("\n\n");
        buffer = lines.pop() || "";

        for (const chunk of lines) {
          const dataLine = chunk
            .split("\n")
            .find((l) => l.startsWith("data: "));
          if (!dataLine) continue;

          try {
            const evt = JSON.parse(dataLine.slice(6)) as StreamEvent;
            if (evt.type === "stage" && evt.domain && evt.stage) {
              setLiveStates((prev) => ({
                ...prev,
                [evt.domain!]: {
                  domain: evt.domain!,
                  stage: evt.stage!,
                  message: evt.message || "",
                },
              }));
            } else if (evt.type === "result" && evt.result) {
              setResults((prev) => {
                const filtered = prev.filter(
                  (r) => r.domain !== evt.result!.domain
                );
                return [...filtered, evt.result!];
              });
              setSelectedDomain((prev) => prev || evt.result!.domain);
            } else if (evt.type === "batch_complete" && evt.results) {
              setResults(evt.results);
            }
          } catch {
            // Ignore malformed chunk
          }
        }
      }
    } catch (err) {
      setApiError(
        err instanceof Error ? err.message : "Failed to run enrichment pipeline."
      );
    } finally {
      setIsRunning(false);
    }
  };

  const summary = useMemo(() => {
    if (results.length === 0) return null;
    const successful = results.filter((r) => r.status !== "failed");
    const avgConfidence =
      successful.length > 0
        ? successful.reduce(
            (acc, r) => acc + (r.intelligence?.confidenceScore || 0),
            0
          ) / successful.length
        : 0;
    const avgSavings =
      successful.length > 0
        ? successful.reduce(
            (acc, r) => acc + r.tokenMetrics.tokenSavingsPercent,
            0
          ) / successful.length
        : 0;
    const totalCost = results.reduce(
      (acc, r) => acc + r.tokenMetrics.estimatedCostUsd,
      0
    );
    return {
      total: results.length,
      succeeded: successful.length,
      avgConfidence: (avgConfidence * 100).toFixed(0),
      avgSavings: avgSavings.toFixed(1),
      totalCost: totalCost.toFixed(5),
    };
  }, [results]);

  const exportJson = () => {
    triggerDownload(
      JSON.stringify(results, null, 2),
      "output.json",
      "application/json"
    );
  };

  const exportCsv = () => {
    const headers = [
      "domain",
      "status",
      "companyName",
      "overview",
      "targetAudience",
      "contactPoints",
      "leadership",
      "confidenceScore",
      "tokenSavingsPercent",
      "estimatedCostUsd",
      "providerUsed",
    ];
    const escapeCsv = (val: string) => `"${val.replace(/"/g, '""')}"`;

    const rows = results.map((r) => {
      const intel = r.intelligence;
      const leadershipStr =
        intel?.leadership
          .map(
            (l) =>
              `${l.name} (${l.role})${l.linkedinUrl ? ` - ${l.linkedinUrl}` : ""}`
          )
          .join(" | ") || "";

      return [
        r.domain,
        r.status,
        intel?.companyName || "",
        intel?.overview || "",
        intel?.targetAudience || "",
        intel?.contactPoints.join("; ") || "",
        leadershipStr,
        intel ? String(intel.confidenceScore) : "0",
        String(r.tokenMetrics.tokenSavingsPercent),
        String(r.tokenMetrics.estimatedCostUsd),
        r.tokenMetrics.providerUsed,
      ]
        .map(escapeCsv)
        .join(",");
    });

    triggerDownload(
      [headers.join(","), ...rows].join("\n"),
      "output.csv",
      "text/csv;charset=utf-8;"
    );
  };

  const handleCopyEmail = (email: string) => {
    navigator.clipboard.writeText(email);
    setCopiedEmail(email);
    setTimeout(() => setCopiedEmail(null), 1600);
  };

  return (
    <div className="relative min-h-screen bg-[#09090b] text-zinc-100">
      {/* Subtle Top Ambient Spotlight */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-[420px] bg-[radial-gradient(ellipse_80%_50%_at_50%_-10%,rgba(255,255,255,0.08),transparent)]"
      />
      <div
        aria-hidden="true"
        className="bg-grid-subtle pointer-events-none absolute inset-x-0 top-0 h-[420px] [mask-image:linear-gradient(to_bottom,white,transparent)]"
      />

      {/* Minimalist Top Bar */}
      <header className="sticky top-0 z-30 border-b border-white/[0.08] bg-[#09090b]/80 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-[1280px] items-center justify-between px-4 sm:px-6 lg:px-8">
          <div className="flex items-center gap-3">
            <div className="flex h-7 w-7 items-center justify-center rounded-md border border-white/15 bg-white text-zinc-950">
              <Layers className="h-3.5 w-3.5 stroke-[2.2]" />
            </div>
            <span className="text-sm font-semibold tracking-tight text-white">
              leadpulse<span className="text-zinc-500">.ai</span>
            </span>
            <span className="hidden h-4 w-px bg-white/10 sm:inline-block" />
            <span className="hidden font-mono text-[11px] text-zinc-400 sm:inline-block">
              Autonomous Enrichment Engine
            </span>
          </div>

          <div className="flex items-center gap-2.5">
            {health && (
              <div className="hidden items-center gap-2 rounded-full border border-white/[0.08] bg-white/[0.03] px-3 py-1 text-[11px] text-zinc-300 md:flex">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                <span>{health.activeLlm}</span>
              </div>
            )}
            <a
              href="https://github.com/Brajkishore-yadav/leadpulse-ai"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-white/[0.03] px-2.5 py-1.5 text-xs font-medium text-zinc-300 transition hover:border-white/20 hover:text-white"
            >
              GitHub
              <ArrowUpRight className="h-3 w-3 text-zinc-500" />
            </a>
          </div>
        </div>
      </header>

      <main className="relative mx-auto max-w-[1280px] px-4 pb-20 pt-10 sm:px-6 lg:px-8">
        {/* Editorial Hero Header */}
        <section className="mx-auto max-w-3xl text-center">
          <div className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.03] px-3 py-1 text-[11px] font-medium tracking-wide text-zinc-300">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
            CRAWL · TOKEN OPTIMIZE · STRUCTURED JSON
          </div>
          <h1 className="mt-4 text-3xl font-semibold tracking-[-0.03em] text-white sm:text-5xl sm:leading-[1.08]">
            Turn any company domain into{" "}
            <span className="bg-gradient-to-b from-white to-zinc-400 bg-clip-text text-transparent">
              structured GTM intelligence.
            </span>
          </h1>
          <p className="mx-auto mt-4 max-w-xl text-sm leading-relaxed text-zinc-400 sm:text-[15px]">
            Multi-page web crawler with DOM boilerplate stripping, strict schema
            extraction, external LinkedIn lookup, and real-time cost telemetry.
          </p>
        </section>

        {/* Command Input Bar */}
        <section className="mx-auto mt-8 max-w-4xl rounded-2xl border border-white/10 bg-zinc-950/90 p-2 shadow-[0_20px_70px_-15px_rgba(0,0,0,0.8)]">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <div className="relative flex flex-1 items-center">
              <Globe className="pointer-events-none absolute left-3.5 h-4 w-4 text-zinc-500" />
              <input
                type="text"
                value={domainInput}
                onChange={(e) => setDomainInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    parseAndAddDomains(domainInput);
                  }
                }}
                placeholder="Enter domains (e.g. stripe.com, linear.app) and press Enter..."
                aria-label="Target company domains"
                disabled={isRunning}
                className="h-11 w-full rounded-xl bg-transparent pl-10 pr-20 text-sm text-white placeholder-zinc-500 outline-none disabled:opacity-50"
              />
              {domainInput.trim() && (
                <button
                  type="button"
                  onClick={() => parseAndAddDomains(domainInput)}
                  disabled={isRunning}
                  className="absolute right-2 inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.06] px-2.5 py-1 text-xs font-medium text-zinc-200 transition hover:bg-white/10"
                >
                  <Plus className="h-3 w-3" />
                  Add
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={() => runEnrichment()}
              disabled={isRunning || (domains.length === 0 && !domainInput.trim())}
              className="inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-xl bg-white px-5 text-sm font-medium text-zinc-950 transition hover:bg-zinc-200 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {isRunning ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Enriching...
                </>
              ) : (
                <>
                  Enrich Domains
                  <ArrowRight className="h-4 w-4" />
                </>
              )}
            </button>
          </div>

          {/* Domain Chips & Controls Row */}
          <div className="mt-2 flex flex-col justify-between gap-3 border-t border-white/[0.06] px-2 pt-2.5 pb-1 sm:flex-row sm:items-center">
            <div className="flex flex-wrap items-center gap-1.5">
              {domains.map((d) => (
                <span
                  key={d}
                  className="inline-flex items-center gap-1.5 rounded-md border border-white/10 bg-white/[0.04] px-2.5 py-1 font-mono text-xs text-zinc-200"
                >
                  {d}
                  <button
                    type="button"
                    onClick={() => removeDomain(d)}
                    disabled={isRunning}
                    aria-label={`Remove ${d}`}
                    className="text-zinc-500 transition hover:text-white disabled:opacity-40"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
              <button
                type="button"
                onClick={() => {
                  setFormError(null);
                  setDomains(TEST_TARGETS);
                }}
                disabled={isRunning}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-zinc-400 transition hover:bg-white/[0.05] hover:text-zinc-200 disabled:opacity-40"
              >
                <Sparkles className="h-3 w-3" />
                Reset presets
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs text-zinc-400">
              <label className="flex items-center gap-1.5">
                <span>Depth:</span>
                <select
                  value={maxSubpages}
                  onChange={(e) => setMaxSubpages(Number(e.target.value))}
                  disabled={isRunning}
                  className="rounded-md border border-white/10 bg-zinc-900 px-2 py-1 text-xs text-zinc-200 outline-none"
                >
                  <option value={2}>2 pages</option>
                  <option value={4}>4 pages</option>
                  <option value={6}>6 pages</option>
                </select>
              </label>

              <label className="flex cursor-pointer items-center gap-1.5 select-none">
                <input
                  type="checkbox"
                  checked={enableSearchEnrichment}
                  onChange={(e) => setEnableSearchEnrichment(e.target.checked)}
                  disabled={isRunning}
                  className="h-3.5 w-3.5 rounded border-white/20 bg-zinc-900 accent-white"
                />
                <span>LinkedIn Search</span>
              </label>
            </div>
          </div>

          {formError && (
            <div
              role="alert"
              className="mx-2 mt-2 flex items-center gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300"
            >
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              {formError}
            </div>
          )}
        </section>

        {/* API Error Banner */}
        {apiError && (
          <div
            role="alert"
            className="mx-auto mt-6 flex max-w-4xl items-center gap-3 rounded-xl border border-rose-500/30 bg-rose-950/30 px-4 py-3 text-xs text-rose-200"
          >
            <XCircle className="h-4 w-4 shrink-0 text-rose-400" />
            <span>{apiError}</span>
          </div>
        )}

        {/* Live Execution Strip */}
        {isRunning && Object.keys(liveStates).length > 0 && (
          <section className="mx-auto mt-6 max-w-4xl rounded-xl border border-white/10 bg-zinc-950/80 p-4">
            <div className="mb-3 flex items-center justify-between text-xs">
              <span className="font-medium text-zinc-200">
                Pipeline Execution
              </span>
              <span className="font-mono text-[11px] text-zinc-400">
                Streaming live events
              </span>
            </div>
            <div className="grid gap-2.5 sm:grid-cols-3">
              {Object.values(liveStates).map((item) => (
                <div
                  key={item.domain}
                  className="flex items-center justify-between gap-3 rounded-lg border border-white/[0.07] bg-white/[0.02] px-3 py-2.5"
                >
                  <div className="min-w-0">
                    <p className="truncate font-mono text-xs font-medium text-white">
                      {item.domain}
                    </p>
                    <p className="truncate text-[11px] text-zinc-400">
                      {STAGE_SHORT[item.stage]}
                    </p>
                  </div>
                  {item.stage === "completed" ? (
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                  ) : item.stage === "failed" ? (
                    <XCircle className="h-4 w-4 shrink-0 text-rose-400" />
                  ) : (
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin text-zinc-300" />
                  )}
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Results Workspace */}
        {results.length > 0 ? (
          <section className="mt-10 space-y-5">
            {/* Metrics + Toolbar */}
            {summary && (
              <div className="flex flex-col justify-between gap-4 border-b border-white/[0.08] pb-4 sm:flex-row sm:items-center">
                <div className="flex flex-wrap items-center gap-6">
                  <StatInline
                    label="Succeeded"
                    value={`${summary.succeeded}/${summary.total}`}
                  />
                  <StatInline
                    label="Avg Confidence"
                    value={`${summary.avgConfidence}%`}
                  />
                  <StatInline
                    label="Tokens Stripped"
                    value={`${summary.avgSavings}%`}
                  />
                  <StatInline label="Est. Cost" value={`$${summary.totalCost}`} />
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {/* View Switcher */}
                  <div className="inline-flex rounded-lg border border-white/10 bg-zinc-950 p-0.5">
                    <button
                      type="button"
                      onClick={() => setViewMode("dossier")}
                      className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition ${
                        viewMode === "dossier"
                          ? "bg-white/10 text-white"
                          : "text-zinc-400 hover:text-zinc-200"
                      }`}
                    >
                      <LayoutGrid className="h-3.5 w-3.5" />
                      Dossier
                    </button>
                    <button
                      type="button"
                      onClick={() => setViewMode("table")}
                      className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition ${
                        viewMode === "table"
                          ? "bg-white/10 text-white"
                          : "text-zinc-400 hover:text-zinc-200"
                      }`}
                    >
                      <Table2 className="h-3.5 w-3.5" />
                      Table
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={exportJson}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:bg-white/[0.08]"
                  >
                    <FileJson className="h-3.5 w-3.5 text-zinc-400" />
                    JSON
                  </button>
                  <button
                    type="button"
                    onClick={exportCsv}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:bg-white/[0.08]"
                  >
                    <FileSpreadsheet className="h-3.5 w-3.5 text-zinc-400" />
                    CSV
                  </button>
                </div>
              </div>
            )}

            {viewMode === "table" ? (
              /* Clay-style Clean Data Table */
              <div className="overflow-hidden rounded-xl border border-white/10 bg-zinc-950/80">
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-white/[0.08] bg-white/[0.02] text-[11px] font-medium uppercase tracking-wider text-zinc-400">
                        <th className="px-4 py-3">Company</th>
                        <th className="px-4 py-3">Overview</th>
                        <th className="px-4 py-3">Target ICP</th>
                        <th className="px-4 py-3">Contacts</th>
                        <th className="px-4 py-3">Leadership</th>
                        <th className="px-4 py-3 text-right">Confidence</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.06]">
                      {results.map((r) => (
                        <tr
                          key={r.domain}
                          onClick={() => {
                            setSelectedDomain(r.domain);
                            setViewMode("dossier");
                          }}
                          className="cursor-pointer transition hover:bg-white/[0.03]"
                        >
                          <td className="px-4 py-3.5 align-top">
                            <div className="font-medium text-white">
                              {r.intelligence?.companyName || r.domain}
                            </div>
                            <div className="font-mono text-[11px] text-zinc-500">
                              {r.domain}
                            </div>
                          </td>
                          <td className="max-w-xs px-4 py-3.5 align-top text-zinc-300">
                            <p className="line-clamp-2">
                              {r.intelligence?.overview || r.error || "—"}
                            </p>
                          </td>
                          <td className="max-w-[200px] px-4 py-3.5 align-top text-zinc-300">
                            <p className="line-clamp-2">
                              {r.intelligence?.targetAudience || "—"}
                            </p>
                          </td>
                          <td className="px-4 py-3.5 align-top font-mono text-[11px] text-zinc-300">
                            {r.intelligence?.contactPoints.slice(0, 2).join(", ") ||
                              "—"}
                          </td>
                          <td className="px-4 py-3.5 align-top text-zinc-300">
                            {r.intelligence?.leadership.length
                              ? `${r.intelligence.leadership.length} profiles`
                              : "—"}
                          </td>
                          <td className="px-4 py-3.5 text-right align-top font-mono font-medium text-emerald-400">
                            {r.intelligence
                              ? `${(r.intelligence.confidenceScore * 100).toFixed(0)}%`
                              : "0%"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : (
              /* Master-Detail Dossier Workspace */
              <div className="grid gap-5 lg:grid-cols-12">
                {/* Left Sidebar List */}
                <div className="space-y-2 lg:col-span-4">
                  {results.map((r) => {
                    const isSelected = activeResult?.domain === r.domain;
                    return (
                      <button
                        key={r.domain}
                        type="button"
                        onClick={() => setSelectedDomain(r.domain)}
                        className={`w-full rounded-xl border p-4 text-left transition ${
                          isSelected
                            ? "border-white/25 bg-white/[0.06]"
                            : "border-white/[0.07] bg-zinc-950/60 hover:border-white/15 hover:bg-white/[0.03]"
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="truncate text-sm font-semibold text-white">
                              {r.intelligence?.companyName || r.domain}
                            </p>
                            <p className="truncate font-mono text-xs text-zinc-400">
                              {r.domain}
                            </p>
                          </div>
                          {r.intelligence ? (
                            <span className="shrink-0 rounded-md border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 font-mono text-[11px] font-medium text-emerald-400 tabular-nums">
                              {(r.intelligence.confidenceScore * 100).toFixed(0)}%
                            </span>
                          ) : (
                            <span className="shrink-0 rounded-md border border-rose-500/25 bg-rose-500/10 px-2 py-0.5 font-mono text-[11px] text-rose-400">
                              ERR
                            </span>
                          )}
                        </div>
                        <div className="mt-3 flex items-center gap-3 font-mono text-[11px] text-zinc-500">
                          <span>
                            {r.crawledPages.filter((p) => p.status === "ok").length}{" "}
                            pages
                          </span>
                          <span>·</span>
                          <span>{r.tokenMetrics.tokenSavingsPercent}% saved</span>
                          <span>·</span>
                          <span>{(r.durationMs / 1000).toFixed(1)}s</span>
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* Right Detail Dossier */}
                {activeResult && (
                  <div className="rounded-2xl border border-white/10 bg-zinc-950/80 lg:col-span-8">
                    <div className="flex flex-col justify-between gap-4 border-b border-white/[0.08] p-6 sm:flex-row sm:items-center">
                      <div>
                        <div className="flex flex-wrap items-center gap-2.5">
                          <h2 className="text-xl font-semibold tracking-tight text-white">
                            {activeResult.intelligence?.companyName ||
                              activeResult.domain}
                          </h2>
                          <a
                            href={`https://${activeResult.domain}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-white/[0.03] px-2 py-0.5 font-mono text-xs text-zinc-300 transition hover:border-white/25 hover:text-white"
                          >
                            {activeResult.domain}
                            <ArrowUpRight className="h-3 w-3" />
                          </a>
                          {activeResult.searchEnriched && (
                            <span className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-white/[0.05] px-2 py-0.5 text-[11px] text-zinc-300">
                              <Search className="h-3 w-3" />
                              Search Enriched
                            </span>
                          )}
                        </div>
                        <p className="mt-1 font-mono text-xs text-zinc-500">
                          Model: {activeResult.tokenMetrics.modelUsed} ·{" "}
                          {activeResult.tokenMetrics.optimizedTokens.toLocaleString()}{" "}
                          tokens
                        </p>
                      </div>

                      <div className="inline-flex rounded-lg border border-white/10 bg-black/40 p-0.5">
                        <button
                          type="button"
                          onClick={() => setDetailTab("overview")}
                          className={`rounded-md px-3 py-1.5 text-xs font-medium transition ${
                            detailTab === "overview"
                              ? "bg-white/10 text-white"
                              : "text-zinc-400 hover:text-zinc-200"
                          }`}
                        >
                          Intelligence
                        </button>
                        <button
                          type="button"
                          onClick={() => setDetailTab("telemetry")}
                          className={`rounded-md px-3 py-1.5 text-xs font-medium transition ${
                            detailTab === "telemetry"
                              ? "bg-white/10 text-white"
                              : "text-zinc-400 hover:text-zinc-200"
                          }`}
                        >
                          Crawl &amp; Cost
                        </button>
                      </div>
                    </div>

                    {detailTab === "overview" ? (
                      activeResult.intelligence ? (
                        <div className="space-y-6 p-6">
                          <div>
                            <h3 className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">
                              Company Overview
                            </h3>
                            <p className="mt-2 text-sm leading-relaxed text-zinc-200">
                              {activeResult.intelligence.overview}
                            </p>
                          </div>

                          <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-4">
                            <h3 className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">
                              Target Audience / ICP
                            </h3>
                            <p className="mt-1.5 text-sm text-zinc-100">
                              {activeResult.intelligence.targetAudience}
                            </p>
                          </div>

                          <div className="grid gap-6 sm:grid-cols-2">
                            {/* Contact Points */}
                            <div>
                              <h3 className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-zinc-500">
                                <Mail className="h-3.5 w-3.5" />
                                Contact Points
                              </h3>
                              {activeResult.intelligence.contactPoints.length >
                              0 ? (
                                <div className="mt-2.5 flex flex-wrap gap-2">
                                  {activeResult.intelligence.contactPoints.map(
                                    (email) => (
                                      <button
                                        key={email}
                                        type="button"
                                        onClick={() => handleCopyEmail(email)}
                                        className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-1.5 font-mono text-xs text-zinc-200 transition hover:border-white/25"
                                      >
                                        {email}
                                        {copiedEmail === email ? (
                                          <Check className="h-3 w-3 text-emerald-400" />
                                        ) : (
                                          <Copy className="h-3 w-3 text-zinc-500" />
                                        )}
                                      </button>
                                    )
                                  )}
                                </div>
                              ) : (
                                <p className="mt-2 text-xs text-zinc-500">
                                  No public emails exposed on crawled pages.
                                </p>
                              )}
                            </div>

                            {/* Leadership */}
                            <div>
                              <h3 className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-zinc-500">
                                <Users className="h-3.5 w-3.5" />
                                Key Leadership
                              </h3>
                              {activeResult.intelligence.leadership.length >
                              0 ? (
                                <ul className="mt-2.5 space-y-2">
                                  {activeResult.intelligence.leadership.map(
                                    (person, i) => (
                                      <li
                                        key={`${person.name}-${i}`}
                                        className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.07] bg-white/[0.02] px-3 py-2"
                                      >
                                        <div className="min-w-0">
                                          <p className="truncate text-xs font-medium text-white">
                                            {person.name}
                                          </p>
                                          <p className="truncate text-[11px] text-zinc-400">
                                            {person.role}
                                          </p>
                                        </div>
                                        {person.linkedinUrl && (
                                          <a
                                            href={person.linkedinUrl}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="shrink-0 rounded border border-white/10 px-2 py-0.5 font-mono text-[10px] text-zinc-300 transition hover:border-white/30 hover:text-white"
                                          >
                                            LinkedIn ↗
                                          </a>
                                        )}
                                      </li>
                                    )
                                  )}
                                </ul>
                              ) : (
                                <p className="mt-2 text-xs text-zinc-500">
                                  No leadership profiles discovered.
                                </p>
                              )}
                            </div>
                          </div>
                        </div>
                      ) : (
                        <div className="p-6 text-sm text-rose-300">
                          {activeResult.error ||
                            "Unable to extract intelligence for this domain."}
                        </div>
                      )
                    ) : (
                      /* Telemetry & Crawl Logs Tab */
                      <div className="space-y-5 p-6 text-xs">
                        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                          <TelemetryBox
                            label="Raw HTML"
                            value={`${(
                              activeResult.tokenMetrics.rawHtmlBytes / 1024
                            ).toFixed(1)} KB`}
                          />
                          <TelemetryBox
                            label="Token Savings"
                            value={`${activeResult.tokenMetrics.tokenSavingsPercent}%`}
                          />
                          <TelemetryBox
                            label="Prompt Tokens"
                            value={activeResult.tokenMetrics.llmPromptTokens.toLocaleString()}
                          />
                          <TelemetryBox
                            label="API Cost"
                            value={`$${activeResult.tokenMetrics.estimatedCostUsd.toFixed(
                              6
                            )}`}
                          />
                        </div>

                        <div className="overflow-x-auto rounded-xl border border-white/[0.08]">
                          <table className="w-full text-left font-mono text-[11px]">
                            <thead>
                              <tr className="border-b border-white/[0.08] bg-white/[0.02] text-zinc-400">
                                <th className="px-3 py-2.5">Path</th>
                                <th className="px-3 py-2.5">Status</th>
                                <th className="px-3 py-2.5">Latency</th>
                                <th className="px-3 py-2.5">Raw</th>
                                <th className="px-3 py-2.5">Cleaned</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-white/[0.05]">
                              {activeResult.crawledPages.map((p) => (
                                <tr key={p.url} className="text-zinc-300">
                                  <td className="px-3 py-2">{p.path}</td>
                                  <td className="px-3 py-2">
                                    <span
                                      className={
                                        p.status === "ok"
                                          ? "text-emerald-400"
                                          : "text-rose-400"
                                      }
                                    >
                                      {p.statusCode ?? "ERR"}
                                    </span>
                                  </td>
                                  <td className="px-3 py-2">{p.durationMs}ms</td>
                                  <td className="px-3 py-2">
                                    {(p.rawBytes / 1024).toFixed(1)} KB
                                  </td>
                                  <td className="px-3 py-2">
                                    {p.cleanedChars.toLocaleString()} ch
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </section>
        ) : (
          !isRunning && (
            /* Bento Architecture Showcase (Initial State) */
            <section className="mx-auto mt-14 max-w-5xl">
              <div className="grid gap-4 md:grid-cols-3">
                <div className="rounded-2xl border border-white/[0.08] bg-zinc-950/70 p-6 md:col-span-2">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-[11px] uppercase tracking-wider text-zinc-500">
                      01 · DOM Token Compression
                    </span>
                    <span className="rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-0.5 font-mono text-[11px] text-emerald-400">
                      ~98% smaller
                    </span>
                  </div>
                  <h3 className="mt-3 text-lg font-semibold tracking-tight text-white">
                    Zero raw HTML dumps sent to your LLM.
                  </h3>
                  <p className="mt-1.5 text-sm leading-relaxed text-zinc-400">
                    Automatically discovers <code className="text-zinc-200">/about</code>,{" "}
                    <code className="text-zinc-200">/team</code>,{" "}
                    <code className="text-zinc-200">/contact</code>, and{" "}
                    <code className="text-zinc-200">/pricing</code>, strips
                    scripts, SVGs, and nav boilerplate, and preserves JSON-LD
                    and contact signals.
                  </p>
                  <div className="mt-5 grid grid-cols-3 gap-3 rounded-xl border border-white/[0.06] bg-black/50 p-3.5 font-mono text-xs">
                    <div>
                      <span className="text-zinc-500">Raw DOM</span>
                      <p className="mt-1 text-zinc-200">~180 KB</p>
                    </div>
                    <div>
                      <span className="text-zinc-500">Optimized</span>
                      <p className="mt-1 text-emerald-400">~2.4 KB</p>
                    </div>
                    <div>
                      <span className="text-zinc-500">Validation</span>
                      <p className="mt-1 text-zinc-200">Strict Zod</p>
                    </div>
                  </div>
                </div>

                <div className="flex flex-col justify-between rounded-2xl border border-white/[0.08] bg-zinc-950/70 p-6">
                  <div>
                    <span className="font-mono text-[11px] uppercase tracking-wider text-zinc-500">
                      02 · Quick Benchmark
                    </span>
                    <h3 className="mt-3 text-lg font-semibold tracking-tight text-white">
                      Test 3 live targets now.
                    </h3>
                    <p className="mt-1.5 text-sm text-zinc-400">
                      Run the full pipeline against{" "}
                      <span className="font-mono text-zinc-200">postman.com</span>,{" "}
                      <span className="font-mono text-zinc-200">supabase.com</span>,
                      and <span className="font-mono text-zinc-200">vapi.ai</span>.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => runEnrichment(TEST_TARGETS)}
                    className="mt-6 inline-flex w-full items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/[0.05] px-4 py-2.5 text-xs font-medium text-white transition hover:bg-white/[0.1]"
                  >
                    <Terminal className="h-3.5 w-3.5" />
                    Run Live Benchmark
                  </button>
                </div>
              </div>
            </section>
          )
        )}
      </main>
    </div>
  );
}

function StatInline({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <span className="text-[11px] uppercase tracking-wider text-zinc-500">
        {label}
      </span>
      <p className="font-mono text-base font-semibold text-white tabular-nums">
        {value}
      </p>
    </div>
  );
}

function TelemetryBox({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-white/[0.07] bg-white/[0.02] p-3">
      <span className="text-[11px] text-zinc-500">{label}</span>
      <p className="mt-1 font-mono text-sm font-semibold text-white tabular-nums">
        {value}
      </p>
    </div>
  );
}

function triggerDownload(content: string, filename: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
