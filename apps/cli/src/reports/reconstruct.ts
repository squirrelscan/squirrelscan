// Reconstruct AuditReport from SQLite storage
// Rebuilds full report structure from crawl data

import type {
  AuditStatus,
  AuditStatusReasonCode,
  CrawlPhaseCut,
  MaxDurationCut,
  PageFeatureRow,
  RedirectRow,
  SiteMetadata,
} from "@squirrelscan/core-contracts";

import {
  calculateHealthScoreFromTallies,
  canonicalVariantMap,
  detachFromPage,
  foldChecksToCanonical,
  foldRuleResultIntoTallies,
  isCarriedContinuation,
  isRedirectSourcePage,
  type RuleTally,
} from "@squirrelscan/audit-engine";
import {
  buildCacheFreshness,
  buildCacheStats,
  isScoreless,
  staleCacheSignal,
  type StaleCachePage,
} from "@squirrelscan/core-contracts";
import {
  crawlTimeoutReason,
  maxDurationReason,
} from "@squirrelscan/core-contracts/failure-reason";
import {
  JSON_REPORT_PAGES,
  REPORT_LIMITS,
} from "@squirrelscan/core-contracts/limits";
import { redactUrl } from "@squirrelscan/core-contracts/seed-redirect";
import { unstoredPageRow } from "@squirrelscan/report";
import { summarizeIgnored } from "@squirrelscan/report/ignored";
import { createStructureBuilder } from "@squirrelscan/report/structure";
import {
  capChecksForPublish,
  loadAllRules,
  type RuleNamespace,
  type RuleRunResult,
} from "@squirrelscan/rules";
import {
  RULE_ID_ROBOTS_TXT,
  RULE_ID_SITEMAP_EXISTS,
} from "@squirrelscan/utils/constants";
import { isRateLimitStatus } from "@squirrelscan/utils/rate-limit";
import { Effect } from "effect";

import type { SQLiteStorage } from "@/crawler/storage/sqlite";
import type { CrawlMetadata } from "@/crawler/storage/types";
import type {
  AuditReport,
  CheckResult,
  PageAudit,
  ReportRuleResult,
  SitemapData,
  SitemapDiscovery,
} from "@/types";

import { hasAuditableHtmlBody, parsePageRecord } from "@/audit/adapter";
import { storedPagesRender } from "@/audit/render-summary";
import {
  calculateHealthScore,
  deriveAuditStatusFromPages,
  withoutUnobservedScores,
} from "@/audit/scoring";
import { tagCarriedCheck } from "@/audit/smart-audits";
import { retiredAuditReason } from "@/reports/retired";
import { OTHER_CATEGORY } from "@/rules/categories";
import { normalizeUrl } from "@/utils/url";

/**
 * Smart-audits (#110) merge override. When present, `reconstructReport` scores
 * + reports over the UNION of known pages instead of just this crawl's subset.
 */

/**
 * Hosts named in a rate-limit reason (#1829). Crawl-level throttling is by
 * definition the audited site's own host, and the stats carry a count rather
 * than a host list, so the base URL is the honest answer. Empty when nothing was
 * rate limited, which makes the reason fall back to "the host".
 */
function rateLimitedHosts(baseUrl: string, rateLimitedCount: number): string[] {
  if (rateLimitedCount <= 0) return [];
  try {
    return [new URL(baseUrl).hostname];
  } catch {
    return [];
  }
}

function requestedDeepUrl(
  crawl: Pick<CrawlMetadata, "originalUrl">
): string | undefined {
  // CrawlMetadata.originalUrl is the user-supplied URL on every crawl. The
  // report's originalUrl field is separate and only describes followed
  // cross-site redirects.
  if (!crawl.originalUrl) return undefined;
  try {
    const requested = new URL(crawl.originalUrl);
    if (requested.pathname === "" || requested.pathname === "/")
      return undefined;
    return redactUrl(requested.toString());
  } catch {
    return undefined;
  }
}

/**
 * What a crawl's own outcome says about the audit, before any smart-audit
 * carry-over: the one derivation `reconstructReport` and `squirrel analyze`'s
 * retention gate (#955) share, so both read a blocked or failed run alike.
 */
export function deriveCrawlRunStatus(
  crawl: Pick<CrawlMetadata, "baseUrl" | "stats">,
  pageStatuses: ReadonlyArray<{ status: number }>
): ReturnType<typeof deriveAuditStatusFromPages> {
  return deriveAuditStatusFromPages(
    pageStatuses,
    crawl.stats?.pagesBlocked ?? 0,
    {
      // #1829: a rate-limited fetch stores no page, so the count comes from
      // crawl stats. A crawl that gathered content but lost pages to
      // throttling reports `partial`, not `completed`.
      errors: crawl.stats?.pagesRateLimited ?? 0,
      hosts: rateLimitedHosts(
        crawl.baseUrl,
        crawl.stats?.pagesRateLimited ?? 0
      ),
    },
    // #1822: the CLI forks the engine's report path, so the crawler's root
    // failure has to be threaded here too or `squirrel audit` keeps printing
    // the generic reason the cloud no longer prints.
    crawl.stats?.rootFailure,
    crawl.stats?.pagesUndecodable ?? 0,
    // #1253: a blocked seed fails the audit whatever else was crawled.
    crawl.stats?.wafBlocked?.seed
  );
}

/**
 * The audit's own `--max-duration` cut applied to a run status (#1662): a run that was `completed`
 * (or had no status yet) and was cut by the time limit is `partial`, with the cut's reason and the
 * `max_duration` code. A run that already failed, was blocked or was already partial keeps its own
 * status, because the cut is not the more important thing to say about it.
 *
 * The live audit and the report rebuilt from the store both call this with the same cut, so the
 * same run reads the same either way. It is applied after the smart-audit carried-page override,
 * not inside {@link deriveCrawlRunStatus}: that override sets `completed`, and a cut applied before
 * it would be swallowed.
 */
export function withMaxDurationCut<
  R extends {
    status: AuditStatus | undefined;
    reason?: string | undefined;
    reasonCode?: AuditStatusReasonCode | undefined;
  },
>(
  run: R,
  cut: MaxDurationCut | undefined
): {
  status: AuditStatus;
  reason: string | undefined;
  reasonCode: AuditStatusReasonCode | undefined;
} {
  if (cut && (run.status === undefined || run.status === "completed")) {
    return {
      status: "partial",
      reason: maxDurationReason(cut),
      reasonCode: "max_duration",
    };
  }
  return {
    status: run.status ?? "completed",
    reason: run.reason,
    reasonCode: run.reasonCode,
  };
}

/**
 * The crawl-phase backstop cut applied to a run status (#1639): same rule as
 * {@link withMaxDurationCut}, so a crawl stopped by the backstop is `partial` with
 * code `crawl_timeout`, live and rebuilt alike.
 */
export function withCrawlPhaseCut<
  R extends {
    status: AuditStatus | undefined;
    reason?: string | undefined;
    reasonCode?: AuditStatusReasonCode | undefined;
  },
