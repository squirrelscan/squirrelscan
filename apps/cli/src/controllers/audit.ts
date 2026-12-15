// Audit controller - composes crawl + analyze + report

import type { DocumentFetcher } from "@squirrelscan/fetchers";

import { heapStats } from "bun:jsc";
import { Duration, Effect, Fiber, Stream } from "effect";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";

import type { Config } from "@/config";
import type { CrawlerEvent, RateLimitEvent } from "@/crawler/core/types";
import type { TlsEvent } from "@/crawler/fetcher";
import type { CrawlerConfigSnapshot } from "@/crawler/storage/types";
import type { AuditReport, AuditOptions } from "@/types";

import { createCrawler } from "@/crawler/core";
import { createScriptContentCache } from "@/crawler/storage/script-cache";

export type { CrawlerEvent } from "@/crawler/core/types";

import type {
  EntityMap,
  RenderChargeLine,
  RunPhase,
} from "@squirrelscan/core-contracts";
import type {
  RenderedRequestSink,
  RenderRuntimeSink,
} from "@squirrelscan/core-contracts";
import type { ParsedPageCache } from "@squirrelscan/parser";

import {
  createCloudDocumentFetcher,
  createNotEvaluatedCollector,
  buildReportHost,
  emptyRuleCacheStats,
  emptyRuleExecutionResult,
  flattenChecks,
  entityMapVariantKeys,
  readCanonicalVariants,
  type FlatFinding,
  type PageResultSink,
  unfetchedFrontierCount,
  robotsBlockedFrontierCount,
  pageTypeCoverageFor,
  discoveredCoverageFor,
  isRedirectSourcePage,
  targetedCoverageFor,
} from "@squirrelscan/audit-engine";
import { foldEntityMapVariants } from "@squirrelscan/audit-engine/entity-map";
import { createEntityMapCollector } from "@squirrelscan/audit-engine/entity-map/collect";
import {
  offlineAuditSettings,
  targetedAuditSettings,
} from "@squirrelscan/core-contracts/audit-levels";
import { computeCost } from "@squirrelscan/core-contracts/credits";
import { classifyAuditFailureReasonText } from "@squirrelscan/core-contracts/failure-reason";
import { PLANS } from "@squirrelscan/core-contracts/plans";
import {
  redactUrl,
  redactUrlsInText,
} from "@squirrelscan/core-contracts/seed-redirect";
import {
  createConditionalRenderDocumentFetcher,
  CDP_RENDER_FETCHER_ID,
  createCdpRenderFetcher,
  createFetchDocumentFetcher,
} from "@squirrelscan/fetchers";
import { summarizeIgnored } from "@squirrelscan/report/ignored";
import {
  isRuleEnabled,
  pluginNamespaces,
  type PluginRegistrySnapshot,
  type RuleNamespace,
} from "@squirrelscan/rules";
import { loadAllRules } from "@squirrelscan/rules";
import {
  configuredPagePaths,
  eeatCandidatePaths,
  createProbeBudget,
  selectDiscoveryProbes,
} from "@squirrelscan/rules";
import { MAX_DURATION_MAX_PAGE_BYTES } from "@squirrelscan/utils/constants";
import {
  customUserAgent,
  mergeHeaderRecords,
} from "@squirrelscan/utils/headers";
import { tlsFailureCause } from "@squirrelscan/utils/tls-certificate";

import type { RetentionOutcome } from "@/audit/retention";
import type { PreflightBalance } from "@/lib/balance";

import {
  resolveStreamBatch,
  runStreamingPreRules,
  runStreamingRules,
} from "@/audit/adapter";
import {
  absorbExternalLinkUrls,
  createCloudPrefetchCollector,
  createTechDetectSampleCollector,
  resolveDeadLinksBulkChecker,
  runCloudDomainStats,
  runCloudEditorSummary,
  runCloudPrefetchFromPayloads,
  runCloudTechDetect,
  resolveTechnologiesSection,
  localTechBundleLimits,
  type CloudPrefetchResult,
  type CloudTechDetectResult,
} from "@/audit/cloud";
import { gateStage1 } from "@/audit/cloud-gating";
import { startLeaseForStorage } from "@/audit/crawl-lease";
import { entityMapSite, storeEntityMap } from "@/audit/entity-map";
import { guardCollector } from "@/audit/guard-collector";
import {
  ignoreFingerprint,
  previousIgnoreFingerprint,
} from "@/audit/ignore-config";
import {
  createDurationBudget,
  msUntil,
  raceUntil,
  wasCut,
  type DurationCut,
} from "@/audit/max-duration";
import { configDir, loadConfiguredPlugins } from "@/audit/plugins";
import { buildReportRender, createRenderTally } from "@/audit/render-summary";
import {
  decideResume,
  formatResumeRefusal,
  isDirtyConfig,
  resumeOutcome,
  type ResumeDecision,
  type ResumeOutcome,
} from "@/audit/resume-decision";
import {
  RetentionReclaimError,
  auditMayRetire,
  retainRecentAudits,
} from "@/audit/retention";
import {
  createProjectRuleCacheStore,
  ruleCacheEnabled,
} from "@/audit/rule-cache-store";
import {
  buildPartialAudit,
  resolveRulesConfig,
  wcagRuleDisables,
} from "@/audit/rule-filter";
import { RULES_VERSION } from "@/audit/rules-version";
import {
  addPageCheckTallies,
  runSmartAudits,
  REMOVED_STATUSES as SMART_REMOVED_STATUSES,
} from "@/audit/smart-audits";
import { registerOwnedCrawl } from "@/audit/stop-interrupted-crawl";
import { storeFetchedScripts } from "@/audit/store-scripts";
import {
  resolveStreamBatchBytes,
  resolveStreamBatchPagesOverride,
} from "@/audit/stream-batch";
import { createTlsProbe } from "@/audit/tls-probe";
import {
  findConfigFile,
  loadConfig,
  DEFAULT_CRAWLER_CONCURRENCY,
  DEFAULT_CRAWLER_PER_HOST_CONCURRENCY,
  DEFAULT_CRAWLER_PER_HOST_DELAY_MS,
} from "@/config";
import {
  CRAWL_PHASE_DERIVED_MAX_TIMEOUT_MS,
  CRAWL_PHASE_MAX_TIMEOUT_MS,
  CRAWL_PHASE_MIN_TIMEOUT_MS,
  CRAWL_PHASE_PER_PAGE_BUDGET_MS,
  CRAWL_PHASE_SETUP_SLACK_MS,
} from "@/constants";
import {
  type Result,
  ok,
  err,
  commandError,
  ErrorCodes,
} from "@/controllers/types";
import { createHybridDocumentFetcher } from "@/crawl/hybrid-fetcher";
import {
  hostPinningNotice,
  ownHostProbeEgress,
  pinOwnHosts,
} from "@/crawl/pin-own-hosts";
import { resolveSeedRedirect } from "@/crawler/frontier";
import {
  createStorage,
  domainToProjectName,
  resolveProjectDbPath,
} from "@/crawler/storage";
import {
  getGlobalContentStorePutCounts,
  retainGlobalContentStore,
} from "@/crawler/storage/content-store";
import {
  warnEvictedPages,
  warnRefetchedPages,
} from "@/crawler/storage/eviction-notice";
import { getGlobalLinkCache } from "@/crawler/storage/link-cache";
import {
  checkAuditStores,
  formatStoreProblems,
} from "@/crawler/storage/store-check";
import { isPermanentStorageError } from "@/crawler/storage/types";
import { preflightBalanceOf } from "@/lib/balance";
import { botProtectionNotice } from "@/lib/bot-protection-notice";
import { probeHost } from "@/lib/host-probe";
import { resolvePageLimit } from "@/lib/page-limit";
import {
  reconstructReport,
  stampCrawlPhaseCut,
  withMaxDurationCut,
} from "@/reports/reconstruct";
import { detectRunner } from "@/self/install-meta";
import { createCloudClientFromSettings } from "@/tools/cloud";
import { initRequestTool, installRuleRequestTool } from "@/tools/request";
import { cwdOr } from "@/utils/cwd";
import { configureLogger, logger } from "@/utils/logger";
import { checkReachability } from "@/utils/reachability";
import { summarizeRenderTimings } from "@/utils/render-timing-summary";
import {
  getHostname,
  getOrigin,
  isLoopbackHost,
  parseUserUrl,
} from "@/utils/url";
import { resolveStickyUserAgent } from "@/utils/user-agent";

import { version as cliVersion } from "../../package.json";

export interface AuditProgress {
  /** The same names a hosted run reports (`RunPhase`), so one list says what a person watching sees. */
  phase: RunPhase;
  current?: number;
  total?: number;
  /**
   * Free-text detail for the cloud phase (service + batch progress). For `walk`,
   * `current` is the pages of the pre-rules walk done so far out of `total`.
   */
  detail?: string;
}

export type ProgressCallback = (progress: AuditProgress) => void;

/**
 * Crawler options for a targeted run: `--url` pages (#1777) and the bounded
 * `--compare-url` comparison set for site rules (#2096). Empty lists are
 * omitted so a normal crawl is unchanged.
 */
export function targetedCrawlerOptions(
  options: Pick<AuditOptions, "targetUrls" | "compareUrls">
): { targetUrls?: string[]; compareUrls?: string[] } {
  return {
    ...(options.targetUrls && options.targetUrls.length > 0
      ? { targetUrls: options.targetUrls }
      : {}),
    ...(options.compareUrls && options.compareUrls.length > 0
      ? { compareUrls: options.compareUrls }
      : {}),
  };
}

export type CrawlerEventCallback = (event: CrawlerEvent) => void;

export interface RunAuditOptions extends AuditOptions {
  /**
   * Plugin rule namespaces for this run (#1375): the one list reaches both the rule
   * runner and `selectDiscoveryProbes`, so a plugin rule that reads a probe keeps it
   * under `--rule-exclude ax`. Plugins named in `[plugins]` go through `plugins`.
   */
  pluginNamespaces?: RuleNamespace[];
  /**
   * An already-loaded plugin pack (#1599). Omitted: the audit loads the plugins the
   * project config names that the user also allowlisted in `~/.squirrel/settings.json`.
   * Passing `{ rules: [], listeners: new Map() }` turns config plugins off.
   */
  plugins?: PluginRegistrySnapshot;
  onProgress?: ProgressCallback;
  onEvent?: CrawlerEventCallback;
  configPath?: string;
  documentFetcher?: DocumentFetcher;
  externalLinksEnabled?: boolean;
  /** repo#2729: false switches the internal link probe off for this run. */
  internalLinksEnabled?: boolean;
  /**
   * repo#3881: force `ax/commerce-readiness` on or off for this run when site-type detection is
   * wrong. Absent or "auto" keeps the site-type gate. Sets `[rule_options."ax/commerce-readiness"] applies`.
   */
  commerceReadiness?: "auto" | "on" | "off";
  /** #2307: false switches the page classifier off for this run (markup-only link sections). */
  classifierEnabled?: boolean;
  externalLinksConcurrency?: number;
  externalLinksTimeoutMs?: number;
  crawlerTimeoutMs?: number;
  /**
   * Hard wall-clock backstop for the whole crawl phase (ms). On expiry the
   * crawler is stopped and the audit proceeds with whatever pages were
   * collected (or fails clearly if none) — so a wedged crawl can never hang
   * the CLI indefinitely. <=0 disables. Default: computed from maxPages /
   * concurrency. Mirrors the cloud container path (audit-engine cloud-runner).
   */
  crawlPhaseTimeoutMs?: number;
  /** Max time for the rules phase in ms (default: unlimited) */
  rulesPhaseTimeoutMs?: number;
  /** Fill each page's rule count in the report (`--include-pages`, #1260). */
  includePages?: boolean;
  /** Build the whole local report body however large the crawl (`--full-report`, repo#2352). */
  fullReport?: boolean;
  /**
   * Wall-clock budget for the whole audit, in seconds (#1271). At the budget the
   * crawl stops launching work, the rules run on what was fetched and the report is
   * `partial` with reason code `max_duration`. Overrides `[crawler] max_duration`;
   * unset means no budget.
   */
  maxDurationSeconds?: number;
  /** Epoch ms the budget counts from; the command passes its own start so the probes before the crawl are inside it. */
  maxDurationStartedAt?: number;
  /** Max resources to check per category (CSS, images, scripts) in the rules phase */
  resourceCheckMaxItems?: number;
  /** Timeout per individual resource check in ms (overrides default 10s) */
  resourceCheckTimeoutMs?: number;
  /**
   * TTY confirmation for cloud spend above `[cloud].confirm_threshold`.
   * Absent (non-TTY / --yes) → prefetch proceeds without asking.
   */
  confirmCloudSpend?: (
    estimatedCredits: number,
    balance: PreflightBalance
  ) => Promise<boolean>;
  /** User accepted the cost-disclosing consent prompt under a cap → skip the
   * post-crawl prefetch confirm, and the link-check confirm (#801: its charge
   * is in the capped estimate). Tech/editor keep their own gates. */
  cloudConsented?: boolean;
  /**
   * Concrete fetch mode for this run, already resolved by the caller from
   * flags/config/auth-consent. Folded into `[cloud].rendering` by
   * `mergeOptionsToConfig`. When omitted, `[cloud].rendering` decides; an unset
   * config value ("auto") means plain HTTP here — the authed-default rendering
   * is resolved in the CLI layer, never silently in the engine.
   */
  cloudRendering?: "http" | "browser";
  /**
   * Resolver for this run's cloud run id (#1134), threaded onto render submits so
   * the render debit is attributed to the audit in the ledger. A resolver (not a
   * value) because CLI run registration is async and may resolve after the crawl
   * starts. Pricing v11 (#2290) bills an attributed render as the page's audit
   * charge and an untagged one as a separate standalone render, so the resolver
   * may return a promise that waits for register to settle.
   */
  getRunId?: () => string | undefined | Promise<string | undefined>;
  /**
   * Render strategy when rendering is on (#294): "auto" = HTTP-first hybrid
   * (render only client-side-rendered pages), "all" = render every HTML page.
   * Resolved by the CLI from `--render-mode` / `[cloud].render`. Undefined →
   * coverage-driven default (quick → auto, surface/full → all).
   */
  renderStrategy?: "auto" | "all";
  /**
   * Chrome DevTools Protocol endpoint to render pages in (#2306). The command layer resolves it
   * from `--render-cdp` or `[render] cdp_url` and sets it only when it won over the other render
   * flags. Set: the crawl uses the `cdp-render` fetcher, never the cloud one.
   */
  renderCdpUrl?: string;
  /** The user allowed a `renderCdpUrl` that is not a loopback address. */
  renderCdpAllowRemote?: boolean;
  /**
   * Whether cloud is usable this run — resolved ONCE by the CLI layer (token
   * present AND a balance call succeeded). `false` means the session is expired
   * or the API is unreachable, so every cloud step skips cleanly (no client is
   * built, nothing is attempted, no per-step "failed" noise). Omitted/undefined
   * preserves legacy behaviour (treated as available) for non-CLI callers/tests.
   */
  cloudAvailable?: boolean;
  /**
   * Called when the post-audit retention pass retired something (#1912), so the
   * CLI can say so. Not called when it retired nothing, and never on a failed
   * audit. The controller does not print: the notice belongs on stderr, and
   * only the command layer knows that.
   */
  onRetention?: (outcome: RetentionOutcome) => void;
}

/**
 * Resolve the crawl's DocumentFetcher. Cloud browser rendering applies only
 * when the resolved `[cloud].rendering` is exactly "browser", cloud is enabled,
 * the user is authed, and no caller-supplied fetcher exists. "http" and the
 * unset "auto" value both keep plain-HTTP behavior (undefined → crawler default).
 *
 * In `quick` coverage (#294) we don't browser-render every page — quick already
 * skips link discovery + cloud enrichment, and rendering all pages serially
 * (~15–30s each, 1-at-a-time on Free) makes a "quick" audit take minutes. Quick
 * uses an HTTP-first hybrid: plain HTTP for every page, re-rendering ONLY pages
 * detected as client-side-rendered shells. surface/full still render every page.
 */
/** What the controller wants to hear from the render fetcher beyond its log lines (#1664). */
export interface ResolveFetcherHooks {
  /** Rendering was asked for and did not carry the crawl: the reason, for the report. */
  onFallbackReason?: (reason: string) => void;
}

/**
 * The `cdp-render` fetcher (#2306): pages open in the user's own Chrome, plain HTTP backs every page
 * the browser cannot render. Same `auto`/`all` strategies as cloud rendering; no cloud client, no
 * credits. Strategy: explicit option or `[cloud].render`, else the coverage default.
 */
function resolveCdpDocumentFetcher(
  endpoint: string,
  options: RunAuditOptions,
  mergedConfig: Config,
  isQuickMode: boolean,
  hooks: ResolveFetcherHooks
): DocumentFetcher {
  const httpFetcher = createFetchDocumentFetcher();
  const renderFetcher = createCdpRenderFetcher({
    endpoint,
    allowRemote: options.renderCdpAllowRemote === true,
    fallback: httpFetcher,
    onFallback: (reason) => {
      logger.warn(`${reason}; continuing with plain HTTP fetch`);
      hooks.onFallbackReason?.(reason);
    },
    onPageFallback: (url, reason) =>
      logger.info(`Chrome did not render ${url} (${reason}); using plain HTTP`),
  });
  const strategy =
    options.renderStrategy ??
    (mergedConfig.cloud.render === "auto" || mergedConfig.cloud.render === "all"
      ? mergedConfig.cloud.render
      : undefined) ??
    (isQuickMode ? "auto" : "all");
  if (strategy === "auto") {
    return withClose(
      createHybridDocumentFetcher({
        http: httpFetcher,
        render: renderFetcher,
        onUpgrade: (url) =>
          logger.debug("hybrid: upgrading CSR shell to Chrome render", url),
      }),
      renderFetcher
    );
  }
  return renderFetcher;
}

/** A fetcher that closes `inner`'s browser connection when closed. */
function withClose(
  fetcher: DocumentFetcher,
  inner: { close(): Promise<void> }
): DocumentFetcher {
  return Object.assign(fetcher, { close: () => inner.close() });
}

