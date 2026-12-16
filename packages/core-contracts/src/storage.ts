// Canonical storage types — crawl records, interfaces, and contracts
// All storage adapters (SQLite, D1, R2, filesystem) implement these interfaces.

import type { Effect } from "effect";

import type { AuditFailureDetail } from "./failure-reason";
import type {
  ClassifiedPageType,
  LinkSection,
  LinkSectionCounts,
  ScanScope,
  SitemapReadState,
} from "./index";
import type { JavascriptShipped } from "./javascript-shipped";
import type { RefusedFetch } from "./refused-fetch";
import type { UnverifiedReason } from "./services";
import type { SiteMetadata } from "./site-metadata";
import type {
  SeedTwinFallback,
  WafBlockedSummary,
  WafSuspectSummary,
} from "./waf-block";

// ============================================
// SHARED DOMAIN TYPES (used by storage + report)
// ============================================

export interface RedirectHop {
  url: string;
  /**
   * The status THIS url returned. `0` means no status was observed for this hop
   * — the fetcher that produced the chain saw the landing page but not the
   * redirect responses that led to it. Never substitute the final response's
   * status: a hop that returns 200 did not redirect (#1510).
   */
  statusCode: number;
  type: "http" | "javascript" | "meta-refresh";
}

export interface RedirectChain {
  sourceUrl: string;
  finalUrl: string;
  hops: RedirectHop[];
  chainLength: number;
  isLoop: boolean;
  endsInError: boolean;
  /**
   * The chain ended on a rate-limit response (429/430, or 503 + `Retry-After`),
   * so the destination's real status is unknown (#1829). Mutually exclusive
   * with `endsInError`: a throttled endpoint is unverified, not broken, and
   * `links/redirects` reports it as info rather than a failing chain. Optional
   * so chains persisted before #1829 read back unchanged.
   */
  endsRateLimited?: boolean;
  /**
   * The crawler followed this redirect and deliberately kept the row as a PAGE: the destination
   * is outside the crawl's scope (excluded, another site), so there is no page of its own to
   * audit it under and the source row holds the content (#1762). It has a 2xx status and a
   * different final URL, the shape of a row an older crawler stored for a redirect, so the
   * engine reads this flag to leave it a page. Optional: rows stored before it read back unchanged.
   */
  keptAsPage?: boolean;
  httpsToHttp: boolean;
  httpToHttps: boolean;
}

/**
 * One hop as it appears in a user-facing chain label: `url (301)`, or a bare
 * `url` when no status was observed for it.
 *
 * Lives beside `RedirectHop` because it is part of that type's contract: `0` is
 * the "not observed" sentinel, and it must never reach a report as `(0)`, which
 * reads like a real status code and is meaningless to a user. Every rule that
 * renders a hop uses this rather than interpolating `statusCode` itself.
 *
 * `displayUrl` overrides the text for the URL part, for rules that show a
 * pathname instead of the whole URL.
 */
export function formatRedirectHop(
  hop: RedirectHop,
  displayUrl?: string
): string {
  const url = displayUrl ?? hop.url;
  return hop.statusCode > 0 ? `${url} (${hop.statusCode})` : url;
}

export interface SecurityHeaders {
  hsts: string | null;
  csp: string | null;
  xFrameOptions: string | null;
  xContentTypeOptions: string | null;
  referrerPolicy: string | null;
  permissionsPolicy: string | null;
  xRobotsTag: string | null;
}

// ============================================
// ERROR TYPES
// ============================================

const BUSY_MARKER = "(database file: ";
const WAITED_MARKER = ", waited ";

/**
 * " The database file <path> stayed locked for <n> ms." read off the suffix the
 * storage layer appends to a busy error, or "" when it is not there. Plain
 * string searches, not a pattern: the text comes from an error message.
 */
function busyDetail(causeText: string): string {
  const start = causeText.lastIndexOf(BUSY_MARKER);
  if (start < 0) return "";
  const rest = causeText.slice(start + BUSY_MARKER.length);
  const waited = rest.lastIndexOf(WAITED_MARKER);
  const end = rest.indexOf(" ms)", waited);
  if (waited < 0 || end < 0) return "";
  const ms = rest.slice(waited + WAITED_MARKER.length, end);
  if (ms.length === 0 || ms.length > 9 || !/^\d+$/.test(ms)) return "";
  return ` The database file ${rest.slice(0, waited)} stayed locked for ${ms} ms.`;
}

export class StorageError extends Error {
  readonly _tag = "StorageError";
  readonly operation: string;
  readonly cause?: unknown;

  constructor(operation: string, cause?: unknown) {
    const causeText =
      cause instanceof Error ? cause.message : String(cause ?? "");
    const lower = causeText.toLowerCase();
    const isDbLocked =
      lower.includes("database is locked") ||
      lower.includes("database table is locked") ||
      lower.includes("sqlite_busy");

    // The storage layer appends "(database file: <path>, waited <ms> ms)" to a
    // busy error, so the message names what was busy and for how long (#1226).
    const which = busyDetail(causeText);

    const message = isDbLocked
      ? `Storage error during ${operation}: SQLite database is busy (locked).${which} Another squirrelscan crawl/report/analyze command may be running in parallel. Wait for it to finish and retry.`
      : `Storage error during ${operation}: ${cause}`;

    super(message);
    this.name = "StorageError";
    this.operation = operation;
    this.cause = cause;
  }

  static init(cause?: unknown): StorageError {
    return new StorageError("init", cause);
  }

  static close(cause?: unknown): StorageError {
    return new StorageError("close", cause);
  }

  static read(cause?: unknown): StorageError {
    return new StorageError("read", cause);
  }

  static write(cause?: unknown): StorageError {
    return new StorageError("write", cause);
  }
}

// SQLite failures that no retry fixes: the file is read-only for this process,
// cannot be opened, is not a database, or the disk is full. A crawl that hits
// one on a page hits it on every page, so it must end the run rather than be
// counted as one failed page (#403). "database is locked" is deliberately not
// here: another process can release it.
const PERMANENT_STORAGE_FAILURE =
  /readonly database|unable to open database|file is not a database|database disk image is malformed|database or disk is full|disk I\/O error/i;

/**
 * True when `error` is a {@link StorageError} caused by one of the failures
 * above. Read off the message, which every StorageError starts the same way,
 * so it also recognizes one that `Effect.runPromise` rethrew wrapped in a
 * FiberFailure (same message, no `_tag`).
 */
export function isPermanentStorageError(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.message.startsWith("Storage error during ") &&
    PERMANENT_STORAGE_FAILURE.test(error.message)
  );
}

// ============================================
// CRAWL METADATA
// ============================================

// "stopped" = the crawl loop was hard-interrupted mid-frontier, by the wall-clock
// backstop (stop()) or by Ctrl-C (#1672), NOT drained to completion (#969). Distinct from "completed"
// so a direct CrawlStorage consumer can't read a partial crawl as a full one; the
// pages collected before the interrupt are still analyzable/resumable.
export type CrawlStatus =
  | "running"
  | "paused"
  | "crawled"
  | "analyzed"
  | "completed"
  | "stopped"
  | "failed";

/**
 * The legal moves of `crawls.status` (#1659), as "to: the statuses it may be written from". Storage
 * checks it on every write that carries a status; a write the table does not list changes nothing
 * (a debug log, never a throw), so a late `stop()` cannot turn a finished crawl back into `paused`.
 *
 * ```
 * to         from
 * running    any            a crawl starts, resumes (paused, stopped) or is re-crawled (any finished status)
 * paused     running        stop() while the crawl loop is live
 * completed  running, paused   the loop drained (a stop() may have written paused first)
 * stopped    running, paused   the crawl-phase backstop cut the loop, or Ctrl-C (which may find the paused a stop() wrote)
 * crawled    running, paused, completed, stopped   the crawl is over and the audit moves on
 * analyzed   those, and crawled, analyzed          the rules phase ran (a re-analysis stays analyzed)
 * failed     running, paused   the crawl could not continue
 * ```
 */
export const CRAWL_STATUS_TRANSITIONS: Readonly<
  Record<CrawlStatus, readonly CrawlStatus[]>
> = {
  running: [
    "running",
    "paused",
    "crawled",
    "analyzed",
    "completed",
    "stopped",
    "failed",
  ],
  paused: ["running", "paused"],
  completed: ["running", "paused", "completed"],
  stopped: ["running", "paused", "stopped"],
  crawled: ["running", "paused", "completed", "stopped", "crawled"],
  analyzed: [
    "running",
    "paused",
    "completed",
    "stopped",
    "crawled",
    "analyzed",
  ],
  failed: ["running", "paused", "failed"],
};

/** Whether a crawl whose status is `from` may be written `to`. */
export function canTransitionCrawl(
  from: CrawlStatus,
  to: CrawlStatus
): boolean {
  return CRAWL_STATUS_TRANSITIONS[to].includes(from);
}

/**
 * Why a fetch was avoided (cache hit). Spans pages AND sub-resources (#107).
 * - `max-age`/`s-maxage`/`expires`/`immutable`: origin freshness honored — NO
 *   request was made at all (the cheapest, full bandwidth saving).
 * - `304`: a conditional GET was made and the server answered Not Modified
 *   (request spent, body bytes saved).
 * - `hash_match`: a full fetch happened but the content hash matched the prior
 *   crawl (request + body spent, but no re-parse/re-analysis).
 * - `stale-while-revalidate`: stale copy served now, no request this run.
 */
export type CacheHitReason =
  | "max-age"
  | "s-maxage"
  | "expires"
  | "immutable"
  | "304"
  | "hash_match"
  | "stale-while-revalidate";

/** Per-reason hit counts. Optional keys keep persisted blobs forward-compatible. */
export type CacheHitsByReason = Partial<Record<CacheHitReason, number>>;

/** A page whose body could not be decoded: the URL and the encoding the server declared. */
export interface UndecodableFetch {
  url: string;
  contentEncoding: string;
}

/** Most undecodable pages a crawl records by name; the count is never capped. */
export const MAX_UNDECODABLE_FETCHES = 20;