>(
  run: R,
  cut: CrawlPhaseCut | undefined
): {
  status: AuditStatus;
  reason: string | undefined;
  reasonCode: AuditStatusReasonCode | undefined;
} {
  if (cut && (run.status === undefined || run.status === "completed")) {
    return {
      status: "partial",
      reason: crawlTimeoutReason(cut),
      reasonCode: "crawl_timeout",
    };
  }
  return {
    status: run.status ?? "completed",
    reason: run.reason,
    reasonCode: run.reasonCode,
  };
}

/**
 * Stamp a crawl-phase backstop cut on the live report and its scan scope (#1639):
 * `crawlPhase` on both, and the status made `partial` with code `crawl_timeout`
 * unless the run already has its own non-completed status.
 */
export function stampCrawlPhaseCut(
  report: {
    status?: AuditStatus | undefined;
    statusReason?: string | undefined;
    statusReasonCode?: AuditStatusReasonCode | undefined;
    crawlPhase?: CrawlPhaseCut | undefined;
  },
  scanScope: { crawlPhase?: CrawlPhaseCut | undefined },
  input: {
    seconds: number;
    pagesCollected: number;
    pageBudget: number;
    unfetchedPages: number;
  }
): CrawlPhaseCut {
  const phaseCut: CrawlPhaseCut = {
    seconds: input.seconds,
    pagesCollected: input.pagesCollected,
    ...(input.pageBudget > 0 ? { pageBudget: input.pageBudget } : {}),
    unfetchedPages: input.unfetchedPages,
    linkGraphComplete: false,
  };
  scanScope.crawlPhase = phaseCut;
  report.crawlPhase = phaseCut;
  const next = withCrawlPhaseCut(
    {
      status: report.status,
      reason: report.statusReason,
      reasonCode: report.statusReasonCode,
    },
    phaseCut
  );
  if (next.status !== (report.status ?? "completed")) {
    report.status = next.status;
    report.statusReason = next.reason;
    report.statusReasonCode = next.reasonCode;
  }
  return phaseCut;
}

export interface SmartMergeOverride {
  /**
   * The CARRIED half of the smart-audit union, per rule (#2343). The fresh half
   * is joined in below from this crawl's own `rule_results` rows, which this
   * function reads anyway — keeping a second copy of them alive from the rules
   * phase to here was the audit's largest retained term.
   */
  carriedRuleResults: Map<string, RuleRunResult>;
  /** Normalized URLs that returned 404/410; their fresh checks are not scored. */
  removedUrls: Set<string>;
  /**
   * This run's SITE-scope checks, per rule, as the rules produced them. Bounded
   * by the rule count, unlike the page checks. Needed because `rule_results`
   * files every site check under `page_url = ''`, so a site check that names a
   * page of its own (integrity/known-malicious-url emits one per URL) reads back
   * with no `pageUrl`: it would escape the 404/410 filter below and collapse
   * distinct scoring buckets into one. The in-memory union never lost it.
   * Absent = take the site checks from `rule_results` as read.
   */
  freshSiteChecks?: ReadonlyMap<string, CheckResult[]>;
  coverage: {
    auditedPages: number;
    knownPages: number;
    /** Findings a PREVIOUS audit observed. 0 on a first run (#1652). */
    carriedFindings: number;
    /** Findings on pages no audit has ever rendered (#1652). Optional here (a
     *  consumer contract) so an override built from an older coverage shape
     *  still type-checks; `runSmartAudits` always supplies it. */
    unrenderedFindings?: number;
    /** Re-crawled pages that still carry earlier findings (#1031). */
    pagesWithStaleCarry?: number;
    /** What became of the known pages with open findings (#1759). */
    seedVerification?: import("@squirrelscan/core-contracts/seed-verification").SeedVerification;
    /** The page set the caller asked this run to check, and how much of it was re-observed (#2079). */
    requested?: import("@squirrelscan/core-contracts/finding-coverage").RequestedPages;
    /** Per rule check: pages held with an open finding vs pages re-checked and carried (#2079). */
    findings?: import("@squirrelscan/core-contracts/finding-coverage").FindingCoverage;
  };
  carriedLastSeen: Map<string, number>;
}

/**
 * (pub#2097) passed/warnings/failed over a smart re-audit's union checks. A
 * carried item row past the first is no extra check (the engine's totals and
 * the scorer's tallies skip it too) and a clean carried page counts its passes
 * (`syntheticPassCount`), so a re-audit counts in the full audit's units.
 */
export function countUnionTotals(
  results: Iterable<{
    checks: readonly CheckResult[];
    syntheticPassCount?: number;
  }>
): { passed: number; warnings: number; failed: number } {
  const totals = { passed: 0, warnings: 0, failed: 0 };
  for (const result of results) {
    // Clean carried pages are passes the full audit counts as real checks.
    totals.passed += result.syntheticPassCount ?? 0;
    for (const c of result.checks) {
      if (isCarriedContinuation(c)) continue;
      if (c.status === "pass") totals.passed++;
      else if (c.status === "warn") totals.warnings++;
      else if (c.status === "fail") totals.failed++;
    }
  }
  return totals;
}

/**
 * Rebuild the smart-audit UNION per rule: this crawl's own checks (read back from
 * `rule_results`, minus the ones on pages that returned 404/410) followed by the
 * carried checks the merge replayed (#2343).
 *
 * This is the join that lets the rules phase stop holding its output. It is the
 * same content, in the same order, the old in-memory union had: the fresh half
 * was `ruleResultsMap`, which is what those rows were written from, and
 * `buildScoringResultsFromMerged` appended the carried half after it. What DOES
 * change is the rule ORDER — `rule_results` comes back `ORDER BY rule_id`, where
 * the union was in first-seen-rule order — so a smart-audit report's `ruleResults`
 * keys are now in the same (alphabetical) order as a non-smart one's, which is
 * the order every other reader of this function already sees.
 *
 * Rules that only carried (nothing fresh this run) are appended after the fresh
 * ones, which is where the union put them too.
 */
export function joinSmartUnion(
  fresh: Map<string, CheckResult[]>,
  smartMerge: SmartMergeOverride
): Array<[string, CheckResult[]]> {
  const { carriedRuleResults, removedUrls, freshSiteChecks } = smartMerge;
  // Checks naming a removed page are not scored; ones with no page pass.
  const notRemoved = (checks: CheckResult[]) =>
    removedUrls.size === 0
      ? checks
      : checks.filter((c) => !(c.pageUrl && removedUrls.has(c.pageUrl)));
  const out: Array<[string, CheckResult[]]> = [];
  for (const [ruleId, stored] of fresh) {
    // Page rows first, in the order they were written (crawl order), then the
    // site checks, which the rules phase wrote after every page: the order the
    // in-memory union merged them in. A stored row with no pageUrl is a site
    // check; the in-memory copy replaces it so it keeps its own pageUrl.
    const site = freshSiteChecks?.get(ruleId);
    const kept = notRemoved(
      site
        ? [...stored.filter((c) => c.pageUrl !== undefined), ...site]
        : stored
    );
    const carried = carriedRuleResults.get(ruleId)?.checks as
      | CheckResult[]
      | undefined;
    out.push([ruleId, carried?.length ? [...kept, ...carried] : kept]);
  }
  for (const [ruleId, r] of carriedRuleResults) {
    if (fresh.has(ruleId)) continue;
    // A rule with neither fresh nor carried checks still belongs in the report
    // when the union had an entry for it: its `syntheticPassCount` is what keeps
    // clean carried pages in the pass-ratio denominator. Site checks with no
    // stored rows cannot happen on the CLI path (they are written before the
    // merge), but they would belong to the fresh half, so they lead here too.
    const site = notRemoved(freshSiteChecks?.get(ruleId) ?? []);
    const carried = r.checks as CheckResult[];
    out.push([ruleId, site.length ? [...site, ...carried] : carried]);
  }
  return out;
}

