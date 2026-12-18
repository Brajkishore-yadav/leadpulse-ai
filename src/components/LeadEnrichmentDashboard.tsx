"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Cpu,
  Database,
  Download,
  FileJson,
  FileSpreadsheet,
  Globe,
  Layers,
  ExternalLink,
  Loader2,
  Mail,
  Plus,
  Search,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  Users,
  XCircle,
  Zap,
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

const STAGE_LABELS: Record<PipelineStage, string> = {
  queued: "Queued",
  crawling: "Step 1 · Crawling & Discovery",
  optimizing: "Step 2 · DOM Token Optimization",
  extracting: "Step 3 · Structured Extraction",
  searching: "Bonus · External LinkedIn Search",
  completed: "Completed",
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
  const [expandedCards, setExpandedCards] = useState<Record<string, boolean>>(
    {}
  );
  const [copiedEmail, setCopiedEmail] = useState<string | null>(null);
  const [health, setHealth] = useState<HealthInfo | null>(null);

  useEffect(() => {
    fetch("/api/health")
      .then((r) => (r.ok ? r.json() : null))
      .then((data: HealthInfo | null) => {
        if (data) setHealth(data);
      })
      .catch(() => {
        // Non-blocking health check
      });
  }, []);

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
      setFormError("Enter at least one valid domain (e.g., supabase.com).");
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

  const loadPresetTargets = () => {
    setFormError(null);
    setDomains(TEST_TARGETS);
  };

  const runEnrichment = async () => {
    if (domainInput.trim()) {
      parseAndAddDomains(domainInput);
    }

    const targetList = domainInput.trim()
      ? Array.from(
          new Set([
            ...domains,
            ...domainInput
              .split(/[\s,;]+/)
              .map((s) =>
                s
                  .trim()
                  .toLowerCase()
                  .replace(/^https?:\/\//, "")
                  .replace(/^www\./, "")
                  .split("/")[0]
              )
              .filter(Boolean),
          ])
        )
      : domains;

    if (targetList.length === 0) {
      setFormError("Add at least one company domain before running the agent.");
      return;
    }

    setIsRunning(true);
    setApiError(null);
    setFormError(null);
    setResults([]);

    const initialLive: Record<string, LiveDomainState> = {};
    for (const d of targetList) {
      initialLive[d] = {
        domain: d,
        stage: "queued",
        message: "Waiting for worker slot...",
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
            } else if (evt.type === "batch_complete" && evt.results) {
              setResults(evt.results);
            }
          } catch {
            // Ignore malformed SSE chunk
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
    const payload = JSON.stringify(results, null, 2);
    triggerDownload(payload, "output.json", "application/json");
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
    setTimeout(() => setCopiedEmail(null), 1800);
  };

  return (
    <div className="min-h-screen text-slate-100">
      {/* Top Navigation / Brand Header */}
      <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-slate-950/80 backdrop-blur-xl">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-4 py-3.5 sm:px-6 lg:px-8">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-cyan-500 to-emerald-500 text-slate-950 shadow-lg shadow-cyan-500/20">
              <Bot className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-base font-semibold tracking-tight text-white sm:text-lg">
                  LeadPulse AI
                </h1>
                <span className="rounded-full border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 font-mono text-[11px] font-medium text-cyan-300">
                  v1.0
                </span>
              </div>
              <p className="text-xs text-slate-400">
                Autonomous Lead Enrichment &amp; DOM Token Optimization Agent
              </p>
            </div>
          </div>

          {health && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-800 bg-slate-900/90 px-3 py-1 text-slate-300">
                <Cpu className="h-3.5 w-3.5 text-cyan-400" />
                {health.activeLlm}
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-800 bg-slate-900/90 px-3 py-1 text-slate-300">
                <Search className="h-3.5 w-3.5 text-emerald-400" />
                {health.activeSearch}
              </span>
            </div>
          )}
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-8 px-4 py-8 sm:px-6 lg:px-8">
        {/* Control Panel */}
        <section className="rounded-2xl border border-slate-800/90 bg-slate-900/60 p-5 shadow-2xl shadow-black/40 backdrop-blur-md sm:p-6">
          <div className="flex flex-col justify-between gap-4 border-b border-slate-800/80 pb-5 sm:flex-row sm:items-center">
            <div>
              <h2 className="flex items-center gap-2 text-base font-semibold text-white">
                <Globe className="h-4 w-4 text-cyan-400" />
                Target Company Domains
              </h2>
              <p className="mt-1 text-xs text-slate-400">
                Enter one or more domains (comma, space, or newline separated).
                The agent crawls homepages + key subpages, strips boilerplate,
                and outputs structured intelligence.
              </p>
            </div>
            <button
              type="button"
              onClick={loadPresetTargets}
              disabled={isRunning}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-3 py-2 text-xs font-medium text-cyan-300 transition hover:bg-cyan-500/20 disabled:opacity-50"
            >
              <Sparkles className="h-3.5 w-3.5" />
              Load Test Targets (postman, supabase, vapi)
            </button>
          </div>

          {/* Domain Input + Chips */}
          <div className="mt-5 space-y-4">
            <div className="flex flex-col gap-2.5 sm:flex-row">
              <div className="relative flex-1">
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
                  placeholder="Add domains e.g. stripe.com, linear.app, vercel.com"
                  aria-label="Target company domains"
                  disabled={isRunning}
                  className="w-full rounded-xl border border-slate-700/80 bg-slate-950/80 px-4 py-2.5 text-sm text-white placeholder-slate-500 outline-none transition focus:border-cyan-500 focus:ring-2 focus:ring-cyan-500/20 disabled:opacity-60"
                />
              </div>
              <button
                type="button"
                onClick={() => parseAndAddDomains(domainInput)}
                disabled={isRunning || !domainInput.trim()}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-4 py-2.5 text-sm font-medium text-slate-200 transition hover:bg-slate-700 disabled:opacity-40"
              >
                <Plus className="h-4 w-4" />
                Add
              </button>
            </div>

            {formError && (
              <div
                role="alert"
                className="flex items-center gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300"
              >
                <AlertTriangle className="h-4 w-4 shrink-0" />
                {formError}
              </div>
            )}

            {/* Active Domain Chips */}
            <div className="flex flex-wrap items-center gap-2">
              {domains.length === 0 ? (
                <span className="text-xs italic text-slate-500">
                  No domains queued. Add a domain above or load the 3 test
                  targets.
                </span>
              ) : (
                domains.map((d) => (
                  <span
                    key={d}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-800/80 px-3 py-1.5 font-mono text-xs text-slate-200"
                  >
                    <span className="h-1.5 w-1.5 rounded-full bg-cyan-400" />
                    {d}
                    <button
                      type="button"
                      onClick={() => removeDomain(d)}
                      disabled={isRunning}
                      aria-label={`Remove ${d}`}
                      className="ml-1 text-slate-400 transition hover:text-rose-400 disabled:opacity-40"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </span>
                ))
              )}
            </div>

            {/* Pipeline Options & Execute CTA */}
            <div className="flex flex-col justify-between gap-4 border-t border-slate-800/80 pt-4 sm:flex-row sm:items-center">
              <div className="flex flex-wrap items-center gap-4 text-xs text-slate-300">
                <label className="flex items-center gap-2">
                  <span className="text-slate-400">Max Subpages:</span>
                  <select
                    value={maxSubpages}
                    onChange={(e) => setMaxSubpages(Number(e.target.value))}
                    disabled={isRunning}
                    className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white outline-none focus:border-cyan-500"
                  >
                    <option value={2}>2 pages</option>
                    <option value={4}>4 pages</option>
                    <option value={6}>6 pages</option>
                  </select>
                </label>

                <label className="flex cursor-pointer items-center gap-2 select-none">
                  <input
                    type="checkbox"
                    checked={enableSearchEnrichment}
                    onChange={(e) =>
                      setEnableSearchEnrichment(e.target.checked)
                    }
                    disabled={isRunning}
                    className="h-4 w-4 rounded border-slate-700 bg-slate-950 text-cyan-500 focus:ring-cyan-500/30"
                  />
                  <span>External LinkedIn Search Fallback</span>
                </label>
              </div>

              <button
                type="button"
                onClick={runEnrichment}
                disabled={isRunning || (domains.length === 0 && !domainInput.trim())}
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-cyan-500 to-emerald-500 px-5 py-2.5 text-sm font-semibold text-slate-950 shadow-lg shadow-cyan-500/20 transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isRunning ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Agent Running...
                  </>
                ) : (
                  <>
                    <Zap className="h-4 w-4" />
                    Run Enrichment Pipeline
                  </>
                )}
              </button>
            </div>
          </div>
        </section>

        {/* Global API Error */}
        {apiError && (
          <div
            role="alert"
            className="flex items-start gap-3 rounded-xl border border-rose-500/40 bg-rose-950/40 p-4 text-sm text-rose-200"
          >
            <XCircle className="mt-0.5 h-5 w-5 shrink-0 text-rose-400" />
            <div>
              <p className="font-semibold">Pipeline Error</p>
              <p className="mt-0.5 text-xs text-rose-300">{apiError}</p>
            </div>
          </div>
        )}

        {/* Real-time Streaming Progress Tracker */}
        {isRunning && Object.keys(liveStates).length > 0 && (
          <section className="rounded-2xl border border-cyan-500/20 bg-slate-900/70 p-5">
            <div className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-cyan-300">
              <Activity className="h-4 w-4 animate-pulse" />
              Live Agent Execution Telemetry
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {Object.values(liveStates).map((item) => (
                <div
                  key={item.domain}
                  className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs font-semibold text-white">
                      {item.domain}
                    </span>
                    {item.stage === "completed" ? (
                      <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                    ) : item.stage === "failed" ? (
                      <XCircle className="h-4 w-4 text-rose-400" />
                    ) : (
                      <Loader2 className="h-4 w-4 animate-spin text-cyan-400" />
                    )}
                  </div>
                  <p className="mt-1.5 text-[11px] font-medium text-cyan-300">
                    {STAGE_LABELS[item.stage]}
                  </p>
                  <p className="mt-0.5 truncate text-[11px] text-slate-400">
                    {item.message}
                  </p>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Batch Summary & Export Bar */}
        {summary && (
          <section className="space-y-4">
            <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
              <h2 className="text-lg font-semibold text-white">
                Extracted Lead Intelligence
              </h2>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={exportJson}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-cyan-500/50 hover:text-white"
                >
                  <FileJson className="h-3.5 w-3.5 text-cyan-400" />
                  Export output.json
                </button>
                <button
                  type="button"
                  onClick={exportCsv}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-emerald-500/50 hover:text-white"
                >
                  <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-400" />
                  Export output.csv
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <MetricCard
                label="Domains Succeeded"
                value={`${summary.succeeded} / ${summary.total}`}
                icon={<ShieldCheck className="h-4 w-4 text-emerald-400" />}
              />
              <MetricCard
                label="Avg Confidence"
                value={`${summary.avgConfidence}%`}
                icon={<Sparkles className="h-4 w-4 text-cyan-400" />}
              />
              <MetricCard
                label="Token Savings"
                value={`${summary.avgSavings}%`}
                icon={<Layers className="h-4 w-4 text-violet-400" />}
              />
              <MetricCard
                label="Total API Cost"
                value={`$${summary.totalCost}`}
                icon={<Database className="h-4 w-4 text-amber-400" />}
              />
            </div>
          </section>
        )}

        {/* Results Grid */}
        {results.length > 0 ? (
          <section className="grid gap-5">
            {results.map((res) => {
              const intel = res.intelligence;
              const isExpanded = Boolean(expandedCards[res.domain]);

              return (
                <article
                  key={res.domain}
                  className="overflow-hidden rounded-2xl border border-slate-800/90 bg-slate-900/65 shadow-xl transition hover:border-slate-700"
                >
                  {/* Card Header */}
                  <div className="flex flex-col justify-between gap-4 border-b border-slate-800/80 p-5 sm:flex-row sm:items-center">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <h3 className="text-lg font-semibold text-white">
                          {intel?.companyName || res.domain}
                        </h3>
                        <a
                          href={`https://${res.domain}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-950 px-2 py-0.5 font-mono text-xs text-slate-300 transition hover:border-cyan-500/50 hover:text-cyan-300"
                        >
                          {res.domain}
                          <ArrowUpRight className="h-3 w-3" />
                        </a>
                        <StatusBadge status={res.status} />
                        {res.searchEnriched && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-violet-500/30 bg-violet-500/10 px-2.5 py-0.5 text-[11px] font-medium text-violet-300">
                            <Search className="h-3 w-3" />
                            Search Enriched
                          </span>
                        )}
                      </div>
                      <p className="font-mono text-[11px] text-slate-400">
                        {res.crawledPages.filter((p) => p.status === "ok").length}{" "}
                        pages crawled · {(res.durationMs / 1000).toFixed(2)}s ·{" "}
                        {res.tokenMetrics.tokenSavingsPercent}% tokens stripped
                      </p>
                    </div>

                    {intel && (
                      <div className="flex items-center gap-3">
                        <div className="text-right">
                          <div className="text-[11px] uppercase tracking-wider text-slate-400">
                            Confidence
                          </div>
                          <div className="font-mono text-base font-bold text-emerald-400">
                            {(intel.confidenceScore * 100).toFixed(0)}%
                          </div>
                        </div>
                        <div className="h-2.5 w-24 overflow-hidden rounded-full bg-slate-800">
                          <div
                            className="h-full rounded-full bg-gradient-to-r from-cyan-500 to-emerald-400 transition-all"
                            style={{
                              width: `${Math.round(intel.confidenceScore * 100)}%`,
                            }}
                          />
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Card Body */}
                  {intel ? (
                    <div className="grid gap-6 p-5 lg:grid-cols-3">
                      {/* Overview & ICP */}
                      <div className="space-y-4 lg:col-span-2">
                        <div>
                          <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                            Company Overview
                          </h4>
                          <p className="mt-1.5 text-sm leading-relaxed text-slate-200">
                            {intel.overview}
                          </p>
                        </div>

                        <div>
                          <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                            Target Audience / ICP
                          </h4>
                          <p className="mt-1.5 inline-flex items-center gap-2 rounded-lg border border-cyan-500/20 bg-cyan-500/5 px-3 py-2 text-sm text-cyan-200">
                            {intel.targetAudience}
                          </p>
                        </div>

                        {/* Contact Points */}
                        <div>
                          <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                            Public Contact Points
                          </h4>
                          {intel.contactPoints.length > 0 ? (
                            <div className="mt-2 flex flex-wrap gap-2">
                              {intel.contactPoints.map((email) => (
                                <button
                                  key={email}
                                  type="button"
                                  onClick={() => handleCopyEmail(email)}
                                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-xs text-slate-200 transition hover:border-cyan-500/50"
                                >
                                  <Mail className="h-3.5 w-3.5 text-cyan-400" />
                                  {email}
                                  {copiedEmail === email ? (
                                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                                  ) : (
                                    <Copy className="h-3 w-3 text-slate-500" />
                                  )}
                                </button>
                              ))}
                            </div>
                          ) : (
                            <p className="mt-1.5 text-xs italic text-slate-500">
                              No public email addresses exposed on crawled pages.
                            </p>
                          )}
                        </div>
                      </div>

                      {/* Leadership / Team */}
                      <div className="rounded-xl border border-slate-800/80 bg-slate-950/60 p-4">
                        <h4 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
                          <Users className="h-3.5 w-3.5 text-cyan-400" />
                          Key Leadership &amp; Team
                        </h4>
                        {intel.leadership.length > 0 ? (
                          <ul className="mt-3 space-y-2.5">
                            {intel.leadership.map((person, idx) => (
                              <li
                                key={`${person.name}-${idx}`}
                                className="flex items-start justify-between gap-2 rounded-lg border border-slate-800/80 bg-slate-900/70 p-2.5"
                              >
                                <div className="min-w-0">
                                  <p className="truncate text-sm font-medium text-white">
                                    {person.name}
                                  </p>
                                  <p className="truncate text-xs text-slate-400">
                                    {person.role}
                                  </p>
                                </div>
                                <div className="flex shrink-0 items-center gap-1.5">
                                  <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                                    {person.source}
                                  </span>
                                  {person.linkedinUrl && (
                                    <a
                                      href={person.linkedinUrl}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      aria-label={`${person.name} LinkedIn`}
                                      className="rounded-md border border-sky-500/30 bg-sky-500/10 p-1 text-sky-400 transition hover:bg-sky-500/20"
                                    >
                                      <ExternalLink className="h-3.5 w-3.5" />
                                    </a>
                                  )}
                                </div>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="mt-3 text-xs italic text-slate-500">
                            No individual leadership profiles found on crawled
                            pages or search fallback.
                          </p>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="p-5">
                      <div className="flex items-center gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
                        <AlertTriangle className="h-4 w-4 shrink-0" />
                        <span>
                          {res.error ||
                            "Unable to extract structured intelligence for this domain."}
                        </span>
                      </div>
                    </div>
                  )}

                  {/* Expandable Crawl & Token Telemetry */}
                  <div className="border-t border-slate-800/80 bg-slate-950/40">
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedCards((prev) => ({
                          ...prev,
                          [res.domain]: !prev[res.domain],
                        }))
                      }
                      className="flex w-full items-center justify-between px-5 py-3 text-xs font-medium text-slate-400 transition hover:text-slate-200"
                    >
                      <span className="flex items-center gap-2">
                        <Terminal className="h-3.5 w-3.5 text-cyan-400" />
                        Crawl Logs, Token Optimization &amp; Cost Telemetry
                      </span>
                      {isExpanded ? (
                        <ChevronUp className="h-4 w-4" />
                      ) : (
                        <ChevronDown className="h-4 w-4" />
                      )}
                    </button>

                    {isExpanded && (
                      <div className="space-y-4 border-t border-slate-800/70 px-5 py-4 text-xs">
                        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                          <div className="rounded-lg border border-slate-800 bg-slate-900/80 p-3">
                            <span className="text-slate-400">Raw HTML</span>
                            <p className="mt-1 font-mono text-sm font-semibold text-white">
                              {(res.tokenMetrics.rawHtmlBytes / 1024).toFixed(1)}{" "}
                              KB
                            </p>
                          </div>
                          <div className="rounded-lg border border-slate-800 bg-slate-900/80 p-3">
                            <span className="text-slate-400">
                              Optimized Context
                            </span>
                            <p className="mt-1 font-mono text-sm font-semibold text-emerald-400">
                              {res.tokenMetrics.optimizedTokens.toLocaleString()}{" "}
                              tokens
                            </p>
                          </div>
                          <div className="rounded-lg border border-slate-800 bg-slate-900/80 p-3">
                            <span className="text-slate-400">
                              Provider / Model
                            </span>
                            <p className="mt-1 truncate font-mono text-sm font-semibold text-cyan-300">
                              {res.tokenMetrics.modelUsed}
                            </p>
                          </div>
                          <div className="rounded-lg border border-slate-800 bg-slate-900/80 p-3">
                            <span className="text-slate-400">
                              Estimated Cost
                            </span>
                            <p className="mt-1 font-mono text-sm font-semibold text-amber-300">
                              ${res.tokenMetrics.estimatedCostUsd.toFixed(6)}
                            </p>
                          </div>
                        </div>

                        {res.warnings.length > 0 && (
                          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-amber-200">
                            <p className="font-semibold">Resilience Warnings</p>
                            <ul className="mt-1 list-disc pl-4">
                              {res.warnings.map((w, idx) => (
                                <li key={idx}>{w}</li>
                              ))}
                            </ul>
                          </div>
                        )}

                        <div className="overflow-x-auto">
                          <table className="w-full text-left font-mono text-[11px]">
                            <thead>
                              <tr className="border-b border-slate-800 text-slate-400">
                                <th className="pb-2 pr-4">Path</th>
                                <th className="pb-2 pr-4">Status</th>
                                <th className="pb-2 pr-4">Latency</th>
                                <th className="pb-2 pr-4">Raw Bytes</th>
                                <th className="pb-2">Cleaned Chars</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-800/60">
                              {res.crawledPages.map((p) => (
                                <tr key={p.url} className="text-slate-300">
                                  <td className="py-2 pr-4">{p.path}</td>
                                  <td className="py-2 pr-4">
                                    <span
                                      className={
                                        p.status === "ok"
                                          ? "text-emerald-400"
                                          : "text-rose-400"
                                      }
                                    >
                                      {p.statusCode ?? "ERR"}{" "}
                                      {p.error ? `(${p.error})` : ""}
                                    </span>
                                  </td>
                                  <td className="py-2 pr-4">{p.durationMs}ms</td>
                                  <td className="py-2 pr-4">
                                    {p.rawBytes.toLocaleString()} B
                                  </td>
                                  <td className="py-2">
                                    {p.cleanedChars.toLocaleString()} chars
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}
                  </div>
                </article>
              );
            })}
          </section>
        ) : (
          !isRunning && (
            /* Empty State & Architecture Overview */
            <section className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/30 p-8 text-center">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-slate-800 bg-slate-900 text-cyan-400">
                <Download className="h-5 w-5" />
              </div>
              <h3 className="mt-4 text-base font-semibold text-white">
                Ready to Enrich Target Domains
              </h3>
              <p className="mx-auto mt-1.5 max-w-xl text-xs leading-relaxed text-slate-400">
                Click <strong>Run Enrichment Pipeline</strong> above to execute
                live crawling, DOM token optimization, structured LLM
                extraction, and LinkedIn leadership discovery on{" "}
                <span className="font-mono text-slate-300">postman.com</span>,{" "}
                <span className="font-mono text-slate-300">supabase.com</span>,
                and <span className="font-mono text-slate-300">vapi.ai</span>.
              </p>

              <div className="mx-auto mt-8 grid max-w-4xl gap-4 text-left sm:grid-cols-2 lg:grid-cols-4">
                <PipelineStepCard
                  step="01"
                  title="Automated Browsing"
                  desc="Fetches homepage + discovers /about, /team, /company, /contact, /pricing with SPA fallback."
                />
                <PipelineStepCard
                  step="02"
                  title="Token Optimization"
                  desc="Strips scripts, SVGs, CSS & nav boilerplate before LLM inference, cutting tokens by ~85%+."
                />
                <PipelineStepCard
                  step="03"
                  title="Structured Output"
                  desc="Zod-validated JSON schema extraction for Overview, ICP, Emails, Leadership & Confidence."
                />
                <PipelineStepCard
                  step="04"
                  title="Resilience & Search"
                  desc="Per-domain timeout/403/404 isolation + external LinkedIn search fallback & cost telemetry."
                />
              </div>
            </section>
          )
        )}
      </main>
    </div>
  );
}

function MetricCard({
  label,
  value,
  icon,
}: {
  label: string;
  value: string;
  icon: React.ReactNode;
}) {
  return (
    <div className="rounded-xl border border-slate-800/90 bg-slate-900/70 p-4">
      <div className="flex items-center justify-between text-xs text-slate-400">
        <span>{label}</span>
        {icon}
      </div>
      <p className="mt-2 font-mono text-xl font-bold text-white">{value}</p>
    </div>
  );
}

function StatusBadge({ status }: { status: EnrichmentResult["status"] }) {
  if (status === "success") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
        <CheckCircle2 className="h-3 w-3" />
        Success
      </span>
    );
  }
  if (status === "partial") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-0.5 text-[11px] font-medium text-amber-300">
        <AlertTriangle className="h-3 w-3" />
        Partial
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-rose-500/30 bg-rose-500/10 px-2.5 py-0.5 text-[11px] font-medium text-rose-300">
      <XCircle className="h-3 w-3" />
      Failed
    </span>
  );
}

function PipelineStepCard({
  step,
  title,
  desc,
}: {
  step: string;
  title: string;
  desc: string;
}) {
  return (
    <div className="rounded-xl border border-slate-800/80 bg-slate-950/60 p-4">
      <span className="font-mono text-xs font-bold text-cyan-400">
        STEP {step}
      </span>
      <h4 className="mt-1 text-sm font-semibold text-white">{title}</h4>
      <p className="mt-1 text-xs leading-relaxed text-slate-400">{desc}</p>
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