export interface CrawlStats {
  pagesTotal: number;
  pagesFetched: number;
  pagesFailed: number;
  /**
   * Fetch failures where the server actively refused the crawler (403 →
   * CrawlError `blocked`, 429 → `rate_limit`) — a subset of `pagesFailed`.
   * These fail the fetch BEFORE any page record is stored, so a walled ROOT
   * page leaves 0 stored pages; this count lets status derivation classify the
   * run as `blocked` rather than a generic empty crawl (#792). Optional for
   * backward compatibility with older persisted stats blobs.
   */
  pagesBlocked?: number;
  /**
   * The pages a WAF or bot manager answered with a challenge or block page
   * (#1253), with the provider, the matched signal and the status. A subset of
   * the fetches counted in `pagesBlocked` (a bare 403 is counted there but has
   * no provider marker). `seed` is set when the audited page itself was one: the
   * audit then fails whatever else was crawled. Optional for backward
   * compatibility with older persisted stats blobs.
   */
  wafBlocked?: WafBlockedSummary;
  /** Set when the crawl was re-seeded from the www/apex twin of a challenged seed host (#2257). */
  seedTwin?: SeedTwinFallback;
  /**
   * What decided which display categories applied when the audit was scored (#2512): the Stage-0
   * site profile and the detected technology ids. Stored so `squirrel report` rebuilds the same
   * score the audit printed. Absent on crawls written before it was stored.
   */
  commerceInputs?: { siteMetadata?: SiteMetadata; technologyIds: string[] };
  /**
   * Stored pages that look like a provider's refusal but carry no block marker (#1258).
   * Audited like any page; recorded so the report can warn. Optional for backward
   * compatibility with older persisted stats blobs.
   */
  wafSuspect?: WafSuspectSummary;
  /**
   * Fetches abandoned because the host was rate limiting (429/430, or a 503
   * carrying `Retry-After`) — a subset of `pagesFailed`, disjoint from
   * `pagesBlocked` (#1829).
   *
   * Kept separate because the two mean opposite things to a site owner:
   * `pagesBlocked` says a bot wall refused the crawler and the audit cannot be
   * trusted, while this says the numbers gathered are fine and some pages are
   * simply missing. Folding 429 into `pagesBlocked` (as it was until #1829)
   * reported ordinary Shopify throttling as bot protection. Optional for
   * backward compatibility with older persisted stats blobs.
   */
  pagesRateLimited?: number;
  /**
   * Fetches whose response arrived but whose body could not be decoded: the
   * server declared a `content-encoding` its bytes do not honour. A subset of
   * `pagesFailed`, disjoint from `pagesBlocked` and `pagesRateLimited`. The page
   * is missing from the analysis, so a report that scored what it did fetch is
   * `partial`, not `completed`, and says how many pages it lost. Optional for
   * backward compatibility with older persisted stats blobs.
   */
  pagesUndecodable?: number;
  /**
   * The pages counted in `pagesUndecodable`: URL and declared content-encoding,
   * capped at `MAX_UNDECODABLE_FETCHES` (repo#2557). Optional for backward
   * compatibility with older persisted stats blobs.
   */
  undecodableFetches?: UndecodableFetch[];
  /**
   * Why the crawl's ENTRY url could not be audited, when it could not (#1822).
   * The crawler records the first failure it sees, preferring the seed over a
   * sitemap/discovered URL, across all three shapes a root failure takes: a
   * failed fetch (DNS/TLS/connection/timeout/5xx), a stored 4xx page, and a
   * refusal before any request (robots disallow, off-site redirect).
   *
   * Read ONLY by the zero-content branches of `deriveAuditStatus`, so a healthy
   * site whose seed happened to 404 still scores normally. Optional for
   * backward compatibility with stats blobs persisted before #1822; absent
   * falls back to the generic "No pages were crawled" reason.
   */
  rootFailure?: AuditFailureDetail;
  pagesSkipped: number;
  pagesUnchanged: number;
  /**
   * Pages served from cache with NO network request at all (origin freshness
   * honored — max-age/Expires/immutable). Subset of pagesUnchanged. Optional
   * for backward compatibility with older persisted stats. (#106)
   */
  pagesCacheFresh?: number;
  /** Approximate bytes saved by skipping fresh requests entirely. (#106) */
  bytesCacheSaved?: number;
  /**
   * Sitemap discovery stopped before visiting every entry point, so an empty
   * sitemap set is UNCONFIRMED rather than evidence the site has none
   * (squirrelscan/repo#1733). Optional for backward compatibility with older
   * persisted stats blobs; absent reads as "the walk completed".
   */
  sitemapDiscoveryTruncated?: boolean;
  /**
   * How completely the sitemap walk read the site's sitemaps (see
   * `SitemapReadState`). Optional: stats persisted before it existed omit it,
   * which reads as unknown, never as complete.
   */
  sitemapReadState?: SitemapReadState;
  /**
   * The crawl did not follow links: it fetched the seed and the sitemap URLs
   * only (Quick level, sitemap scope), so internal link targets outside them
   * were never fetched and their status is unknown (repo#2729). Not set when
   * link discovery was on, or was re-enabled because the sitemaps yielded
   * nothing to crawl. Optional for backward compatibility; absent reads as
   * "links were followed".
   */
  linkDiscoveryOff?: boolean;
  /**
   * The crawl was given an explicit URL list (`targetUrls`, #1777) and fetched exactly those: no links
   * followed, no sitemap read, no discovery probes. Site-scope rules read this and skip.
   */
  targetedRun?: boolean;
  /**
   * A targeted run that also fetched a comparison set (`compareUrls`, #2096). A site-scope rule that declares
   * `comparisonSet: "listed-pages"` runs over the fetched pages instead of skipping with `targeted-run`.
   */
  comparisonRun?: boolean;
  /** Targeted run: URLs in the list past `MAX_TARGET_URLS`, counted and not stored (#1777). */
  targetsOverLimit?: number;
  /**
   * External link checking this run (repo#2729): distinct external links the
   * pages carry, how many were checked, and the per-audit limit that capped it.
   * Set by the external-link phase when it ran; absent when it did not.
   * `notRequested` counts the links never requested because they look like an
   * action or carry a token (repo#2759), included in `found` but not
   * `checked`; `notRequestedLinks` is a sample of them, most-linked first,
   * each URL with its token-like values masked, `pageCount` the pages linking it.
   */
  externalLinkCheck?: {
    found: number;
    /**
     * The links selected to check under the limit. Includes any the time budget
     * then ran out on (`outOfTime`), so `found - checked` stays the over-limit
     * count the rules report.
     */
    checked: number;
    cap: number;
    notRequested?: number;
    notRequestedLinks?: Array<{
      href: string;
      sourcePages: string[];
      pageCount?: number;
    }>;
    /** pub#770: links never requested because the egress policy refuses their address. */
    refused?: number;
    /** Of those, the ones refused on the URL alone, before any were selected under the limit. */
    refusedByUrl?: number;
    refusedLinks?: Array<{
      href: string;
      sourcePages: string[];
      pageCount?: number;
    }>;
    /**
     * repo#2613: of the `checked` links, the ones the check's time budget ran
     * out on before they were answered. Never requested or never waited on,
     * so not checked; absent when the check finished.
     */
    outOfTime?: number;
  };
  /**
   * Root fetches (robots.txt, sitemaps, llms.txt, the Markdown probe) the site
   * REFUSED with a 401/403/429 or a bot-challenge 503, capped at
   * `MAX_REFUSED_FETCHES`. A refusal is a coverage failure, not an observation
   * that the file is absent, so the rules read this to say "refused" instead of
   * "not found". Optional for backward compatibility with older persisted
   * stats blobs; absent reads as "nothing was refused".
   */
  refusedFetches?: RefusedFetch[];
  /**
   * Per-reason cache-hit counts across pages AND sub-resources (#107/#108).
   * Drives the hits-by-reason breakdown. Optional for backward compatibility.
   */
  cacheHitsByReason?: CacheHitsByReason;
  /**
   * Sub-resources (CSS/JS/img/fonts) reused from cache without a full transfer
   * this run (origin-fresh or 304). Subset of resources checked. (#107)
   */
  resourceCacheFresh?: number;
  /** Approximate sub-resource bytes saved by cache reuse this run. (#107) */
  resourceBytesCacheSaved?: number;
  linksTotal: number;
  imagesTotal: number;
  bytesTotal: number;
  avgLoadTimeMs: number;
}

/**
 * Aggregate cache stats for a whole audit, derived from {@link CrawlStats} +
 * sub-resource cache results. Persisted on the report and surfaced in the
 * dashboard panel + CLI/HTML report line (#108). Spans pages and sub-resources.
 */
export interface CacheStats {
  /** Total cacheable items considered (pages + sub-resources). */
  total: number;
  /** Items served from cache without a full transfer (any reason). */
  hits: number;
  /** hits / total, 0–1. (Computed; carried for convenience.) */
  hitRate: number;
  /** Approximate total bytes saved by cache reuse. */
  bytesSaved: number;
  /** Hit counts keyed by reason (304 vs max-age vs hash-match, …). */
  hitsByReason: CacheHitsByReason;
  /** Breakdown for the page vs sub-resource split. */
  pages: { total: number; hits: number; bytesSaved: number };
  resources: { total: number; hits: number; bytesSaved: number };
}

export interface CrawlMetadata {
  id: string;
  baseUrl: string;
  seedUrl?: string;
  originalUrl?: string;
  startedAt: number;
  completedAt?: number;
  status: CrawlStatus;
  config: CrawlerConfigSnapshot;
  stats: CrawlStats;
  /**
   * The report scope stamped after this crawl was analyzed. Kept on the crawl
   * so a later `squirrel report` can reconstruct the same coverage disclosure
   * the original audit printed. Absent on crawls written before it was stored.
   */
  scanScope?: ScanScope;
  /**
   * The report's JavaScript shipped block (squirrelscan/repo#3397), stamped
   * after the rules phase so a later `squirrel report` shows the same line.
   * Absent on crawls written before it was stored.
   */
  javascript?: JavascriptShipped;
  /**
   * When `squirrel self disk --prune` reclaimed this audit's derived data
   * (#1912). Absent for every audit that has not been reclaimed.
   *
   * The audit is still listed, and its crawl row and page cache remain, but its
   * report can no longer be rebuilt: the rule results it was assembled from are
   * gone. Read this before rendering, diffing or using it as a baseline.
   */
  retiredAt?: number;
}

export interface CrawlerConfigSnapshot {
  maxPages: number;
  concurrency: number;
  perHostConcurrency: number;
  delayMs: number;
  perHostDelayMs: number;
  /**
   * Rate-limit backoff ceiling in force for this crawl (#1829). Optional so
   * crawl rows recorded before the setting existed still read back.
   */
  maxBackoffMs?: number;
  timeoutMs: number;
  userAgent: string;
  /**
   * The robots.txt group token, when it differs from `userAgent`
   * (squirrelscan/repo#3271). Optional so crawl rows recorded before it read back.
   */
  robotsUserAgent?: string;
  followRedirects: boolean;
  respectRobots: boolean;
  incremental: boolean;
  include: string[];
  exclude: string[];
  allowQueryParams: string[];
  dropQueryPrefixes: string[];
  allowedDomains: string[];
  /** The crawl sent `Cache-Control: no-cache` on page fetches (#2032). Absent when it did not. */
  noCache?: boolean;
  /**
   * The URL list of a targeted run (#1777), kept so a resume under another list, or a normal one, is
   * refused: it would mix two scopes in one crawl. Absent on a normal crawl.
   */
  targetUrls?: string[];
  /** The comparison set of a targeted run (#2096), kept with `targetUrls` so a resume under another set is refused. */
  compareUrls?: string[];
}

// ============================================
// PAGE RECORDS
// ============================================

