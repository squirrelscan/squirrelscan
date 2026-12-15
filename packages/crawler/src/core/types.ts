// Core crawler types - events, config, and interfaces

import type {
  CrawlerEvent,
  DiscoveryProbe,
  RedirectChain,
} from "@squirrelscan/core-contracts";
import type { AuditLevel } from "@squirrelscan/core-contracts/audit-levels";
import type { DocumentFetcher } from "@squirrelscan/fetchers";
import type { TlsProbeFn } from "@squirrelscan/utils/tls-certificate";
import type { Stream, Effect } from "effect";

import type { TlsEvent } from "../fetcher";
import type { CrawlStorage, StorageError } from "../storage/types";

// ============================================
// CRAWLER CONFIG
// ============================================

/**
 * How the crawl picks pages, named after the audit level that crawls this way:
 * quick = seed and sitemaps, surface = one page per URL pattern, full = all.
 * One definition: @squirrelscan/core-contracts/audit-levels.
 */
export type CoverageMode = AuditLevel;

export interface CrawlerConfig {
  /** Maximum pages to crawl */
  maxPages: number;
  /** Optional crawl-depth ceiling (#318): seed/sitemap = depth 0. Unset = unlimited. */
  maxDepth?: number;
  /** Global concurrency limit */
  concurrency: number;
  /** Per-host concurrency limit */
  perHostConcurrency: number;
  /**
   * Adaptive ramp-up ceiling (repo#1024). When above `perHostConcurrency`, a host
   * answering cleanly earns extra in-flight slots up to this value; a 429/503
   * drops it back and recovery returns only to `perHostConcurrency`. Never
   * applies while a robots.txt Crawl-delay is honoured. Unset: no ramp-up.
   */
  maxPerHostConcurrency?: number;
  /** Global delay between requests (ms) */
  delayMs: number;
  /** Per-host delay between requests (ms) */
  perHostDelayMs: number;
  /**
   * Cap (ms) on how long the crawl will wait out a rate-limiting host (#1829).
   * Bounds both a single backoff wait and the cumulative wait for one URL/host.
   * Once a host has been throttled past this without recovering, its remaining
   * URLs are recorded as rate-limited rather than fetched and the crawl moves
   * on. Default 300000 (5 minutes).
   */
  maxBackoffMs: number;
  /** Request timeout (ms) */
  timeoutMs: number;
  /** User agent string */
  userAgent: string;
  /**
   * The product token robots.txt groups are matched against (RFC 9309), when it
   * differs from the user agent the requests send: a crawler that sends a
   * browser-style user agent such as `Mozilla/5.0 (compatible; SquirrelScan/2.0)`
   * is still the `SquirrelScan` group. Unset or empty: the user agent itself,
   * whose token is the part before its first `/`. squirrelscan/repo#3271.
   */
  robotsUserAgent?: string;
  /**
   * Custom HTTP request headers attached to every request (pages, assets,
   * robots.txt, sitemap, llms.txt, markdown probes). Empty by default. Values
   * are secrets — never log them. Threaded into FetchOptions.headers.
   */
  headers?: Record<string, string>;
  /**
   * Hosts, besides the audited origin, that also get `headers` (`[crawler]
   * header_hosts`, `--header-host`). Matched by host alone. Unset: the audited
   * origin only (scheme, host and port), so a page on another scheme, port or
   * host, including one `allowedDomains` or an include pattern admits, is
   * crawled without the custom headers (#959).
   */
  headerHosts?: string[];
  /**
   * Send `Cache-Control: no-cache` and `Pragma: no-cache` on every page fetch, so a shared cache
   * revalidates instead of serving a copy from before a deploy (#2032). Off by default. A custom
   * header of the same name wins, and a conditional request keeps its own validators. It also
   * skips the `useCacheControl` shortcuts (fresh `max-age` and stale-while-revalidate reuse), so an
   * incrementally cached page is always revalidated with a conditional GET.
   */
  noCache?: boolean;
  /** Follow redirects */
  followRedirects: boolean;
  /**
   * Enforce robots.txt Disallow rules and honor Crawl-delay (capped at
   * `MAX_ROBOTS_CRAWL_DELAY_MS`). robots.txt is ALWAYS fetched/parsed
   * regardless of this flag — sitemap discovery and the crawl/robots-txt rule
   * need it. Default false (#790): squirrelscan audits are site-owner
   * initiated, so robots directives aren't enforced unless opted in.
   */
  respectRobots: boolean;
  /**
   * The pre-crawl discovery probes to send (#409): llms.txt, markdown
   * negotiation, the well-known sweep, the AI-crawler homepage fetches and RSL.
   * Unset sends every probe. An empty list sends none, for sites whose firewall
   * bans a client for asking for /swagger.json. robots.txt, sitemap discovery
   * and the seed page are not probes and always run. A probe left out stores
   * no result, which the rules that read it report as "not checked".
   */
  discoveryProbes?: readonly DiscoveryProbe[];
  /**
   * An allowlist over the path-shaped discovery probes (`[crawler] discovery_probe_paths`,
   * `--discovery-probe-path`, #1655), on top of `discoveryProbes`: only a probe whose path is listed
   * is sent (`/llms.txt` and `/llms-full.txt` each count as their own path), a probe left out stores a
   * "path not approved" record, and a redirect from an approved path may not change the path. Unset:
   * every selected probe goes out and redirects behave as before. The markdown, agent-access and RSL
   * probes are not path-shaped and stay under `discoveryProbes`.
   */
  discoveryProbePaths?: readonly string[];
  /**
   * Probe the homepage as every AI bot that sends its own User-Agent (AGENT_ACCESS_BOTS), not just
   * GPTBot and Claude-User (#3788). Opt-in, about 15 extra homepage requests through the per-host
   * gate. The results are UA probes, not the real bots. Unset or false: request count unchanged.
   */
  agentAccessAllTokens?: boolean;
  /**
   * Concrete page paths (`/agentur`) the E-E-A-T rules are configured with (#1428). Each one the crawl did
   * not reach is requested once after the crawl, when the `configured-pages` probe is selected, so the rule
   * can tell a page that exists but is not linked from a page that is missing. robots.txt and the per-host
   * limits apply. The result is a probe record, never a crawled page.
   */
  configuredPagePaths?: readonly string[];
  /**
   * Concrete paths of the built-in About and Privacy Policy slugs (#2445). Never requested: the ones the crawl
   * scope excludes are recorded as not requested, so the rules report them as not checked, not missing.
   */
  eeatCandidatePaths?: readonly string[];
  /**
   * Per-host limits for the discovery probes when they differ from the page
   * fetches' (#409). A cloud-rendered crawl clamps per-host concurrency to the
   * plan's render concurrency (2 on free) with no delay, but the probes are
   * plain HTTP and keep the configured per_host_concurrency and
   * per_host_delay_ms. Unset: the probes use perHostConcurrency and
   * perHostDelayMs.
   */
  discoveryProbePerHost?: { concurrency: number; delayMs: number };
  /** Enable incremental crawling (conditional GET) */
  incremental: boolean;
  /**
   * Honor origin Cache-Control max-age / Expires to skip the request entirely
   * when a cached entry is still fresh (browser-cache emulation). Only takes
   * effect when `incremental` is also true. Default: true.
   */
  useCacheControl: boolean;
  /**
   * Hard cap (seconds) on how stale a "fresh" cached entry may be regardless of
   * the origin's declared max-age. Bounds trust in absurd max-age values within
   * a single audit. Default: 24h.
   */
  maxStalenessSeconds: number;
  /** URL patterns to include */
  include: string[];
  /** URL patterns to exclude */
  exclude: string[];
  /** Query params to preserve */
  allowQueryParams: string[];
  /** Query param prefixes to drop */
  dropQueryPrefixes: string[];
  /** Allowed domains for multi-domain projects (empty = base URL host only) */
  allowedDomains: string[];
  /** Enable breadth-first crawling to sample all site sections */
  breadthFirst: boolean;
  /** Max percentage of budget any single prefix can consume (0.0-1.0) */
  maxPrefixBudgetRatio: number;
  /** Coverage mode: quick, surface, or full */
  coverageMode: CoverageMode;
  /** Disable link discovery (for quick mode) */
  disableLinkDiscovery: boolean;
  /**
   * Grace window (ms) after stop() before the crawl pool is hard-interrupted
   * (#923). stop() flips isRunning=false so idle workers exit at their loop-top
   * check; this window lets an in-flight fetch that's about to return commit
   * its page, then any still-wedged in-flight op is interrupted so a stuck
   * fetch can't extend the crawl past cap + grace (it previously ran to the
   * ~180s per-URL watchdog, adding a second multiple of the wall-clock budget).
   * Default: 5s.
   */
  stopGraceMs: number;
  /**
   * Epoch ms the crawl's discovery (robots.txt, llms.txt, the well-known sweep and the
   * sitemap walk) must be done by (`--max-duration`, #1271). Each request is cut to what
   * is left and the rest are skipped, so a site whose discovery files never answer cannot
   * use up the audit's budget before the first page. Unset: the preamble and walk keep
   * their own budgets.
   */
  discoveryDeadlineAt?: number;
  /**
   * HTML larger than this many bytes is stored but not parsed, so it yields no links (`--max-duration`,
   * #1332: parsing cannot be interrupted and would hold the crawl past its budget). Unset: no cap.
   */
  maxParseBytes?: number;
  /** Number of URLs found in sitemaps (set at runtime by crawler) */
  sitemapUrlCount: number;
  /**
   * Number of sitemap URLs that actually became `pending` after robots/scope
   * filtering (set at runtime, before the seed is enqueued). 0 means the
   * sitemap yielded nothing crawlable → re-enable link discovery.
   */
  sitemapPendingCount: number;
  /**
   * Pages holding open carried findings, seeded into the frontier at high
   * priority ahead of generic discovery so their findings get re-checked within
   * budget (#1146). Already capped upstream to a share of maxPages so new-page
   * discovery is never starved. Empty/unset = no seeding (today's behavior).
   */
  carriedSeedUrls?: string[];
  /**
   * Audit exactly these URLs and nothing else (#1777). The crawl fetches robots.txt (it is honoured), then only
   * the listed URLs that pass the scope, robots and length checks: no sitemap, no discovery probes, no link
   * following. A URL refused is kept as a skipped frontier entry with its reason; URLs past `maxPages` are
   * skipped as `over_max_pages`; a target that redirects is recorded as a redirect and its destination is
   * audited only when it is in the list too (`redirect_not_targeted` otherwise). The start URL is the site's base:
   * it is not requested and its own redirect is not probed, so give the final host. Empty/unset = a normal crawl.
   */
  targetUrls?: string[];
  /**
   * Comparison set of a targeted run (#2096): extra URLs fetched, each once, next to `targetUrls` so a
   * site-scope rule that declares `comparisonSet: "listed-pages"` can judge the targets against them. Same
   * scope, robots and length checks as a target, and counted against `maxPages` with them. Ignored unless
   * `targetUrls` is set.
   */
  compareUrls?: string[];
  /**
   * Recently-removed (404/410) page URLs (#1146). De-prioritized in the frontier
   * so dead URLs stop eating budget slots ahead of live pages. Empty/unset = no
   * de-prioritization.
   */
  deprioritizedUrls?: string[];
  /** Optional pluggable document fetcher implementation */
  documentFetcher?: DocumentFetcher;
  /**
   * The transport resolves once and connects to what it validated (the hosted
   * container's egress proxy), so a redirect hop the crawl vets is sent by
   * name, not pinned to the vetted address (repo#2830). Unset on the CLI.
   */
  egressPinnedByTransport?: boolean;
  /**
   * Vet and pin the crawl's own hosts too (repo#3430): the audited host, its
   * `www` twin and the `allowedDomains` are resolved once per crawl, a name
   * that answers a link-local or cloud metadata address is never requested,
   * and every request connects to the address that was checked, so a site that
   * controls (or rebinds) its DNS cannot point the crawl at the auditor's
   * metadata service. Off by default; the CLI turns it on. It does nothing
   * where something else connects and resolves the name itself: a transport
   * that pins (`egressPinnedByTransport`) or an HTTP proxy from the
   * environment, which a pinned address would hand the wrong virtual host.
   */
  pinOwnHosts?: boolean;
  /**
   * No request to any host outside the audited site (`squirrel audit --offline`,
   * squirrelscan/squirrelscan#819): the site's own hosts are the audited host,
   * its `www` or apex twin, the `allowedDomains` and the subdomains of all of
   * them. A redirect hop to another host ends the chain there (the page is
   * recorded as the redirect it answered with), and a sitemap named on another
   * host is skipped, never requested. Off by default.
   */
  ownSiteOnly?: boolean;
  /** The resolver behind the crawl's egress checks; the system's when unset (a test seam). */
  resolveHost?: (hostname: string) => Promise<string[]>;
  /**
   * One TLS handshake to a host (#712), used once per origin to name the cause
   * of a TLS fetch failure that would become the crawl's root failure (expired,
   * wrong name, missing intermediate, self-signed). Injected only by a runtime
   * with TLS sockets that vets and pins the address first (the CLI). Unset: the
   * fetch's own failure text stands.
   */
  tlsProbe?: TlsProbeFn;
  /**
   * Optional hook for structured TLS/status-0 failure + standard-fetch fallback
   * events. Lets consumers (CLI/cloud) surface these with TLS context instead
   * of them being swallowed into a generic network error. Defaults to unset.
   */
  onTlsEvent?: (event: TlsEvent) => void;
  /**
   * Called synchronously each time the crawl starts waiting out a rate-limiting
   * host (#1829), so the CLI can say "rate limited by host, backing off Ns"
   * while it happens rather than after. The crawler also publishes a
   * `rate-limited` event on its stream; this hook exists because the fetcher's
   * backoff point is synchronous and the message is only useful before the
   * sleep, not after it. Defaults to unset.
   */
  onRateLimitEvent?: (event: RateLimitEvent) => void;
}