/** Close the browser connection a CDP fetcher holds, if it holds one. */
export async function closeDocumentFetcher(
  fetcher: DocumentFetcher | undefined
): Promise<void> {
  const close = (fetcher as { close?: () => Promise<void> } | undefined)?.close;
  if (typeof close === "function") await close.call(fetcher).catch(() => {});
}

export function resolveDocumentFetcher(
  options: RunAuditOptions,
  mergedConfig: Config,
  onRenderCharged?: (
    units: number,
    credits: number,
    breakdown: RenderChargeLine[]
  ) => void,
  isQuickMode = false,
  hooks: ResolveFetcherHooks = {}
): DocumentFetcher | undefined {
  if (options.documentFetcher) return options.documentFetcher;
  const cdpUrl = options.renderCdpUrl;
  if (cdpUrl) {
    return resolveCdpDocumentFetcher(
      cdpUrl,
      options,
      mergedConfig,
      isQuickMode,
      hooks
    );
  }
  // Cloud unusable (expired/unreachable) → no render fetcher even for explicit
  // --render (resolveCloudRendering returns "browser" before checking auth).
  if (
    options.cloudAvailable === false ||
    !mergedConfig.cloud.enabled ||
    mergedConfig.cloud.rendering !== "browser"
  ) {
    if (
      options.cloudAvailable === false &&
      mergedConfig.cloud.rendering === "browser"
    ) {
      logger.warn(
        "Cloud rendering requested but cloud is unavailable (signed out / API unreachable); using plain HTTP fetch"
      );
      hooks.onFallbackReason?.("cloud unavailable (signed out or unreachable)");
    }
    return undefined;
  }
  const client = createCloudClientFromSettings();
  if (!client) {
    logger.warn(
      "Cloud rendering requested but you are not logged in; using plain HTTP fetch"
    );
    hooks.onFallbackReason?.("not logged in");
    return undefined;
  }

  const httpFetcher = createFetchDocumentFetcher();
  const renderFetcher = createCloudDocumentFetcher(client, {
    fallback: httpFetcher,
    onFallback: (reason) => {
      logger.warn(
        `Cloud rendering unavailable (${reason}); continuing with plain HTTP fetch`
      );
      hooks.onFallbackReason?.(reason);
    },
    onRenderBlock: (url) =>
      // info (not debug): on a site that walls the renderer, the user should see
      // pages are silently dropping to plain HTTP (not JS-rendered results).
      logger.info(
        `render blocked by site (bot wall/403/WAF); retrying ${url} via direct fetch`
      ),
    onRenderCharged,
    // #1134: attribute render debits to the run. Resolver (not value) — CLI run
    // registration is async, so it's awaited at each submit (#2290).
    ...(options.getRunId ? { runId: options.getRunId } : {}),
  });

  // Strategy: explicit `--render-mode`/`[cloud].render` (auto|all) wins; else
  // coverage default (quick → auto/HTTP-first, surface/full → all).
  const explicitStrategy =
    options.renderStrategy ??
    (mergedConfig.cloud.render === "auto" || mergedConfig.cloud.render === "all"
      ? mergedConfig.cloud.render
      : undefined);
  const strategy = explicitStrategy ?? (isQuickMode ? "auto" : "all");

  if (strategy === "auto") {
    logger.debug("render strategy: HTTP-first hybrid (render only CSR shells)");
    return createHybridDocumentFetcher({
      http: httpFetcher,
      render: renderFetcher,
      onUpgrade: (url) =>
        logger.debug("hybrid: upgrading CSR shell to render", url),
    });
  }

  logger.debug("render strategy: rendering every page");
  // #821/#839: gate each render behind a cheap plain-HTTP probe so an unchanged
  // page reuses its stored render instead of re-rendering on every re-run —
  // either the origin answers 304, or the normalized source (Cloudflare
  // challenge-platform injection stripped) hashes to the stored value even when
  // the origin always 200s. The probe fires when the crawler attached
  // conditional headers or a stored source hash (incremental + a stored page);
  // first visits render directly. Preserves the render fetcher's charge/fallback
  // behavior (it wraps, never re-implements).
  return createConditionalRenderDocumentFetcher({
    http: httpFetcher,
    render: renderFetcher,
    onReuse: (url) =>
      logger.debug(
        "conditional render: source unchanged (304 or matching hash), reusing cached render",
        url
      ),
  });
}

/** A single cloud-spend breakdown line in `report.cloudSpend.lines`. */
export interface CloudSpendLine {
  service: string;
  feature: string;
  units: number;
  credits: number;
}

/**
 * Fold the per-batch render charge splits into spend lines, preserving the
 * ACTUAL server debit. Inside a registered run (#2290) every billed url comes
 * back as an `audit_page` line: the render IS the page's audit charge. A render
 * that belonged to no run (or an older server) keeps the standalone split:
 * render misses (`render`) and cache hits (`render_cached`), so a hit still
 * surfaces as its own line. Exported for tests. #279
 */
export function foldRenderSpendLines(
  breakdown: RenderChargeLine[]
): CloudSpendLine[] {
  const totals = {
    audit_page: { units: 0, credits: 0 },
    render: { units: 0, credits: 0 },
    render_cached: { units: 0, credits: 0 },
  };
  for (const line of breakdown) {
    const bucket =
      line.feature === "audit_page" || line.feature === "render_cached"
        ? totals[line.feature]
        : totals.render;
    bucket.units += line.units;
    bucket.credits += line.credits;
  }
  const lines: CloudSpendLine[] = [];
  if (totals.audit_page.units > 0) {
    lines.push({
      service: "audit-pages",
      feature: "audit_page",
      ...totals.audit_page,
    });
  }
  if (totals.render.units > 0) {
    lines.push({ service: "render", feature: "render", ...totals.render });
  }
  if (totals.render_cached.units > 0) {
    lines.push({
      service: "render_cached",
      feature: "render_cached",
      ...totals.render_cached,
    });
  }
  return lines;
}

/**
 * Add the run's end-of-audit page settlement to its spend lines (#2290).
 *
 * Pricing v11 bills 2 credits for every audited page. Pages rendered inside the
 * run were billed when their render was submitted (the `audit_page` lines the
 * crawl and the raw-vs-rendered prefetch already carry); when the run
 * completes the server settles the difference to `pagesAudited` either way:
 * it charges the pages not yet billed and refunds prepaid pages that never
 * became audited pages (a 404, a 500; #2399). This mirrors that arithmetic so
 * the printed total and the published `cloudSpend` match the ledger, and
 * merges everything into ONE `audit_page` line of exactly `pagesAudited`
 * pages: the customer bought N audited pages, not "some renders and some other
 * pages".
 *
 * Pure; exported for tests. Call it only for a registered run: an unregistered
 * one has no settlement, and its renders were standalone.
 */
export function withAuditPageSettlement(
  lines: CloudSpendLine[],
  pagesAudited: number
): CloudSpendLine[] {
  const units = Math.max(0, Math.floor(pagesAudited));
  const rest = lines.filter((l) => l.feature !== "audit_page");
  if (units === 0) return rest;
  const merged: CloudSpendLine = {
    service: "audit-pages",
    feature: "audit_page",
    units,
    credits: computeCost("audit_page", units),
  };
  // Right after the base (when present), so the two lines that make up the
  // headline price read first.
  const baseAt = rest.findIndex((l) => l.feature === "audit_base");
  return baseAt === -1
    ? [merged, ...rest]
    : [...rest.slice(0, baseAt + 1), merged, ...rest.slice(baseAt + 1)];
}

/**
 * Pages this run audited, as its report SHOWS them, which is what the server
 * settles the page charge on (#2290, #2399): the coverage line's audited count
 * ("Coverage: audited N of M known pages"), else the "N pages" header.
 *
 * Never more than the pages this run fetched (`scanScope.pagesCrawled`, else
 * `pages.length`): a smart re-audit's report also covers pages carried from
 * earlier audits, and a carried page is never billed again. The crawl count is
 * only that bound: it also counts error pages (a 404 kept for its broken-link
 * finding) that were crawled and never audited.
 */
export function auditedPageCount(report: {
  pages: readonly unknown[];
  totalPages?: number;
  coverage?: { auditedPages: number } | null;
  scanScope?: { pagesCrawled: number };
}): number {
  const fetched = report.scanScope?.pagesCrawled ?? report.pages.length;
  const shown = report.coverage?.auditedPages ?? report.totalPages ?? fetched;
  return Math.min(shown, fetched);
}

/**
 * Ordered phase names for the audit controller's wall-clock breakdown (#857).
 * `publish` runs outside this file (CLI command layer, after `runAudit`
 * returns) — it's added to the same map by the caller before this is used for
 * telemetry, so it's listed here for documentation only.
 */
export const AUDIT_PHASES = [
  "crawl",
  // One streamed walk over the crawl's pages does the external-link collection
  // + check and the resource-asset fetch that used to be timed separately as
  // `external_links` and `assets` (#1913). They cannot be split without
  // reintroducing the whole-crawl page array, so they are reported as one.
  "pre_rules",
  "cloud_prefetch",
  "tech_detect",
  "rules",
  "smart_merge",
  "report",
  "editor_summary",
  "domain_stats",
  "publish",
] as const;

/**
 * Opt-in per-sub-phase memory line for the streamed rules pass (#1913).
 *
 * The rules phase is one long synchronous block, so an interval sampler is
 * starved by it — a 10-minute run yielded three samples, only the last of which
 * meant anything — and on macOS the compressor absorbs the growth, so RSS reads
 * flat while the heap is climbing by gigabytes. These boundaries are the only
 * place a local repro can see where a phase's heap went, which is why the hosted
 * runtime samples the same ones.
 *
 * Off unless `SQUIRREL_STREAM_PHASE_MEM=1`: the forced collect each boundary
 * needs to make the number mean anything is not free, and the line is
 * diagnostic output, not part of any report.
 */
export function streamPhaseMemoryLogger(
  tag = "stream"
): ((phase: string, boundary: "start" | "end") => void) | undefined {
  if (process.env.SQUIRREL_STREAM_PHASE_MEM !== "1") return undefined;
  const mb = (bytes: number) => `${Math.round(bytes / (1024 * 1024))}MB`;
  return (phase, boundary) => {
    // Read before the collection: the peak is what the work since the last
    // boundary cost, and the collection is not part of that work.
    const peak = takePeakRssSinceLastBoundary();
    Bun.gc(true);
    const m = process.memoryUsage();
    // `heapUsed` lags or misses JS string memory on Bun; `heapSize` from
    // bun:jsc tracks it, and retained page strings are what this is for.
    const { heapSize } = heapStats();
    console.error(
      `[${tag}] ${phase} ${boundary} heapSize=${mb(heapSize)} heapUsed=${mb(m.heapUsed)} external=${mb(m.external)} rss=${mb(m.rss)}${
        peak === undefined ? "" : ` peakRss=${mb(peak)}`
      }`
    );
  };
}

/**
 * Linux only (repo#1991): the kernel's resident high-water mark since the
 * previous call, then reset, so each boundary line says which stretch of the
 * run set the peak. Settled heap alone cannot: a phase's transient working set
 * is gone by the time a forced collection samples it, and an interval sampler
 * misses a burst shorter than its period. Undefined where `/proc` is absent.
 *
 * Resetting the mark means a run with this on cannot also report the whole
 * run's peak from `VmHWM`; take that from a run without it.
 */
function takePeakRssSinceLastBoundary(): number | undefined {
  try {
    const status = readFileSync("/proc/self/status", "utf8");
    const hwm = /^VmHWM:\s+(\d+) kB/m.exec(status);
    // "5" resets the peak RSS to the current RSS (proc(5), clear_refs).
    writeFileSync("/proc/self/clear_refs", "5");
    return hwm ? Number(hwm[1]) * 1024 : undefined;
  } catch {
    return undefined;
  }
}

/**
 * One forced full collection on each side of report reconstruction (repo#1991).
 *
 * The crawl and rules phases leave gigabytes of garbage behind on a large
 * audit: parsed pages, rule scratch, batch buffers. None of it is live, but
 * JSC's collector is paced by allocation, and nothing forces a full
 * collection before the report phase starts allocating its own ~1 GB at
 * 10,000 pages, then the JSON render on top of that. The two sets stack, and
 * that is most of the process's peak. Measured on the 10,000-page benchmark
 * estate: peak RSS 6,389 MiB without these two collections, 3,455 MiB with
 * them, against 980 MiB of settled heap either way, and no measurable change in
 * a thirteen-minute wall time (benchmarks/2026-09-perf-program.md). Collecting
 * frees nothing that is still reachable, so it cannot change a report.
 */
function collectAtReportBoundary(): void {
  Bun.gc(true);
}

/**
 * Combine the streamed rules pass's two opt-in diagnostics into the one
 * `onPhase` hook the engine takes. Undefined when neither is on, so a normal
 * run passes no hook at all. Snapshots are taken at sub-phase ENDS only: a
 * start boundary holds the same live set as the end before it.
 */
export function streamPhaseHook(
  memory: ((phase: string, boundary: "start" | "end") => void) | undefined,
  snapshot: ((phase: string) => void) | undefined
): ((phase: string, boundary: "start" | "end") => void) | undefined {
  if (!memory && !snapshot) return undefined;
  return (phase, boundary) => {
    memory?.(phase, boundary);
    if (boundary === "end") snapshot?.(`stream-${phase}`);
  };
}

/**
 * Opt-in heap snapshots at phase boundaries (repo#1991).
 *
 * Settled heap and peak RSS say how much, not what. A snapshot names the
 * retainers, which is the only evidence that settles where a large audit's
 * memory goes. Set `SQUIRREL_HEAP_SNAPSHOT_DIR` to a directory and every audit
 * phase boundary, plus every streamed rules sub-phase end, writes one V8-format
 * `.heapsnapshot` there (`<seq>-<phase>.heapsnapshot`, loadable in Chrome
 * DevTools). `SQUIRREL_HEAP_SNAPSHOT_PHASES` (comma-separated phase names)
 * narrows it to the boundaries asked for.
 *
 * A snapshot collects first and costs seconds on a multi-GB heap, so a run
 * taken with this on must not be the run whose peak RSS or wall time is
 * reported. Snapshot node sizes already include string and ArrayBuffer backing
 * storage: adding `process.memoryUsage().external` to them double-counts.
 */
export function phaseHeapSnapshotWriter():
  | ((phase: string) => void)
  | undefined {
  const dir = process.env.SQUIRREL_HEAP_SNAPSHOT_DIR;
  if (!dir) return undefined;
  const only = process.env.SQUIRREL_HEAP_SNAPSHOT_PHASES?.split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  let seq = 0;
  return (phase) => {
    if (only && only.length > 0 && !only.includes(phase)) return;
    seq += 1;
    const file = `${dir}/${String(seq).padStart(2, "0")}-${phase}.heapsnapshot`;
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(file, Bun.generateHeapSnapshot("v8"));
      console.error(`[heap] ${phase} snapshot written to ${file}`);
    } catch (err) {
      // Diagnostic output must never fail the audit it is observing.
      console.error(`[heap] ${phase} snapshot failed: ${String(err)}`);
    }
  };
}

/**
 * `CommandError.details` shape on a failed `runAudit()` (#871) — the partial
 * phase breakdown up to the point of failure, absent when no phase completed
 * yet (e.g. an early reachability failure).
 */
export interface AuditFailureDetails {
  phaseTimingsMs: Record<string, number>;
}

/**
 * Tracks per-phase wall-clock elapsed time (#857), plus which phase is
 * currently in flight so a crash mid-phase can still be attributed (#871) —
 * a wedged crawl fetch throws before `mark("crawl")` ever runs, so without
 * this the failure path's phaseTimingsMs would stay empty for exactly the
 * field case that motivated #857 in the first place. Exported for tests.
 */
export class PhaseTimer<Name extends string> {
  private readonly timings: Record<string, number> = {};
  private cursor = performance.now();
  private current: Name | undefined;

  /**
   * `onMark` runs after a phase is timed, so whatever it costs (a forced
   * collection, a heap snapshot) is charged to the next phase's cursor
   * rather than this one. Diagnostic only; undefined on every normal run.
   */
  constructor(private readonly onMark?: (name: Name) => void) {}

  /** Records which phase is about to run. */
  enter(name: Name): void {
    this.current = name;
  }

  /** Records elapsed ms since the last mark (or enter) under `name`. */
  mark(name: Name): void {
    const now = performance.now();
    this.timings[name] = now - this.cursor;
    this.current = undefined;
    this.onMark?.(name);
    this.cursor = this.onMark ? performance.now() : now;
  }

  /** Resets the cursor without marking a phase — excludes setup time from whatever runs next. */
  resetCursor(): void {
    this.cursor = performance.now();
  }

  /**
   * On a failure, attributes elapsed time to the phase that was entered but
   * never got to mark itself. No-ops if every entered phase already marked
   * (nothing in flight) or the in-flight phase was somehow already marked.
   */
  attributeInFlight(): void {
    if (this.current && !(this.current in this.timings)) {
      this.timings[this.current] = performance.now() - this.cursor;
    }
  }

  /** Defensive copy — callers must not be able to mutate internal state. */
  get timingsMs(): Record<string, number> {
    return { ...this.timings };
  }
}

/**
 * Render the per-phase wall-clock breakdown for the debug summary line, e.g.
 * `"crawl=47.2s rules=237.4s report=62.1s total=312.8s"`. Phases are emitted in
 * the order they were recorded (object insertion order == execution order,
 * since callers only ever set each key once, when that phase completes) —
 * phases that never ran are simply absent from `phases`. Exported for tests.
 */
export function formatPhaseTimings(phases: Record<string, number>): string {
  const parts = Object.entries(phases).map(
    ([name, ms]) => `${name}=${(ms / 1000).toFixed(1)}s`
  );
  const total = Object.values(phases).reduce((sum, ms) => sum + ms, 0);
  parts.push(`total=${(total / 1000).toFixed(1)}s`);
  return parts.join(" ");
}