export interface ResponseHeaders {
  /** The media type of the Content-Type header only, lowercased (`text/html`). */
  contentType: string | null;
  /**
   * The `charset` parameter of the Content-Type header, as sent with quotes
   * dropped (pub#674), so core/charset can read a header-only declaration.
   * Optional for records that predate it; absent reads as "no charset".
   */
  contentTypeCharset?: string | null;
  contentEncoding: string | null;
  cacheControl: string | null;
  /**
   * Legacy Expires header — freshness fallback when Cache-Control has no
   * max-age. Optional for backward compatibility with records/literals that
   * predate browser-cache emulation.
   */
  expires?: string | null;
  vary: string | null;
  etag: string | null;
  server: string | null;
  lastModified: string | null;
  link: string | null;
  serverTiming: string | null;
  age: string | null;
  xCache: string | null;
  cfCacheStatus: string | null;
  xVercelCache: string | null;
  altSvc: string | null;
  acceptRanges: string | null;
  /**
   * Version-revealing headers (security/version-disclosure, #713). Optional for
   * records that predate the rule; absent reads as "not sent".
   */
  xPoweredBy?: string | null;
  xAspNetVersion?: string | null;
  xAspNetMvcVersion?: string | null;
  xGenerator?: string | null;
  /**
   * Raw Set-Cookie header value(s), "\n"-joined when a page sets more than
   * one (via `Headers.getSetCookie()` — comma-joining is ambiguous with
   * commas embedded in a cookie's own Expires attribute).
   * See packages/rules/src/security/cookie-flags.ts's splitter. Optional for
   * backward compatibility with records that predate the security/cookie-flags
   * rule (#748).
   */
  setCookie?: string | null;
  /**
   * The response headers technology detection reads (`TECH_DETECT_HEADER_NAMES`
   * in @squirrelscan/utils), by lower-cased name, each value cut to
   * `TECH_DETECT_HEADER_MAX_CHARS` (pub#871). A header detection only tests for
   * presence (`TECH_DETECT_PRESENCE_HEADERS`) holds "1", and `set-cookie` holds
   * the cookie names (`name=`, one per line), never their values. Optional for
   * records that predate it; absent reads as "none sent".
   */
  techHeaders?: Record<string, string> | null;
  /**
   * `false` when the response headers were NOT recorded for this page (a record
   * stored without them, or a fetcher that did not return them), so a null
   * header here means "unknown", not "the response had no such header". Absent
   * or `true` reads as recorded. Rules that judge a header's absence
   * (perf/bad-caching) report "not checked" for a page marked `false` (repo#4641).
   */
  recorded?: boolean;
}

export interface PageRecord {
  url: string;
  normalizedUrl: string;
  finalUrl: string;
  depth: number;
  parentUrl?: string;
  redirectChain?: RedirectChain;

  status: number;
  contentType: string | null;
  sizeBytes: number;
  loadTimeMs: number;
  ttfb?: number;
  downloadTime?: number;
  fetchedAt: number;

  etag: string | null;
  lastModified: string | null;
  contentHash: string;

  html: string | null;
  parsedData: string | null;
  headers: ResponseHeaders;
  securityHeaders: SecurityHeaders;

  /**
   * Request headers sent when this entry was fetched, used for Vary-aware cache
   * keying (browser-cache emulation). Only the small, stable set we actually
   * vary on is stored. Optional for backward compatibility with older records.
   */
  requestHeaders?: Record<string, string> | null;

  /**
   * Which fetcher/egress served this page (e.g. "cloud-render", "fetch",
   * "browser") + why a fallback egress served it (e.g. "render-block") (#512).
   * Optional/backward-compatible: absent on records written before #512.
   */
  fetcherId?: string;
  fallbackReason?: string;

  /**
   * sha256 of the NORMALIZED raw source (Cloudflare challenge-platform injection
   * stripped) at the last render-path probe (#839). Lets a re-run reuse the
   * stored render when the origin rolls its Last-Modified but the real content is
   * unchanged. Absent on records written before #839 and on pages never probed.
   */
  sourceHash?: string | null;

  /**
   * sha256 of the page's EXACT stored HTML bytes (#1990), or null when the write
   * path could not produce one.
   *
   * Deliberately NOT {@link contentHash}, which is whitespace-NORMALIZED
   * (`computeNormalizedContentHash`) so the incremental crawler can call a
   * reformatted page unchanged. Two pages that differ only in whitespace share a
   * `contentHash` and parse to different word counts, inline-script lengths and
   * `<pre>` text — so keying a rule-result cache on it would replay one page's
   * verdicts onto another's markup. This field is the exact identity that key
   * needs; a null simply means the page does not participate in the cache.
   */
  htmlHash?: string | null;
}

// ============================================
// FRONTIER RECORDS
// ============================================

/**
 * How every frontier `reason` written for a URL the host rate limited begins
 * (#2419). The crawler marks such a URL `failed` and stores no page, so the
 * engine finds it by this prefix to treat it as unverified, not missing.
 */
export const RATE_LIMITED_FRONTIER_REASON_PREFIX = "Rate limited";

export type FrontierStatus =
  | "pending"
  | "fetching"
  | "done"
  | "failed"
  | "skipped";

/**
 * The legal moves of `frontier.status` (#1659), as "to: the statuses it may be written from". A URL
 * is reserved (`pending` to `fetching`) by the pop that hands it to a worker, and only that worker's
 * result may finish it (`fetching` to `done`, `failed` or `skipped`). A resume puts a reserved but
 * unfinished URL back (`fetching` to `pending`). A write the table does not list changes nothing.
 *
 * ```
 * to        from
 * fetching  pending
 * done      fetching
 * failed    fetching
 * skipped   fetching
 * pending   fetching       resetStaleFetching on resume
 * ```
 */
export const FRONTIER_STATUS_TRANSITIONS: Readonly<
  Record<FrontierStatus, readonly FrontierStatus[]>
> = {
  pending: ["fetching"],
  fetching: ["pending"],
  done: ["fetching"],
  failed: ["fetching"],
  skipped: ["fetching"],
};

/** Whether a frontier entry whose status is `from` may be written `to`. */
export function canTransitionFrontier(
  from: FrontierStatus,
  to: FrontierStatus
): boolean {
  return FRONTIER_STATUS_TRANSITIONS[to].includes(from);
}

// "carried" = a page holding open carried findings, pre-seeded ahead of generic
// discovery so its findings get re-checked within budget (#1146).
export type FrontierSource = "seed" | "sitemap" | "discovered" | "carried";

export interface FrontierRecord {
  normalizedUrl: string;
  rawUrl: string;
  depth: number;
  parentUrl?: string;
  priority: number;
  status: FrontierStatus;
  source: FrontierSource;
  enqueuedAt: number;
  fetchedAt?: number;
  retryCount: number;
  reason?: string;
}

// ============================================
// LINK RECORDS
// ============================================

export type LinkPosition =
  | "header"
  | "footer"
  | "nav"
  | "content"
  | "sidebar"
  | "unknown";

export interface LinkRecord {
  href: string;
  isInternal: boolean;
  status?: number;
  error?: string;
  checkedAt?: number;
  wafBlocked?: boolean;
  wafProvider?: string;
  /** Why a `wafBlocked` link is unverifiable (pub#821), when the checker said. */
  unverifiedReason?: UnverifiedReason;
  /**
   * The target answered with rate limiting (429/430, or 503 + `Retry-After`),
   * so its real status is unknown (#1829). Persisted rather than re-derived
   * from `status` because the 503 case cannot be recognised from the code
   * alone, and the rules only ever see the stored row.
   */
  rateLimited?: boolean;
}

export interface LinkAppearanceRecord {
  href: string;
  pageUrl: string;
  anchorText: string;
  position: LinkPosition;
  rel?: string[];
  isNofollow: boolean;
}

// ============================================
// IMAGE RECORDS
// ============================================

export interface ImageRecord {
  src: string;
  status?: number;
  error?: string;
  checkedAt?: number;
  contentType?: string;
  size?: number;
}

export interface ImageAppearanceRecord {
  src: string;
  pageUrl: string;
  alt?: string;
  width?: string;
  height?: string;
  isLazyLoaded: boolean;
  inFigure: boolean;
}

export interface ResourceSizeRecord {
  type: "css" | "image";
  url: string;
  status: number | null;
  error: string | null;
  contentType: string | null;
  sizeBytes: number | null;
  sourcePages: string[];
  /**
   * Compression + caching metadata captured per sub-resource (#107). All
   * optional for backward compatibility with records written before #107.
   */
  /** content-encoding (gzip/br/deflate/zstd) or null for identity/none. */
  contentEncoding?: string | null;
  /** Bytes actually transferred over the wire (compressed body). */
  transferBytes?: number | null;
  /** Cache-Control header verbatim (drives freshness + the bad-caching rule). */
  cacheControl?: string | null;
  /** ETag validator, if present. */
  etag?: string | null;
  /** Last-Modified validator, if present. */
  lastModified?: string | null;
  /**
   * Vary header verbatim. When present (non-empty / not just trivial), the
   * sub-resource is NOT reused from cache — the resource checker sends a fixed,
   * minimal request context and cannot reason about variant matching, so it
   * conservatively re-fetches rather than risk serving the wrong variant. (#107)
   */
  vary?: string | null;
  /**
   * Cache-hit reason if this resource was reused from a prior crawl without a
   * full transfer this run; null/absent on a real (miss) fetch. (#107)
   */
  cacheReason?: CacheHitReason | null;
  /**
   * Natural pixel size and animation from the image's header (#470), carried
   * on a cache hit like the rest of the record. Null when unknown, and on
   * every CSS row and every row written before migration 32.
   */
  naturalWidth?: number | null;
  naturalHeight?: number | null;
  animated?: boolean | null;
}

export interface SitemapUrlStatusRecord {
  url: string;
  status: number | null;
  error: string | null;
  /**
   * The URL answered with rate limiting (429/430, or 503 + `Retry-After`), so
   * its real status is unverified (#1829). Kept out of the sitemap-4xx finding:
   * a throttled sitemap entry is not a dead one.
   */
  rateLimited?: boolean;
}

/**
 * A sub-resource record from a PRIOR crawl, paired with when that crawl ran, so
 * the resource checker can apply the same browser-like freshness logic to
 * sub-resources as to pages (#107). `fetchedAt` is the prior crawl's startedAt
 * (resource records have no per-row timestamp; the crawl start is the closest
 * proxy and is conservative — it makes the entry look slightly OLDER than it is).
 */
export interface CachedResourceRecord extends ResourceSizeRecord {
  /** Epoch ms of the prior crawl that produced this record. */
  fetchedAt: number;
}

// ============================================
// SMART AUDITS — SITE-SCOPED FINDING STORE (#110)
// ============================================
//
// Cross-crawl, site-keyed finding state. Unlike rule_results (keyed by
// crawl_id), these tables persist per-page finding state across audits so a
// partial re-audit can carry forward issues on un-crawled pages and supersede
// re-crawled ones (evidence-based). Gated behind the `smart_audits` flag.

/** Lifecycle state of a persisted finding. */
export type FindingState = "open" | "resolved" | "stale";

/**
 * Provenance of a PERSISTED finding row. Two values only — the store's column is
 * constrained to them, so widening this type is a schema change, not a type edit.
 * The report-level value space is {@link CheckProvenance}, which adds
 * "unrendered" as a purely derived distinction (#1652).
 */
export type FindingProvenance = "fresh" | "carried";

/**
 * Provenance of a finding as SURFACED in a report (#1652). Derived at merge
 * time, never persisted:
 *  - "fresh"      — evaluated on a page rendered this run.
 *  - "carried"    — inherited from an EARLIER audit that observed it on a page
 *                   this run did not re-render. Implies a prior audit exists.
 *  - "unrendered" — the finding's page has never been rendered by ANY audit of
 *                   this site (it was discovered, e.g. from a sitemap, but sat
 *                   outside every run's page budget). Nothing earlier observed
 *                   it, so it must never be labelled "carried" and never
 *                   carries a `lastSeenAt`.
 */
export type CheckProvenance = FindingProvenance | "unrendered";