/** One backoff wait, as reported to {@link CrawlerConfig.onRateLimitEvent}. */
export interface RateLimitEvent {
  host: string;
  url: string;
  /** How long the crawl is about to wait before touching this host again. */
  backoffMs: number;
  /** Minimum wait the origin asked for, when it sent `Retry-After`. */
  retryAfterMs?: number;
  /** Rate-limit responses seen for this URL so far (1-based). */
  attempt: number;
}

// Fallback merged in by createCrawler when a caller passes no/partial config.
// Production callers (CLI, cloud runner) always pass a full crawlerConfig
// derived from @squirrelscan/config's schema, which is the authoritative source
// of truth. The concurrency knobs mirror those schema defaults (#1068) — keep in
// sync with DEFAULT_CRAWLER_CONCURRENCY / _PER_HOST_CONCURRENCY / _PER_HOST_DELAY_MS.
// delayMs is inert as a scheduler input: the host scheduler staggers on
// perHostDelayMs only; config.delayMs is merely recorded on the crawl-session
// row. Left 0 here; the schema still defaults it to 100 for that record.
export const DEFAULT_CRAWLER_CONFIG: CrawlerConfig = {
  maxPages: 100,
  concurrency: 5,
  perHostConcurrency: 5,
  delayMs: 0,
  perHostDelayMs: 50,
  maxBackoffMs: 300_000,
  timeoutMs: 30000,
  userAgent: "", // empty = random browser UA per crawl
  headers: {},
  followRedirects: true,
  respectRobots: false,
  incremental: false,
  useCacheControl: true,
  maxStalenessSeconds: 24 * 60 * 60,
  include: [],
  exclude: [],
  allowQueryParams: [],
  dropQueryPrefixes: ["utm_", "gclid", "fbclid", "mc_", "ref"],
  allowedDomains: [],
  breadthFirst: true,
  maxPrefixBudgetRatio: 0.25,
  coverageMode: "quick",
  disableLinkDiscovery: false,
  stopGraceMs: 5_000,
  sitemapUrlCount: 0,
  sitemapPendingCount: 0,
};