/**
 * Resolve the crawl-phase wall-clock backstop (ms), or undefined to disable.
 * A generous per-page allowance scaled by maxPages/concurrency and clamped, so
 * it (almost) never fires during a healthy-but-slow crawl and only rescues a
 * genuinely wedged one. The per-URL watchdog inside the crawler is the primary
 * self-heal; this is the last-resort total cap. Explicit option wins; <=0 off.
 */
export function resolveCrawlPhaseTimeoutMs(
  options: RunAuditOptions,
  maxPages: number,
  concurrency: number,
  perHostConcurrency?: number,
  maxDurationMs?: number
): number | undefined {
  if (typeof options.crawlPhaseTimeoutMs === "number") {
    return options.crawlPhaseTimeoutMs > 0
      ? Math.min(
          Math.floor(options.crawlPhaseTimeoutMs),
          CRAWL_PHASE_MAX_TIMEOUT_MS
        )
      : undefined;
  }
  // A single-host crawl cannot go faster than its per-host limit, whatever the
  // global pool size, so the per-host cap bounds the effective parallelism (#1639).
  const conc = Math.max(
    1,
    Math.min(concurrency, perHostConcurrency ?? concurrency)
  );
  const pages = Math.max(1, maxPages);
  const est =
    Math.ceil(pages / conc) * CRAWL_PHASE_PER_PAGE_BUDGET_MS +
    CRAWL_PHASE_SETUP_SLACK_MS;
  const derived = Math.min(
    Math.max(est, CRAWL_PHASE_MIN_TIMEOUT_MS),
    CRAWL_PHASE_DERIVED_MAX_TIMEOUT_MS
  );
  // The whole-run budget stops the crawl first anyway; do not exceed it.
  return maxDurationMs && maxDurationMs > 0
    ? Math.max(Math.min(derived, maxDurationMs), CRAWL_PHASE_MIN_TIMEOUT_MS)
    : derived;
}

/**
 * Backoff wait as a short human string for the progress line (#1829).
 * Seconds under a minute, then whole minutes — the wait is approximate by
 * design (it carries jitter), so more precision would be false.
 */
export function formatBackoff(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.round(seconds / 60);
  return `${minutes}m`;
}

export interface CrawlConcurrencySettings {
  concurrency: number;
  perHostConcurrency: number;
  perHostDelayMs: number;
  /**
   * Per-host limits for the discovery probes, set only when they differ from
   * the page limits above (#409): the probes are plain HTTP even when the
   * pages are cloud renders.
   */
  discoveryProbePerHost?: { concurrency: number; delayMs: number };
}

/**
 * Loopback fast profile (#1068). A loopback target is the user's own dev server
 * (the agent/CI "audit before deploy" inner loop), so politeness throttling is
 * pointless — raise both concurrency knobs and drop the per-host stagger. Capped
 * at 16 rather than unbounded because dev servers are often single-threaded
 * (Vite SSR chokes at high parallelism); users who need more (or less) set
 * --concurrency / --per-host, which also suppresses this profile entirely.
 */
export const LOOPBACK_FAST_CONCURRENCY = 16;
export const LOOPBACK_FAST_PER_HOST_CONCURRENCY = 16;
export const LOOPBACK_FAST_PER_HOST_DELAY_MS = 0;

/** Loopback fast-path inputs; see `resolveCrawlConcurrency`. */
export interface LoopbackFastPathContext {
  /** Target host resolves to loopback (localhost, 127/8, ::1, *.localhost). */
  isLoopback: boolean;
  /** User set concurrency explicitly (flag or non-default config) → don't override. */
  userOverride: boolean;
}

/**
 * Did the user set crawl concurrency explicitly? True when a CLI flag was passed
 * OR the merged config's concurrency knobs differ from the schema defaults — the
 * only way to recover the "was it set" provenance zod erases. Any of these
 * suppresses the loopback fast path (#1068). Exported for tests.
 */
export function deriveUserSetConcurrency(
  options: Pick<RunAuditOptions, "concurrency" | "perHostConcurrency">,
  config: Config
): boolean {
  return (
    options.concurrency !== undefined ||
    options.perHostConcurrency !== undefined ||
    config.crawler.concurrency !== DEFAULT_CRAWLER_CONCURRENCY ||
    config.crawler.per_host_concurrency !==
      DEFAULT_CRAWLER_PER_HOST_CONCURRENCY ||
    config.crawler.per_host_delay_ms !== DEFAULT_CRAWLER_PER_HOST_DELAY_MS
  );
}

/**
 * Whether the loopback fast profile applies: a TRUE plain-HTTP crawl (no
 * fetcher — a hybrid/render fetcher still submits cloud renders and must keep
 * `base`) against a loopback target the user hasn't overridden (#1068). Single
 * source of truth for both the profile selection and the debug log. Exported
 * for tests.
 */
export function shouldUseLoopbackFastPath(
  documentFetcher: DocumentFetcher | undefined,
  loopback: LoopbackFastPathContext | undefined
): boolean {
  return !documentFetcher && !!loopback?.isLoopback && !loopback.userOverride;
}

/**
 * Resolve crawl parallelism for the active document fetcher.
 *
 * Cloud-render fetches are queued jobs in OUR cloud — each one is a submit +
 * poll loop that takes tens of seconds, and the CLI never touches the target
 * host itself (the render workers do). Throttling those submits with the
 * plain-HTTP per-host limits (2 concurrent, 200ms delay) made rendered crawls
 * effectively serial (~15-20s/page). Raise parallelism to
 * `[cloud].render_concurrency` (default 6, capped at 10 because render workers
 * DO hit the target host) and drop the CLI-side per-host delay.
 *
 * `planRenderConcurrency` (from the user's plan via GET /v1/credits) further
 * clamps the configured value — Free runs 2 renders at a time, Pro runs 5,
 * Team runs 10.
 *
 * On the plain-HTTP path, a loopback target with no explicit user override gets
 * the loopback fast profile (#1068).
 *
 * Exported for tests.
 */
export function resolveCrawlConcurrency(
  config: Config,
  documentFetcher: DocumentFetcher | undefined,
  planRenderConcurrency?: number,
  loopback?: LoopbackFastPathContext
): CrawlConcurrencySettings {
  const base: CrawlConcurrencySettings = {
    concurrency: config.crawler.concurrency,
    perHostConcurrency: config.crawler.per_host_concurrency,
    perHostDelayMs: config.crawler.per_host_delay_ms,
  };
  if (documentFetcher?.id !== "cloud-render") {
    if (shouldUseLoopbackFastPath(documentFetcher, loopback)) {
      return {
        concurrency: LOOPBACK_FAST_CONCURRENCY,
        perHostConcurrency: LOOPBACK_FAST_PER_HOST_CONCURRENCY,
        perHostDelayMs: LOOPBACK_FAST_PER_HOST_DELAY_MS,
      };
    }
    return base;
  }

  const renderConcurrency = Math.max(
    1,
    Math.min(
      config.cloud.render_concurrency,
      planRenderConcurrency ?? Number.POSITIVE_INFINITY
    )
  );
  return {
    // Exactly renderConcurrency for BOTH knobs — every worker is a render job
    // in cloud-render mode, and the per-host limiter alone would let a
    // multi-host crawl run hosts × limit renders. The cap must hold even when
    // the config's crawler concurrency or per_host_concurrency is higher.
    concurrency: renderConcurrency,
    perHostConcurrency: renderConcurrency,
    // No artificial delay between job submissions; robots.txt crawl-delay
    // still applies (the crawler prefers robots.crawlDelayMs when present).
    perHostDelayMs: 0,
    // The discovery probes are plain HTTP to the site, not render jobs, so
    // they keep the configured per-host limits. Clamped with the pages they ran
    // one at a time on the free plan (render concurrency was 1 then), and on a slow host
    // the later ones fell past the preamble budget (#409).
    discoveryProbePerHost: {
      concurrency: base.perHostConcurrency,
      delayMs: base.perHostDelayMs,
    },
  };
}

/**
 * Upsell hint appended to the render-concurrency clamp warning: Free -> Pro,
 * Pro (planId "starter") -> Team. Interpolated from `PLANS` so the numbers
 * never drift from the actual plan definitions. Team has no higher tier, so
 * a clamped Team plan (or any unknown planId) gets no hint.
 * Exported for tests.
 */
function pagesAtOnce(n: number): string {
  return `${n} ${n === 1 ? "page" : "pages"}`;
}

export function renderConcurrencyUpsellHint(planId: string): string {
  if (planId === "free") {
    return `, upgrade to Pro for ${pagesAtOnce(PLANS.starter.renderConcurrency)} rendered at once, per audit`;
  }
  if (planId === "starter") {
    return `, upgrade to Team for ${pagesAtOnce(PLANS.team.renderConcurrency)} rendered at once, per audit`;
  }
  return "";
}

/**
 * Fetch the plan's render-concurrency limit before a cloud-rendered crawl.
 * One extra GET /v1/credits per rendered audit. Fails OPEN (undefined) on
 * transport errors — concurrency is a speed perk, not a spend control (every
 * render debits credits regardless), so a flaky preflight must not slow a
 * paying user down to the free tier.
 */
async function fetchPlanRenderConcurrency(
  config: Config
): Promise<number | undefined> {
  const client = createCloudClientFromSettings();
  if (!client) return undefined;
  try {
    const { plan } = await client.getBalance({
      signal: AbortSignal.timeout(10_000),
    });
    if (typeof plan?.renderConcurrency !== "number") return undefined;
    if (plan.renderConcurrency < config.cloud.render_concurrency) {
      logger.warn(
        `The ${plan.name} plan renders ${pagesAtOnce(plan.renderConcurrency)} at once` +
          renderConcurrencyUpsellHint(plan.id)
      );
    }
    return plan.renderConcurrency;
  } catch (error) {
    logger.debug("plan render-concurrency preflight failed", error);
    return undefined;
  }
}

/**
 * Resolve incremental crawl: --refresh forces a full fetch; else the explicit
 * --incremental/--no-incremental flag; else the [crawler] incremental config. (#125)
 */
export function resolveIncremental(
  refresh: boolean | undefined,
  flag: boolean | undefined,
  configIncremental: boolean
): boolean {
  if (refresh) return false;
  return flag ?? configIncremental;
}

/**
 * Run full audit: crawl → analyze → report
 * This is the entry point that composes all steps
 */