/**
 * A single persisted finding, keyed by (siteKey, normalizedUrl, ruleId,
 * checkName, locator). `locator` defaults to "" (whole-page check). The
 * fingerprint = sha256(status + message + value + expected) detects change /
 * resolution between crawls.
 */
export interface PageFindingRecord {
  siteKey: string;
  normalizedUrl: string;
  ruleId: string;
  checkName: string;
  /** Stable within-page locator (item id / selector). "" = whole-page check. */
  locator: string;
  status: string;
  /** Rule severity at last write — kept for surfacing carried findings. */
  severity: string;
  message: string;
  value: string | null;
  expected: string | null;
  /** JSON-serialized extra payload (items/details/pages) for report rebuild. */
  payload: string | null;
  fingerprint: string;
  firstSeenAt: number;
  lastSeenCrawlId: string;
  lastSeenAt: number;
  provenance: FindingProvenance;
  state: FindingState;
}

/** Lifecycle state of a known site page. */
export type SitePageState = "active" | "removed";

/**
 * Tuning for {@link CrawlStorage.compactFindings}. All bounds are conservative
 * hardcoded defaults (no `squirrel.toml` surface in v1, #197); these knobs exist
 * for tests. Compaction ONLY ever prunes terminal rows — `resolved`/`stale`
 * findings and `removed` site_pages — and NEVER touches `open` findings or
 * `active` pages (the #110 carry-indefinitely invariant).
 */
export interface CompactFindingsOptions {
  /** Prune terminal rows older than this many ms. Default ~90d. */
  maxAgeMs?: number;
  /** Per-siteKey cap on terminal findings; keep the NEWEST. Default ~5000. */
  maxTerminalFindings?: number;
  /** Override "now" (epoch ms) for the age cutoff — tests only. */
  now?: number;
}

/** A page known to belong to a site, with its last-observed status + state. */
export interface SitePageRecord {
  siteKey: string;
  normalizedUrl: string;
  lastStatus: number;
  state: SitePageState;
  lastSeenCrawlId: string;
  lastSeenAt: number;
  /**
   * (#1350) The page this one counts under when it is a query-string variant of a crawled page of the
   * same path (the report fold's target, `canonicalVariantMap`). Absent or null: the page is its own
   * page. Optional and recorded only by producers that know it, so a store that never writes it, and a
   * report with no variants, stay byte-identical to before.
   */
  canonical?: string | null;
  /**
   * (pub#2099) The page checks the run that last crawled this page did NOT evaluate there, as
   * `${ruleId}|${checkName}`: skipped for want of data (perf/ttfb with no timing), stopped at a
   * work cap, or not emitted while the check ran on other pages. A full audit scores such a check
   * on the page as neither pass nor fail, so a later run that carries the page must too, rather
   * than count it as a clean pass. Never names a check the page holds a finding row for (that row
   * holds the verdict), so a scorer takes one pass per entry off the carried pages without reading
   * their rows. A rule that did not run on the page at all names no check and is not recorded.
   *
   * Absent, null or empty: nothing recorded, and a carried page earns a pass for every check it
   * holds no finding for, as before this field existed (a row written by an older engine or
   * store reads that way). The row is replaced whole each time the page is crawled, so a record
   * never outlives the crawl that wrote it.
   */
  notEvaluated?: string[] | null;
}

// ============================================
// PAGE FEATURES ACCUMULATOR (#1022)
// ============================================
//
// One row per crawled URL, upserted while the page's DOM is still live during
// the streaming rule loop (#1021). It distills the per-page scalars the ~30
// site rules that currently scan `SiteData.pages` actually read (duplicate
// title/description, page-type rollups, template clustering, transfer weight,
// secret hits) so those rules can query bounded SQL aggregates instead of
// holding every parsed page resident. Purely additive: nothing reads these rows
// yet (PR-A of the streaming-engine blueprint); the accumulator is always
// written, v1 behaviour is byte-identical.

/**
 * What one page contributes to the report's page structure block (#2307): its links counted per
 * section and the page classifier's answer. Absent from a page's scalars when the page has
 * neither a link section nor a classification (a parse stored before the classifier existed).
 */
export interface PageStructureScalars {
  /**
   * Links per section, every anchor counted. Links with no section at all (an old parse) are
   * left out, so `unknown` means "the page says nothing about where this sits".
   */
  sections: Partial<Record<LinkSection, number>>;
  /** Internal links in the header, footer, navigation or sidebar. */
  chromeInternal: number;
  /** Internal links in the page content. */
  contentInternal: number;
  /** The classifier's page type answer; null when the page was not classified. */
  pageType: ClassifiedPageType | null;
  /** The classifier fell back to the markup rules for part of this page. */
  degraded: boolean;
}

/**
 * The per-page scalars the REPORT needs and no rule reads (#2343).
 *
 * `reconstructReport` used to recover these by re-parsing every stored page —
 * a second full DOM build per page, for ~200 bytes of output each. They are
 * captured instead by the one pass that already has the DOM live (the streamed
 * page-rule loop) and stored alongside the rest of the page's features.
 *
 * Everything the report needs that is ALREADY a feature column (title,
 * description, canonical, schemaTypes) stays there; this carries only what had
 * no other home. `ogImage` is the one exception: the column of that name is the
 * site-chrome signal, resolved to an absolute URL and cut at 200 characters,
 * and the report shows the page's own value. Bounded by construction: short
 * strings, a count and a flag, never a slice of the page body.
 */
export interface PageReportScalars {
  /** Raw `<meta name="robots">` content. */
  metaRobots: string | null;
  ogTitle: string | null;
  ogDescription: string | null;
  ogUrl: string | null;
  ogType: string | null;
  ogSiteName: string | null;
  /** Raw `og:image`, as the report shows it (not the normalized feature column). */
  ogImage: string | null;
  /** Raw `<meta name="twitter:card">` content. */
  twitterCard: string | null;
  /** `parsed.h1.count` — drives the report's multiple-H1 summary. */
  h1Count: number;
  /** `parsed.content.isThinContent` — stored, not re-derived from wordCount,
   *  because the parser has two code paths that set it. */
  thinContent: boolean;
  /**
   * Link sections and page type for the report's page structure block (#2307). Optional: absent
   * on a row stored before it existed, and on a page with no section or classification data.
   */
  structure?: PageStructureScalars;
}

/** One `<link rel="alternate" hreflang>` annotation, as the parser extracts it. */
export interface HreflangAlternate {
  /** The hreflang value, lowercased (`en-gb`, `de`, `x-default`). */
  hreflang: string;
  /** Absolute URL, resolved against the page URL. */
  href: string;
}

/**
 * A page's navigation link set (links/nav-set-divergence): the internal links it carries in
 * header, navigation and footer chrome, normalized and sorted, minus its own URL. `hrefs` is
 * the full set when `count` is at most 200 and empty above that (an oversized page is not
 * compared). `hash` identifies the full set either way.
 */
export interface NavLinkSet {
  hash: string;
  count: number;
  hrefs: string[];
}

/**
 * One accumulated page-features row (keyed by crawlId + normalizedUrl in the
 * table; `crawlId` is a method parameter, mirroring {@link PageRecord}). Hashes
 * are the same content hashes the crawler already computes, so duplicate scans
 * are `GROUP BY <hash>` rather than O(pages²) JS comparisons. The three
 * boolean-presence fields (`robotsNoindex`, `visibleAuthor`, `visibleDate`) are
 * stored as 0/1 INTEGER — the eeat/legal per-URL rules only need presence, not
 * the underlying string.
 */
export interface PageFeatureRow {
  normalizedUrl: string;
  status: number;
  depth: number;
  /** Raw <title>; kept for surfacing a representative sample in duplicate groups. */
  title: string | null;
  /** Hash of the normalized title (duplicate-title grouping key). */
  titleHash: string | null;
  /** Raw <meta description>; kept for the duplicate-description sample. */
  description: string | null;
  /** Hash of the normalized description (duplicate-description grouping key). */
  descHash: string | null;
  /** Visible-content hash (duplicate-content grouping key). */
  contentHash: string | null;
  wordCount: number | null;
  /** Coarse page classification (e.g. "article", "product", "listing"). */
  pageType: string | null;
  /** Distinct schema.org @types present on the page. */
  schemaTypes: string[];
  /** meta robots / X-Robots-Tag noindex present. */
  robotsNoindex: boolean;
  canonical: string | null;
  /** A visible (non-schema) author byline was detected. */
  visibleAuthor: boolean;
  /** A visible published/modified date was detected. */
  visibleDate: boolean;
  /** Wire bytes transferred for the page document (compressed body). */
  transferBytes: number | null;
  /** Template fingerprint (near-identical page shell clustering key). */
  templateFp: string | null;
  /** Count of leaked-secret matches found on the page. */
  secretHits: number | null;
  /**
   * Token-exact meta-robots noindex (`robots.split(",").map(trim).includes("noindex")`)
   * — the meta-ONLY notion the crawl/robots-meta-conflict + crawl/noindex-in-sitemap
   * rules use. Deliberately DISTINCT from `robotsNoindex`, which is the combined
   * meta-OR-header substring notion `isPageIndexable` uses (#1022, PR-D).
   */
  metaNoindex: boolean;
  /**
   * `isPageIndexable(parsed, headers).reasons` — the meta+header indexability
   * reasons only (e.g. ["meta:noindex"], ["header:noindex"], or ["unparseable"]).
   * The robots.txt reason is site-level, so rules append `"robots.txt:disallowed"`
   * themselves from `ctx.site.robotsTxt` at run time; storing the 2-arg subset here
   * lets both the 2-arg (indexability-conflicts) and 4-arg (all-noindex,
   * schema-noindex) callers be reconstructed exactly. Bounded (≤2 short strings).
   */
  indexableReasons: string[];
  /** `getRichResultTypes(parsed.schemas)` — canonical-cased rich-result @types (≤16). */
  richResultTypes: string[];
  /**
   * The page's declared NAP (Name / Address / Phone), from `extractNapSignal`
   * (@squirrelscan/utils). `local/nap-consistency` compares these across pages to
   * find contact-detail drift, so the SAME extractor feeds this row and the rule's
   * legacy `ctx.site.pages` path — the two must never diverge.
   *
   * Business name from LocalBusiness/Organization JSON-LD, or null.
   */
  napName: string | null;
  /** Canonical phone keys (trailing subscriber digits), deduped, ≤4 per page. */
  napPhones: string[];
  /** Display form of `napPhones[i]` as the page rendered it (parallel array). */
  napPhoneFormats: string[];
  /** Canonical postal-address key (abbreviations expanded), or null. */
  napAddress: string | null;
  /** The postal address as the page rendered it (≤200 chars). */
  napAddressFormat: string | null;
  /** The page carries at least one `tel:` link. */
  napTelLink: boolean;
  /** The page carries at least one `mailto:` link. */
  napMailtoLink: boolean;
  /**
   * The page's site-chrome assets, from `extractSiteChromeSignal`
   * (@squirrelscan/rules). `social/asset-divergence` compares these across the
   * corpus to find pages running a different (usually stale) layout, so the SAME
   * extractor feeds this row and the rule's legacy `ctx.site.pages` path — the
   * two must never diverge. Each is bounded to
   * `SITE_CHROME_MAX_VALUE_CHARS` (200).
   *
   * Absolute URL of the primary `<link rel="icon">`, or null.
   */
  faviconHref: string | null;
  /** `<meta name="theme-color">` content, lowercased, or null. */
  themeColor: string | null;
  /** Absolute URL of the page's `og:image` (the default/fallback one), or null. */
  ogImage: string | null;
  /**
   * The page's hreflang alternates (#489), as `parsePage` extracted them
   * (bounded there). The duplicate title and description rules read these to
   * leave reciprocal same-language region variants out of their groups. Null
   * when the page declares none, and on a row or replayed payload written before
   * the field existed, which exempts nothing: the rules then behave as before.
   */
  hreflangAlternates: HreflangAlternate[] | null;
  /**
   * Flesch Reading Ease of the page body (0..100, rounded), the same number content/reading-level
   * reports; null when the body is too short to score. Optional: absent on a row stored before
   * it existed, which reads as null (content/voice-consistency then has no sample).
   */
  readingLevel?: number | null;
  /**
   * Per-page counts of the spellings content/terminology-consistency compares (sign in / log in,
   * email / e-mail, sign up / register, FAQ / Faq, product-name casing). Keys are fixed short ids
   * such as "signin.log_in" or "brand.lower", values are capped counts: bounded by the variant
   * table, never raw text. Null when none occur. Optional: absent on a row stored before it
   * existed, which reads as null (the rule then has no sample for the page).
   */
  terminologyVariants?: Record<string, number> | null;
  /**
   * The page's navigation link set (see {@link NavLinkSet}); null when it has no internal
   * chrome links. Optional: absent on a row stored before it existed, which reads as null
   * (links/nav-set-divergence then does not compare that page).
   */
  navLinkSet?: NavLinkSet | null;
  /**
   * 64-bit simhash of the page's main text (nav, header, footer and aside dropped), 16 hex chars.
   * Null when the main text is under 100 words, the page redirects, or it has no body. Optional:
   * absent on a row stored before it existed, which reads as null (content/near-duplicate does
   * not judge the page).
   */
  contentSimhash?: string | null;
  /**
   * Report-only per-page scalars (#2343). Null on a row written before schema
   * v30, which is what makes the report's fallback parse reachable rather than
   * dead code.
   */
  reportScalars: PageReportScalars | null;
}

