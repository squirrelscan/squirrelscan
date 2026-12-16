// Report assembly, extracted from adapter.ts (#1021, PR-F).
//
// buildV1Report is the byte-identical twin of the former
// adapter.generateReportFromStorage body — adapter now delegates to it. It lives
// in its own module so (a) a bounded streaming v2 (E-G) can sit beside v1 without
// re-touching adapter, and (b) both the engine path and the (currently dead) CLI
// fork share ONE assembly core.
//
// Imports the injected logger from ./adapter-logger (NOT ./adapter) so this module
// never imports adapter — adapter imports buildV1Report/buildRobotsData back, and a
// cycle would otherwise form.

import type {
  AuditReport,
  AuditStatus,
  CheckResult,
  HealthScore,
  JavascriptShipped,
  MetaData,
  OpenGraphData,
  RedirectChain,
  ScanScope,
  ScanScopeDiscovered,
  ScanScopePageType,
  ScanScopeTargeted,
  TargetedRunUnaudited,
  ReportRuleResult,
  ResourceSizeData,
  RobotsTxtData,
  SchemaData,
  SitemapDiscovery,
  SitemapUrlStatusData,
  SiteMetadata,
  CommerceSignalInput,
  TwitterData,
} from "@squirrelscan/core-contracts";
import type {
  CrawlStorage,
  FrontierRecord,
  RobotsTxtRecord,
  ImageAppearanceRecord,
} from "@squirrelscan/core-contracts/storage";
import type { ParsedPage, RuleRunResult } from "@squirrelscan/rules";

import { isScoreless } from "@squirrelscan/core-contracts";
import { REPORT_LIMITS } from "@squirrelscan/core-contracts/limits";
import { pageTypeFromUrl } from "@squirrelscan/parser";
import {
  capChecksForPublish,
  capMixedRuleChecksForPublish,
  clampCheckItemsOverflow,
  maxChecksTruncated,
  stampChecksTruncated,
} from "@squirrelscan/rules";
import { isRateLimitStatus } from "@squirrelscan/utils/rate-limit";
import {
  parseRobotsTxt,
  resolveRobotsSitemapUrls,
} from "@squirrelscan/utils/robots-txt";
import { Effect } from "effect";

import { logger } from "./adapter-logger";
import {
  foldChecksToCanonical,
  readCanonicalVariants,
} from "./canonical-groups";
import { isRedirectSourcePage } from "./redirect-source";
import {
  calculateHealthScore,
  calculateHealthScoreFromTallies,
  deriveAuditStatus,
  deriveAuditStatusFromPages,
  withoutUnobservedScores,
  type RuleTally,
} from "./scoring";

// ============================================
// SITE-RECORD BUILDERS
// ============================================

/**
 * Hosts named in a rate-limit reason. Crawl-level throttling is by definition
 * the audited site's own host(s), and the stats carry a count rather than a host
 * list, so the base URL is the honest answer here. Empty when nothing was rate
 * limited, which makes the reason fall back to "the host".
 */
function rateLimitedHostsFor(
  baseUrl: string,
  rateLimitedCount: number
): string[] {
  if (rateLimitedCount <= 0) return [];
  try {
    return [new URL(baseUrl).hostname];
  } catch {
    return [];
  }
}

/**
 * URLs still queued when the crawl stopped: frontier rows that passed the
 * scope, robots and dedupe checks and were never fetched. This is
 * `scanScope.unfetched`, the part of the site a capped or time-stopped crawl
 * knew of but did not reach. Disjoint from the pages it fetched.
 *
 * A failed read counts as none: a coverage caveat must never fail the report
 * it annotates.
 */
export function unfetchedFrontierCount(
  storage: CrawlStorage,
  crawlId: string
): Effect.Effect<number, never, never> {
  return storage
    .getPendingCount(crawlId)
    .pipe(Effect.catchAll(() => Effect.succeed(0)));
}

/**
 * `scanScope.robotsBlockedPages` (#1782): frontier URLs skipped as `robots_disallowed`. A failed read counts
 * as none, like {@link unfetchedFrontierCount}.
 */
export function robotsBlockedFrontierCount(
  storage: CrawlStorage,
  crawlId: string
): Effect.Effect<number, never, never> {
  return storage
    .getRobotsDisallowedCount(crawlId)
    .pipe(Effect.catchAll(() => Effect.succeed(0)));
}

/**
 * What a caller hands the report builders to have `scanScope` stamped (#1782): the scope it knows (where the
 * run executed, the page cap, ...) and whether the crawl honoured robots.txt. The builders add
 * `robotsBlockedPages` from the frontier, so the two robots fields always come from the same crawl.
 */
export type EngineScanScopeInput = Omit<
  ScanScope,
  "respectRobots" | "robotsBlockedPages"
> & {
  respectRobots: boolean;
};

/**
 * `scanScope` for an engine-assembled report, or undefined when the caller gave none (the report then has no
 * `scanScope`, as before). `robotsBlockedPages` is zero when robots.txt was not honoured.
 */
function engineScanScope(
  storage: CrawlStorage,
  crawlId: string,
  input: EngineScanScopeInput | undefined,
  errorPages = 0
): Effect.Effect<ScanScope | undefined, never, never> {
  if (!input) return Effect.succeed(undefined);
  // Crawled pages that answered 4xx/5xx (repo#2404): kept as pages, never rule-audited.
  const errors = errorPages > 0 ? { errorPages } : {};
  if (!input.respectRobots)
    return Effect.succeed({ ...input, ...errors, robotsBlockedPages: 0 });
  return robotsBlockedFrontierCount(storage, crawlId).pipe(
    Effect.map((robotsBlockedPages) => ({
      ...input,
      ...errors,
      robotsBlockedPages,
    }))
  );
}

/**
 * Per page type, how many pages the crawl knows of and how many it audited (#1744).
 * `discovered` is the audited pages plus the URLs still `pending` in the frontier, so a
 * complete crawl has equal counts and a capped one has `discovered > audited` for each
 * type it left pages of. Types come from the URL alone, the one label an unfetched page
 * has, and the audited pages are classified the same way so both sides compare. Most
 * pages first, ties by type name. Pure: the caller reads the frontier.
 */
export function pageTypeCoverage(
  auditedUrls: Iterable<string>,
  pendingUrls: Iterable<string>
): ScanScopePageType[] {
  const rows = new Map<string, ScanScopePageType>();
  const row = (url: string): ScanScopePageType => {
    const type = pageTypeFromUrl(url);
    let r = rows.get(type);
    if (!r) {
      r = { type, discovered: 0, audited: 0 };
      rows.set(type, r);
    }
    return r;
  };
  for (const url of auditedUrls) {
    const r = row(url);
    r.audited += 1;
    r.discovered += 1;
  }
  for (const url of pendingUrls) row(url).discovered += 1;
  return [...rows.values()].sort(
    (a, b) => b.discovered - a.discovered || a.type.localeCompare(b.type)
  );
}

/**
 * {@link pageTypeCoverage} for a stored crawl: the pending frontier rows are the
 * discovered-but-not-fetched pages. A failed read gives no rows, never a failed report.
 */
export function pageTypeCoverageFor(
  storage: CrawlStorage,
  crawlId: string,
  auditedUrls: Iterable<string>
): Effect.Effect<ScanScopePageType[], never, never> {
  return storage.getAllFrontierEntries(crawlId).pipe(
    Effect.map((entries) =>
      pageTypeCoverage(
        auditedUrls,
        entries
          .filter((e) => e.status === "pending")
          .map((e) => e.normalizedUrl)
      )
    ),
    Effect.catchAll(() => Effect.succeed([] as ScanScopePageType[]))
  );
}