function computeSitemapCoverage(
  pages: Array<{ url: string; finalUrl?: string; statusCode: number }>,
  sitemapUrls: Array<{ loc: string }>
): { orphanPages: string[]; missingPages: string[] } {
  const sitemapUrlMap = new Map<string, string>();

  for (const url of sitemapUrls) {
    try {
      const normalized = normalizeUrl(url.loc);
      if (!sitemapUrlMap.has(normalized)) {
        sitemapUrlMap.set(normalized, url.loc);
      }
    } catch {
      // Ignore invalid URLs
    }
  }

  const crawledUrls = new Set<string>();
  for (const page of pages) {
    try {
      crawledUrls.add(normalizeUrl(page.url));
    } catch {
      // Ignore invalid URLs
    }
    if (page.finalUrl && page.finalUrl !== page.url) {
      try {
        crawledUrls.add(normalizeUrl(page.finalUrl));
      } catch {
        // Ignore invalid URLs
      }
    }
  }

  const orphanPages: string[] = [];
  for (const [normalized, original] of sitemapUrlMap.entries()) {
    if (!crawledUrls.has(normalized)) {
      orphanPages.push(original);
    }
  }

  const missingPages: string[] = [];
  for (const page of pages) {
    if (page.statusCode !== 200) continue;
    const candidates = [page.url, page.finalUrl].filter(
      (candidate): candidate is string => !!candidate
    );
    let inSitemap = false;
    for (const candidate of candidates) {
      try {
        if (sitemapUrlMap.has(normalizeUrl(candidate))) {
          inSitemap = true;
          break;
        }
      } catch {
        // Ignore invalid URLs
      }
    }
    if (!inSitemap) {
      missingPages.push(page.url);
    }
  }

  return { orphanPages, missingPages };
}

/** Default page batch for the report's summary + pageAudits walk (#1913). */
export const RECONSTRUCT_PAGE_BATCH = 100;

/**
 * A crawl with more stored checks than this gets a sampled report body
 * (repo#2352): exact totals and score, capped per-rule check lists, no per-page
 * check lists. 250,000 is about 1,200 pages at the ~204 checks per page measured
 * in #1920, so a crawl that fits comfortably in memory today is unchanged.
 * `--full-report` lifts it.
 */
export const REPORT_BODY_MAX_CHECKS = 250_000;

/** Rule ids whose real checks the critical-failure penalty reads (site rules, O(1) checks). */
const PENALTY_RULE_IDS = new Set<string>([
  RULE_ID_ROBOTS_TXT,
  RULE_ID_SITEMAP_EXISTS,
]);

export interface ReconstructOptions {
  /** Build the full report body whatever its size (`--full-report`, repo#2352). */
  fullBody?: boolean;
  /** Override {@link REPORT_BODY_MAX_CHECKS} (tests). */
  fullBodyMaxChecks?: number;
  /**
   * Pages read per `getPages` batch. The audit controller passes the same batch
   * the streamed rules phases used, so one setting describes the whole
   * post-crawl pipeline's residency.
   */
  batchSize?: number;
  /**
   * Fill each page's `ruleCount` (#1260). Off by default: the per-page count is a
   * `GROUP BY` over every stored check, and only `--include-pages` reads it.
   */
  includePageRuleCounts?: boolean;
  /**
   * Plugin rule namespaces the audit ran with (#1599), so a plugin finding keeps
   * its own name, category and weight instead of the fallback meta of a rule that
   * is "not in the registry".
   */
  additionalNamespaces?: RuleNamespace[];
  /**
   * The caller rendered pages fresh, without the render cache (#2032): the report then says so.
   * The CLI never sets it; a cloud runner that bypassed its render cache does.
   */
  freshRender?: boolean;
  /**
   * The resolved Stage-0 site profile, when the run has one. It decides which display categories
   * apply, so the CLI scores a crawl the way the cloud does (#2512).
   */
  siteMetadata?: SiteMetadata;
  /**
   * Technologies the scan detected. An ecommerce platform makes Commerce applicable when there is no
   * usable site profile, the same evidence the cloud scores with (#2512).
   */
  technologies?: Iterable<{ id: string }>;
}

/**
 * Reconstruct full AuditReport from stored crawl data
 */
