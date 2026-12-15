// Main crawler implementation
// Decoupled from AuditContext, uses storage layer and emits events

import type {
  AuditFailureCategory,
  AuditFailureDetail,
  AuditFailureSource,
  DiscoveryProbe,
  FrontierSource,
  LinkData,
  SitemapData,
  SeedTwinFallback,
  WafBlockedSummary,
} from "@squirrelscan/core-contracts";
import type {
  RenderedRequestSink,
  RenderRuntimeSink,
  WellKnownProbe,
} from "@squirrelscan/core-contracts";

import {
  addWafBlockedPage,
  addWafSuspectPage,
  isCacheHitReason,
  wafBlockedPage,
  type WafSuspectSummary,
} from "@squirrelscan/core-contracts";
import { auditFailureDetail } from "@squirrelscan/core-contracts/failure-reason";
import {
  COVERAGE_PAGE_LIMITS,
  MAX_TARGET_URLS,
  REPORT_LIMITS,
} from "@squirrelscan/core-contracts/limits";
import {
  MAX_UNDECODABLE_FETCHES,
  RATE_LIMITED_FRONTIER_REASON_PREFIX,
  WELL_KNOWN_PATHS,
  isPermanentStorageError,
} from "@squirrelscan/core-contracts/storage";
import { LLMS_TXT_PATHS } from "@squirrelscan/core-contracts/storage";
import {
  parseDocument,
  parsePage,
  type PageClassifierHook,
  type ParsedPageCache,
} from "@squirrelscan/parser";
import {
  extractCrawlableUrls,
  mergeServerOnlyScripts,
} from "@squirrelscan/parser/extractors";
import { decodedPageBytes } from "@squirrelscan/utils/bytes";
import { findClientRedirects } from "@squirrelscan/utils/client-redirects";
import { isCloudflareEmailProtectionUrl } from "@squirrelscan/utils/cloudflare-email";
import {
  createHeaderScope,
  customUserAgent,
  headerScopeBase,
  mergeHeaderRecords,
  type HeaderScope,
} from "@squirrelscan/utils/headers";
import { ownSiteHostMatcher } from "@squirrelscan/utils/own-site";
import {
  egressGuardedSend,
  memoizeResolveHost,
  ownHostsPinned,
  refusedWithoutLookup,
  resolveHostAddresses,
  type EgressPolicy,
} from "@squirrelscan/utils/public-egress";
import {
  DEFAULT_MAX_DOCUMENT_BODY_BYTES,
  fetchUndecoded,
  readBodyCapped,
} from "@squirrelscan/utils/response-body";
import {
  isHttpOrHttpsUrl,
  safeRedirectFetch,
} from "@squirrelscan/utils/safe-fetch";
import { getHostname, urlHostKey } from "@squirrelscan/utils/url";
import {
  classifyWafResponse,
  detectSoftChallengeEntry,
  WAF_BLOCK_STATUS_CODES,
  type WafBlockResult,
} from "@squirrelscan/utils/waf";
import { Effect, Stream, PubSub, Duration, Deferred, Either } from "effect";

import type { PhaseBudget, ProbeGate } from "../deadline";
import type { RobotsEvaluator } from "../robots";
import type {
  CacheHitReason,
  CacheHitsByReason,
  CrawlStorage,
  CrawlStats,
  PageRecord,
  FrontierRecord,
  StorageError,
  ResponseHeaders,
  SecurityHeaders,
} from "../storage/types";
import type { CrawlDecision } from "../types";
import type {
  Crawler,
  CrawlerConfig,
  CrawlerEvent,
  CrawlerPageUnchangedEvent,
  HostConcurrencyLimit,
  HostScheduler,
  HostState,
} from "./types";

import { probeAgentAccess } from "../agent-access";
import { StorageCacheStore, type CacheStore } from "../cache-store";
import {
  budgetRemainingMs,
  createPhaseBudget,
  withRequestDeadline,
} from "../deadline";
import {
  crawlErrorToFailureDetail,
  CrawlError,
  fetchPageWithRetry,
  type CrawlFetcher,
  type FetchOptions,
  type RateLimitControl,
} from "../fetcher";
import {
  isInScope,
  isOffSiteFinalUrl,
  normalizeUrl,
  resolveSeedRedirect,
  seedTwinUrl,
} from "../frontier";
import { createHostBackoff, type HostBackoffRegistry } from "../host-backoff";
import {
  buildConditionalHeaders,
  extractChangeDetection,
  hasContentChanged,
  isNotModifiedResponse,
  type FreshReason,
} from "../incremental";
import { fetchLlmsTxt } from "../llms";
import { probeMarkdownResponse } from "../markdown";
import {
  createPatternStats,
  getPatternStats,
  markPatternCrawled,
  markPatternQueued,
  clearPatternStats,
  type PatternStats,
} from "../pattern";
import { getPathPrefix } from "../prefix";
import {
  calculatePriorityWithPath,
  calculatePriorityWithBreadth,
  calculatePriorityWithSurface,
  RECENTLY_REMOVED_PENALTY,
} from "../priority";
import { isRedirectSourcePage } from "../redirect-row";
import { RefusalLog } from "../refusals";
import { fetchRobotsEvaluator as fetchRobots } from "../robots";
import { fetchRslLicensing } from "../rsl";
import {
  computeSitemapUrlCap,
  classifySitemapReadState,
  discoverSitemaps,
  selectSitemapUrls,
  SITEMAP_WALK_TOTAL_MS,
  sitemapWalkWindowMs,
} from "../sitemaps";
import { createTestStorage } from "../storage";
import { memoizeTlsProbe, withTlsCause } from "../tls-cause";
import { notRequestedProbe, probeConfiguredPage } from "../well-known";
import { notApprovedProbe, probeWellKnown } from "../well-known";
import {
  pageHeadersFromResponse,
  revalidatedPage,
  securityHeadersFromResponse,
} from "./revalidated-page";
import { sitemapGateFromFrontier } from "./sitemap-gate";
import { DEFAULT_CRAWLER_CONFIG, CrawlerError } from "./types";

const PATTERN_SAMPLE_LIMIT = 1;

/** Whether a validated start URL names a path below the origin root. */
function hasDeepPath(url: string): boolean {
  try {
    const { pathname } = new URL(url);
    return pathname !== "" && pathname !== "/";
  } catch {
    // The crawler currently receives validated HTTP(S) URLs, but a malformed
    // integration value must not abort crawl setup while deciding seed order.
    return false;
  }
}

/**
 * Which fetch a root failure came from (#1822). The frontier's own `seed`
 * source is the audited entry URL; everything else reaching a zero-page crawl
 * came from sitemap discovery, so it is reported as the weaker `sitemap`
 * source and only used when the seed itself recorded nothing.
 */
function failureSourceFor(source: FrontierSource): AuditFailureSource {
  return source === "seed" ? "entry" : "sitemap";
}

/**
 * The relaxed deadline the entry URL gets on its second try (#1699): twice the
 * crawl's per-request timeout. Two, not more, because it sits inside the same
 * crawl-phase budget as everything else; a deadline that let one page eat the
 * phase would trade a zero-page audit for a wedged one.
 */
export function entryRetryTimeoutMs(timeoutMs: number): number {
  return Math.max(1, timeoutMs) * 2;
}

interface EntryRetry {
  /** Deadline for the second attempt. */
  timeoutMs: number;
  /** Warning text naming the first attempt's failure and the second's deadline. */
  message: string;
}

/**
 * Whether a failed fetch of `entry` earns the one plain-fetch retry (#1699),
 * and with what deadline. Only the seed, and only a failure that a longer wait
 * could change: a timeout, or a transport failure from a document fetcher —
 * that path gets a single attempt (see fetchPageWithRetry) where the standard
 * one already retries. A refusal (403/429), a TLS failure (which has its own
 * fallback) or a parse error is an answer, not a slow one.
 *
 * `watchdogRemainingMs` is what the per-URL watchdog has left for this entry:
 * the retry is one deadline inside that window, never a reason to blow it —
 * a watchdog interrupt would record "watchdog timeout" and lose the reason
 * this retry exists to produce.
 */
function entryRetryFor(
  entry: { source: FrontierSource },
  error: CrawlError,
  config: { timeoutMs: number; documentFetcher?: unknown },
  watchdogRemainingMs: number
): EntryRetry | undefined {
  if (entry.source !== "seed") return undefined;
  const slow =
    error.type === "timeout" ||
    // A transport failure with no status: the origin never answered. One that
    // carries a status (a 5xx) did answer, and a longer wait changes nothing.
    (error.type === "network" &&
      error.status === undefined &&
      config.documentFetcher !== undefined);
  if (!slow) return undefined;
  const timeoutMs = entryRetryTimeoutMs(config.timeoutMs);
  // A second's slack for the failure bookkeeping after the deadline fires.
  if (watchdogRemainingMs < timeoutMs + 1_000) return undefined;
  return {
    timeoutMs,
    message:
      `the entry page ${error.url} failed on its first fetch (${error.message}); ` +
      `nothing has been stored yet, so retrying it once with a plain fetch and a ${timeoutMs}ms deadline`,
  };
}

/**
 * The error a zero-page crawl reports when the entry retry failed too. A
 * second timeout is summarised from the two DEADLINES, numbers first, so both
 * survive the reason line's 120-character detail cap (core-contracts
 * MAX_DETAIL_LENGTH) whatever the first attempt's message or fetcher id was;
 * any other class (DNS, a refusal) is the newer, more specific answer and
 * stands on its own.
 */
function entryRetryFailure(
  second: CrawlError,
  attempt: { timeoutMs: number; fetcherId?: string; retryTimeoutMs: number }
): CrawlError {
  if (second.type !== "timeout") return second;
  const via = attempt.fetcherId ? ` via ${attempt.fetcherId}` : "";
  return CrawlError.timeout(
    second.url,
    `entry page failed at ${attempt.timeoutMs}ms${via}, then a ${attempt.retryTimeoutMs}ms plain retry timed out`
  );
}

interface ErrorPageFacts {
  status: number;
  finalUrl: string;
  redirectChain?: PageRecord["redirectChain"];
  contentType: string | null;
  loadTime: number;
  ttfb?: number;
  downloadTime?: number;
  fetcherId?: string;
  fallbackReason?: string;
}

/** A minimal page row for a URL that answered 4xx/5xx: no body, no parse, only the status. */
function buildErrorPageRecord(
  entry: {
    rawUrl: string;
    normalizedUrl: string;
    depth: number;
    parentUrl?: string;
  },
  facts: ErrorPageFacts
): PageRecord {
  return {
    url: entry.rawUrl,
    normalizedUrl: entry.normalizedUrl,
    finalUrl: facts.finalUrl,
    depth: entry.depth,
    parentUrl: entry.parentUrl,
    redirectChain: facts.redirectChain,
    status: facts.status,
    contentType: facts.contentType,
    sizeBytes: 0,
    loadTimeMs: facts.loadTime,
    ttfb: facts.ttfb,
    downloadTime: facts.downloadTime,
    fetchedAt: Date.now(),
    etag: null,
    lastModified: null,
    contentHash: "",
    html: null,
    parsedData: null,
    headers: {
      contentType: facts.contentType,
      contentEncoding: null,
      cacheControl: null,
      vary: null,
      etag: null,
      server: null,
      lastModified: null,
      link: null,
      serverTiming: null,
      age: null,
      xCache: null,
      cfCacheStatus: null,
      xVercelCache: null,
      altSvc: null,
      acceptRanges: null,
    },
    securityHeaders: {
      hsts: null,
      csp: null,
      xFrameOptions: null,
      xContentTypeOptions: null,
      referrerPolicy: null,
      permissionsPolicy: null,
      xRobotsTag: null,
    },
    fetcherId: facts.fetcherId,
    fallbackReason: facts.fallbackReason,
  };
}

/**
 * Host for a failure reason. `urlHostKey` answers the literal string "unknown"
 * for an unparseable URL, which would render as a hostname in the sentence
 * ("unknown returned 404"); drop it so the reason falls back to "the site".
 */
/** A 402 that carried payment terms charges crawlers; a bare one is a paused or unpaid account (#2474). */
function paymentCategoryOf(signal: string | undefined): AuditFailureCategory {
  return signal && signal !== "http-402" ? "pay_per_crawl" : "payment_required";
}

function failureHostOf(url: string): string | undefined {
  const host = urlHostKey(url);
  return host === "unknown" ? undefined : host;
}

/**
 * The cause of a page the local store refused, short enough for the reason
 * detail's 120 characters (#403). A StorageError's message carries the
 * operation and, when the store is locked, a whole sentence of advice; this
 * keeps only what names the cause.
 */
function storageFailureSummary(error: StorageError): string {
  if (
    /database is locked|database table is locked|sqlite_busy|busy \(locked\)/i.test(
      error.message
    )
  ) {
    return "it was locked by another squirrel process";
  }
  return error.cause instanceof Error ? error.cause.message : error.message;
}

/**
 * Keep the most explanatory root failure (#1822): the first one recorded wins,
 * except that a failure on the audited entry URL always displaces one picked up
 * from a sitemap URL. Order matters because sitemap URLs and the seed are both
 * enqueued at depth 0 and can be processed in either order.
 */
function preferRootFailure(
  current: AuditFailureDetail | undefined,
  incoming: AuditFailureDetail | undefined
): AuditFailureDetail | undefined {
  if (!incoming) return current;
  if (!current) return incoming;
  if (current.source !== "entry" && incoming.source === "entry")
    return incoming;
  return current;
}

// Hard cap on robots.txt Crawl-delay when respectRobots is true (#790).
// WP Engine/Yoast sites commonly ship "Crawl-delay: 10", which stretched a
// 25-page quick audit past 4 minutes of pure sleep.
const MAX_ROBOTS_CRAWL_DELAY_MS = 2000;
/** Request headers a no-cache crawl adds to every page fetch (#2032). */
export const NO_CACHE_HEADERS: Readonly<Record<string, string>> = {
  "Cache-Control": "no-cache",
  Pragma: "no-cache",
};

// Max crawl-time ParsedPage retentions (#267 cache, #858 cap). Pinned to the
// quick-coverage page limit so quick audits keep the full fast path; beyond it
// the audit re-parses (~12.5ms/page) instead of holding every DOM in memory
// for the remainder of the crawl.
const PARSED_PAGE_CACHE_MAX_PAGES = COVERAGE_PAGE_LIMITS.quick;

// ---- Crawl preamble budget (squirrelscan/repo#1733) ----
//
// The root probes before the first page — seed redirect resolution, robots.txt,
// and the llms / markdown / well-known / agent-access / RSL sweep — run as
// sequential stages, each with its own 15-30s request deadline. Individually
// bounded, their SUM is not: an origin that answers 200 on every root path and
// then stalls the body burned 150.3s across 28 requests before page 1, which is
// the entire 120s crawl phase a quick cloud audit gets, on a site that crawls
// perfectly well once the preamble is past.
//
// One budget spans those stages. Each request takes min(its own deadline, what
// the budget has left); once it is spent the rest are skipped. A skipped
// well-known or agent-access probe stores the "unreachable" shape with the
// budget reason; llms, markdown and RSL store no row (#409). Either way every
// consumer keeps a reason to report, and it is "not checked", never missing.
//
// What this budget deliberately does NOT cover is sitemap discovery, which runs
// after it on a progress window of its own (see SITEMAP_WALK_WINDOW_MS). The
// asymmetry is the whole design: cutting the AX probes short costs metadata,
// and their rules already degrade to unknown, whereas cutting the sitemap walk
// short costs PAGES — a site with many legitimate sitemaps is slow without being
// stalled, and truncating it would silently shrink the crawl.
const PREAMBLE_TOTAL_BUDGET_MS = 45_000;
// ...and no more than this many full request timeouts, so a config asking for
// snappy requests gets a proportionally snappy preamble. Mirrors
// REDIRECT_BUDGET_HOPS in detectRedirects, which bounds a chain the same way.
const PREAMBLE_BUDGET_REQUESTS = 3;

/**
 * Re-run (or drop) the page classifier over a cached page's STORED html, so a page that is stale
 * only because the classifier changed needs no fetch (squirrelscan/repo#3369). Returns the page
 * with fresh `parsedData`, or null when there is no body to read (the caller then fetches).
 * `classify` undefined strips the labels: the parse runs without a classifier, so classification,
 * stamp and classifier-placed link sections all go.
 */
export function reclassifyCachedPage(
  page: PageRecord,
  classify: PageClassifierHook | undefined
): PageRecord | null {
  if (!page.html || !page.parsedData) return null;
  try {
    const { document: _doc, ...serializable } = parsePage(
      page.html,
      page.finalUrl,
      { classify }
    );
    return { ...page, parsedData: JSON.stringify(serializable) };
  } catch {
    return null;
  }
}

/** The preamble's wall-clock allowance, cut to the discovery deadline when one is set (#1271). */
export function discoveryBudgetMs(
  timeoutMs: number,
  discoveryDeadlineAt?: number,
  now: number = Date.now()
): number {
  const base = preambleBudgetMs(timeoutMs);
  return discoveryDeadlineAt === undefined
    ? base
    : Math.max(1, Math.min(base, discoveryDeadlineAt - now));
}

/**
 * Whether a cached page was parsed by a different classifier than the one running now (pub#841).
 * The classification is stored inside the page's parsed data, so a page reused from the cache keeps
 * the label of the classifier that first read it; a new model or a change to the labelling rules
 * would never reach an unchanged page. The stamp is the parsed data's FIRST key,
 * `classifierVersion` (see `parsePage`), written whenever a classifier ran, even if it answered
 * nothing, and read as a prefix, so a property of the same name nested in the page's own data
 * (JSON-LD) cannot be mistaken for it. A page with no parsed data (a non-HTML or error page) has
 * nothing to relabel. `want` is the running classifier's version. With the classifier off (`want`
 * undefined) a stamped page is stale, and so is an unstamped page that still carries a top-level
 * `classification` (one parsed before stamps existed), so a `--no-classifier` run never hands rules
 * a label it did not ask for; toggling the classifier re-fetches pages each time (accepted). The first
 * run after an upgrade re-fetches every unstamped page once, unconditionally.
 */
export function cachedClassificationIsStale(
  parsedData: string | null | undefined,
  want: string | undefined
): boolean {
  if (!parsedData) return false;
  const have = /^\{"classifierVersion":"([^"]*)"/.exec(parsedData)?.[1];
  if (want !== undefined) return have !== want;
  if (have !== undefined) return true;
  // Classifier off, page unstamped: stale only if it carries a top-level label. A cheap pre-check
  // keeps the JSON parse to pages that mention the key at all.
  if (!parsedData.includes('"classification"')) return false;
  try {
    return (
      (JSON.parse(parsedData) as { classification?: unknown }).classification !=
      null
    );
  } catch {
    return false;
  }
}

/** The preamble's wall-clock allowance for a given per-request timeout. */
export function preambleBudgetMs(timeoutMs: number): number {
  return Math.min(
    PREAMBLE_TOTAL_BUDGET_MS,
    Math.max(1, timeoutMs) * PREAMBLE_BUDGET_REQUESTS
  );
}

/**
 * Per-URL watchdog ceiling. Hoisted out of the crawl loop (#1829) because
 * rate-limit backoff has to size its waits against the same number: a wait that
 * outlives the watchdog is reported as a wedged fetch instead of as throttling,
 * which is both wrong and unactionable.
 */
export function urlWatchdogMs(timeoutMs: number): number {
  return Math.max(120_000, timeoutMs * 6);
}

/**
 * Granularity of the crawl-wide backoff wait. Sleeping the whole window in one
 * go would keep a worker parked past a stop(); slicing it lets the loop notice.
 */
const HOST_BACKOFF_POLL_MS = 1_000;

const logger = {
  debug: (_message: string, ..._args: unknown[]) => {},
  warn: (_message: string, ..._args: unknown[]) => {},
};

// ============================================
// HOST SCHEDULER
// ============================================

function createHostScheduler(limitFor: HostConcurrencyLimit): HostScheduler {
  const hosts = new Map<string, HostState>();
  // Floor of 1 so a misconfigured (or fully throttled) limit still admits one
  // request instead of deadlocking every worker on this host.
  const limit = (host: string): number => Math.max(1, limitFor(host));
  const waiters = new Map<string, Array<Deferred.Deferred<void, never>>>();

  const getState = (host: string): HostState =>
    hosts.get(host) ?? { inFlight: 0, nextFetchAt: 0 };

  const setState = (host: string, state: HostState): void => {
    hosts.set(host, state);
  };

  const getWaiters = (host: string): Array<Deferred.Deferred<void, never>> => {
    let list = waiters.get(host);
    if (!list) {
      list = [];
      waiters.set(host, list);
    }
    return list;
  };

  const release = (host: string): Effect.Effect<void, never, never> =>
    Effect.gen(function* () {
      const hostWaiters = getWaiters(host);
      // Hand the slot on only while the host is still allowed that many in
      // flight. The ceiling shrinks under rate limiting (#1829), so a straight
      // transfer would keep `inFlight` pinned at the OLD limit for the life of
      // the crawl and the throttle would never actually take effect.
      if (hostWaiters.length > 0 && getState(host).inFlight <= limit(host)) {
        // Wake up next waiter (they get the slot)
        const nextWaiter = hostWaiters.shift()!;
        yield* Deferred.succeed(nextWaiter, undefined);
        // inFlight stays the same (slot transferred to waiter)
      } else {
        // No waiters - decrement inFlight
        const state = getState(host);
        setState(host, {
          ...state,
          inFlight: Math.max(0, state.inFlight - 1),
        });
      }
    });

  const acquire = (host: string): Effect.Effect<void, never, never> =>
    Effect.gen(function* () {
      const state = getState(host);
      if (state.inFlight < limit(host)) {
        // Slot available - acquire immediately
        setState(host, { ...state, inFlight: state.inFlight + 1 });
        return;
      }
      // No slot available - wait for notification. If this waiter is
      // interrupted (crawl abort/timeout) the slot must not leak: while
      // still queued, just dequeue ourselves; if release() already granted
      // us the slot, pass it on so inFlight doesn't stay pinned forever.
      const deferred = yield* Deferred.make<void, never>();
      const list = getWaiters(host);
      list.push(deferred);
      yield* Deferred.await(deferred).pipe(
        Effect.onInterrupt(() =>
          Effect.gen(function* () {
            const idx = list.indexOf(deferred);
            if (idx >= 0) {
              list.splice(idx, 1);
            } else {
              yield* release(host);
            }
          })
        )
      );
      // Slot acquired by release() notifying us
    });

  return {
    acquire,
    release,

    waitForDelay: (host: string, delayMs: number, notAfter?: number) =>
      Effect.gen(function* () {
        // delayMs <= 0 disables staggering (e.g. cloud render path) — pure concurrency limit.
        if (delayMs <= 0) return;
        // Reserve an independent start slot (#265): stagger request STARTS, not completions — atomic (no yield between read+reserve).
        const state = getState(host);
        const now = Date.now();
        const scheduledStart = Math.max(now, state.nextFetchAt);
        if (notAfter !== undefined && scheduledStart >= notAfter) {
          // Past the caller's deadline: wait it out, reserve nothing (#409).
          // The extra millisecond lands the caller past it, not on it.
          yield* Effect.sleep(Duration.millis(Math.max(0, notAfter - now) + 1));
          return;
        }
        setState(host, { ...state, nextFetchAt: scheduledStart + delayMs });
        const waitMs = scheduledStart - now;
        if (waitMs > 0) {
          yield* Effect.sleep(Duration.millis(waitMs));
        }
      }),
  };
}