/**
 * `scanScope.discovered` (repo#3079): the distinct in-scope URLs the crawl knew of, split by how the
 * frontier first queued them. Counts rows that were fetched (`done`) or are still `pending`, the same
 * population as `pagesCrawled + unfetched`; skipped (out of scope, robots, dedupe) and failed rows are not
 * pages of the site. Frontier rows are unique by normalised URL, so the count is already deduped. Pure.
 */
export function discoveredCoverage(
  entries: readonly FrontierRecord[]
): ScanScopeDiscovered {
  let sitemap = 0;
  let links = 0;
  for (const e of entries) {
    if (e.status !== "done" && e.status !== "pending") continue;
    if (e.source === "sitemap") sitemap += 1;
    else links += 1;
  }
  return { total: sitemap + links, sitemap, links };
}

/** {@link discoveredCoverage} for a stored crawl. A failed read gives none, never a failed report. */
export function discoveredCoverageFor(
  storage: CrawlStorage,
  crawlId: string
): Effect.Effect<ScanScopeDiscovered | undefined, never, never> {
  return storage.getAllFrontierEntries(crawlId).pipe(
    Effect.map((entries) => {
      const d = discoveredCoverage(entries);
      return d.total > 0 ? d : undefined;
    }),
    Effect.catchAll(() => Effect.succeed(undefined))
  );
}

/** Pages read per batch when looking for the redirect rows of a targeted run. */
const TARGETED_PAGE_BATCH = 50;

/** Rows `scanScope.targeted.unaudited` lists at most; `requested - audited` stays the true count. */
const TARGETED_UNAUDITED_MAX = 100;

/**
 * What a targeted run (#1777) did with the URLs it was given: every one is audited or listed with its
 * reason. The frontier holds exactly the targets (no discovery), plus a skipped row for the destination of a
 * target that redirected to a URL not in the list. `redirectSources` are the normalised URLs of the stored
 * redirect rows (see `isRedirectSourcePage`): a target is `redirected` because its stored row says so, never
 * because it is missing from the report's pages, so a canonical or query variant that was folded into
 * another page still counts as audited. `overLimit` is the count of URLs past `MAX_TARGET_URLS`. Pure: the
 * caller reads the frontier, the pages and the crawl stats.
 */
export function targetedCoverage(
  entries: readonly FrontierRecord[],
  redirectSources: Iterable<string>,
  overLimit = 0
): ScanScopeTargeted {
  const redirects = new Set<string>(redirectSources);
  const redirectDestinations = new Map<string, string>();
  for (const e of entries) {
    if (e.reason === "redirect_not_targeted" && e.parentUrl) {
      redirectDestinations.set(e.parentUrl, e.normalizedUrl);
    }
  }
  const targets = entries.filter((e) => e.reason !== "redirect_not_targeted");
  const unaudited: TargetedRunUnaudited[] = [];
  let auditedCount = 0;
  for (const e of targets) {
    if (e.status === "skipped") {
      unaudited.push({ url: e.normalizedUrl, reason: e.reason ?? "skipped" });
    } else if (e.status === "failed") {
      unaudited.push({ url: e.normalizedUrl, reason: "failed" });
    } else if (e.status === "done") {
      if (redirects.has(e.normalizedUrl)) {
        const destination = redirectDestinations.get(e.normalizedUrl);
        unaudited.push({
          url: e.normalizedUrl,
          reason: "redirected",
          ...(destination ? { destination } : {}),
        });
      } else {
        auditedCount += 1;
      }
    } else {
      // Still pending or fetching when the crawl stopped (a time limit, an interrupted run).
      unaudited.push({ url: e.normalizedUrl, reason: "not_reached" });
    }
  }
  return {
    requested: targets.length + overLimit,
    audited: auditedCount,
    ...(overLimit > 0 ? { overLimit } : {}),
    unaudited: unaudited.slice(0, TARGETED_UNAUDITED_MAX),
  };
}

/** {@link targetedCoverage} for a stored crawl. A failed read gives an empty answer, never a failed report. */
export function targetedCoverageFor(
  storage: CrawlStorage,
  crawlId: string
): Effect.Effect<ScanScopeTargeted, never, never> {
  return Effect.gen(function* () {
    const entries = yield* storage.getAllFrontierEntries(crawlId);
    // The stored redirect rows, read in batches: a PageRecord carries the page's full html (#1860), and the
    // legacy-redirect test needs it, so a single `getPages(crawlId)` would hold every body at once.
    const redirectSources: string[] = [];
    for (let offset = 0; ; offset += TARGETED_PAGE_BATCH) {
      const batch = yield* storage.getPages(crawlId, {
        limit: TARGETED_PAGE_BATCH,
        offset,
      });
      if (batch.length === 0) break;
      for (const page of batch)
        if (isRedirectSourcePage(page))
          redirectSources.push(page.normalizedUrl);
      if (batch.length < TARGETED_PAGE_BATCH) break;
    }
    const stats = yield* storage.getStats(crawlId);
    return targetedCoverage(
      entries,
      redirectSources,
      stats?.targetsOverLimit ?? 0
    );
  }).pipe(
    Effect.catchAll(() =>
      Effect.succeed({
        requested: 0,
        audited: 0,
        unaudited: [],
      } as ScanScopeTargeted)
    )
  );
}

/**
 * URLs the crawl found but never fetched: the ones it abandoned because
 * the host kept answering 429/430, plus the ones still queued when it stopped.
 *
 * Zero unless the run was rate limited. A crawl that simply ran out of page
 * budget leaves URLs queued too, but that case is told by `scanScope.unfetched`
 * ({@link unfetchedFrontierCount}), and counting it here would hang a
 * throttling claim on a run nothing throttled. The two parts are disjoint (an
 * abandoned URL is `failed`, never `pending`), and neither is a page the report
 * grades, which is what lets `coverage` add this to `auditedPages`.
 *
 * Pending rows are read only for a throttled run.
 */
function unfetchedUrlCount(
  storage: CrawlStorage,
  crawlId: string,
  crawl: { stats?: { pagesRateLimited?: number } } | null | undefined,
  rateLimitedCount: number
): Effect.Effect<number, never, never> {
  if (rateLimitedCount <= 0) return Effect.succeed(0);
  const abandoned = crawl?.stats?.pagesRateLimited ?? 0;
  return unfetchedFrontierCount(storage, crawlId).pipe(
    Effect.map((pending) => abandoned + pending)
  );
}

/**
 * The seed's resolved URL, but only when it names a DIFFERENT origin than the
 * crawl's base — i.e. the crawler refused an off-site seed redirect and pinned
 * the base to the seed instead (see the crawler's `resolveSeedRedirect`).
 * Undefined otherwise, so reports for the overwhelmingly common no-redirect and
 * same-site-redirect cases are unchanged.
 */
function offSiteSeedRedirect(
  baseUrl: string,
  seedUrl: string | undefined
): string | undefined {
  if (!seedUrl || !baseUrl) return undefined;
  try {
    return new URL(seedUrl).origin === new URL(baseUrl).origin
      ? undefined
      : seedUrl;
  } catch {
    return undefined;
  }
}

/**
 * Whether an image appearance carried an alt attribute at all. alt="" is the
 * correct markup for a decorative image (HTML spec, WCAG H67), so the summary
 * must not list it as missing alt text — only an absent attribute counts (#143).
 * Storage maps a SQL NULL to undefined; null is accepted defensively.
 */
function hasAltAttribute(appearance: ImageAppearanceRecord): boolean {
  return appearance.alt !== undefined && appearance.alt !== null;
}