/** Which hashed field a {@link SiteQuery.duplicateGroups} scan is keyed on. */
export type PageFeatureDuplicateField = "title" | "description" | "content";

/**
 * A set of URLs sharing one identical hashed value (title / description /
 * visible content). `urls` is bounded (capped per group) and deterministically
 * ordered; `sample` is a representative raw value (the shared title/description
 * text) or null for content-hash groups where no scalar text is carried.
 */
export interface DuplicateGroup {
  hash: string;
  sample: string | null;
  urls: string[];
  /** Total pages in the group before the per-group url cap (may exceed urls.length). */
  count: number;
}

/** A set of URLs sharing one template fingerprint (near-identical shell). */
export interface TemplateCluster {
  fp: string;
  urls: string[];
  /** Total pages in the cluster before the per-cluster url cap. */
  count: number;
}

/**
 * Read-only, bounded aggregate view over one crawl's {@link PageFeatureRow}s +
 * the existing link_appearances graph, threaded onto RuleContext as the
 * `ctx.siteQuery` replacement for `SiteData.pages` (blueprint §2). Small
 * aggregates are pre-materialized so site rules stay synchronous; `pagesMatching`
 * is an async cursor so a rare full scan never pins the whole page set.
 *
 * PR-A defines this contract only — the concrete implementation (built over the
 * SQLite read methods below + the existing `getAllIncomingLinkCounts`) lands in
 * a later PR alongside the streaming loop. Declared here so `packages/rules` can
 * depend on the shape without importing crawler internals.
 */
/** A crawled page's title and H1 texts, as `links/anchor-mismatch` compares anchors against them. */
export interface AnchorGraphPage {
  title: string | null;
  h1: string[];
  /** HTTP status, null when unknown. */
  status: number | null;
  contentType: string | null;
  /** A title or H1 exists (the full text, not the clipped copies above). */
  hasHeading: boolean;
  /** The title or an H1 has letters in a script written without spaces. */
  headingForeign: boolean;
  /** Folded words of the FULL title and ALL H1s (capped); the clipped copies are display only. */
  headingTokens: string[];
  /** Closed forms of hyphenated compounds in the title and H1s; compared by equality only. */
  headingJoined?: string[];
  /** A cap or an over-long word cut the word list: a pair with no shared word is not judged. */
  headingTruncated: boolean;
}

/** The distinct contextual anchor texts one source page uses to link one target page. */
export interface AnchorGraphPair {
  source: string;
  target: string;
  /** Distinct anchor texts, clipped for display and capped per pair. */
  texts: string[];
  /** Identity of each text from its FULL content (the display text is clipped), same order. */
  textKeys: string[];
  /** Distinct folded words of the FULL anchor texts (before clipping), capped per pair. */
  tokens: string[];
  /** Words of each piece of a glued text (see LinkData.textParts), compared one by one. */
  partTokens: string[];
  /** Closed forms of hyphenated compounds in the anchor texts; compared by equality only. */
  joined?: string[];
  /** The token list was cut off by a cap: a pair with no shared word is then not judged. */
  truncated: boolean;
  /** A text had letters in a script written without spaces (CJK, Thai): the pair is not judged. */
  unspaced: boolean;
  /** A link text joined adjacent elements with no boundary: its words may be separate. */
  glued: boolean;
}

/** Pairs sorted by (target, source); keys are normalized URLs. */
export interface AnchorGraph {
  pages: Map<string, AnchorGraphPage>;
  pairs: AnchorGraphPair[];
  /** Pairs not recorded because the builder hit its pair cap; reported, never silent. */
  droppedPairs: number;
}

/** One internal link out of a crawled page (#1022). */
export interface OutgoingEdge {
  /** Graph key of the target: `normalizeUrl` of the link resolved against its source page. Always a page of the audit universe. */
  target: string;
  /** The link carries rel=nofollow (`LinkData.isNofollow`). */
  nofollow: boolean;
  /** The link sat in sitewide chrome (`LinkData.isChrome`); undefined counts as false. */
  chrome: boolean;
}

/** A crawled page's internal links to other pages of the audit universe. */
export interface PageOutgoingEdges {
  /** The source page's stored (normalized) URL, its identity in findings. */
  source: string;
  /** Graph key of the source, `normalizeUrl(source)`. Several stored URLs (query variants) can share one key. */
  sourceKey: string;
  /** HTTP status of the stored response, null when unknown. */
  status: number | null;
  /** Every internal link with a URL whose target is in the universe, in document order. Duplicates and self-links are kept; callers filter. */
  edges: OutgoingEdge[];
}

export interface ClickDepthOptions {
  maxDepth: number;
  maxNodes: number;
}

export interface ClickDepthNode {
  depth: number;
  status: number | null;
}

export interface ClickDepthResult {
  /** Reached pages keyed by the stored URL of the first universe page holding each graph key, roots at depth 0. Never more than maxNodes entries. */
  depths: Map<string, ClickDepthNode>;
  /** Why the search stopped early, or null when it ran to completion: "maxDepth" when a page at maxDepth+1 exists but was not assigned, "maxNodes" when the node cap was hit. */
  truncated: "maxDepth" | "maxNodes" | null;
}

/** One link of a {@link SitePageView}: the raw href as parsed, its anchor text and whether it is internal. */
export interface SitePageViewLink {
  url: string;
  text: string;
  isInternal: boolean;
}

/**
 * The bounded scalars the sitemap, hreflang and E-E-A-T site rules read from one page
 * (#2309): everything `site.pages[]` gave them, without the parsed page. Built by
 * `buildSitePageView` (@squirrelscan/rules) so the streaming engine and the legacy path
 * derive the same record from the same page.
 */
export interface SitePageView {
  url: string;
  finalUrl?: string;
  /** HTTP status of the stored response. */
  status: number;
  /** A URL that redirected: kept for the redirect-aware rules, not a page. */
  redirectSource: boolean;
  /** The page has a parse (hreflang-targets treats a page without one as not checked). */
  hasParsed: boolean;
  /** `documentUrl(page)`: the stored document's URL once an observed redirect is followed. */
  documentUrl: string;
  /** `didRedirect(url, finalUrl, redirectChain)`. */
  redirected: boolean;
  /** `redirectChain.finalUrl ?? finalUrl`, for the hreflang message. */
  redirectFinalUrl: string | null;
  title: string | null;
  description: string | null;
  h1: string[];
  wordCount: number;
  /** Distinct `parsed.schema.types`. */
  schemaTypes: string[];
  /** `schemas.hasType("AboutPage")` (case-insensitive, unlike `schemaTypes`). */
  aboutSchema: boolean;
  /** `schemas.hasType("ContactPage")`. */
  contactSchema: boolean;
  /** Distinct links by (href, text, internal), in document order. */
  links: SitePageViewLink[];
  /** The page has a `mailto:` link. */
  hasMailto: boolean;
  /** The page has a `tel:` link. */
  hasTel: boolean;
  /** External links to an authoritative domain, duplicates counted (eeat/citations). */
  authoritativeLinks: number;
  /** The page is a Product or ProductGroup page (crawl/product-discovery). */
  productPage: boolean;
  /** The page links to a cart or checkout path. */
  cartLink: boolean;
  /** Some link matches an affiliate network pattern (eeat/affiliate-disclosure). */
  affiliateLink: boolean;
  /** `parsed.author !== null`. */
  hasAuthor: boolean;
  /** Some flattened JSON-LD node carries an `author`. */
  schemaAuthor: boolean;
  schemaDatePublished: boolean;
  schemaDateModified: boolean;
  /** `parsed.visibleAuthor`; null when absent (the rules tell "" from absent). */
  visibleAuthor: string | null;
  visibleDatePublished: string | null;
  visibleDateModified: string | null;
  /** `parsed.pageType`. */
  pageType: string | null;
  /** The page's strongest own date (sitemap-lastmod-drift), or null. */
  pageDate: { value: string; source: "schema" | "meta" | "visible" } | null;
  /** Where the page's noindex comes from, or null. */
  noindex: "robots meta tag" | "X-Robots-Tag header" | null;
  hreflang: {
    alternates: HreflangAlternate[];
    noindex: "robots meta tag" | "X-Robots-Tag header" | null;
    canonical: string | null;
  };
}