// ============================================
// CRAWLER FACTORY
// ============================================

export interface CreateCrawlerOptions {
  config?: Partial<CrawlerConfig>;
  storage?: CrawlStorage;
  // Opt-in: retains each crawl-time ParsedPage so a same-process audit skips re-parse (#267)
  parsedPageCache?: ParsedPageCache;
  /**
   * Opt-in: receives the XHR and fetch requests a rendered page issued, keyed by the page's normalized
   * URL, so endpoint discovery can use them (repo#4188). In memory only: nothing is stored.
   */
  renderedRequestSink?: RenderedRequestSink;
  /**
   * Opt-in: receives what the browser recorded while a rendered page ran (page errors, failed requests,
   * CSP violations), keyed by the page's normalized URL, for the page rules (#425). In memory only.
   */
  renderRuntimeSink?: RenderRuntimeSink;
  /**
   * Opt-in: run the page classifier on every parsed page (#2307). It fills `LinkData.section`
   * where the markup is silent and stores the page type on the parsed page. Absent = markup rules
   * only, exactly as before.
   */
  classify?: PageClassifierHook;
  // Opt-in: injectable fetch seam; defaults to the real fetchPageWithRetry (#315)
  fetcher?: CrawlFetcher;
  /**
   * Opt-in: injectable cache seam; defaults to {@link StorageCacheStore} over
   * `storage` (#1899).
   *
   * The default reads the previous crawl straight out of the same SQLite the
   * current crawl writes, which is why a CLI re-run is near free and a cloud
   * run is not: a cloud container starts with an empty database, so there is
   * nothing to revalidate against. A caller that HAS a previous crawl
   * elsewhere supplies a store that can reach it.
   *
   * Anything reached over a network belongs behind this seam rather than in the
   * crawl loop: the loop asks for one URL at a time, so an implementation that
   * fetches a body per lookup keeps residency at one page, and a lookup that
   * fails or returns `{ entry: null }` simply costs a normal fetch.
   */
  cacheStore?: CacheStore;
}