export async function runAudit(
  options: RunAuditOptions
): Promise<Result<AuditReport>> {
  // Parse and normalize URL
  const parsed = parseUserUrl(options.url);
  if (!parsed.ok) {
    return err(commandError(ErrorCodes.INVALID_URL, parsed.error));
  }
  const url = parsed.url;
  const requested = options.requestedUrl
    ? parseUserUrl(options.requestedUrl)
    : parsed;
  const requestedUrl = requested.ok ? requested.url : url;

  // Load config first (needed for TLS settings before reachability check)
  // Silent since CLI already logged the config path
  const config = await loadConfig(options.configPath, { silent: true });
  const mergedConfig = mergeOptionsToConfig(config, options);

  // #1599: plugins named in squirrel.toml load only when the user's own
  // ~/.squirrel/settings.json allowlists them (see audit/plugins.ts). A failure to
  // load an approved plugin stops the audit before any crawl.
  let pluginPack: PluginRegistrySnapshot;
  if (options.plugins) {
    pluginPack = options.plugins;
  } else {
    try {
      const configFile = options.configPath ?? findConfigFile();
      const loaded = await loadConfiguredPlugins(mergedConfig.plugins, {
        baseDir: configDir(configFile ?? undefined, process.cwd()),
      });
      for (const notice of loaded.notices) console.error(notice);
      pluginPack = loaded.snapshot;
    } catch (error) {
      return err(
        commandError(
          ErrorCodes.INVALID_CONFIG,
          `Plugin load failed: ${error instanceof Error ? error.message : String(error)}`
        )
      );
    }
  }
  const pluginRuleNamespaces: RuleNamespace[] = [
    ...(options.pluginNamespaces ?? []),
    ...(pluginPack.rules.length > 0 ? pluginNamespaces(pluginPack) : []),
  ];
  // `[[ignore]]` entries that ran over their regex work budget this run (#1262).
  let ignoreTimedOut: number[] = [];

  // #1271: the audit's wall-clock budget, counted from here (after any prompt).
  const durationBudget = createDurationBudget(
    options.maxDurationSeconds ?? mergedConfig.crawler.max_duration,
    options.maxDurationStartedAt ?? Date.now()
  );
  const durationCut: DurationCut = {
    crawlStopped: false,
    unfetched: 0,
    pagesNotEvaluated: 0,
    pagesTooLarge: 0,
    tooLargePages: [],
    rulesCut: false,
    probesSkipped: [],
  };

  const onProgress = options.onProgress ?? (() => {});

  // Per-phase wall-clock breakdown (#857/#871) — see PhaseTimer above. A phase
  // that never runs (e.g. cloud disabled) is simply never marked, so it's
  // absent from the map and the debug summary line. Declared here (not
  // inside the inner try below) so the outer catch can still log whatever
  // phases completed — or was in flight — before a failure.
  const heapSnapshot = phaseHeapSnapshotWriter();
  const phaseMemory = streamPhaseMemoryLogger("phase");
  const phaseTimer = new PhaseTimer<(typeof AUDIT_PHASES)[number]>(
    heapSnapshot || phaseMemory
      ? (name) => {
          phaseMemory?.(name, "end");
          heapSnapshot?.(name);
        }
      : undefined
  );

  // Project name: the one provided, or derived from the domain
  const projectName = options.projectName ?? domainToProjectName(url);

  try {
    configureLogger({ debug: options.debug ?? false });
    logger.debug("starting audit", redactUrl(url));

    // #403: a store this process cannot write opens read-only without saying
    // so, then fails at the first write or drops every page. Say which file
    // and why before any request goes out.
    // The store check creates the project directory; an unreachable start URL
    // removes it again below if this run made it, so a dead URL leaves no folder.
    const projectDir = dirname(resolveProjectDbPath(projectName));
    const preexisting = options.projectDirPreexisting;
    const projectDirExisted =
      preexisting && preexisting.projectName === projectName
        ? preexisting.existed
        : existsSync(projectDir);
    const storeProblems = checkAuditStores(projectName, {
      linkCache: mergedConfig.external_links.enabled,
    });
    if (storeProblems.length > 0) {
      return err(
        commandError(
          ErrorCodes.FILE_WRITE_ERROR,
          formatStoreProblems(storeProblems)
        )
      );
    }

    // The User-Agent the user chose, if any: the probe and the rules' own requests
    // send it, as the crawl does. A custom `User-Agent` header counts (#1152).
    // Unset, the crawl pins its own browser UA once storage opens (#875), and the
    // probe sends the request tool's default browser UA (pub#2140).
    const configuredUserAgent =
      mergedConfig.crawler.user_agent ||
      customUserAgent(mergedConfig.crawler.headers);

    // Initialize request tool with config
    initRequestTool({
      timeout: mergedConfig.crawler.timeout_ms,
      ...(configuredUserAgent ? { userAgent: configuredUserAgent } : {}),
    });
    // Rules that probe the site themselves (security/http-to-https, #1269) call
    // this client; without it they throw and report nothing.
    // #2315: with the own hosts pinned, the rule probes to them (the
    // http-to-https redirect probe here, the GraphQL probes through ctx) are
    // vetted and connect to the checked address, like the crawl's requests.
    const ruleProbeEgress = ownHostProbeEgress();
    installRuleRequestTool({
      ownSiteHost: options.offline ? new URL(url).hostname : undefined,
      ...(ruleProbeEgress ? { egress: ruleProbeEgress } : {}),
    });

    // Check reachability
    // A targeted run (#1777) asks only for the URLs it was given: the site's reachability is read off the
    // first one rather than off the start URL, which is the site's base and not a page of the audit.
    const reachabilityUrl = (() => {
      const first = options.targetUrls?.[0];
      if (!first) return url;
      try {
        return new URL(first, url).toString();
      } catch {
        return url;
      }
    })();
    logger.debug("checking reachability", redactUrl(reachabilityUrl));
    // --offline: the start URL's redirects stay on the audited site (#819).
    const reachability = await checkReachability(
      reachabilityUrl,
      {
        ...(options.offline
          ? { ownSiteOnly: true, domains: mergedConfig.project?.domains }
          : {}),
        ...(configuredUserAgent ? { userAgent: configuredUserAgent } : {}),
        // Only the tool's own browser UA falls back to the honest one: a UA the
        // user chose is theirs to change (pub#2140).
        fallbackOnReset: !configuredUserAgent,
      },
      undefined,
      // #1271: the probe is inside the budget, and cut to what is left of it.
      durationBudget?.crawlStopAt
    );
    if (!reachability.reachable) {
      if (!projectDirExisted) {
        try {
          // Made by this run's store check and holding only what it created.
          rmSync(projectDir, { recursive: true, force: true });
        } catch {
          // Not empty, or already gone.
        }
      }
      // #1271: when the budget ran out waiting for the site, say so; the unreachable
      // report carries the same reason.
      let reason =
        durationBudget && Date.now() >= durationBudget.crawlStopAt
          ? // The wording classifies as a timeout (failure-reason.ts reads "no response from ... within
            // the request timeout"), and carries no URL.
            `no response from the site within the request timeout (the ${Math.round(durationBudget.budgetMs / 1000)}s --max-duration time limit was reached)`
          : redactUrlsInText(reachability.error ?? "unknown error");
      // #1259: a TLS failure on the start URL is named by one handshake (expired on a date, a name the
      // certificate does not cover, a missing intermediate, a self-signed or untrusted chain), and the
      // report says `security/tls-certificate` failed when that rule is selected.
      let tlsFinding = false;
      if (
        classifyAuditFailureReasonText(
          `Cannot reach ${redactUrl(url)}: ${reason}`
        ) === "tls" &&
        !(durationBudget && Date.now() >= durationBudget.crawlStopAt)
      ) {
        const cause = await startUrlTlsCause(
          url,
          mergedConfig,
          durationBudget?.crawlStopAt
        );
        if (cause) reason = redactUrlsInText(cause);
        tlsFinding = isRuleEnabled(
          TLS_CERTIFICATE_RULE_ID,
          mergedConfig.rules.enable,
          mergedConfig.rules.disable,
          (mergedConfig.rule_options as Record<string, { enabled?: boolean }>)[
            TLS_CERTIFICATE_RULE_ID
          ]
        );
      }
      return err(
        commandError(
          ErrorCodes.UNREACHABLE,
          `Cannot reach ${redactUrl(url)}: ${reason}`,
          { url: redactUrl(url), reason, tlsFinding }
        )
      );
    }

    // pub#2140: the site reset the browser-like probe and answered the honest
    // agent, so the whole crawl (and the rules' own requests) runs as that agent.
    const userAgentFallback = reachability.userAgentFallback;
    if (userAgentFallback) {
      initRequestTool({
        timeout: mergedConfig.crawler.timeout_ms,
        userAgent: userAgentFallback,
      });
      process.stderr.write(
        `The site resets browser-like clients: crawling as ${userAgentFallback}. Set [crawler] user_agent in squirrel.toml to choose another.\n`
      );
    }

    logger.debug("creating storage", projectName);

    const storage = await Effect.runPromise(createStorage({ projectName }));

    // Crawler stashes each ParsedPage here so the audit skips a re-parse (#267)
    const parsedPageCache: ParsedPageCache = new Map();
    // XHR and fetch requests rendered pages issue, for endpoint discovery (repo#4188).
    const renderedRequestSink: RenderedRequestSink = new Map();
    // What the browser recorded while each page rendered, for security/csp-violations (#425).
    const renderRuntimeSink: RenderRuntimeSink = new Map();

    // The page classifier (#2307): on unless [classifier] enabled = false or --no-classifier. The
    // module is imported only here, so a command that never audits never loads it, and the model
    // itself is read on the first classified page.
    const classify =
      mergedConfig.classifier?.enabled === false
        ? undefined
        : (await import("@/classifier/hook")).createPageClassifierHook();

    // Fiber handle for event subscription (declared outside try for finally cleanup)
    let eventsFiber: ReturnType<typeof Effect.runFork> | undefined;
    // Crawl lease (#946), released in the finally below.
    let crawlLease: ReturnType<typeof startLeaseForStorage> | undefined;
    // What a requested `--resume` came to (#1658), set once the decision is made.
    let resumeReport: ResumeOutcome | undefined;

    // Cloud spend charged OUTSIDE the prefetch: render submits during the
    // crawl and dead-links bulk calls during the external-links phase. Both
    // are merged with the prefetch spend into report.cloudSpend below.
    // Per-batch render charge splits (render misses 2cr vs render_cached hits
    // 1cr) — the ACTUAL server debit, not the estimate. Folded into spend lines
    // below so cache savings show as their own `render_cached` line. #279
    const renderCharges: RenderChargeLine[] = [];
    let deadLinksUnits = 0;
    let deadLinksCredits = 0;
    // Tech-detect: a flat-charged, report-only cloud call (STEP 2.6).
    let techDetectCredits = 0;
    let techResult: CloudTechDetectResult | null = null;
    // Editor's summary: a flat-charged, credited, report-only cloud call (STEP 3.1).
    let editorSummaryCredits = 0;
    // Domain stats: a flat-charged, credited, report-only cloud call (STEP 3.2).
    let domainStatsCredits = 0;

    // #2342: this project's content-store cap, and a lease that stops the
    // store's LRU evicting this audit's own pages before the rules phase reads
    // them back. Released in the finally below.
    const releaseContentStore = retainGlobalContentStore({
      configMaxBytes: mergedConfig.storage.content_store_max_bytes,
    });
    const putCountsBefore = getGlobalContentStorePutCounts();

    try {
      // ============================================
      // STEP 1: CRAWL
      // ============================================
      phaseTimer.resetCursor(); // exclude reachability/storage setup above
      phaseTimer.enter("crawl");
      // Resolve user-agent: empty string = random browser UA, pinned per
      // project so re-runs serve the same markup (#875)
      // A custom `User-Agent` header is the crawl's agent on every request that
      // carries it, so it is also the agent of the probes that send no custom
      // headers (#1152).
      const resolvedUserAgent = await Effect.runPromise(
        resolveStickyUserAgent(configuredUserAgent, storage, {
          freshUa: options.freshUa,
        })
      );
      // The honest agent is not pinned: the next run probes with a browser UA again.
      const userAgent = userAgentFallback ?? resolvedUserAgent.userAgent;
      const uaSource = userAgentFallback
        ? "fallback"
        : resolvedUserAgent.source;
      logger.debug(`using ${uaSource} user-agent`, userAgent);

      // Resolve the crawl's coverage mode: caller > config > default (surface)
      const coverageMode =
        options.coverageMode ?? mergedConfig.crawler.coverage ?? "surface";
      // The quick strategy: seed and sitemaps, HTTP-first rendering.
      const isQuickMode = coverageMode === "quick";
      // The level's cloud checks setting. Off (the quick level) skips all
      // networked cloud enrichment (no credit prompt). Callers without a
      // resolved level keep the old rule: quick coverage means no cloud checks.
      const cloudChecks =
        options.auditLevel?.settings.cloudChecks ?? !isQuickMode;

      // #1664: what rendering did, for the report's `render` block.
      const renderTally = createRenderTally();
      let renderFallbackReason: string | undefined;
      const documentFetcher = resolveDocumentFetcher(
        options,
        mergedConfig,
        (_units, _credits, breakdown) => {
          renderCharges.push(...breakdown);
        },
        isQuickMode,
        {
          onFallbackReason: (reason) => {
            renderFallbackReason ??= reason;
          },
        }
      );
      // Plan-gated render concurrency: Free=2, Pro=5, Team=10 (cloud renders only).
      // cloudAvailable check is belt-and-suspenders — resolveDocumentFetcher
      // already returns non-render when cloud is unavailable — but keeps the
      // gate explicit so this getBalance never fires at a dead session.
      const planRenderConcurrency =
        options.cloudAvailable !== false &&
        documentFetcher?.id === "cloud-render"
          ? await fetchPlanRenderConcurrency(mergedConfig)
          : undefined;
      // Loopback fast path (#1068): boost concurrency for the user's own dev
      // server unless they set concurrency explicitly (flag, or config that
      // differs from the schema default — zod erases the "was it set" bit).
      const loopbackCtx = {
        isLoopback: isLoopbackHost(getHostname(url)),
        userOverride: deriveUserSetConcurrency(options, mergedConfig),
      };
      const crawlConcurrency = resolveCrawlConcurrency(
        mergedConfig,
        documentFetcher,
        planRenderConcurrency,
        loopbackCtx
      );
      if (shouldUseLoopbackFastPath(documentFetcher, loopbackCtx)) {
        // Explain the silent 5→16 bump in traces (#1068).
        logger.debug(
          `loopback fast path: concurrency ${LOOPBACK_FAST_CONCURRENCY}, no per-host delay`
        );
      } else if (
        loopbackCtx.isLoopback &&
        !loopbackCtx.userOverride &&
        documentFetcher
      ) {
        // Loopback but a render/hybrid fetcher is active — say why the boost
        // was skipped so "the fast path didn't fire" isn't a mystery (#1068).
        logger.debug(
          "loopback fast path skipped: cloud rendering active (renders honor the plan concurrency clamp); use --http or --offline for the plain-HTTP fast path"
        );
      }

      // Shared with the rate-limit hook below, which is invoked from inside the
      // crawl (before `pagesProcessed` exists in scope) and must report the
      // count as of that moment.
      const pagesProcessedRef = { count: 0 };
      // Hosts that throttled this crawl, collected for the run summary.
      const rateLimitedHostSet = new Set<string>();

      const incrementalEnabled = resolveIncremental(
        options.refresh,
        options.incremental,
        mergedConfig.crawler.incremental
      );

      const pinningNotice = hostPinningNotice();
      if (pinningNotice) logger.info(pinningNotice);
      const crawlerConfig = {
        maxPages: mergedConfig.crawler.max_pages,
        maxDepth: mergedConfig.crawler.max_depth,
        concurrency: crawlConcurrency.concurrency,
        perHostConcurrency: crawlConcurrency.perHostConcurrency,
        delayMs: mergedConfig.crawler.delay_ms,
        perHostDelayMs: crawlConcurrency.perHostDelayMs,
        // Rate-limit backoff ceiling (#1829). Loopback/cloud-render profiles
        // override the concurrency knobs above but never this one: throttling
        // is the origin's decision, not a parallelism setting.
        maxBackoffMs: mergedConfig.crawler.max_backoff_ms,
        timeoutMs: mergedConfig.crawler.timeout_ms,
        // #1271: discovery (robots, sitemaps, root probes) cannot use up the budget before page 1.
        ...(durationBudget
          ? {
              discoveryDeadlineAt: durationBudget.discoveryDoneAt,
              maxParseBytes: MAX_DURATION_MAX_PAGE_BYTES,
            }
          : {}),
        userAgent,
        // squirrelscan/repo#3271: the robots.txt group token, when set apart from the UA.
        robotsUserAgent: mergedConfig.crawler.robots_user_agent || undefined,
        headers: mergedConfig.crawler.headers,
        headerHosts: mergedConfig.crawler.header_hosts,
        noCache: mergedConfig.crawler.no_cache,
        followRedirects: mergedConfig.crawler.follow_redirects,
        respectRobots: mergedConfig.crawler.respect_robots,
        // repo#3430: the site's own hosts are resolved once and connected to by
        // address; a metadata or link-local answer is never requested.
        pinOwnHosts: pinOwnHosts(),
        // --offline: a redirect or a sitemap on another host is not requested (#819).
        ...(options.offline ? { ownSiteOnly: true } : {}),
        // #712: names the certificate problem behind a TLS root failure. The
        // crawl's own hosts, vetted and pinned as the crawl's requests are.
        tlsProbe: createTlsProbe({
          allowPrivateNetwork: true,
          proxyResolvesNames:
            mergedConfig.crawler.tls_proxy_resolves_names === true,
        }),
        discoveryProbePerHost: crawlConcurrency.discoveryProbePerHost,
        // Only the probes an enabled rule reads, and none when the user turned
        // them off: a firewall can ban the audit for asking for /swagger.json
        // (#409).
        discoveryProbes: selectDiscoveryProbes({
          enabled: mergedConfig.crawler.disable_discovery_probes !== true,
          rules: mergedConfig.rules,
          ruleOptions: mergedConfig.rule_options as Record<
            string,
            { enabled?: boolean }
          >,
          additionalNamespaces: pluginRuleNamespaces,
        }),
        // Per-path allowlist over those probes (#1655); unset sends every selected one.
        ...(mergedConfig.crawler.discovery_probe_paths
          ? { discoveryProbePaths: mergedConfig.crawler.discovery_probe_paths }
          : {}),
        // #3788: opt-in, probe the homepage as every AI bot token.
        ...(mergedConfig.crawler.agent_access_all_tokens === true
          ? { agentAccessAllTokens: true }
          : {}),
        // #1428: pages the E-E-A-T rules are configured with that the crawl does not reach are asked for once.
        configuredPagePaths: configuredPagePaths(
          mergedConfig.rule_options as Record<string, unknown>
        ),
        // #2445: built-in slugs the crawl scope excludes are reported as not checked, not missing.
        eeatCandidatePaths: eeatCandidatePaths(),
        incremental: incrementalEnabled,
        // Browser-like freshness: skip re-requesting fresh pages (max-age /
        // Expires) across audits. Honored only when incremental; --refresh
        // forces a full re-fetch by disabling incremental above. (#106)
        useCacheControl: mergedConfig.crawler.use_cache_control,
        maxStalenessSeconds: mergedConfig.crawler.max_staleness_seconds,
        include: mergedConfig.crawler.include,
        exclude: mergedConfig.crawler.exclude,
        allowQueryParams: mergedConfig.crawler.allow_query_params,
        dropQueryPrefixes: mergedConfig.crawler.drop_query_prefixes,
        allowedDomains: mergedConfig.project.domains,
        breadthFirst: mergedConfig.crawler.breadth_first,
        maxPrefixBudgetRatio: mergedConfig.crawler.max_prefix_budget,
        coverageMode,
        disableLinkDiscovery: isQuickMode,
        // #1777: audit exactly these URLs; no sitemap, probes or link following.
        ...targetedCrawlerOptions(options),
        documentFetcher,
        onTlsEvent: (event: TlsEvent) => {
          // Surface TLS/status-0 failures + standard-fetch fallbacks so they
          // aren't silent (failed fallbacks at warn, the rest at debug).
          if (event.kind === "fallback_failed" || event.kind === "error") {
            logger.warn("tls fetch failed", event);
          } else {
            logger.debug("tls fetch event", event);
          }
        },
        // #1829: a rate-limit backoff can park the crawl for minutes. Say so on
        // the progress line WHILE it waits — a silent counter that stops moving
        // is indistinguishable from a hang, and this is the only hook that fires
        // before the sleep rather than after it.
        onRateLimitEvent: (event: RateLimitEvent) => {
          rateLimitedHostSet.add(event.host);
          logger.debug("rate limited", event.host, `${event.backoffMs}ms`);
          onProgress({
            phase: "crawling",
            current: pagesProcessedRef.count,
            total: crawlerConfig.maxPages,
            detail: `rate limited by ${event.host}, backing off ${formatBackoff(event.backoffMs)}`,
          });
        },
      };

      const crawler = await Effect.runPromise(
        createCrawler({
          config: crawlerConfig,
          storage,
          parsedPageCache,
          renderedRequestSink,
          renderRuntimeSink,
          ...(classify ? { classify } : {}),
        })
      );

      // #941: lets a Ctrl-C mark this crawl `stopped` instead of leaving it
      // `running`, by id.
      registerOwnedCrawl(() => crawler.currentCrawlId);
      // #946: record that this process drives the crawl, for the whole command.
      crawlLease = startLeaseForStorage(storage, () => crawler.currentCrawlId);

      logger.debug("step 1: crawling", redactUrl(url));
      onProgress({ phase: "crawling" });

      // Detect redirects first so we can look up by final URL
      // (before subscribing to events to avoid counting redirect requests)
      // A targeted run (#1777) requests only the URLs it was given: the start URL is the site's base and is
      // not probed for a redirect.
      const finalUrl =
        options.targetUrls && options.targetUrls.length > 0
          ? url
          : await Effect.runPromise(
              // #1271: the seed redirect probe is inside the budget too.
              crawler.detectRedirects(
                url,
                durationBudget
                  ? { deadlineAt: durationBudget.crawlStopAt }
                  : undefined
              )
            );

      // Subscribe to crawler events to emit progress updates
      let pagesProcessed = 0;
      // Queue-wait vs render-time samples for rendered pages only (#826) —
      // summarized into a debug log once the crawl phase completes.
      const renderTimingSamples: {
        renderTimeMs: number;
        queueWaitMs: number;
      }[] = [];
      const onEvent = options.onEvent;
      eventsFiber = Effect.runFork(
        Stream.runForEach(crawler.events, (event) =>
          Effect.sync(() => {
            // Forward event to callback if provided
            if (onEvent) {
              onEvent(event);
            }

            switch (event.type) {
              case "page:fetching": {
                // Surface the in-flight URL so a slow render upgrade (quick-mode
                // HTTP-first hybrid) reads as progress, not a frozen counter.
                let detail = event.url;
                try {
                  detail = new URL(event.url).pathname || event.url;
                } catch {
                  // keep the raw url
                }
                onProgress({
                  phase: "crawling",
                  current: pagesProcessed,
                  total: crawlerConfig.maxPages,
                  detail,
                });
                break;
              }
              case "page:fetched":
                renderTally.note(event.fetcherId);
                if (
                  event.renderTimeMs !== undefined &&
                  event.queueWaitMs !== undefined
                ) {
                  renderTimingSamples.push({
                    renderTimeMs: event.renderTimeMs,
                    queueWaitMs: event.queueWaitMs,
                  });
                }
                pagesProcessed++;
                pagesProcessedRef.count = pagesProcessed;
                onProgress({
                  phase: "crawling",
                  current: pagesProcessed,
                  total: crawlerConfig.maxPages,
                });
                break;
              case "page:failed":
              case "page:unchanged":
                pagesProcessed++;
                pagesProcessedRef.count = pagesProcessed;
                onProgress({
                  phase: "crawling",
                  current: pagesProcessed,
                  total: crawlerConfig.maxPages,
                });
                break;
              case "progress":
                pagesProcessed =
                  event.fetched +
                  event.failed +
                  event.skipped +
                  (event.unchanged ?? 0);
                pagesProcessedRef.count = pagesProcessed;
                onProgress({
                  phase: "crawling",
                  current: pagesProcessed,
                  total: crawlerConfig.maxPages,
                });
                break;
            }
          })
        )
      );

      // Check for existing crawl to determine resume vs new crawl. Keyed on the
      // origin the crawl will actually be based on, which is the seed's unless
      // its redirect stayed same-site — the crawler makes the same call (#1418).
      const baseUrl = resolveSeedRedirect(url, finalUrl).baseUrl;
      const existingCrawl = await Effect.runPromise(
        storage.getCrawlByUrl(baseUrl)
      );

      // Resume decision (#1658): one function, shared with `squirrel crawl`. A requested
      // resume that does not happen says why on stderr and in the report.
      const lease = crawlLease;
      const resumeDecision: ResumeDecision | null = options.resume
        ? decideResume({
            existingCrawl,
            crawlerConfig,
            refresh: options.refresh === true,
            claim: (id) => lease.claim(id),
          })
        : null;
      const resumeTarget =
        resumeDecision?.resume === true ? existingCrawl : null;
      if (resumeDecision && !resumeDecision.resume) {
        process.stderr.write(`${formatResumeRefusal(resumeDecision)}\n`);
      }
      if (resumeDecision) resumeReport = resumeOutcome(resumeDecision);

      // Crawl-phase wall-clock backstop: a wedged fetch (e.g. a cloud render
      // that never returns) must never hang the audit. On expiry stop the
      // crawler and continue with whatever pages were collected. The per-URL
      // watchdog inside the crawler does the real self-heal; this is the cap.
      // If it somehow fires during start()'s init (robots/sitemap, before the
      // pool), stop() just sets isRunning=false and the crawl ends with 0 pages
      // → the "no pages collected" branch below reports it clearly. Safe.
      const crawlPhaseTimeoutMs = resolveCrawlPhaseTimeoutMs(
        mergedConfig.crawler.crawl_timeout !== undefined &&
          options.crawlPhaseTimeoutMs === undefined
          ? {
              ...options,
              crawlPhaseTimeoutMs: mergedConfig.crawler.crawl_timeout * 1000,
            }
          : options,
        crawlerConfig.maxPages,
        crawlConcurrency.concurrency,
        crawlConcurrency.perHostConcurrency,
        durationBudget?.budgetMs
      );
      let crawlPhaseStopped = false;
      // Filled when the backstop fires; stamped on the report at the end (#1639).
      const crawlPhaseCutRef = { seconds: 0, pagesCollected: 0 };
      let crawlPhaseTimer: ReturnType<typeof setTimeout> | undefined;
      if (crawlPhaseTimeoutMs) {
        crawlPhaseTimer = setTimeout(() => {
          crawlPhaseStopped = true;
          logger.warn(
            "crawl phase timed out",
            `stopping after ${Math.round(crawlPhaseTimeoutMs / 1000)}s, continuing with collected pages`
          );
          // Fire-and-forget; guard against a synchronous throw from stop()/
          // runPromise so it can never escape the timer callback.
          try {
            void Effect.runPromise(crawler.stop()).catch(() => {});
          } catch {
            // already stopping / shutting down
          }
        }, crawlPhaseTimeoutMs);
      }

      // #1271: stop launching crawl work at the budget. stop() lets in-flight pages
      // finish (its own short grace window), so the crawl ends well inside the margin.
      let durationTimer: ReturnType<typeof setTimeout> | undefined;
      if (durationBudget) {
        durationTimer = setTimeout(() => {
          durationCut.crawlStopped = true;
          logger.warn(
            "time limit reached",
            `stopping the crawl after ${Math.round(durationBudget.budgetMs / 1000)}s (--max-duration) and auditing the pages collected`
          );
          try {
            void Effect.runPromise(crawler.stop()).catch(() => {});
          } catch {
            // already stopping / shutting down
          }
        }, msUntil(durationBudget.crawlStopAt));
      }

      let crawlId: string;
      try {
        if (resumeTarget) {
          // Resume interrupted crawl
          logger.info(`resuming interrupted crawl ${resumeTarget.id}`);
          await warnEvictedPages(storage, resumeTarget.id, "resume");
          await Effect.runPromise(crawler.resumeFromStorage(resumeTarget.id));
          crawlId = resumeTarget.id;
        } else {
          // Create new crawl
          // Log reason for new crawl
          if (options.refresh) {
            logger.debug("refresh requested, starting new crawl");
          } else if (!existingCrawl) {
            logger.debug("first crawl for domain");
          } else if (
            existingCrawl &&
            isDirtyConfig(existingCrawl.config, crawlerConfig)
          ) {
            logger.debug("config changed, starting fresh crawl");
          } else {
            logger.debug("starting new crawl (previous completed)");
          }

          crawlId = await Effect.runPromise(
            crawler.start(finalUrl, requestedUrl)
          );
        }
      } finally {
        if (crawlPhaseTimer) clearTimeout(crawlPhaseTimer);
        if (durationTimer) clearTimeout(durationTimer);
        // The Chrome connection (#2306) ends with the crawl; a later plain request needs none.
        await closeDocumentFetcher(documentFetcher);
      }

      // Show redirect if it occurred (user chose to show all redirects). A seed
      // redirect whose target is a different origin than the crawl's base was
      // REFUSED as off-site, so say so rather than claiming we followed it
      // (#1418).
      const crawlMeta = await Effect.runPromise(storage.getCrawl(crawlId));
      if (
        crawlMeta?.originalUrl &&
        crawlMeta?.seedUrl &&
        crawlMeta.originalUrl !== crawlMeta.seedUrl
      ) {
        const followed = getOrigin(crawlMeta.seedUrl) === crawlMeta.baseUrl;
        logger.info(
          followed
            ? `Following redirect: ${crawlMeta.originalUrl} → ${crawlMeta.seedUrl}`
            : `Refusing off-site redirect: ${crawlMeta.originalUrl} → ${crawlMeta.seedUrl}; auditing ${crawlMeta.baseUrl}`
        );
      }

      // Warn only when the crawl was actually refused (repo#2237); detecting a WAF vendor alone
      // says nothing about coverage.
      const protectionNotice = botProtectionNotice(
        crawlMeta?.stats,
        reachability.wafDetected ? reachability.wafProvider : undefined
      );
      if (protectionNotice) logger.warn(protectionNotice);

      // Update status to "crawled"
      await Effect.runPromise(
        storage.updateCrawl(crawlId, { status: "crawled" })
      );

      warnRefetchedPages(storage);

      // ============================================
      // POST-CRAWL: STREAMED PIPELINE (#1913)
      // ============================================
      // Everything from here to the report walks the pages table in
      // byte-budgeted batches and drops each batch's DOMs before reading the
      // next. The resident pipeline this replaced built one site context over
      // every crawled page and held a parsed page plus its DOM through the whole
      // rules phase: ~1.5 MB of retained heap per crawled page, 3.9 GB at 2,500
      // pages. Nothing here holds a page-count-scaled structure of pages.
      //
      // A page COUNT is all the empty-crawl guard needs; reading every
      // PageRecord to check for zero would reintroduce the term this exists to
      // remove.
      //
      // The streamed passes need the concrete SQLite storage (LIMIT/OFFSET
      // paging + page_features). `createStorage` only ever builds one; the
      // narrowing here is the same one the report path already makes below.
      const sqliteStorage =
        storage as import("@/crawler/storage/sqlite").SQLiteStorage;
      const pageCount = await Effect.runPromise(
        sqliteStorage
          .getPageCount(crawlId)
          .pipe(Effect.catchAll(() => Effect.succeed(0)))
      );

      // If the crawl phase was force-stopped by the wall-clock backstop and
      // produced nothing, fail with a clear reason instead of analyzing an
      // empty site (which would surface as confusing all-pass/zero results).
      if (durationCut.crawlStopped && pageCount === 0) {
        throw new Error(
          `The ${Math.round((durationBudget?.budgetMs ?? 0) / 1000)}s time limit (--max-duration) was reached with no pages collected`
        );
      }
      if (crawlPhaseStopped && pageCount === 0) {
        throw new Error(
          `Crawl phase timed out after ${Math.round((crawlPhaseTimeoutMs ?? 0) / 1000)}s with no pages collected`
        );
      }
      if (crawlPhaseStopped) {
        crawlPhaseCutRef.seconds = Math.round(
          (crawlPhaseTimeoutMs ?? 0) / 1000
        );
        crawlPhaseCutRef.pagesCollected = pageCount;
        logger.warn(
          "partial crawl",
          `analyzing ${pageCount} page(s) collected before the crawl-phase timeout`
        );
      }
      // #1829: name the throttling host(s) and the knobs that fix it. Without
      // this the only symptom a multi-site operator sees is a page count lower
      // than they asked for, with nothing saying why.
      if (rateLimitedHostSet.size > 0) {
        logger.warn(
          "rate limited",
          `${[...rateLimitedHostSet].join(", ")} throttled this crawl; set [crawler] per_host_concurrency = 1 and per_host_delay_ms = 500 in squirrel.toml to crawl it politely`
        );
      }

      // Nothing downstream reads the crawl-time DOMs now that each streamed
      // batch parses its own: drop them here rather than carrying up to
      // PARSED_PAGE_CACHE_MAX_PAGES documents through the rest of the run.
      parsedPageCache.clear();
      phaseTimer.mark("crawl");

      // One batch size for every streamed walk, derived from this site's own
      // average page size against a byte budget rather than fixed at a page
      // count — a docs site of 30 KB pages and a storefront of 1 MB ones need
      // very different page counts to hold the same bytes. Sampling costs a
      // dozen page reads and is what makes the bound hold across site shapes.
      const streamBatch = await Effect.runPromise(
        resolveStreamBatch(sqliteStorage, crawlId, pageCount, {
          pages: resolveStreamBatchPagesOverride(),
          byteBudget: resolveStreamBatchBytes(),
        })
      );
      const streamBatchSize = streamBatch.pages;
      logger.debug(
        "stream batch",
        streamBatch.explicit
          ? `${streamBatchSize} pages (explicit)`
          : `${streamBatchSize} pages (avg page ${
              streamBatch.avgPageBytes >= 1024
                ? `${Math.round(streamBatch.avgPageBytes / 1024)} KB`
                : `${streamBatch.avgPageBytes} B`
            }, budget ${Math.round(streamBatch.byteBudget / (1024 * 1024))} MB)`
      );

      // Queue-wait vs render-time breakdown for the crawl just finished
      // (#826) — tells cloud render latency apart as browser-pool queueing
      // vs actual render cost. Debug-only; absent entirely on an all-HTTP
      // crawl (no rendered-page samples).
      const renderTimingSummary = summarizeRenderTimings(renderTimingSamples);
      if (renderTimingSummary) {
        logger.debug(
          "render timing (queue-wait vs render)",
          renderTimingSummary
        );
      }

      // ============================================
      // STEP 1.5 + 2: PRE-RULES WALK (external links, resource assets, payloads)
      // ============================================
      // One batched walk of the pages table replaces the whole-crawl
      // buildSiteContext + checkExternalLinksOnStorage + fetchResourceAssets
      // sequence (#1913). Each collector below absorbs a batch while its DOMs
      // are live and keeps only capped, page-detached output; the batch is then
      // dropped. The network halves (link checking, asset fetching) run once
      // over the collected occurrences, in the same order as before.
      phaseTimer.enter("pre_rules");
      logger.debug("step 1.5+2: pre-rules walk", crawlId);
      const externalLinksEnabled = mergedConfig.external_links.enabled;
      onProgress({ phase: externalLinksEnabled ? "external-links" : "rules" });

      // Cloud bulk dead-link checks (shared global cache) when authed and
      // the links/dead-links rule is enabled; null → plain local checking.
      // Gated behind the SAME spend confirmation as STEP 2.4 prefetch so the
      // link-check charge (which happens here, before that confirm) can't be
      // a surprise: when the estimate exceeds [cloud].confirm_threshold and a
      // TTY confirm callback exists, the user is prompted first; a decline
      // falls back to local per-link checks.
      const deadLinksClient =
        options.cloudAvailable === false || !cloudChecks
          ? null
          : createCloudClientFromSettings();

      // Cloud-prefetch payloads (STEP 2.4) and the tech-detect sample (STEP 2.6
      // / the local fallback) are the two consumers that used to read the whole
      // site context AFTER this walk. Both collect during it instead: the
      // prefetch collector keeps capped payload lists plus the bounded Stage-0
      // metadata sample, the tech collector keeps at most techDetectMaxPages
      // page records.
      const cloudPrefetchEnabled =
        mergedConfig.cloud.enabled &&
        options.cloudAvailable !== false &&
        cloudChecks;
      // The collectors that read page content are guarded (pub#401): a throw on
      // one batch must not fail the audit, and a result built from the batches
      // that survived would look complete, so the first failure drops that
      // result whole and is logged once.
      const prefetchCollector = cloudPrefetchEnabled
        ? guardCollector(createCloudPrefetchCollector(url), (error) => {
            logger.warn(
              `Cloud prefetch failed; continuing without cloud analysis: ${error instanceof Error ? error.message : String(error)}`
            );
          })
        : null;
      // Left bare: it only reads status, url and whether html is present off
      // each crawl record and keeps a capped list, so it parses nothing the
      // site wrote. The external-link set and page statuses below are the same.
      const techSampleCollector = createTechDetectSampleCollector(url);
      // #2091: url + raw JSON-LD per page, and nothing else. Always on — the
      // entity map is part of every report now, not a flag.
      //
      // A failure degrades to no map rather than losing a finished audit. The
      // rules treat undefined as "no map was built" and skip, which is not the
      // same claim as "this site declares nothing".
      const entityMapCollector = guardCollector(
        createEntityMapCollector(),
        (error) => {
          logger.warn(
            `Could not build the entity map: ${error instanceof Error ? error.message : String(error)}`
          );
        }
      );
      // normalizedUrl + status per page, for the smart-audits merge and nothing
      // else — two scalars a page instead of the PageRecord it used to slice
      // them off.
      const pageStatuses: Array<{
        normalizedUrl: string;
        status: number;
        redirect?: true;
        finalUrl?: string;
      }> = [];
      // Distinct external link urls, sized exactly as countExternalLinks does,
      // so the dead-links spend estimate is the number v1 showed. Only
      // accumulated when a paid checker could ask for it — this is the one
      // collector here whose size follows the crawl rather than a cap, and on
      // the common signed-out or `--offline` run nothing ever reads it.
      const needExternalLinkCount =
        cloudPrefetchEnabled && externalLinksEnabled;
      const externalLinkUrls = new Set<string>();

      // Per-batch page count of the walk (#950), for a caller with no terminal to
      // show liveness on.
      let pagesWalked = 0;
      onProgress({ phase: "walk", current: 0, total: pageCount });

      const preRules = await Effect.runPromise(
        runStreamingPreRules(sqliteStorage, crawlId, mergedConfig, {
          batchSize: streamBatchSize,
          ...(durationBudget
            ? { maxParseBytes: MAX_DURATION_MAX_PAGE_BYTES }
            : {}),
          resourceOverrides: {
            resourceCheckMaxItems: options.resourceCheckMaxItems,
            resourceCheckTimeoutMs: options.resourceCheckTimeoutMs,
            // repo#1415: a re-audit replays unchanged script bodies from the
            // content store. Like the sub-resource cache below, it follows the
            // incremental flag, so --refresh neither reads nor writes it.
            ...(incrementalEnabled
              ? { scriptContentCache: createScriptContentCache() }
              : {}),
            // #1271: the asset checks end inside the margin past the budget.
            ...(durationBudget
              ? { resourceCheckBudgetMs: msUntil(durationBudget.checksDoneAt) }
              : {}),
            // Sub-resource cache reuse (#107): mirrors the crawler's incremental flag.
            incremental: incrementalEnabled,
            // --offline: nothing goes to a host outside the audited site, the
            // third-party asset checks included (pub#807).
            ...(options.offline ? { ownSiteOnly: true } : {}),
            // repo#3430: the asset and end-of-crawl probes vet and pin the
            // site's own hosts as the crawl does.
            pinOwnHosts: pinOwnHosts(),
          },
          ...(externalLinksEnabled
            ? {
                externalLinks: {
                  config: mergedConfig.external_links,
                  // #1271: links not reached by then are reported as not checked.
                  ...(durationBudget
                    ? {
                        limits: {
                          budgetMs: msUntil(durationBudget.checksDoneAt),
                        },
                      }
                    : {}),
                  // The CLI's own persistent dead-link cache. The resident
                  // path took it as a given inside checkExternalLinksOnStorage;
                  // the engine's collected-links entry point takes it as an
                  // argument and treats an absent one as "no caching", so
                  // omitting it here would make every re-audit re-check every
                  // external link AND resubmit already-known urls to the PAID
                  // bulk checker.
                  linkCache: getGlobalLinkCache(),
                  onProgress: (progress) => {
                    logger.debug(
                      "external links",
                      `${progress.checked}/${progress.total}`,
                      `(${progress.fromCache} cached)`
                    );
                    onProgress({
                      phase: "external-links",
                      current: progress.checked,
                      total: progress.total,
                    });
                  },
                  // Resolved after the walk has counted the links and before any
                  // of them is checked, so the spend confirm still lands ahead
                  // of the phase rather than inside its progress output.
                  resolveBulkChecker: async () =>
                    (await resolveDeadLinksBulkChecker({
                      client: deadLinksClient,
                      config: mergedConfig,
                      auditId: crawlId,
                      // #801: the cloud bills the checks to the registered run;
                      // no run, no cloud checks (local, free).
                      getRunId: options.getRunId,
                      maxPages: mergedConfig.crawler.max_pages,
                      externalLinkCount: externalLinkUrls.size,
                      getBalance: deadLinksClient
                        ? async () =>
                            preflightBalanceOf(
                              (await deadLinksClient.getBalance()).balance
                            )
                        : undefined,
                      // #801: the link charge is in the consented, capped
                      // estimate now (one per page of the limit), so a
                      // consented run is not stopped mid-audit to confirm it.
                      confirm: options.cloudConsented
                        ? undefined
                        : options.confirmCloudSpend,
                      onSpend: (units, credits) => {
                        deadLinksUnits += units;
                        deadLinksCredits += credits;
                      },
                    })) ?? undefined,
                },
              }
            : {}),
          onBatchContext: (batchContext) => {
            prefetchCollector?.absorb(batchContext);
            techSampleCollector.absorb(batchContext);
            entityMapCollector.absorb(batchContext);
            if (needExternalLinkCount)
              absorbExternalLinkUrls(externalLinkUrls, batchContext);
            for (const { page } of batchContext) {
              pageStatuses.push({
                normalizedUrl: page.normalizedUrl,
                status: page.status,
                // A redirect row (#1762) is re-observed, so its stale findings resolve, but it is
                // not a page: "audited N of M" leaves it out.
                ...(isRedirectSourcePage(page)
                  ? {
                      redirect: true as const,
                      ...(page.finalUrl ? { finalUrl: page.finalUrl } : {}),
                    }
                  : {}),
              });
            }
            pagesWalked += batchContext.length;
            onProgress({
              phase: "walk",
              current: pagesWalked,
              total: pageCount,
            });
          },
        })
      );
      // The walk is over whatever the batch counts added up to.
      onProgress({ phase: "walk", current: pageCount, total: pageCount });
      const assets = preRules.assets;
      // #1271: the resource checks ran out of the budget's time (not a tarpit host).
      if (
        durationBudget &&
        assets.degradation?.degraded &&
        assets.degradation.reason === "budget"
      ) {
        durationCut.resourceChecksCut = true;
      }
      // #1255: opt-in, for corpus and research runs. Never fails the audit.
      if (mergedConfig.storage.store_scripts) {
        await storeFetchedScripts({
          storage: sqliteStorage,
          crawlId,
          assets,
          config: mergedConfig,
        });
      }
      const techSample = techSampleCollector.build();
      // v1 opened the external-links phase and then the rules phase separately,
      // the second just before the asset fetch. The asset fetch is inside the
      // walk now, so the opener went above and the rules banner comes here —
      // both markers a run used to emit, still exactly once.
      if (externalLinksEnabled) onProgress({ phase: "rules" });
      phaseTimer.mark("pre_rules");

      // ============================================
      // STEP 2.4: CLOUD PREFETCH (the only networked enrichment step)
      // ============================================
      let cloudResult: CloudPrefetchResult | null = null;
      // `prefetchCollector` is non-null on exactly the condition this block used
      // to spell out (see `cloudPrefetchEnabled`); testing it here is the same
      // gate and narrows the collector for the dispatch below.
      if (
        prefetchCollector &&
        durationBudget &&
        Date.now() >= durationBudget.checksDoneAt
      ) {
        // #1271: nothing is left of the budget for a paid round trip.
        logger.warn(
          "cloud prefetch skipped",
          "the --max-duration time limit was reached before it could start"
        );
      } else if (prefetchCollector) {
        phaseTimer.enter("cloud_prefetch");
        logger.debug("step 2.4: cloud prefetch", crawlId);
        onProgress({ phase: "cloud" });
        // Collected batch by batch during the pre-rules walk (#1913), so there
        // is no whole-crawl DOM working set left to release for the duration of
        // the cloud round trips — each batch's went with it. Undefined when a
        // batch failed to fold in (logged once by the guard): the prefetch then
        // does not run, the same outcome as a prefetch that failed.
        const prefetchPayloads = prefetchCollector.build();
        if (prefetchPayloads) {
          try {
            const prefetched = await raceUntil(
              runCloudPrefetchFromPayloads(
                {
                  client: createCloudClientFromSettings(),
                  cloudConfig: mergedConfig.cloud,
                  config: mergedConfig,
                  baseUrl: url,
                  auditId: crawlId,
                  // #2290: the registered run, so the raw-vs-rendered renders bill
                  // as this audit's pages rather than as standalone renders.
                  runId: (await options.getRunId?.()) ?? undefined,
                  // Stage-1 gating policy (CLI-owned): Stage-0 metadata gates which
                  // downstream cloud features run before the per-audit cap.
                  gate: gateStage1,
                  // Consented users skip THIS confirm (capped + disclosed up front);
                  // dead-links/tech/editor keep their gate below.
                  confirm: options.cloudConsented
                    ? undefined
                    : options.confirmCloudSpend,
                  onProgress: (detail) =>
                    onProgress({ phase: "cloud", detail }),
                  // Skip the raw-vs-rendered `render` service only when the crawl rendered EVERY page — i.e. the
                  // resolved fetcher is the full-render one ("cloud-render"), NOT the "auto" hybrid ("hybrid-http-
                  // first", most pages raw) or plain HTTP (undefined). #673.
                  crawlRendered:
                    documentFetcher?.id === "cloud-render" ||
                    documentFetcher?.id === CDP_RENDER_FETCHER_ID,
                },
                prefetchPayloads
              ),
              durationBudget?.checksDoneAt
            );
            if (prefetched.timedOut) {
              // #1327: a hung round trip must not use up the time the probes and page rules need.
              logger.warn(
                "cloud prefetch abandoned",
                "the --max-duration time limit was reached while it was running"
              );
            } else {
              cloudResult = prefetched.value;
              logger.debug(
                "cloud prefetch done",
                `spent=${cloudResult.totalSpent}`,
                `services=${cloudResult.spend.length}`
              );
            }
          } catch (error) {
            // Defends the never-fail-the-audit invariant against anything the
            // prefetch path (incl. caller-supplied confirm/onProgress callbacks)
            // might throw. Rules see no store → skipped not-prefetched.
            cloudResult = null;
            logger.warn(
              `Cloud prefetch failed; continuing without cloud analysis: ${(error as Error).message}`
            );
          }
        }
        phaseTimer.mark("cloud_prefetch");
      }

      // ============================================
      // STEP 2.6: CLOUD TECHNOLOGIES (report-only, credited; never-fail)
      // ============================================
      if (
        mergedConfig.cloud.enabled &&
        options.cloudAvailable !== false &&
        cloudChecks &&
        mergedConfig.cloud.technologies &&
        durationBudget &&
        Date.now() >= durationBudget.checksDoneAt
      ) {
        // #1271: nothing is left of the budget for a paid round trip (same gate as the prefetch).
        logger.warn(
          "cloud technology detection skipped",
          "the --max-duration time limit was reached before it could start"
        );
      } else if (
        mergedConfig.cloud.enabled &&
        options.cloudAvailable !== false &&
        cloudChecks &&
        mergedConfig.cloud.technologies
      ) {
        phaseTimer.enter("tech_detect");
        logger.debug("step 2.6: cloud tech-detect", crawlId);
        const techClient = createCloudClientFromSettings();
        const tech = await raceUntil(
          runCloudTechDetect({
            client: techClient,
            config: mergedConfig,
            auditId: crawlId,
            baseUrl: url,
            // The bounded sample collected during the pre-rules walk. It yields
            // the same ordered page list the whole-crawl context did (#1913).
            siteContext: techSample,
            scripts: assets.scripts,
            scriptsNotRead: assets.scriptsNotRead,
            getBalance: techClient
              ? async () =>
                  preflightBalanceOf((await techClient.getBalance()).balance)
              : undefined,
            confirm: options.confirmCloudSpend,
            onProgress: (detail) => onProgress({ phase: "cloud", detail }),
            onSpend: (credits) => {
              techDetectCredits += credits;
            },
          }),
          durationBudget?.checksDoneAt
        );
        if (tech.timedOut) {
          logger.warn(
            "cloud technology detection abandoned",
            "the --max-duration time limit was reached while it was running"
          );
        } else {
          techResult = tech.value;
        }
        phaseTimer.mark("tech_detect");
      }

      // ============================================
      // STEP 2.5: RUN RULES (zero HTTP — uses pre-fetched assets)
      // ============================================
      phaseTimer.enter("rules");
      logger.debug("step 2.5: analyzing", crawlId);

      // Per-page rule-result cache (#1990). A page whose inputs are unchanged
      // since a previous audit skips its parse AND its rules; `--refresh` is the
      // documented way to force everything to run, so it turns the cache off
      // rather than merely forcing a re-fetch. `cliVersion` is in the key, so a
      // `squirrel self update` invalidates every entry, and so is `RULES_VERSION`,
      // a hash of the rule code, so a rule change without a version bump does too:
      // rule CODE can change without any rule id or option changing.
      const ruleCacheStore =
        options.refresh || !ruleCacheEnabled()
          ? undefined
          : createProjectRuleCacheStore(sqliteStorage, crawlId);

      // The entity map is built HERE, not after the report, because the
      // `schema/entity-*` rules read it (#2093). The collector finished
      // absorbing during the pre-rules walk above, so this is a move rather
      // than extra work: it sees exactly the same pages either way.
      //
      // Undefined when any batch or the build failed (logged once by the guard
      // above).
      //
      // The crawl's own audited URL, not this invocation's: a `--resume` of an
      // audit started on another path of the site carries the first one, and
      // `squirrel entities` reads the site from the crawl (#492).
      const entityMap: EntityMap | undefined = entityMapCollector.build(
        crawlMeta ? entityMapSite(crawlMeta) : url
      );

      // #2343: SPILL the page-rule output instead of accumulating it.
      //
      // The phase used to hand back every scored page's checks in three maps and
      // the CLI wrote them all in one transaction afterwards, so a crawl's entire
      // findings set — message/value/items strings cut from every page — sat in
      // heap from the first page to the last. That is the term that scales with
      // pages × page BYTES: 4,000 gymshark pages projected ~3 GB before the
      // report phase had even started. Each page's checks now go to `rule_results`
      // with the batch they were produced in and are dropped; the phase retains
      // only the per-rule tallies, which are bounded by the RULE count.
      //
      // `removedUrls` has to be known BEFORE the stream, because a 404/410 page's
      // checks are not smart-audit findings and the sink is the only place the
      // checks still exist. `pageStatuses` comes from the pre-rules walk, which
      // has already run.
      // Spilling as we go means a run killed mid-phase leaves rows behind where
      // it used to leave none, so re-running rules over the same crawl would
      // append a second copy of every check. An audit never re-runs rules over
      // a crawl (see `clearRuleResults`), so this is a no-op on every normal
      // run, but it keeps the invariant next to the code that depends on it.
      // `squirrel analyze`, which does re-run them, replaces the crawl's
      // results in one transaction instead (#844).
      await Effect.runPromise(
        sqliteStorage
          .clearRuleResults(crawlId)
          .pipe(Effect.catchAll(() => Effect.void))
      );

      const smartAuditsOn = mergedConfig.smart_audits === true;
      const removedPageUrls = new Set(
        pageStatuses
          .filter((p) => SMART_REMOVED_STATUSES.has(p.status))
          .map((p) => p.normalizedUrl)
      );
      const freshFindings: FlatFinding[] = [];
      // (#508) The checks a page skipped, which only the sink sees: a skipped check
      // is no finding, but its page's prior finding must carry, not resolve. Pages
      // reach the sink by normalized URL already.
      const notEvaluatedCollector = createNotEvaluatedCollector((url) => url);
      const scoredPageUrls: string[] = [];
      // (pub#2097) Per-check-name tallies of this run, for the carried pages' credit.
      const freshCheckTallies: import("@squirrelscan/core-contracts").CheckTallies =
        {};
      const sinkRegistry = smartAuditsOn ? loadAllRules() : undefined;
      let pendingRuleRows = new Map<
        string,
        { ruleId: string; checks: import("@/types").CheckResult[] }[]
      >();
      const pageSink: PageResultSink = {
        writePage(pageUrl, entries) {
          scoredPageUrls.push(pageUrl);
          pendingRuleRows.set(
            pageUrl,
            entries.map(([ruleId, checks]) => ({
              ruleId,
              checks: checks as import("@/types").CheckResult[],
            }))
          );
          // Smart audits' fresh side, taken HERE because this is the last point
          // the checks exist. Only fail/warn survive `flattenChecks`, so what is
          // kept is the finding set the store was going to hold anyway, not the
          // (mostly passing) check set.
          if (!smartAuditsOn || removedPageUrls.has(pageUrl)) return;
          addPageCheckTallies(
            freshCheckTallies,
            entries as ReadonlyArray<
              readonly [string, readonly import("@/types").CheckResult[]]
            >,
            (ruleId) => sinkRegistry?.get(ruleId)?.meta.severity ?? "warning"
          );
          for (const [ruleId, checks] of entries) {
            for (const check of checks)
              notEvaluatedCollector.add(ruleId, check, pageUrl);
            const flat = flattenChecks(
              pageUrl,
              ruleId,
              checks as import("@/types").CheckResult[]
            );
            for (const f of flat) freshFindings.push(f);
          }
        },
        async flush() {
          if (pendingRuleRows.size === 0) return;
          const rows = pendingRuleRows;
          // Swap rather than clear: the write below is async, and reusing the Map
          // would let the next batch's pages land in the transaction mid-flight.
          pendingRuleRows = new Map();
          await Effect.runPromise(
            sqliteStorage.saveRuleResultsBatch(crawlId, rows)
          );
        },
      };

      // One probing budget for the whole rules phase, shared by every probing
      // rule through ctx.probe. Passive (or no resolved level) allows nothing,
      // and so do disabled discovery probes, whatever level was passed in.
      const probeBudget = createProbeBudget(
        options.probe && mergedConfig.crawler.disable_discovery_probes !== true
          ? options.probe
          : { level: "passive", budgetMs: 0 }
      );

      // Thread cloud results + the resolved Stage-0 profile into the rules phase
      // per audit run — no process-global singleton. The metadata drives
      // `appliesWhen` rule gating; undefined = run as today.
      const rulesEffect = runStreamingRules(
        sqliteStorage,
        crawlId,
        mergedConfig,
        assets,
        {
          cloudResults: cloudResult?.store,
          siteMetadata: cloudResult?.siteMetadata ?? undefined,
          ...(entityMap ? { entityMap } : {}),
          ...(options.pluginNamespaces
            ? { additionalNamespaces: options.pluginNamespaces }
            : {}),
          probe: probeBudget,
          // #712: security/tls-certificate's handshake, vetted and pinned; the
          // www/apex variant must resolve public unless the site is private.
          // --offline: the audited host only, not its www/apex counterpart.
          tlsProbe: createTlsProbe({
            siteUrl: crawlMeta?.baseUrl ?? baseUrl,
            siteHostOnly: options.offline === true,
            proxyResolvesNames:
              mergedConfig.crawler.tls_proxy_resolves_names === true,
          }),
          ...(ruleProbeEgress ? { ownHostEgress: ruleProbeEgress } : {}),
        },
        {
          batchSize: streamBatchSize,
          renderedRequests: renderedRequestSink,
          renderRuntime: renderRuntimeSink,
          onPhase: streamPhaseHook(streamPhaseMemoryLogger(), heapSnapshot),
          // #1271: no page starts its rules after this.
          ...(durationBudget
            ? {
                deadlineAt: durationBudget.pageRulesStopAt,
                maxPageBytes: MAX_DURATION_MAX_PAGE_BYTES,
                probesDeadlineAt: durationBudget.probesDoneAt,
                onProbeSkipped: (probe: string) => {
                  durationCut.probesSkipped.push(probe);
                },
              }
            : {}),
          pageSink,
          retainPageResults: false,
          ...(pluginPack.rules.length > 0 || pluginPack.listeners.size > 0
            ? { plugins: pluginPack }
            : {}),
          // repo#3430: the end-of-crawl probes vet and pin the site's own hosts.
          pinOwnHosts: pinOwnHosts(),
          // --offline: the soft-404 and cloaking probes stay on the audited site (#819).
          ...(options.offline ? { ownSiteOnly: true } : {}),
          onIgnoreTimeout: (entry: number) => {
            if (!ignoreTimedOut.includes(entry)) ignoreTimedOut.push(entry);
          },
          ...(ruleCacheStore
            ? {
                ruleCache: {
                  store: ruleCacheStore,
                  engineVersion: cliVersion,
                  rulesVersion: RULES_VERSION,
                },
              }
            : {}),
        }
      );
      const rulesPhaseTimeoutMs = options.rulesPhaseTimeoutMs;
      const limitedRulesEffect = rulesPhaseTimeoutMs
        ? Effect.timeoutFail(rulesEffect, {
            duration: Duration.millis(rulesPhaseTimeoutMs),
            onTimeout: () =>
              new Error(
                `Rules phase timed out after ${Math.round(rulesPhaseTimeoutMs / 1000)}s`
              ),
          })
        : rulesEffect;
      let ruleResults: Effect.Effect.Success<typeof rulesEffect>;
      if (durationBudget) {
        // #1271: the rules phase is cut at the hard stop. Page results already went
        // to the store batch by batch, so what is lost is the site-wide pass; the
        // report is written from the store with status `partial`.
        const bounded = await Effect.runPromise(
          Effect.timeoutOption(
            limitedRulesEffect,
            Duration.millis(msUntil(durationBudget.hardStopAt))
          )
        );
        if (bounded._tag === "Some") {
          ruleResults = bounded.value;
          durationCut.pagesNotEvaluated = ruleResults.pagesNotEvaluated;
          durationCut.pagesTooLarge = ruleResults.pagesTooLarge;
          durationCut.tooLargePages = ruleResults.tooLargePages;
        } else {
          durationCut.rulesCut = true;
          logger.warn(
            "time limit reached",
            "the rules phase was cut; site-wide checks are missing from the report"
          );
          // Hand over the page results the interrupted pass had buffered.
          await pageSink.flush?.();
          ruleResults = {
            ...emptyRuleExecutionResult(),
            tallies: new Map(),
            pagesNotEvaluated: 0,
            pagesTooLarge: 0,
            tooLargePages: [],
            ignoreTimedOut: [...ignoreTimedOut],
            ruleCache: emptyRuleCacheStats(),
          };
        }
      } else {
        ruleResults = await Effect.runPromise(limitedRulesEffect);
      }
      ignoreTimedOut = ruleResults.ignoreTimedOut;
      // The rules pass above is the sink's only reader: endpoint discovery folds
      // these requests into the surface as `render` candidates (repo#4188). Drop
      // them only now; clearing with the crawl-time DOMs left the map empty.
      renderedRequestSink.clear();
      renderRuntimeSink.clear();

      // Page results already went to `rule_results` batch by batch through the
      // sink above (#2343); only the site pass is left, and it is bounded by the
      // rule count. Written under the same `page_url = ''` convention and AFTER
      // every page row, so `getRuleResultsGrouped`'s rowid order is unchanged.
      const siteResultsList = Array.from(
        ruleResults.siteRuleResults,
        ([ruleId, checks]) => ({
          ruleId,
          checks,
        })
      );
      if (siteResultsList.length > 0) {
        await Effect.runPromise(
          sqliteStorage.saveRuleResultsBatch(
            crawlId,
            new Map([["", siteResultsList]])
          )
        );
      }

      const resourceRecords = [
        ...ruleResults.resourceSizes.css.map((entry) => ({
          type: "css" as const,
          ...entry,
        })),
        ...ruleResults.resourceSizes.images.map((entry) => ({
          type: "image" as const,
          ...entry,
        })),
      ];
      await Effect.runPromise(
        storage.saveResourceSizes(crawlId, resourceRecords)
      );
      await Effect.runPromise(
        storage.saveSitemapUrlStatuses(crawlId, ruleResults.sitemapUrlStatuses)
      );

      // Update status to "analyzed". The JavaScript shipped block rides along,
      // so a later `squirrel report` rebuilds the same line (repo#3397).
      await Effect.runPromise(
        storage.updateCrawl(crawlId, {
          status: "analyzed",
          ...(ruleResults.javascript
            ? { javascript: ruleResults.javascript }
            : {}),
        })
      );
      // From here to the end of report reconstruction this crawl reads as a
      // finished audit while its own process is still using it. `building` is
      // what stops another audit of the same project retiring it in that window
      // and turning a run that was going to succeed into "Audit data was
      // reclaimed" (#1912). Replaced with the report's real status below.
      await Effect.runPromise(
        sqliteStorage
          .setReportStatus(crawlId, "building")
          // A database that somehow lacks the column reads as NULL, which is
          // "an ordinary audit" — today's behaviour, not a reason to fail here.
          .pipe(Effect.catchAll(() => Effect.void))
      );
      phaseTimer.mark("rules");
      collectAtReportBoundary();

      // ============================================
      // STEP 2.7: SMART AUDITS (#110; #684: default ON signed-in, OFF anon/config-off)
      // ============================================
      // Merge this run into the site-scoped finding store, carry forward issues
      // on un-crawled pages, supersede re-crawled ones, stale 404/410, and score
      // over the UNION so a partial re-audit never inflates the score. Flag OFF
      // (the default) → this block is skipped and the report path is unchanged.
      let smartMerge:
        | import("@/reports/reconstruct").SmartMergeOverride
        | undefined;
      // A rules phase cut at the time limit has no tallies for the merge to score over.
      if (mergedConfig.smart_audits && !durationCut.rulesCut) {
        phaseTimer.enter("smart_merge");
        logger.debug("step 2.7: smart audits merge", crawlId);
        try {
          const merged = await Effect.runPromise(
            runSmartAudits({
              storage,
              crawlId,
              siteKey: baseUrl,
              // #2343: the fresh side arrives as findings the sink flattened
              // while each page's checks were in hand, and the rule metas come
              // from the bounded tallies — neither needs the O(pages) result
              // maps the phase no longer builds.
              freshFindings,
              notEvaluated: notEvaluatedCollector.result(),
              scoredPageUrls,
              checkTallies: freshCheckTallies,
              ruleMeta: ruleResults.tallies,
              // Collected during the pre-rules walk in the same
              // normalized_url order `getPages` returns (#1913).
              pages: pageStatuses,
            })
          );
          // The site checks as produced, so the report's union keeps each
          // one's own pageUrl (see SmartMergeOverride.freshSiteChecks).
          smartMerge = {
            ...merged,
            freshSiteChecks: ruleResults.siteRuleResults,
          };
        } catch (error) {
          // Never fail the audit on a merge error — degrade to the normal path.
          smartMerge = undefined;
          logger.warn(
            `Smart audits merge failed; reporting this run only: ${(error as Error).message}`
          );
        }
        phaseTimer.mark("smart_merge");
      }

      // ============================================
      // STEP 3: GENERATE REPORT (from DB, includes pageUrl on checks)
      // ============================================
      phaseTimer.enter("report");
      logger.debug("step 3: generating report", crawlId);

      const report = await Effect.runPromise(
        reconstructReport(sqliteStorage, crawlId, smartMerge, {
          // Same batch the streamed rules phases used, so one setting describes
          // the whole post-crawl pipeline's residency.
          batchSize: streamBatchSize,
          // #1260: only the JSON pages list reads the per-page rule counts.
          includePageRuleCounts: options.includePages === true,
          fullBody: options.fullReport === true,
          additionalNamespaces: pluginRuleNamespaces,
        })
      );

      // Scan scope disclosure (#1180): stamp where this audit ran and how much
      // it crawled so every surface (console, report, dashboard) renders the
      // score with its basis. REPORT-ONLY.
      {
        const scopeMaxPages = mergedConfig.crawler.max_pages;
        // `requestedMaxPages` from the command layer when it clamped; otherwise
        // recompute here, since a caller reaching the controller directly never
        // passed through that layer (#1909).
        const requested =
          options.requestedMaxPages ??
          options.maxPages ??
          config.crawler.max_pages;
        const scopeLimit = resolvePageLimit(requested);
        // FINITE only. `[crawler] max_pages = inf` is a real clamp and the
        // command says so on stderr, but `JSON.stringify(Infinity)` is `null`,
        // and a null here would read as "no request recorded" rather than as
        // "asked for everything" — worse than leaving it out.
        const recordRequested =
          scopeLimit.clamped && Number.isFinite(scopeLimit.requested);
        // Queued but never fetched, so a capped report can say how much of
        // the site it knew of beyond the pages it audited.
        // This is one cheap indexed COUNT(*) and intentionally runs on every audit.
        const unfetched = await Effect.runPromise(
          unfetchedFrontierCount(sqliteStorage, crawlId)
        );
        // Pages robots.txt kept out of the audit (#1782); zero when it was not honoured.
        const robotsBlockedPages = mergedConfig.crawler.respect_robots
          ? await Effect.runPromise(
              robotsBlockedFrontierCount(sqliteStorage, crawlId)
            )
          : 0;
        // Per page type: what the crawl knew of against what it audited (#1744).
        const pageTypes = await Effect.runPromise(
          pageTypeCoverageFor(
            sqliteStorage,
            crawlId,
            report.pages.map((p) => p.url)
          )
        );
        // Distinct URLs the crawl knew of, split by sitemap and links (repo#3079).
        const discovered = await Effect.runPromise(
          discoveredCoverageFor(sqliteStorage, crawlId)
        );
        // A targeted run (#1777) accounts for every URL it was given.
        const targeted =
          options.targetUrls && options.targetUrls.length > 0
            ? await Effect.runPromise(
                targetedCoverageFor(sqliteStorage, crawlId)
              )
            : undefined;
        const errorPages = report.pages.filter(
          (p) => p.statusCode >= 400
        ).length;
        const scanScope: NonNullable<AuditReport["scanScope"]> = {
          origin: detectRunner().ci ? "ci" : "cli",
          maxPages: scopeMaxPages,
          ...(recordRequested
            ? { requestedMaxPages: scopeLimit.requested }
            : {}),
          pagesCrawled: report.pages.length,
          // Crawled pages that answered 4xx/5xx: never rule-audited (repo#2404).
          ...(errorPages > 0 ? { errorPages } : {}),
          respectRobots: mergedConfig.crawler.respect_robots,
          robotsBlockedPages,
          // The page cap counted every crawled page, variants included (#858).
          capped:
            report.pages.length + (report.canonicalVariants ?? 0) >=
            scopeMaxPages,
          ...(report.canonicalVariants
            ? { canonicalVariants: report.canonicalVariants }
            : {}),
          ...(unfetched > 0 ? { unfetched } : {}),
          ...(discovered ? { discovered } : {}),
          ...(pageTypes.length > 0 ? { pageTypes } : {}),
          ...(targeted ? { targeted } : {}),
          ...(options.startRedirect
            ? { startRedirect: options.startRedirect }
            : {}),
          // `[[ignore]]` entries as this audit ran them (#1262), so a report rebuilt
          // later names them, lists the ones that matched nothing, and can tell
          // whether the list changed between audits.
          ...(config.ignore && config.ignore.length > 0
            ? {
                ignore: {
                  entries: config.ignore.map((e) => ({
                    rule: e.rule,
                    ...(e.reason ? { reason: e.reason } : {}),
                  })),
                  // `--no-ignore` is its own state: findings it let through must not
                  // read as "unchanged" to the next audit that carries them.
                  fingerprint: options.noIgnore
                    ? "disabled"
                    : ignoreFingerprint(config.ignore),
                  ...(options.noIgnore ? { disabled: true } : {}),
                  ...(ignoreTimedOut.length > 0
                    ? { timedOut: ignoreTimedOut }
                    : {}),
                },
              }
            : {}),
        };
        report.scanScope = scanScope;
        // repo#1082: a run narrowed by --rule-include/--rule-exclude says so in
        // every format and in the published payload. Absent when unfiltered.
        // repo#3093: a run narrowed by --wcag-level or [rules] wcag_level is partial too, and names the level.
        const partialAudit = buildPartialAudit(
          {
            enable: options.ruleInclude ?? [],
            disable: options.ruleExclude ?? [],
          },
          [],
          options.wcagLevel ?? config.rules.wcag_level
        );
        // Persisted with the scope below, so `squirrel report` rebuilds it.
        if (partialAudit) {
          scanScope.partialAudit = partialAudit;
          report.partialAudit = partialAudit;
        }
        // #1271: say what the time limit cut. Status `partial` only when it cut
        // something and the run was not already failed, blocked or partial.
        if (durationBudget) {
          durationCut.unfetched = durationCut.crawlStopped ? unfetched : 0;
          if (wasCut(durationCut)) {
            const cut = {
              seconds: Math.round(durationBudget.budgetMs / 1000),
              unfetchedPages: durationCut.unfetched,
              pagesNotEvaluated: durationCut.pagesNotEvaluated,
              ...(durationCut.pagesTooLarge > 0
                ? {
                    pagesTooLarge: durationCut.pagesTooLarge,
                    tooLargePages: durationCut.tooLargePages,
                  }
                : {}),
              siteChecksCut: durationCut.rulesCut,
              ...(durationCut.resourceChecksCut
                ? { resourceChecksCut: true }
                : {}),
              ...(durationCut.probesSkipped.length > 0
                ? { probesSkipped: durationCut.probesSkipped }
                : {}),
            };
            // Persisted with the scope below, so `squirrel report` rebuilds it.
            scanScope.stopReason = "time";
            scanScope.maxDuration = cut;
            report.maxDuration = cut;
            // The same rule `squirrel report` applies when it rebuilds this audit from
            // the stored scope (#1662).
            const cutStatus = withMaxDurationCut(
              {
                status: report.status,
                reason: report.statusReason,
                reasonCode: report.statusReasonCode,
              },
              cut
            );
            if (cutStatus.status !== (report.status ?? "completed")) {
              report.status = cutStatus.status;
              report.statusReason = cutStatus.reason;
              report.statusReasonCode = cutStatus.reasonCode;
            }
          }
        }
        // #1639: the crawl-phase backstop stopped the crawl, so the link graph is
        // incomplete. Applied after the time limit so an already-partial run keeps
        // its own reason, as `squirrel report` does when it rebuilds it.
        if (crawlPhaseStopped) {
          stampCrawlPhaseCut(report, scanScope, {
            seconds: crawlPhaseCutRef.seconds,
            pagesCollected: crawlPhaseCutRef.pagesCollected,
            pageBudget: crawlerConfig.maxPages,
            unfetchedPages: unfetched,
          });
        }
        // #1262: reconstruction ran before the entries were stamped, so build the
        // summary again from the same checks with them.
        {
          const summary = summarizeIgnored(
            Object.entries(report.ruleResults ?? {}).map(
              ([id, r]) => [id, r.checks] as [string, typeof r.checks]
            ),
            scanScope.ignore
          );
          if (summary) {
            // Findings carried from pages this run did not crawl were recorded under the
            // previous list; they bypass the engine's filter (the carry path replays
            // stored rows), so say so when the list changed since the last audit.
            if (smartMerge && (report.coverage?.carriedFindings ?? 0) > 0) {
              const previous = await previousIgnoreFingerprint(
                sqliteStorage,
                crawlId
              );
              // Stale when the list changed, and also when the previous audit was
              // itself carrying stale rows (they were never re-evaluated since).
              if (
                previous !== undefined &&
                (previous.fingerprint !== scanScope.ignore?.fingerprint ||
                  previous.carriedStale)
              ) {
                summary.carriedStale = true;
                if (scanScope.ignore) scanScope.ignore.carriedStale = true;
              }
            }
            report.ignored = summary;
          } else {
            delete report.ignored;
          }
        }
        // #1281: the URL the user gave and the chain to the audited one.
        if (options.startRedirect) {
          report.originalUrl = options.startRedirect.originalUrl;
          report.redirectChain = options.startRedirect.redirectChain;
        }
        // `squirrel report` rebuilds from this crawl after the audit process is
        // gone. Persist the exact disclosure rather than making that later path
        // guess the runner, the requested limit or how much frontier remained.
        await Effect.runPromise(
          storage.updateCrawl(crawlId, { scanScope }).pipe(
            Effect.catchAll((error) => {
              // The disclosure is report-only. A busy or read-only database
              // must not turn an otherwise finished audit into a failure.
              logger.warn(
                `Could not store this audit's scan scope: ${String(error)}`
              );
              return Effect.void;
            })
          )
        );
      }

      // Rule-result cache disclosure (#1990). REPORT-ONLY, and stripped on
      // publish: it says how this run was produced, not what the site is like.
      // Recorded even when nothing replayed, so "0 replayed" is a statement
      // rather than a silence an agent has to interpret.
      // The level this run used and what it resolved to, so the report says
      // what ran even after a level's definition changes. REPORT-ONLY.
      // An --offline run records what ran, not the level's cloud defaults (#1275).
      if (options.auditLevel) {
        // A targeted run is marked as one (#1777).
        const ran = options.offline
          ? offlineAuditSettings(options.auditLevel)
          : options.auditLevel;
        report.auditLevel =
          options.targetUrls && options.targetUrls.length > 0
            ? targetedAuditSettings(ran)
            : ran;
      }

      // How many first-party scripts the script rules saw (#1280).
      report.scriptsEvaluated = assets.scripts.length;

      report.rulesCache = {
        pagesReplayed: ruleResults.ruleCache.replayedPages,
        pagesEvaluated: ruleResults.ruleCache.freshPages,
        ...(ruleResults.ruleCache.disabledReason
          ? { disabledReason: ruleResults.ruleCache.disabledReason }
          : options.refresh
            ? { disabledReason: "refresh-requested" }
            : ruleCacheStore
              ? {}
              : { disabledReason: "disabled-by-env" }),
      };

      // Report-only technologies section (never affects the health score).
      // Cloud tech-detect (credited, cross-scan diff) wins; otherwise fall back to
      // a free local scan so quick/logged-out audits still surface the stack (#407).
      // The local scan always runs (free, no request): beside the cloud section it adds what whole bundles
      // hold past the cloud payload caps (#1406), and only its result is merged, never its bytes.
      const technologies = resolveTechnologiesSection(
        techResult?.technologies ?? null,
        {
          baseUrl: url,
          siteContext: techSample,
          scripts: assets.scripts,
          scriptsNotRead: assets.scriptsNotRead,
          limits: localTechBundleLimits(mergedConfig),
        }
      );
      if (technologies) report.technologies = technologies;

      // Report-only host section (#10): resolved addresses, offline GeoIP country, connect latency.
      // The country is labelled edge when the technology scan above found a CDN or edge platform.
      {
        const probe = await probeHost(url);
        const host = probe
          ? await buildReportHost(probe, technologies?.items)
          : undefined;
        if (host) report.host = host;
      }

      // Persist the resolved Stage-0 profile for explainability — it records
      // which cloud features + rules applied this run. Report-only / non-scoring.
      if (cloudResult?.siteMetadata)
        report.siteMetadata = cloudResult.siteMetadata;
      phaseTimer.mark("report");
      collectAtReportBoundary();

      // ============================================
      // STEP 3.1: CLOUD EDITOR'S SUMMARY (credited, report-only)
      // ============================================
      // Runs AFTER the report is built — it needs category scores + ranked
      // issues + the resolved site profile. The credit charge is
      // enforced server-side; the CLI degrades silently (logged out / no
      // credits → no summary). Never fails the audit.
      if (
        mergedConfig.cloud.enabled &&
        options.cloudAvailable !== false &&
        cloudChecks &&
        mergedConfig.cloud.editor_summary
      ) {
        phaseTimer.enter("editor_summary");
        logger.debug("step 3.1: cloud editor-summary", crawlId);
        const summaryClient = createCloudClientFromSettings();
        const summaryResult = await runCloudEditorSummary({
          client: summaryClient,
          config: mergedConfig,
          auditId: crawlId,
          report,
          getBalance: summaryClient
            ? async () =>
                preflightBalanceOf((await summaryClient.getBalance()).balance)
            : undefined,
          confirm: options.confirmCloudSpend,
          onProgress: (detail) => onProgress({ phase: "cloud", detail }),
          onSpend: (credits) => {
            editorSummaryCredits += credits;
          },
        });
        if (summaryResult) report.editorSummary = summaryResult.editorSummary;
        phaseTimer.mark("editor_summary");
      }

      // ============================================
      // STEP 3.2: CLOUD DOMAIN STATS (credited, report-only)
      // ============================================
      // Backlink summary + traffic + keyword distribution from ONE DataForSEO
      // whois/overview lookup. The credit charge + 30-day cache are
      // enforced server-side; the CLI degrades silently (logged out / no
      // credits / no data → no section). Never fails the audit.
      //
      // PAUSED: `cloud.domain_stats` now defaults to false, so this step is
      // normally skipped outright — no call, no progress line, no section. The
      // hosted route also answers 404 while the service is off, which
      // `runCloudDomainStats` degrades to null like any other failure, so an
      // explicit `domain_stats: true` in a config is harmless rather than broken.
      if (
        mergedConfig.cloud.enabled &&
        options.cloudAvailable !== false &&
        cloudChecks &&
        mergedConfig.cloud.domain_stats
      ) {
        phaseTimer.enter("domain_stats");
        logger.debug("step 3.2: cloud domain-stats", crawlId);
        const statsClient = createCloudClientFromSettings();
        const statsResult = await runCloudDomainStats({
          client: statsClient,
          config: mergedConfig,
          auditId: crawlId,
          baseUrl: url,
          getBalance: statsClient
            ? async () =>
                preflightBalanceOf((await statsClient.getBalance()).balance)
            : undefined,
          confirm: options.confirmCloudSpend,
          onProgress: (detail) => onProgress({ phase: "cloud", detail }),
          onSpend: (credits) => {
            domainStatsCredits += credits;
          },
        });
        if (statsResult) report.domainStats = statsResult.domainStats;
        phaseTimer.mark("domain_stats");
      }

      // Merge ALL cloud spend for this audit: render submits (charged per
      // page during the crawl), dead-links bulk calls (charged during the
      // external-links phase), and the prefetch services. Server-refunded
      // calls (total provider failures) are never counted — each counter only
      // increments on a successful, charged call.
      const spendLines = [
        // render misses + render_cached hits, at the actual server debit #279.
        ...foldRenderSpendLines(renderCharges),
        // A batch can be charged with no answers (a settle that could not
        // run keeps its reservation), so credits alone keep the line (#801).
        ...(deadLinksUnits > 0 || deadLinksCredits > 0
          ? [
              {
                // Pricing v12 (#801): the cloud's link checks bill the run
                // `external_link`, 1 per distinct link it answered.
                service: "external links",
                feature: "external_link",
                units: deadLinksUnits,
                // Accumulated per call: the server's own `charged` figure.
                credits: deadLinksCredits,
              },
            ]
          : []),
        ...(techDetectCredits > 0
          ? [
              {
                service: "tech-detect",
                feature: "tech_detect",
                units: 1,
                credits: techDetectCredits,
              },
            ]
          : []),
        ...(editorSummaryCredits > 0
          ? [
              {
                service: "editor-summary",
                feature: "editor_summary",
                units: 1,
                credits: editorSummaryCredits,
              },
            ]
          : []),
        ...(domainStatsCredits > 0
          ? [
              {
                service: "domain-stats",
                feature: "domain_stats",
                units: 1,
                credits: domainStatsCredits,
              },
            ]
          : []),
        ...(cloudResult?.spend ?? []),
      ];
      if (userAgentFallback)
        report.userAgentFallback = { userAgent: userAgentFallback };
      // #1664: what cloud rendering did, so a render that fell back is visible in the report.
      {
        const { rendered, plain } = renderTally.counts();
        report.render = buildReportRender({
          requested:
            mergedConfig.cloud.rendering === "browser" ||
            !!options.renderCdpUrl,
          fetcherId: documentFetcher?.id,
          fallbackReason: renderFallbackReason,
          rendered,
          plain,
        });
        // repo#3094: the scan scope was saved before this block existed. Save the exact block with
        // it, so `squirrel report` restores what this audit wrote instead of guessing it from the
        // stored pages. A copy: the report's own `scanScope` keeps its shape.
        if (report.scanScope) {
          await Effect.runPromise(
            storage
              .updateCrawl(crawlId, {
                scanScope: { ...report.scanScope, render: report.render },
              })
              .pipe(
                Effect.catchAll((error) => {
                  logger.warn(
                    `Could not store this audit's render summary: ${String(error)}`
                  );
                  return Effect.void;
                })
              )
          );
        }
      }
      const totalSpent = spendLines.reduce((sum, l) => sum + l.credits, 0);
      if (totalSpent > 0) {
        report.cloudSpend = {
          lines: spendLines,
          totalSpent,
          // Render + dead-links debits land BEFORE the prefetch preflight
          // reads the balance, so its estimate already reflects them.
          balanceAfter: cloudResult?.balanceAfter ?? null,
        };
      }

      // Surface failed cloud calls: a failed batch is uncharged AND produces
      // no spend line, so without this the run looks fine while coverage is
      // silently partial (the nytimes 40-page incident).
      if (cloudResult && cloudResult.failures.length > 0) {
        report.cloudFailures = cloudResult.failures.map((f) => ({
          service: f.service,
          failedUnits: f.failedUnits,
          attemptedUnits: f.attemptedUnits,
          failedBatches: f.failedBatches,
          detail: f.detail,
        }));
      }

      logger.debug("audit complete", `pages=${report.pages.length}`);

      // #857: report.phaseTimingsMs so bench-audit.ts / callers can read the
      // breakdown programmatically; `publish` (outside this function, in the
      // CLI command layer) is merged in by that caller before it forwards this
      // map to telemetry.
      report.phaseTimingsMs = phaseTimer.timingsMs;
      logger.debug("phase timings", formatPhaseTimings(phaseTimer.timingsMs));
      // Also under --trace, the flag whose whole job is timing attribution. The
      // streamed pipeline stopped emitting the two v1 rule spans, so a trace of a
      // modern audit could not say what the rules phase cost, and the benchmark
      // harness printed "rules n/a". One machine-readable line at the end of the
      // run, and `phaseTimingsMs` in the report is unchanged.
      logger.trace("phase timings", phaseTimer.timingsMs);

      // ============================================
      // STEP 3.3: ENTITY MAP (#2091)
      // ============================================
      // Built on every audit, stored in the project store, and carried on the
      // report so every format can render it. Since #2093 the thirteen
      // `schema/entity-*` rules also read it, so it is BUILT above, before the
      // rules phase; what is left here is storing it and hanging it on the
      // report.
      //
      // The report keeps the FULL document: `-f json` is the canonical export
      // and must not be truncated. The publish payload gets its own slimmed
      // COPY, taken at publish time — slimming in place here would silently cut
      // the local json report to 750 nodes and drop `pages` entirely.
      if (entityMap) {
        try {
          await storeEntityMap({
            storage: sqliteStorage,
            crawlId,
            map: entityMap,
          });
          // #1350: the report counts a query-string variant with its canonical page, so the
          // report's copy of the map does too. The stored map keeps every crawled page.
          report.entityMap =
            (report.canonicalVariants ?? 0) > 0
              ? foldEntityMapVariants(
                  entityMap,
                  await Effect.runPromise(
                    entityMapVariantKeys(
                      sqliteStorage,
                      crawlId,
                      await Effect.runPromise(
                        readCanonicalVariants(sqliteStorage, crawlId, 500)
                      ),
                      500
                    )
                  )
                )
              : entityMap;
        } catch (error) {
          // A finished audit must never be lost to a report-only section.
          logger.warn(
            `Could not store the entity map: ${error instanceof Error ? error.message : String(error)}`
          );
        }
      }

      // ============================================
      // STEP 4: RETENTION (#1912)
      // ============================================
      // Last, deliberately: the report is built, so nothing downstream reads
      // the audits this retires.
      //
      // Only a SUCCESSFUL audit retires anything. A crawl that never got going
      // returns above and never reaches here, but a run CAN reach here with a
      // report whose own status is `failed` or `blocked` — a site that answered
      // 403 to everything still produces a report object, and the command exits
      // nonzero on it. Deleting good history on the strength of that is the
      // worst thing this feature could do: a week of a site being down would
      // quietly take the audits you would use to find out when it broke.
      //
      // That takes two things. This records what the run actually said, so a
      // LATER audit can tell a real audit from one that learned nothing —
      // without it the gate below protects only the failing run itself, and
      // three good audits, two blocked ones and a recovery run would keep the
      // two blocked runs and delete all three from before the outage. It also
      // replaces the `building` sentinel stamped before the report was built.
      await Effect.runPromise(
        sqliteStorage
          .setReportStatus(crawlId, report.status ?? "completed")
          .pipe(
            Effect.catchAll((error) => {
              // Not worth failing a finished audit over, but not silent either:
              // a crawl left reading `building` is counted by nothing and is
              // only recovered hours later, by a newer audit, so it holds its
              // rows until then.
              logger.warn(
                `Could not record this audit's outcome on its crawl: ${String(error)}`
              );
              return Effect.void;
            })
          )
      );

      // And this is the gate for the run in hand, defined once next to the pass
      // it gates.
      if (auditMayRetire(report.status)) {
        try {
          const retention = await retainRecentAudits(sqliteStorage, {
            keep: mergedConfig.storage.keep_audits,
            currentCrawlId: crawlId,
            evidenceArchiveDir: mergedConfig.storage.evidence_archive_dir,
            onHeldBack: (ids) =>
              logger.info(
                `kept ${ids.length} audit(s) past keep_audits: no verified evidence bundle in evidence_archive_dir`
              ),
          });
          if (retention) {
            // Logged as well as reported, because not every caller has
            // somewhere to put a notice — the MCP server's only channel out is
            // the report itself. This leaves a trace of the deletion in every
            // path.
            logger.info(
              `retired ${retention.retired} crawl(s) beyond keep_audits=${retention.keep}, freeing ${retention.freedBytes} bytes${retention.vacuumed ? " (database rebuilt)" : ""}`
            );
            options.onRetention?.(retention);
          }
        } catch (error) {
          // Never fail a completed audit over housekeeping. The disk stays
          // large, which is the old behaviour, and `self disk --prune` still
          // works.
          logger.warn(`Retention pass failed: ${(error as Error).message}`);
          // A reclaim that fails AFTER the deletes committed still deleted
          // reports. Announce that: the alternative is a user whose audits are
          // gone and who was told nothing happened.
          if (error instanceof RetentionReclaimError) {
            options.onRetention?.(error.outcome);
          }
        }
      } else {
        logger.debug(
          "retention skipped: audit status",
          report.status ?? "unknown"
        );
      }

      onProgress({
        phase: "complete",
        current: report.pages.length,
        total: report.pages.length,
      });

      if (resumeReport) report.resume = resumeReport;
      const putCountsAfter = getGlobalContentStorePutCounts();
      if (putCountsBefore && putCountsAfter) {
        report.contentStore = {
          stored: putCountsAfter.stored - putCountsBefore.stored,
          reused: putCountsAfter.reused - putCountsBefore.reused,
        };
      }
      return ok(report);
    } finally {
      // Clean up event subscription fiber if it was started
      if (eventsFiber) {
        await Effect.runPromise(Fiber.interrupt(eventsFiber));
      }
      crawlLease?.release();
      releaseContentStore();
      await Effect.runPromise(storage.close());
    }
  } catch (error) {
    // Whatever phases completed before the failure — cheap, and often the
    // whole point (e.g. a wedged crawl phase that never reached rules).
    // attributeInFlight() covers a crash INSIDE the in-flight phase itself
    // (the common case — a wedged crawl fetch never reaches its own mark()
    // call), which is exactly the field case that motivated #857/#871.
    phaseTimer.attributeInFlight();
    logger.debug("phase timings", formatPhaseTimings(phaseTimer.timingsMs));
    logger.debug("audit error", error);
    // #403: a store that broke after the check above fails here as a raw
    // SQLite error. Say which file and the fix, here on the user's terminal:
    // the returned message also becomes the registered run's error, and local
    // paths do not belong in it.
    if (isPermanentStorageError(error)) {
      const storeProblems = checkAuditStores(projectName, {
        linkCache: mergedConfig.external_links.enabled,
      });
      if (storeProblems.length > 0) {
        logger.error(formatStoreProblems(storeProblems));
      }
    }
    return err(
      commandError(
        ErrorCodes.CRAWL_ERROR,
        `Audit failed: ${(error as Error).message}`,
        // #871: the same partial breakdown logged above, plumbed through the
        // error result so the CLI command layer can still forward it to
        // agent-runs config telemetry — a failed run has no `report` object
        // (the success path's carrier for phaseTimingsMs), so `details` is
        // the only channel out of this function on the error path.
        Object.keys(phaseTimer.timingsMs).length > 0
          ? ({
              phaseTimingsMs: phaseTimer.timingsMs,
            } satisfies AuditFailureDetails)
          : undefined
      )
    );
  }
}