export function buildRobotsData(
  robots: RobotsTxtRecord | null
): RobotsTxtData | null {
  if (!robots) return null;

  let rules: RobotsTxtData["rules"] = [];
  let errors: string[] = [];

  if (robots.content) {
    const parsed = parseRobotsTxt(robots.content, robots.url);
    rules = parsed.rules;
    errors = parsed.errors;
  } else if (robots.error) {
    // No content because the fetch never produced one. Surfacing the reason is
    // what lets crawl/robots-txt tell an unanswered probe apart from a confirmed
    // 404 instead of reporting both as "No robots.txt found" (#1733).
    errors = [robots.error];
  }

  // #2316: the stored list is the raw `Sitemap:` lines. Resolve them with the
  // same reading the crawl's fetch path used, so the report never names a URL
  // the crawl did not try, and a publish can never be rejected on one of these
  // values (squirrelscan/repo#2308). A scheme-less line is repaired but not
  // silently: the repair is reported as a robots.txt parse problem.
  const declared = resolveRobotsSitemapUrls(robots.sitemaps, robots.url);

  return {
    exists: robots.exists,
    url: robots.url,
    content: robots.content,
    sizeBytes: robots.sizeBytes,
    sitemaps: declared.urls,
    rules,
    errors: [...errors, ...declared.issues],
  };
}

// ============================================
// RULE EXECUTION
// ============================================

export interface RuleExecutionResult {
  pageResults: Map<string, CheckResult[]>;
  /** Per-page rule results with proper rule IDs for storage */
  pageRuleResults: Map<string, Map<string, CheckResult[]>>;
  siteResults: CheckResult[];
  /** Site-scope rule results with proper rule IDs for storage (keyed by rule ID) */
  siteRuleResults: Map<string, CheckResult[]>;
  ruleResultsMap: Map<string, RuleRunResult>;
  /** Cached parsed page data - reuse to avoid redundant parsing */
  parsedPages: Map<string, ParsedPage>;
  resourceSizes: {
    css: ResourceSizeData[];
    images: ResourceSizeData[];
  };
  sitemapUrlStatuses: SitemapUrlStatusData[];
  /**
   * The JavaScript shipped block (squirrelscan/repo#3397), from the scripts the
   * resource checks measured. Absent when none was, and on hand-built results.
   */
  javascript?: JavascriptShipped;
  /**
   * The run's resolved Stage-0 site profile. Scoring reads it to decide which display categories
   * apply (Commerce). Absent or low confidence: Commerce is decided from `commerce` and the
   * Product data and cart URLs in the results, and is Not applicable when none is found.
   */
  siteMetadata?: SiteMetadata;
  /**
   * Technologies and crawled URLs the scan saw. With no usable `siteMetadata`, an ecommerce platform
   * or a cart URL here makes Commerce applicable, so a caller without a profile (the CLI, a cloud run
   * whose profile failed) scores the same as one with it (#2512).
   */
  commerce?: CommerceSignalInput;
}

/** The report's `javascript` field, shared by both builders so v1 and v2 agree. */
function javascriptBlock(
  ruleResults: Pick<RuleExecutionResult, "javascript">,
  crawl: { javascript?: JavascriptShipped } | null | undefined
): { javascript?: JavascriptShipped } {
  const javascript = ruleResults.javascript ?? crawl?.javascript;
  return javascript ? { javascript } : {};
}

/** Empty rule results — used to build a report when no rules ran (0-page audit, #586). */
export function emptyRuleExecutionResult(): RuleExecutionResult {
  return {
    pageResults: new Map(),
    pageRuleResults: new Map(),
    siteResults: [],
    siteRuleResults: new Map(),
    ruleResultsMap: new Map(),
    parsedPages: new Map(),
    resourceSizes: { css: [], images: [] },
    sitemapUrlStatuses: [],
  };
}

function toReportRuleResults(
  ruleResults: Map<string, RuleRunResult>
): Record<string, ReportRuleResult> {
  const entries: Array<[string, ReportRuleResult]> = [];

  for (const [ruleId, result] of ruleResults) {
    const { meta, checks } = result;
    entries.push([
      ruleId,
      {
        meta: {
          id: meta.id,
          name: meta.name,
          description: meta.description,
          solution: meta.solution,
          category: meta.category,
          scope: meta.scope,
          severity: meta.severity,
          weight: meta.weight,
          ...(meta.findingScope !== undefined
            ? { findingScope: meta.findingScope }
            : {}),
        },
        // Per-page rules overflow maxChecksPerRule on 500+ page crawls; fold
        // over-cap arrays into per-issue-class aggregates instead of letting
        // the publish schema slice pages off silently (#910/#817). Scoring
        // above reads the un-folded map, so scores are unaffected. Clamps
        // oversize item ids (#996) and any single check's oversize items
        // array (#1003) before folding.
        checks: capChecksForPublish(checks, REPORT_LIMITS.maxChecksPerRule),
      },
    ]);
  }

  return Object.fromEntries(entries);
}

/**
 * Last-resort schema backstop over the assembled `ruleResults` — ONE copy,
 * shared by buildV1Report and buildV2Report (they carried byte-identical
 * twins of this loop, and #1503 was filed against one of them).
 *
 * It is a BACKSTOP, not the cap that does the work. `toReportRuleResults` has
 * already run `capChecksForPublish`, which FOLDS an over-cap rule down to one
 * aggregate per (name, status) issue class and keeps every affected page on
 * the aggregate's `pages[]` — so by the time a checks array reaches here it is
 * bounded losslessly and these caps do not bite. Measured on a 1200-page
 * crawl: 186 rules fold, the widest emits 4 issue classes against a cap of
 * 500, and zero affected pages are lost.
 *
 * #1503 read the bare `slice(0, 500)` this replaces as the primary cap and
 * concluded page-scoped findings were being dropped. They were not — but a
 * silent unconditional slice sitting downstream of a lossless fold is a
 * landmine either way: if the fold's invariant ever weakens (a rule emitting
 * more distinct issue classes than the cap), the loss would be invisible.
 * Both caps now record what they cut — items into `details.additional`,
 * checks into `details.checksTruncated` — and warn, so the failure mode is
 * loud rather than a report that merely looks complete.
 */
function sanitizeReportRuleResults(
  ruleResults: Record<string, ReportRuleResult>
): void {
  for (const [ruleId, ruleResult] of Object.entries(ruleResults)) {
    // Display-string clamps, unchanged: in-place, and `name` IS clamped here
    // (unlike clampCheckStrings, which leaves it alone as a fold join key) —
    // fold has already run, so nothing downstream joins on it.
    for (const check of ruleResult.checks) {
      if (check.message.length > 1000)
        check.message = `${check.message.slice(0, 997)}...`;
      if (check.name.length > 255)
        check.name = `${check.name.slice(0, 252)}...`;
    }

    // Rolls the drop into `details.additional` instead of slicing items away.
    let checks = clampCheckItemsOverflow(
      ruleResult.checks,
      REPORT_LIMITS.maxItemsPerCheck
    );

    if (checks.length > REPORT_LIMITS.maxChecksPerRule) {
      // Reconciled against any marker an upstream cap already left, so a
      // second cut never replaces the real total with this smaller one.
      const total = Math.max(checks.length, maxChecksTruncated(checks));
      logger.warn(
        `report: rule ${ruleId} emitted ${total} checks past the fold, capping at ` +
          `${REPORT_LIMITS.maxChecksPerRule} (details.checksTruncated records the total)`
      );
      checks = checks.slice(0, REPORT_LIMITS.maxChecksPerRule);
      const lastIndex = checks.length - 1;
      const last = checks[lastIndex];
      if (last) checks[lastIndex] = stampChecksTruncated(last, total);
    }

    ruleResult.checks = checks;
  }
}

// ============================================
// REPORT GENERATION
// ============================================