export function createCrawler(
  options: CreateCrawlerOptions = {}
): Effect.Effect<Crawler, StorageError, never> {
  const config: CrawlerConfig = {
    ...DEFAULT_CRAWLER_CONFIG,
    ...options.config,
  };

  // Recently-removed (404/410) URLs to de-prioritize (#1146). Values are already
  // normalized (they come from a prior crawl's normalized_url), so membership is
  // tested against enqueueUrl's `normalized`. Built once — the set is static.
  const recentlyRemovedSet = new Set(config.deprioritizedUrls ?? []);

  // Injected fetcher or the real retrying fetcher (#315).
  const fetchPage = options.fetcher ?? fetchPageWithRetry;

  return Effect.gen(function* () {
    // Initialize storage (in-memory for tests, or provided storage)
    const storage = options.storage ?? (yield* createTestStorage());

    // Create event pubsub
    const eventHub = yield* PubSub.unbounded<CrawlerEvent>();

    // State
    let currentCrawlId: string | null = null;
    let isPaused = false;
    let isRunning = false;
    // Completed by stop() to trigger the crawl loop's grace-then-interrupt hard
    // cap (#923). Overwritten with a fresh Deferred at the start of each
    // runCrawlLoop; null only before the first run. A stray stop() between runs
    // hits an orphaned Deferred whose stopGuard already resolved or lost its
    // race, so Deferred.succeed has no awaiter and is an inert no-op.
    let stopSignal: Deferred.Deferred<void, never> | null = null;
    /**
     * `stop()` was called since the run began, possibly before the crawl loop existed (during the
     * preamble: seed redirect resolution, robots.txt, sitemaps). Such a stop used to be lost when
     * the run then set `isRunning = true`, so a `--max-duration` budget spent in the preamble let
     * the crawl start and run to the per-URL watchdog (#1271). Cleared when a run begins.
     */
    let stopRequestedEarly = false;
    let robots: RobotsEvaluator | null = null;
    let baseUrl: string = "";
    // The custom headers go only to the audited origin (scheme, host and port,
    // after the seed's redirects) and the hosts the user named in `headerHosts`
    // (#959). A page on another scheme, port or host is still crawled, without
    // them. The origin is the base URL's, except that an https start URL whose
    // redirect lands on http: keeps its https origin (see headerScopeBase).
    // Rebuilt when the seed or the base URL changes.
    let headerSeed = "";
    let headerScope: HeaderScope | undefined;
    let headerScopeKey = "";
    const getHeaderScope = (): HeaderScope => {
      const key = `${headerSeed}\n${baseUrl}`;
      if (!headerScope || headerScopeKey !== key) {
        headerScope = createHeaderScope(
          headerScopeBase(headerSeed, baseUrl),
          config.headerHosts ?? []
        );
        headerScopeKey = key;
      }
      return headerScope;
    };
    const customHeadersFor = (
      url: string
    ): Record<string, string> | undefined =>
      config.headers && getHeaderScope()(url) ? config.headers : undefined;
    // repo#2830: the asset phase's own-site policy (#2764) for every request
    // the site can steer: a page's redirect hops, the root probes and theirs,
    // and the sitemaps robots.txt or an index names. The crawl's own hosts go
    // out as before and private networks stay allowed (a LAN or dev-server
    // audit); a hop anywhere else to a link-local or cloud metadata address is
    // refused, never sent, and the rest connect to the address they were
    // vetted on unless the transport pins. None when the user named such an
    // address as the site: the guard is for where the site sends the crawl.
    //
    // repo#3430: with `pinOwnHosts` (the CLI), the crawl's own hosts are vetted
    // and pinned the same way, every page fetch included: a site that controls
    // its DNS can point `www.` or a project domain at the metadata service, and
    // sending them by name would request it. One lookup per host per crawl, so
    // a rebinding answer later cannot move the connection either.
    const resolveOnce = memoizeResolveHost(
      config.resolveHost ?? resolveHostAddresses
    );
    const pinOwnHosts = ownHostsPinned(config);
    // #712: one cause handshake per origin, however many of its pages fail.
    const tlsProbe = config.tlsProbe
      ? memoizeTlsProbe(config.tlsProbe)
      : undefined;
    const egressFor = (base: string): EgressPolicy | undefined => {
      const baseHost = getHostname(base).toLowerCase();
      const policy: EgressPolicy = {
        allowPrivateNetwork: true,
        resolve: resolveOnce,
        pin: config.egressPinnedByTransport !== true,
      };
      // #819: an offline audit reaches the audited site and nothing else, on
      // the first hop and on every redirect after it.
      if (config.ownSiteOnly === true) {
        policy.allowHost = ownSiteHostMatcher({
          baseUrl: base,
          domains: config.allowedDomains,
        });
      }
      if (pinOwnHosts)
        return refusedWithoutLookup(base, policy) ? undefined : policy;
      // Otherwise the crawl's own hosts go out by name, unvetted: the audited
      // host on any port too, since its name is the user's and
      // `allowedDomains` alone (a hard allowlist) may not list it.
      policy.trustTarget = (url) => {
        if (url.hostname.toLowerCase() === baseHost) return true;
        try {
          return isInScope(url.href, {
            baseUrl: base,
            include: [],
            exclude: [],
            allowedDomains: config.allowedDomains,
          }).allowed;
        } catch {
          return false;
        }
      };
      return refusedWithoutLookup(base, policy) ? undefined : policy;
    };
    let crawlEgress: EgressPolicy | undefined;
    // In-memory mirror of getPageCount (rows in `pages`): seeded at
    // runCrawlLoop start (resume-safe), bumped per upsertPage — avoids a
    // hot-path COUNT(*) per enqueue/dispatch (#268).
    let pagesCommitted = 0;
    // Redirect rows stored this run: they are not pages and spend no slot, so they are not attempts the zero-success
    // breaker may count either (a sitemap of unslashed URLs that all redirect is a working crawl).
    let redirectRowsThisRun = 0;
    // URLs this run recorded as rate-limited instead of fetching (#1829). Counts
    // against maxPages alongside `pagesCommitted`: the budget is a number of
    // URLs the crawl will ATTEMPT, and once a host is exhausted every remaining
    // URL on it is recorded without a request. Without this the budget never
    // fills, so the whole frontier drains — a 100-page audit of a 1000-URL
    // sitemap reported "907 pages rate limited", which is both wasted work and
    // a wildly overstated loss.
    let pagesRateLimitedThisRun = 0;
    /**
     * Authoritative root failure for the current crawl (#1822).
     *
     * `updateStats` below is a read-modify-write and the worker pool runs
     * `concurrency` of them at once, so a worker holding a stale read would
     * write its own `current.rootFailure` back over a failure another worker
     * had just recorded (the storage layer's merge is a plain spread of the
     * full stats object, so `undefined` really does erase it). Keeping the
     * value here and writing THIS on every stats update means a stale read can
     * never lose it, and the entry-over-sitemap precedence holds regardless of
     * the order the workers interleave in. Seeded from storage on resume.
     */
    let rootFailure: AuditFailureDetail | undefined;
    /**
     * Pages a WAF or bot manager answered with a challenge or block page
     * (#1253). Held here for the same reason as `rootFailure`: `updateStats` is
     * a concurrent read-modify-write, and a list rebuilt from a stale read
     * would drop a blocked page another worker had just recorded.
     */
    let wafBlocked: WafBlockedSummary | undefined;
    /** Set when the crawl was re-seeded from the seed host's www/apex twin (#2257). */
    let seedTwin: SeedTwinFallback | undefined;
    /**
     * What the seed probe in `detectRedirects` saw when the seed host refused it with
     * a WAF classification (#2257). Reset per probe; read once by `start`.
     */
    let seedProbeBlock: { status: number; block: WafBlockResult } | undefined;
    /** Stored pages that look like a provider's refusal without its block marker (#1258). */
    let wafSuspect: WafSuspectSummary | undefined;
    /**
     * The seed's normalized URL. A sitemap that lists the homepage enqueues it
     * first, so the frontier entry for the seed keeps `source: "sitemap"` and
     * the source alone cannot say a blocked page was the audited one (#1253).
     */
    let seedNormalizedUrl: string | undefined;
    /**
     * The first page this run lost to something other than its fetch: the
     * local store refusing it, or processing throwing (#403). Written as the
     * root failure only when the crawl stored nothing and saw no fetch failure,
     * which is exactly when the audit would otherwise say only "No pages were
     * crawled" while every page had in fact been fetched.
     */
    let processFailure: AuditFailureDetail | undefined;

    // Breadth-first tracking
    const prefixStats = new Map<string, { crawled: number; queued: number }>();
    let pendingDepth1Count = 0;

    // Pattern tracking for surface mode
    const patternStats: PatternStats = createPatternStats();

    // Breadth-first helper: update stats after URL completion (fetched/failed/unchanged)
    const markPrefixCrawled = (url: string, depth: number) => {
      if (!config.breadthFirst) return;
      const prefix = getPathPrefix(url);
      const stats = prefixStats.get(prefix) ?? { crawled: 0, queued: 0 };
      prefixStats.set(prefix, {
        crawled: stats.crawled + 1,
        queued: Math.max(0, stats.queued - 1),
      });
      if (depth === 1) {
        pendingDepth1Count = Math.max(0, pendingDepth1Count - 1);
      }
    };

    // Breadth-first helper: update stats after failure (no crawled increment)
    const markPrefixFailed = (url: string, depth: number) => {
      if (!config.breadthFirst) return;
      const prefix = getPathPrefix(url);
      const stats = prefixStats.get(prefix) ?? { crawled: 0, queued: 0 };
      prefixStats.set(prefix, {
        ...stats,
        queued: Math.max(0, stats.queued - 1),
      });
      if (depth === 1) {
        pendingDepth1Count = Math.max(0, pendingDepth1Count - 1);
      }
    };

    // Emit event helper
    const emit = (event: CrawlerEvent) => PubSub.publish(eventHub, event);

    // Crawl-wide per-host rate-limit state (#1829). Owns the backoff window,
    // the reduced concurrency and the gradual recovery; the scheduler below
    // asks it for the current ceiling on every acquire.
    const hostBackoff: HostBackoffRegistry = createHostBackoff({
      perHostConcurrency: config.perHostConcurrency,
      maxPerHostConcurrency: config.maxPerHostConcurrency,
      maxBackoffMs: config.maxBackoffMs,
    });

    const hostConcurrencyLimit: HostConcurrencyLimit = (host) =>
      hostBackoff.concurrencyFor(host);

    // Host scheduler
    const hostScheduler = createHostScheduler(hostConcurrencyLimit);

    /**
     * Wait out a host's backoff window before dispatching to it.
     *
     * Deliberately called from the worker loop, OUTSIDE the per-URL watchdog:
     * a legitimate multi-minute wait must not be mistaken for a wedged fetch.
     * Re-reads the window each pass because another worker may extend it while
     * this one sleeps, and slices the sleep so stop() is still responsive.
     */
    const awaitHostBackoff = (
      url: string,
      options: { budgetMs?: number } = {}
    ): Effect.Effect<void, never, never> =>
      Effect.gen(function* () {
        const host = urlHostKey(url);
        const startedAt = Date.now();
        let announced = false;
        while (isRunning) {
          const waitMs = hostBackoff.waitMs(host);
          if (waitMs <= 0) return;
          // Bounded when the caller is inside the per-URL watchdog: waiting past
          // it turns honest throttling into a "watchdog timeout" that blames our
          // own deadline. Unbounded (pre-dispatch) the whole window is observed.
          if (
            options.budgetMs !== undefined &&
            Date.now() - startedAt >= options.budgetMs
          ) {
            return;
          }
          if (!announced) {
            announced = true;
            logger.debug(
              "host backoff",
              host,
              `waiting ${Math.round(waitMs / 1000)}s`
            );
          }
          yield* Effect.sleep(
            Duration.millis(Math.min(waitMs, HOST_BACKOFF_POLL_MS))
          );
        }
      });

    // The discovery probes' slots come from a scheduler of their own, sized by
    // `discoveryProbePerHost` when the caller set one: a cloud-rendered crawl
    // clamps the page limit to the plan's render concurrency (2 on free), and
    // plain-HTTP probes queued behind that would run in series (#409).
    const probeSlots = createHostScheduler(
      (host) =>
        config.discoveryProbePerHost?.concurrency ?? hostConcurrencyLimit(host)
    );

    /**
     * Discovery probes queue behind per-host limits like page fetches (#409).
     * They used to go out in one unthrottled burst of 20, so
     * `per_host_concurrency = 1` and `per_host_delay_ms`, the settings for
     * crawling a sensitive host politely, did nothing for the requests most
     * likely to trip its firewall. Start spacing goes through the shared page
     * scheduler, so the first page keeps its gap after the last probe.
     *
     * `per_host_delay_ms` only, not a robots.txt Crawl-delay: at the 2s cap,
     * 28 probes would outlast the preamble budget and turn the later ones into
     * "not checked" on every respect_robots audit of such a site.
     *
     * Queueing never outlasts the budget: a slot that would start past it is
     * not taken, so the probes still waiting skip at the deadline instead of
     * each sitting out its delay first. And the queue runs on its own fibers
     * (the probe modules are promise-based), which `stop` cannot reach, so
     * `interrupted` aborts them: nothing still queued goes out after the crawl
     * was stopped.
     */
    // The current crawl's refusal log, for the post-crawl configured-pages probe (#1655).
    let crawlRefusals: RefusalLog | undefined;

    const probeGate =
      (budget: PhaseBudget, interrupted: AbortSignal): ProbeGate =>
      (url, send) => {
        // Budget already spent: `send` records a skip without a request, so
        // there is nothing to throttle and no reason to queue for a slot.
        if (budgetRemainingMs(budget) <= 0) return send();
        const host = urlHostKey(url);
        const delayMs =
          config.discoveryProbePerHost?.delayMs ?? config.perHostDelayMs;
        return Effect.runPromise(
          Effect.acquireUseRelease(
            // Interruptible while queued, so a stop drains the queue at once;
            // acquire's own onInterrupt hands on a slot granted mid-interrupt.
            Effect.interruptible(probeSlots.acquire(host)),
            () =>
              Effect.gen(function* () {
                // Spent while queued: skip at once, without taking a start slot.
                if (budgetRemainingMs(budget) > 0) {
                  yield* hostScheduler.waitForDelay(
                    host,
                    hostBackoff.delayFor(host, delayMs),
                    budget.deadlineAt
                  );
                }
                return yield* Effect.promise(send);
              }),
            () => probeSlots.release(host)
          ),
          { signal: interrupted }
        );
      };

    // Shared cache seam (#147): same lookup logic runs local + cloud. Injectable
    // since #1899 so a caller whose previous crawl lives somewhere other than
    // this database can still revalidate against it.
    const cacheStore = options.cacheStore ?? new StorageCacheStore(storage);

    /**
     * A host on the crawl's own site that the base should have been pinned to,
     * or null when `candidateUrl` agrees with the base (squirrelscan/repo#1899).
     *
     * The base is decided by one probe of the seed before anything is fetched.
     * When that probe is refused — a WAF 403 carries no `Location`, so it is
     * indistinguishable from an apex that serves the site — the base stays on
     * the seed's host while the site lives on another. The seed page's own fetch
     * is the first evidence that contradicts it, and it arrives too late to move
     * the base: every root probe has already run against the wrong origin.
     *
     * A DIFFERENT SITE is not this. That is the #1418 case, refused deliberately
     * by `resolveSeedRedirect` and already logged where it happens; repeating it
     * here would turn a security decision into a bug report.
     */
    const sameSiteHostOtherThanBase = (candidateUrl: string): string | null => {
      let host: string;
      let baseHost: string;
      try {
        host = new URL(candidateUrl).host.toLowerCase();
        baseHost = new URL(baseUrl).host.toLowerCase();
      } catch {
        return null;
      }
      if (!host || host === baseHost) return null;
      if (isOffSiteFinalUrl(baseUrl, candidateUrl)) return null;
      return host;
    };

    /**
     * Once per crawl. Three sources of evidence feed this, in descending
     * strength, and a seed can be re-processed; reporting each would turn one
     * finding into a stream of them and make the count meaningless.
     */
    let seedBaseMismatchReported = false;

    const reportSeedBaseMismatch = (
      host: string,
      evidence: string
    ): Effect.Effect<void, never, never> =>
      Effect.gen(function* () {
        if (seedBaseMismatchReported) return;
        seedBaseMismatchReported = true;
        // States what was OBSERVED and offers the cause as a possibility. A
        // mis-pinned base is the likeliest explanation and the one worth acting
        // on, but an apex can serve content and canonicalize elsewhere without
        // ever redirecting, and this cannot tell those apart from here.
        const message =
          `the crawl is based on ${new URL(baseUrl).host} but the seed page ${evidence} ` +
          `${host}. The base is pinned from a probe made before any page was fetched, so if ` +
          `that probe could not see a redirect, this audit describes the wrong host of the two`;
        logger.warn("seed base mismatch", message);
        yield* emit({
          type: "warning",
          code: "seed-base-mismatch",
          message,
          timestamp: Date.now(),
        });
      });

    // ----------------------------------------
    // URL Normalization and Scope
    // ----------------------------------------

    const normalizeAndCheckScope = (
      rawUrl: string
    ): { normalized: string | null; decision: CrawlDecision } => {
      const normalized = normalizeUrl(rawUrl, {
        baseUrl,
        allowQueryParams: config.allowQueryParams,
        dropQueryPrefixes: config.dropQueryPrefixes,
      });

      if (!normalized) {
        return {
          normalized: null,
          decision: { allowed: false, reason: "invalid_url" },
        };
      }

      const decision = isInScope(normalized, {
        baseUrl,
        include: config.include,
        exclude: config.exclude,
        allowedDomains: config.allowedDomains,
      });

      return { normalized, decision };
    };

    /**
     * The URL a fetch landed on when that is a different page from the one asked for
     * (the frontier's own normalization, so `/a` and `/a/` or a stripped tracking
     * parameter are not a redirect), else null.
     */
    /** A redirect row's status: its first HTTP hop's 3xx, else 302 (a client-side hop has no status of its own). */
    const redirectRowStatus = (chain: PageRecord["redirectChain"]): number => {
      const first = chain?.hops[0];
      return first &&
        first.type === "http" &&
        first.statusCode >= 300 &&
        first.statusCode < 400
        ? first.statusCode
        : 302;
    };

    const redirectTargetOf = (
      requested: string,
      landed: string | undefined,
      chain?: PageRecord["redirectChain"]
    ): string | null => {
      if (!landed) return null;
      // ONE rule with the engine's marker predicate: a redirect that ended in an error or looped is not a
      // redirect row. It stays an ordinary row (the error the fetch answered), so a link to it is still a
      // broken link and the chain still reaches the redirect rules as before (#1762).
      if (chain && (chain.endsInError || chain.isLoop)) return null;
      const { normalized, decision } = normalizeAndCheckScope(landed);
      // A destination the crawl would not visit (excluded, outside `include`, another site) would leave the
      // redirect source stored as a redirect with no page behind it: keep the old behaviour, a page.
      if (normalized === null || !decision.allowed) return null;
      return normalized !== requested ? landed : null;
    };

    // An absolute include that allowedDomains refused is almost certainly a
    // config the user expected to work, so say so once per include and host.
    const vetoWarned = new Set<string>();
    const warnIncludeVetoed = (include: string, host: string) =>
      Effect.gen(function* () {
        const key = `${include}\n${host}`;
        if (vetoWarned.has(key)) return;
        vetoWarned.add(key);
        const message =
          `include "${include}" matches ${host}, which allowedDomains does not list, so it was ` +
          `not crawled. allowedDomains (the project \`domains\` setting) is a hard allowlist: add ` +
          `${host} to it, or remove it to let the include reach that host`;
        logger.warn("include vetoed by allowedDomains", message);
        yield* emit({
          type: "warning",
          code: "include-vetoed-by-allowed-domains",
          message,
          timestamp: Date.now(),
        });
      });

    // A targeted run (#1777) fetches exactly `config.targetUrls`: read at call time, since a resumed crawl
    // merges its stored config in after the crawler is built.
    const isTargetedRun = (): boolean => (config.targetUrls?.length ?? 0) > 0;

    // ----------------------------------------
    // Enqueue URL
    // ----------------------------------------

    const enqueueUrl = (
      crawlId: string,
      discoveredUrl: string,
      depth: number,
      parentUrl: string | undefined,
      source: "seed" | "sitemap" | "discovered" | "carried",
      sitemapPriority?: number,
      linkCountCache?: Map<string, number>,
      replaceSitemapCopy = false
    ): Effect.Effect<void, StorageError, never> =>
      Effect.gen(function* () {
        const { normalized, decision } = normalizeAndCheckScope(discoveredUrl);

        if (!normalized) return;
        // The URL a page is stored and audited under is absolute (#1274): a
        // relative or scheme-less one is resolved against the crawl's base, as
        // `normalizeUrl` just did, so the rules never see a path as a page URL.
        const rawUrl = new URL(discoveredUrl, baseUrl).toString();
        if (source === "seed") seedNormalizedUrl = normalized;

        // Cloudflare's email-protection link is an email address, never a page (pub#811,
        // pub#838), whichever source names it: a sitemap, a carried finding, or a link from a
        // page parsed before the parser left them out. A seed is the user's own choice.
        if (source !== "seed" && isCloudflareEmailProtectionUrl(normalized))
          return;

        // Depth ceiling (#318): never enqueue past maxDepth. Unset = unlimited (no-op).
        if (config.maxDepth != null && depth > config.maxDepth) return;

        // Check if already in frontier. Existence only: this runs once per
        // discovered link, so it must not read or materialise the whole row.
        const alreadyQueued = yield* storage.hasFrontierEntry(
          crawlId,
          normalized
        );
        if (alreadyQueued) {
          // #2127: a sitemap that lists the start URL enqueued it first, as a plain sitemap
          // entry. The seed is the user's own choice and must keep its source bonus, or a
          // sitemap larger than maxPages crowds it out of the budget. Only a still-pending
          // sitemap copy is replaced, and only for the URL the user typed (a redirect
          // destination keeps the root-start order, #1405); anything fetched or already a
          // seed is left alone.
          if (source !== "seed" || !replaceSitemapCopy) return;
          const existing = yield* storage.getFrontierEntry(crawlId, normalized);
          if (
            !existing ||
            existing.source === "seed" ||
            existing.status !== "pending"
          )
            return;
        }

        // Oversize URLs (#1229): the publish schema caps pages[].url et al at
        // REPORT_LIMITS.maxUrlLength STRICT (no clamp — they're join keys the
        // smart-audits merge matches verbatim). Skip here rather than truncate
        // — a truncated URL is a different resource — so a crawled >2048-char
        // URL never reaches the report and 400s the whole publish. Recorded as
        // a skipped frontier entry like the scope/robots decisions below, so
        // it's diagnosable.
        if (normalized.length > REPORT_LIMITS.maxUrlLength) {
          logger.debug("url skipped (too long)", `${normalized.length} chars`);
          yield* storage.upsertFrontier(crawlId, {
            normalizedUrl: normalized,
            rawUrl,
            depth,
            parentUrl,
            priority: 0,
            status: "skipped",
            source,
            enqueuedAt: Date.now(),
            retryCount: 0,
            reason: "url_too_long",
          });
          return;
        }

        // Check scope
        if (!decision.allowed) {
          if (decision.vetoedInclude) {
            yield* warnIncludeVetoed(
              decision.vetoedInclude,
              new URL(normalized).host
            );
          }
          logger.debug(
            "url skipped (scope)",
            `${normalized}, ${decision.reason}`
          );
          yield* storage.upsertFrontier(crawlId, {
            normalizedUrl: normalized,
            rawUrl,
            depth,
            parentUrl,
            priority: 0,
            status: "skipped",
            source,
            enqueuedAt: Date.now(),
            retryCount: 0,
            reason: decision.reason,
          });
          return;
        }

        // Check robots
        if (config.respectRobots && robots && !robots.isAllowed(normalized)) {
          logger.debug("url skipped (robots)", normalized);
          // #1822: a disallowed SEED is the whole audit, not one skipped URL —
          // the crawl then ends with zero pages and no fetch ever failed, so
          // this is the only place the cause is knowable.
          if (source === "seed") {
            yield* updateStats(crawlId, {
              rootFailure: auditFailureDetail({
                code: "robots",
                host: failureHostOf(normalized),
                source: "entry",
              }),
            });
          }
          yield* storage.upsertFrontier(crawlId, {
            normalizedUrl: normalized,
            rawUrl,
            depth,
            parentUrl,
            priority: 0,
            status: "skipped",
            source,
            enqueuedAt: Date.now(),
            retryCount: 0,
            reason: "robots_disallowed",
          });
          return;
        }

        // NOTE (#1510): `/about` and `/about/` are deliberately NOT collapsed
        // into one frontier entry. They are different request targets, and which
        // of them redirects is exactly what the audit is trying to find out — a
        // first-seen dedupe would answer it by discovery order, reporting the
        // redirect on a site that happens to link the redirecting form first and
        // staying silent on the same site if the links appear the other way
        // round. Under-reporting a redirect is worse than crawling one extra
        // page, and this only ever costs a page on a site that already links
        // both forms of the same path.

        // Check max pages (in-memory; the dispatch loop is the authoritative cap)
        if (pagesCommitted >= config.maxPages) {
          return;
        }

        // Calculate priority (use cache if available to eliminate N+1 queries)
        const incomingLinkCount = linkCountCache
          ? (linkCountCache.get(normalized) ?? 0)
          : yield* storage.getIncomingLinkCount(crawlId, normalized);

        // Get prefix stats for breadth-first mode
        const prefix = getPathPrefix(normalized);
        const stats = prefixStats.get(prefix) ?? { crawled: 0, queued: 0 };

        // Calculate priority based on coverage mode
        let priority: number;
        const priorityFactors = {
          depth,
          sitemapPriority,
          incomingLinkCount,
          source,
        };
        const breadthFactors = {
          prefixCrawledCount: stats.crawled,
          totalPrefixes: Math.max(prefixStats.size, 1),
          maxPages: config.maxPages,
          depth,
          pendingDepth1Count,
          maxPrefixBudgetRatio: config.maxPrefixBudgetRatio,
        };

        if (source === "carried") {
          // Carried-finding seeds (#1146): use the path-only score so the source
          // bonus stands — never the breadth/pattern penalties, which would sink
          // many carried pages sharing one prefix (e.g. /blog/*) below discovery
          // and defeat the re-check. They're already budget-capped upstream.
          priority = calculatePriorityWithPath(priorityFactors, normalized);
        } else if (
          (config.coverageMode === "surface" && config.breadthFirst) ||
          config.coverageMode === "quick"
        ) {
          // Surface + quick mode: add pattern penalty for already-sampled patterns
          const patternEntry = getPatternStats(patternStats, normalized);
          priority = calculatePriorityWithSurface(
            priorityFactors,
            normalized,
            breadthFactors,
            {
              patternCrawledCount: patternEntry?.crawledCount ?? 0,
              patternSampleLimit: PATTERN_SAMPLE_LIMIT,
            }
          );
          markPatternQueued(patternStats, normalized);
        } else if (config.breadthFirst) {
          priority = calculatePriorityWithBreadth(
            priorityFactors,
            normalized,
            breadthFactors
          );
        } else {
          priority = calculatePriorityWithPath(priorityFactors, normalized);
        }

        // De-prioritize recently-removed (404/410) URLs (#1146) so dead URLs sink
        // below the live frontier and stop eating budget slots.
        if (recentlyRemovedSet.has(normalized)) {
          priority += RECENTLY_REMOVED_PENALTY;
        }

        // Enqueue first, then update counters on success
        yield* storage.upsertFrontier(crawlId, {
          normalizedUrl: normalized,
          rawUrl,
          depth,
          parentUrl,
          priority,
          status: "pending",
          source,
          enqueuedAt: Date.now(),
          retryCount: 0,
        });

        // Update prefix queued count AFTER successful enqueue
        if (config.breadthFirst) {
          prefixStats.set(prefix, { ...stats, queued: stats.queued + 1 });
          if (depth === 1) {
            pendingDepth1Count++;
          }
        }

        yield* emit({
          type: "url:enqueued",
          url: normalized,
          priority,
          source,
          depth,
          timestamp: Date.now(),
        });

        // Emit discovered event only for URLs found during crawling
        if (source === "discovered") {
          yield* emit({
            type: "url:discovered",
            url: normalized,
            fromUrl: parentUrl ?? normalized,
            depth,
            timestamp: Date.now(),
          });
        }
      });

    // ----------------------------------------
    // Reuse a cached page (304 / hash-match / origin-fresh / SWR)
    // ----------------------------------------
    // Where a redirecting page's destination goes (#1762, #1777), from a fresh fetch and from a cached row
    // alike. A normal crawl queues it so it is audited once even when nothing links to it. A targeted run
    // audits it only when it is in the list too (then it is already in the frontier and nothing is added);
    // otherwise it is kept as a `redirect_not_targeted` row so the report can name it.
    const enqueueRedirectDestination = (
      crawlId: string,
      redirectTarget: string,
      entry: FrontierRecord
    ): Effect.Effect<void, StorageError, never> =>
      Effect.gen(function* () {
        if (!isTargetedRun()) {
          yield* enqueueUrl(
            crawlId,
            redirectTarget,
            entry.depth,
            entry.normalizedUrl,
            "discovered"
          );
          return;
        }
        const destination = normalizeAndCheckScope(redirectTarget).normalized;
        if (
          destination &&
          !(yield* storage.hasFrontierEntry(crawlId, destination))
        ) {
          yield* storage.upsertFrontier(crawlId, {
            normalizedUrl: destination,
            rawUrl: redirectTarget,
            depth: entry.depth,
            parentUrl: entry.normalizedUrl,
            priority: 0,
            status: "skipped",
            source: "discovered",
            enqueuedAt: Date.now(),
            retryCount: 0,
            reason: "redirect_not_targeted",
          });
        }
      });

    // Whether a processed page's outlinks may be followed. Quick/sitemap-only
    // crawls (disableLinkDiscovery) fall back to discovery only when the sitemap
    // yielded nothing to crawl. Read at call time: the pending count changes as
    // the crawl runs. Shared by the fetch path and reuseCachedPage so the two
    // can never disagree about it (#354).
    const linkDiscoveryAllowed = (): boolean =>
      !isTargetedRun() &&
      (!config.disableLinkDiscovery || config.sitemapPendingCount === 0);

    // Shared by every "no real fetch needed" path: copy the cached page +
    // links + images into the current crawl for reporting, re-discover links to
    // keep the frontier draining, mark done, emit an unchanged event, and bump
    // stats. `cacheFresh` distinguishes "served from cache with no request at
    // all" (origin freshness/SWR) from a conditional-GET hit (304/hash).
    const reuseCachedPage = (
      crawlId: string,
      entry: FrontierRecord,
      cachedPage: PageRecord,
      reason: CrawlerPageUnchangedEvent["reason"],
      opts: { cacheFresh: boolean }
    ): Effect.Effect<void, StorageError, never> =>
      Effect.gen(function* () {
        // Copy cached page into the current crawl for reporting.
        yield* storage.upsertPage(crawlId, {
          ...cachedPage,
          depth: entry.depth,
          parentUrl: entry.parentUrl,
        });
        // A cached redirect keeps its destination in the crawl and takes no page slot (#1762). A row is a
        // redirect here by the engine's own predicate: a 3xx marker this crawler stored, or a legacy 2xx
        // row holding the destination's markup under the source URL (the engine drops both from the
        // report, so the crawl must not count a page slot for either). The destination is queued when
        // the crawl would visit it; a legacy row whose destination is out of scope still takes no slot.
        const cachedIsRedirect = isRedirectSourcePage(cachedPage);
        const cachedRedirectTarget = cachedIsRedirect
          ? redirectTargetOf(
              entry.normalizedUrl,
              cachedPage.finalUrl,
              cachedPage.redirectChain
            )
          : null;
        if (cachedIsRedirect) redirectRowsThisRun++;
        else pagesCommitted++;
        if (cachedRedirectTarget) {
          yield* enqueueRedirectDestination(
            crawlId,
            cachedRedirectTarget,
            entry
          );
        }

        // Copy links + images from the cached page.
        const cachedLinks = yield* storage.getLinksByPage(entry.normalizedUrl);
        for (const link of cachedLinks) {
          yield* storage.upsertLink(crawlId, link);
        }
        const cachedImages = yield* storage.getImagesByPage(
          entry.normalizedUrl
        );
        for (const img of cachedImages) {
          yield* storage.upsertImage(crawlId, img);
        }

        // Re-discover URLs from cached data to keep crawling, unless link
        // discovery is gated off (#354). Fast path: use pre-parsed link data;
        // fall back to re-parsing cached HTML.
        let crawlableUrls: string[] = [];
        if (linkDiscoveryAllowed() && cachedPage.parsedData) {
          try {
            const parsed = JSON.parse(cachedPage.parsedData) as {
              links?: LinkData[];
            };
            if (parsed.links) {
              crawlableUrls = parsed.links
                // A page cached before pub#811 still lists Cloudflare's email-protection link as
                // internal; it is an email address, never a page to queue.
                .filter(
                  (link) =>
                    link.isInternal &&
                    !link.isNofollow &&
                    !isCloudflareEmailProtectionUrl(link.url)
                )
                .map((link) => {
                  try {
                    const url = new URL(link.url);
                    url.hash = "";
                    return url.toString();
                  } catch {
                    return null;
                  }
                })
                .filter((url): url is string => url !== null);
            }
          } catch {
            // Fall through to HTML parsing
          }
        }
        // #1502: a cached page over the parse cap (stored, never parsed, when it was fetched under the cap) is not
        // parsed here either: the cap bounds the parse cost wherever the HTML is parsed. The size is the decoded
        // body's, as at the fetch gate.
        const overParseCap =
          config.maxParseBytes !== undefined &&
          decodedPageBytes(cachedPage.sizeBytes, cachedPage.html ?? "") >
            config.maxParseBytes;
        if (
          linkDiscoveryAllowed() &&
          crawlableUrls.length === 0 &&
          cachedPage.html &&
          !overParseCap &&
          (isHtmlContentType(cachedPage.contentType) ||
            (!cachedPage.contentType && looksLikeHtml(cachedPage.html)))
        ) {
          const doc = parseDocument(cachedPage.html);
          crawlableUrls = extractCrawlableUrls(doc, cachedPage.finalUrl);
        }
        for (const url of crawlableUrls) {
          yield* enqueueUrl(
            crawlId,
            url,
            entry.depth + 1,
            entry.normalizedUrl,
            "discovered"
          );
        }

        yield* storage.updateFrontierStatus(
          crawlId,
          entry.normalizedUrl,
          "done"
        );
        yield* emit({
          type: "page:unchanged",
          url: entry.normalizedUrl,
          reason,
          depth: entry.depth,
          timestamp: Date.now(),
        });
        // Record the hit reason for the per-audit hits-by-reason breakdown
        // (#108). reuseCachedPage is only ever called with reasons that are
        // valid CacheHitReasons (304/hash_match/origin-fresh/SWR), never
        // etag_match, so this map is safe.
        const cacheHitsByReason = isCacheHitReason(reason)
          ? { [reason]: 1 }
          : undefined;
        yield* updateStats(crawlId, {
          pagesUnchanged: 1,
          ...(cacheHitsByReason ? { cacheHitsByReason } : {}),
          // Origin-fresh / SWR reuse skipped the request entirely — track the
          // saved request + (approx) bytes for cache-hit reporting.
          ...(opts.cacheFresh
            ? {
                pagesCacheFresh: 1,
                bytesCacheSaved: cachedPage.sizeBytes ?? 0,
              }
            : {}),
        });
        markPrefixCrawled(entry.normalizedUrl, entry.depth);
      });

    // ----------------------------------------
    // Rate limiting (#1829)
    // ----------------------------------------

    /**
     * Record a URL the crawl could not verify because its host was throttling.
     *
     * Kept out of `pagesBlocked` on purpose: "blocked" means a bot wall refused
     * us and the site is unauditable, whereas "rate limited" means the numbers
     * we DO have are fine and some pages are simply missing. Conflating them
     * gave a multi-site operator a false bot-protection verdict for what was
     * ordinary throttling.
     */
    const recordRateLimited = (
      crawlId: string,
      entry: FrontierRecord,
      host: string,
      message = `${RATE_LIMITED_FRONTIER_REASON_PREFIX} by ${host}`
    ): Effect.Effect<void, StorageError, never> =>
      Effect.gen(function* () {
        yield* storage.updateFrontierStatus(
          crawlId,
          entry.normalizedUrl,
          "failed",
          message
        );
        yield* emit({
          type: "page:failed",
          url: entry.normalizedUrl,
          // Retryable: nothing is wrong with the page, the host just would not
          // serve it right now. Consumers use this to keep it out of "broken".
          error: message,
          retryable: true,
          depth: entry.depth,
          timestamp: Date.now(),
        });
        pagesRateLimitedThisRun += 1;
        yield* updateStats(crawlId, { pagesFailed: 1, pagesRateLimited: 1 });
        markPrefixFailed(entry.normalizedUrl, entry.depth);
      });

    /**
     * Per-fetch bridge between the fetcher's retry loop and the crawl-wide
     * per-host registry.
     */
    const rateLimitControlFor = (
      host: string,
      entry: FrontierRecord,
      startedAt: number
    ): RateLimitControl => ({
      maxBackoffMs: config.maxBackoffMs,
      onRateLimited: ({ retryAfterMs }) => {
        const outcome = hostBackoff.noteRateLimited(host, retryAfterMs);
        return { waitMs: outcome.waitMs, exhausted: outcome.exhausted };
      },
      // A robots.txt Crawl-delay is a politeness contract: never ramp past it.
      onSuccess: () =>
        hostBackoff.noteSuccess(host, {
          rampAllowed: !(config.respectRobots && robots?.crawlDelayMs != null),
        }),
      remainingMs: () => {
        // Room left inside the per-URL watchdog, minus one request's worth of
        // headroom so the attempt AFTER the wait can still finish. Waiting past
        // this would surface as "watchdog timeout" and hide the real cause.
        const elapsed = Date.now() - startedAt;
        return Math.max(
          0,
          urlWatchdogMs(config.timeoutMs) - elapsed - config.timeoutMs
        );
      },
      onBackoff: ({ waitMs, attempt, retryAfterMs }) => {
        config.onRateLimitEvent?.({
          host,
          url: entry.normalizedUrl,
          backoffMs: waitMs,
          retryAfterMs,
          attempt,
        });
        // Forked because the fetcher's hook is synchronous (it fires between
        // the response and the sleep, which is the only moment the message is
        // useful). Publishing to an unbounded PubSub never blocks, so the fiber
        // settles immediately and nothing accumulates.
        Effect.runFork(
          emit({
            type: "rate-limited",
            host,
            url: entry.normalizedUrl,
            backoffMs: waitMs,
            retryAfterMs,
            attempt,
            exhausted: false,
            timestamp: Date.now(),
          })
        );
      },
    });

    // ----------------------------------------
    // Process Single URL
    // ----------------------------------------

    const processUrl = (
      crawlId: string,
      entry: FrontierRecord
    ): Effect.Effect<void, CrawlerError | StorageError, never> =>
      Effect.gen(function* () {
        const host = urlHostKey(entry.normalizedUrl);
        const startedAt = Date.now();
        // Crawl-delay only overrides per_host_delay_ms when respectRobots is
        // true (#790), and is capped — some sites ship absurd values (10s+).
        const configuredDelayMs =
          config.respectRobots && robots?.crawlDelayMs != null
            ? Math.min(robots.crawlDelayMs, MAX_ROBOTS_CRAWL_DELAY_MS)
            : config.perHostDelayMs;

        // This host already spent its whole backoff budget and is still
        // refusing (#1829). Record the URL as rate-limited without touching the
        // network — an honest "we could not verify this" that keeps the crawl
        // moving on to other hosts instead of grinding out a full retry
        // schedule per remaining URL.
        if (hostBackoff.isExhausted(host)) {
          yield* recordRateLimited(crawlId, entry, host);
          return;
        }

        // Acquire host slot
        yield* hostScheduler.acquire(host);

        // Release the slot on EVERY exit — success, failure, or interruption.
        // A plain try/finally here does NOT run on Effect failure/interrupt
        // (the generator is abandoned, not thrown into), so a store error
        // (upsertPage) or a stop()/watchdog interrupt would leak the per-host
        // slot and deadlock every later same-host fetch on acquire (#924/#923).
        // Effect.ensuring is the guaranteed-finalizer seam.
        yield* Effect.gen(function* () {
          // The backoff window can open — or be extended by another worker —
          // while this fiber is queued in acquire(), so the pre-dispatch wait in
          // the worker loop is not enough on its own. Re-checked here, INSIDE the
          // guaranteed-release block, and bounded by the per-URL watchdog so a
          // long window is reported as throttling rather than as a wedged fetch.
          //
          // The budget is measured from processUrl's OWN start, not from this
          // line: acquire() above can already have consumed part of the watchdog,
          // and a budget that ignored that could still overrun it — which is the
          // "watchdog timeout" mislabelling this bound exists to prevent.
          yield* awaitHostBackoff(entry.normalizedUrl, {
            budgetMs: Math.max(
              0,
              urlWatchdogMs(config.timeoutMs) -
                (Date.now() - startedAt) -
                config.timeoutMs
            ),
          });
          if (hostBackoff.isExhausted(host)) {
            yield* recordRateLimited(crawlId, entry, host);
            return;
          }

          // Cache lookup + freshness short-circuit run BEFORE the per-host
          // stagger (#824): a fully-cached page does zero network, so it must not
          // pay the delay. Only the paths that actually hit the network below
          // wait — conditional GET (stale) and full fetch.
          // Build conditional headers for incremental crawl
          const conditionalHeaders: Record<string, string> = {};
          let cachedPage: PageRecord | null = null;
          // Request headers we vary the cache on (must match what the fetcher
          // actually sends; a stable, minimal set keeps Vary keying meaningful).
          const requestContext = buildCacheRequestContext(
            config,
            customHeadersFor(entry.normalizedUrl)
          );
          if (config.incremental) {
            // Lookup goes through the shared StorageCacheStore seam (#147): it
            // owns getCachedPage + Vary keying + freshness, so local and cloud
            // make identical decisions from one source of truth. The crawl loop
            // still owns the orchestration below (SWR, conditional-GET fallback,
            // frontier/stats) — lookup hands back the entry + freshness it needs.
            const cacheLookup = yield* cacheStore.lookup(
              entry.normalizedUrl,
              { requestHeaders: requestContext },
              { maxStalenessSeconds: config.maxStalenessSeconds }
            );

            let reusable: PageRecord | null = cacheLookup.entry;
            if (
              reusable &&
              cachedClassificationIsStale(
                reusable.parsedData,
                options.classify?.version
              )
            ) {
              // Stale only because the classifier changed (pub#841): re-read the STORED html with the
              // running classifier (or none) instead of fetching again. Without a body to read
              // (evicted bodies already miss in the store), fall back to a full fetch. A stored page over
              // the parse cap (#1332/#1502) is not parsed here either: it goes back to the fetch path, whose
              // gate stores it unparsed. The size is the decoded body's, as at the fetch gate.
              const overParseCap =
                config.maxParseBytes !== undefined &&
                decodedPageBytes(reusable.sizeBytes, reusable.html ?? "") >
                  config.maxParseBytes;
              const reparsed = overParseCap
                ? null
                : reclassifyCachedPage(reusable, options.classify);
              if (reparsed) {
                logger.debug(
                  "cached page re-classified from stored html",
                  entry.normalizedUrl
                );
                reusable = reparsed;
              } else {
                logger.debug(
                  "cached page re-fetched: classifier changed",
                  entry.normalizedUrl
                );
                reusable = null;
              }
            }
            if (!reusable) {
              // Fetched in full below.
            } else if (cacheLookup.freshness) {
              // A hit always carries freshness (CacheLookup union).
              cachedPage = reusable;
              // Browser-like freshness: if the origin says the entry is still
              // fresh (Cache-Control max-age / Expires / immutable), skip the
              // request ENTIRELY — bounded by maxStalenessSeconds so an absurd
              // max-age can't silently freeze a whole audit. Stale entries
              // (including stale-while-revalidate) get a conditional GET. A no-cache crawl skips
              // both shortcuts (#2032): it exists to see the post-deploy copy,
              // so every cached page is revalidated with a conditional GET below.
              if (config.useCacheControl && !config.noCache) {
                const freshness = cacheLookup.freshness;

                if (freshness.state === "fresh") {
                  // For state === "fresh", calculateFreshness only emits a
                  // FreshReason (max-age/expires/immutable); the cast
                  // bridges the independent state/reason fields.
                  const reason = freshnessReasonToEvent(
                    freshness.reason as FreshReason
                  );
                  yield* reuseCachedPage(crawlId, entry, cachedPage, reason, {
                    cacheFresh: true,
                  });
                  return;
                }
              }

              // Stale (or cache-control disabled, or no-cache): fall back to a conditional
              // GET so the server can answer 304 if nothing changed.
              const cond = buildConditionalHeaders({
                etag: cachedPage.etag,
                lastModified: cachedPage.lastModified,
                contentHash: cachedPage.contentHash,
              });
              if (cond["If-None-Match"])
                conditionalHeaders["If-None-Match"] = cond["If-None-Match"];
              if (cond["If-Modified-Since"])
                conditionalHeaders["If-Modified-Since"] =
                  cond["If-Modified-Since"];
            }
          }

          // Network path only: pay the per-host stagger, then announce and fetch.
          // Cache hits above already returned without waiting (#824). A host
          // that has rate-limited us pays a multiplied delay until it earns the
          // configured one back (#1829).
          yield* hostScheduler.waitForDelay(
            host,
            hostBackoff.delayFor(host, configuredDelayMs)
          );

          yield* emit({
            type: "page:fetching",
            url: entry.normalizedUrl,
            depth: entry.depth,
            timestamp: Date.now(),
          });

          // Fetch page
          const fetchOptions: FetchOptions = {
            userAgent: config.userAgent,
            timeoutMs: config.timeoutMs,
            followRedirects: config.followRedirects,
            // Custom headers first (audited origin only, #959); conditional
            // (If-None-Match / If-Modified-Since) wins on collision.
            headers: mergeHeaderRecords(
              config.noCache ? NO_CACHE_HEADERS : undefined,
              customHeadersFor(entry.normalizedUrl),
              conditionalHeaders
            ),
            fetcher: config.documentFetcher,
            // Stored normalized-source hash so the render-all gate can reuse the
            // cached render when the origin rolls its validators (#839). Its
            // presence also tells the gate a stored page exists, so it probes
            // even when the cached entry had no etag/Last-Modified.
            storedSourceHash: cachedPage?.sourceHash ?? undefined,
            // Forward TLS/status-0 failures + standard-fetch fallbacks to the
            // consumer's hook (CLI/cloud) — the single visibility sink, so
            // events aren't double-logged. (page:failed events also carry the
            // TLS-prefixed message for failed pages.)
            onTlsEvent: config.onTlsEvent,
            // Crawl-wide backoff (#1829): a rate-limit response here pauses
            // every other worker aimed at this host, not just this fetch.
            rateLimit: rateLimitControlFor(host, entry, startedAt),
            // Redirect hops only (repo#2830): the URL itself is the crawl's.
            ...(crawlEgress ? { egress: crawlEgress } : {}),
          };
          let fetchResult = yield* Effect.either(
            fetchPage(entry.normalizedUrl, fetchOptions)
          );

          // #1699: the entry URL is the whole audit. When it is the only thing
          // in the frontier (a sitemap that points at another host, quick mode
          // with link discovery gated on the seed) and its fetch times out,
          // the run ends with zero pages — on an origin the same crawl has just
          // fetched robots.txt and a sitemap from. That first attempt ran under
          // the crawl's per-request deadline (30s in the cloud, #2026) and, through a
          // document fetcher, got exactly one try (see fetchPageWithRetry). So
          // before giving the audit up, fetch the entry once more the plain
          // way with a relaxed deadline. Pages, not just the seed: nothing
          // stored yet is the condition, so a crawl that already has a corpus
          // never pays this.
          if (fetchResult._tag === "Left" && pagesCommitted === 0) {
            const retry = entryRetryFor(
              entry,
              fetchResult.left,
              config,
              urlWatchdogMs(config.timeoutMs) - (Date.now() - startedAt)
            );
            if (retry) {
              logger.warn("entry page fetch timed out", retry.message);
              yield* emit({
                type: "warning",
                code: "entry-fetch-retried",
                message: retry.message,
                timestamp: Date.now(),
              });
              const second = yield* Effect.either(
                fetchPage(entry.normalizedUrl, {
                  ...fetchOptions,
                  fetcher: undefined,
                  timeoutMs: retry.timeoutMs,
                  // One attempt: this IS the retry, and the standard path's
                  // three would run past the per-URL watchdog.
                  attempts: 1,
                  storedSourceHash: undefined,
                })
              );
              fetchResult =
                second._tag === "Right"
                  ? second
                  : Either.left(
                      entryRetryFailure(second.left, {
                        timeoutMs: config.timeoutMs,
                        fetcherId: config.documentFetcher?.id,
                        retryTimeoutMs: retry.timeoutMs,
                      })
                    );
            }
          }

          if (fetchResult._tag === "Left") {
            const error = fetchResult.left;
            if (error.type === "rate_limit") {
              // Throttling is not a broken page. Kept out of pagesBlocked so
              // the report can say "rate limited" rather than "bot-walled",
              // and out of the link/page rules entirely (#1829).
              yield* recordRateLimited(crawlId, entry, host, error.message);
              return;
            }
            // A 403 refusal fails the fetch before any page record exists, so a
            // walled root page leaves 0 stored pages. Count them separately
            // (subset of pagesFailed) so status derivation can say `blocked`
            // instead of a generic empty crawl (#792).
            const blockedFetch = error.type === "blocked";
            // A challenge or block page a provider served (#1253): name who and
            // why, and tell a blocked seed from any other page. Folded here,
            // before the stats write below carries it.
            if (blockedFetch && error.wafBlock) {
              wafBlocked = addWafBlockedPage(
                wafBlocked,
                wafBlockedPage({
                  url: entry.normalizedUrl,
                  status: error.status ?? 403,
                  ...error.wafBlock,
                }),
                entry.source === "seed" ||
                  entry.normalizedUrl === seedNormalizedUrl ||
                  // A page that redirected to the seed's own challenge (a sitemap or link
                  // still listing the URL the user typed) is the seed's blocked page, not
                  // another one (#1258).
                  (error.wafBlock.finalUrl !== undefined &&
                    normalizeAndCheckScope(error.wafBlock.finalUrl)
                      .normalized === seedNormalizedUrl)
              );
            }
            // A bare 403 that reads like a provider's refusal (#1258): still the blocked
            // fetch it was, and the report warns that it may be the provider's page.
            if (blockedFetch && !error.wafBlock && error.wafSuspect) {
              wafSuspect = addWafSuspectPage(wafSuspect, {
                url: entry.normalizedUrl,
                status: error.status ?? 403,
                ...error.wafSuspect,
              });
            }
            // A body the runtime could not decode is a page the audit never
            // saw. Counted (subset of pagesFailed) so the report can say its
            // coverage was short instead of scoring the rest as complete.
            const undecodableFetch = error.type === "decode";
            // A 5xx that outlived the fetcher's retries is the page's final answer
            // (#2036). Stored as an error page so `crawl/server-errors` can report it;
            // a page that recovered on a retry never reaches here. Not counted in
            // pagesCommitted: it is not content, and the entry retry keys on that. The seed
            // is left out: a seed that is down fails the audit with no pages, and storing it
            // would let absence rules run against a site that was never read.
            if (
              error.type === "network" &&
              error.status !== undefined &&
              error.status >= 500 &&
              entry.depth > 0
            ) {
              yield* storage.upsertPage(
                crawlId,
                buildErrorPageRecord(entry, {
                  status: error.status,
                  finalUrl: entry.normalizedUrl,
                  contentType: null,
                  loadTime: 0,
                })
              );
            }
            yield* storage.updateFrontierStatus(
              crawlId,
              entry.normalizedUrl,
              "failed",
              error.message
            );
            yield* emit({
              type: "page:failed",
              url: entry.normalizedUrl,
              error: error.message,
              retryable: false,
              depth: entry.depth,
              timestamp: Date.now(),
            });
            yield* updateStats(crawlId, {
              pagesFailed: 1,
              ...(blockedFetch ? { pagesBlocked: 1 } : {}),
              ...(undecodableFetch
                ? {
                    pagesUndecodable: 1,
                    undecodableFetches: [
                      {
                        url: entry.normalizedUrl,
                        contentEncoding:
                          /\(content-encoding: ([^)]*)\)/.exec(
                            error.message
                          )?.[1] ?? "unknown",
                      },
                    ],
                  }
                : {}),
              // #1822: the fetcher knows WHY (DNS, TLS, socket, timeout, 5xx).
              // Without this the reason is discarded here and a zero-page audit
              // can only say "No pages were crawled".
              // #712: a TLS failure names its cause (expired, hostname, chain,
              // self-signed) when the injected handshake can see one. Only a
              // failure that can still become the root failure is worth one,
              // and it waits at most 3 s, inside what the URL's watchdog has left.
              rootFailure: yield* Effect.promise(() => {
                const detail = crawlErrorToFailureDetail(
                  error,
                  failureSourceFor(entry.source)
                );
                if (preferRootFailure(rootFailure, detail) !== detail)
                  return Promise.resolve(detail);
                return withTlsCause(
                  detail,
                  entry.normalizedUrl,
                  tlsProbe,
                  urlWatchdogMs(config.timeoutMs) - (Date.now() - startedAt)
                );
              }),
            });
            markPrefixFailed(entry.normalizedUrl, entry.depth);
            return;
          }

          const result = fetchResult.right;

          // SECURITY (#1418): the fetcher follows redirects, so an in-scope URL
          // can still hand back a document served by another site. Record the
          // hop and drop the response — storing it would file another site's
          // title and body under this audit's report, and every stored page is
          // also a link/discovery source that would pull the crawl across.
          //
          // Two escapes, both deliberate: a same-site landing (an http→https
          // upgrade, an apex→www bounce) is not off-site at all, and a landing
          // the crawl's OWN scope config admits — `allowedDomains`, or an
          // absolute `include` pattern — was explicitly asked for by the user.
          if (
            isOffSiteFinalUrl(baseUrl, result.finalUrl) &&
            !normalizeAndCheckScope(result.finalUrl).decision.allowed
          ) {
            const message = `Off-site redirect to ${result.finalUrl}`;
            logger.warn(
              "off-site redirect refused",
              entry.normalizedUrl,
              "→",
              result.finalUrl
            );
            yield* storage.updateFrontierStatus(
              crawlId,
              entry.normalizedUrl,
              "failed",
              message
            );
            yield* emit({
              type: "page:failed",
              url: entry.normalizedUrl,
              error: message,
              retryable: false,
              depth: entry.depth,
              timestamp: Date.now(),
            });
            yield* updateStats(crawlId, {
              pagesFailed: 1,
              // #1822: only the redirect TARGET'S HOST goes in the reason. The
              // full URL is site-chosen and ends up quoted in an email and a
              // markdown report; a hostname cannot smuggle a path or query.
              rootFailure: auditFailureDetail({
                code: "redirect",
                host: failureHostOf(entry.normalizedUrl),
                detail: `redirected off-site to ${urlHostKey(result.finalUrl)}`,
                source: failureSourceFor(entry.source),
              }),
            });
            markPrefixFailed(entry.normalizedUrl, entry.depth);
            return;
          }

          // Handle 304 Not Modified — reuse cached page (conditional-GET hit).
          if (isNotModifiedResponse(result.status)) {
            if (cachedPage) {
              // The body is unchanged; the headers are this response's (repo#4765).
              const revalidated = revalidatedPage(cachedPage, {
                result,
                completeHeaders: result.synthesizedNotModified === true,
                lastModified: result.headers.lastModified ?? null,
                requestHeaders: requestContext,
                now: Date.now(),
              });
              yield* reuseCachedPage(crawlId, entry, revalidated, "304", {
                cacheFresh: false,
              });
            } else {
              // 304 without a cached body should not happen (we only send
              // conditional headers when we have one), but never leave the
              // frontier entry stuck on "fetching". Emit page:unchanged to keep
              // the event stream aligned with the pagesUnchanged stat bump
              // (consumers/tests rely on that 1:1 correspondence).
              yield* storage.updateFrontierStatus(
                crawlId,
                entry.normalizedUrl,
                "done"
              );
              yield* emit({
                type: "page:unchanged",
                url: entry.normalizedUrl,
                reason: "304",
                depth: entry.depth,
                timestamp: Date.now(),
              });
              yield* updateStats(crawlId, {
                pagesUnchanged: 1,
                cacheHitsByReason: { "304": 1 },
              });
              markPrefixCrawled(entry.normalizedUrl, entry.depth);
            }
            return;
          }

          // Handle error status - save page with error status for broken link detection
          if (result.status >= 400) {
            // Save minimal page record so broken-links rule can detect 4xx/5xx pages
            const errorPageRecord = buildErrorPageRecord(entry, {
              status: result.status,
              finalUrl: result.finalUrl,
              redirectChain: result.redirectChain,
              contentType: result.contentType,
              loadTime: result.loadTime,
              ttfb: result.ttfb,
              downloadTime: result.downloadTime,
              fetcherId: result.fetcherId,
              fallbackReason: result.fallbackReason,
            });
            yield* storage.upsertPage(crawlId, errorPageRecord);
            pagesCommitted++;
            // A refusal-shaped 4xx from a known provider with no block marker (#1258):
            // stored as the error page it is, and the report warns it may be the provider's.
            const suspect = classifyWafResponse({
              status: result.status,
              headers: {
                server: result.headers.server,
                cfCacheStatus: result.headers.cfCacheStatus,
                xCache: result.headers.xCache,
                raw: result.headers.techHeaders ?? null,
              },
              html: result.body,
            });
            if (suspect.verdict === "suspect") {
              wafSuspect = addWafSuspectPage(wafSuspect, {
                url: entry.normalizedUrl,
                status: result.status,
                provider: suspect.provider,
                providerId: suspect.providerId,
                signal: suspect.signal ?? "refusal page",
              });
            }

            yield* storage.updateFrontierStatus(
              crawlId,
              entry.normalizedUrl,
              "failed",
              `HTTP ${result.status}`
            );
            yield* emit({
              type: "page:failed",
              url: entry.normalizedUrl,
              error: `HTTP ${result.status}`,
              retryable: result.status >= 500,
              depth: entry.depth,
              timestamp: Date.now(),
            });
            yield* updateStats(crawlId, {
              pagesFailed: 1,
              // #1822: a 4xx (and, from a custom fetcher, a 5xx) comes back as a
              // RESULT and is stored as a page, so it never reaches the fetch
              // error path above. Recorded here so a site whose entry URL only
              // ever 404s says so instead of "no pages could be fetched".
              rootFailure: auditFailureDetail({
                code: result.status >= 500 ? "http_5xx" : "http_4xx",
                status: result.status,
                ...(result.status === 402
                  ? { category: paymentCategoryOf(result.paymentSignal) }
                  : {}),
                host: failureHostOf(entry.normalizedUrl),
                source: failureSourceFor(entry.source),
              }),
            });
            markPrefixFailed(entry.normalizedUrl, entry.depth);
            return;
          }

          // Extract change detection metadata
          // Convert ResponseHeaders to Record<string, string> for extractChangeDetection
          const headersRecord: Record<string, string> = {};
          if (result.headers.contentType)
            headersRecord["content-type"] = result.headers.contentType;
          if (result.headers.etag) headersRecord["etag"] = result.headers.etag;
          if (result.headers.lastModified)
            headersRecord["last-modified"] = result.headers.lastModified;
          if (result.headers.cacheControl)
            headersRecord["cache-control"] = result.headers.cacheControl;

          const changeDetection = extractChangeDetection(
            headersRecord,
            result.body
          );

          // Check if content changed (for incremental crawl)
          if (config.incremental && cachedPage) {
            const contentChanged = hasContentChanged(
              {
                etag: cachedPage.etag,
                lastModified: cachedPage.lastModified,
                contentHash: cachedPage.contentHash,
              },
              changeDetection
            );
            if (!contentChanged) {
              // Content unchanged after a real fetch — reuse cached page (we
              // still spent the request, so this is not a cache-fresh skip).
              // If the render gate computed a fresh normalized-source hash this
              // run, persist it onto the reused row so the NEXT run's probe can
              // hash-match and skip the render entirely (#839). The crawler just
              // deemed the content unchanged, so the hash represents current
              // content and is safe to trust.
              if (result.sourceHash) cachedPage.sourceHash = result.sourceHash;
              // The response WAS fetched, so every header on the page is this
              // response's, not the stored copy's: a site can drop an
              // X-Robots-Tag noindex or add HSTS without changing its HTML, and
              // reusing the stored headers reported the old ones as fresh
              // (repo#4765). Before it, only the charset (pub#674) and the tech
              // headers (pub#871) were refreshed.
              const revalidated = revalidatedPage(cachedPage, {
                result,
                completeHeaders: true,
                lastModified: changeDetection.lastModified,
                requestHeaders: requestContext,
                now: Date.now(),
              });
              yield* reuseCachedPage(
                crawlId,
                entry,
                revalidated,
                "hash_match",
                {
                  cacheFresh: false,
                }
              );
              return;
            }
          }

          // Build page record - use headers from result
          const headers: ResponseHeaders = pageHeadersFromResponse(
            result,
            changeDetection.lastModified
          );
          const securityHeaders: SecurityHeaders =
            securityHeadersFromResponse(result);

          // The second detector for a mis-pinned base (#1899). The seed page is
          // the first thing the crawl fetches with its own agent, its own
          // headers and its retry stack, so it gets through where the bare
          // preamble probe did not — and where it LANDS is evidence the probe
          // never had. Strongest of the three signals, and the only one that
          // does not need the body, so it sits outside the HTML branch: a seed
          // serving a PDF still proves which host the site is on.
          //
          // This does not move the base and must not: the root probes are
          // already done against it, and re-basing mid-crawl would file one
          // origin's content under another's name. It reports, and the apex/www
          // scope rule keeps the crawl whole meanwhile. So it fires on a crawl
          // that then succeeds, deliberately — that the audit describes a host
          // the site redirects away from is worth knowing either way.
          if (entry.source === "seed") {
            const landedHost = sameSiteHostOtherThanBase(result.finalUrl);
            if (landedHost)
              yield* reportSeedBaseMismatch(landedHost, "landed on");
          }

          // A URL that redirected to another page is recorded as a redirect (source,
          // hops, destination) and nothing else (#1762). Its body is the destination's,
          // which is crawled and audited as itself: keeping it here would count the
          // destination twice and file its findings against a URL the owner cannot fix
          // them on. The destination is queued so it is audited once even when nothing
          // else links to it (a no-op when it is already known or out of scope).
          const redirectTarget = redirectTargetOf(
            entry.normalizedUrl,
            result.finalUrl,
            result.redirectChain
          );
          if (redirectTarget) {
            yield* storage.upsertPage(crawlId, {
              url: entry.rawUrl,
              normalizedUrl: entry.normalizedUrl,
              finalUrl: result.finalUrl,
              depth: entry.depth,
              parentUrl: entry.parentUrl,
              redirectChain: result.redirectChain,
              // The marker the engine reads (#1762): the status the URL itself answered with.
              status: redirectRowStatus(result.redirectChain),
              contentType: result.contentType,
              sizeBytes: 0,
              loadTimeMs: result.loadTime,
              ttfb: result.ttfb,
              downloadTime: result.downloadTime,
              fetchedAt: Date.now(),
              etag: null,
              lastModified: null,
              contentHash: "",
              html: null,
              parsedData: null,
              headers,
              securityHeaders,
              requestHeaders: requestContext,
              fetcherId: result.fetcherId,
              fallbackReason: result.fallbackReason,
            });
            // Not counted against maxPages: a redirect is not a page, and spending a slot on it
            // would starve its destination.
            yield* storage.updateFrontierStatus(
              crawlId,
              entry.normalizedUrl,
              "done"
            );
            redirectRowsThisRun++;
            yield* emit({
              type: "page:fetched",
              url: entry.normalizedUrl,
              // What the URL itself answered (its first hop's 3xx), not the destination's status.
              status: redirectRowStatus(result.redirectChain),
              loadTimeMs: result.loadTime,
              ttfbMs: result.ttfb,
              sizeBytes: 0,
              depth: entry.depth,
              fetcherId: result.fetcherId,
              timestamp: Date.now(),
              renderTimeMs: result.renderTimeMs,
              queueWaitMs: result.queueWaitMs,
            });
            yield* updateStats(crawlId, { pagesFetched: 1, bytesTotal: 0 });
            markPrefixCrawled(entry.normalizedUrl, entry.depth);
            yield* enqueueRedirectDestination(crawlId, redirectTarget, entry);
            yield* emitProgress(crawlId);
            return;
          }

          // Parse and discover URLs if HTML (before storing page)
          let parsedData: string | null = null;
          // The stored page is the rendered DOM plus the scripts the server sent and client code
          // removed (#1769): the same set for a fast and a slow render.
          let pageHtml = result.body;
          if (
            (isHtmlContentType(result.contentType) ||
              (!result.contentType && looksLikeHtml(result.body))) &&
            // #1332: a budgeted run does not parse a page it could not stop parsing. The size is the decoded body's, not the
            // Content-Length (the encoded size): a small gzip body can inflate past the cap.
            !(
              config.maxParseBytes !== undefined &&
              decodedPageBytes(result.sizeBytes, result.body) >
                config.maxParseBytes
            )
          ) {
            // Parse page data once (includes parseDocument internally)
            if (result.serverHtml) {
              pageHtml = mergeServerOnlyScripts(
                result.body,
                result.serverHtml,
                result.finalUrl
              ).html;
            }
            const parsed = parsePage(pageHtml, result.finalUrl, {
              classify: options.classify,
            });

            // Retain the live ParsedPage so a same-process audit reuses its
            // DOM (#267) — capped: each retained DOM costs MBs for the rest
            // of the crawl while the re-parse it saves costs ~12.5ms, so on
            // 100+ page crawls unbounded retention trades GBs for ~1s (#858).
            if (
              options.parsedPageCache &&
              options.parsedPageCache.size < PARSED_PAGE_CACHE_MAX_PAGES
            ) {
              options.parsedPageCache.set(entry.normalizedUrl, parsed);
            }

            // The second detector for a mis-pinned base (#1899). The seed page
            // is the first thing the crawl fetches with its own agent, its own
            // headers and its retry stack, so it gets through where the bare
            // preamble probe did not — and where it LANDS, plus the canonical it
            // declares, is evidence the probe never had.
            //
            // This does not move the base and must not: the root probes are
            // already done against it, and re-basing mid-crawl would file one
            // origin's content under another's name. It reports, and the
            // apex/www scope rule keeps the crawl whole meanwhile. So it fires
            // on a crawl that then succeeds, deliberately — the point is that
            // the audit describes a host the site redirects away from, which is
            // worth knowing whether or not the pages were reached.
            // Second-strongest evidence: the host the seed page itself says it
            // is. Gated on a successful response — an error page's canonical
            // describes the error template, not the site.
            if (
              entry.source === "seed" &&
              result.status >= 200 &&
              result.status < 300
            ) {
              // Resolved against the page, since a canonical may be relative.
              let canonicalHost: string | null = null;
              if (parsed.meta.canonical) {
                try {
                  canonicalHost = sameSiteHostOtherThanBase(
                    new URL(parsed.meta.canonical, result.finalUrl).href
                  );
                } catch {
                  canonicalHost = null;
                }
              }
              if (canonicalHost) {
                yield* reportSeedBaseMismatch(
                  canonicalHost,
                  "declares a canonical on"
                );
              }

              // Weakest evidence, and so the strictest test: a seed page that
              // links to its own site but NEVER to the base host is the shape of
              // the collapse. One stray same-site link proves nothing, so a
              // single link back to the base is enough to stay silent.
              //
              // Read off `parsed.links`, not the crawlable set: that set is
              // already filtered to the PAGE's own hostname, so on exactly the
              // origin this is trying to describe — an apex serving the site
              // while every link points at www — it is empty.
              //
              // `parsed.links` has already dropped `#`-only anchors and
              // mailto:/tel: (`shouldSkipUrl`), so an in-page skip link cannot
              // resolve onto the base host and veto this. Off-site links are
              // ignored rather than counted either way: `elsewhere` only takes a
              // SAME-SITE host, so a page linking to www plus a dozen other
              // domains still reports, and reports the same-site host.
              const baseHost = new URL(baseUrl).host.toLowerCase();
              let elsewhere: string | null = null;
              let onBase = false;
              for (const link of parsed.links) {
                let host: string;
                try {
                  host = new URL(link.url, result.finalUrl).host.toLowerCase();
                } catch {
                  continue;
                }
                if (host === baseHost) {
                  onBase = true;
                  break;
                }
                elsewhere ??= sameSiteHostOtherThanBase(
                  new URL(link.url, result.finalUrl).href
                );
              }
              if (!onBase && elsewhere) {
                // Not "links only to X": the page may link to several same-site
                // hosts, and to any number of other sites. What was actually
                // observed is that nothing points back at the base, and `elsewhere`
                // is the first same-site host that does not.
                yield* reportSeedBaseMismatch(
                  elsewhere,
                  "links to its own site without ever linking back to the base, for example at"
                );
              }
            }

            // Reuse document for URL extraction (no second parse)
            // Note: document can be null for error pages (4xx/5xx)
            // Skip link discovery in quick mode unless no sitemap URLs found
            if (parsed.document && linkDiscoveryAllowed()) {
              const crawlableUrls = extractCrawlableUrls(
                parsed.document,
                result.finalUrl
              );

              for (const url of crawlableUrls) {
                yield* enqueueUrl(
                  crawlId,
                  url,
                  entry.depth + 1,
                  entry.normalizedUrl,
                  "discovered"
                );
              }
            }

            // Remove document (not serializable) before storing
            const { document: _doc, ...serializableParsed } = parsed;
            parsedData = JSON.stringify(serializableParsed);
          }

          // A redirect kept as a page (its destination is out of scope, so no page of its own exists)
          // is marked so the engine does not read it as a legacy redirect row and drop its content.
          const keptRedirectChain =
            result.redirectChain &&
            result.finalUrl &&
            result.finalUrl !== entry.normalizedUrl
              ? { ...result.redirectChain, keptAsPage: true }
              : result.redirectChain;
          const pageRecord: PageRecord = {
            url: entry.rawUrl,
            normalizedUrl: entry.normalizedUrl,
            finalUrl: result.finalUrl,
            depth: entry.depth,
            parentUrl: entry.parentUrl,
            redirectChain: keptRedirectChain,
            status: result.status,
            contentType: result.contentType,
            sizeBytes: result.sizeBytes,
            loadTimeMs: result.loadTime,
            ttfb: result.ttfb,
            downloadTime: result.downloadTime,
            fetchedAt: Date.now(),
            etag: changeDetection.etag,
            lastModified: changeDetection.lastModified,
            contentHash: changeDetection.contentHash,
            html: pageHtml,
            parsedData, // Parsed above if HTML
            headers,
            securityHeaders,
            // Persist the request headers we varied on so a future audit can
            // honor this response's Vary header for cache keying.
            requestHeaders: requestContext,
            // Which egress/method served this page + any fallback reason (#512).
            fetcherId: result.fetcherId,
            fallbackReason: result.fallbackReason,
            // Normalized-source hash from the render-all gate's probe, when it
            // rendered — persisted so the next re-run can reuse this render (#839).
            sourceHash: result.sourceHash,
          };

          if (options.renderedRequestSink && result.renderedRequests?.length) {
            options.renderedRequestSink.set(
              entry.normalizedUrl,
              result.renderedRequests
            );
          }
          if (options.renderRuntimeSink) {
            // Set or cleared on every commit: a page re-fetched without a render must not keep the
            // runtime of an earlier fetch of the same URL.
            if (result.renderRuntime)
              options.renderRuntimeSink.set(
                entry.normalizedUrl,
                result.renderRuntime
              );
            else options.renderRuntimeSink.delete(entry.normalizedUrl);
          }
          yield* storage.upsertPage(crawlId, pageRecord);
          pagesCommitted++;

          yield* storage.updateFrontierStatus(
            crawlId,
            entry.normalizedUrl,
            "done"
          );

          yield* emit({
            type: "page:fetched",
            url: entry.normalizedUrl,
            status: result.status,
            loadTimeMs: result.loadTime,
            ttfbMs: result.ttfb,
            sizeBytes: result.sizeBytes,
            depth: entry.depth,
            fetcherId: result.fetcherId,
            timestamp: Date.now(),
            renderTimeMs: result.renderTimeMs,
            queueWaitMs: result.queueWaitMs,
          });

          yield* updateStats(crawlId, {
            pagesFetched: 1,
            bytesTotal: result.sizeBytes,
          });

          markPrefixCrawled(entry.normalizedUrl, entry.depth);

          // Update pattern stats for surface + quick mode
          if (
            config.coverageMode === "surface" ||
            config.coverageMode === "quick"
          ) {
            markPatternCrawled(patternStats, entry.normalizedUrl);
          }

          // Emit progress
          yield* emitProgress(crawlId);
        }).pipe(Effect.ensuring(hostScheduler.release(host)));
      });

    // ----------------------------------------
    // Stats Helpers
    // ----------------------------------------

    const updateStats = (
      crawlId: string,
      updates: Partial<CrawlStats>
    ): Effect.Effect<void, StorageError, never> =>
      Effect.gen(function* () {
        const current = yield* storage.getStats(crawlId);
        if (!current) return;

        // Fold before the write so every concurrent updateStats carries the
        // newest failure, not the one its own (possibly stale) read saw.
        rootFailure = preferRootFailure(
          preferRootFailure(rootFailure, current.rootFailure),
          updates.rootFailure
        );

        const newStats: CrawlStats = {
          ...current,
          pagesTotal:
            current.pagesTotal +
            (updates.pagesFetched ?? 0) +
            (updates.pagesFailed ?? 0) +
            (updates.pagesSkipped ?? 0) +
            (updates.pagesUnchanged ?? 0),
          pagesFetched: current.pagesFetched + (updates.pagesFetched ?? 0),
          pagesFailed: current.pagesFailed + (updates.pagesFailed ?? 0),
          pagesBlocked:
            (current.pagesBlocked ?? 0) + (updates.pagesBlocked ?? 0),
          pagesRateLimited:
            (current.pagesRateLimited ?? 0) + (updates.pagesRateLimited ?? 0),
          pagesUndecodable:
            (current.pagesUndecodable ?? 0) + (updates.pagesUndecodable ?? 0),
          ...(current.undecodableFetches || updates.undecodableFetches
            ? {
                undecodableFetches: [
                  ...(current.undecodableFetches ?? []),
                  ...(updates.undecodableFetches ?? []),
                ].slice(0, MAX_UNDECODABLE_FETCHES),
              }
            : {}),
          pagesSkipped: current.pagesSkipped + (updates.pagesSkipped ?? 0),
          pagesUnchanged:
            current.pagesUnchanged + (updates.pagesUnchanged ?? 0),
          pagesCacheFresh:
            (current.pagesCacheFresh ?? 0) + (updates.pagesCacheFresh ?? 0),
          bytesCacheSaved:
            (current.bytesCacheSaved ?? 0) + (updates.bytesCacheSaved ?? 0),
          cacheHitsByReason: mergeCacheHitsByReason(
            current.cacheHitsByReason,
            updates.cacheHitsByReason
          ),
          bytesTotal: current.bytesTotal + (updates.bytesTotal ?? 0),
          // #1822: not a counter. The in-memory value is the authority (see its
          // declaration); `current` only contributes on the first update after a
          // resume, and `updates` can only displace a weaker source.
          rootFailure,
          ...(wafBlocked ? { wafBlocked } : {}),
          ...(seedTwin ? { seedTwin } : {}),
          ...(wafSuspect ? { wafSuspect } : {}),
        };

        // Update average load time
        if (updates.pagesFetched && newStats.pagesFetched > 0) {
          // Simplified average update (could be more accurate with running average)
        }

        yield* storage.updateStats(crawlId, newStats);
      });

    const emitProgress = (
      crawlId: string
    ): Effect.Effect<void, StorageError, never> =>
      Effect.gen(function* () {
        const stats = yield* storage.getStats(crawlId);
        if (!stats) return;

        const pending = yield* storage.getPendingCount(crawlId);

        yield* emit({
          type: "progress",
          fetched: stats.pagesFetched,
          pending,
          failed: stats.pagesFailed,
          skipped: stats.pagesSkipped,
          unchanged: stats.pagesUnchanged,
          total: stats.pagesTotal,
          bytesTotal: stats.bytesTotal,
          avgLoadTimeMs: stats.avgLoadTimeMs,
          timestamp: Date.now(),
        });
      });

    // ----------------------------------------
    // Crawl Loop
    // ----------------------------------------

    const runCrawlLoop = (
      crawlId: string
    ): Effect.Effect<void, CrawlerError | StorageError, never> =>
      Effect.gen(function* () {
        const startTime = Date.now();
        // Fresh stop signal for this run — stop() completes it to arm the
        // grace-then-interrupt hard cap below (#923).
        stopSignal = yield* Deferred.make<void, never>();
        const runStopSignal = stopSignal;
        // Seed the in-memory page count from storage: 0 on a fresh start, N on resume.
        pagesCommitted = yield* storage.getPageCount(crawlId);
        // Seeded from persisted stats, not zeroed: on a resume the URLs a prior
        // run recorded as rate-limited already spent their share of maxPages, and
        // forgetting that lets the resumed run dispatch them all over again.
        const priorStats = yield* storage
          .getStats(crawlId)
          .pipe(Effect.orElseSucceed(() => null));
        pagesRateLimitedThisRun = priorStats?.pagesRateLimited ?? 0;
        // Resume-safe for the same reason (#1822): a crawl continuing from
        // persisted stats keeps whatever root failure the earlier pass recorded.
        rootFailure = priorStats?.rootFailure;
        wafBlocked = priorStats?.wafBlocked;
        seedTwin = priorStats?.seedTwin ?? seedTwin;
        wafSuspect = priorStats?.wafSuspect;
        processFailure = undefined;
        // Throttle verdicts do not survive a run. Exhaustion is terminal WITHIN
        // a run (an exhausted host is skipped before any request, so it can never
        // earn the successes that recover it), and carrying it forward would make
        // the next crawl of that host record every URL as rate-limited untried.
        hostBackoff.reset();
        // Streaming worker pool: a fixed pool of `concurrency` workers, each
        // pulling the next eligible URL from the frontier as soon as it frees
        // up. No batch barrier — one slow fetch (e.g. a 35s cloud render)
        // never stalls unrelated URLs, and links discovered mid-flight become
        // fetchable immediately. Per-host parallelism + politeness delays are
        // still enforced by the host scheduler inside processUrl.
        const workerCount = Math.max(1, config.concurrency);

        // Watchdog: a single fetch is bounded by per-fetch timeout × retries
        // plus host delays — far below this ceiling. If it still doesn't
        // return, something is wedged (scheduler, DNS, blackholed socket) and
        // we'd otherwise hang the whole audit forever.
        const urlTimeoutMs = urlWatchdogMs(config.timeoutMs);

        // Shared pool state. Fibers in this loop run on a single JS thread,
        // so plain mutation between yields is safe; the dispatch lock below
        // makes the read-check-pop sequence atomic across workers.
        let stopRequested = false;
        // The page limit ends the crawl normally: the post-crawl probes still run (#2445).
        let pageCapReached = false;
        // URLs dispatched to a worker and not yet finished. Each in-flight
        // URL may produce at most one page, so budget checks reserve
        // `pageCount + inFlight` against maxPages — never overshooting even
        // when all workers dispatch near the cap (failures free the budget).
        let inFlight = 0;
        // Zero-success circuit breaker. Finishing this many attempts having
        // stored ZERO pages means the site (or the local page store) is
        // rejecting every page — stop now instead of grinding the whole
        // frontier to the wall-clock backstop, which also keeps dispatching
        // (and, in render mode, paying for) doomed pages. Disarms the instant
        // any page commits, so a healthy site with a few early failures is
        // unaffected. Sized above one worker wave. Guards the systematic
        // per-page failure class (e.g. the #839 source_hash migration gap that
        // made every upsertPage throw).
        const zeroSuccessAbortThreshold = Math.max(8, config.concurrency * 2);
        let attemptsFinished = 0;
        redirectRowsThisRun = 0;
        // Tracks how long we've been waiting on "fetching" rows that no
        // in-process fiber owns (orphaned by a crash/interrupt) — the pool
        // would otherwise spin on sleep indefinitely.
        let stallSince: number | null = null;
        // Batch-popped URLs awaiting dispatch (#314): popped k-at-a-time under
        // the lock to amortize the priority SELECT+UPDATE tx, counted in
        // `inFlight` at pop time, then drained one per dispatch. On interrupt
        // these stay `fetching` like any dying in-flight fetch — the stall
        // watchdog below reclaims orphaned `fetching` rows.
        const dispatchBuffer: FrontierRecord[] = [];

        const dispatchLock = yield* Effect.makeSemaphore(1);

        type Dispatch =
          | { readonly kind: "url"; readonly entry: FrontierRecord }
          | { readonly kind: "wait" }
          | { readonly kind: "done" };

        // Atomically: drain a buffered URL, else check budget and pop a fresh
        // batch (clamped to the remaining maxPages reservation), reserving an
        // in-flight slot per popped URL. Serialized so concurrent workers can't
        // collectively overshoot maxPages on a stale page count.
        const nextDispatch: Effect.Effect<Dispatch, StorageError, never> =
          dispatchLock.withPermits(1)(
            Effect.gen(function* () {
              // Already-popped (already-reserved) URLs dispatch first.
              const buffered = dispatchBuffer.shift();
              if (buffered) {
                return { kind: "url", entry: buffered } as const;
              }

              const attempted = pagesCommitted + pagesRateLimitedThisRun;
              if (attempted >= config.maxPages) {
                logger.debug(
                  "max pages reached",
                  `${attempted}/${config.maxPages}`
                );
                stopRequested = true;
                pageCapReached = true;
                return { kind: "done" } as const;
              }
              // Budget not yet reserved by committed pages or in-flight fetches.
              // Pop at most this many so a batch never overshoots the cap (a
              // failed fetch later frees its reservation).
              const budget = config.maxPages - attempted - inFlight;
              if (budget <= 0) {
                // Budget fully reserved by in-flight fetches — wait for one to
                // free its slot.
                return { kind: "wait" } as const;
              }
              // budget > 0 here; the floor of 1 only guards a misconfigured concurrency <= 0.
              const batchSize = Math.min(
                Math.max(1, config.concurrency),
                budget
              );

              // Cap per host so a single host can't fill the batch while its
              // per-host throttle stalls the extra workers (#440). Floor at 1 so
              // a misconfigured perHostConcurrency <= 0 stays capped (fail safe)
              // instead of silently going uncapped.
              const entries = yield* storage.popNextUrls(
                crawlId,
                batchSize,
                Math.max(
                  1,
                  config.perHostConcurrency,
                  hostBackoff.maxConcurrency()
                )
              );
              const first = entries[0];
              if (!first) {
                if (inFlight > 0) {
                  // Workers are still fetching; they may discover new links.
                  stallSince = null;
                  return { kind: "wait" } as const;
                }
                const fetchingCount = yield* storage.getFetchingCount(crawlId);
                if (fetchingCount === 0) {
                  // Frontier drained and nothing in flight — done!
                  return { kind: "done" } as const;
                }
                // Orphaned "fetching" rows (no fiber in this pool owns them)
                // can never complete — finish with partial results instead of
                // spinning forever.
                stallSince ??= Date.now();
                if (Date.now() - stallSince > urlTimeoutMs) {
                  logger.warn(
                    "crawl stalled",
                    `${fetchingCount} url(s) stuck in fetching state, finishing with partial results`
                  );
                  stopRequested = true;
                  return { kind: "done" } as const;
                }
                return { kind: "wait" } as const;
              }

              stallSince = null;
              inFlight += entries.length;
              // Dispatch the highest-priority entry; buffer the rest in priority
              // order for subsequent lock acquisitions.
              if (entries.length > 1) {
                dispatchBuffer.push(...entries.slice(1));
              }
              return { kind: "url", entry: first } as const;
            })
          );

        // Per-URL watchdog interrupts a wedged fetch and marks it failed so
        // the frontier keeps draining and the crawl ends.
        const processEntry = (
          entry: FrontierRecord
        ): Effect.Effect<void, StorageError, never> =>
          processUrl(crawlId, entry).pipe(
            Effect.timeout(Duration.millis(urlTimeoutMs)),
            Effect.catchTag("TimeoutException", () =>
              Effect.gen(function* () {
                logger.warn(
                  "url watchdog fired",
                  `${entry.normalizedUrl} interrupted after ${urlTimeoutMs}ms`
                );
                yield* storage
                  .getFrontierEntry(crawlId, entry.normalizedUrl)
                  .pipe(
                    Effect.flatMap((row) =>
                      row?.status === "fetching"
                        ? storage.updateFrontierStatus(
                            crawlId,
                            entry.normalizedUrl,
                            "failed",
                            "watchdog timeout"
                          )
                        : Effect.void
                    ),
                    Effect.catchAll(() => Effect.void)
                  );
                // #1822: a wedged entry fetch dies HERE, not in processUrl's
                // fetch-error path, so without this an audit whose root simply
                // never answered fell back to the generic reason instead of
                // saying it timed out. Stats only, and only the failure class:
                // the counters stay with the paths that own them.
                yield* updateStats(crawlId, {
                  rootFailure: auditFailureDetail({
                    code: "timeout",
                    host: failureHostOf(entry.normalizedUrl),
                    detail: `no response within ${urlTimeoutMs}ms`,
                    source: failureSourceFor(entry.source),
                  }),
                }).pipe(Effect.catchAll(() => Effect.void));
              })
            ),
            Effect.catchAll((error) => {
              // #403: a store that cannot be written (read-only, not a
              // database, disk full) fails every page the same way. Dropping
              // them one by one ended the audit as "No pages were crawled";
              // end the crawl with the store's own error instead.
              if (
                error._tag === "StorageError" &&
                isPermanentStorageError(error)
              ) {
                logger.warn("local store failed", error.message);
                return Effect.fail(error);
              }
              logger.debug("process error", entry.normalizedUrl, error.message);
              processFailure ??= auditFailureDetail({
                code: "unknown",
                host: failureHostOf(entry.normalizedUrl),
                detail:
                  error._tag === "StorageError"
                    ? `a page could not be saved to the local store (${storageFailureSummary(error)})`
                    : `a page could not be processed (${error.message})`,
                source: failureSourceFor(entry.source),
              });
              return storage
                .updateFrontierStatus(
                  crawlId,
                  entry.normalizedUrl,
                  "failed",
                  error.message
                )
                .pipe(Effect.catchAll(() => Effect.void));
            })
          );

        const worker: Effect.Effect<void, StorageError, never> = Effect.gen(
          function* () {
            while (true) {
              // Check if stopped (in-flight fetches in other workers finish)
              if (!isRunning || stopRequested) {
                return;
              }

              // Check if paused
              if (isPaused) {
                yield* Effect.sleep(Duration.millis(100));
                continue;
              }

              const dispatch = yield* nextDispatch;
              if (dispatch.kind === "done") {
                return;
              }
              if (dispatch.kind === "wait") {
                yield* Effect.sleep(Duration.millis(50));
                continue;
              }

              // Crawl-wide rate-limit pause (#1829), observed BEFORE the per-URL
              // watchdog arms below. One 429 from this host parks every worker
              // aimed at it for the backoff window; other hosts are untouched.
              yield* awaitHostBackoff(dispatch.entry.normalizedUrl);
              // The wait above can span minutes, so stop() may have landed while
              // this worker slept. Without this re-check it would start one more
              // fetch after the crawl was asked to stop and only unwind on the
              // grace timer.
              if (!isRunning || stopRequested) {
                inFlight--;
                return;
              }

              yield* processEntry(dispatch.entry).pipe(
                Effect.ensuring(
                  Effect.sync(() => {
                    inFlight--;
                  })
                )
              );

              // Trip the zero-success breaker after the attempt settles (so a
              // page committed this round disarms it). pagesCommitted is bumped
              // by processUrl on a successful store.
              attemptsFinished++;
              if (
                !stopRequested &&
                pagesCommitted === 0 &&
                attemptsFinished - redirectRowsThisRun >=
                  zeroSuccessAbortThreshold
              ) {
                stopRequested = true;
                logger.warn(
                  "crawl aborted",
                  `${attemptsFinished} pages attempted, none stored, the site or local page store is rejecting every page; stopping instead of draining the frontier`
                );
              }
            }
          }
        );

        // Run the pool; workers exit individually when the frontier is
        // drained, maxPages is reached, or the crawl is stopped.
        const pool = Effect.all(
          Array.from({ length: workerCount }, () => worker),
          { concurrency: "unbounded", discard: true }
        );

        // Hard-cap the crawl on stop() (#923): the backstop timer sets
        // isRunning=false so idle workers exit at their loop-top check, but a
        // worker wedged INSIDE an in-flight fetch is only unwound by the ~180s
        // per-URL watchdog — a second multiple of the wall-clock budget. Race
        // the pool against "stop signalled + a bounded grace window"; if that
        // wins, the pool is interrupted, tearing down every in-flight fiber
        // (each releases its host slot via Effect.ensuring). Normal completion
        // wins the race well before the grace elapses, so unwedged crawls are
        // unaffected.
        const stopGuard = Effect.zipRight(
          Deferred.await(runStopSignal),
          Effect.sleep(Duration.millis(config.stopGraceMs))
        );
        yield* Effect.raceFirst(pool, stopGuard);

        // The crawl drained on its own (not stopped): ask for the configured pages it did not reach (#1428).
        if (isRunning && (!stopRequested || pageCapReached))
          yield* probeConfiguredPages(crawlId);
        else if ((config.configuredPagePaths?.length ?? 0) > 0) {
          logger.debug(
            "configured pages not probed",
            "the crawl was stopped (a --max-duration or a manual stop), so the configured pages it did not reach were not requested"
          );
          yield* recordNotRequested(crawlId, "crawl-stopped");
        }
        yield* recordNotRequested(crawlId, "excluded-by-config");

        // Crawl loop exited. Distinguish a clean drain from a backstop
        // hard-interrupt (#969): stop() clears isRunning before it can win the
        // grace race OR make idle workers exit at their loop-top check, so
        // isRunning===false here means the loop was cut short mid-frontier, not
        // that the whole site was crawled. (The epilogue itself only clears
        // isRunning below, after this write, so nothing else can have cleared it
        // yet.) Give that its own terminal status so a direct CrawlStorage
        // consumer can't read a partial crawl as "completed". Both backstop
        // callers — the CLI controller and audit-engine's cloud-runner — still
        // overwrite this from their own crawlPhaseStopped flag right after
        // start() returns, so their behavior is unchanged.
        const wasStopped = !isRunning;
        // Every page was fetched and then lost locally: give the empty audit
        // that cause instead of none (#403). A fetch failure, when there was
        // one, already names the better reason and is kept.
        if (pagesCommitted === 0 && !rootFailure && processFailure) {
          yield* updateStats(crawlId, { rootFailure: processFailure });
        }
        // #2250: a one-page crawl whose only page is a 2xx interstitial or empty
        // shell is not the site. Recorded as a blocked seed so it takes the same
        // path as a hard block: status `blocked`, no score.
        if (!wafBlocked?.seed && seedNormalizedUrl) {
          const seedUrl = seedNormalizedUrl;
          const pageTotal = yield* storage.getPageCount(crawlId);
          if (pageTotal === 1) {
            const seedPage = yield* storage.getPage(crawlId, seedUrl);
            const soft = seedPage
              ? detectSoftChallengeEntry(seedPage.status, seedPage.html)
              : null;
            if (seedPage && soft?.detected) {
              wafBlocked = addWafBlockedPage(
                wafBlocked,
                wafBlockedPage({
                  url: seedPage.normalizedUrl,
                  status: seedPage.status,
                  provider: null,
                  providerId: null,
                  signal: soft.signal ?? "challenge page",
                }),
                true
              );
              yield* updateStats(crawlId, {});
            }
          }
        }
        const stats = yield* storage.getStats(crawlId);
        const durationMs = Date.now() - startTime;

        yield* storage.updateCrawl(crawlId, {
          status: wasStopped ? "stopped" : "completed",
          completedAt: Date.now(),
        });

        yield* emit({
          type: "completed",
          stats: stats ?? {
            pagesTotal: 0,
            pagesFetched: 0,
            pagesFailed: 0,
            pagesSkipped: 0,
            pagesUnchanged: 0,
            linksTotal: 0,
            imagesTotal: 0,
            bytesTotal: 0,
            avgLoadTimeMs: 0,
          },
          durationMs,
          timestamp: Date.now(),
        });

        // Log crawl completion (file-only, use debug level)
        logger.debug("crawl completed", {
          crawlId,
          durationMs,
          pagesFetched: stats?.pagesFetched ?? 0,
          pagesFailed: stats?.pagesFailed ?? 0,
          pagesSkipped: stats?.pagesSkipped ?? 0,
          bytesTotal: stats?.bytesTotal ?? 0,
        });

        isRunning = false;
      });

    // ----------------------------------------
    // Crawler Methods
    // ----------------------------------------

    /**
     * Detect and follow both HTTP and client-side redirects
     * Returns the final URL after following up to MAX_REDIRECTS hops
     */
    const detectRedirects = (
      targetUrl: string,
      budget?: PhaseBudget
    ): Effect.Effect<string, never, never> =>
      Effect.promise(async () => {
        // `settledUrl` is the last URL that actually served a response, so every
        // exit below can fall back to it. `currentUrl` cannot: after a
        // client-side redirect it holds a page-supplied target we have not
        // fetched yet, and handing that back as the crawl's seed would let a
        // meta-refresh reroute the audit on the strength of a later timeout.
        let settledUrl = targetUrl;
        seedProbeBlock = undefined;
        try {
          const MAX_REDIRECTS = 10;
          const REDIRECT_TIMEOUT_MS = 10_000;
          const REDIRECT_TOTAL_BUDGET_MS = 30_000;
          // The whole chain is worth this many full request timeouts and no
          // more. Deliberately well under MAX_REDIRECTS: ten individually
          // bounded hops still add up to 100s on a slow origin, and this runs
          // BEFORE the crawl emits `started`, so an overrun doesn't read as "the
          // crawl was slow" — it reads as a crawl that never began (#1699).
          const REDIRECT_BUDGET_HOPS = 3;
          // Seed resolution is a crawl request like any other, so it honors the
          // crawl's own per-request timeout when that is tighter (the 30s
          // default leaves the 10s ceiling, and so the 30s chain budget, in
          // place).
          const hopTimeoutMs = Math.max(
            1,
            Math.min(REDIRECT_TIMEOUT_MS, config.timeoutMs)
          );
          // Seed resolution is the preamble's first stage, so the phase budget
          // caps the chain too — and every millisecond spent here is one the
          // root probes downstream no longer have (squirrelscan/repo#1733).
          const deadline = Math.min(
            Date.now() +
              Math.min(
                REDIRECT_TOTAL_BUDGET_MS,
                hopTimeoutMs * REDIRECT_BUDGET_HOPS
              ),
            budget?.deadlineAt ?? Number.POSITIVE_INFINITY
          );
          let currentUrl = targetUrl;
          const visited = new Set<string>();
          // The seed probe goes out through the crawl's own egress policy, hop
          // by hop (manual redirects), the same policy every page fetch uses.
          // repo#3430: with the crawl's own hosts pinned, a seed name, or a
          // redirect, that resolves to a link-local or metadata address is
          // never requested. repo#3336: unpinned (opted out, an environment
          // proxy, a transport that pins) the own hosts go out by name as the
          // crawl sends them, and an HTTP or client-side (meta refresh, script)
          // hop anywhere else is still vetted, so a start URL cannot steer the
          // probe to the metadata service either. Its final URL is the logical
          // one the chain reached, never the pinned address it connected to.
          // #819: an own-site-only (offline) crawl holds the seed's redirects to the
          // site the same way. Undefined only when the user named such an
          // address as the site, which is theirs to audit.
          const seedEgress = egressFor(targetUrl);
          const seedSend = seedEgress
            ? egressGuardedSend(fetchUndecoded, seedEgress)
            : undefined;
          let guardedFinalUrl: string | undefined;

          for (let i = 0; i < MAX_REDIRECTS; i++) {
            const remainingMs = deadline - Date.now();
            if (remainingMs <= 0) {
              logger.debug("redirect budget exhausted, stopping", currentUrl);
              break;
            }

            // Prevent loops
            if (visited.has(currentUrl)) {
              logger.debug("redirect loop detected, stopping", currentUrl);
              break;
            }
            visited.add(currentUrl);

            const hopUrl = currentUrl;
            guardedFinalUrl = undefined;
            const redirectTo = await withRequestDeadline(
              Math.min(hopTimeoutMs, remainingMs),
              // Undecoded (#2717): `redirect: "follow"` carries it to every
              // hop, and the capped read below decodes within its cap.
              (signal) =>
                seedSend
                  ? safeRedirectFetch(
                      hopUrl,
                      {
                        method: "GET",
                        signal,
                        ...(config.userAgent
                          ? { headers: { "User-Agent": config.userAgent } }
                          : {}),
                      },
                      seedSend
                    ).then(({ response, finalUrl }) => {
                      guardedFinalUrl = finalUrl;
                      return response;
                    })
                  : fetchUndecoded(hopUrl, {
                      method: "GET",
                      signal,
                      redirect: "follow",
                      // Identify as the crawl does (squirrelscan/repo#1899). This was
                      // the only request in the whole crawl going out under the
                      // runtime's default agent, and origins behind a WAF refuse
                      // that agent — with a 403 that carries no `Location`, which
                      // this loop then reads as "the seed does not redirect". The
                      // base gets pinned to the seed, every `www.` link goes
                      // cross_domain, and the audit is one page.
                      //
                      // The crawl's own `config.headers` deliberately do NOT ride
                      // along: `redirect: "follow"` hands them to whatever origin
                      // the chain lands on, and a custom header may be a credential
                      // (#1395). The agent is not a secret; the rest are.
                      //
                      // Only when there is one to send. A header object built from
                      // an absent value does not omit the header, it sends the
                      // string "undefined", and an empty one asks the origin to
                      // treat the request as agentless — the very thing being fixed.
                      ...(config.userAgent
                        ? { headers: { "User-Agent": config.userAgent } }
                        : {}),
                    }),
              // The deadline stays armed for the whole callback, so the body
              // read below is bounded too — before #1699 the timer was cleared
              // as soon as the headers landed and a stalled body hung here
              // forever, with no `started` event ever reaching the caller.
              async (response) => {
                // Headers are in, so this URL demonstrably serves — bank it
                // BEFORE the body read, which is the step that can still time
                // out. response.url is post-redirect; the fallback covers
                // runtimes and mocks that leave it empty.
                const served = guardedFinalUrl ?? (response.url || hopUrl);
                settledUrl = served;

                // A refusal is not an answer (squirrelscan/repo#1899). A 403 or
                // 429 carries no `Location`, so the loop below reads it as "this
                // URL does not redirect" and the crawl's base is pinned here.
                // The value is the same either way — there is no second URL to
                // fall back to — so this says so out loud rather than changing
                // it: an audit that turns out to be about the wrong half of an
                // apex/www pair has one line naming the reason. `isInScope`'s
                // apex/www rule is the recovery; this is the diagnosis.
                //
                // 4xx/5xx only. `response.ok` is also false for a 3xx that
                // `redirect: "follow"` declined to follow (a `Location`-less
                // 302), which is a different thing from an origin refusing us.
                if (response.status >= 400 && served === hopUrl) {
                  logger.warn(
                    "seed redirect probe refused",
                    `${hopUrl} answered ${response.status}; the crawl base stays pinned to it`
                  );
                  if (
                    hopUrl === targetUrl &&
                    WAF_BLOCK_STATUS_CODES.has(response.status)
                  ) {
                    const refusedBody = await readBodyCapped(
                      response,
                      DEFAULT_MAX_DOCUMENT_BODY_BYTES
                    ).catch(() => "");
                    const verdict = classifyWafResponse({
                      status: response.status,
                      headers: {
                        server: response.headers.get("server"),
                        cfCacheStatus: response.headers.get("cf-cache-status"),
                        xCache: response.headers.get("x-cache"),
                        raw: response.headers,
                      },
                      html: refusedBody,
                    });
                    if (verdict.verdict === "blocked") {
                      seedProbeBlock = {
                        status: response.status,
                        block: verdict,
                      };
                    }
                  }
                  return undefined;
                }

                // Check if HTTP redirect occurred
                if (served !== hopUrl) {
                  logger.debug("HTTP redirect", hopUrl, "→", served);
                  // Nothing here reads the body, so release the connection
                  // rather than leaving a response half-consumed per hop.
                  await response.body?.cancel().catch(() => {});
                  return served;
                }

                // Check for client-side redirects (meta refresh, JS)
                const contentType = response.headers.get("content-type") || "";
                if (!contentType.includes("text/html")) {
                  await response.body?.cancel().catch(() => {});
                  return undefined;
                }

                // Runs during seed redirect resolution, before the crawl has any
                // size limits of its own, so this read needs its own bound.
                const html = await readBodyCapped(
                  response,
                  DEFAULT_MAX_DOCUMENT_BODY_BYTES
                );
                const clientRedirect = findClientRedirects(html, hopUrl);

                if (clientRedirect && clientRedirect !== hopUrl) {
                  logger.debug(
                    "client-side redirect",
                    hopUrl,
                    "→",
                    clientRedirect
                  );
                  return clientRedirect;
                }

                // No more redirects
                return undefined;
              }
            );

            if (redirectTo === undefined) break;
            currentUrl = redirectTo;
          }

          return settledUrl;
        } catch (error) {
          // Log error before falling back
          logger.debug("redirect detection failed", targetUrl, error);
          return settledUrl;
        }
      });

    /**
     * The `configured-pages` probe (#1428): each concrete path an E-E-A-T rule is configured with that the
     * crawl did not reach is requested once, after the crawl, so the rule can tell a page that exists but is
     * not linked from a page that is missing. Same gate as the other probes (per-host limits, egress policy),
     * robots.txt honoured when the crawl honours it, and a path the crawl's own scope refuses is not
     * requested. The answer is a probe record on the well-known row: never a page, so no rule audits it.
     */
    /**
     * Records the E-E-A-T candidate paths that were not requested (#2445), so the rules report them as not
     * checked instead of missing. `excluded-by-config`: configured and built-in candidates the crawl scope
     * refuses. `crawl-stopped`: configured paths the crawl never reached before it was stopped.
     */
    const recordNotRequested = (
      crawlId: string,
      reason: "excluded-by-config" | "crawl-stopped"
    ): Effect.Effect<void, StorageError, never> =>
      Effect.gen(function* () {
        // Probes off: no well-known row, or the ax/* check names would change.
        if (config.discoveryProbes && config.discoveryProbes.length === 0)
          return;
        const candidates = [
          ...new Set([
            ...(config.configuredPagePaths ?? []),
            ...(reason === "excluded-by-config"
              ? (config.eeatCandidatePaths ?? [])
              : []),
          ]),
        ];
        const paths: string[] = [];
        for (const path of candidates) {
          const { normalized, decision } = normalizeAndCheckScope(
            new URL(path, baseUrl).toString()
          );
          // A stopped crawl reports a path its scope refuses as excluded, the more specific reason.
          if (
            reason === "excluded-by-config"
              ? decision.allowed
              : !decision.allowed
          )
            continue;
          if (!normalized || (yield* storage.hasPage(crawlId, normalized)))
            continue;
          paths.push(path);
        }
        if (paths.length === 0) return;
        const existing = yield* storage.getWellKnownProbe(crawlId);
        const kept = (existing?.probes ?? []).filter(
          (p) => !(p.configuredPage && paths.includes(p.path))
        );
        yield* storage.setWellKnownProbe(crawlId, {
          probes: [
            ...kept,
            ...paths.map((path) => notRequestedProbe(baseUrl, path, reason)),
          ],
          fetchedAt: existing?.fetchedAt ?? Date.now(),
        });
      });

    const probeConfiguredPages = (
      crawlId: string
    ): Effect.Effect<void, StorageError, never> =>
      Effect.gen(function* () {
        const selected = config.discoveryProbes;
        if (selected && !selected.includes("configured-pages")) return;
        const wanted = [...new Set(config.configuredPagePaths ?? [])];
        if (wanted.length === 0) return;
        const targets: string[] = [];
        for (const path of wanted) {
          const { normalized, decision } = normalizeAndCheckScope(
            new URL(path, baseUrl).toString()
          );
          if (!normalized || !decision.allowed) continue;
          if (yield* storage.hasPage(crawlId, normalized)) continue;
          targets.push(path);
        }
        if (targets.length === 0) return;
        const interrupted = new AbortController();
        const budget = createPhaseBudget(
          discoveryBudgetMs(config.timeoutMs, config.discoveryDeadlineAt),
          Date.now(),
          // The crawl's refusal log, so a block signal seen earlier stops these requests too (#1655).
          crawlRefusals,
          crawlEgress
        );
        const gate = probeGate(budget, interrupted.signal);
        const probes = yield* Effect.all(
          targets.map((path) =>
            probeConfiguredPage(baseUrl, path, config.userAgent, {
              customHeaders: customHeadersFor(baseUrl),
              budget,
              gate,
              ...(config.respectRobots && robots
                ? { robotsAllows: (url: string) => robots!.isAllowed(url) }
                : {}),
            })
          ),
          { concurrency: "unbounded" }
        ).pipe(
          Effect.onInterrupt(() => Effect.sync(() => interrupted.abort()))
        );
        // Appended to the well-known row (one request per path, so a path is never recorded twice).
        const existing = yield* storage.getWellKnownProbe(crawlId);
        const kept = (existing?.probes ?? []).filter(
          (p) => !(p.configuredPage && targets.includes(p.path))
        );
        yield* storage.setWellKnownProbe(crawlId, {
          probes: [...kept, ...probes],
          fetchedAt: existing?.fetchedAt ?? Date.now(),
        });
      });

    /**
     * The discovery probes (#409): every root request the preamble sends besides
     * robots.txt, the seed and sitemap discovery. `config.discoveryProbes` picks
     * which go out (unset = all), and each goes through the per-host throttle. A
     * probe that is not sent stores nothing, so the rules that read it report
     * "not checked" rather than a missing file.
     */
    const sendDiscoveryProbes = (
      crawlId: string,
      preamble: PhaseBudget
    ): Effect.Effect<void, StorageError, never> => {
      const interrupted = new AbortController();
      return Effect.gen(function* () {
        const selected = config.discoveryProbes;
        const wants = (probe: DiscoveryProbe): boolean =>
          !selected || selected.includes(probe);
        const gate = probeGate(preamble, interrupted.signal);
        if (selected && selected.length === 0) {
          logger.debug(
            "discovery probes off",
            "no llms, markdown, well-known, agent or RSL requests"
          );
        }

        // The allowlist over the path-shaped probes (#1655). A probe the rules selected but the
        // allowlist left out is not sent; it stores a "path not approved" record instead.
        const approvedPaths = config.discoveryProbePaths
          ? new Set(config.discoveryProbePaths)
          : null;
        const approved = (path: string): boolean =>
          !approvedPaths || approvedPaths.has(path);
        const notApproved: WellKnownProbe[] = [];

        // llms.txt + llms-full.txt at the root once, independent of robots. /llms-full.txt only
        // rides along with /llms.txt: the rule reads it as a note on the file it reports.
        const llmsApproved = approved(LLMS_TXT_PATHS[0]);
        if (wants("llms-txt") && !llmsApproved) {
          notApproved.push(notApprovedProbe(baseUrl, LLMS_TXT_PATHS[0]));
        }
        if (wants("llms-txt") && llmsApproved) {
          const llms = yield* fetchLlmsTxt(
            baseUrl,
            config.userAgent,
            customHeadersFor(baseUrl),
            preamble,
            gate,
            {
              fetchFull: approved(LLMS_TXT_PATHS[1]),
              pathLocked: approvedPaths !== null,
            }
          );
          // null: the budget ran out first. No row, so the rule says "not checked".
          if (llms) {
            yield* storage.setLlmsTxt(crawlId, {
              llmsTxt: {
                url: llms.llmsTxt.url,
                exists: llms.llmsTxt.exists,
                content: llms.llmsTxt.content,
                sizeBytes: llms.llmsTxt.sizeBytes,
              },
              llmsFullTxt: {
                url: llms.llmsFullTxt.url,
                exists: llms.llmsFullTxt.exists,
                content: llms.llmsFullTxt.content,
                sizeBytes: llms.llmsFullTxt.sizeBytes,
              },
              fetchedAt: Date.now(),
            });
          }
        }

        // Homepage markdown content-negotiation + .md variant once.
        if (wants("markdown")) {
          const markdown = yield* probeMarkdownResponse(
            baseUrl,
            config.userAgent,
            customHeadersFor(baseUrl),
            preamble,
            gate
          );
          if (markdown) {
            yield* storage.setMarkdownProbe(crawlId, {
              ...markdown,
              fetchedAt: Date.now(),
            });
          }
        }

        // Homepage access under AI-crawler UAs, ahead of the 20-path sweep:
        // ax/agent-blocking is the heaviest probe reader (weight 3), so on a
        // slow host it should be the last to lose its budget, not the first.
        if (wants("agent-access")) {
          const agentAccess = yield* probeAgentAccess(
            baseUrl,
            config.userAgent,
            customHeadersFor(baseUrl),
            preamble,
            gate,
            { allTokens: config.agentAccessAllTokens === true }
          );
          yield* storage.setAgentAccess(crawlId, {
            ...agentAccess,
            fetchedAt: Date.now(),
          });
        }

        // Well-known and agent files, then RSL licensing.
        const wellKnownPaths = WELL_KNOWN_PATHS.filter(wants);
        const sentPaths = wellKnownPaths.filter(approved);
        for (const path of wellKnownPaths) {
          if (!approved(path))
            notApproved.push(notApprovedProbe(baseUrl, path));
        }
        if (sentPaths.length > 0 || notApproved.length > 0) {
          const wellKnown =
            sentPaths.length > 0
              ? yield* probeWellKnown(
                  baseUrl,
                  config.userAgent,
                  customHeadersFor(baseUrl),
                  preamble,
                  {
                    paths: sentPaths,
                    gate,
                    pathLocked: approvedPaths !== null,
                  }
                )
              : { probes: [] };
          yield* storage.setWellKnownProbe(crawlId, {
            probes: [...wellKnown.probes, ...notApproved],
            fetchedAt: Date.now(),
          });
        }

        if (wants("rsl")) {
          const rsl = yield* fetchRslLicensing(
            baseUrl,
            config.userAgent,
            config.headers,
            preamble,
            gate,
            getHeaderScope(),
            // The robots.txt the crawl already read (#422), when it read one.
            robots
              ? {
                  answered:
                    robots.data.exists || robots.data.errors.length === 0,
                  content: robots.data.content ?? "",
                  linkHeader: robots.linkHeader ?? null,
                }
              : undefined
          );
          if (rsl)
            yield* storage.setRsl(crawlId, { ...rsl, fetchedAt: Date.now() });
        }
      }).pipe(Effect.onInterrupt(() => Effect.sync(() => interrupted.abort())));
    };

    /**
     * One GET of the seed's www/apex twin (#2257), through the same egress policy as the
     * seed probe. Returns the URL it settled on when it answered 2xx with HTML that is not
     * itself a challenge page, else null.
     */
    const probeSeedTwin = (
      twinUrl: string
    ): Effect.Effect<string | null, never, never> =>
      Effect.promise(async () => {
        try {
          const egress = egressFor(twinUrl);
          const send = egress
            ? egressGuardedSend(fetchUndecoded, egress)
            : undefined;
          let guardedFinalUrl: string | undefined;
          const timeoutMs = Math.max(1, Math.min(10_000, config.timeoutMs));
          const headers = config.userAgent
            ? { "User-Agent": config.userAgent }
            : undefined;
          return await withRequestDeadline(
            timeoutMs,
            (signal) =>
              send
                ? safeRedirectFetch(
                    twinUrl,
                    { method: "GET", signal, ...(headers ? { headers } : {}) },
                    send
                  ).then(({ response, finalUrl }) => {
                    guardedFinalUrl = finalUrl;
                    return response;
                  })
                : fetchUndecoded(twinUrl, {
                    method: "GET",
                    signal,
                    redirect: "follow",
                    ...(headers ? { headers } : {}),
                  }),
            async (response) => {
              const served = guardedFinalUrl ?? (response.url || twinUrl);
              const contentType = response.headers.get("content-type") || "";
              if (
                response.status < 200 ||
                response.status >= 300 ||
                !contentType.includes("text/html") ||
                isOffSiteFinalUrl(twinUrl, served)
              ) {
                await response.body?.cancel().catch(() => {});
                return null;
              }
              const html = await readBodyCapped(
                response,
                DEFAULT_MAX_DOCUMENT_BODY_BYTES
              );
              const verdict = classifyWafResponse({
                status: response.status,
                headers: {
                  server: response.headers.get("server"),
                  cfCacheStatus: response.headers.get("cf-cache-status"),
                  xCache: response.headers.get("x-cache"),
                  raw: response.headers,
                },
                html,
              });
              return verdict.verdict === "blocked" ? null : served;
            }
          );
        } catch (error) {
          logger.debug("seed twin probe failed", twinUrl, error);
          return null;
        }
      });

    const start = (
      targetUrl: string,
      originalUrl?: string
    ): Effect.Effect<string, CrawlerError | StorageError, never> =>
      Effect.gen(function* () {
        stopRequestedEarly = false;
        // One wall-clock budget for the whole preamble, armed before the first
        // request of the crawl. See PREAMBLE_TOTAL_BUDGET_MS.
        //
        // Scoped to this call deliberately. Callers that pre-resolve the seed
        // (the CLI controllers, the cloud runtime) spend a separate redirect
        // allowance before they ever reach here — that duplicate resolution is
        // #1727's to remove, and handing it THIS budget would be worse: the
        // caller's own work between the two sits inside the window, so a slow
        // local storage lookup could arrive here with the budget already spent
        // and silently skip every probe on a perfectly healthy origin.
        //
        // The log rides on the budget so every root probe can note a request the
        // site refused; persisted below so the rules say "refused", not "absent".
        const refusals = new RefusalLog(targetUrl);
        crawlRefusals = refusals;
        const seedPhase = createPhaseBudget(
          discoveryBudgetMs(config.timeoutMs, config.discoveryDeadlineAt),
          Date.now(),
          refusals
        );

        // Follow redirects to get final URL (both HTTP and client-side)
        // A targeted run (#1777) asks for exactly the URLs it was given: the start URL is the site's base,
        // not a page to request, so its redirect is not probed (give the final host).
        const rawFinalTargetUrl = isTargetedRun()
          ? targetUrl
          : yield* detectRedirects(targetUrl, seedPhase);
        // SECURITY (#1396) defense-in-depth: detectRedirects follows client-side
        // redirects (meta refresh / JS) whose target is page-controlled.
        // findMetaRefresh / findJavaScriptRedirect already restrict to
        // http/https, but re-validate before we derive the crawl's baseUrl
        // origin from it — a non-http(s) target would make `new URL(...).origin`
        // an opaque "null" origin and corrupt the whole crawl. Scheme-only:
        // internal/private hosts stay allowed.
        let finalTargetUrl = isHttpOrHttpsUrl(rawFinalTargetUrl)
          ? rawFinalTargetUrl
          : targetUrl;
        // Use provided originalUrl or fall back to targetUrl for backwards compat
        const typedSeedUrl = originalUrl || targetUrl;
        let userProvidedUrl = typedSeedUrl;

        if (finalTargetUrl !== targetUrl) {
          logger.debug(
            "final URL after redirects",
            targetUrl,
            "→",
            finalTargetUrl
          );
        }

        // SECURITY (#1418): the crawl's base is pinned to the SEED the user
        // asked for. A seed redirect is adopted only when it stays on the seed's
        // own site (same registrable domain + port); one that leaves it is
        // refused and the seed is crawled instead.
        //
        // Every root probe below (robots.txt, llms.txt, sitemap discovery, the
        // .well-known / agent-manifest / markdown sweep) is built from `baseUrl`,
        // and `baseUrl` is also the report's `baseUrl` and the crawl's scope
        // anchor. Re-basing onto a redirect target therefore turns one followed
        // redirect into a full discovery sweep of a site the user never named,
        // and files that site's content under the seed's name.
        //
        // `userProvidedUrl`, not `targetUrl`, is the seed: callers (the CLI)
        // resolve redirects themselves and pass the already-resolved URL as
        // `targetUrl` with the user's own URL as `originalUrl`.
        let seedResolution = resolveSeedRedirect(
          userProvidedUrl,
          finalTargetUrl
        );

        // #2257: the seed host served a bot challenge, but its www/apex twin may
        // answer normally. The engine already treats the two as one site, so
        // re-seed from the twin rather than fail an audit whose site is reachable.
        // Both challenged (or no twin) leaves everything as it was: the audit
        // fails as blocked.
        seedTwin = undefined;
        const refusal = seedProbeBlock;
        if (refusal && !isTargetedRun() && !seedResolution.offSite) {
          const twinUrl = seedTwinUrl(seedResolution.seedUrl);
          const twinFinal = twinUrl ? yield* probeSeedTwin(twinUrl) : null;
          if (twinFinal) {
            const fromHost = new URL(seedResolution.seedUrl).host;
            const twinResolution = resolveSeedRedirect(twinUrl!, twinFinal);
            const toHost = new URL(twinResolution.baseUrl).host;
            seedTwin = {
              fromHost,
              toHost,
              status: refusal.status,
              provider: refusal.block.provider,
              signal: refusal.block.signal ?? "challenge page",
              reason:
                `${fromHost} served a bot challenge (${refusal.status}` +
                `${refusal.block.provider ? `, ${refusal.block.provider}` : ""}), ` +
                `so the audit ran on ${toHost}, which answered normally`,
            };
            logger.warn("seed twin fallback", seedTwin.reason);
            userProvidedUrl = twinUrl!;
            finalTargetUrl = twinFinal;
            seedResolution = twinResolution;
          }
        }
        baseUrl = seedResolution.baseUrl;
        headerSeed = userProvidedUrl;
        crawlEgress = egressFor(baseUrl);
        // The same budget and refusal log, now with the crawl's egress policy.
        const preamble: PhaseBudget = crawlEgress
          ? { ...seedPhase, egress: crawlEgress }
          : seedPhase;
        if (seedResolution.offSite) {
          logger.warn(
            "off-site redirect refused",
            `${userProvidedUrl} → ${finalTargetUrl} leaves the seed's site; auditing ${baseUrl} instead`
          );
        }

        // Reset breadth-first state for new crawl
        prefixStats.clear();
        pendingDepth1Count = 0;

        // A crawler instance can start more than one crawl, and the base moves
        // with each; the previous crawl's report must not silence this one.
        seedBaseMismatchReported = false;

        // Reset pattern stats for new crawl
        clearPatternStats(patternStats);

        // Create crawl session. `seedUrl` records where the seed's redirects
        // RESOLVED to, which is not necessarily what we crawl — when its origin
        // differs from `baseUrl` the redirect was refused as off-site and the
        // seed itself was crawled. That comparison is how consumers surface the
        // redirect without the base ever moving.
        const crawlId = yield* storage.createCrawl({
          baseUrl,
          seedUrl: finalTargetUrl,
          originalUrl: typedSeedUrl,
          startedAt: Date.now(),
          status: "running",
          config: {
            maxPages: config.maxPages,
            concurrency: config.concurrency,
            perHostConcurrency: config.perHostConcurrency,
            delayMs: config.delayMs,
            perHostDelayMs: config.perHostDelayMs,
            maxBackoffMs: config.maxBackoffMs,
            timeoutMs: config.timeoutMs,
            userAgent: config.userAgent,
            // Always recorded ("" = matched on userAgent), so a resumed crawl and
            // the analysis after it read the group this crawl was matched as.
            robotsUserAgent: config.robotsUserAgent ?? "",
            followRedirects: config.followRedirects,
            respectRobots: config.respectRobots,
            incremental: config.incremental,
            include: config.include,
            exclude: config.exclude,
            allowQueryParams: config.allowQueryParams,
            dropQueryPrefixes: config.dropQueryPrefixes,
            allowedDomains: config.allowedDomains,
            ...(config.noCache ? { noCache: true } : {}),
            ...(isTargetedRun()
              ? { targetUrls: config.targetUrls!.slice(0, MAX_TARGET_URLS) }
              : {}),
            ...(isTargetedRun() && (config.compareUrls?.length ?? 0) > 0
              ? { compareUrls: config.compareUrls!.slice(0, MAX_TARGET_URLS) }
              : {}),
          },
          stats: {
            pagesTotal: 0,
            pagesFetched: 0,
            pagesFailed: 0,
            pagesSkipped: 0,
            pagesUnchanged: 0,
            linksTotal: 0,
            imagesTotal: 0,
            bytesTotal: 0,
            avgLoadTimeMs: 0,
          },
        });

        currentCrawlId = crawlId;
        isRunning = !stopRequestedEarly;
        isPaused = false;

        yield* emit({
          type: "started",
          crawlId,
          baseUrl,
          timestamp: Date.now(),
        });

        // Log crawl start with config (file-only, use debug level)
        logger.debug("crawl started", {
          crawlId,
          baseUrl,
          maxPages: config.maxPages,
          concurrency: config.concurrency,
          perHostConcurrency: config.perHostConcurrency,
          delayMs: config.delayMs,
          incremental: config.incremental,
          respectRobots: config.respectRobots,
        });

        // Fetch robots.txt — ALWAYS, regardless of respectRobots (#790):
        // sitemap discovery and the crawl/robots-txt rule need it. Only
        // Disallow enforcement and Crawl-delay honoring are conditional.
        const robotsResult = yield* Effect.either(
          fetchRobots(
            baseUrl,
            config.userAgent,
            true,
            customHeadersFor(baseUrl),
            preamble,
            config.robotsUserAgent
          )
        );
        if (robotsResult._tag === "Right") {
          robots = robotsResult.right;

          // Store robots.txt data
          yield* storage.setRobotsTxt(crawlId, {
            url: `${baseUrl}/robots.txt`,
            exists: robotsResult.right.data.exists,
            content: robotsResult.right.data.content,
            sizeBytes: robotsResult.right.data.sizeBytes,
            sitemaps: robotsResult.right.data.sitemaps,
            fetchedAt: Date.now(),
            // Keeps "never got an answer" distinguishable from a confirmed 404
            // so the robots-txt rule does not report a missing file it never
            // established was missing (squirrelscan/repo#1733).
            error: robotsResult.right.data.errors[0] ?? null,
          });
        }

        // A targeted run (#1777) stops here: robots.txt is fetched (and honoured), nothing else is asked
        // for. No discovery probes, no sitemaps, no links; only the listed URLs, through the same scope,
        // robots and length checks as any URL, each refusal kept with its reason.
        if (isTargetedRun()) {
          // The comparison set (#2096) is fetched like a target, once: a URL in both lists is one row.
          const compareUrls = (config.compareUrls ?? []).slice(
            0,
            MAX_TARGET_URLS
          );
          const all = [...(config.targetUrls ?? []), ...compareUrls];
          // Bounded input: the list is cut at MAX_TARGET_URLS and the rest only counted.
          const targets = all.slice(0, MAX_TARGET_URLS);
          const overLimit = Math.max(0, all.length - targets.length);
          yield* storage.updateStats(crawlId, {
            targetedRun: true,
            ...(compareUrls.length > 0 ? { comparisonRun: true } : {}),
            linkDiscoveryOff: true,
            ...(overLimit > 0 ? { targetsOverLimit: overLimit } : {}),
          });
          const skippedRow = (key: string, rawUrl: string, reason: string) =>
            storage.upsertFrontier(crawlId, {
              normalizedUrl: key,
              rawUrl,
              depth: 0,
              priority: 0,
              status: "skipped",
              // "carried": the targets are the whole frontier, so the source only has to be a non-seed one.
              source: "carried",
              enqueuedAt: Date.now(),
              retryCount: 0,
              reason,
            });
          let accepted = 0;
          const seen = new Set<string>();
          for (const [index, target] of targets.entries()) {
            // The raw string first: an oversize value is never normalised or stored whole. It is stored cut
            // short, and keyed with its list position so two oversize targets sharing a prefix stay two rows.
            if (target.length > REPORT_LIMITS.maxUrlLength) {
              const cut = target.slice(0, 180);
              yield* skippedRow(
                `${cut}#too-long-${index}`,
                cut,
                "url_too_long"
              );
              continue;
            }
            const { normalized } = normalizeAndCheckScope(target);
            if (!normalized) {
              // Not a URL at all: still accounted for, never silently dropped.
              yield* skippedRow(target, target, "invalid_url");
              continue;
            }
            if (seen.has(normalized)) continue;
            seen.add(normalized);
            const rawUrl = new URL(target, baseUrl).toString();
            // Cloudflare's email-protection link is an address, never a page; enqueueUrl leaves it out
            // silently for any non-seed source, so a target naming one is recorded here with a reason.
            if (isCloudflareEmailProtectionUrl(normalized)) {
              yield* skippedRow(normalized, rawUrl, "email_protection");
              continue;
            }
            if (accepted >= config.maxPages) {
              // Over the cap: listed as not audited, never silently dropped.
              yield* skippedRow(normalized, rawUrl, "over_max_pages");
              continue;
            }
            const before = yield* storage.getPendingCount(crawlId);
            yield* enqueueUrl(crawlId, target, 0, undefined, "carried");
            if ((yield* storage.getPendingCount(crawlId)) > before) accepted++;
          }
          if (accepted === 0) {
            logger.warn(
              "nothing to crawl",
              "every target URL was refused (scope, robots or length)"
            );
          }
          yield* runCrawlLoop(crawlId);
          return crawlId;
        }

        yield* sendDiscoveryProbes(crawlId, preamble);

        // The budget running out is not a failure of the crawl — every probe
        // above degrades to "not checked" and the crawl goes on —
        // but it is the one fact that explains a report whose AX probes are
        // all "unknown", so say it once, here, where it is knowable (#1699).
        if (budgetRemainingMs(preamble) <= 0) {
          const message =
            `the ${preambleBudgetMs(config.timeoutMs)}ms preamble budget ran out before every ` +
            `root probe (robots, llms, markdown, well-known, agent access, RSL) had answered; ` +
            `the rest were skipped and the crawl is going ahead with what it has`;
          logger.warn("preamble budget exhausted", message);
          yield* emit({
            type: "warning",
            code: "preamble-budget-exhausted",
            message,
            timestamp: Date.now(),
          });
        }

        // Discover and fetch sitemaps (from robots.txt and common locations)
        // Cap sitemap ingestion relative to the crawl budget — huge sites
        // (news sites etc.) publish 100k+ URLs across thousands of child
        // sitemaps, but we only ever crawl maxPages. Without a cap,
        // fetching every child sitemap and enqueueing every URL row-by-row
        // into SQLite takes 10+ minutes before the crawl even starts.
        const sitemapUrlCap = computeSitemapUrlCap(config.maxPages);
        logger.debug("discovering sitemaps", `url cap ${sitemapUrlCap}`);
        const robotsData = robots?.data ?? null;
        // Aborted when the crawl is stopped, so requests queued behind the per-host
        // gate drain at once instead of waiting their turn (#422).
        const sitemapAbort = new AbortController();
        const sitemapResult = yield* discoverSitemaps(
          baseUrl,
          robotsData
            ? {
                exists: robotsData.exists,
                url: `${baseUrl}/robots.txt`,
                content: robotsData.content,
                sizeBytes: robotsData.sizeBytes,
                sitemaps: robotsData.sitemaps,
                rules: [],
                errors: [],
              }
            : null,
          config.userAgent,
          {
            maxUrls: sitemapUrlCap,
            customHeaders: config.headers,
            headerScope: getHeaderScope(),
            walkWindowMs: sitemapWalkWindowMs(config.timeoutMs),
            ...(config.discoveryDeadlineAt !== undefined
              ? {
                  walkTotalMs: Math.max(
                    1,
                    config.discoveryDeadlineAt - Date.now()
                  ),
                }
              : {}),
            // Per-host slots and delay, as the pages and the discovery probes (#422).
            gate: probeGate(
              createPhaseBudget(
                SITEMAP_WALK_TOTAL_MS,
                Date.now(),
                undefined,
                crawlEgress
              ),
              sitemapAbort.signal
            ),
            refusals,
            ...(crawlEgress ? { egress: crawlEgress } : {}),
          }
        ).pipe(
          Effect.onInterrupt(() => Effect.sync(() => sitemapAbort.abort()))
        );

        // Every root probe has run (robots, llms, markdown, sitemaps). A site
        // that refused any of them has not told us the file is missing.
        const refusedFetches = refusals.list();
        if (refusedFetches.length > 0) {
          logger.warn(
            "root fetches refused",
            `${refusedFetches.length} root request(s) were refused; absence is unconfirmed`
          );
          yield* storage.updateStats(crawlId, { refusedFetches });
        }

        // The walk is bounded by its own progress window, NOT the preamble
        // budget: truncating it costs pages rather than AX metadata, and a site
        // with many legitimate sitemaps is slow without being stalled. When it
        // did stop early, record that — an empty discovery must not be read as
        // "this site has no sitemap" (squirrelscan/repo#1733).
        if (sitemapResult.truncated) {
          logger.warn(
            "sitemap discovery truncated",
            "the walk stopped before visiting every entry point; absence is unconfirmed"
          );
          yield* storage.updateStats(crawlId, {
            sitemapDiscoveryTruncated: true,
          });
        }

        const sitemapReadState = classifySitemapReadState(sitemapResult);
        if (sitemapReadState) {
          yield* storage.updateStats(crawlId, { sitemapReadState });
        }

        const sitemapByUrl = new Map(
          sitemapResult.all.map((sitemap) => [sitemap.url, sitemap])
        );

        const computeAggregateUrlCount = (
          sitemap: SitemapData,
          visited: Set<string>
        ): number => {
          if (visited.has(sitemap.url)) {
            logger.debug("circular sitemap reference", sitemap.url);
            return 0;
          }
          visited.add(sitemap.url);

          let total = sitemap.urlCount;
          if (sitemap.type === "index") {
            for (const childUrl of sitemap.childSitemaps) {
              const child = sitemapByUrl.get(childUrl);
              if (child) {
                total += computeAggregateUrlCount(child, visited);
              }
            }
          }

          return total;
        };

        // Store ALL sitemaps (including children) so they can be validated
        // For top-level sitemap indices, compute aggregated URL count
        const discoveredSet = new Set(
          sitemapResult.discovered.map((s) => s.url)
        );
        for (const sitemap of sitemapResult.all) {
          const isTopLevel = discoveredSet.has(sitemap.url);
          const totalUrls =
            isTopLevel && sitemap.type === "index"
              ? computeAggregateUrlCount(sitemap, new Set())
              : sitemap.urlCount;

          yield* storage.addSitemap(crawlId, {
            url: sitemap.url,
            type: sitemap.type,
            urlCount: totalUrls,
            childSitemaps: sitemap.childSitemaps,
            errors: sitemap.errors,
            fetchedAt: Date.now(),
            isNewsSitemap: sitemap.isNewsSitemap,
          });

          // Store sitemap URLs for coverage checking
          if (sitemap.urls.length > 0) {
            yield* storage.addSitemapUrls(
              crawlId,
              sitemap.urls.map((u) => ({
                sitemapUrl: sitemap.url,
                loc: u.loc,
                lastmod: u.lastmod,
                changefreq: u.changefreq,
                priority: u.priority,
                images: u.images,
                imagesTruncated: u.imagesTruncated,
              })),
            );
          }
        }

        // Put a deep URL the user typed into the frontier before sitemap entries.
        // Its source bonus already makes it the first page dispatched; inserting
        // it first also means a sitemap copy cannot win frontier dedup (#1369).
        // Keyed on the URL the user typed ONLY (#1405): a root start that
        // redirects to a deep page (`/` to `/en/`) keeps the root-start order
        // and sitemap accounting, and a deep start that redirects to the root
        // is covered by the typed URL.
        const prioritizeSeed = hasDeepPath(userProvidedUrl);
        let earlySeedPending = false;
        if (prioritizeSeed) {
          const pendingBeforeSeed = yield* storage.getPendingCount(crawlId);
          yield* enqueueUrl(
            crawlId,
            seedResolution.seedUrl,
            0,
            undefined,
            "seed"
          );
          earlySeedPending =
            (yield* storage.getPendingCount(crawlId)) > pendingBeforeSeed;
        }

        // Seed pages holding open carried findings ahead of generic discovery so
        // their findings get re-checked within budget (#1146). Enqueued BEFORE
        // sitemaps so that when a carried page is also a sitemap URL, the carried
        // (higher-priority) entry wins the frontier dedup. Budget-capped upstream
        // so new-page discovery is never starved.
        for (const carriedUrl of config.carriedSeedUrls ?? []) {
          yield* enqueueUrl(crawlId, carriedUrl, 0, undefined, "carried");
        }
        // Baseline so sitemapPendingCount below counts ONLY sitemap URLs that
        // became pending, not the requested or carried seeds just enqueued
        // (#123 re-enable logic keys off a genuinely-empty sitemap result).
        const preSitemapPendingCount = yield* storage.getPendingCount(crawlId);

        // Enqueue URLs from ALL sitemaps (including children) for crawling.
        // Round-robin across sitemaps (capped) so coverage modes sample
        // every section instead of just the first sitemap file.
        const sitemapUrlsToEnqueue = selectSitemapUrls(
          sitemapResult.all,
          sitemapUrlCap
        );
        for (const sitemapUrl of sitemapUrlsToEnqueue) {
          yield* enqueueUrl(
            crawlId,
            sitemapUrl.loc,
            0,
            undefined,
            "sitemap",
            sitemapUrl.priority
          );
        }
        config.sitemapUrlCount = sitemapUrlsToEnqueue.length;
        // How many sitemap URLs actually became pending after robots/scope
        // filtering. If 0 — every sitemap URL
        // was filtered — link discovery is re-enabled below so a fetchable
        // seed can still seed the frontier, preventing an empty/under-crawl on
        // prerender/CSR sites that disallow sitemap paths. See issue #123.
        // A sitemap URL that is also the early-enqueued seed deduped against it, so it
        // never raised the pending count: it still counts as a pending sitemap URL.
        const seedAlsoInSitemap =
          earlySeedPending &&
          sitemapUrlsToEnqueue.some(
            (u) =>
              normalizeAndCheckScope(u.loc).normalized === seedNormalizedUrl
          );
        config.sitemapPendingCount =
          (yield* storage.getPendingCount(crawlId)) -
          preSitemapPendingCount +
          (seedAlsoInSitemap ? 1 : 0);
        logger.debug(
          "sitemaps discovered and stored",
          `${sitemapResult.discovered.length} discovered, ${sitemapResult.all.length} total, ${config.sitemapPendingCount}/${config.sitemapUrlCount} enqueued (rest filtered)`
        );
        // repo#2729: the gate above is now settled for this crawl. Record that
        // links will not be followed, so links/broken-links can say it did not
        // fetch the targets instead of passing on targets it never saw.
        if (!linkDiscoveryAllowed()) {
          yield* storage.updateStats(crawlId, { linkDiscoveryOff: true });
        }

        // Origin-only audits retain the old order; deep starts were seeded
        // before the sitemap loop above.
        if (!prioritizeSeed) {
          const typedStartIsSeed =
            normalizeAndCheckScope(userProvidedUrl).normalized ===
            normalizeAndCheckScope(seedResolution.seedUrl).normalized;
          yield* enqueueUrl(
            crawlId,
            seedResolution.seedUrl,
            0,
            undefined,
            "seed",
            undefined,
            undefined,
            typedStartIsSeed
          );
        }

        // If nothing is pending after sitemaps + seed, every candidate URL was
        // filtered (robots.txt / scope). The crawl loop terminates cleanly
        // (pending == 0 && inFlight == 0), but log a clear reason so this reads
        // as a deliberate finish, not a silent hang. See issue #123.
        const pendingAfterSeed = yield* storage.getPendingCount(crawlId);
        if (pendingAfterSeed === 0) {
          logger.warn(
            "nothing to crawl",
            `${config.sitemapUrlCount} sitemap URL(s) and the seed were filtered (robots.txt/scope), finishing with no pages`
          );
        }

        // Run crawl loop synchronously (returns when complete)
        yield* runCrawlLoop(crawlId);

        return crawlId;
      });

    const pause = (): Effect.Effect<void, CrawlerError, never> =>
      Effect.gen(function* () {
        isPaused = true;
        yield* PubSub.publish(eventHub, {
          type: "paused",
          reason: "user_requested",
          timestamp: Date.now(),
        });
      });

    const resume = (): Effect.Effect<void, CrawlerError, never> =>
      Effect.gen(function* () {
        isPaused = false;
        yield* PubSub.publish(eventHub, {
          type: "resumed",
          timestamp: Date.now(),
        });
      });

    const stop = (): Effect.Effect<void, CrawlerError, never> =>
      Effect.gen(function* () {
        isRunning = false;
        stopRequestedEarly = true;
        // Arm the crawl loop's grace-then-interrupt hard cap (#923). Idempotent:
        // succeed on an already-completed Deferred is a no-op.
        if (stopSignal) {
          yield* Deferred.succeed(stopSignal, undefined);
        }
        if (currentCrawlId) {
          yield* storage
            .updateCrawl(currentCrawlId, { status: "paused" })
            .pipe(Effect.catchAll(() => Effect.void));
        }
      });

    const resumeFromStorage = (
      crawlId: string
    ): Effect.Effect<void, CrawlerError | StorageError, never> =>
      Effect.gen(function* () {
        stopRequestedEarly = false;
        const crawl = yield* storage.getCrawl(crawlId);
        if (!crawl) {
          return yield* Effect.fail(
            new CrawlerError("UNKNOWN", `Crawl not found: ${crawlId}`)
          );
        }

        baseUrl = crawl.baseUrl;
        headerSeed = crawl.originalUrl ?? crawl.seedUrl ?? "";
        crawlEgress = egressFor(baseUrl);
        currentCrawlId = crawlId;
        isRunning = !stopRequestedEarly;
        isPaused = false;

        // Restore config from crawl
        Object.assign(config, crawl.config);
        // A crawl recorded before robotsUserAgent existed was matched on its user
        // agent; it keeps that group rather than taking this run's token.
        if (!("robotsUserAgent" in crawl.config))
          config.robotsUserAgent = undefined;

        // Fetch robots.txt again — always, regardless of respectRobots (#790).
        // Budgeted like every other preamble fetch (squirrelscan/repo#1733).
        const robotsResult = yield* Effect.either(
          fetchRobots(
            baseUrl,
            config.userAgent,
            true,
            customHeadersFor(baseUrl),
            createPhaseBudget(
              discoveryBudgetMs(config.timeoutMs, config.discoveryDeadlineAt),
              Date.now(),
              undefined,
              crawlEgress
            ),
            config.robotsUserAgent
          )
        );
        if (robotsResult._tag === "Right") {
          robots = robotsResult.right;

          // Store robots.txt data — matches start()/restartCrawl() so a
          // resumed crawl's crawl/robots-txt rule + report data stay current.
          yield* storage.setRobotsTxt(crawlId, {
            url: `${baseUrl}/robots.txt`,
            exists: robotsResult.right.data.exists,
            content: robotsResult.right.data.content,
            sizeBytes: robotsResult.right.data.sizeBytes,
            sitemaps: robotsResult.right.data.sitemaps,
            fetchedAt: Date.now(),
            // Keeps "never got an answer" distinguishable from a confirmed 404
            // so the robots-txt rule does not report a missing file it never
            // established was missing (squirrelscan/repo#1733).
            error: robotsResult.right.data.errors[0] ?? null,
          });
        }

        // Reset stale 'fetching' entries (from interrupted crawl) back to 'pending'
        const resetCount = yield* storage.resetStaleFetching(crawlId);
        if (resetCount > 0) {
          logger.debug("reset stale fetching entries", resetCount);
        }

        // Load the frontier once — shared by the gate restore and breadth-first rebuild.
        const needFrontier = config.disableLinkDiscovery || config.breadthFirst;
        const frontierEntries = needFrontier
          ? yield* storage.getAllFrontierEntries(crawlId)
          : [];

        // (#133) sitemapPendingCount isn't persisted; recompute from the frontier
        // so quick mode stays gated on resume (else it re-enables link discovery).
        if (config.disableLinkDiscovery) {
          const gate = sitemapGateFromFrontier(frontierEntries);
          config.sitemapUrlCount = gate.sitemapUrlCount;
          config.sitemapPendingCount = gate.sitemapPendingCount;
          logger.debug(
            "restored sitemap-discovery gate",
            `${gate.sitemapPendingCount}/${gate.sitemapUrlCount} sitemap URL(s) pending`
          );
          // repo#2729: a crawl interrupted before start() recorded it, or begun
          // on an older release, still says it did not follow links.
          if (!linkDiscoveryAllowed()) {
            yield* storage.updateStats(crawlId, { linkDiscoveryOff: true });
          }
        }

        // Rebuild breadth-first state from existing frontier entries
        if (config.breadthFirst) {
          prefixStats.clear();
          pendingDepth1Count = 0;

          for (const entry of frontierEntries) {
            const prefix = getPathPrefix(entry.normalizedUrl);
            const stats = prefixStats.get(prefix) ?? { crawled: 0, queued: 0 };

            if (
              entry.status === "done" ||
              entry.status === "failed" ||
              entry.status === "skipped"
            ) {
              stats.crawled++;
            } else if (entry.status === "pending") {
              stats.queued++;
              if (entry.depth === 1) {
                pendingDepth1Count++;
              }
            }

            prefixStats.set(prefix, stats);
          }

          logger.debug(
            "restored breadth-first state",
            `prefixes=${prefixStats.size}`,
            `pendingDepth1=${pendingDepth1Count}`
          );
        }

        // Update crawl status
        yield* storage.updateCrawl(crawlId, { status: "running" });

        yield* emit({
          type: "resumed",
          timestamp: Date.now(),
        });

        // Run crawl loop synchronously
        yield* runCrawlLoop(crawlId);
      });

    const restartCrawl = (
      crawlId: string,
      newConfig: Partial<CrawlerConfig>
    ): Effect.Effect<string, CrawlerError | StorageError, never> =>
      Effect.gen(function* () {
        stopRequestedEarly = false;
        const crawl = yield* storage.getCrawl(crawlId);
        if (!crawl) {
          return yield* Effect.fail(
            new CrawlerError("UNKNOWN", `Crawl not found: ${crawlId}`)
          );
        }

        baseUrl = crawl.baseUrl;
        headerSeed = crawl.originalUrl ?? crawl.seedUrl ?? "";
        crawlEgress = egressFor(baseUrl);
        currentCrawlId = crawlId;
        isRunning = !stopRequestedEarly;
        isPaused = false;
        // A restart re-crawls from an empty frontier, so it is a fresh run for
        // reporting purposes and must be able to say this again (#1899).
        seedBaseMismatchReported = false;

        // Merge new config with existing
        const mergedConfig = { ...crawl.config, ...newConfig };
        Object.assign(config, mergedConfig);

        // Update crawl with new config
        yield* storage.updateCrawl(crawlId, {
          config: mergedConfig,
          status: "running",
          startedAt: Date.now(),
          completedAt: undefined,
          stats: {
            pagesTotal: 0,
            pagesFetched: 0,
            pagesFailed: 0,
            pagesSkipped: 0,
            pagesUnchanged: 0,
            linksTotal: 0,
            imagesTotal: 0,
            bytesTotal: 0,
            avgLoadTimeMs: 0,
          },
        });

        // Clear all crawl data for fresh start (prevents stale data in reports)
        yield* storage.clearCrawlData(crawlId);

        yield* emit({
          type: "started",
          crawlId,
          baseUrl,
          timestamp: Date.now(),
        });

        // Log crawl resume (file-only, use debug level)
        logger.debug("crawl resumed", {
          crawlId,
          baseUrl,
          maxPages: config.maxPages,
        });

        // One wall-clock budget for this restart's preamble, same as start().
        // The log carries only the block signal here: a resumed crawl does not persist refusals (#1655).
        crawlRefusals = new RefusalLog(baseUrl);
        const preamble = createPhaseBudget(
          discoveryBudgetMs(config.timeoutMs, config.discoveryDeadlineAt),
          Date.now(),
          crawlRefusals,
          crawlEgress
        );

        // Fetch robots.txt — always, regardless of respectRobots (#790).
        const robotsResult = yield* Effect.either(
          fetchRobots(
            baseUrl,
            config.userAgent,
            true,
            customHeadersFor(baseUrl),
            preamble,
            config.robotsUserAgent
          )
        );
        if (robotsResult._tag === "Right") {
          robots = robotsResult.right;

          yield* storage.setRobotsTxt(crawlId, {
            url: `${baseUrl}/robots.txt`,
            exists: robotsResult.right.data.exists,
            content: robotsResult.right.data.content,
            sizeBytes: robotsResult.right.data.sizeBytes,
            sitemaps: robotsResult.right.data.sitemaps,
            fetchedAt: Date.now(),
            // Keeps "never got an answer" distinguishable from a confirmed 404
            // so the robots-txt rule does not report a missing file it never
            // established was missing (squirrelscan/repo#1733).
            error: robotsResult.right.data.errors[0] ?? null,
          });

          for (const sitemapUrl of robots.data.sitemaps) {
            logger.debug("sitemap discovered", sitemapUrl);
          }
        }

        yield* sendDiscoveryProbes(crawlId, preamble);

        // Seed the crawl queue with root URL
        yield* enqueueUrl(crawlId, baseUrl, 0, undefined, "seed");

        // Run crawl loop synchronously
        yield* runCrawlLoop(crawlId);

        return crawlId;
      });

    // Return crawler instance
    return {
      detectRedirects,
      start,
      pause,
      resume,
      stop,
      resumeFromStorage,
      restartCrawl,
      events: Stream.fromPubSub(eventHub),
      storage,
      get currentCrawlId() {
        return currentCrawlId;
      },
      get isRunning() {
        return isRunning;
      },
      get isPaused() {
        return isPaused;
      },
    };
  });
}