/**
 * Merge CLI options into config
 */
export function mergeOptionsToConfig(
  config: Config,
  options: RunAuditOptions
): Config {
  const nextExternalLinks = {
    ...config.external_links,
    ...(typeof options.externalLinksEnabled === "boolean"
      ? { enabled: options.externalLinksEnabled }
      : {}),
    ...(typeof options.externalLinksConcurrency === "number"
      ? {
          concurrency: Math.max(
            1,
            Math.floor(options.externalLinksConcurrency)
          ),
        }
      : {}),
    ...(typeof options.externalLinksTimeoutMs === "number"
      ? {
          timeout_ms: Math.max(
            1000,
            Math.floor(options.externalLinksTimeoutMs)
          ),
        }
      : {}),
  };

  return {
    ...config,
    ...(options.commerceReadiness !== undefined
      ? {
          rule_options: {
            ...config.rule_options,
            "ax/commerce-readiness": {
              ...config.rule_options["ax/commerce-readiness"],
              applies: options.commerceReadiness,
            },
          },
        }
      : {}),
    // --store-scripts (#1255) turns the opt-in on for one run, and
    // --no-store-scripts (#1268) turns it off for one run when the config has it on.
    ...(options.storeScripts !== undefined
      ? {
          storage: {
            ...config.storage,
            store_scripts: options.storeScripts,
          },
        }
      : {}),
    // Smart audits (#684): the command resolves signed-in → on / anon → off and
    // passes an explicit boolean; when unset, keep whatever config declared.
    smart_audits: options.smartAudits ?? config.smart_audits,
    // --no-ignore (#1262): the table is present and not applied for this run.
    ...(options.noIgnore ? { ignore: [] } : {}),
    // --rule-include/--rule-exclude (#1066): same merge the CLI command uses to
    // pre-validate --fail-on against excluded categories (resolveRulesConfig).
    // The rest of `[rules]`, such as `time_budget_ms` (#578), passes through.
    rules: {
      ...config.rules,
      ...resolveRulesConfig(config.rules, {
        enable: options.ruleInclude ?? [],
        // --wcag-level / [rules] wcag_level (repo#3093): a11y rules beyond the target level.
        disable: [
          ...(options.ruleExclude ?? []),
          ...wcagRuleDisables(options.wcagLevel ?? config.rules.wcag_level),
        ],
      }),
    },
    crawler: {
      ...config.crawler,
      // Same clamp as the commands, through the same helper so the five cannot
      // drift (#1909). Callers that reach the controller directly — the MCP
      // audit tool, programmatic use — get the cap applied here; they see it in
      // the report's `scanScope` rather than on stderr.
      max_pages: resolvePageLimit(options.maxPages ?? config.crawler.max_pages)
        .effective,
      ...(typeof options.maxDepth === "number"
        ? { max_depth: Math.max(1, Math.floor(options.maxDepth)) }
        : {}),
      ...(typeof options.crawlerTimeoutMs === "number"
        ? { timeout_ms: Math.max(1000, Math.floor(options.crawlerTimeoutMs)) }
        : {}),
      // CLI --concurrency / --per-host override [crawler] knobs (#1068);
      // validated positive in the command layer, floored here belt-and-suspenders.
      ...(typeof options.concurrency === "number"
        ? { concurrency: Math.max(1, Math.floor(options.concurrency)) }
        : {}),
      ...(typeof options.perHostConcurrency === "number"
        ? {
            per_host_concurrency: Math.max(
              1,
              Math.floor(options.perHostConcurrency)
            ),
          }
        : {}),
      // CLI --header values override matching [crawler] headers from TOML (#494),
      // whatever the casing of either name (#3346).
      ...(options.headers && Object.keys(options.headers).length > 0
        ? {
            headers: mergeHeaderRecords(
              config.crawler.headers,
              options.headers
            ),
          }
        : {}),
      // --bypass-cache turns [crawler] no_cache on for this run (#2032).
      ...(options.bypassCache ? { no_cache: true } : {}),
      // --header-host adds to [crawler] header_hosts (#732).
      ...(options.headerHosts && options.headerHosts.length > 0
        ? {
            header_hosts: [
              ...config.crawler.header_hosts,
              ...options.headerHosts,
            ],
          }
        : {}),
      // --disable-discovery-probes[=false] overrides [crawler]
      // disable_discovery_probes (#409), in both directions.
      ...(typeof options.disableDiscoveryProbes === "boolean"
        ? { disable_discovery_probes: options.disableDiscoveryProbes }
        : {}),
      // --discovery-probe-path replaces [crawler] discovery_probe_paths (#1655).
      ...(options.discoveryProbePaths && options.discoveryProbePaths.length > 0
        ? { discovery_probe_paths: options.discoveryProbePaths }
        : {}),
    },
    // --offline promises no network beyond the audited site itself, so
    // external-link probing (fetches to third-party URLs) is disabled too.
    // A targeted run keeps both link checks (#1778): the link rules judge the links on the listed
    // pages, and the crawl stored no other page, so only those links are status-checked.
    external_links: options.offline
      ? { ...nextExternalLinks, enabled: false }
      : nextExternalLinks,
    // repo#2729: the internal link probe only requests the audited site, so
    // --offline keeps it; --no-internal-links turns it off.
    ...(options.internalLinksEnabled === false
      ? { internal_links: { ...config.internal_links, enabled: false } }
      : {}),
    // #2307: --no-classifier turns the page classifier off; absent keeps the config's choice.
    ...(options.classifierEnabled === false
      ? { classifier: { ...config.classifier, enabled: false } }
      : {}),
    // --offline forces cloud off regardless of config/flags: no prefetch, no
    // bulk dead-link checks, no browser rendering (resolveDocumentFetcher
    // checks cloud.enabled first).
    cloud: options.offline
      ? { ...config.cloud, enabled: false }
      : {
          ...config.cloud,
          ...(options.cloudRendering
            ? { rendering: options.cloudRendering }
            : {}),
        },
  };
}

const TLS_CERTIFICATE_RULE_ID = "security/tls-certificate";

/**
 * The certificate problem behind a TLS failure of the start URL, from one handshake (3 s at most, and not
 * past the budget): the same probe and sentences the crawl uses for a failed page. Undefined when the
 * handshake finds no certificate problem or cannot look (a plain-HTTP port, a protocol the runtime refuses).
 */
async function startUrlTlsCause(
  url: string,
  config: Config,
  stopAt: number | undefined
): Promise<string | undefined> {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return undefined;
  }
  if (target.protocol !== "https:") return undefined;
  const hostname = target.hostname.replace(/^\[(.*)\]$/, "$1");
  const timeoutMs = Math.min(
    3_000,
    stopAt === undefined ? 3_000 : Math.max(0, stopAt - Date.now())
  );
  if (timeoutMs <= 0) return undefined;
  try {
    const probe = createTlsProbe({
      allowPrivateNetwork: true,
      proxyResolvesNames: config.crawler.tls_proxy_resolves_names === true,
    });
    return tlsFailureCause(
      await probe({
        hostname,
        port: target.port ? Number(target.port) : 443,
        timeoutMs,
      }),
      hostname,
      new Date()
    );
  } catch {
    return undefined;
  }
}