export function reconstructReport(
  storage: SQLiteStorage,
  crawlId: string,
  smartMerge?: SmartMergeOverride,
  options?: ReconstructOptions
): Effect.Effect<AuditReport, Error, never> {
  return Effect.gen(function* () {
    // Clamped: SQLite reads `LIMIT 0` as no limit, so a zero batch would return
    // the whole table every iteration while `offset += 0` never advanced.
    const batchSize = Math.max(1, options?.batchSize ?? RECONSTRUCT_PAGE_BATCH);
    // 1. Get crawl metadata
    const crawl = yield* storage.getCrawl(crawlId);
    if (!crawl) {
      return yield* Effect.fail(new Error(`Crawl not found: ${crawlId}`));
    }

    // `self disk --prune` reclaimed this audit's rule results (#1912). The pages
    // and the crawl row survive, so without this the walk below would assemble a
    // confident report with no findings at all — a wrong answer rather than a
    // missing one. Refused here, at the bottom of every render path, so a caller
    // that forgets the gate above still cannot produce one.
    if (crawl.retiredAt !== undefined) {
      return yield* Effect.fail(
        new Error(`Audit ${retiredAuditReason(crawl.retiredAt)}: ${crawlId}`)
      );
    }

    // 2. The crawl's pages are read in batches further down, not here (#1913).
    // A PageRecord carries the page's full html, so one `getPages(crawlId)`
    // held the whole crawl resident for the length of the report assembly —
    // a second page-count-scaled term landing on top of the rules phase's
    // peak. `getPages` orders by normalized_url ASC with or without
    // LIMIT/OFFSET, so the batched walk visits exactly the sequence the
    // resident array did: same summary entries, same page order, same report.

    // 3. Get robots.txt data
    const robotsRecord = yield* storage.getRobotsTxt(crawlId);
    const robotsTxt = robotsRecord
      ? {
          exists: robotsRecord.exists,
          url: robotsRecord.url,
          content: robotsRecord.content,
          sizeBytes: robotsRecord.sizeBytes,
          sitemaps: robotsRecord.sitemaps,
          rules: [],
          // Why the fetch produced nothing, when it did. Without this the CLI
          // report cannot tell a confirmed 404 from a probe that never got an
          // answer, and reports the second as a missing file (#1733).
          errors: robotsRecord.error ? [robotsRecord.error] : [],
        }
      : undefined;

    // 4. Get sitemap data
    const sitemapRecords = yield* storage.getSitemaps(crawlId);
    const sitemapUrlsMap = new Map<
      string,
      Array<{
        loc: string;
        lastmod?: string;
        changefreq?: string;
        priority?: number;
      }>
    >();
    for (const sitemap of sitemapRecords) {
      const urls = yield* storage
        .getSitemapUrls(crawlId, sitemap.url)
        .pipe(Effect.catchAll(() => Effect.succeed([])));
      sitemapUrlsMap.set(
        sitemap.url,
        urls.map((u) => ({
          loc: u.loc,
          lastmod: u.lastmod,
          changefreq: u.changefreq,
          priority: u.priority,
        }))
      );
    }
    // A truncated walk with zero results still needs a sitemap section: it is
    // the only place the report can say the check did not complete, and
    // `undefined` reads downstream as "no data" rather than "not finished".
    const sitemapWalkTruncated =
      crawl.stats?.sitemapDiscoveryTruncated ?? false;
    const sitemaps: SitemapDiscovery | undefined =
      sitemapRecords.length > 0 || sitemapWalkTruncated
        ? {
            discovered: sitemapRecords.map((s) => ({
              url: s.url,
              type: s.type,
              urls: sitemapUrlsMap.get(s.url) ?? [],
              childSitemaps: s.childSitemaps,
              errors: s.errors,
              urlCount: s.urlCount,
            })),
            sources: {
              robotsTxt: robotsRecord?.sitemaps ?? [],
              commonLocations: [],
            },
            totalUrls: sitemapRecords.reduce((sum, s) => sum + s.urlCount, 0),
            orphanPages: [],
            missingPages: [],
            failed: [], // Not persisted to storage
            truncated: sitemapWalkTruncated,
          }
        : undefined;

    // Sitemap coverage needs one scalar triple per page, which the batched page
    // walk below collects; computed once it has them (pure, so moving it past
    // the walk changes nothing but when it runs).

    const resourceSizeRecords = yield* storage
      .getResourceSizes(crawlId)
      .pipe(Effect.catchAll(() => Effect.succeed([])));
    const sitemapUrlStatusEntries = yield* storage
      .getSitemapUrlStatuses(crawlId)
      .pipe(Effect.catchAll(() => Effect.succeed([])));

    // 6. Rule results, both groupings, from ONE read (#1920). The two readers
    // this replaces differed only in their ORDER BY and each built its own
    // CheckResult per row, so a crawl's checks were materialized twice: 203,687
    // rows at 1,000 pages, 204 per page. `getRuleResultsGrouped` shares one
    // object between the two maps and preserves both orders exactly.
    //
    // A crawl past REPORT_BODY_MAX_CHECKS rows takes the sampled path instead
    // (repo#2352): the rows are folded one rule at a time further down and the
    // grouped maps stay empty, so the crawl's checks are never all resident.
    const totalRuleRows = yield* storage.countRuleResults(crawlId);
    const sampled =
      smartMerge === undefined &&
      options?.fullBody !== true &&
      totalRuleRows > (options?.fullBodyMaxChecks ?? REPORT_BODY_MAX_CHECKS);
    const { byPage: ruleResultsByPage, byRuleId: ruleResultsByRuleId } = sampled
      ? {
          byPage: new Map<string, CheckResult[]>(),
          byRuleId: new Map<string, CheckResult[]>(),
        }
      : yield* storage.getRuleResultsGrouped(crawlId);

    // 6b. Query-string variants of a page (#858): a crawled page that declares another crawled
    // page of the same path as its canonical is counted with it. Report time only; every page
    // keeps its own checks, so the tallies and the score do not move. Fresh crawls only: a smart
    // audit's union counts carried pages this fold cannot see.
    let variantOf = new Map<string, string>();
    if (!smartMerge) {
      const canonicalRows: Array<{ url: string; canonical: string | null }> =
        [];
      let after: string | undefined;
      for (;;) {
        const rows = yield* storage
          .getPageFeaturesPage(crawlId, { after, limit: batchSize })
          .pipe(Effect.catchAll(() => Effect.succeed([] as PageFeatureRow[])));
        if (rows.length === 0) break;
        for (const row of rows)
          canonicalRows.push({
            url: row.normalizedUrl,
            canonical: row.canonical,
          });
        after = rows[rows.length - 1]!.normalizedUrl;
        if (rows.length < batchSize) break;
      }
      variantOf = canonicalVariantMap(canonicalRows);
      // The two lookups share their check objects, so one pass over either folds both.
      if (variantOf.size > 0)
        foldChecksToCanonical(
          Array.from(ruleResultsByRuleId.values()).flat(),
          variantOf
        );
    }
    const variantsOfCanonical = new Map<string, string[]>();
    for (const [variant, canonical] of variantOf) {
      const list = variantsOfCanonical.get(canonical);
      if (list) list.push(variant);
      else variantsOfCanonical.set(canonical, [variant]);
    }
    // 7. Load rule registry to get metadata
    // Stored results can include explicitly enabled opt-in rules. Reconstruction
    // needs their metadata even though a default audit does not select them.
    const ruleRegistry = loadAllRules({
      includeOptIn: true,
      additionalNamespaces: options?.additionalNamespaces,
    });

    // Rule metadata for a rule id, from the registry, or a fallback for a rule
    // that is no longer in it. Shared by the full and the sampled path.
    const ruleResultFor = (
      ruleId: string,
      checks: CheckResult[]
    ): ReportRuleResult => {
      const rule = ruleRegistry.get(ruleId);
      // `crawl/asset-fetch-degraded` is the engine's own diagnostic note, never a registry rule;
      // a `--max-duration` run that cuts the resource checks stores it (#1271).
      if (!rule && ruleId !== "crawl/asset-fetch-degraded") {
        console.warn(`Rule not found in registry: ${ruleId}`);
      }
      return rule
        ? {
            meta: {
              id: rule.meta.id,
              name: rule.meta.name,
              description: rule.meta.description,
              solution: rule.meta.solution,
              category: rule.meta.category,
              subcategory: rule.meta.subcategory,
              ...(rule.meta.wcag ? { wcag: rule.meta.wcag } : {}),
              scope: rule.meta.scope,
              severity: rule.meta.severity,
              weight: rule.meta.weight,
              ...(rule.meta.findingScope !== undefined
                ? { findingScope: rule.meta.findingScope }
                : {}),
            },
            checks,
          }
        : {
            // Rule not in registry (possibly deleted) - use fallback metadata
            meta: {
              id: ruleId,
              name: ruleId,
              description: "",
              category: OTHER_CATEGORY,
              scope: "page",
              severity: "warning",
              weight: 1,
            },
            checks,
          };
    };

    // The sampled path (repo#2352): one rule's checks at a time. Exact totals and
    // score come from the folded tallies and a raw status count; what stays
    // resident is each rule's folded sample, bounded per rule.
    const sampledRuleResults: Record<string, ReportRuleResult> = {};
    const sampledTallies = new Map<string, RuleTally>();
    const sampledPenaltyResults = new Map<string, RuleRunResult>();
    const sampledIgnoredChecks = new Map<string, CheckResult[]>();
    const sampledSiteChecks: CheckResult[] = [];
    const sampledCounts = { passed: 0, warnings: 0, failed: 0 };
    let sampledKept = 0;
    let sampledRulesFolded = 0;
    if (sampled) {
      yield* storage.forEachRuleResultGroup(crawlId, (ruleId, checks) => {
        // Query-string variants are folded into their canonical page per rule,
        // the same fold the full path runs over every rule at once.
        if (variantOf.size > 0) foldChecksToCanonical(checks, variantOf);
        for (const check of checks) {
          if (!check.pageUrl) sampledSiteChecks.push(check);
          if (check.status === "pass") sampledCounts.passed++;
          else if (check.status === "warn") sampledCounts.warnings++;
          else if (check.status === "fail") sampledCounts.failed++;
        }
        const full = ruleResultFor(ruleId, checks);
        foldRuleResultIntoTallies(sampledTallies, ruleId, {
          meta: full.meta as RuleRunResult["meta"],
          checks,
        });
        if (PENALTY_RULE_IDS.has(ruleId)) {
          sampledPenaltyResults.set(ruleId, {
            meta: full.meta as RuleRunResult["meta"],
            checks,
          });
        }
        const ignoredChecks = checks.filter(
          (c) => c.details && "ignored" in c.details
        );
        if (ignoredChecks.length > 0) {
          sampledIgnoredChecks.set(ruleId, ignoredChecks);
        }
        // Lossless per issue class: fold folds repeats of one (name, status)
        // into one entry with its page count, and stamps the cut.
        const kept =
          checks.length > REPORT_LIMITS.maxChecksPerRule
            ? capChecksForPublish(checks, REPORT_LIMITS.maxChecksPerRule)
            : checks;
        if (kept.length < checks.length) sampledRulesFolded++;
        sampledKept += kept.length;
        full.checks = kept;
        sampledRuleResults[ruleId] = full;
      });
    }
    let variantPages = 0;
    // Rules that reported on each page, for `--include-pages` (#1260). A failed read
    // leaves the counts at 0 rather than failing the report.
    const ruleCountsByPage = options?.includePageRuleCounts
      ? yield* storage
          .getRuleCountsByPage(crawlId)
          .pipe(
            Effect.catchAll(() => Effect.succeed(new Map<string, number>()))
          )
      : new Map<string, number>();

    // URLs the crawl requested but stored no page for, for `--include-pages` (#1396). A failed read leaves them out.
    const unstoredRead = options?.includePageRuleCounts
      ? yield* storage
          .getUnstoredFrontierEntries(crawlId, JSON_REPORT_PAGES.maxEntries)
          .pipe(
            Effect.catchAll(() => Effect.succeed({ entries: [], total: 0 }))
          )
      : null;

    // URLs recorded as redirects, not pages (#1762), for `--include-pages`: they are out of `pages`, so the list
    // keeps where each one went. Capped like the pages list, with the real count.
    const redirectRows: RedirectRow[] = [];
    let redirectsTotal = 0;

    // 8. Build PageAudit[] from page records with parsed data and rule results
    const pages: PageAudit[] = [];
    const summary: AuditReport["summary"] = {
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

    // Scalars the sections after this walk need, so nothing has to keep a
    // PageRecord alive past the batch it arrived in: three fields for sitemap
    // coverage, the status for the audit-validity verdict + rate-limit count.
    const coverageInputs: Array<{
      url: string;
      finalUrl?: string;
      statusCode: number;
    }> = [];
    const pageStatuses: Array<{ status: number }> = [];
    // #2032: on a `no-cache` crawl, pages whose response still looked cached.
    const noCacheCrawl = crawl.config.noCache === true;
    const staleCachePages: StaleCachePage[] = [];

    // #2343: every scalar this walk wants off a parsed page was already computed
    // while the DOM was live, and now lands in `page_features`, so the second
    // full parse per page is gone.
    //
    // `getPageFeaturesPage` is keyset-ordered by normalized_url ASC and
    // `getPages` orders the same way, so the two walks advance together and the
    // buffer never holds more than one read's worth. They are NOT the same set:
    // a page outside the rule universe (a WAF interstitial, a non-HTML body) has
    // no features row, and neither does any page stored before schema v30 — so
    // this is a lookup with a fallback, not a zip. A miss re-parses exactly as
    // before, which is also what makes an ordering disagreement between SQLite's
    // BINARY collation and JS string `<` (possible only outside the BMP) cost
    // nothing but the parse it was avoiding.
    const featureBuf = new Map<string, PageFeatureRow>();
    let featureCursor: string | undefined;
    let featuresExhausted = false;
    // #2307: the page structure block, folded one page at a time from the stored scalars.
    const structureBuilder = createStructureBuilder();
    // A failed features read leaves pages with no scalars to fold in. The block would then count
    // only the pages read before the failure, so it is left out rather than printed short.
    const featureRead = { failed: false };

    for (let offset = 0; ; offset += batchSize) {
      // Fails rather than degrading: the whole-crawl read this replaced
      // propagated its StorageError too, and ending a BATCHED walk early would
      // publish a confident report over a truncated page set instead.
      //
      // Without bodies (#2343): the stored scalars below are what the walk
      // reads, and a body is fetched only for a page that has none. Reading
      // every body regardless made this walk the audit's memory peak.
      const batch = yield* storage.getPagesWithoutBodies(crawlId, {
        limit: batchSize,
        offset,
      });
      if (batch.length === 0) break;

      for (const page of batch) {
        // A redirecting URL is a redirect, not a page (#1762): not in pages[], not in the totals.
        if (isRedirectSourcePage(page)) {
          if (options?.includePageRuleCounts) {
            redirectsTotal++;
            if (redirectRows.length < JSON_REPORT_PAGES.maxEntries) {
              redirectRows.push({
                url: page.normalizedUrl,
                finalUrl: page.finalUrl ?? page.normalizedUrl,
                status: page.status,
                hops: Math.max(1, (page.redirectChain?.hops.length ?? 2) - 1),
              });
            }
          }
          continue;
        }
        // Advance the features walk to (at least) this page. Degrades to "no
        // row" rather than failing the report: the fallback parse produces the
        // same answer, just slower.
        while (
          !featuresExhausted &&
          (featureCursor === undefined || featureCursor < page.normalizedUrl)
        ) {
          const rows = yield* storage
            .getPageFeaturesPage(crawlId, {
              after: featureCursor,
              limit: batchSize,
            })
            .pipe(
              Effect.catchAll(() =>
                Effect.sync(() => {
                  featureRead.failed = true;
                  return [] as PageFeatureRow[];
                })
              )
            );
          if (rows.length === 0) {
            featuresExhausted = true;
            break;
          }
          for (const row of rows) featureBuf.set(row.normalizedUrl, row);
          featureCursor = rows[rows.length - 1]!.normalizedUrl;
          if (rows.length < batchSize) featuresExhausted = true;
        }
        const features = featureBuf.get(page.normalizedUrl) ?? null;
        // Consume it: every features row's URL is a stored page's URL, so the
        // buffer drains in step with the page walk instead of accumulating.
        if (features) featureBuf.delete(page.normalizedUrl);
        // Pages that answered with a document. A 404 page carries the site's chrome too, and
        // counting it would say the site has more header links than it has pages.
        const isVariant = variantOf.has(page.normalizedUrl);
        if (page.status >= 200 && page.status < 300 && !isVariant) {
          structureBuilder.add(features?.reportScalars?.structure);
        }

        coverageInputs.push({
          url: page.normalizedUrl,
          finalUrl: page.finalUrl,
          statusCode: page.status,
        });
        pageStatuses.push({ status: page.status });
        if (noCacheCrawl) {
          const signal = staleCacheSignal(page.headers);
          if (signal) staleCachePages.push({ url: page.normalizedUrl, signal });
        }
        // A variant is not a page of its own in the report (#858): it is counted with its canonical.
        if (isVariant) {
          variantPages += 1;
          continue;
        }
        // The stored scalars, or — only when this page has none — the parse they
        // replaced (#2343). `reportScalars` is null on a row written before
        // schema v30, so an audit stored by an older binary still reports the
        // same way, at the same cost.
        const scalars = features?.reportScalars ?? null;
        const withBody = scalars
          ? null
          : yield* storage.getPage(crawlId, page.normalizedUrl);
        const parsed =
          withBody !== null && hasAuditableHtmlBody(withBody)
            ? parsePageRecord(withBody)
            : null;
        const summarySignal = scalars
          ? {
              title: features?.title ?? null,
              description: features?.description ?? null,
              ogTitle: scalars.ogTitle,
              ogImage: scalars.ogImage,
              twitterCard: scalars.twitterCard,
              schemaTypeCount: features?.schemaTypes.length ?? 0,
              h1Count: scalars.h1Count,
              thinContent: scalars.thinContent,
            }
          : parsed
            ? {
                title: parsed.meta.title,
                description: parsed.meta.description,
                ogTitle: parsed.og.title,
                ogImage: parsed.og.image,
                twitterCard: parsed.twitter.card,
                schemaTypeCount: parsed.schema.types.length,
                h1Count: parsed.h1.count,
                thinContent: parsed.content.isThinContent,
              }
            : null;

        // Image appearances still drive `summary.missingAltText`, which IS
        // emitted. The per-page LINK query that used to sit here, and the
        // whole-crawl `getLinks` that fed it, are gone with `PageAudit.links`
        // (#1938): two queries per page and their arrays, for a field no
        // consumer read.
        const pageImageAppearances = yield* storage.getImageAppearancesForPage(
          crawlId,
          page.normalizedUrl
        );

        // Get rule results for this page
        const pageChecks = [
          ...(ruleResultsByPage.get(page.normalizedUrl) ?? []),
          ...(variantsOfCanonical.get(page.normalizedUrl) ?? []).flatMap(
            (v) => ruleResultsByPage.get(v) ?? []
          ),
        ];

        // Build summary data
        if (summarySignal) {
          if (!summarySignal.title)
            summary.missingTitles.push(page.normalizedUrl);
          if (!summarySignal.description)
            summary.missingDescriptions.push(page.normalizedUrl);
          if (!summarySignal.ogTitle && !summarySignal.ogImage)
            summary.missingOgTags.push(page.normalizedUrl);
          if (!summarySignal.twitterCard)
            summary.missingTwitterCards.push(page.normalizedUrl);
          if (!summarySignal.schemaTypeCount)
            summary.missingSchemas.push(page.normalizedUrl);
          if (summarySignal.h1Count > 1)
            summary.multipleH1s.push(page.normalizedUrl);
          if (summarySignal.thinContent)
            summary.thinContentPages.push(page.normalizedUrl);
        }

        // Check missing alt text. alt="" is the correct markup for a decorative
        // image (HTML spec, WCAG H67), so only an absent attribute counts (#143).
        for (const imgAppearance of pageImageAppearances) {
          if (imgAppearance.alt === undefined || imgAppearance.alt === null) {
            summary.missingAltText.push({
              page: page.normalizedUrl,
              image: imgAppearance.src,
            });
          }
        }

        // `meta` and `og` are the only DOM-derived fields still kept: publish
        // reads them off the home page to seed the website record's title and
        // description (`pickHomepageSummary`). Everything else the parse
        // produced had no reader and is no longer carried (#1938).
        //
        // From the stored scalars when there are any (#2343) — those came out of
        // SQLite, so they are already standalone strings and there is nothing to
        // detach from. The parse branch still detaches: each of those strings is
        // a SLICE of this page's html, and in JSC a retained slice pins the whole
        // buffer it was cut from (#240). The batch is dropped a few lines later,
        // so an attached title would hold its page's megabyte. Measured on ~1 MB
        // pages: 77.5 MB retained across 80 pages attached, 2.1 MB detached.
        const kept = scalars
          ? {
              meta: {
                title: features?.title ?? null,
                description: features?.description ?? null,
                canonical: features?.canonical ?? null,
                robots: scalars.metaRobots,
              },
              og: {
                title: scalars.ogTitle,
                description: scalars.ogDescription,
                url: scalars.ogUrl,
                type: scalars.ogType,
                image: scalars.ogImage,
                siteName: scalars.ogSiteName,
              },
            }
          : parsed
            ? detachFromPage(
                { meta: parsed.meta, og: parsed.og },
                "report-page"
              )
            : null;

        const pageAudit: PageAudit = {
          url: page.url,
          finalUrl: page.finalUrl,
          statusCode: page.status,
          meta: kept?.meta ?? {
            title: null,
            description: null,
            canonical: null,
            robots: null,
          },
          og: kept?.og ?? {
            title: null,
            description: null,
            url: null,
            type: null,
            image: null,
            siteName: null,
          },
          checks: pageChecks,
          ...(options?.includePageRuleCounts
            ? { ruleCount: ruleCountsByPage.get(page.normalizedUrl) ?? 0 }
            : {}),
          redirectChain: page.redirectChain,
          fetcherId: page.fetcherId,
          fallbackReason: page.fallbackReason,
        };

        pages.push(pageAudit);
      }

      if (batch.length < batchSize) break;
    }

    const structure = featureRead.failed ? undefined : structureBuilder.build();

    if (sitemaps) {
      const coverage = computeSitemapCoverage(
        coverageInputs,
        sitemaps.discovered.flatMap((s: SitemapData) => s.urls)
      );
      sitemaps.orphanPages = coverage.orphanPages;
      sitemaps.missingPages = coverage.missingPages;
    }

    // Re-read the stamp AFTER every page and rule-result read. The check above
    // happens once, outside any read transaction, so a `self disk --prune` in
    // another process can commit between it and the reads below — and this
    // function would then combine pre-retirement metadata with data that is
    // already gone and return a confident empty report, which is the exact
    // outcome the first check exists to prevent.
    const stillThere = yield* storage.getCrawl(crawlId);
    if (stillThere?.retiredAt !== undefined) {
      return yield* Effect.fail(
        new Error(
          `Audit ${retiredAuditReason(stillThere.retiredAt)}: ${crawlId}`
        )
      );
    }

    // 9. Calculate totals from rule results
    let passed = sampledCounts.passed;
    let warnings = sampledCounts.warnings;
    let failed = sampledCounts.failed;
    if (!sampled) {
      const allChecks: CheckResult[] = Array.from(
        ruleResultsByPage.values()
      ).flat();
      const scorableChecks = allChecks.filter(
        (c) => c.status !== "skipped" && c.status !== "info"
      );
      passed = scorableChecks.filter((c) => c.status === "pass").length;
      warnings = scorableChecks.filter((c) => c.status === "warn").length;
      failed = scorableChecks.filter((c) => c.status === "fail").length;
    }

    // 11. Get site-level checks (page_url = '' convention)
    const siteChecks = sampled
      ? sampledSiteChecks
      : (ruleResultsByPage.get("") ?? []);

    // 12. Build ruleResults with metadata from registry.
    //
    // Smart audits (#110): when a merge override is supplied, source the rule
    // results from the UNION map (fresh + carried) instead of this crawl's
    // subset. Carried-clean passes keep the score honest but are a scoring-only
    // count now (syntheticPassCount, #918) — never in `checks` — so there are no
    // synthetic "pass" rows to drop here.
    const ruleResults: Record<string, ReportRuleResult> = sampled
      ? sampledRuleResults
      : {};
    const ruleResultsMap = new Map<string, ReportRuleResult>();
    // Scoring needs `syntheticPassCount`, which `ReportRuleResult` has no room
    // for; only the smart path populates it.
    const scoringResults = new Map<string, RuleRunResult>();
    const ruleSource: Iterable<[string, CheckResult[]]> = smartMerge
      ? joinSmartUnion(ruleResultsByRuleId, smartMerge)
      : ruleResultsByRuleId;

    for (const [ruleId, checks] of ruleSource) {
      // Tag carried findings for provenance surfacing.
      if (smartMerge) {
        for (const check of checks) {
          tagCarriedCheck(
            check.pageUrl ?? "",
            ruleId,
            check,
            smartMerge.carriedLastSeen
          );
        }
      }
      const rule = ruleRegistry.get(ruleId);
      const result = ruleResultFor(ruleId, checks);

      ruleResults[ruleId] = result;
      ruleResultsMap.set(ruleId, result);
      if (smartMerge) {
        // Meta from the union (or the registry), NOT from `result.meta` — the
        // report's meta is the trimmed display copy, and scoring reads the real
        // rule meta. A rule in neither is one the old union had no entry for
        // either, so it is skipped rather than scored on a fabricated meta.
        const carried = smartMerge.carriedRuleResults.get(ruleId);
        const scoringMeta = carried?.meta ?? rule?.meta;
        if (scoringMeta) {
          scoringResults.set(ruleId, {
            meta: scoringMeta,
            checks,
            ...(carried?.syntheticPassCount !== undefined
              ? { syntheticPassCount: carried.syntheticPassCount }
              : {}),
          });
        }
      }
    }

    // What the config's `[[ignore]]` entries waived (#1262), from the checks the
    // engine changed and the entries as this audit ran them.
    const ignored = summarizeIgnored(
      sampled
        ? sampledIgnoredChecks
        : [...ruleResultsMap].map(
            ([id, result]) => [id, result.checks] as [string, CheckResult[]]
          ),
      crawl.scanScope?.ignore
    );

    // 13. Calculate health score.
    // Smart audits: score over the UNION (this run's checks minus removed pages,
    // plus carried fails, plus the synthetic-pass counts for clean carried pages)
    // so a partial re-audit does not inflate. `scoringResults` is the same rule
    // set and the same checks as `ruleResultsMap`; it exists only because the
    // synthetic-pass count has nowhere to live on a `ReportRuleResult`.
    // The category applicability inputs (site profile, technologies, crawled URLs) go to every path,
    // so the CLI and the cloud decide Commerce from the same evidence (#2512).
    // Options win; a later `squirrel report` has none, so it reads what the audit stored.
    const stored = crawl.stats?.commerceInputs;
    // Only pages that answered with a document: a stored 404 /cart is not a cart (#2512).
    const commerce = {
      technologies:
        options?.technologies ?? stored?.technologyIds.map((id) => ({ id })),
      urls: coverageInputs
        .filter((c) => c.statusCode >= 200 && c.statusCode < 300)
        .map((c) => c.url),
    };
    const siteMetadata = options?.siteMetadata ?? stored?.siteMetadata;
    const healthScore = smartMerge
      ? calculateHealthScore({
          results: scoringResults,
          siteMetadata,
          commerce,
        })
      : sampled
        ? calculateHealthScoreFromTallies(
            sampledTallies,
            sampledPenaltyResults,
            siteMetadata,
            commerce
          )
        : calculateHealthScore({
            results: ruleResultsMap,
            siteMetadata,
            commerce,
          });

    const resourceSizes = {
      css: resourceSizeRecords
        .filter((record) => record.type === "css")
        .map((record) => ({
          url: record.url,
          status: record.status,
          error: record.error,
          contentType: record.contentType,
          sizeBytes: record.sizeBytes,
          sourcePages: record.sourcePages,
        })),
      images: resourceSizeRecords
        .filter((record) => record.type === "image")
        .map((record) => ({
          url: record.url,
          status: record.status,
          error: record.error,
          contentType: record.contentType,
          sizeBytes: record.sizeBytes,
          sourcePages: record.sourcePages,
        })),
    };

    // Smart audits: recompute passed/warnings/failed over the UNION rule checks
    // (carried fails included; synthetic clean-carried passes excluded above),
    // and surface totalPages = all known non-removed pages + coverage.
    let unionPassed = passed;
    let unionWarnings = warnings;
    let unionFailed = failed;
    if (smartMerge) {
      ({
        passed: unionPassed,
        warnings: unionWarnings,
        failed: unionFailed,
      } = countUnionTotals(scoringResults.values()));
    }

    // Aggregate cache stats (#108) — pages (crawl.stats) + sub-resources.
    // Absent on a cold run (no reuse), so the panel/line only shows when there
    // is something to report.
    const cacheStats =
      buildCacheStats(crawl.stats, resourceSizeRecords) ?? undefined;
    const cacheFreshness =
      buildCacheFreshness(
        { noCache: noCacheCrawl, freshRender: options?.freshRender === true },
        staleCachePages
      ) ?? undefined;

    // Audit validity (#489): a down/403/0-page crawl must not publish "A/100%".
    // Shared with the cloud/live report builder (generateReportFromStorage) so
    // both paths detect a failed/blocked audit identically. #792: the crawl's
    // blocked-fetch count classifies a walled root page (0 stored pages) as
    // `blocked` rather than a generic empty crawl.
    // #1829: a rate-limited fetch stores no page, so crawl stats carry the
    // count; a stored 429/430 page adds to it.
    const rateLimitedCount =
      (crawl.stats?.pagesRateLimited ?? 0) +
      pageStatuses.filter((p) => isRateLimitStatus(p.status)).length;
    const runStatus = deriveCrawlRunStatus(crawl, pageStatuses);

    // Smart re-audits reflect carried prior state, so keep "completed" when
    // some known pages were not re-crawled this run — knownPages > auditedPages
    // ⇒ carried pages exist (any carried findings live on them). A first run
    // with nothing carried falls back to this run's outcomes (#510).
    // #1829: a rate-limit partial is NOT the carried-page case this override
    // exists for. Carried pages mean "we already know about these"; rate-limited
    // pages mean "we could not check these THIS run", which is exactly what the
    // reader needs to see. Letting the smart-audit override swallow it would
    // hide the coverage loss on every re-audit.
    const baseAuditStatus =
      smartMerge &&
      smartMerge.coverage.knownPages > smartMerge.coverage.auditedPages &&
      rateLimitedCount === 0 &&
      (crawl.stats?.pagesUndecodable ?? 0) === 0 &&
      // A blocked seed is never a carried-page case: nothing was re-checked.
      !crawl.stats?.wafBlocked?.seed
        ? {
            status: "completed" as const,
            reason: undefined,
            reasonCode: undefined,
          }
        : runStatus;

    // #1271: the audit's own `--max-duration` cut, restored from the stored scope.
    const durationCut = crawl.scanScope?.maxDuration;
    const phaseCut = crawl.scanScope?.crawlPhase;
    const auditStatus = withCrawlPhaseCut(
      withMaxDurationCut(baseAuditStatus, durationCut),
      phaseCut
    );

    // No real audit ⇒ null score (N/A), not 0. Parity with the cloud/live
    // builder (generateReportFromStorage) + the API's failed-report persist (#586).
    // `partial` keeps its score (#1829): the pages that WERE audited were graded
    // normally, and only the coverage is incomplete.
    const reportHealthScore = isScoreless(auditStatus.status)
      ? withoutUnobservedScores(healthScore)
      : healthScore;

    // 14. Build final report
    // #512: pages recovered via a non-browser fallback after a render block.
    const renderBlockRecovered = pages.filter(
      (p) => p.fallbackReason === "render-block"
    ).length;

    // repo#3094: the `render` block the audit saved in the scan scope, exactly. Only a crawl stored
    // before it was saved has none; for that one the block is guessed from each stored page's fetcher,
    // so its mode and counts are approximate and the fallback reason is absent.
    const { render: savedRender, ...reportScanScope } = crawl.scanScope ?? {};
    const render = savedRender ?? storedPagesRender(pages);

    const requestedUrl = requestedDeepUrl(crawl);
    const report: AuditReport = {
      crawlId,
      baseUrl: crawl.baseUrl,
      ...(requestedUrl ? { requestedUrl } : {}),
      timestamp: new Date(crawl.startedAt).toISOString(),
      totalPages: smartMerge ? smartMerge.coverage.knownPages : pages.length,
      passed: unionPassed,
      warnings: unionWarnings,
      failed: unionFailed,
      siteChecks,
      pages,
      summary,
      robotsTxt,
      sitemaps,
      healthScore: reportHealthScore,
      ruleResults,
      resourceSizes,
      sitemapUrlStatuses: sitemapUrlStatusEntries,
      // Only stamp when not a normal completed run; absent ⇒ completed (#489).
      ...(auditStatus.status !== "completed"
        ? {
            status: auditStatus.status,
            statusReason: auditStatus.reason,
            statusReasonCode: auditStatus.reasonCode,
          }
        : {}),
      ...(unstoredRead && unstoredRead.total > 0
        ? {
            unstoredPages: unstoredRead.entries.map(unstoredPageRow),
            unstoredPagesTotal: unstoredRead.total,
          }
        : {}),
      ...(redirectsTotal > 0
        ? { redirects: redirectRows, redirectsTotal }
        : {}),
      // #1829: coverage lost to throttling, in a form renderers can count
      // rather than parse out of the reason prose.
      ...(rateLimitedCount > 0
        ? {
            rateLimited: {
              pages: rateLimitedCount,
              hosts: rateLimitedHosts(crawl.baseUrl, rateLimitedCount),
            },
          }
        : {}),
      // Pages a WAF or bot manager answered with a challenge or block page
      // (#1253): never scored, and the report says how many and who.
      ...(crawl.stats?.wafBlocked && crawl.stats.wafBlocked.total > 0
        ? { wafBlocked: crawl.stats.wafBlocked }
        : {}),
      // The seed host was challenged and the audit ran on its www/apex twin (#2257).
      ...(crawl.stats?.seedTwin ? { seedTwin: crawl.stats.seedTwin } : {}),
      // Refusal-shaped pages with no provider marker (#1258): audited, but flagged.
      ...(crawl.stats?.wafSuspect && crawl.stats.wafSuspect.total > 0
        ? { wafSuspect: crawl.stats.wafSuspect }
        : {}),
      // Root fetches the site refused, surfaced so a blocked report says
      // "refused" instead of leaving the reader to infer it.
      ...(crawl.stats?.refusedFetches?.length
        ? { refusedFetches: crawl.stats.refusedFetches }
        : {}),
      // Pages whose body could not be decoded, named so the partial reason is actionable (repo#2557).
      ...(crawl.stats?.undecodableFetches?.length
        ? { undecodableFetches: crawl.stats.undecodableFetches }
        : {}),
      ...(smartMerge ? { coverage: smartMerge.coverage } : {}),
      // The original audit stamps this after reconstruction and persists it on
      // the crawl (#1050). A later database report restores that exact scope;
      // old crawl rows have no stamp and deliberately gain no inferred one.
      ...(crawl.scanScope
        ? { scanScope: reportScanScope as typeof crawl.scanScope }
        : {}),
      ...(durationCut ? { maxDuration: durationCut } : {}),
      ...(phaseCut ? { crawlPhase: phaseCut } : {}),
      ...(ignored ? { ignored } : {}),
      // The rule-filter marker (repo#1082), persisted with the scan scope.
      ...(crawl.scanScope?.partialAudit
        ? { partialAudit: crawl.scanScope.partialAudit }
        : {}),
      // The start URL's followed redirect (#1281), persisted with the scan scope.
      ...(crawl.scanScope?.startRedirect
        ? {
            originalUrl: crawl.scanScope.startRedirect.originalUrl,
            redirectChain: crawl.scanScope.startRedirect.redirectChain,
          }
        : {}),
      ...(structure ? { structure } : {}),
      ...(variantPages > 0
        ? {
            canonicalVariants: variantPages,
            canonicalVariantPages: [...variantOf]
              .slice(0, 100)
              .map(([page, canonical]) => ({ page, canonical })),
          }
        : {}),
      // Stamped on the crawl by the rules phase (repo#3397); absent before it.
      ...(crawl.javascript ? { javascript: crawl.javascript } : {}),
      ...(cacheStats ? { cacheStats } : {}),
      // What the sampled body left out, stated rather than silently absent.
      ...(sampled
        ? {
            reportBody: {
              mode: "sampled" as const,
              totalChecks: totalRuleRows,
              keptChecks: sampledKept,
              rulesFolded: sampledRulesFolded,
              pageChecksOmitted: true,
              reason: `${totalRuleRows} stored checks is over the ${options?.fullBodyMaxChecks ?? REPORT_BODY_MAX_CHECKS} a local report holds in full. Score, totals and per-rule issue classes are exact; per-page check lists are left out and a rule with more than ${REPORT_LIMITS.maxChecksPerRule} checks keeps one folded entry per issue class. Run with --full-report for the whole body.`,
            },
          }
        : {}),
      ...(cacheFreshness ? { cacheFreshness } : {}),
      ...(renderBlockRecovered > 0
        ? { fetchFallbacks: { recovered: renderBlockRecovered } }
        : {}),
      ...(render ? { render } : {}),
    };

    return report;
  });
}