export interface PageAudit {
  url: string;
  statusCode: number;
  loadTime: number;
  meta: MetaData;
  og: OpenGraphData;
  twitter: TwitterData;
  schema: SchemaData;
  links: Array<{ url: string; text: string; isInternal: boolean }>;
  images: Array<{
    src: string;
    alt: string | null;
    width: string | null;
    height: string | null;
  }>;
  h1Count: number;
  h1Text: string[];
  checks: CheckResult[];
  redirectChain?: RedirectChain;
  /** Which egress/method served this page + any fallback reason (#512). */
  fetcherId?: string;
  fallbackReason?: string;
}

export interface AuditSummary {
  missingTitles: string[];
  missingDescriptions: string[];
  missingOgTags: string[];
  missingTwitterCards: string[];
  missingSchemas: string[];
  missingAltText: Array<{ page: string; image: string }>;
  multipleH1s: string[];
  thinContentPages: string[];
  urlIssues: string[];
  redirectChains: string[];
  securityIssues: string[];
}

export interface FullAuditReport extends AuditReport {
  siteChecks: CheckResult[];
  pages: PageAudit[];
  summary: AuditSummary;
  robotsTxt?: RobotsTxtData;
  sitemaps?: SitemapDiscovery;
  resourceSizes?: { css: ResourceSizeData[]; images: ResourceSizeData[] };
  sitemapUrlStatuses?: SitemapUrlStatusData[];
}

/** Default page batch for v1's summary + pageAudits pass (#1860). */
export const V1_REPORT_PAGE_BATCH = 100;

export interface BuildV1ReportOptions {
  batchSize?: number;
  /** Stamp `scanScope` on the report, with `respectRobots` and the frontier's `robotsBlockedPages` (#1782). */
  scanScope?: EngineScanScopeInput;
  /** Fired after each page batch with the running count. The container wires its
   * liveness heartbeat here so a large-crawl report tail keeps the run alive
   * (aligns #1252) instead of going silent for the whole assembly. */
  onBatch?: (info: { pagesDone: number }) => void;
  /**
   * Count a query-string variant with its canonical page (#858, #1350): `totalPages`, `pages` and
   * every affected-page count are canonical groups, each variant keeps its own checks so the score
   * does not move, and `canonicalVariants` / `canonicalVariantPages` say what was folded. Off by
   * default so a caller that merges carried pages (a smart audit, whose union this fold cannot see)
   * keeps its report; a fresh crawl turns it on. The fold rewrites the checks of the caller's `ruleResults`
   * in place (idempotent, after the score is computed), so build the report once from them.
   */
  foldCanonicalVariants?: boolean;
  /**
   * List the crawl's query-string variants in the report (`canonicalVariantPages`, at most
   * {@link CANONICAL_VARIANT_EXPORT_MAX}, with `canonicalVariantsComplete: false` past it) WITHOUT folding anything: counts, checks and `totalPages` are
   * the ones they would be without it. For a producer whose report is merged and persisted by a server,
   * which records the variants and folds the merged report itself after scoring (#1350): folding here
   * would rewrite the pages the findings are keyed on before the server stores them. Ignored when
   * {@link foldCanonicalVariants} is on (the fold lists them itself).
   */
  exportCanonicalVariants?: boolean;
}

/** The most variants `exportCanonicalVariants` lists. A site with more folds the first ones only. */
export const CANONICAL_VARIANT_EXPORT_MAX = 1000;

/**
 * Build a FullAuditReport from crawler storage — the v1 (non-streaming) path.
 *
 * Moved verbatim from adapter.generateReportFromStorage (#1021, PR-F); adapter's
 * exported generateReportFromStorage is now a one-line delegate to this. Keeping
 * it byte-identical is the 518-page golden-diff gate.
 *
 * #1860: the one whole-crawl `getPages` this used to make is now a batched walk
 * (see the pass below). Output is unchanged — the batching is a residency fix,
 * not a report change — and the golden baseline gates that.
 */