export interface SiteQuery {
  /** Number of accumulated page rows for the crawl. */
  pageCount(): number;
  /** URL sets sharing an identical title/description/content hash (count > 1). */
  duplicateGroups(field: PageFeatureDuplicateField): DuplicateGroup[];
  /**
   * Incoming internal-link counts, keyed by each crawled page's stored
   * (normalized) URL. NOTE: reconstructed from the pages' parsed links, not
   * `link_appearances` — that table stores only EXTERNAL links, so its counts
   * cannot answer internal orphan / weak-internal-link questions.
   */
  incomingLinkCounts(): Map<string, number>;
  /**
   * Incoming internal-link counts restricted to CONTEXTUAL links — those that
   * did NOT sit in sitewide chrome (`LinkData.isChrome`); see #109. Same keys,
   * same order, same filtering as {@link incomingLinkCounts}, so a page's value
   * here is always <= its value there. A page with a healthy raw count but zero
   * here is reachable only through chrome and receives no editorial support —
   * the case `links/orphan-pages` and `links/weak-internal-links` cannot see.
   */
  contextualIncomingLinkCounts(): Map<string, number>;
  /**
   * Where the counted inbound links to each page sit, by link section (#2307). Same keys and the
   * same links as {@link incomingLinkCounts}; links with no section (a crawl stored before link
   * sections existed) are not counted, so a page can have fewer here than there. Optional: an
   * implementation without section data omits it, and the rules then say nothing about placement.
   */
  inboundSectionCounts?(): Map<string, LinkSectionCounts>;
  /**
   * Per page, how many of its internal content anchors are generic ("click here", "read more")
   * and how many it has in all (repo#1387), for `links/generic-anchor-density`. Keyed by each
   * crawled page's stored URL. Optional: an implementation without it makes the rule skip.
   */
  genericAnchorCounts?(): Map<string, { generic: number; total: number }>;
  /**
   * The contextual (non-chrome) anchor text per (source page, target page) pair, plus each crawled
   * page's title and H1s (#110), for `links/anchor-mismatch`. Optional: an implementation without
   * it makes the rule skip. Built by the same `AnchorGraphBuilder` the legacy path uses, so both
   * paths hand the rule identical data.
   */
  anchorGraph?(): AnchorGraph;
  /**
   * Every crawled page's internal links to other pages of the audit universe (#1022), one page
   * batch resident at a time, in stored normalized_url order. Sources are restricted to the audit
   * universe, the same universe and filters as {@link incomingLinkCounts}, except that nofollow and
   * chrome links are INCLUDED with their flags so a caller applies its own filter. Optional: an
   * implementation without it omits it, and rules fall back to their legacy path.
   */
  outgoingEdges?(): AsyncIterable<PageOutgoingEdges>;
  /**
   * Shortest click depth over internal dofollow non-self links from `entryUrls` (#1022). Roots are
   * normalized with `normalizeUrl` and ignored when not in the universe. Only the first stored URL
   * per graph key is a link source, matching the legacy rule, which keeps the first page per key.
   *
   * Memory held is the depth map (at most `maxNodes` entries) and one frontier, plus the per-crawl
   * key index the query already holds. It never builds an adjacency map: it makes one targeted
   * read of the frontier pages per BFS level, parsing only those pages.
   *
   * Two limits, both integers >= 0. `maxDepth` caps how many levels (and so how many reads) run:
   * pages deeper than `maxDepth` get no entry and `truncated` becomes "maxDepth" (determined by one
   * extra scan of the last frontier). `maxNodes` caps the depth map size: the search stops as soon
   * as it is full and `truncated` becomes "maxNodes". A `maxNodes` below 1 returns an empty map
   * with `truncated` "maxNodes" when any root exists. Optional: rules fall back to their legacy
   * path when absent.
   */
  clickDepths?(
    entryUrls: readonly string[],
    opts: ClickDepthOptions
  ): Promise<ClickDepthResult>;
  /** Normalized URLs of pages classified as `type`. */
  pagesByType(type: string): string[];
  /** URL sets sharing one template fingerprint (count > 1). */
  templateClusters(): TemplateCluster[];
  /** Sum of per-page transfer bytes across the crawl. */
  sumTransferBytes(): number;
  /** Sum of per-page leaked-secret hit counts across the crawl. */
  sumSecretHits(): number;
  /** The homepage (shallowest) page-features row, or null for an empty crawl. */
  homepage(): PageFeatureRow | null;
  /** Cursor over every page row (never a full resident array), predicate-filtered. */
  pagesMatching(
    pred: (row: PageFeatureRow) => boolean
  ): AsyncIterable<PageFeatureRow>;
  /**
   * One {@link SitePageView} per page of the audit universe, redirect sources included, in crawl
   * order (#2309). Optional: an implementation without it omits it, and the sitemap, hreflang and
   * E-E-A-T rules derive the same views from `site.pages`.
   */
  pageViews?(): readonly SitePageView[];
}

// ============================================
// PUBLISHED REPORTS
// ============================================

export type PublishedReportVisibility = "public" | "unlisted" | "private";

export interface PublishedReportRecord {
  crawlId: string;
  reportId: string;
  url: string;
  visibility: PublishedReportVisibility;
  publishedAt: string;
}

// ============================================
// ROBOTS & SITEMAPS
// ============================================

export interface RobotsTxtRecord {
  url: string;
  exists: boolean;
  content: string | null;
  sizeBytes: number;
  sitemaps: string[];
  fetchedAt: number;
  /**
   * Why the fetch did not produce a robots.txt, when it did not. `exists:false`
   * alone conflates "the origin answered 404" with "we never got an answer" —
   * a timeout, a 5xx, or a probe the crawl budget cut short. Only the first is
   * evidence of absence, so consumers MUST treat a non-null error here as
   * unknown rather than reporting a missing robots.txt. Optional: older
   * persisted rows and storage backends that predate it leave it undefined,
   * which reads as the confirmed case.
   */
  error?: string | null;
}

// Persisted llms.txt + llms-full.txt root fetch; mirrors RobotsTxtRecord.
export interface LlmsTxtFileRecord {
  url: string;
  exists: boolean;
  content: string | null;
  sizeBytes: number;
}

export interface LlmsTxtRecord {
  llmsTxt: LlmsTxtFileRecord;
  llmsFullTxt: LlmsTxtFileRecord;
  fetchedAt: number;
}

// Persisted homepage markdown content-negotiation + .md variant probe.
export interface MarkdownProbeRecord {
  negotiatedUrl: string;
  negotiatedContentType: string | null;
  servesMarkdown: boolean;
  mdVariantUrl: string;
  mdVariantExists: boolean;
  mdVariantContentType: string | null;
  /** Optional: undefined for rows persisted before these fields existed (no SQLite columns yet). */
  negotiatedVary?: string | null;
  markdownTokensHeader?: string | null;
  originalTokensHeader?: string | null;
  alternateMarkdownUrl?: string | null;
  /** Negotiation status codes (repo#1322); undefined on rows persisted before schema v48. */
  negotiatedStatus?: number | null;
  strictNegotiatedStatus?: number | null;
  strictNegotiatedContentType?: string | null;
  /** Whether the strict and `/index.md` fetches got an answer (repo#1322); undefined on older rows. */
  strictNegotiationAnswered?: boolean;
  mdVariantAnswered?: boolean;
  fetchedAt: number;
}

// ============================================
// AGENT EXPERIENCE (AX) PREFETCHES
// ============================================

// Fixed well-known/agent-file probe list, one request per path before the first
// page. Rules decide what each hit/miss means and declare the paths they read.
export const WELL_KNOWN_PATHS = [
  "/.well-known/mcp/server-card.json",
  "/.well-known/mcp.json",
  "/.well-known/mcp",
  "/.well-known/mcp-server",
  "/.well-known/agent-card.json",
  "/.well-known/agent-skills/index.json",
  "/.well-known/api-catalog",
  "/openapi.json",
  "/swagger.json",
  "/api/openapi.json",
  "/.well-known/oauth-authorization-server",
  "/.well-known/oauth-protected-resource",
  "/AGENTS.md",
  "/agents.md",
  "/.well-known/agents.md",
  "/docs/AGENTS.md",
  "/ai-plugin.json",
  "/.well-known/ai-plugin.json",
  "/.well-known/llms.txt",
  "/docs/llms.txt",
  "/.well-known/security.txt",
  "/security.txt",
] as const;

export type WellKnownPath = (typeof WELL_KNOWN_PATHS)[number];

/**
 * One pre-crawl discovery probe (#409): the requests the crawler sends to the
 * site root before the first page, beyond robots.txt, sitemaps and the seed.
 *
 * - `llms-txt`: /llms.txt and /llms-full.txt
 * - `markdown`: / with `Accept: text/markdown`, and /index.md
 * - `agent-access`: / as a browser, GPTBot and Claude-User
 * - a {@link WellKnownPath}: that one path of the well-known sweep
 * - `rsl`: robots.txt re-read for `License:`, plus the documents it names
 * - `configured-pages`: after the crawl, each concrete path an E-E-A-T rule is configured with
 *   (`[rule_options."eeat/about-page"] paths`) that the crawl did not reach (#1428)
 *
 * Rules declare the probes they read (`RuleMeta.discoveryProbes`), and a probe
 * no enabled rule reads is never sent. A probe that was not sent, or got no
 * answer, is reported "not checked" by its readers, never as a missing file.
 */
export type DiscoveryProbe =
  | "llms-txt"
  | "markdown"
  | "agent-access"
  | "rsl"
  | "configured-pages"
  | WellKnownPath;

/** Every discovery probe, in the order the crawl preamble sends them. */
export const DISCOVERY_PROBES: readonly DiscoveryProbe[] = [
  "llms-txt",
  "markdown",
  "agent-access",
  ...WELL_KNOWN_PATHS,
  "rsl",
  "configured-pages",
];

// One probed well-known/agent-file path. Rules decide meaning; the crawler only
// records validation hints so SPA-fallback 200s (HTML for every path) are rejectable.
export interface WellKnownProbe {
  path: string;
  url: string;
  /** Final HTTP status after redirects; 0 = network error. */
  status: number;
  contentType: string | null;
  /** Decoded body size in bytes (capped at fetch time). */
  bodySize: number;
  /** Body sniffed as HTML (<!doctype/<html) — the SPA-fallback trap. */
  looksHtml: boolean;
  /** Body parsed as JSON (never true when looksHtml). */
  jsonValid: boolean;
  /** Top-level keys of the parsed JSON object (empty for arrays/scalars/non-JSON). */
  jsonKeys: string[];
  /** Body looks like Markdown (ATX heading or md links) and is not HTML. */
  markdownLike: boolean;
  /** Capped body excerpt for rules to inspect (~2KB; ~64KB for OAuth metadata paths). */
  excerpt: string;
  /**
   * OAuth AS/PRM metadata `registration_endpoint` (dynamic client registration),
   * extracted for the two `/.well-known/oauth-*` probes. null for other paths,
   * non-JSON, HTML fallback, or when the field is absent.
   */
  oauthRegistrationEndpoint: string | null;
  /**
   * OAuth AS/PRM metadata `client_id_metadata_document_supported` (CIMD, the
   * client.dev pattern). null for other paths / non-JSON / when the field is absent.
   */
  oauthClientIdMetadataDocumentSupported: boolean | null;
  /** Non-fatal fetch error note; null otherwise. */
  error: string | null;
  /**
   * Set on a page probed because a rule is configured with its path and the crawl did not reach it
   * (#1428). Such an entry is a probe result, never a crawled page: it is not stored as a page, is not
   * audited by the page rules and adds no credits.
   */
  configuredPage?: true;
  /** A configured-page probe that robots.txt disallows is not requested; status is 0 and this is true. */
  blockedByRobots?: boolean;
  /**
   * An E-E-A-T candidate path that was never requested, so the page is unverified rather than missing (#2445).
   * `excluded-by-config`: the crawl's `[crawler] exclude` or `include` scope refuses the path. `crawl-stopped`:
   * the crawl was stopped (a `--max-duration` or a manual stop) before the post-crawl request. Status is 0.
   */
  notRequested?: "excluded-by-config" | "crawl-stopped";
  /** Words of the probed page's text when it answered with HTML; null when it did not or could not be measured. */
  wordCount?: number | null;
  /** Where a configured-page probe ended up after redirects (the URL the answer came from). */
  finalUrl?: string;
}