// ============================================
// CRAWLER EVENTS
// ============================================

// One declaration, in core-contracts (#251). Re-exported, never restated: a copy
// here once drifted from it, so an event added to one side type-checked locally
// and was invisible to every consumer reading the other.
export type {
  CrawlerCompletedEvent,
  CrawlerErrorEvent,
  CrawlerEvent,
  CrawlerPageFailedEvent,
  CrawlerPageFetchedEvent,
  CrawlerPageFetchingEvent,
  CrawlerPageSkippedEvent,
  CrawlerPageUnchangedEvent,
  CrawlerPausedEvent,
  CrawlerProgressEvent,
  CrawlerRateLimitedEvent,
  CrawlerResumedEvent,
  CrawlerStartedEvent,
  CrawlerUrlDiscoveredEvent,
  CrawlerUrlEnqueuedEvent,
  CrawlerWarningEvent,
} from "@squirrelscan/core-contracts";

// ============================================
// CRAWLER ERROR
// ============================================

export class CrawlerError extends Error {
  readonly _tag = "CrawlerError";

  constructor(
    readonly code: CrawlerErrorCode,
    message: string,
    readonly cause?: unknown
  ) {
    super(message);
    this.name = "CrawlerError";
  }

  static network(message: string, cause?: unknown): CrawlerError {
    return new CrawlerError("NETWORK_ERROR", message, cause);
  }