export function buildV1Report(
  storage: CrawlStorage,
  crawlId: string,
  ruleResults: RuleExecutionResult,
  options?: BuildV1ReportOptions
): Effect.Effect<FullAuditReport, never, never> {
  return Effect.gen(function* () {
    const reportSpan = logger.traceStart("generateReportFromStorage");
    // Clamped — a 0 batch is an infinite loop (LIMIT 0 is unlimited in SQLite
    // and the offset never advances). See streaming-pre-rules.ts.
    const batchSize = Math.max(1, options?.batchSize ?? V1_REPORT_PAGE_BATCH);
    const crawl = yield* storage
      .getCrawl(crawlId)
      .pipe(Effect.catchAll(() => Effect.succeed(null)));

    // Query-string variants of a page (#858, #1350), read once and folded into the checks in place
    // before anything below counts a page. Needs the page_features rows, so SQLite storage only.
    const variantOf = options?.foldCanonicalVariants
      ? yield* readCanonicalVariants(storage, crawlId, batchSize)
      : new Map<string, string>();
    const variantsOfCanonical = new Map<string, string[]>();
    for (const [variant, canonical] of variantOf) {
      const list = variantsOfCanonical.get(canonical);
      if (list) list.push(variant);
      else variantsOfCanonical.set(canonical, [variant]);
    }
    const exportOn =
      !!options?.exportCanonicalVariants && !options.foldCanonicalVariants;
    const variantRead = { unreadable: false };
    const exportedVariants = exportOn
      ? yield* readCanonicalVariants(storage, crawlId, batchSize, variantRead)
      : new Map<string, string>();
    let variantPages = 0;

    const links = yield* storage
      .getLinks(crawlId)
      .pipe(Effect.catchAll(() => Effect.succeed([])));

    const images = yield* storage
      .getImages(crawlId)
      .pipe(Effect.catchAll(() => Effect.succeed([])));

    const robots = yield* storage
      .getRobotsTxt(crawlId)
      .pipe(Effect.catchAll(() => Effect.succeed(null)));

    const sitemaps = yield* storage
      .getSitemaps(crawlId)
      .pipe(Effect.catchAll(() => Effect.succeed([])));

    // Create lookup maps for link data
    const linkByHref = new Map(links.map((l) => [l.href, l]));

    // Check if storage supports per-page index lookups
    const hasSqliteStorage = "getLinkAppearancesForPage" in storage;

    // Build summary
    const summary: AuditSummary = {
      missingTitles: [],
      missingDescriptions: [],
      missingOgTags: [],
      missingTwitterCards: [],
      missingSchemas: [],
      missingAltText: [],
      multipleH1s: [],
      thinContentPages: [],
      urlIssues: [],
      redirectChains: [],
      securityIssues: [],
    };

    // Check missing alt text (batch query when available)
    const imageAppearancesSpan = logger.traceStart("imageAppearances");

    // Batch fetch all image appearances if available
    const hasBatchImageMethod = "getAllImageAppearancesBySrc" in storage;
    const allImageAppearancesBySrc: Map<string, ImageAppearanceRecord[]> =
      hasBatchImageMethod
        ? yield* (storage as import("@squirrelscan/crawler").SQLiteStorage)
            .getAllImageAppearancesBySrc(crawlId)
            .pipe(
              Effect.catchAll(() =>
                Effect.succeed(new Map<string, ImageAppearanceRecord[]>())
              )
            )
        : new Map<string, ImageAppearanceRecord[]>();

    let imageQueryCount = 0;
    for (const image of images) {
      // Use batch map if available, else fallback to individual query
      const appearances = hasBatchImageMethod
        ? (allImageAppearancesBySrc.get(image.src) ?? [])
        : yield* storage
            .getImageAppearances(crawlId, image.src)
            .pipe(Effect.catchAll(() => Effect.succeed([])));
      if (!hasBatchImageMethod) imageQueryCount++;

      // Per APPEARANCE, not per image URL: the same src can be decorative on
      // one page and bare on another, and only the bare page is a defect. The
      // rule and reconstruct.ts both judge per page, so grouping here would
      // disagree with them (#143).
      for (const appearance of appearances) {
        if (hasAltAttribute(appearance)) continue;
        summary.missingAltText.push({
          page: appearance.pageUrl,
          image: image.src,
        });
      }
    }
    logger.traceEnd(imageAppearancesSpan, {
      queries: hasBatchImageMethod ? 1 : imageQueryCount,
    });

    // Calculate health score
    const healthScore: HealthScore = calculateHealthScore({
      results: ruleResults.ruleResultsMap,
      siteMetadata: ruleResults.siteMetadata,
      commerce: ruleResults.commerce,
    });

    // After the score: every variant page keeps its own checks, so folding never moves it (#858).
    if (variantOf.size > 0) {
      const checks: CheckResult[] = [];
      for (const rr of ruleResults.ruleResultsMap.values())
        checks.push(...rr.checks);
      for (const list of ruleResults.pageResults.values()) checks.push(...list);
      checks.push(...ruleResults.siteResults);
      // Idempotent and safe on checks shared between the maps, so one pass over the union is enough.
      foldChecksToCanonical(checks, variantOf);
    }

    // Build the summary + page audits in ONE batched pass over the crawl's pages
    // (#1860). Batched rather than one `getPages(crawlId)` because a PageRecord
    // carries the page's full html: on a 500-page crawl of ~1 MB pages the
    // resident array alone was ~600 MB, landing on top of the rules phase's peak.
    // `getPages` orders by normalized_url ASC with or without LIMIT/OFFSET, so
    // walking it in batches visits exactly the sequence the resident array did —
    // same summary entries, same pageAudits order, byte-identical report.
    const pageAuditsSpan = logger.traceStart("pageAudits:useCachedParsed");
    const pageAudits: PageAudit[] = [];
    // Statuses only — all `deriveAuditStatusFromPages` and the rate-limit count
    // read, and 8 bytes a page instead of a megabyte.
    const pageStatuses: Array<{ status: number }> = [];
    let pagesCrawled = 0;
    let errorPages = 0;
    for (let offset = 0; ; offset += batchSize) {
      // Fail-loud, and a deliberate change from the single resident read this
      // replaced. That read degraded to `[]` on failure, which produced a
      // `totalPages: 0` report — wrong, but visibly wrong. Degrading a BATCHED
      // read the same way is worse: it would end the walk at an arbitrary offset
      // and publish a confident report over a truncated page set. So a mid-walk
      // read failure now kills the run instead. The cost is that a caller which
      // used to get a failed-looking report for an unreadable crawl now gets a
      // rejected promise (matches streamPageRules and site-query.ts).
      const batch = yield* storage
        .getPages(crawlId, { limit: batchSize, offset })
        .pipe(Effect.orDie);
      if (batch.length === 0) break;

      for (const page of batch) {
        // A redirecting URL is a redirect, not a page (#1762): not in pages[], not in the totals.
        if (isRedirectSourcePage(page)) continue;
        pagesCrawled++;
        if (page.status >= 400) errorPages++;
        pageStatuses.push({ status: page.status });
        // A variant is not a page of its own in the report (#858): it is counted with its canonical.
        if (variantOf.has(page.normalizedUrl)) {
          variantPages++;
          continue;
        }
        const parsed = ruleResults.parsedPages.get(page.normalizedUrl) ?? null;
        const pageChecks = [
          ...(ruleResults.pageResults.get(page.normalizedUrl) ?? []),
          ...(variantsOfCanonical.get(page.normalizedUrl) ?? []).flatMap(
            (v) => ruleResults.pageResults.get(v) ?? []
          ),
        ];

        if (parsed) {
          if (!parsed.meta.title)
            summary.missingTitles.push(page.normalizedUrl);
          if (!parsed.meta.description)
            summary.missingDescriptions.push(page.normalizedUrl);
          if (!parsed.og.title && !parsed.og.image)
            summary.missingOgTags.push(page.normalizedUrl);
          if (!parsed.twitter.card)
            summary.missingTwitterCards.push(page.normalizedUrl);
          if (!parsed.schema.types.length)
            summary.missingSchemas.push(page.normalizedUrl);
          if (parsed.h1.count > 1) summary.multipleH1s.push(page.normalizedUrl);
          if (parsed.content.isThinContent)
            summary.thinContentPages.push(page.normalizedUrl);
        }

        // Get links for this page using per-page index lookup
        const pageLinkAppearances = hasSqliteStorage
          ? yield* (storage as import("@squirrelscan/crawler").SQLiteStorage)
              .getLinkAppearancesForPage(crawlId, page.normalizedUrl)
              .pipe(Effect.catchAll(() => Effect.succeed([])))
          : [];
        const pageLinks = pageLinkAppearances.map((a) => ({
          url: a.href,
          text: a.anchorText,
          isInternal: linkByHref.get(a.href)?.isInternal ?? false,
        }));

        // Get images for this page using per-page index lookup
        const pageImageAppearances = hasSqliteStorage
          ? yield* (storage as import("@squirrelscan/crawler").SQLiteStorage)
              .getImageAppearancesForPage(crawlId, page.normalizedUrl)
              .pipe(Effect.catchAll(() => Effect.succeed([])))
          : [];
        const pageImages = pageImageAppearances.map((a) => ({
          src: a.src,
          alt: a.alt ?? null,
          width: null,
          height: null,
        }));

        pageAudits.push({
          url: page.normalizedUrl,
          statusCode: page.status,
          loadTime: page.loadTimeMs,
          meta: parsed?.meta ?? {
            title: null,
            description: null,
            canonical: null,
            robots: null,
          },
          og: parsed?.og ?? {
            title: null,
            description: null,
            url: null,
            type: null,
            image: null,
            siteName: null,
          },
          twitter: parsed?.twitter ?? {
            card: null,
            title: null,
            description: null,
            image: null,
          },
          schema: parsed?.schema ?? {
            types: [],
            valid: true,
            errors: [],
            raw: null,
          },
          links: pageLinks,
          images: pageImages,
          h1Count: parsed?.h1.count ?? 0,
          h1Text: parsed?.h1.texts ?? [],
          // #1003: bound oversize item ids/items-arrays and cap a page's own
          // checks count at maxChecksPerPage — the cloud path publishes pages[]
          // unstripped, so an over-cap single page hit the schema's silent
          // slice. A page's checks mix many DIFFERENT rules, so this must NOT
          // fold by (name,status) like capChecksForPublish does (see its doc).
          checks: capMixedRuleChecksForPublish(
            pageChecks,
            REPORT_LIMITS.maxChecksPerPage
          ),
          redirectChain: page.redirectChain,
          fetcherId: page.fetcherId,
          fallbackReason: page.fallbackReason,
        });
      }

      options?.onBatch?.({ pagesDone: pagesCrawled });
      if (batch.length < batchSize) break;
    }
    logger.traceEnd(pageAuditsSpan, { pageCount: pagesCrawled });

    // Calculate totals from the per-rule map so rule meta is in reach:
    // warn checks in severity-"info" rules are recommendations — surfaced in
    // the issues list but excluded from warning totals, matching how
    // calculateHealthScore tallies them (advisory scoring).
    let passed = 0;
    let warnings = 0;
    let failed = 0;
    for (const { meta, checks } of ruleResults.ruleResultsMap.values()) {
      const advisory = meta.severity === "info";
      for (const c of checks) {
        if (c.status === "pass") passed++;
        else if (c.status === "warn" && !advisory) warnings++;
        else if (c.status === "fail") failed++;
      }
    }

    const robotsData = buildRobotsData(robots);

    // #512: pages whose render was blocked (403/WAF) and recovered via a
    // non-browser fallback fetch — surfaced as an informational report note.
    const renderBlockRecovered = pageAudits.filter(
      (p) => p.fallbackReason === "render-block"
    ).length;

    const refusedSeedRedirect = offSiteSeedRedirect(
      crawl?.baseUrl ?? "",
      crawl?.seedUrl
    );
    const scanScope = yield* engineScanScope(
      storage,
      crawlId,
      options?.scanScope,
      errorPages
    );

    const result: FullAuditReport = {
      baseUrl: crawl?.baseUrl ?? "",
      // Present only when the crawler refused an off-site seed redirect (#1418).
      ...(refusedSeedRedirect ? { finalUrl: refusedSeedRedirect } : {}),
      timestamp: new Date().toISOString(),
      ...(scanScope ? { scanScope } : {}),
      totalPages: pagesCrawled - variantPages,
      passed,
      warnings,
      failed,
      ...(renderBlockRecovered > 0
        ? { fetchFallbacks: { recovered: renderBlockRecovered } }
        : {}),
      // The list is always sent when it could be read, an empty one included: it is how a server learns that a
      // page it once recorded as a variant is not one any more. `canonicalVariantsComplete: false` says the list
      // was clipped, so a server only adds from it. Unreadable page features send nothing (unknown).
      ...(exportOn && !variantRead.unreadable
        ? {
            canonicalVariantPages: [...exportedVariants]
              .slice(0, CANONICAL_VARIANT_EXPORT_MAX)
              .map(([page, canonical]) => ({ page, canonical })),
            ...(exportedVariants.size > CANONICAL_VARIANT_EXPORT_MAX
              ? { canonicalVariantsComplete: false }
              : {}),
          }
        : {}),
      ...(variantPages > 0
        ? {
            canonicalVariants: variantPages,
            canonicalVariantPages: [...variantOf]
              .slice(0, 100)
              .map(([page, canonical]) => ({ page, canonical })),
          }
        : {}),
      // #1003: 500 matches the publish schema's siteChecks cap
      // (auditReportSchema's truncatedArray(checkResultSchema, 500)). Mixes
      // many DIFFERENT site-scoped rules' checks, so no fold (see
      // capMixedRuleChecksForPublish's doc) — same reasoning as pages[].checks.
      siteChecks: capMixedRuleChecksForPublish(ruleResults.siteResults, 500),
      pages: pageAudits,
      summary,
      robotsTxt: robotsData ?? undefined,
      sitemaps: {
        discovered: sitemaps.map((s) => ({
          url: s.url,
          type: s.type,
          urls: [],
          childSitemaps: s.childSitemaps,
          errors: s.errors,
          urlCount: s.urlCount,
        })),
        // #2316: robotsData, NOT the raw record. One robots.txt line must not
        // appear as two different URLs across the report's own fields.
        sources: { robotsTxt: robotsData?.sitemaps ?? [], commonLocations: [] },
        totalUrls: sitemaps.reduce((sum, s) => sum + s.urlCount, 0),
        orphanPages: [],
        missingPages: [],
        failed: [], // Not persisted to storage, only available during live audit
        // Persisted via crawl stats, because an empty `discovered` here must not
        // be read as "no sitemap" when the walk simply stopped early (#1733).
        truncated: crawl?.stats?.sitemapDiscoveryTruncated ?? false,
      },
      healthScore,
      ruleResults: toReportRuleResults(ruleResults.ruleResultsMap),
      resourceSizes: {
        css: ruleResults.resourceSizes.css,
        images: ruleResults.resourceSizes.images,
      },
      sitemapUrlStatuses: ruleResults.sitemapUrlStatuses,
      // From this run's rules phase, else the block stamped on the crawl.
      ...javascriptBlock(ruleResults, crawl),
    };

    // Audit validity (#489): a down/403/all-error crawl must NOT publish "A/100%".
    // Cloud parity with the CLI report path (reconstruct.ts) — stamp only when the
    // run isn't a normal completed one; absent ⇒ completed. Renderers + the cloud
    // completion callback (auditStatusToLifecycle) key off this to suppress the score.
    // #792: a walled root page (403/429) fails the fetch before any page is
    // stored, so pass the crawl's blocked-fetch count so 0-page blocks classify
    // as `blocked`, not a generic empty crawl.
    // #1829: rate-limited fetches store no page, so the count has to come from
    // crawl stats; a stored 429/430 page (an older crawl, a cloud render) counts
    // too. The reason names the host that throttled us.
    const rateLimitedCount =
      (crawl?.stats?.pagesRateLimited ?? 0) +
      pageStatuses.filter((page) => isRateLimitStatus(page.status)).length;
    const rateLimitedHosts = rateLimitedHostsFor(
      result.baseUrl,
      rateLimitedCount
    );
    const unfetched = yield* unfetchedUrlCount(
      storage,
      crawlId,
      crawl,
      rateLimitedCount
    );
    if (rateLimitedCount > 0) {
      result.rateLimited = {
        pages: rateLimitedCount,
        hosts: rateLimitedHosts,
        unfetched,
      };
    }
    // The root fetches the site refused, so the report says "refused" for
    // them instead of leaving the reader to infer it from missing findings.
    if (crawl?.stats?.refusedFetches?.length) {
      result.refusedFetches = crawl.stats.refusedFetches;
    }
    if (crawl?.stats?.undecodableFetches?.length) {
      result.undecodableFetches = crawl.stats.undecodableFetches;
    }
    // Pages a WAF or bot manager answered with a challenge or block page
    // (#1253): never scored, and the report says how many and who.
    if (crawl?.stats?.wafBlocked && crawl.stats.wafBlocked.total > 0) {
      result.wafBlocked = crawl.stats.wafBlocked;
    }
    // The seed host was challenged and the audit ran on its www/apex twin (#2257).
    if (crawl?.stats?.seedTwin) {
      result.seedTwin = crawl.stats.seedTwin;
    }
    // Refusal-shaped pages with no provider marker (#1258): audited, but flagged.
    if (crawl?.stats?.wafSuspect && crawl.stats.wafSuspect.total > 0) {
      result.wafSuspect = crawl.stats.wafSuspect;
    }
    const runStatus = deriveAuditStatusFromPages(
      pageStatuses,
      crawl?.stats?.pagesBlocked ?? 0,
      {
        errors: crawl?.stats?.pagesRateLimited ?? 0,
        hosts: rateLimitedHosts,
        unfetched,
      },
      // #1822: the crawler's record of WHY the entry URL failed, so a zero-page
      // cloud audit names DNS/TLS/connection/timeout/4xx/5xx/redirect/robots
      // instead of "No pages were crawled".
      crawl?.stats?.rootFailure,
      crawl?.stats?.pagesUndecodable ?? 0,
      // #1253: a blocked seed fails the audit whatever else was crawled.
      crawl?.stats?.wafBlocked?.seed
    );
    if (runStatus.status !== "completed") {
      result.status = runStatus.status;
      result.statusReason = runStatus.reason;
      result.statusReasonCode = runStatus.reasonCode;
      // No real audit ⇒ no score (N/A), not 0/A. Renderers show the failed/
      // blocked banner and the API persists health_score = NULL (#586).
      // `partial` is deliberately excluded (#1829): a crawl that audited most
      // of a site and lost a few pages to throttling has a real score, and
      // nulling it would hide the whole report over a coverage gap.
      if (isScoreless(runStatus.status) && result.healthScore) {
        result.healthScore = withoutUnobservedScores(result.healthScore);
      }
    }

    // Sanitize page-level fields that can exceed API schema limits
    for (const page of result.pages) {
      if (page.schema.raw && page.schema.raw.length > 5000) {
        page.schema.raw = page.schema.raw.slice(0, 4997) + "...";
      }
    }

    sanitizeReportRuleResults(result.ruleResults);

    logger.traceEnd(reportSpan, { totalPages: pagesCrawled });
    return result;
  });
}