export interface WellKnownProbeRecord {
  probes: WellKnownProbe[];
  fetchedAt: number;
}

/**
 * AI bots that identify themselves with their own User-Agent header, so a site's
 * bot rules can be exercised by sending that header (#3788). These are the vendors'
 * published strings, sent so a site's rules trigger as they would for that bot.
 * The result is still a UA probe, not the real bot: the request has no vendor
 * source IP and no signature. Robots.txt-only tokens (Google-Extended,
 * Applebot-Extended, anthropic-ai, cohere-ai) and archive bots are not here.
 * `userAction` marks a fetcher a person triggers and waits on.
 */
export const AGENT_ACCESS_BOTS = [
  {
    id: "gptbot",
    token: "GPTBot",
    userAgentString:
      "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.1; +https://openai.com/gptbot",
    userAction: false,
  },
  {
    id: "oai-searchbot",
    token: "OAI-SearchBot",
    userAgentString:
      "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; OAI-SearchBot/1.0; +https://openai.com/searchbot",
    userAction: false,
  },
  {
    id: "chatgpt-user",
    token: "ChatGPT-User",
    userAgentString:
      "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot",
    userAction: true,
  },
  {
    id: "claudebot",
    token: "ClaudeBot",
    userAgentString:
      "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)",
    userAction: false,
  },
  {
    id: "claude-user",
    token: "Claude-User",
    userAgentString:
      "Mozilla/5.0 (compatible; Claude-User/1.0; +Claude-User@anthropic.com)",
    userAction: true,
  },
  {
    id: "claude-searchbot",
    token: "Claude-SearchBot",
    userAgentString:
      "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-SearchBot/1.0; +Claude-SearchBot@anthropic.com)",
    userAction: false,
  },
  {
    id: "perplexitybot",
    token: "PerplexityBot",
    userAgentString:
      "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)",
    userAction: false,
  },
  {
    id: "perplexity-user",
    token: "Perplexity-User",
    userAgentString:
      "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Perplexity-User/1.0; +https://perplexity.ai/perplexity-user)",
    userAction: true,
  },
  {
    id: "ccbot",
    token: "CCBot",
    userAgentString: "CCBot/2.0 (https://commoncrawl.org/faq/)",
    userAction: false,
  },
  {
    id: "bytespider",
    token: "Bytespider",
    userAgentString:
      "Mozilla/5.0 (Linux; Android 5.0) AppleWebKit/537.36 (KHTML, like Gecko) Mobile Safari/537.36 (compatible; Bytespider; spider-feedback@bytedance.com)",
    userAction: false,
  },
  {
    id: "amazonbot",
    token: "Amazonbot",
    userAgentString:
      "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Amazonbot/0.1; +https://developer.amazon.com/support/amazonbot) Chrome/119.0.6045.214 Safari/537.36",
    userAction: false,
  },
  {
    id: "meta-externalagent",
    token: "Meta-ExternalAgent",
    userAgentString:
      "meta-externalagent/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)",
    userAction: false,
  },
  {
    id: "meta-externalfetcher",
    token: "Meta-ExternalFetcher",
    userAgentString:
      "meta-externalfetcher/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)",
    userAction: true,
  },
  {
    id: "duckassistbot",
    token: "DuckAssistBot",
    userAgentString:
      "DuckAssistBot/1.2; (+http://duckduckgo.com/duckassistbot.html)",
    userAction: false,
  },
  {
    id: "mistralai-user",
    token: "MistralAI-User",
    userAgentString:
      "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; MistralAI-User/1.0; +https://docs.mistral.ai/robots)",
    userAction: true,
  },
  {
    id: "ai2bot",
    token: "AI2Bot",
    userAgentString:
      "Mozilla/5.0 (compatible) AI2Bot (+https://www.allenai.org/crawler)",
    userAction: false,
  },
  {
    id: "youbot",
    token: "YouBot",
    userAgentString:
      "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; YouBot (+http://www.you.com))",
    userAction: false,
  },
] as const;

export type AgentAccessBotId = (typeof AGENT_ACCESS_BOTS)[number]["id"];

/** The bots probed when the all-token flag is off (unchanged from before #3788). */
export const DEFAULT_AGENT_ACCESS_BOT_IDS: readonly AgentAccessBotId[] = [
  "gptbot",
  "claude-user",
];

export type AgentAccessUserAgent = "browser" | AgentAccessBotId;

// One homepage fetch under a specific UA identity, for access-parity comparison.
export interface AgentAccessProbe {
  userAgent: AgentAccessUserAgent;
  /** Full UA header string sent. */
  userAgentString: string;
  /** Final HTTP status; 0 = network error. */
  status: number;
  bodySize: number;
  /** A bot challenge / interstitial was detected. */
  challenged: boolean;
  /** Which signal tripped challenge detection (cf-mitigated, just-a-moment, …), or null. */
  challengeSignal: string | null;
  /** A pay-per-crawl / x402 payment wall was detected. */
  paymentRequired: boolean;
  /** Which signal tripped payment detection (crawler-price, http-402, x402-body, …), or null. */
  paymentSignal: string | null;
  /** The response's X-Robots-Tag header (all values as Headers.get joins them), null when absent. Optional so old records parse. */
  xRobotsTag?: string | null;
  error: string | null;
}

export interface AgentAccessRecord {
  probes: AgentAccessProbe[];
  fetchedAt: number;
}

// One fetched RSL (rslstandard.org) license document referenced from robots.txt.
/**
 * Recorded as a probe's `error` when the crawl never attempted it, because the
 * preamble's wall-clock budget was already spent (squirrelscan/repo#1733).
 *
 * The distinction matters to rules: a probe that was ATTEMPTED and failed is
 * evidence (a dead URL is a real broken reference worth reporting), while one
 * that was never attempted is evidence of nothing and must degrade to unknown.
 * Both land as `status: 0`, so this exact string is the discriminator.
 */
export const PROBE_NOT_ATTEMPTED_ERROR = "crawl phase budget exhausted";

/**
 * Recorded against an optional probe the audit left unsent because its path is not in
 * `[crawler] discovery_probe_paths` (#1655). Not evidence about the site: "not checked".
 */
export const PROBE_PATH_NOT_APPROVED_ERROR = "path not approved";

/**
 * Recorded against an optional probe that was not sent after a block signal (a 429 or a bot wall),
 * or whose redirect to another path was not followed (#1655). "Not checked", never missing.
 */
export const PROBE_STOPPED_ERROR = "stopped after a block signal";
export const PROBE_REDIRECT_NOT_FOLLOWED_ERROR =
  "redirect to another path not followed";

/** Every `error` marker that means the request never produced an answer by design. */
export const PROBE_NOT_SENT_ERRORS: readonly string[] = [
  PROBE_NOT_ATTEMPTED_ERROR,
  PROBE_PATH_NOT_APPROVED_ERROR,
  PROBE_STOPPED_ERROR,
  PROBE_REDIRECT_NOT_FOLLOWED_ERROR,
];

/** The two files the `llms-txt` probe reads, each its own approvable path (#1655). */
export const LLMS_TXT_PATHS = ["/llms.txt", "/llms-full.txt"] as const;

/**
 * Every probe request that `[crawler] discovery_probe_paths` can approve one by one: the well-known
 * sweep and the two llms files. The markdown, agent-access and RSL probes are not path-shaped and
 * stay under rule selection.
 */
export const APPROVABLE_PROBE_PATHS: readonly string[] = [
  ...LLMS_TXT_PATHS,
  ...WELL_KNOWN_PATHS,
];

/**
 * Recorded against a sitemap the walk stopped before reaching. Distinct from a
 * fetch failure: nothing was requested, so it is not evidence the sitemap is
 * broken or absent (squirrelscan/repo#1733).
 */
export const SITEMAP_NOT_CHECKED_ERROR =
  "sitemap walk stopped before reaching this location";

/**
 * Recorded against a sitemap that robots.txt names on another site when the
 * audit may only reach the audited site (`squirrel audit --offline`,
 * squirrelscan/squirrelscan#819). Like {@link SITEMAP_NOT_CHECKED_ERROR}, nothing
 * was requested, so it is no evidence the sitemap is broken or absent.
 */
export const SITEMAP_OFF_SITE_SKIPPED_ERROR =
  "sitemap on another site not requested (offline audit)";

export interface RslLicenseDoc {
  url: string;
  /** Final HTTP status; 0 = network error, or the probe was never attempted. */
  status: number;
  contentType: string | null;
  /** Parsed as XML (and not HTML). */
  xmlValid: boolean;
  /** Root element / namespace looks like RSL. */
  looksRsl: boolean;
  excerpt: string;
  error: string | null;
}

export interface RslRecord {
  /** Absolute license URLs from robots.txt `License:` directives + `Link: rel=license`. */
  licenseUrls: string[];
  /** A `License:` directive was present in robots.txt. */
  robotsHasLicense: boolean;
  /** The robots.txt response carried a `Link: rel="license"` header. */
  linkHeaderPresent: boolean;
  documents: RslLicenseDoc[];
  fetchedAt: number;
}

export interface SitemapRecord {
  url: string;
  type: "urlset" | "index";
  urlCount: number;
  childSitemaps: string[];
  errors: string[];
  fetchedAt: number;
  /** Declared `xmlns:news`. See SitemapData.isNewsSitemap — lastmod heuristics must exclude these. */
  isNewsSitemap?: boolean;
}

export interface SitemapUrlRecord {
  sitemapUrl: string;
  loc: string;
  lastmod?: string;
  changefreq?: string;
  priority?: number;
  /** See SitemapUrl.images: the entry's `<image:loc>` values, absent when it declared none (pub#2093). */
  images?: string[];
  /** See SitemapUrl.imagesTruncated. */
  imagesTruncated?: boolean;
}

// ============================================
// PAGINATION & OPTIONS
// ============================================

export interface PaginationOptions {
  limit?: number;
  offset?: number;
}

/**
 * The two columns the audit's incoming-link scan reads (#1860).
 *
 * `getPages` is `SELECT *`, so using it for a link-graph walk materializes
 * every page's HTML — and pulls it back out of the content store when it was
 * offloaded — even though the walk reads only these two fields and never looks
 * at the HTML at all.
 */
export interface PageLinkRow {
  normalizedUrl: string;
  parsedData: string | null;
  /** HTTP status and content type of the stored response (#110: only 2xx HTML is judged). */
  status?: number | null;
  contentType?: string | null;
}

export interface StorageOptions {
  path?: string;
  projectName?: string;
  silent?: boolean;
}

// ============================================
// CRAWL STORAGE INTERFACE
// ============================================

export interface CrawlStorage {
  // Lifecycle
  init(): Effect.Effect<void, StorageError, never>;
  close(): Effect.Effect<void, StorageError, never>;

  // Crawl session
  createCrawl(
    metadata: Omit<CrawlMetadata, "id">
  ): Effect.Effect<string, StorageError, never>;
  getCrawl(
    id: string
  ): Effect.Effect<CrawlMetadata | null, StorageError, never>;
  updateCrawl(
    id: string,
    updates: Partial<Omit<CrawlMetadata, "id">>
  ): Effect.Effect<void, StorageError, never>;
  listCrawls(
    limit?: number
  ): Effect.Effect<CrawlMetadata[], StorageError, never>;
  getCrawlByUrl(
    baseUrl: string
  ): Effect.Effect<CrawlMetadata | null, StorageError, never>;