  static timeout(url: string): CrawlerError {
    return new CrawlerError("TIMEOUT", `Request timed out: ${url}`);
  }

  static robotsBlocked(url: string): CrawlerError {
    return new CrawlerError("ROBOTS_BLOCKED", `Blocked by robots.txt: ${url}`);
  }

  static scopeExcluded(url: string): CrawlerError {
    return new CrawlerError("SCOPE_EXCLUDED", `URL excluded by scope: ${url}`);
  }

  static maxPagesReached(): CrawlerError {
    return new CrawlerError("MAX_PAGES_REACHED", "Maximum pages limit reached");
  }

  static storage(message: string, cause?: unknown): CrawlerError {
    return new CrawlerError("STORAGE_ERROR", message, cause);
  }

  static parse(message: string, cause?: unknown): CrawlerError {
    return new CrawlerError("PARSE_ERROR", message, cause);
  }
}

export type CrawlerErrorCode =
  | "NETWORK_ERROR"
  | "TIMEOUT"
  | "ROBOTS_BLOCKED"
  | "SCOPE_EXCLUDED"
  | "MAX_PAGES_REACHED"
  | "STORAGE_ERROR"
  | "PARSE_ERROR"
  | "UNKNOWN";

// ============================================
// CRAWLER INTERFACE
// ============================================