// ============================================
// HELPERS
// ============================================

/** Sum two hits-by-reason maps; returns undefined when both are empty so the
 *  field stays absent in persisted stats for cold crawls. */
function mergeCacheHitsByReason(
  current: CacheHitsByReason | undefined,
  updates: CacheHitsByReason | undefined
): CacheHitsByReason | undefined {
  if (!current && !updates) return undefined;
  const out: CacheHitsByReason = { ...current };
  if (updates) {
    for (const [reason, count] of Object.entries(updates) as [
      CacheHitReason,
      number,
    ][]) {
      out[reason] = (out[reason] ?? 0) + (count ?? 0);
    }
  }
  return out;
}

function isHtmlContentType(contentType: string | null): boolean {
  if (!contentType) return false;
  const lower = contentType.toLowerCase();
  return lower.includes("text/html") || lower.includes("application/xhtml+xml");
}

function looksLikeHtml(body: string): boolean {
  const trimmed = body.trimStart().slice(0, 100).toLowerCase();
  return (
    trimmed.startsWith("<!doctype html") ||
    trimmed.startsWith("<html") ||
    trimmed.startsWith("<head")
  );
}

/**
 * The request headers the fetcher actually sends that a server might vary on.
 * Kept minimal + stable so Vary keying is meaningful. Only includes headers we
 * deterministically send: a configured Accept-Language, and a User-Agent ONLY when
 * one is explicitly configured (the fetcher rotates UA per crawl when
 * `userAgent` is empty, so storing a value that won't match next time would
 * cause spurious misses). Accept-Encoding is intentionally omitted: it's set by
 * the runtime transport, not by us, so we can't key on it reliably.
 *
 * `sentHeaders` are the custom headers this page's request carries (none off
 * the header scope, #959). A custom `User-Agent` among them replaces
 * `config.userAgent` on the wire, so it is the agent the key records (#2316).
 */