  // Pages
  upsertPage(
    crawlId: string,
    page: PageRecord
  ): Effect.Effect<void, StorageError, never>;
  getPage(
    crawlId: string,
    normalizedUrl: string
  ): Effect.Effect<PageRecord | null, StorageError, never>;
  /**
   * One page's stored `parsed_data` JSON and nothing else: a single-column read
   * that never touches the HTML or other large columns. Null when the page is
   * absent or has no stored parse. Same key as `getPage` (crawl id plus
   * normalized URL).
   */
  getPageParsedData(
    crawlId: string,
    normalizedUrl: string
  ): Effect.Effect<string | null, StorageError, never>;
  getPages(
    crawlId: string,
    options?: PaginationOptions
  ): Effect.Effect<PageRecord[], StorageError, never>;
  getPageCount(crawlId: string): Effect.Effect<number, StorageError, never>;
  hasPage(
    crawlId: string,
    normalizedUrl: string
  ): Effect.Effect<boolean, StorageError, never>;
  getCachedPage(
    normalizedUrl: string
  ): Effect.Effect<PageRecord | null, StorageError, never>;

  // Frontier
  upsertFrontier(
    crawlId: string,
    entry: FrontierRecord
  ): Effect.Effect<void, StorageError, never>;
  /**
   * Existence-only frontier lookup for the enqueue path, which asks once per
   * discovered link and only needs to know whether the URL is already known.
   * Use `getFrontierEntry` when the record itself is needed.
   */
  hasFrontierEntry(
    crawlId: string,
    normalizedUrl: string
  ): Effect.Effect<boolean, StorageError, never>;
  getFrontierEntry(
    crawlId: string,
    normalizedUrl: string
  ): Effect.Effect<FrontierRecord | null, StorageError, never>;
  popNextUrl(
    crawlId: string
  ): Effect.Effect<FrontierRecord | null, StorageError, never>;
  // perHostLimit (#440): cap URLs per host within a batch so a busy host can't
  // reserve the whole batch while its per-host throttle stalls the extra workers.
  popNextUrls(
    crawlId: string,
    count: number,
    perHostLimit?: number
  ): Effect.Effect<FrontierRecord[], StorageError, never>;
  getPendingCount(crawlId: string): Effect.Effect<number, StorageError, never>;
  /** Frontier URLs skipped because robots.txt disallows them (`reason = 'robots_disallowed'`, #1782). */
  getRobotsDisallowedCount(
    crawlId: string
  ): Effect.Effect<number, StorageError, never>;
  getFetchingCount(crawlId: string): Effect.Effect<number, StorageError, never>;
  /**
   * Frontier URLs that failed because the host rate limited them and have no
   * stored page (#2419), at most `limit`, oldest first. `status` is the status
   * named in the reason, 429 when it names none.
   */
  getRateLimitedFrontierUrls(
    crawlId: string,
    limit: number
  ): Effect.Effect<Array<{ url: string; status: number }>, StorageError, never>;
  updateFrontierStatus(
    crawlId: string,
    normalizedUrl: string,
    status: FrontierStatus,
    reason?: string
  ): Effect.Effect<void, StorageError, never>;
  resetStaleFetching(
    crawlId: string
  ): Effect.Effect<number, StorageError, never>;
  getAllFrontierEntries(
    crawlId: string
  ): Effect.Effect<FrontierRecord[], StorageError, never>;
  clearFrontier(crawlId: string): Effect.Effect<void, StorageError, never>;
  clearCrawlData(crawlId: string): Effect.Effect<void, StorageError, never>;

  // Links
  upsertLink(
    crawlId: string,
    link: LinkRecord
  ): Effect.Effect<void, StorageError, never>;
  getLink(
    crawlId: string,
    href: string
  ): Effect.Effect<LinkRecord | null, StorageError, never>;
  addLinkAppearance(
    crawlId: string,
    appearance: LinkAppearanceRecord
  ): Effect.Effect<void, StorageError, never>;
  addLinkAppearancesBatch(
    crawlId: string,
    appearances: LinkAppearanceRecord[]
  ): Effect.Effect<void, StorageError, never>;
  getLinks(
    crawlId: string,
    options?: { unchecked?: boolean }
  ): Effect.Effect<LinkRecord[], StorageError, never>;
  getLinkAppearances(
    crawlId: string,
    href: string
  ): Effect.Effect<LinkAppearanceRecord[], StorageError, never>;
  getIncomingLinkCount(
    crawlId: string,
    normalizedUrl: string
  ): Effect.Effect<number, StorageError, never>;
  getAllIncomingLinkCounts(
    crawlId: string
  ): Effect.Effect<Map<string, number>, StorageError, never>;
  getLinksByPage(
    pageUrl: string
  ): Effect.Effect<LinkRecord[], StorageError, never>;

  // Images
  upsertImage(
    crawlId: string,
    image: ImageRecord
  ): Effect.Effect<void, StorageError, never>;
  getImage(
    crawlId: string,
    src: string
  ): Effect.Effect<ImageRecord | null, StorageError, never>;
  addImageAppearance(
    crawlId: string,
    appearance: ImageAppearanceRecord
  ): Effect.Effect<void, StorageError, never>;
  getImages(crawlId: string): Effect.Effect<ImageRecord[], StorageError, never>;
  getImageAppearances(
    crawlId: string,
    src: string
  ): Effect.Effect<ImageAppearanceRecord[], StorageError, never>;
  getImagesByPage(
    pageUrl: string
  ): Effect.Effect<ImageRecord[], StorageError, never>;

  // Robots & Sitemaps
  setRobotsTxt(
    crawlId: string,
    robots: RobotsTxtRecord
  ): Effect.Effect<void, StorageError, never>;
  getRobotsTxt(
    crawlId: string
  ): Effect.Effect<RobotsTxtRecord | null, StorageError, never>;
  setLlmsTxt(
    crawlId: string,
    llms: LlmsTxtRecord
  ): Effect.Effect<void, StorageError, never>;
  getLlmsTxt(
    crawlId: string
  ): Effect.Effect<LlmsTxtRecord | null, StorageError, never>;
  setMarkdownProbe(
    crawlId: string,
    probe: MarkdownProbeRecord
  ): Effect.Effect<void, StorageError, never>;
  getMarkdownProbe(
    crawlId: string
  ): Effect.Effect<MarkdownProbeRecord | null, StorageError, never>;
  // AX prefetches — mirror the llms/markdown setter/getter shape.
  setWellKnownProbe(
    crawlId: string,
    probe: WellKnownProbeRecord
  ): Effect.Effect<void, StorageError, never>;
  getWellKnownProbe(
    crawlId: string
  ): Effect.Effect<WellKnownProbeRecord | null, StorageError, never>;
  setAgentAccess(
    crawlId: string,
    access: AgentAccessRecord
  ): Effect.Effect<void, StorageError, never>;
  getAgentAccess(
    crawlId: string
  ): Effect.Effect<AgentAccessRecord | null, StorageError, never>;
  setRsl(
    crawlId: string,
    rsl: RslRecord
  ): Effect.Effect<void, StorageError, never>;
  getRsl(crawlId: string): Effect.Effect<RslRecord | null, StorageError, never>;
  addSitemap(
    crawlId: string,
    sitemap: SitemapRecord
  ): Effect.Effect<void, StorageError, never>;
  getSitemaps(
    crawlId: string
  ): Effect.Effect<SitemapRecord[], StorageError, never>;
  addSitemapUrls(
    crawlId: string,
    urls: SitemapUrlRecord[]
  ): Effect.Effect<void, StorageError, never>;
  getSitemapUrls(
    crawlId: string,
    sitemapUrl: string
  ): Effect.Effect<SitemapUrlRecord[], StorageError, never>;

  // Stats
  updateStats(
    crawlId: string,
    updates: Partial<CrawlStats>
  ): Effect.Effect<void, StorageError, never>;
  getStats(
    crawlId: string
  ): Effect.Effect<CrawlStats | null, StorageError, never>;
  saveResourceSizes(
    crawlId: string,
    records: ResourceSizeRecord[]
  ): Effect.Effect<void, StorageError, never>;
  getResourceSizes(
    crawlId: string
  ): Effect.Effect<ResourceSizeRecord[], StorageError, never>;
  /**
   * Most-recent sub-resource records from PRIOR crawls (excluding `crawlId`),
   * keyed by URL, for browser-like sub-resource cache reuse (#107). Each carries
   * the prior crawl's startedAt as `fetchedAt`. Empty when no prior crawl exists.
   */
  getCachedResources(
    crawlId: string
  ): Effect.Effect<CachedResourceRecord[], StorageError, never>;
  saveSitemapUrlStatuses(
    crawlId: string,
    statuses: SitemapUrlStatusRecord[]
  ): Effect.Effect<void, StorageError, never>;
  getSitemapUrlStatuses(
    crawlId: string
  ): Effect.Effect<SitemapUrlStatusRecord[], StorageError, never>;

  // Rule results
  saveRuleResults(
    crawlId: string,
    pageUrl: string,
    ruleId: string,
    checks: unknown[]
  ): Effect.Effect<void, StorageError, never>;
  getRuleResults(
    crawlId: string,
    pageUrl?: string
  ): Effect.Effect<unknown[], StorageError, never>;

  // Smart audits — site-scoped finding store (#110, gated by `smart_audits`)
  upsertFindings(
    findings: PageFindingRecord[]
  ): Effect.Effect<void, StorageError, never>;
  /**
   * Load findings for a site. Pass `states` to restrict to those lifecycle
   * states — the merge hot-path passes `["open"]` so it never scans the
   * (potentially large) resolved/stale history. Omit for all states.
   */
  getFindings(
    siteKey: string,
    states?: FindingState[]
  ): Effect.Effect<PageFindingRecord[], StorageError, never>;
  markPageRemoved(
    siteKey: string,
    normalizedUrl: string,
    crawlId: string,
    lastStatus: number
  ): Effect.Effect<void, StorageError, never>;
  upsertSitePages(
    pages: SitePageRecord[]
  ): Effect.Effect<void, StorageError, never>;
  getSitePages(
    siteKey: string
  ): Effect.Effect<SitePageRecord[], StorageError, never>;
  /**
   * Bounded single-site hygiene for churny sites (#197). Prunes ONLY terminal
   * rows for `siteKey` — `resolved`/`stale` findings and `removed` site_pages —
   * age-bounded with an optional per-siteKey cap (keep newest). NEVER deletes
   * `open` findings or `active` pages, preserving the #110 carry-indefinitely
   * invariant. Best-effort: callers run it after persist and must not let a
   * failure fail the audit. Returns the number of rows deleted.
   */
  compactFindings(
    siteKey: string,
    opts?: CompactFindingsOptions
  ): Effect.Effect<number, StorageError, never>;

  // Project meta — cross-crawl key/value store scoped to the project database
  // (e.g. the sticky random user-agent, #875).
  getProjectMeta(
    key: string
  ): Effect.Effect<string | null, StorageError, never>;
  setProjectMeta(
    key: string,
    value: string
  ): Effect.Effect<void, StorageError, never>;
}

// ============================================
// REPORT STORAGE INTERFACE
// ============================================

/** Report output storage — filesystem, R2, database JSON field */
export interface ReportStorage<T = unknown> {
  putReport(key: string, report: T): Promise<void>;
  getReport(key: string): Promise<T | null>;
}