// ============================================
// STREAMING REPORT ASSEMBLY (v2 — DARK, #1021 PR-F)
// ============================================

/** Default page batch for v2's bounded status + summary pass. */
export const V2_REPORT_BATCH = 200;

/**
 * Input to {@link buildV2Report}: the bounded parts of a streaming run.
 * {@link runStreamingRules}' StreamingRuleExecutionResult is assignable (it
 * extends RuleExecutionResult and carries `tallies`).
 */
export interface StreamingReportInput extends RuleExecutionResult {
  /** Folded per-rule tallies — the bounded scoring path (§3). */
  tallies: Map<string, RuleTally>;
}

export interface BuildV2ReportOptions {
  batchSize?: number;
  /** Stamp `scanScope` on the report, with `respectRobots` and the frontier's `robotsBlockedPages` (#1782). */
  scanScope?: EngineScanScopeInput;
  /**
   * Heartbeat hook — fired after each getPages batch with the running page count.
   * Hook point only: E-G wires the container heartbeat here so a large-crawl
   * report tail keeps the run alive (aligns #1252). Dark until then.
   */
  onBatch?: (info: { pagesDone: number }) => void;
}

/**
 * DARK v2 report assembly (#1021, PR-F) — beside {@link buildV1Report}. NOTHING
 * wires it yet; E-G flips it in at pageCount > threshold. Bounds the report tail:
 *
 *  - score + totals from the folded per-rule `tallies`
 *    (calculateHealthScoreFromTallies ≡ v1's calculateHealthScore over
 *    ruleResultsMap — proven by the streaming-scoring golden), not by holding and
 *    re-walking every page's checks;
 *  - `pages: []` — the O(pages) pageAudits array is never built (the CLI's
 *    slimForPublish proves the shape); per-page data is served by the paginated
 *    findings API (#1023), not the report body;
 *  - summary.* accumulated over a BATCHED getPages pass (no resident pages[]) and
 *    capped at REPORT_LIMITS.maxSummaryItems so it can never grow unbounded.
 *
 * Byte-identical to v1 for any crawl whose summary sits under the cap and has no
 * render-block fallbacks (golden fixtures qualify): same summary, score, totals,
 * siteChecks, robots, sitemaps, resourceSizes, ruleResults — ONLY `pages` differs
 * ([] vs populated), and `fetchFallbacks` (a per-page-derived note) is omitted.
 *
 * E-G FOLLOW-UPS (deliberately NOT in this dark step): (1) source the summary's
 * per-page signal from stored parsedData inside the batch loop and stop populating
 * `parsedPages`, retiring its residency; (2) replace the `ruleResultsMap` findings
 * read with the capped per-rule issueSample, retiring ruleResultsMap residency;
 * (3) wire the `onBatch` heartbeat.
 */