export interface Crawler {
  /** Detect and follow both HTTP and client-side redirects, returning the final URL */
  /** `budget`: no hop starts, and none waits longer than what is left, past its deadline (#1271). */
  detectRedirects(
    targetUrl: string,
    budget?: { readonly deadlineAt: number }
  ): Effect.Effect<string, never, never>;

  /** Start a new crawl from the given base URL (runs synchronously until complete) */
  start(
    baseUrl: string,
    originalUrl?: string
  ): Effect.Effect<string, CrawlerError | StorageError, never>;

  /** Pause the current crawl */
  pause(): Effect.Effect<void, CrawlerError, never>;

  /** Resume a paused crawl */
  resume(): Effect.Effect<void, CrawlerError, never>;

  /** Stop the current crawl (can be resumed later) */
  stop(): Effect.Effect<void, CrawlerError, never>;

  /** Resume a crawl from storage by ID */
  resumeFromStorage(
    crawlId: string
  ): Effect.Effect<void, CrawlerError | StorageError, never>;

  /** Restart an existing crawl with new config (clears frontier, re-crawls) */
  restartCrawl(
    crawlId: string,
    newConfig: Partial<CrawlerConfig>
  ): Effect.Effect<string, CrawlerError | StorageError, never>;

  /** Event stream for live updates */
  readonly events: Stream.Stream<CrawlerEvent, never, never>;

  /** Direct access to storage */
  readonly storage: CrawlStorage;

  /** Current crawl ID (if any) */
  readonly currentCrawlId: string | null;

  /** Whether the crawler is currently running */
  readonly isRunning: boolean;

  /** Whether the crawler is paused */
  readonly isPaused: boolean;
}

// ============================================
// FETCH RESULT
// ============================================

export interface FetchResult {
  url: string;
  finalUrl: string;
  status: number;
  body: string;
  headers: Record<string, string>;
  contentType: string | null;
  sizeBytes: number;
  loadTimeMs: number;
  redirectChain: RedirectChain;
}

// ============================================
// ROBOTS EVALUATOR
// ============================================

export interface RobotsEvaluator {
  isAllowed(url: string): boolean;
  crawlDelayMs: number | null;
  sitemaps: string[];
}

// ============================================
// HOST SCHEDULER STATE
// ============================================

export interface HostState {
  inFlight: number;
  // Earliest permitted next fetch START (#265): reserved per-slot so requests stagger.
  nextFetchAt: number;
}

/**
 * Per-host in-flight ceiling, resolved per acquire rather than fixed at
 * construction (#1829). A throttled host drops to 1 and climbs back as it earns
 * recovery, so the limit has to be a question asked each time, not a constant.
 */
export type HostConcurrencyLimit = (host: string) => number;

export interface HostScheduler {
  acquire(host: string): Effect.Effect<void, never, never>;
  release(host: string): Effect.Effect<void, never, never>;
  /**
   * Wait for this host's next start slot. With `notAfter` (epoch ms), a slot
   * at or past it is not reserved: the wait ends at `notAfter` instead, so a
   * caller on a deadline gives up on time and leaves no reservation behind to
   * hold back the requests after it (#409).
   */
  waitForDelay(
    host: string,
    delayMs: number,
    notAfter?: number
  ): Effect.Effect<void, never, never>;
}