function buildCacheRequestContext(
  config: CrawlerConfig,
  sentHeaders: Readonly<Record<string, string>> | undefined
): Record<string, string> {
  const ctx: Record<string, string> = {};
  // We send no Accept-Language of our own (#1355); one set in `[crawler] headers`
  // is the page's request language, so a cached page is keyed on it.
  const configured = Object.entries(config.headers ?? {}).find(
    ([name]) => name.toLowerCase() === "accept-language"
  );
  if (configured) ctx["accept-language"] = configured[1];
  const userAgent = customUserAgent(sentHeaders) || config.userAgent;
  if (userAgent) {
    ctx["user-agent"] = userAgent;
  }
  return ctx;
}

/**
 * Map a fresh-state freshness reason to the unchanged-event reason. The
 * parameter is narrowed to FreshReason, so the exhaustive switch + `never`
 * default is a COMPILE-TIME guarantee: adding a new fresh reason without
 * handling it here fails typecheck rather than silently mislabeling the event.
 */
function freshnessReasonToEvent(
  reason: FreshReason
): CrawlerPageUnchangedEvent["reason"] {
  switch (reason) {
    case "max-age":
      return "max-age";
    case "expires":
      return "expires";
    case "immutable":
      return "immutable";
    default: {
      const _exhaustive: never = reason;
      return _exhaustive;
    }
  }
}