export function buildV2Report(
  storage: CrawlStorage,
  crawlId: string,
  input: StreamingReportInput,
  options?: BuildV2ReportOptions
): Effect.Effect<FullAuditReport, never, never> {
  return Effect.gen(function* () {
    const reportSpan = logger.traceStart("buildV2Report");
    // Clamped for the same reason as buildV1Report's walk above.
    const batchSize = Math.max(1, options?.batchSize ?? V2_REPORT_BATCH);
    const maxSummaryItems = REPORT_LIMITS.maxSummaryItems;

    const crawl = yield* storage
      .getCrawl(crawlId)
      .pipe(Effect.catchAll(() => Effect.succeed(null)));

    const summary: AuditSummary = {
      missingTitles: [],
      missingDescriptions: [],
      missingOgTags: [],
      missingTwitterCards: [],
      missingSchemas: [],
      missingAltText: [],
      multipleH1s: [],
      thinContentPages: [],
      urlIssues: [],
      redirectChains: [],
      securityIssues: [],
    };

    // Bounded status + summary pass: stream pages in batches so no O(pages) array
    // is ever resident. Accumulate the status signal COUNTS (for deriveAuditStatus)
    // and the capped summary, reading each page's parsed signal from the run's
    // parsedPages — same universe + order as v1's resident `for page of pages`
    // loop. The paginated read is fail-loud (orDie): a mid-stream failure must NOT
    // masquerade as end-of-crawl and silently truncate the scored page set
    // (matches streamPageRules / site-query.ts).
    const summaryPassSpan = logger.traceStart("v2:summaryPass");
    let pagesCrawled = 0;
    let errorPages = 0;
    let contentPages = 0;
    let blockedPages = 0;
    let rateLimitedPages = 0;
    for (let offset = 0; ; offset += batchSize) {
      const batch = yield* storage
        .getPages(crawlId, { limit: batchSize, offset })
        .pipe(Effect.orDie);
      if (batch.length === 0) break;

      for (const page of batch) {
        // A redirecting URL is a redirect, not a page (#1762): not in the totals.
        if (isRedirectSourcePage(page)) continue;
        pagesCrawled++;
        if (page.status >= 400) errorPages++;
        if (page.status >= 200 && page.status < 300) contentPages++;
        if (page.status === 401 || page.status === 403) blockedPages++;
        // #1829: a stored 429/430 is throttling, not a bot wall — counted apart
        // so the reason text points at the right remedy.
        if (isRateLimitStatus(page.status)) rateLimitedPages++;

        const parsed = input.parsedPages.get(page.normalizedUrl);
        if (!parsed) continue;

        if (
          !parsed.meta.title &&
          summary.missingTitles.length < maxSummaryItems
        )
          summary.missingTitles.push(page.normalizedUrl);
        if (
          !parsed.meta.description &&
          summary.missingDescriptions.length < maxSummaryItems
        )
          summary.missingDescriptions.push(page.normalizedUrl);
        if (
          !parsed.og.title &&
          !parsed.og.image &&
          summary.missingOgTags.length < maxSummaryItems
        )
          summary.missingOgTags.push(page.normalizedUrl);
        if (
          !parsed.twitter.card &&
          summary.missingTwitterCards.length < maxSummaryItems
        )
          summary.missingTwitterCards.push(page.normalizedUrl);
        if (
          !parsed.schema.types.length &&
          summary.missingSchemas.length < maxSummaryItems
        )
          summary.missingSchemas.push(page.normalizedUrl);
        if (parsed.h1.count > 1 && summary.multipleH1s.length < maxSummaryItems)
          summary.multipleH1s.push(page.normalizedUrl);
        if (
          parsed.content.isThinContent &&
          summary.thinContentPages.length < maxSummaryItems
        )
          summary.thinContentPages.push(page.normalizedUrl);
      }
      options?.onBatch?.({ pagesDone: pagesCrawled });
    }
    logger.traceEnd(summaryPassSpan, { pageCount: pagesCrawled });

    // Missing alt text — same source + order as v1 (getImages × appearances),
    // capped at maxSummaryItems. Batch query when available, else per-image.
    const imageAppearancesSpan = logger.traceStart("v2:imageAppearances");
    const images = yield* storage
      .getImages(crawlId)
      .pipe(Effect.catchAll(() => Effect.succeed([])));
    const hasBatchImageMethod = "getAllImageAppearancesBySrc" in storage;
    const allImageAppearancesBySrc: Map<string, ImageAppearanceRecord[]> =
      hasBatchImageMethod
        ? yield* (storage as import("@squirrelscan/crawler").SQLiteStorage)
            .getAllImageAppearancesBySrc(crawlId)
            .pipe(
              Effect.catchAll(() =>
                Effect.succeed(new Map<string, ImageAppearanceRecord[]>())
              )
            )
        : new Map<string, ImageAppearanceRecord[]>();

    for (const image of images) {
      if (summary.missingAltText.length >= maxSummaryItems) break;
      const appearances = hasBatchImageMethod
        ? (allImageAppearancesBySrc.get(image.src) ?? [])
        : yield* storage
            .getImageAppearances(crawlId, image.src)
            .pipe(Effect.catchAll(() => Effect.succeed([])));

      // Per APPEARANCE, not per image URL — see the v1 pass above (#143).
      for (const appearance of appearances) {
        if (summary.missingAltText.length >= maxSummaryItems) break;
        if (hasAltAttribute(appearance)) continue;
        summary.missingAltText.push({
          page: appearance.pageUrl,
          image: image.src,
        });
      }
    }
    logger.traceEnd(imageAppearancesSpan, { images: images.length });

    // Score from the folded tallies. calculateHealthScoreFromTallies(tallies,
    // ruleResultsMap) === v1's calculateHealthScore({ results: ruleResultsMap }):
    // the ruleResultsMap arg feeds ONLY the critical-failure penalty multiplier's
    // robots/sitemap lookup, which reads the same rows either way.
    const healthScore: HealthScore = calculateHealthScoreFromTallies(
      input.tallies,
      input.ruleResultsMap,
      input.siteMetadata,
      input.commerce
    );

    // Totals from the folded tallies (item-aware advisory logic already applied at
    // fold time) — byte-identical to v1's per-check walk of ruleResultsMap.
    let passed = 0;
    let warnings = 0;
    let failed = 0;
    for (const { tally } of input.tallies.values()) {
      passed += tally.passed;
      warnings += tally.warnings;
      failed += tally.failed;
    }

    const robots = yield* storage
      .getRobotsTxt(crawlId)
      .pipe(Effect.catchAll(() => Effect.succeed(null)));
    const sitemaps = yield* storage
      .getSitemaps(crawlId)
      .pipe(Effect.catchAll(() => Effect.succeed([])));
    const robotsData = buildRobotsData(robots);

    const refusedSeedRedirect = offSiteSeedRedirect(
      crawl?.baseUrl ?? "",
      crawl?.seedUrl
    );
    const scanScope = yield* engineScanScope(
      storage,
      crawlId,
      options?.scanScope,
      errorPages
    );

    const result: FullAuditReport = {
      baseUrl: crawl?.baseUrl ?? "",
      // Present only when the crawler refused an off-site seed redirect (#1418).
      ...(refusedSeedRedirect ? { finalUrl: refusedSeedRedirect } : {}),
      timestamp: new Date().toISOString(),
      ...(scanScope ? { scanScope } : {}),
      totalPages: pagesCrawled,
      passed,
      warnings,
      failed,
      // #1003: same site-checks cap as v1 (auditReportSchema truncatedArray(500)).
      siteChecks: capMixedRuleChecksForPublish(input.siteResults, 500),
      // v2 drops the O(pages) pageAudits array — per-page data is served by the
      // paginated findings API (#1023). fetchFallbacks (a per-page-derived note)
      // is therefore omitted here; the golden asserts fixtures have none.
      pages: [],
      summary,
      robotsTxt: robotsData ?? undefined,
      sitemaps: {
        discovered: sitemaps.map((s) => ({
          url: s.url,
          type: s.type,
          urls: [],
          childSitemaps: s.childSitemaps,
          errors: s.errors,
          urlCount: s.urlCount,
        })),
        // #2316: robotsData, NOT the raw record. One robots.txt line must not
        // appear as two different URLs across the report's own fields.
        sources: { robotsTxt: robotsData?.sitemaps ?? [], commonLocations: [] },
        totalUrls: sitemaps.reduce((sum, s) => sum + s.urlCount, 0),
        orphanPages: [],
        missingPages: [],
        failed: [], // Not persisted to storage, only available during live audit
        // Persisted via crawl stats, because an empty `discovered` here must not
        // be read as "no sitemap" when the walk simply stopped early (#1733).
        truncated: crawl?.stats?.sitemapDiscoveryTruncated ?? false,
      },
      healthScore,
      ruleResults: toReportRuleResults(input.ruleResultsMap),
      resourceSizes: {
        css: input.resourceSizes.css,
        images: input.resourceSizes.images,
      },
      sitemapUrlStatuses: input.sitemapUrlStatuses,
      ...javascriptBlock(input, crawl),
    };

    // Audit validity (#489) — same signals as v1's deriveAuditStatusFromPages,
    // fed from the streamed counts so no pages[] is needed.
    const rateLimitedCount =
      (crawl?.stats?.pagesRateLimited ?? 0) + rateLimitedPages;
    const rateLimitedHosts = rateLimitedHostsFor(
      result.baseUrl,
      rateLimitedCount
    );
    const unfetched = yield* unfetchedUrlCount(
      storage,
      crawlId,
      crawl,
      rateLimitedCount
    );
    if (rateLimitedCount > 0) {
      result.rateLimited = {
        pages: rateLimitedCount,
        hosts: rateLimitedHosts,
        unfetched,
      };
    }
    // The root fetches the site refused, so the report says "refused" for
    // them instead of leaving the reader to infer it from missing findings.
    if (crawl?.stats?.refusedFetches?.length) {
      result.refusedFetches = crawl.stats.refusedFetches;
    }
    if (crawl?.stats?.undecodableFetches?.length) {
      result.undecodableFetches = crawl.stats.undecodableFetches;
    }
    // Pages a WAF or bot manager answered with a challenge or block page
    // (#1253): never scored, and the report says how many and who.
    if (crawl?.stats?.wafBlocked && crawl.stats.wafBlocked.total > 0) {
      result.wafBlocked = crawl.stats.wafBlocked;
    }
    // The seed host was challenged and the audit ran on its www/apex twin (#2257).
    if (crawl?.stats?.seedTwin) {
      result.seedTwin = crawl.stats.seedTwin;
    }
    // Refusal-shaped pages with no provider marker (#1258): audited, but flagged.
    if (crawl?.stats?.wafSuspect && crawl.stats.wafSuspect.total > 0) {
      result.wafSuspect = crawl.stats.wafSuspect;
    }
    const runStatus = deriveAuditStatus({
      pagesCrawled,
      contentPages,
      blockedPages,
      blockedErrors: crawl?.stats?.pagesBlocked ?? 0,
      rateLimitedErrors: crawl?.stats?.pagesRateLimited ?? 0,
      rateLimitedPages,
      rateLimitedHosts,
      rateLimitedUnfetched: unfetched,
      // #1822: same signal as v1 above. The streamed path has no pages[] to
      // fall back on, so the crawl stats are its only source for the class.
      rootFailure: crawl?.stats?.rootFailure,
      undecodablePages: crawl?.stats?.pagesUndecodable ?? 0,
      seedBlock: crawl?.stats?.wafBlocked?.seed,
    });
    if (runStatus.status !== "completed") {
      result.status = runStatus.status;
      result.statusReason = runStatus.reason;
      result.statusReasonCode = runStatus.reasonCode;
      if (isScoreless(runStatus.status) && result.healthScore) {
        result.healthScore = withoutUnobservedScores(result.healthScore);
      }
    }

    // Same backstop as v1. The page-schema.raw loop is a no-op here (pages: []).
    sanitizeReportRuleResults(result.ruleResults);

    logger.traceEnd(reportSpan, { totalPages: pagesCrawled });
    return result;
  });
}
