// SQLite storage implementation for the crawler
// Best for medium to large sites (1000+ pages)
// Uses bun:sqlite for native SQLite bindings

import type { CheckResult } from "@squirrelscan/core-contracts";
import type { Database } from "bun:sqlite";

import {
  FRONTIER_STATUS_TRANSITIONS,
  RATE_LIMITED_FRONTIER_REASON_PREFIX,
  isCacheHitReason,
  parseUnverifiedReason,
} from "@squirrelscan/core-contracts";
import {
  packComponentOccurrences,
  unpackComponentOccurrences,
} from "@squirrelscan/core-contracts/component-evidence";
import { urlHostKey } from "@squirrelscan/utils/url";
import { Effect } from "effect";
import { createHash, randomUUID } from "node:crypto";

import type {
  CrawlStorage,
  CrawlMetadata,
  CrawlStats,
  PageRecord,
  FrontierRecord,
  FrontierStatus,
  LinkRecord,
  LinkAppearanceRecord,
  ImageRecord,
  ImageAppearanceRecord,
  LlmsTxtRecord,
  MarkdownProbeRecord,
  RobotsTxtRecord,
  WellKnownProbeRecord,
  AgentAccessRecord,
  RslRecord,
  SitemapRecord,
  SitemapUrlRecord,
  ResourceSizeRecord,
  CachedResourceRecord,
  SitemapUrlStatusRecord,
  PaginationOptions,
  ResponseHeaders,
  SecurityHeaders,
  PublishedReportRecord,
  PageFindingRecord,
  SitePageRecord,
  CompactFindingsOptions,
  PageFeatureRow,
  PageReportScalars,
  HreflangAlternate,
  NavLinkSet,
  PageLinkRow,
  PageFeatureDuplicateField,
  DuplicateGroup,
  TemplateCluster,
} from "./types";

import {
  isCrawlAbandoned,
  isLeaseLive,
  REAL_LEASE_ENV,
  type LeaseCrawlRow,
  type LeaseEnv,
} from "./crawl-liveness";
import {
  CRAWL_STATUS_GUARD_SQL,
  crawlStatusAllowedFrom,
} from "./crawl-status-write";
import { restrictToOwner } from "./file-mode";
import { enableWal, openSqlite } from "./sqlite-open";
import {
  ABANDONED_IDLE_MS,
  INTERRUPTED_REPORT_IDLE_MS,
  INTERRUPTED_REPORT_LEGACY_IDLE_MS,
  ABANDONED_RESUMABLE_IDLE_MS,
  StorageError,
} from "./types";

/** A body that is an HTML document, not a script. */
function looksLikeHtml(body: string): boolean {
  const head = body.slice(0, 256).trimStart().toLowerCase();
  return (
    head.startsWith("<!doctype html") ||
    head.startsWith("<html") ||
    head.startsWith("<head") ||
    head.startsWith("<body")
  );
}

/** One fetched script handed to {@link SQLiteStorage.storeCrawlScripts}. */
export interface StoredScriptInput {
  url: string;
  status: number | null;
  /** The body, when the fetch kept it. */
  content: string | null;
  /** Its size when known without the body. */
  sizeBytes: number | null;
  sourcePages: string[];
  /** Where a redirected script ended up; the index is keyed by the requested URL. */
  finalUrl?: string;
  /** Never requested because the fetch's memory or time bound was reached. */
  fetchSkipReason?: "memory-cap" | "time-budget";
}

export type StoredScriptSkipReason =
  | "too-large"
  | "total-cap"
  | "store-error"
  | "not-javascript"
  | "memory-cap"
  | "time-budget";

export interface StoredScriptRecord {
  url: string;
  /** SHA-256 of the body; null when skipped. */
  contentHash: string | null;
  sizeBytes: number | null;
  status: "stored" | "skipped";
  skipReason: StoredScriptSkipReason | null;
  sourcePages: string[];
  finalUrl: string | null;
  /** Stored, but the content store has since dropped the body (its size cap). */
  evicted: boolean;
}

/** What the script fetch left out of an audit's index. */
export interface StoredScriptsFetchSummary {
  fetchLimit: number | null;
  /** Scripts the pages reference that the fetch limit left unrequested. */
  droppedByLimit: number;
}

export interface StoredScriptsSummary {
  /** Scripts indexed with a body (identical bodies count once each). */
  stored: number;
  skipped: number;
  /** `skipped`, split by why (#1268). */
  skippedByReason: Partial<Record<StoredScriptSkipReason, number>>;
  /** Distinct bodies written, and their total bytes. */
  distinct: number;
  distinctBytes: number;
}

/** Injectable content store for HTML deduplication + compression.
 *  CLI provides the global content store; cloud runner passes nothing (HTML stored inline). */
export interface ContentStoreAdapter {
  put(content: string, contentType: string): string;
  getString(hash: string): string | null;
  /**
   * Presence check that neither reads nor touches the body. Optional: the
   * eviction census falls back to `getString` without it (#2342).
   */
  has?(hash: string): boolean;
  /**
   * Mark these bodies recently used without reading them, so a size cap's LRU
   * keeps them while the caller still needs them (#2342). Optional: a store with
   * no eviction has nothing to protect.
   */
  touch?(hashes: readonly string[]): number;
}

// Schema version - increment when schema changes.
// Exported so migration tests can assert "this DB reached the CURRENT version" rather than pinning a
// literal, which turned every schema bump into two unrelated test failures.
interface UnfinishedCrawlRow extends LeaseCrawlRow {
  id: string;
  started_at: number;
  last_activity: number;
}

export const SCHEMA_VERSION = 50;

/**
 * Most node keys one page's `entity_map_pages.refs` row stores (#2135). A relative
 * `@id` reference expands to the full page URL, so a hostile page can turn 300 KB
 * of JSON-LD into a row past SQLite's value limit. Keys are kept in sorted order.
 */
export const MAX_STORED_PAGE_REFS = 1000;

/** Most `entity_edges` rows stored per source entity (#2135), same reasoning. */
export const MAX_STORED_EDGES_PER_SOURCE = 1000;

/** Decode a stored `refs` column: a bare array, or `{keys, total}` once capped. */
function decodeStoredRefs(raw: string): { keys: string[]; total: number } {
  const parsed: unknown = JSON.parse(raw);
  if (Array.isArray(parsed))
    return { keys: parsed as string[], total: parsed.length };
  if (
    parsed &&
    typeof parsed === "object" &&
    Array.isArray((parsed as { keys?: unknown }).keys)
  ) {
    const { keys, total } = parsed as { keys: string[]; total?: unknown };
    return { keys, total: typeof total === "number" ? total : keys.length };
  }
  throw new Error("refs is not an array");
}

/** Decode a `sitemap_urls` row's image columns (v50, pub#2093); absent keys when it declared none. */
function sitemapUrlImages(row: Record<string, unknown>): {
  images?: string[];
  imagesTruncated?: true;
} {
  let images: string[] = [];
  if (typeof row.images === "string") {
    try {
      const parsed: unknown = JSON.parse(row.images);
      if (Array.isArray(parsed))
        images = parsed.filter((v): v is string => typeof v === "string");
    } catch {
      // A corrupt cell reads as no image entries, like a pre-v50 row.
    }
  }
  return {
    ...(images.length > 0 ? { images } : {}),
    ...(row.images_truncated ? { imagesTruncated: true as const } : {}),
  };
}

// Migrations to run when upgrading from older versions
const MIGRATIONS: Record<number, string[]> = {
  // Version 2: Add ttfb and download_time columns
  2: [
    "ALTER TABLE pages ADD COLUMN ttfb INTEGER",
    "ALTER TABLE pages ADD COLUMN download_time INTEGER",
  ],
  // Version 3: Add final_url column for correct relative URL resolution after redirects
  3: [
    "ALTER TABLE pages ADD COLUMN final_url TEXT",
    "CREATE INDEX IF NOT EXISTS idx_pages_final_url ON pages(final_url)",
  ],
  // Version 4: Add seed_url and original_url for tracking redirects on seed URL
  4: [
    "ALTER TABLE crawls ADD COLUMN seed_url TEXT",
    "ALTER TABLE crawls ADD COLUMN original_url TEXT",
  ],
  // Version 5: Add items, details, pages, skip_reason columns to rule_results for CheckResult fields
  5: [
    "ALTER TABLE rule_results ADD COLUMN items TEXT DEFAULT NULL",
    "ALTER TABLE rule_results ADD COLUMN details TEXT DEFAULT NULL",
    "ALTER TABLE rule_results ADD COLUMN pages TEXT DEFAULT NULL",
    "ALTER TABLE rule_results ADD COLUMN skip_reason TEXT DEFAULT NULL",
  ],
  // Version 6: Add redirect_chain column for redirect context
  6: ["ALTER TABLE pages ADD COLUMN redirect_chain TEXT"],
  // Version 7: Persist resource size data and sitemap status results
  7: [
    `CREATE TABLE IF NOT EXISTS resource_sizes (
      crawl_id TEXT NOT NULL,
      type TEXT NOT NULL,
      url TEXT NOT NULL,
      status INTEGER,
      error TEXT,
      content_type TEXT,
      size_bytes INTEGER,
      source_pages TEXT NOT NULL,
      PRIMARY KEY (crawl_id, type, url),
      FOREIGN KEY (crawl_id) REFERENCES crawls(id)
    )`,
    `CREATE TABLE IF NOT EXISTS sitemap_url_statuses (
      crawl_id TEXT NOT NULL,
      url TEXT NOT NULL,
      status INTEGER,
      error TEXT,
      PRIMARY KEY (crawl_id, url),
      FOREIGN KEY (crawl_id) REFERENCES crawls(id)
    )`,
  ],
  // Version 8: Add parsed_data column for storing parsed page data
  8: ["ALTER TABLE pages ADD COLUMN parsed_data TEXT"],
  // Version 9: Add WAF detection columns to links table
  9: [
    "ALTER TABLE links ADD COLUMN waf_blocked INTEGER",
    "ALTER TABLE links ADD COLUMN waf_provider TEXT",
  ],
  // Version 10: Add published_reports table for tracking published reports
  10: [
    `CREATE TABLE IF NOT EXISTS published_reports (
      crawl_id TEXT PRIMARY KEY,
      report_id TEXT NOT NULL,
      url TEXT NOT NULL,
      visibility TEXT NOT NULL,
      published_at TEXT NOT NULL,
      FOREIGN KEY (crawl_id) REFERENCES crawls(id)
    )`,
  ],
  // Version 11: Store request headers for Vary-aware cache keying (browser-cache emulation)
  11: ["ALTER TABLE pages ADD COLUMN request_headers TEXT"],
  // Version 12: Smart audits, site-scoped, cross-crawl finding + page store (#110).
  // ADDITIVE: new tables only (no column changes), gated at runtime behind the
  // `smart_audits` config flag. Local sqlite only, NOT a prod migration.
  12: [
    `CREATE TABLE IF NOT EXISTS page_findings (
      site_key TEXT NOT NULL,
      normalized_url TEXT NOT NULL,
      rule_id TEXT NOT NULL,
      check_name TEXT NOT NULL,
      locator TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL,
      severity TEXT NOT NULL,
      message TEXT NOT NULL,
      value TEXT,
      expected TEXT,
      payload TEXT,
      fingerprint TEXT NOT NULL,
      first_seen_at INTEGER NOT NULL,
      last_seen_crawl_id TEXT NOT NULL,
      last_seen_at INTEGER NOT NULL,
      provenance TEXT NOT NULL,
      state TEXT NOT NULL,
      PRIMARY KEY (site_key, normalized_url, rule_id, check_name, locator)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_page_findings_site ON page_findings(site_key)`,
    // Composite index for compactFindings' terminal-row prune (filters
    // site_key + state + last_seen_at). Leftmost prefix also serves site_key /
    // (site_key, state) lookups, so it covers the cap's count + ORDER BY too.
    `CREATE INDEX IF NOT EXISTS idx_page_findings_compact ON page_findings(site_key, state, last_seen_at)`,
    `CREATE TABLE IF NOT EXISTS site_pages (
      site_key TEXT NOT NULL,
      normalized_url TEXT NOT NULL,
      last_status INTEGER NOT NULL,
      state TEXT NOT NULL,
      last_seen_crawl_id TEXT NOT NULL,
      last_seen_at INTEGER NOT NULL,
      PRIMARY KEY (site_key, normalized_url)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_site_pages_site ON site_pages(site_key)`,
    // Composite index for compactFindings' removed-page prune (site_key + state + last_seen_at).
    `CREATE INDEX IF NOT EXISTS idx_site_pages_compact ON site_pages(site_key, state, last_seen_at)`,
  ],
  // Version 13: Sub-resource compression + caching metadata (#107).
  // Renumbered from 12 → 13 after #194 (smart audits) claimed step 12. A v11
  // store migrates through step 12 (smart-audit tables) then step 13 (these).
  13: [
    "ALTER TABLE resource_sizes ADD COLUMN content_encoding TEXT",
    "ALTER TABLE resource_sizes ADD COLUMN transfer_bytes INTEGER",
    "ALTER TABLE resource_sizes ADD COLUMN cache_control TEXT",
    "ALTER TABLE resource_sizes ADD COLUMN etag TEXT",
    "ALTER TABLE resource_sizes ADD COLUMN last_modified TEXT",
    "ALTER TABLE resource_sizes ADD COLUMN vary TEXT",
    "ALTER TABLE resource_sizes ADD COLUMN cache_reason TEXT",
    // Covers the getCachedResources() cross-crawl lookup (#107): the anti-join
    // correlates prior records by (type, url) and tie-breaks on crawl_id, so
    // without this it degrades to a full-table anti-join scan per row.
    "CREATE INDEX IF NOT EXISTS idx_resource_sizes_lookup ON resource_sizes(type, url, crawl_id)",
  ],
  // Version 14: Persist per-page fetch egress/method + fallback reason (#512).
  // Local sqlite only (crawler's own store), NOT a prod migration.
  14: [
    "ALTER TABLE pages ADD COLUMN fetcher_id TEXT",
    "ALTER TABLE pages ADD COLUMN fallback_reason TEXT",
  ],
  // Version 15: Normalized-source fingerprint for render reuse (#839).
  // Local sqlite only (crawler's own store), NOT a prod migration.
  15: ["ALTER TABLE pages ADD COLUMN source_hash TEXT"],
  // Version 16: Project-scoped key/value meta, sticky user-agent (#875).
  // Local sqlite only (crawler's own store), NOT a prod migration.
  16: [
    `CREATE TABLE IF NOT EXISTS project_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
  ],
  // Version 17: Persist the ax/markdown-response header fingerprints (Vary,
  // Cloudflare x-markdown-tokens/x-original-tokens, Link rel=alternate).
  // Local sqlite only (crawler's own store), NOT a prod migration.
  17: [
    "ALTER TABLE markdown_response ADD COLUMN negotiated_vary TEXT",
    "ALTER TABLE markdown_response ADD COLUMN markdown_tokens_header TEXT",
    "ALTER TABLE markdown_response ADD COLUMN original_tokens_header TEXT",
    "ALTER TABLE markdown_response ADD COLUMN alternate_markdown_url TEXT",
  ],
  // Version 18: page_features accumulator, one row/URL of the per-page scalars
  // the site rules read, so streaming rules can query bounded SQL aggregates
  // instead of holding every parsed page resident (#1022). ADDITIVE: new table +
  // indexes only, nothing reads it yet. Local sqlite only, NOT a prod migration.
  // Existing ~/.squirrel crawl stores migrate by creating the table on open.
  18: [
    `CREATE TABLE IF NOT EXISTS page_features (
      crawl_id TEXT NOT NULL,
      normalized_url TEXT NOT NULL,
      status INTEGER NOT NULL,
      depth INTEGER NOT NULL,
      title TEXT,
      title_hash TEXT,
      description TEXT,
      desc_hash TEXT,
      content_hash TEXT,
      word_count INTEGER,
      page_type TEXT,
      schema_types TEXT,
      robots_noindex INTEGER,
      canonical TEXT,
      visible_author INTEGER,
      visible_date INTEGER,
      transfer_bytes INTEGER,
      template_fp TEXT,
      secret_hits INTEGER,
      PRIMARY KEY (crawl_id, normalized_url),
      FOREIGN KEY (crawl_id) REFERENCES crawls(id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_page_features_title_hash ON page_features(crawl_id, title_hash)`,
    `CREATE INDEX IF NOT EXISTS idx_page_features_desc_hash ON page_features(crawl_id, desc_hash)`,
    `CREATE INDEX IF NOT EXISTS idx_page_features_content_hash ON page_features(crawl_id, content_hash)`,
    `CREATE INDEX IF NOT EXISTS idx_page_features_template ON page_features(crawl_id, template_fp)`,
    `CREATE INDEX IF NOT EXISTS idx_page_features_type ON page_features(crawl_id, page_type, normalized_url)`,
  ],
  // Version 19: page_features indexability scalars, meta-only noindex + the
  // meta/header isPageIndexable reasons + rich-result @types, so the noindex /
  // schema-noindex site rules can query them instead of re-deriving from every
  // parsed page (#1022, PR-D). ADDITIVE columns; ALTER is idempotent (the runner
  // swallows "duplicate column name"). Local sqlite only.
  //
  // No backfill: the new columns are nullable and read as false/[] when NULL. That
  // is safe because page_features is still DARK, `extractPageFeatures` is its
  // first and only writer and always lands a FULL row (all v19 columns) via
  // INSERT OR REPLACE keyed by (crawl_id, normalized_url). No pre-v19 populated
  // rows exist, and each crawl writes its own crawl_id's rows, so a prior crawl's
  // rows are never read. E-E MUST (re)extract every scored page in the current run
  // rather than read a stale prior crawl's page_features.
  19: [
    `ALTER TABLE page_features ADD COLUMN meta_noindex INTEGER`,
    `ALTER TABLE page_features ADD COLUMN indexable_reasons TEXT`,
    `ALTER TABLE page_features ADD COLUMN rich_result_types TEXT`,
  ],
  // Version 20: page_features NAP scalars, the per-page Name/Address/Phone the
  // local/nap-consistency rule compares across pages to find contact-detail drift
  // (#1373), so its streaming path reads these instead of re-holding every parsed
  // page. ADDITIVE columns; ALTER is idempotent (the runner swallows "duplicate
  // column name"). Local sqlite only, NOT a prod migration.
  //
  // No backfill, for the v19 reason: `extractPageFeatures` always writes a FULL
  // row via INSERT OR REPLACE keyed by (crawl_id, normalized_url), each crawl
  // writes only its own crawl_id, and the streaming loop re-extracts every scored
  // page in the current run, so no pre-v20 row is ever read. NULL reads back as
  // null / [] / false, which is the same as "this page declared no NAP".
  20: [
    `ALTER TABLE page_features ADD COLUMN nap_name TEXT`,
    `ALTER TABLE page_features ADD COLUMN nap_phones TEXT`,
    `ALTER TABLE page_features ADD COLUMN nap_phone_formats TEXT`,
    `ALTER TABLE page_features ADD COLUMN nap_address TEXT`,
    `ALTER TABLE page_features ADD COLUMN nap_address_format TEXT`,
    `ALTER TABLE page_features ADD COLUMN nap_tel_link INTEGER`,
    `ALTER TABLE page_features ADD COLUMN nap_mailto_link INTEGER`,
  ],
  // Version 21: whether a sitemap declared the Google News namespace (#115).
  // A news sitemap holds ~48h of articles by spec, so its lastmod values always
  // collapse onto 1-2 days; without this flag crawl/sitemap-lastmod-churn accused
  // every publisher that has one of build-stamping lastmod. NULL reads back as
  // false, which is the pre-v21 behaviour for every already-stored sitemap.
  // Local sqlite only (crawler's own store), NOT a prod migration.
  21: ["ALTER TABLE sitemaps ADD COLUMN is_news_sitemap INTEGER"],
  // Version 22: page_features site-chrome scalars, the per-page favicon,
  // theme-color and default OG image the social/asset-divergence rule compares
  // across the corpus to find pages running a stale layout (#1371), so its
  // streaming path reads these instead of re-holding every parsed page. ADDITIVE
  // columns; ALTER is idempotent (the runner swallows "duplicate column name").
  // Local sqlite only, NOT a prod migration.
  //
  // Authored as 21 before #115 took that number; renumbered to 22 on rebase.
  // The two are independent ALTERs on different tables, so ordering is moot.
  //
  // No backfill, for the v19/v20 reason: `extractPageFeatures` always writes a
  // FULL row via INSERT OR REPLACE keyed by (crawl_id, normalized_url), each
  // crawl writes only its own crawl_id, and the streaming loop re-extracts every
  // scored page in the current run, so no pre-v22 row is ever read. NULL reads
  // back as null, which is the same as "this page declared no such asset".
  22: [
    `ALTER TABLE page_features ADD COLUMN favicon_href TEXT`,
    `ALTER TABLE page_features ADD COLUMN theme_color TEXT`,
    `ALTER TABLE page_features ADD COLUMN og_image TEXT`,
  ],
  // Version 23: why a robots.txt fetch produced nothing. `found = 0` conflated
  // "the origin answered 404" with "we never got an answer" (timeout, 5xx, or a
  // probe the crawl budget cut short), and the weight-8 crawl/robots-txt rule
  // reported the second as a definite "No robots.txt found"
  // (squirrelscan/repo#1733). ADDITIVE; ALTER is idempotent (the runner swallows
  // "duplicate column name"). Local sqlite only, NOT a prod migration.
  23: [`ALTER TABLE robots_txt ADD COLUMN error TEXT`],
  // Version 24: rate-limited link + sitemap-URL targets (squirrelscan/repo#1829).
  // A 429/430 (or a 503 carrying Retry-After) means the target's real status is
  // UNKNOWN, not that it is dead, but the rules only ever see the stored row,
  // and the 503 case cannot be recovered from the status code alone. Persisting
  // the verdict is what stops `links/broken-external-links` and
  // `crawl/sitemap-4xx` reporting a throttled URL as broken. ADDITIVE; ALTER is
  // idempotent (the runner swallows "duplicate column name"). Local sqlite
  // only, NOT a prod migration.
  24: [
    `ALTER TABLE links ADD COLUMN rate_limited INTEGER`,
    `ALTER TABLE sitemap_url_statuses ADD COLUMN rate_limited INTEGER`,
  ],
  // Version 25: when an audit's data was reclaimed (squirrelscan/repo#1912).
  // `self disk --prune` deletes a crawl's derived rows and leaves the `crawls`
  // row, so without this the audit still reads as `completed` and the report
  // path rebuilds a CONFIDENT EMPTY report from whatever pages survive, worse
  // than the disk it saved. Stamped by `retireCrawls`; NULL for every audit that
  // has not been reclaimed, which is all of them until someone prunes. ADDITIVE;
  // ALTER is idempotent (the runner swallows "duplicate column name"). Local
  // sqlite only, NOT a prod migration.
  25: [`ALTER TABLE crawls ADD COLUMN retired_at INTEGER`],
  // Version 26: make the superseded-pages predicate a seek instead of a scan
  // (squirrelscan/repo#1912, criterion 5). `pages` is keyed on
  // (crawl_id, normalized_url), so nothing could serve a lookup by
  // normalized_url ALONE, and both readers that need one are hot:
  //
  //  - `getCachedPage` runs it once per url on every incremental re-audit,
  //  - the retention/prune delete runs it once per candidate page row, with a
  //    correlated subquery, which is quadratic in the size of the table.
  //
  // Measured on a synthetic pages table, retiring one crawl of four (~8 KB of
  // html per row), the delete alone: 4,000 rows 80 ms -> 9.5 ms; 10,000 rows
  // 493 ms -> 29 ms; 40,000 rows 11,779 ms -> 61 ms. Automatic retention runs
  // after every audit, so the 40,000-row figure is the one that matters: 194x,
  // and the difference between bounded and the #1908 shape of defect.
  //
  // `fetched_at` is in the index so the recency comparison is covered too.
  26: [
    `CREATE INDEX IF NOT EXISTS idx_pages_url_recency ON pages(normalized_url, fetched_at)`,
  ],
  // Version 27: what the audit this crawl produced actually SAID
  // (squirrelscan/repo#1912). `crawls.status` is the crawl's lifecycle, and it
  // reads `analyzed` for a run whose report came out `failed` or `blocked` ,
  // a site that was down, or answered 403 to everything. Automatic retention
  // needs to tell those apart from real audits, or a week of downtime fills the
  // window and the next successful run deletes every audit from before the
  // outage. Also carries the sentinel `building` between the analyzed
  // transition and the report being reconstructed, which is the window in which
  // another process could otherwise retire a crawl that is still being read.
  // NULL for every crawl written before this. ADDITIVE; local sqlite only.
  27: [`ALTER TABLE crawls ADD COLUMN report_status TEXT`],
  // Version 28: the per-page rule-result cache (squirrelscan/repo#1990) and the
  // exact-bytes HTML hash its key is built on. `pages.content_hash` is
  // whitespace-normalized, so it cannot serve as that key, see
  // `PageRecord.htmlHash`. ADDITIVE; both statements are idempotent, and
  // `html_hash` is also in PAGES_ALTER_COLUMNS so a version-collision cannot
  // leave it missing.
  28: [
    `ALTER TABLE pages ADD COLUMN html_hash TEXT`,
    `CREATE TABLE IF NOT EXISTS page_rule_cache (
      crawl_id TEXT NOT NULL,
      normalized_url TEXT NOT NULL,
      cache_key TEXT NOT NULL,
      payload BLOB NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (crawl_id, normalized_url),
      FOREIGN KEY (crawl_id) REFERENCES crawls(id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_page_rule_cache_key
      ON page_rule_cache(cache_key, created_at DESC)`,
  ],
  // Version 29: the structured entity map (squirrelscan/repo#2091). One row per
  // collapsed entity, one per typed reference, one per (entity, page) pair, see
  // the base schema below for what each column holds.
  29: [
    `CREATE TABLE IF NOT EXISTS entities (
      crawl_id TEXT NOT NULL,
      key TEXT NOT NULL,
      entity_id TEXT,
      types TEXT NOT NULL,
      name TEXT,
      properties TEXT NOT NULL,
      occurrences INTEGER NOT NULL,
      page_count INTEGER NOT NULL,
      conflicts TEXT NOT NULL,
      dangling_refs INTEGER NOT NULL,
      page_local INTEGER NOT NULL,
      PRIMARY KEY (crawl_id, key),
      FOREIGN KEY (crawl_id) REFERENCES crawls(id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_entities_id ON entities(crawl_id, entity_id)`,
    `CREATE TABLE IF NOT EXISTS entity_edges (
      crawl_id TEXT NOT NULL,
      source TEXT NOT NULL,
      predicate TEXT NOT NULL,
      target TEXT NOT NULL,
      dangling INTEGER NOT NULL,
      occurrences INTEGER NOT NULL,
      PRIMARY KEY (crawl_id, source, predicate, target),
      FOREIGN KEY (crawl_id) REFERENCES crawls(id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_entity_edges_target ON entity_edges(crawl_id, target)`,
    `CREATE TABLE IF NOT EXISTS entity_occurrences (
      crawl_id TEXT NOT NULL,
      key TEXT NOT NULL,
      normalized_url TEXT NOT NULL,
      PRIMARY KEY (crawl_id, key, normalized_url),
      FOREIGN KEY (crawl_id) REFERENCES crawls(id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_entity_occurrences_url
      ON entity_occurrences(crawl_id, normalized_url)`,
  ],
  // Version 30: the per-page scalars the REPORT needs, captured while the DOM is
  // live (squirrelscan/repo#2343). Without them `reconstructReport` re-parsed
  // every stored page to recover a title, an og:title, an h1 count and a
  // thin-content flag, a second full DOM build per page (2.4-4.8 ms, ~19 s on a
  // 4,000-page crawl) for ~200 bytes of output. One nullable JSON column rather
  // than nine: none of these is a rule input or a query key, so widening the
  // table's aggregate surface for them would misdescribe what they are. ADDITIVE;
  // ALTER is idempotent (the runner swallows "duplicate column name"). Local
  // sqlite only, NOT a prod migration.
  //
  // No backfill, for the v19/v20/v22 reason: `extractPageFeatures` always writes a
  // FULL row via INSERT OR REPLACE keyed by (crawl_id, normalized_url), each crawl
  // writes only its own crawl_id, and the streaming loop re-extracts every scored
  // page in the current run. NULL reads back as null, which the report treats as
  // "this page has no captured scalars" and falls back to parsing it, which is
  // exactly what an audit stored before this version gets.
  30: [`ALTER TABLE page_features ADD COLUMN report_scalars TEXT`],
  // Version 31: an edge's example pages (squirrelscan/squirrelscan#492). The
  // map reassembled from the store had `pages: []` on every edge, so
  // `squirrel entities` could say an @id dangles but not where the reference
  // lives. The document's own capped list and remainder are stored as they
  // are. ADDITIVE and nullable: a row written before this reads as "not
  // recorded" (NULL), never as "referenced from nowhere". Local sqlite only.
  31: [
    `ALTER TABLE entity_edges ADD COLUMN pages TEXT`,
    `ALTER TABLE entity_edges ADD COLUMN more_pages INTEGER`,
  ],
  // Version 32: an image's natural pixel size and animation, read from its
  // first bytes by the image pool (squirrelscan/squirrelscan#470) so
  // images/responsive-size can measure oversizing in pixels. ADDITIVE and
  // nullable: a row written before this reads as "size unknown", which the
  // rule answers with its byte budget, and the resource check probes that
  // image again instead of reusing the row. `animated` is 0/1/NULL. Local
  // sqlite only.
  32: [
    `ALTER TABLE resource_sizes ADD COLUMN natural_width INTEGER`,
    `ALTER TABLE resource_sizes ADD COLUMN natural_height INTEGER`,
    `ALTER TABLE resource_sizes ADD COLUMN animated INTEGER`,
  ],
  // Version 33: a page's hreflang alternates (squirrelscan/squirrelscan#489),
  // so the streaming duplicate title and description rules can leave
  // reciprocal same-language region variants out of their groups. ADDITIVE and
  // nullable: a row written before this reads as "no alternates", which
  // exempts nothing and is the behaviour before #489. Local sqlite only.
  33: [`ALTER TABLE page_features ADD COLUMN hreflang_alternates TEXT`],
  // Version 34: why an external link is unverifiable (squirrelscan/squirrelscan#821):
  // blocked, unreachable or awaiting a confirming check, so a re-rendered report
  // and `squirrel analyze` keep the label. ADDITIVE and nullable: a row written
  // before this reads as plainly unverified. Local sqlite only.
  34: [`ALTER TABLE links ADD COLUMN unverified_reason TEXT`],
  // Version 35: a liveness lease on crawls (#946). The CLI process driving a
  // crawl writes its pid and host and refreshes a heartbeat, so a later change
  // can tell a live crawl from a dead one instead of inferring it from newer
  // audits. ADDITIVE and nullable, no defaults, no index: NULL means "written
  // by a CLI without leases" and nothing reads these columns yet. Local sqlite
  // only; an older CLI ignores them (reads map known keys, inserts name their
  // columns).
  35: [
    `ALTER TABLE crawls ADD COLUMN owner_pid INTEGER`,
    `ALTER TABLE crawls ADD COLUMN owner_host TEXT`,
    `ALTER TABLE crawls ADD COLUMN heartbeat_at INTEGER`,
  ],
  // Version 36: the exact coverage disclosure printed by the audit (#1050).
  // ADDITIVE and nullable: NULL means the crawl predates persisted scan scope,
  // so a reconstructed report omits the scope instead of inventing one from
  // config and page counts. Local sqlite only.
  36: [`ALTER TABLE crawls ADD COLUMN scan_scope TEXT`],
  // Version 37: component-aware findings (#2307). Additive DOM evidence for a
  // check, stored as JSON beside the other CheckResult fields. Without these the
  // report is rebuilt from `rule_results` with the evidence silently gone, which
  // is how the whole feature was invisible to the real `squirrel audit` path.
  37: [
    "ALTER TABLE rule_results ADD COLUMN component_occurrences TEXT DEFAULT NULL",
    "ALTER TABLE rule_results ADD COLUMN component_evidence TEXT DEFAULT NULL",
  ],
  // Version 38: shared site-resource evidence (#2341), for exactly the reason
  // version 37 exists: the report is rebuilt from `rule_results`, so a
  // CheckResult field this table does not carry is invisible to the real
  // `squirrel audit` path while every in-memory test stays green.
  38: [
    "ALTER TABLE rule_results ADD COLUMN site_resource_occurrences TEXT DEFAULT NULL",
    "ALTER TABLE rule_results ADD COLUMN site_resource_evidence TEXT DEFAULT NULL",
  ],
  // Version 39: collect the page rows that retirement kept and a later audit has
  // since superseded, once (#289). Automatic retention collects them only for the
  // urls the audit that just ran wrote, which is complete from #285 on. A row
  // superseded BEFORE that (a crawl retired by `self disk --prune`, then a later
  // audit re-crawling a url it kept) was never revisited. This is the one-time
  // repair for that population: a url whose only row belongs to a retired crawl
  // keeps it (it is the cache entry an incremental audit serves), and only a row
  // with a newer row for the same url goes. A migration runs once per project
  // database, so no audit pays for it again. Fresh databases skip it.
  // The marker table the one-time repair uses (#289). Only the marker is created
  // here: the repair itself runs in chunks, from retention and `self disk
  // --prune`, never from `init()`, because deleting a big project's superseded
  // rows in one transaction holds the write lock for seconds.
  39: [
    `CREATE TABLE IF NOT EXISTS maintenance_marks (
       name TEXT PRIMARY KEY,
       done_at INTEGER NOT NULL
     )`,
  ],
  // Version 40: when a crawl was stamped `building` (#288). The only clock that
  // says how long its report has been building: the last page it wrote is long
  // past by then. NULL for every crawl written before this. ADDITIVE.
  40: [`ALTER TABLE crawls ADD COLUMN building_at INTEGER`],
  // Version 41: a page's Flesch reading level (content/voice-consistency). ADDITIVE and
  // nullable: a row written before this reads as no score, so the rule has no sample for it.
  41: [`ALTER TABLE page_features ADD COLUMN reading_level INTEGER`],
  // Version 42: a check's observation limits (repo#2302), JSON. Same reason as
  // 37 and 38: the report is rebuilt from `rule_results`, so without this column
  // the real `squirrel audit` JSON never carries `observation`. ADDITIVE and
  // nullable: a row written before this reads back with no observation.
  42: ["ALTER TABLE rule_results ADD COLUMN observation TEXT DEFAULT NULL"],
  // Version 43: a page's bounded variant-count map (content/terminology-consistency), JSON text.
  // ADDITIVE and nullable: a row written before this reads as no sample for the rule.
  43: [`ALTER TABLE page_features ADD COLUMN terminology_variants TEXT`],
  // Version 44: the report's JavaScript shipped block (squirrelscan/repo#3397).
  // ADDITIVE and nullable: NULL means the crawl predates it, so a reconstructed
  // report omits the line. Local sqlite only.
  44: [`ALTER TABLE crawls ADD COLUMN javascript_shipped TEXT`],
  // Version 45: a page's navigation link set as JSON (links/nav-set-divergence). ADDITIVE and
  // nullable: a row written before this reads as no set, so the page is not compared.
  45: [`ALTER TABLE page_features ADD COLUMN nav_link_set TEXT`],
  // Version 46: a page's main-text simhash (content/near-duplicate). ADDITIVE and nullable: a row
  // written before this reads as not hashed, so the rule does not judge the page.
  46: [`ALTER TABLE page_features ADD COLUMN content_simhash TEXT`],
  // Version 47: the entity-map facts a reconstruction could not recover
  // (squirrelscan/repo#2105). `entity_map_runs` has one row per crawl whose map
  // was WRITTEN, so a completed empty map is distinguishable from a crawl that
  // never wrote one. `entity_map_pages` keeps the per-page declaration count and
  // the referenced keys the document carries. ADDITIVE: two new tables, no
  // existing column touched, so a store written by the previous version opens
  // unchanged and its crawls read as "no map recorded". Local sqlite only.
  47: [
    `CREATE TABLE IF NOT EXISTS entity_map_runs (
      crawl_id TEXT PRIMARY KEY,
      written_at INTEGER NOT NULL,
      FOREIGN KEY (crawl_id) REFERENCES crawls(id)
    )`,
    `CREATE TABLE IF NOT EXISTS entity_map_pages (
      crawl_id TEXT NOT NULL,
      normalized_url TEXT NOT NULL,
      entity_count INTEGER NOT NULL,
      refs TEXT NOT NULL,
      PRIMARY KEY (crawl_id, normalized_url),
      FOREIGN KEY (crawl_id) REFERENCES crawls(id)
    )`,
  ],
  // Version 48: ax/markdown-response negotiation status codes, including the strict
  // `Accept: text/markdown` probe, and whether the strict and `/index.md` probes got an
  // answer (repo#1322). ADDITIVE, nullable (a row written before reads as unknown);
  // also listed in MARKDOWN_RESPONSE_ALTER_COLUMNS. Local sqlite only: NOT a prod migration.
  48: [
    "ALTER TABLE markdown_response ADD COLUMN negotiated_status INTEGER",
    "ALTER TABLE markdown_response ADD COLUMN strict_negotiated_status INTEGER",
    "ALTER TABLE markdown_response ADD COLUMN strict_negotiated_content_type TEXT",
    "ALTER TABLE markdown_response ADD COLUMN strict_negotiation_answered INTEGER",
    "ALTER TABLE markdown_response ADD COLUMN md_variant_answered INTEGER",
  ],
  // Version 49: the page checks a page's last crawl did not evaluate (pub#2099),
  // JSON text (`SitePageRecord.notEvaluated`), so a local smart re-audit that
  // carries the page scores it as the full audit did. ADDITIVE and nullable: a row
  // written before this reads as nothing recorded, and an older CLI's named-column
  // INSERT leaves it NULL. Also listed in SITE_PAGES_ALTER_COLUMNS. Local sqlite only.
  49: ["ALTER TABLE site_pages ADD COLUMN not_evaluated TEXT"],
  // Version 50: the `<image:loc>` entries of each sitemap URL (pub#2093), JSON array, and whether the
  // per-URL cap cut them. ADDITIVE, nullable (a row written before reads as "no image entries"); also
  // in the sitemap_urls self-heal list below. Local sqlite only: NOT a prod migration.
  50: [
    "ALTER TABLE sitemap_urls ADD COLUMN images TEXT",
    "ALTER TABLE sitemap_urls ADD COLUMN images_truncated INTEGER",
  ],
};

// Every `pages` column but the two that hold a page's body, for
// getPagesWithoutBodies (repo#2343). Listed rather than derived so a new body
// column cannot slip into the projection unnoticed; a new scalar column has to
// be added here too, or that read returns it undefined.
const PAGE_COLUMNS_WITHOUT_BODIES = [
  "crawl_id",
  "url",
  "normalized_url",
  "final_url",
  "depth",
  "parent_url",
  "redirect_chain",
  "status",
  "content_type",
  "size_bytes",
  "load_time_ms",
  "ttfb",
  "download_time",
  "fetched_at",
  "etag",
  "last_modified",
  "content_hash",
  "headers",
  "security_headers",
  "request_headers",
  "fetcher_id",
  "fallback_reason",
  "source_hash",
  "html_hash",
].join(", ");

// Nullable columns added to `pages` via ALTER migrations over time, with the
// types they were added with. `reconcilePagesColumns` re-adds any that are
// missing on open, INDEPENDENT of the schema_version counter, because a
// migration renumbering collision can leave a DB recorded at the current
// version yet missing a column. It happened: a beta bumped SCHEMA_VERSION to 16
// with migration 15 = project_meta (#875); the release redefined 15 =
// source_hash (#839), so DBs already at 16 skip migration 15 forever and every
// `upsertPage` INSERT throws "no column named source_hash" → the crawl stores 0
// pages and grinds to the backstop. Any new ALTER-added `pages` column MUST be
// listed here too, so the version counter is never the sole guard of its
// existence.
const PAGES_ALTER_COLUMNS: ReadonlyArray<{ name: string; type: string }> = [
  { name: "ttfb", type: "INTEGER" },
  { name: "download_time", type: "INTEGER" },
  { name: "final_url", type: "TEXT" },
  { name: "redirect_chain", type: "TEXT" },
  { name: "parsed_data", type: "TEXT" },
  { name: "request_headers", type: "TEXT" },
  { name: "fetcher_id", type: "TEXT" },
  { name: "fallback_reason", type: "TEXT" },
  { name: "source_hash", type: "TEXT" },
  { name: "html_hash", type: "TEXT" },
];

// Same guard for `sitemaps`. Migration 21 added is_news_sitemap; a DB stamped
// past 21 by a build that numbered its own migration 21 skips it forever, and
// then the first sitemap write throws "no column named is_news_sitemap" and the
// whole audit fails at the crawl's first step. Seen on DBs recorded at 22 with
// the column absent. Any new ALTER-added `sitemaps` column MUST be listed here.
const SITEMAPS_ALTER_COLUMNS: ReadonlyArray<{ name: string; type: string }> = [
  { name: "is_news_sitemap", type: "INTEGER" },
];

// Same guard for `robots_txt`. Migration 23 added `error`; a DB stamped past 23
// by a build that numbered its own migration 23 skips it forever, and then
// setRobotsTxt throws "no column named error" on the crawl's first write. This
// has now bitten `pages` and `sitemaps` in turn, so the column goes on the list
// at the same time it goes in the migration. Any new ALTER-added `robots_txt`
// column MUST be listed here.
const ROBOTS_TXT_ALTER_COLUMNS: ReadonlyArray<{ name: string; type: string }> =
  [{ name: "error", type: "TEXT" }];

// Same guard for `links` and `sitemap_url_statuses`. Migration 24 added
// `rate_limited` to both; a DB stamped past 24 by a build that numbered its own
// migration 24 would skip it forever and then every upsertLink INSERT throws
// "no column named rate_limited", which fails the whole external-link phase,
// not just the new field. The guard goes on the list at the same time as the
// migration, per the three tables this has already bitten.
const LINKS_ALTER_COLUMNS: ReadonlyArray<{ name: string; type: string }> = [
  { name: "waf_blocked", type: "INTEGER" },
  { name: "waf_provider", type: "TEXT" },
  { name: "rate_limited", type: "INTEGER" },
  { name: "unverified_reason", type: "TEXT" },
];

const SITEMAP_URL_STATUSES_ALTER_COLUMNS: ReadonlyArray<{
  name: string;
  type: string;
}> = [{ name: "rate_limited", type: "INTEGER" }];

// Same guard for `sitemap_urls`. Every addSitemapUrls INSERT names the columns migration 50 added
// (pub#2093), so a DB stamped past 50 by a build numbering its own migration 50 would fail the
// crawl's sitemap write.
const SITEMAP_URLS_ALTER_COLUMNS: ReadonlyArray<{
  name: string;
  type: string;
}> = [
  { name: "images", type: "TEXT" },
  { name: "images_truncated", type: "INTEGER" },
];

// Same guard for `crawls`. Migration 25 added `retired_at`; a DB stamped past 25
// by a build that numbered its own migration 25 would skip it forever. The
// failure is quieter than the four tables before it and worse for that: reads
// are `SELECT *` mapped by key, so a missing column does not throw, it yields
// `undefined`, every retired audit silently reads as NOT retired and renders
// the empty report this column exists to prevent. The prune's own UPDATE is the
// only part that fails loudly. So the column goes on the list at the same time
// it goes in the migration, like the five before it.
const CRAWLS_ALTER_COLUMNS: ReadonlyArray<{ name: string; type: string }> = [
  { name: "retired_at", type: "INTEGER" },
  // Same reasoning one row down: a missing `report_status` reads as `undefined`
  // rather than throwing, and undefined is treated as "an ordinary audit", so
  // a database that skipped migration 27 would quietly put failed runs back in
  // the retention window instead of failing loudly.
  { name: "report_status", type: "TEXT" },
  // Migration 35 (#946): the crawl lease. Nothing reads them yet, but the
  // lease writer UPDATEs all three, which would throw on a DB that skipped 35.
  { name: "owner_pid", type: "INTEGER" },
  { name: "owner_host", type: "TEXT" },
  { name: "heartbeat_at", type: "INTEGER" },
  // Migration 36 (#1050): a missing value has defined back-compat semantics,
  // but the writer still needs the column to exist on every current database.
  { name: "scan_scope", type: "TEXT" },
  // Migration 40 (#288): when the `building` sentinel was stamped.
  { name: "building_at", type: "INTEGER" },
  // Migration 44 (squirrelscan/repo#3397): the same, for the JavaScript block.
  { name: "javascript_shipped", type: "TEXT" },
];

// Same guard for `entity_edges` (#492). Migration 31 added both columns, and
// `saveEntityMap` writes them, so a DB stamped past 31 without them would fail
// every entity map write. That write is caught and logged rather than failing
// the audit, which would leave `squirrel entities` reading the previous map.
const ENTITY_EDGES_ALTER_COLUMNS: ReadonlyArray<{
  name: string;
  type: string;
}> = [
  { name: "pages", type: "TEXT" },
  { name: "more_pages", type: "INTEGER" },
];

// Same guard for `resource_sizes` (#470). Migration 32 added the three header
// columns and `saveResourceSizes` writes them, so a DB stamped past 32 without
// them would throw on every resource write, after the rules had run.
const RESOURCE_SIZES_ALTER_COLUMNS: ReadonlyArray<{
  name: string;
  type: string;
}> = [
  { name: "natural_width", type: "INTEGER" },
  { name: "natural_height", type: "INTEGER" },
  { name: "animated", type: "INTEGER" },
];

// Same guard for `page_features` (#489). Migration 33 added
// `hreflang_alternates` and every page-features write names it, so a DB stamped
// past 33 without it would fail the streamed rule loop's first upsert.
const PAGE_FEATURES_ALTER_COLUMNS: ReadonlyArray<{
  name: string;
  type: string;
}> = [
  { name: "hreflang_alternates", type: "TEXT" },
  { name: "reading_level", type: "INTEGER" },
  { name: "terminology_variants", type: "TEXT" },
  { name: "nav_link_set", type: "TEXT" },
  { name: "content_simhash", type: "TEXT" },
];

// Same guard for `rule_results`. Migrations 37 and 38 added the component-evidence
// and site-resource columns (#2307, #2341); a DB stamped past 37 by a build
// numbering its own migration 37 would skip them forever. The failure splits both
// ways this file has already seen: every saveRuleResults INSERT names the columns, so writes throw and the
// audit stores no checks at all, while `SELECT *` reads map by key and would
// merely yield `undefined`, a silent return to exactly the evidence-less report
// that #2307 exists to fix. On the list at the same time as the migration.
const RULE_RESULTS_ALTER_COLUMNS: ReadonlyArray<{
  name: string;
  type: string;
}> = [
  { name: "component_occurrences", type: "TEXT" },
  { name: "component_evidence", type: "TEXT" },
  { name: "site_resource_occurrences", type: "TEXT" },
  { name: "site_resource_evidence", type: "TEXT" },
  { name: "observation", type: "TEXT" },
];

// Same guard for `markdown_response`. Every setMarkdownProbe INSERT names the
// columns migrations 17 and 48 added (repo#1322), so a DB stamped past either by a
// build numbering its own migration would fail the markdown probe write.
const MARKDOWN_RESPONSE_ALTER_COLUMNS: ReadonlyArray<{
  name: string;
  type: string;
}> = [
  { name: "negotiated_vary", type: "TEXT" },
  { name: "markdown_tokens_header", type: "TEXT" },
  { name: "original_tokens_header", type: "TEXT" },
  { name: "alternate_markdown_url", type: "TEXT" },
  { name: "negotiated_status", type: "INTEGER" },
  { name: "strict_negotiated_status", type: "INTEGER" },
  { name: "strict_negotiated_content_type", type: "TEXT" },
  { name: "strict_negotiation_answered", type: "INTEGER" },
  { name: "md_variant_answered", type: "INTEGER" },
];

// Same guard for `site_pages`. Every upsertSitePages INSERT names the column
// migration 49 added (pub#2099), so a DB stamped past 49 without it would fail
// every smart-audit page write.
const SITE_PAGES_ALTER_COLUMNS: ReadonlyArray<{ name: string; type: string }> =
  [{ name: "not_evaluated", type: "TEXT" }];

/**
 * (pub#2099) A `site_pages.not_evaluated` cell read back. NULL (a row written
 * before the column, or a page evaluated in full), malformed JSON, or anything
 * but a non-empty array of strings reads as nothing recorded: null, never a
 * throw, so a damaged cell costs only the exact carried tally, not the audit.
 */
function parseNotEvaluated(value: unknown): string[] | null {
  if (typeof value !== "string" || value.length === 0) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return null;
  if (!parsed.every((k): k is string => typeof k === "string")) return null;
  return parsed;
}

// A nullable 0/1 column read back as an optional boolean: NULL (a row written
// before the column existed) stays absent, so it reads as unknown, not false.
function answeredFlag<K extends string>(
  key: K,
  value: unknown
): Partial<Record<K, boolean>> {
  if (value === null || value === undefined) return {};
  return { [key]: value === 1 || value === true } as Partial<
    Record<K, boolean>
  >;
}

const SCHEMA = `
-- Crawl sessions
CREATE TABLE IF NOT EXISTS crawls (
  id TEXT PRIMARY KEY,
  base_url TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  completed_at INTEGER,
  status TEXT NOT NULL,
  config TEXT NOT NULL,
  stats TEXT NOT NULL,
  -- When "self disk --prune" reclaimed this audit's data (#1912). NULL until
  -- something retires it, which is every audit unless the user asks. No
  -- backticks in here: SCHEMA is a template literal and they would close it.
  retired_at INTEGER,
  -- What the audit this crawl produced said (#1912): completed, partial,
  -- failed, blocked, or the sentinel "building" while its report is still being
  -- reconstructed. Distinct from status, which is the crawl lifecycle and says
  -- analyzed for all of them. NULL for crawls written before migration 27.
  report_status TEXT,
  -- Crawl lease (#946): which process drives this crawl and when it last said
  -- so. NULL = no lease.
  owner_pid INTEGER,
  owner_host TEXT,
  heartbeat_at INTEGER,
  -- When the sentinel building was stamped on report_status (#288); NULL if never.
  building_at INTEGER,
  -- Exact report coverage for a later database reconstruction (#1050). NULL
  -- on crawls stored before schema 36, which means "scope not recorded".
  scan_scope TEXT,
  -- The report's JavaScript shipped block (squirrelscan/repo#3397). NULL on
  -- crawls stored before schema 44, or with no script measured.
  javascript_shipped TEXT
);
-- NO index on retired_at here. SCHEMA is exec'd BEFORE runMigrations(), and on a
-- database written before migration 25 the crawls table exists WITHOUT the
-- column, so a CREATE INDEX naming it fails at open, before the migration that
-- would have added it can run, on every open, forever. It is created after the
-- column reconcile instead; see indexesAfterMigrations(). Still no backticks.

-- Pages
CREATE TABLE IF NOT EXISTS pages (
  crawl_id TEXT NOT NULL,
  url TEXT NOT NULL,
  normalized_url TEXT NOT NULL,
  final_url TEXT,
  depth INTEGER NOT NULL,
  parent_url TEXT,
  redirect_chain TEXT,
  status INTEGER NOT NULL,
  content_type TEXT,
  size_bytes INTEGER NOT NULL,
  load_time_ms INTEGER NOT NULL,
  ttfb INTEGER,
  download_time INTEGER,
  fetched_at INTEGER NOT NULL,
  etag TEXT,
  last_modified TEXT,
  content_hash TEXT NOT NULL,
  html TEXT,
  parsed_data TEXT,
  headers TEXT NOT NULL,
  security_headers TEXT NOT NULL,
  request_headers TEXT,
  fetcher_id TEXT,
  fallback_reason TEXT,
  source_hash TEXT,
  html_hash TEXT,
  PRIMARY KEY (crawl_id, normalized_url),
  FOREIGN KEY (crawl_id) REFERENCES crawls(id)
);

CREATE INDEX IF NOT EXISTS idx_pages_crawl ON pages(crawl_id);
CREATE INDEX IF NOT EXISTS idx_pages_final_url ON pages(final_url);
-- Lookups by normalized_url alone: getCachedPage's conditional-GET read, and
-- the correlated "is there a newer row for this url" the retention delete runs
-- per candidate page. The primary key leads with crawl_id, so neither could use
-- it. See migration 26 for the numbers.
CREATE INDEX IF NOT EXISTS idx_pages_url_recency ON pages(normalized_url, fetched_at);

-- Frontier (URL queue)
CREATE TABLE IF NOT EXISTS frontier (
  crawl_id TEXT NOT NULL,
  normalized_url TEXT NOT NULL,
  raw_url TEXT NOT NULL,
  depth INTEGER NOT NULL,
  parent_url TEXT,
  priority INTEGER NOT NULL,
  status TEXT NOT NULL,
  source TEXT NOT NULL,
  enqueued_at INTEGER NOT NULL,
  fetched_at INTEGER,
  retry_count INTEGER NOT NULL DEFAULT 0,
  reason TEXT,
  PRIMARY KEY (crawl_id, normalized_url),
  FOREIGN KEY (crawl_id) REFERENCES crawls(id)
);

CREATE INDEX IF NOT EXISTS idx_frontier_pending
  ON frontier(crawl_id, status, priority, enqueued_at)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_frontier_status
  ON frontier(crawl_id, status);

-- Links
CREATE TABLE IF NOT EXISTS links (
  crawl_id TEXT NOT NULL,
  href TEXT NOT NULL,
  is_internal INTEGER NOT NULL,
  status INTEGER,
  error TEXT,
  checked_at INTEGER,
  waf_blocked INTEGER,
  waf_provider TEXT,
  rate_limited INTEGER,
  unverified_reason TEXT,
  PRIMARY KEY (crawl_id, href),
  FOREIGN KEY (crawl_id) REFERENCES crawls(id)
);

CREATE INDEX IF NOT EXISTS idx_links_crawl ON links(crawl_id);
CREATE INDEX IF NOT EXISTS idx_links_unchecked ON links(crawl_id) WHERE status IS NULL;

-- Link appearances
CREATE TABLE IF NOT EXISTS link_appearances (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  crawl_id TEXT NOT NULL,
  href TEXT NOT NULL,
  page_url TEXT NOT NULL,
  anchor_text TEXT NOT NULL,
  position TEXT NOT NULL,
  rel TEXT,
  is_nofollow INTEGER NOT NULL,
  FOREIGN KEY (crawl_id) REFERENCES crawls(id)
);

CREATE INDEX IF NOT EXISTS idx_link_appearances_href
  ON link_appearances(crawl_id, href);

CREATE INDEX IF NOT EXISTS idx_link_appearances_target
  ON link_appearances(crawl_id, href);

-- Images
CREATE TABLE IF NOT EXISTS images (
  crawl_id TEXT NOT NULL,
  src TEXT NOT NULL,
  status INTEGER,
  error TEXT,
  checked_at INTEGER,
  content_type TEXT,
  size INTEGER,
  PRIMARY KEY (crawl_id, src),
  FOREIGN KEY (crawl_id) REFERENCES crawls(id)
);

CREATE INDEX IF NOT EXISTS idx_images_crawl ON images(crawl_id);

-- Image appearances
CREATE TABLE IF NOT EXISTS image_appearances (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  crawl_id TEXT NOT NULL,
  src TEXT NOT NULL,
  page_url TEXT NOT NULL,
  alt TEXT,
  width TEXT,
  height TEXT,
  is_lazy_loaded INTEGER NOT NULL,
  in_figure INTEGER NOT NULL,
  FOREIGN KEY (crawl_id) REFERENCES crawls(id)
);

CREATE INDEX IF NOT EXISTS idx_image_appearances_src
  ON image_appearances(crawl_id, src);

-- Robots.txt
CREATE TABLE IF NOT EXISTS robots_txt (
  crawl_id TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  found INTEGER NOT NULL,
  content TEXT,
  size_bytes INTEGER NOT NULL,
  sitemaps TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  -- Why the fetch produced nothing, when it did. Distinguishes a confirmed 404
  -- from a probe that never got an answer; see migration 23.
  error TEXT,
  FOREIGN KEY (crawl_id) REFERENCES crawls(id)
);

-- llms.txt + llms-full.txt root fetch
CREATE TABLE IF NOT EXISTS llms_txt (
  crawl_id TEXT PRIMARY KEY,
  llms_url TEXT NOT NULL,
  llms_found INTEGER NOT NULL,
  llms_content TEXT,
  llms_size_bytes INTEGER NOT NULL,
  full_url TEXT NOT NULL,
  full_found INTEGER NOT NULL,
  full_content TEXT,
  full_size_bytes INTEGER NOT NULL,
  fetched_at INTEGER NOT NULL,
  FOREIGN KEY (crawl_id) REFERENCES crawls(id)
);

-- Homepage markdown content-negotiation + .md variant probe
CREATE TABLE IF NOT EXISTS markdown_response (
  crawl_id TEXT PRIMARY KEY,
  negotiated_url TEXT NOT NULL,
  negotiated_content_type TEXT,
  serves_markdown INTEGER NOT NULL,
  md_variant_url TEXT NOT NULL,
  md_variant_exists INTEGER NOT NULL,
  md_variant_content_type TEXT,
  negotiated_vary TEXT,
  markdown_tokens_header TEXT,
  original_tokens_header TEXT,
  alternate_markdown_url TEXT,
  negotiated_status INTEGER,
  strict_negotiated_status INTEGER,
  strict_negotiated_content_type TEXT,
  strict_negotiation_answered INTEGER,
  md_variant_answered INTEGER,
  fetched_at INTEGER NOT NULL,
  FOREIGN KEY (crawl_id) REFERENCES crawls(id)
);

-- AX: fixed-list well-known/agent-file probes (JSON blob per crawl)
CREATE TABLE IF NOT EXISTS agent_well_known (
  crawl_id TEXT PRIMARY KEY,
  probes TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  FOREIGN KEY (crawl_id) REFERENCES crawls(id)
);

-- AX: homepage access probes under browser + GPTBot + Claude-User UAs
CREATE TABLE IF NOT EXISTS agent_access (
  crawl_id TEXT PRIMARY KEY,
  probes TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  FOREIGN KEY (crawl_id) REFERENCES crawls(id)
);

-- AX: robots.txt-derived RSL licensing fetch
CREATE TABLE IF NOT EXISTS agent_rsl (
  crawl_id TEXT PRIMARY KEY,
  license_urls TEXT NOT NULL,
  robots_has_license INTEGER NOT NULL,
  link_header_present INTEGER NOT NULL,
  documents TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  FOREIGN KEY (crawl_id) REFERENCES crawls(id)
);

-- Sitemaps
CREATE TABLE IF NOT EXISTS sitemaps (
  crawl_id TEXT NOT NULL,
  url TEXT NOT NULL,
  type TEXT NOT NULL,
  url_count INTEGER NOT NULL,
  child_sitemaps TEXT NOT NULL,
  errors TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  is_news_sitemap INTEGER,
  PRIMARY KEY (crawl_id, url),
  FOREIGN KEY (crawl_id) REFERENCES crawls(id)
);

CREATE INDEX IF NOT EXISTS idx_sitemaps_crawl ON sitemaps(crawl_id);

-- Sitemap URLs
CREATE TABLE IF NOT EXISTS sitemap_urls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  crawl_id TEXT NOT NULL,
  sitemap_url TEXT NOT NULL,
  loc TEXT NOT NULL,
  lastmod TEXT,
  changefreq TEXT,
  priority REAL,
  images TEXT,
  images_truncated INTEGER,
  FOREIGN KEY (crawl_id) REFERENCES crawls(id)
);

CREATE INDEX IF NOT EXISTS idx_sitemap_urls_sitemap
  ON sitemap_urls(crawl_id, sitemap_url);

-- Rule results
CREATE TABLE IF NOT EXISTS rule_results (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  crawl_id TEXT NOT NULL,
  page_url TEXT NOT NULL,
  rule_id TEXT NOT NULL,
  check_name TEXT NOT NULL,
  status TEXT NOT NULL,
  message TEXT NOT NULL,
  value TEXT,
  expected TEXT,
  component_occurrences TEXT,
  component_evidence TEXT,
  site_resource_occurrences TEXT,
  site_resource_evidence TEXT,
  observation TEXT,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (crawl_id) REFERENCES crawls(id)
);

CREATE INDEX IF NOT EXISTS idx_rule_results_crawl ON rule_results(crawl_id);
CREATE INDEX IF NOT EXISTS idx_rule_results_page ON rule_results(crawl_id, page_url);

-- Resource size checks
CREATE TABLE IF NOT EXISTS resource_sizes (
  crawl_id TEXT NOT NULL,
  type TEXT NOT NULL,
  url TEXT NOT NULL,
  status INTEGER,
  error TEXT,
  content_type TEXT,
  size_bytes INTEGER,
  source_pages TEXT NOT NULL,
  content_encoding TEXT,
  transfer_bytes INTEGER,
  cache_control TEXT,
  etag TEXT,
  last_modified TEXT,
  vary TEXT,
  cache_reason TEXT,
  natural_width INTEGER,
  natural_height INTEGER,
  animated INTEGER,
  PRIMARY KEY (crawl_id, type, url),
  FOREIGN KEY (crawl_id) REFERENCES crawls(id)
);

CREATE INDEX IF NOT EXISTS idx_resource_sizes_crawl
  ON resource_sizes(crawl_id, type);

-- Covers the getCachedResources() cross-crawl anti-join (#107):
-- correlate prior records by (type, url) + tie-break on crawl_id.
CREATE INDEX IF NOT EXISTS idx_resource_sizes_lookup
  ON resource_sizes(type, url, crawl_id);

-- First-party scripts an audit kept in the content store (#1255), opt-in
-- ([storage] store_scripts). One row per script URL: the content hash (the body
-- lives in the content store, shared by every identical bundle), or why it was
-- skipped, with its size. source_pages is a JSON array of the page URLs that
-- load it, so "a page and its bundles" can be rebuilt offline.
CREATE TABLE IF NOT EXISTS crawl_scripts (
  crawl_id TEXT NOT NULL,
  url TEXT NOT NULL,
  content_hash TEXT,
  size_bytes INTEGER,
  status TEXT NOT NULL,
  skip_reason TEXT,
  source_pages TEXT NOT NULL,
  final_url TEXT,
  PRIMARY KEY (crawl_id, url),
  FOREIGN KEY (crawl_id) REFERENCES crawls(id)
);

-- What the script fetch left out: scripts the pages reference past the fetch
-- limit were never requested, so they have no row above (#1255).
CREATE TABLE IF NOT EXISTS crawl_scripts_summary (
  crawl_id TEXT PRIMARY KEY,
  fetch_limit INTEGER,
  dropped_by_limit INTEGER NOT NULL,
  FOREIGN KEY (crawl_id) REFERENCES crawls(id)
);

-- Sitemap URL status cache
CREATE TABLE IF NOT EXISTS sitemap_url_statuses (
  crawl_id TEXT NOT NULL,
  url TEXT NOT NULL,
  status INTEGER,
  error TEXT,
  rate_limited INTEGER,
  PRIMARY KEY (crawl_id, url),
  FOREIGN KEY (crawl_id) REFERENCES crawls(id)
);

-- Smart audits: site-scoped (cross-crawl) per-page finding store (#110)
CREATE TABLE IF NOT EXISTS page_findings (
  site_key TEXT NOT NULL,
  normalized_url TEXT NOT NULL,
  rule_id TEXT NOT NULL,
  check_name TEXT NOT NULL,
  locator TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL,
  severity TEXT NOT NULL,
  message TEXT NOT NULL,
  value TEXT,
  expected TEXT,
  payload TEXT,
  fingerprint TEXT NOT NULL,
  first_seen_at INTEGER NOT NULL,
  last_seen_crawl_id TEXT NOT NULL,
  last_seen_at INTEGER NOT NULL,
  provenance TEXT NOT NULL,
  state TEXT NOT NULL,
  PRIMARY KEY (site_key, normalized_url, rule_id, check_name, locator)
);

CREATE INDEX IF NOT EXISTS idx_page_findings_site ON page_findings(site_key);

-- Smart audits: site-scoped known-page registry (#110)
CREATE TABLE IF NOT EXISTS site_pages (
  site_key TEXT NOT NULL,
  normalized_url TEXT NOT NULL,
  last_status INTEGER NOT NULL,
  state TEXT NOT NULL,
  last_seen_crawl_id TEXT NOT NULL,
  last_seen_at INTEGER NOT NULL,
  -- JSON array of "ruleId|checkName" the page's last crawl did not evaluate (pub#2099)
  not_evaluated TEXT,
  PRIMARY KEY (site_key, normalized_url)
);

CREATE INDEX IF NOT EXISTS idx_site_pages_site ON site_pages(site_key);

-- Project-scoped key/value meta (sticky user-agent, #875)
CREATE TABLE IF NOT EXISTS project_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Page-features accumulator: one row/URL of the per-page scalars site rules
-- read, so streaming rules query bounded SQL aggregates instead of holding
-- every parsed page resident (#1022). Purely additive, nothing reads it yet.
CREATE TABLE IF NOT EXISTS page_features (
  crawl_id TEXT NOT NULL,
  normalized_url TEXT NOT NULL,
  status INTEGER NOT NULL,
  depth INTEGER NOT NULL,
  title TEXT,
  title_hash TEXT,
  description TEXT,
  desc_hash TEXT,
  content_hash TEXT,
  word_count INTEGER,
  page_type TEXT,
  schema_types TEXT,
  robots_noindex INTEGER,
  canonical TEXT,
  visible_author INTEGER,
  visible_date INTEGER,
  transfer_bytes INTEGER,
  template_fp TEXT,
  secret_hits INTEGER,
  meta_noindex INTEGER,
  indexable_reasons TEXT,
  rich_result_types TEXT,
  nap_name TEXT,
  nap_phones TEXT,
  nap_phone_formats TEXT,
  nap_address TEXT,
  nap_address_format TEXT,
  nap_tel_link INTEGER,
  nap_mailto_link INTEGER,
  favicon_href TEXT,
  theme_color TEXT,
  og_image TEXT,
  report_scalars TEXT,
  hreflang_alternates TEXT,
  reading_level INTEGER,
  terminology_variants TEXT,
  nav_link_set TEXT,
  content_simhash TEXT,
  PRIMARY KEY (crawl_id, normalized_url),
  FOREIGN KEY (crawl_id) REFERENCES crawls(id)
);

-- Per-page rule-result cache (#1990): what the streamed page-rule loop produced
-- for one page, so a later audit whose inputs are unchanged can replay it instead
-- of re-parsing the page and re-running its rules. One row per page per crawl,
-- retired with the crawl by retireCrawls: the newest audit always holds a
-- complete copy, so pruning older audits never makes the next one cold.
CREATE TABLE IF NOT EXISTS page_rule_cache (
  crawl_id TEXT NOT NULL,
  normalized_url TEXT NOT NULL,
  -- The full input tuple, hashed: exact HTML bytes, every page field the rules
  -- read, and the run context (rules version, rule selection + options, the
  -- three SiteData fields page rules touch). Sufficient on its own to identify
  -- an entry, because the page's own url is one of the hashed inputs.
  cache_key TEXT NOT NULL,
  -- gzipped JSON of the encoded entry. Gzip because the uncompressed per-page
  -- checks are ~30 KB and this table would otherwise add a quarter to project.db.
  payload BLOB NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (crawl_id, normalized_url),
  FOREIGN KEY (crawl_id) REFERENCES crawls(id)
);

-- The lookup: newest entry for a key, across crawls. created_at DESC is in the
-- index so a hit is a single index seek and never a scan of a url's history
-- (#1908, nothing here may grow a per-audit full scan).
CREATE INDEX IF NOT EXISTS idx_page_rule_cache_key
  ON page_rule_cache(cache_key, created_at DESC);

-- The structured entity map (#2091): the site's own JSON-LD, collapsed across
-- every page into one graph, written once per audit by both squirrel audit
-- and squirrel analyze. Three tables rather than one JSON blob so a later
-- query can ask "which pages declare this entity" without parsing the document.
-- Retired with the crawl: recomputable from the pages by definition.
CREATE TABLE IF NOT EXISTS entities (
  crawl_id TEXT NOT NULL,
  -- The identity the builder settled on: id:<resolved @id>, a synthetic
  -- syn:<type>|<discriminator>, or a per-page anon: key.
  key TEXT NOT NULL,
  -- The resolved @id, or NULL when the site declared none. Indexed: "what
  -- declares this id" is the question the dangling-reference finding asks.
  entity_id TEXT,
  types TEXT NOT NULL,          -- JSON array, first entry is the primary type
  name TEXT,
  properties TEXT NOT NULL,     -- JSON object, the nine consistency properties
  occurrences INTEGER NOT NULL, -- declarations across the crawl, not pages
  page_count INTEGER NOT NULL,  -- distinct declaring pages, uncapped
  conflicts TEXT NOT NULL,      -- JSON array of {property, values[]}
  dangling_refs INTEGER NOT NULL,
  page_local INTEGER NOT NULL,  -- 1 when the entity describes one page
  PRIMARY KEY (crawl_id, key),
  FOREIGN KEY (crawl_id) REFERENCES crawls(id)
);
CREATE INDEX IF NOT EXISTS idx_entities_id ON entities(crawl_id, entity_id);

-- One typed reference between two entities. target is an entities.key; when
-- dangling is 1 no row in entities has it, which IS the finding.
CREATE TABLE IF NOT EXISTS entity_edges (
  crawl_id TEXT NOT NULL,
  source TEXT NOT NULL,
  predicate TEXT NOT NULL,
  target TEXT NOT NULL,
  dangling INTEGER NOT NULL,
  occurrences INTEGER NOT NULL,
  -- JSON array of the pages making the reference, capped as the document caps
  -- it, with the remainder in more_pages. NULL on a row written before
  -- migration 31: not recorded, which is not the same as no pages.
  pages TEXT,
  more_pages INTEGER,
  PRIMARY KEY (crawl_id, source, predicate, target),
  FOREIGN KEY (crawl_id) REFERENCES crawls(id)
);
CREATE INDEX IF NOT EXISTS idx_entity_edges_target ON entity_edges(crawl_id, target);

-- One row per crawl whose entity map was written (#2105). Zero entity rows is
-- both "a site that declares no JSON-LD" and "a crawl that never wrote a map";
-- this row is what tells them apart.
CREATE TABLE IF NOT EXISTS entity_map_runs (
  crawl_id TEXT PRIMARY KEY,
  written_at INTEGER NOT NULL,
  FOREIGN KEY (crawl_id) REFERENCES crawls(id)
);

-- Per-page figures the entity tables cannot rebuild (#2105): declarations
-- BEFORE collapsing, and the keys a page references without declaring. Only
-- pages with a declaration or a reference have a row; on a crawl in
-- entity_map_runs a missing row means zero and none.
CREATE TABLE IF NOT EXISTS entity_map_pages (
  crawl_id TEXT NOT NULL,
  normalized_url TEXT NOT NULL,
  entity_count INTEGER NOT NULL,
  refs TEXT NOT NULL,           -- JSON array of node keys
  PRIMARY KEY (crawl_id, normalized_url),
  FOREIGN KEY (crawl_id) REFERENCES crawls(id)
);

-- Entity x page. The document caps a node's pages[] for size; this table does
-- not, so "every page that declares this Organization" is answerable in full.
CREATE TABLE IF NOT EXISTS entity_occurrences (
  crawl_id TEXT NOT NULL,
  key TEXT NOT NULL,
  normalized_url TEXT NOT NULL,
  PRIMARY KEY (crawl_id, key, normalized_url),
  FOREIGN KEY (crawl_id) REFERENCES crawls(id)
);
CREATE INDEX IF NOT EXISTS idx_entity_occurrences_url
  ON entity_occurrences(crawl_id, normalized_url);

-- Duplicate-title / -description / -content grouping (GROUP BY hash within a crawl).
CREATE INDEX IF NOT EXISTS idx_page_features_title_hash
  ON page_features(crawl_id, title_hash);
CREATE INDEX IF NOT EXISTS idx_page_features_desc_hash
  ON page_features(crawl_id, desc_hash);
CREATE INDEX IF NOT EXISTS idx_page_features_content_hash
  ON page_features(crawl_id, content_hash);
-- Template clustering (GROUP BY template_fp within a crawl).
CREATE INDEX IF NOT EXISTS idx_page_features_template
  ON page_features(crawl_id, template_fp);
-- pagesByType lookups: crawl_id + page_type filter, normalized_url order.
CREATE INDEX IF NOT EXISTS idx_page_features_type
  ON page_features(crawl_id, page_type, normalized_url);
`;

// gzip a payload into a buffer bun:sqlite will bind as a BLOB. Wrapped so the
// `Uint8Array<ArrayBufferLike>` bun's gzipSync returns is narrowed once, here,
// rather than at every call site.
//
// LEVEL 1, not the default 6. This runs once per page on every COLD audit, which
// is the run that gets nothing back from the cache, so its cost is the one paid
// by a first-time user. Level 1 is several times faster and the rows are retired
// with their crawl, so the extra bytes live no longer than the audit does, the
// wrong end of the trade to optimise.
function gzipped(payload: string): Uint8Array<ArrayBuffer> {
  const out = Bun.gzipSync(Buffer.from(payload), { level: 1 });
  return new Uint8Array(
    out.buffer as ArrayBuffer,
    out.byteOffset,
    out.byteLength
  );
}

// Conservative hardcoded compaction bounds (#197). No squirrel.toml surface in
// v1, these are the only defaults `compactFindings` uses unless a test overrides.
const COMPACT_DEFAULT_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000; // ~90 days
const COMPACT_DEFAULT_MAX_TERMINAL_FINDINGS = 5000;

// Bounded-aggregate caps for the page_features read API (#1022). Site rules
// pre-materialize duplicate/template groups, so the result must never grow
// O(pages): the CTE bounds the number of groups and the ROW_NUMBER filter bounds
// the URLs sampled per group. Method callers can override for tests.
const PAGE_FEATURE_DEFAULT_MAX_GROUPS = 1000;
const PAGE_FEATURE_DEFAULT_MAX_URLS_PER_GROUP = 200;
// Default page size for the getPageFeaturesPage keyset cursor.
const PAGE_FEATURE_DEFAULT_PAGE_SIZE = 500;

// Injection-safe whitelist mapping the typed duplicate-scan field to fixed
// column names. The raw `field` is NEVER interpolated into SQL, only these
// constant column names / the NULL literal are ever spliced into the query.
const DUP_FIELD_COLUMNS: Record<
  PageFeatureDuplicateField,
  { hash: string; value: string }
> = {
  title: { hash: "title_hash", value: "title" },
  description: { hash: "desc_hash", value: "description" },
  // Content-hash groups carry no scalar text sample.
  content: { hash: "content_hash", value: "NULL" },
};

// Keep at most `perHostLimit` rows per host, preserving priority order (#440).
// Single-host windows are returned untouched: capping there would only defer
// rows to the next pop (extra churn) without any diversity gain. Tradeoff: this
// only narrows the existing priority window, it never widens the SELECT to
// backfill, so a skewed multi-host batch can come back under `count` (the next
// pop continues from where this one stopped).
function capBatchPerHost(
  candidates: Record<string, unknown>[],
  perHostLimit?: number
): Record<string, unknown>[] {
  if (
    perHostLimit === undefined ||
    perHostLimit <= 0 ||
    candidates.length <= perHostLimit
  ) {
    return candidates;
  }

  const hosts = candidates.map((row) =>
    urlHostKey(row.normalized_url as string)
  );
  if (new Set(hosts).size <= 1) return candidates;

  const perHost = new Map<string, number>();
  const kept: Record<string, unknown>[] = [];
  for (let i = 0; i < candidates.length; i++) {
    const host = hosts[i]!;
    const seen = perHost.get(host) ?? 0;
    if (seen >= perHostLimit) continue;
    perHost.set(host, seen + 1);
    kept.push(candidates[i]!);
  }
  return kept;
}

export class SQLiteStorage implements CrawlStorage {
  /**
   * Told about each status write the transition table refused (#1659): a debug aid and a test hook.
   * A refused write is never an error, so nothing else reports it.
   */
  onIgnoredTransition?: (info: {
    kind: "crawl" | "frontier";
    id: string;
    from: string;
    to: string;
  }) => void;
  private db: Database | null = null;
  private readonly path: string;
  /** The database file, for a second connection (the crawl lease heartbeat). */
  get dbPath(): string {
    return this.path;
  }
  private readonly contentStore: ContentStoreAdapter | null;
  /**
   * URLs whose cached entry was skipped because the content store had evicted
   * its body (#2342). See {@link getCachedPage}.
   */
  private readonly evictedCacheEntries = new Set<string>();
  /**
   * Clock, host name and pid probe behind the crawl-lease verdict (#946).
   * Replaceable so a test can put a crawl on another host or move the clock.
   */
  leaseEnv: LeaseEnv = REAL_LEASE_ENV;

  constructor(path: string = ":memory:", contentStore?: ContentStoreAdapter) {
    this.path = path;
    this.contentStore = contentStore ?? null;
  }

  /**
   * Execute a function within a SQLite transaction
   * Commits on success, rolls back on error
   */
  transaction<T>(fn: () => T): Effect.Effect<T, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const txn = db.transaction(() => fn());
        return txn();
      },
      catch: (e) => StorageError.write(e),
    });
  }

  // Lifecycle
  init(): Effect.Effect<void, StorageError, never> {
    return Effect.try({
      try: () => {
        // Owner-only before the first open, so the file never exists wider (#1268).
        if (this.path !== ":memory:") restrictToOwner(this.path);
        // busy_timeout first, and IMMEDIATE write transactions (#1226).
        this.db = openSqlite(this.path);
        enableWal(this.db);
        this.db.exec("PRAGMA wal_autocheckpoint = 1000"); // Checkpoint every 1000 pages to limit WAL growth
        this.db.exec("PRAGMA synchronous = NORMAL");
        this.db.exec("PRAGMA cache_size = -64000"); // 64MB cache
        this.db.exec("PRAGMA temp_store = MEMORY");
        this.db.exec(SCHEMA);
        this.runMigrations();
      },
      catch: (e) => StorageError.init(e),
    });
  }

  /**
   * Run pending schema migrations
   */
  private runMigrations(): void {
    const db = this.getDb();

    // Create schema_version table if it doesn't exist
    db.exec(`
      CREATE TABLE IF NOT EXISTS schema_version (
        version INTEGER PRIMARY KEY
      )
    `);

    // Get current version (0 if table is empty = fresh install with new schema)
    const row = db
      .prepare("SELECT version FROM schema_version LIMIT 1")
      .get() as { version: number } | undefined;

    // If no version row exists, check if pages table has old schema
    let currentVersion: number;
    if (!row) {
      // Check if pages table exists (has any columns)
      const tableInfo = db.prepare("PRAGMA table_info(pages)").all();
      if (tableInfo.length > 0) {
        // Existing DB without schema_version - run all migrations from v1
        // Duplicate-column guards will skip already-applied migrations
        currentVersion = 1;
      } else {
        // Fresh install
        currentVersion = SCHEMA_VERSION;
      }
    } else {
      currentVersion = row.version;
    }

    // Run migrations + version update in a transaction
    // If process crashes mid-migration, transaction rolls back and we retry next time
    if (currentVersion < SCHEMA_VERSION) {
      db.exec("BEGIN IMMEDIATE");
      try {
        for (let v = currentVersion + 1; v <= SCHEMA_VERSION; v++) {
          const statements = MIGRATIONS[v];
          if (statements) {
            for (const sql of statements) {
              try {
                db.exec(sql);
              } catch (e) {
                // Only ignore "duplicate column" errors (idempotent)
                // Rethrow everything else (locked DB, permissions, disk full, etc.)
                const msg = e instanceof Error ? e.message : String(e);
                if (!msg.includes("duplicate column name")) {
                  throw e;
                }
              }
            }
          }
        }

        // Update version only after all migrations succeed
        db.exec("DELETE FROM schema_version");
        db.prepare("INSERT INTO schema_version (version) VALUES (?)").run(
          SCHEMA_VERSION
        );

        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    }

    // Self-heal: re-add any ALTER-added column a version-number collision
    // skipped. Runs unconditionally (PRAGMA table_info is the source of truth,
    // not the schema_version counter), so a DB stuck at the current version
    // with a missing column recovers instead of throwing on every write. See
    // PAGES_ALTER_COLUMNS, SITEMAPS_ALTER_COLUMNS and ROBOTS_TXT_ALTER_COLUMNS.
    this.reconcilePagesColumns();
    this.reconcileColumns("sitemaps", SITEMAPS_ALTER_COLUMNS);
    this.reconcileColumns("robots_txt", ROBOTS_TXT_ALTER_COLUMNS);
    this.reconcileColumns("links", LINKS_ALTER_COLUMNS);
    this.reconcileColumns(
      "sitemap_url_statuses",
      SITEMAP_URL_STATUSES_ALTER_COLUMNS
    );
    this.reconcileColumns("sitemap_urls", SITEMAP_URLS_ALTER_COLUMNS);
    this.reconcileColumns("crawls", CRAWLS_ALTER_COLUMNS);
    this.reconcileColumns("entity_edges", ENTITY_EDGES_ALTER_COLUMNS);
    this.reconcileColumns("resource_sizes", RESOURCE_SIZES_ALTER_COLUMNS);
    this.reconcileColumns("page_features", PAGE_FEATURES_ALTER_COLUMNS);
    this.reconcileColumns("rule_results", RULE_RESULTS_ALTER_COLUMNS);
    this.reconcileColumns("markdown_response", MARKDOWN_RESPONSE_ALTER_COLUMNS);
    this.reconcileColumns("site_pages", SITE_PAGES_ALTER_COLUMNS);
    this.indexesAfterMigrations();
  }

  /**
   * Indexes over columns an ALTER migration added, created once the column is
   * certainly there.
   *
   * These cannot live in SCHEMA: it is exec'd before `runMigrations()`, so on a
   * database written before the column existed the CREATE INDEX throws at open
   * and the migration that would have fixed it never runs. And they cannot live
   * in MIGRATIONS alone either, because a FRESH database is stamped at the
   * current version and runs no migrations at all. After the reconcile is the
   * one point where both are true.
   */
  private indexesAfterMigrations(): void {
    const db = this.getDb();
    // One entry per RETIRED audit rather than one per audit: retention asks
    // "has anything here been retired" on every pass that deletes (#1912).
    db.exec(
      `CREATE INDEX IF NOT EXISTS idx_crawls_retired ON crawls(retired_at) WHERE retired_at IS NOT NULL`
    );
    // The complement, for the candidate query retention runs on every audit.
    // Partial on the same column from the other side, so it holds one entry per
    // audit still in play rather than one per audit ever run, and its order is
    // the order that query asks for: no temp b-tree, and the walk is bounded by
    // the window instead of by the history.
    db.exec(
      `CREATE INDEX IF NOT EXISTS idx_crawls_retention ON crawls(started_at) WHERE retired_at IS NULL`
    );
  }

  /**
   * Add any expected `pages` column that is missing, regardless of the recorded
   * schema version. Guards against migration renumbering collisions that leave
   * a DB recorded as current but missing a column the INSERT references, which
   * otherwise fails every page write and stores 0 pages. Idempotent and cheap
   * (one PRAGMA read + at most one ALTER per missing column).
   */
  private reconcilePagesColumns(): void {
    this.reconcileColumns("pages", PAGES_ALTER_COLUMNS);
  }

  private reconcileColumns(
    table:
      | "pages"
      | "sitemaps"
      | "sitemap_urls"
      | "robots_txt"
      | "links"
      | "sitemap_url_statuses"
      | "crawls"
      | "entity_edges"
      | "resource_sizes"
      | "page_features"
      | "rule_results"
      | "markdown_response"
      | "site_pages",
    columns: ReadonlyArray<{ name: string; type: string }>
  ): void {
    const db = this.getDb();
    const existing = new Set(
      (
        db.prepare(`PRAGMA table_info(${table})`).all() as Array<{
          name: string;
        }>
      ).map((c) => c.name)
    );
    // No table yet (shouldn't happen, SCHEMA creates it first) → nothing to
    // reconcile; a fresh CREATE TABLE already has every column.
    if (existing.size === 0) return;

    for (const col of columns) {
      if (existing.has(col.name)) continue;
      try {
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${col.name} ${col.type}`);
      } catch (e) {
        // Idempotent: tolerate a concurrent add; surface anything else.
        const msg = e instanceof Error ? e.message : String(e);
        if (!msg.includes("duplicate column name")) throw e;
      }
    }
  }

  close(): Effect.Effect<void, StorageError, never> {
    return Effect.try({
      try: () => {
        if (this.db) {
          this.db.close();
          this.db = null;
        }
      },
      catch: (e) => StorageError.close(e),
    });
  }

  private getDb(): Database {
    if (!this.db) {
      throw new Error("Database not initialized");
    }
    return this.db;
  }

  // Crawl session
  createCrawl(
    metadata: Omit<CrawlMetadata, "id">
  ): Effect.Effect<string, StorageError, never> {
    return Effect.try({
      try: () => {
        const id = randomUUID();
        const db = this.getDb();
        const stmt = db.prepare(`
          INSERT INTO crawls (id, base_url, seed_url, original_url, started_at, completed_at, status, config, stats, scan_scope)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        stmt.run(
          id,
          metadata.baseUrl,
          metadata.seedUrl ?? null,
          metadata.originalUrl ?? null,
          metadata.startedAt,
          metadata.completedAt ?? null,
          metadata.status,
          JSON.stringify(metadata.config),
          JSON.stringify(metadata.stats),
          metadata.scanScope ? JSON.stringify(metadata.scanScope) : null
        );
        return id;
      },
      catch: (e) => StorageError.write(e),
    });
  }

  getCrawl(
    id: string
  ): Effect.Effect<CrawlMetadata | null, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.query("SELECT * FROM crawls WHERE id = ?");
        const row = stmt.get(id) as Record<string, unknown> | undefined;
        if (!row) return null;
        return this.rowToCrawlMetadata(row);
      },
      catch: (e) => StorageError.read(e),
    });
  }

  updateCrawl(
    id: string,
    updates: Partial<Omit<CrawlMetadata, "id">>
  ): Effect.Effect<void, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const sets: string[] = [];
        const values: unknown[] = [];

        if (updates.baseUrl !== undefined) {
          sets.push("base_url = ?");
          values.push(updates.baseUrl);
        }
        if (updates.seedUrl !== undefined) {
          sets.push("seed_url = ?");
          values.push(updates.seedUrl);
        }
        if (updates.originalUrl !== undefined) {
          sets.push("original_url = ?");
          values.push(updates.originalUrl);
        }
        if (updates.startedAt !== undefined) {
          sets.push("started_at = ?");
          values.push(updates.startedAt);
        }
        if (updates.completedAt !== undefined) {
          sets.push("completed_at = ?");
          values.push(updates.completedAt);
        }
        if (updates.status !== undefined) {
          sets.push("status = ?");
          values.push(updates.status);
        }
        if (updates.config !== undefined) {
          sets.push("config = ?");
          values.push(JSON.stringify(updates.config));
        }
        if (updates.stats !== undefined) {
          sets.push("stats = ?");
          values.push(JSON.stringify(updates.stats));
        }
        if (updates.scanScope !== undefined) {
          sets.push("scan_scope = ?");
          values.push(JSON.stringify(updates.scanScope));
        }
        if (updates.javascript !== undefined) {
          sets.push("javascript_shipped = ?");
          values.push(JSON.stringify(updates.javascript));
        }

        if (sets.length > 0) {
          values.push(id);
          // Cached, and safe to cache even though the SQL is built here. The
          // cache is keyed by TEXT and `sets` is drawn from ten fixed
          // optional columns in a fixed order, so there are at most 1,023
          // distinct texts however a caller mixes them.
          //
          // The hazard is not an unbounded cache. On Bun 1.3.14 the cache holds
          // the first 20 texts PER DATABASE and NEVER EVICTS, so a statement
          // that gets in stays in and one that arrives late never gets in at
          // all: it recompiles on every call, forever and silently. Measured on
          // a fresh database, 25 distinct texts, then three passes over the
          // same 25, gave 15 compilations rather than 0, which is the five that
          // never made it, three times each.
          //
          // So many shapes here would not evict anything already cached; they
          // would fill the remaining slots and starve whatever is converted
          // next. `Database.MAX_QUERY_CACHE_SIZE` raises the limit (30 caches
          // all 25), but the default is what ships. The crawl loop writes only
          // `stats`, once per page (#1911).
          //
          // #1659: a write that carries a status is checked against the transition
          // table INSIDE the statement, so the check and the write are one step. The
          // allowed-from list is a bound parameter (`,a,b,`), not part of the text, so
          // the statement text, and the cache above, are the same with or without it.
          // A write the table does not allow changes nothing, the other columns it
          // carried included.
          const allowedFrom =
            updates.status !== undefined
              ? crawlStatusAllowedFrom(updates.status)
              : null;
          const stmt = db.query(
            `UPDATE crawls SET ${sets.join(", ")} WHERE id = ? AND ${CRAWL_STATUS_GUARD_SQL}`
          );
          const result = stmt.run(
            ...(values as (string | number | null)[]),
            allowedFrom,
            allowedFrom
          );
          if (updates.status !== undefined && result.changes === 0) {
            const row = db
              .query("SELECT status FROM crawls WHERE id = ?")
              .get(id) as { status: string } | undefined;
            // A missing crawl is the same quiet no-op it always was; an existing one
            // refused the move.
            if (row) {
              this.onIgnoredTransition?.({
                kind: "crawl",
                id,
                from: row.status,
                to: updates.status,
              });
            }
          }
        }
      },
      catch: (e) => StorageError.write(e),
    });
  }

  listCrawls(
    limit?: number
  ): Effect.Effect<CrawlMetadata[], StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        let query = "SELECT * FROM crawls ORDER BY started_at DESC";
        if (limit !== undefined) {
          query += ` LIMIT ${limit}`;
        }
        const stmt = db.prepare(query);
        const rows = stmt.all() as Record<string, unknown>[];
        return rows.map((row) => this.rowToCrawlMetadata(row));
      },
      catch: (e) => StorageError.read(e),
    });
  }

  private safeJsonParse<T>(json: string, fallback: T): T {
    try {
      return JSON.parse(json) as T;
    } catch {
      return fallback;
    }
  }

  /**
   * Map a resource_sizes row to a ResourceSizeRecord, validating the
   * persisted-string fields rather than trusting a bare cast (#107):
   * `type` falls back to "image" if unknown, and `cache_reason` is checked
   * against the known CacheHitReason set (anything else → null).
   */
  private rowToResourceSizeRecord(
    row: Record<string, unknown>
  ): ResourceSizeRecord {
    const type = row.type === "css" ? "css" : "image";
    const rawReason = row.cache_reason as string | null;
    const cacheReason = isCacheHitReason(rawReason) ? rawReason : null;
    return {
      type,
      url: row.url as string,
      status: (row.status as number | null) ?? null,
      error: (row.error as string | null) ?? null,
      contentType: (row.content_type as string | null) ?? null,
      sizeBytes: (row.size_bytes as number | null) ?? null,
      sourcePages: this.safeJsonParse(
        row.source_pages as string,
        [] as string[]
      ),
      contentEncoding: (row.content_encoding as string | null) ?? null,
      transferBytes: (row.transfer_bytes as number | null) ?? null,
      cacheControl: (row.cache_control as string | null) ?? null,
      etag: (row.etag as string | null) ?? null,
      lastModified: (row.last_modified as string | null) ?? null,
      vary: (row.vary as string | null) ?? null,
      cacheReason,
      naturalWidth: (row.natural_width as number | null) ?? null,
      naturalHeight: (row.natural_height as number | null) ?? null,
      animated: row.animated == null ? null : row.animated === 1,
    };
  }

  private rowToCrawlMetadata(row: Record<string, unknown>): CrawlMetadata {
    return {
      id: row.id as string,
      baseUrl: row.base_url as string,
      seedUrl: (row.seed_url as string | null) ?? undefined,
      originalUrl: (row.original_url as string | null) ?? undefined,
      startedAt: row.started_at as number,
      completedAt: (row.completed_at as number | null) ?? undefined,
      status: row.status as CrawlMetadata["status"],
      retiredAt: (row.retired_at as number | null) ?? undefined,
      config: this.safeJsonParse(
        row.config as string,
        {} as CrawlMetadata["config"]
      ),
      stats: this.safeJsonParse(row.stats as string, {
        pagesTotal: 0,
        pagesFetched: 0,
        pagesFailed: 0,
        pagesSkipped: 0,
        pagesUnchanged: 0,
        linksTotal: 0,
        imagesTotal: 0,
        bytesTotal: 0,
        avgLoadTimeMs: 0,
      }),
      scanScope:
        typeof row.scan_scope === "string"
          ? this.safeJsonParse(
              row.scan_scope,
              undefined as CrawlMetadata["scanScope"]
            )
          : undefined,
      javascript:
        typeof row.javascript_shipped === "string"
          ? this.safeJsonParse(
              row.javascript_shipped,
              undefined as CrawlMetadata["javascript"]
            )
          : undefined,
    };
  }

  // Pages
  upsertPage(
    crawlId: string,
    page: PageRecord
  ): Effect.Effect<void, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();

        // When content store is available, store HTML externally for deduplication + compression.
        // When not available (cloud), store HTML inline in the DB.
        let htmlToStore: string | null = page.html;
        let contentHashToStore = page.contentHash;
        // The EXACT-bytes hash of the HTML (#1990), distinct from
        // `content_hash`, which is whitespace-NORMALIZED so the incremental
        // crawler can call a reformatted page unchanged. Written only on the
        // content-store path, where it costs nothing: the store is
        // content-addressed by `sha256(bytes)`, so `put` has already computed
        // it. Without a store (the cloud, which inlines HTML in the DB and has
        // no project.db to cache into) it stays NULL rather than paying a second
        // hash over every page on the path #1862 made memory-critical, a NULL
        // means "this page does not participate in the rule-result cache", which
        // is the safe answer, never a wrong one.
        let exactHtmlHash: string | null = null;
        if (page.html && this.contentStore) {
          const htmlHash = this.contentStore.put(page.html, "text/html");
          contentHashToStore = htmlHash;
          exactHtmlHash = htmlHash;
          htmlToStore = null; // HTML is in content-store, not local DB
        }

        // Cached: once per crawled page (#1911). See the census in
        // scripts/statement-compile-census.ts for why this one and not the
        // other ninety.
        const stmt = db.query(`
          INSERT OR REPLACE INTO pages (
            crawl_id, url, normalized_url, final_url, depth, parent_url,
            redirect_chain, status, content_type, size_bytes, load_time_ms, ttfb, download_time, fetched_at,
            etag, last_modified, content_hash, html, parsed_data, headers, security_headers, request_headers,
            fetcher_id, fallback_reason, source_hash, html_hash
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        stmt.run(
          crawlId,
          page.url,
          page.normalizedUrl,
          page.finalUrl,
          page.depth,
          page.parentUrl ?? null,
          page.redirectChain ? JSON.stringify(page.redirectChain) : null,
          page.status,
          page.contentType,
          page.sizeBytes,
          page.loadTimeMs,
          page.ttfb ?? null,
          page.downloadTime ?? null,
          page.fetchedAt,
          page.etag,
          page.lastModified,
          contentHashToStore, // Use HTML hash for retrieval
          htmlToStore, // null - HTML stored in content-store
          page.parsedData,
          JSON.stringify(page.headers),
          JSON.stringify(page.securityHeaders),
          page.requestHeaders ? JSON.stringify(page.requestHeaders) : null,
          page.fetcherId ?? null,
          page.fallbackReason ?? null,
          page.sourceHash ?? null,
          exactHtmlHash
        );
      },
      catch: (e) => StorageError.write(e),
    });
  }

  getPage(
    crawlId: string,
    normalizedUrl: string
  ): Effect.Effect<PageRecord | null, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare(
          "SELECT * FROM pages WHERE crawl_id = ? AND normalized_url = ?"
        );
        const row = stmt.get(crawlId, normalizedUrl) as
          | Record<string, unknown>
          | undefined;
        if (!row) return null;
        return this.rowToPageRecord(row);
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /**
   * Just `parsed_data` for one page (repo#4525): `getPage` is `SELECT *`, so a
   * caller that needs only the parse pays for the HTML too. Null when the page
   * is absent or has no stored parse.
   */
  getPageParsedData(
    crawlId: string,
    normalizedUrl: string
  ): Effect.Effect<string | null, StorageError, never> {
    return Effect.try({
      try: () => {
        const row = this.getDb()
          .query(
            "SELECT parsed_data FROM pages WHERE crawl_id = ? AND normalized_url = ?"
          )
          .get(crawlId, normalizedUrl) as
          | { parsed_data: string | null }
          | undefined;
        return row?.parsed_data ?? null;
      },
      catch: (e) => StorageError.read(e),
    });
  }

  getPages(
    crawlId: string,
    options?: PaginationOptions
  ): Effect.Effect<PageRecord[], StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        // Deterministic order so repeat audits emit pages/affected-URLs in a
        // stable order (#150), normalized_url is the per-page primary key and
        // how findings are keyed, so sorting by it keeps report diffs minimal.
        let query =
          "SELECT * FROM pages WHERE crawl_id = ? ORDER BY normalized_url ASC";
        const params: unknown[] = [crawlId];

        if (options?.limit) {
          query += " LIMIT ?";
          params.push(options.limit);
        }
        if (options?.offset) {
          query += " OFFSET ?";
          params.push(options.offset);
        }

        const stmt = db.prepare(query);
        const rows = stmt.all(
          ...(params as (string | number | null)[])
        ) as Record<string, unknown>[];
        return rows.map((row) => this.rowToPageRecord(row));
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /**
   * `getPages` without the two body columns: every PageRecord field except
   * `html` and `parsedData`, which come back null (repo#2343).
   *
   * For the report's page walk, which since report scalars are stored needs a
   * page's body only when it has none (a page outside the rule universe, or one
   * stored before schema v30). `getPages` read every body anyway, out of the
   * content store and gunzipped: 1.5 GB of transient strings over 1,000
   * 1.5 MB pages, which the allocator grew for and kept, and which made the
   * report phase the audit's peak (~1.8 GB footprint at 1,000 pages, ~4.5 GB
   * at 4,000). Same ordering and pagination as `getPages`.
   */
  getPagesWithoutBodies(
    crawlId: string,
    options?: PaginationOptions
  ): Effect.Effect<PageRecord[], StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        let query = `SELECT ${PAGE_COLUMNS_WITHOUT_BODIES} FROM pages WHERE crawl_id = ? ORDER BY normalized_url ASC`;
        const params: unknown[] = [crawlId];

        if (options?.limit) {
          query += " LIMIT ?";
          params.push(options.limit);
        }
        if (options?.offset) {
          query += " OFFSET ?";
          params.push(options.offset);
        }

        const rows = db
          .prepare(query)
          .all(...(params as (string | number | null)[])) as Record<
          string,
          unknown
        >[];
        return rows.map((row) => this.rowToPageRecord(row, { body: false }));
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /**
   * Just `normalized_url` + `parsed_data`, for the audit's incoming-link scan
   * (#1860).
   *
   * `getPages` is `SELECT *`: on a script-heavy site it materializes ~1 MB of
   * HTML per page (and re-reads it from the content store when the column is
   * empty) so the scan can look at two small fields. That HTML is never touched
   * and is dropped at the end of the batch, but the allocator keeps the pages it
   * grew for it: measured over 150 real 959 KB pages at batch 50, three runs,
   * the two link-graph scans grew RSS a median 431 MB through `getPages` and
   * 88 MB through this, while the JS heap grew ~0.3 MB either way.
   *
   * Same ordering and pagination as `getPages`, so a caller swapping one for the
   * other sees the same rows in the same order.
   */
  getPageLinkRows(
    crawlId: string,
    options?: PaginationOptions
  ): Effect.Effect<PageLinkRow[], StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        let query =
          "SELECT normalized_url, parsed_data, status, content_type FROM pages WHERE crawl_id = ? ORDER BY normalized_url ASC";
        const params: unknown[] = [crawlId];

        if (options?.limit) {
          query += " LIMIT ?";
          params.push(options.limit);
        }
        if (options?.offset) {
          query += " OFFSET ?";
          params.push(options.offset);
        }

        const stmt = db.prepare(query);
        const rows = stmt.all(
          ...(params as (string | number | null)[])
        ) as Record<string, unknown>[];
        // Cast, not `?? null`: `rowToPageRecord` reads the same column the same
        // way, and a normalization here would be a divergence from `getPages`
        // that a parity test could not see.
        return rows.map((row) => ({
          normalizedUrl: row.normalized_url as string,
          parsedData: row.parsed_data as string | null,
          status: (row.status as number | null) ?? null,
          contentType: (row.content_type as string | null) ?? null,
        }));
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /**
   * The `getPageLinkRows` columns for just the named pages (#1022), so a caller that needs a few
   * pages' parses (a click-depth frontier) reads only those rows instead of the whole crawl. Same
   * shape and `normalized_url ASC` order as `getPageLinkRows`; a URL with no stored page is simply
   * absent. Statements are chunked at 500 URLs, and empty input runs no query.
   */
  getPageLinkRowsByUrls(
    crawlId: string,
    normalizedUrls: readonly string[]
  ): Effect.Effect<PageLinkRow[], StorageError, never> {
    return Effect.try({
      try: () => {
        if (normalizedUrls.length === 0) return [];
        const db = this.getDb();
        const out: PageLinkRow[] = [];
        for (let i = 0; i < normalizedUrls.length; i += 500) {
          const chunk = normalizedUrls.slice(i, i + 500);
          const marks = chunk.map(() => "?").join(",");
          const rows = db
            .prepare(
              `SELECT normalized_url, parsed_data, status, content_type FROM pages WHERE crawl_id = ? AND normalized_url IN (${marks}) ORDER BY normalized_url ASC`
            )
            .all(crawlId, ...chunk) as Record<string, unknown>[];
          for (const row of rows) {
            out.push({
              normalizedUrl: row.normalized_url as string,
              parsedData: row.parsed_data as string | null,
              status: (row.status as number | null) ?? null,
              contentType: (row.content_type as string | null) ?? null,
            });
          }
        }
        // Chunks are each sorted; sort the whole so the order holds across them.
        return out.sort((a, b) =>
          a.normalizedUrl < b.normalizedUrl
            ? -1
            : a.normalizedUrl > b.normalizedUrl
              ? 1
              : 0
        );
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /**
   * Just the normalized URLs this crawl visited (#2092).
   *
   * One indexed column, no `parsed_data` and no HTML: `getPageLinkRows` exists
   * because `getPages` materializes ~1 MB per page to read two fields, and this
   * is the same argument one step further for a caller that needs only the set
   * of URLs.
   *
   * The entity-map diff needs exactly this. Its "was this page crawled again?"
   * test cannot use the entity tables, because a page the newer crawl DID visit
   * and which now declares nothing has no row there, and treating that as
   * "not crawled" would hide the single most important thing a diff can report,
   * a site that dropped its structured data.
   *
   * Matches the collector's page universe exactly, and must keep matching it:
   * 2xx only, keyed by the FINAL url. A redirect is one page under its
   * destination, so returning the requested url instead would put a page in
   * this set that no entity row can ever name, and a 404's markup is not part
   * of the site's graph at all.
   */
  getCrawlPageUrls(
    crawlId: string
  ): Effect.Effect<string[], StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const rows = db
          .prepare(
            `SELECT DISTINCT COALESCE(NULLIF(final_url, ''), url) AS page_url
               FROM pages
              WHERE crawl_id = ? AND status >= 200 AND status < 300
              ORDER BY page_url ASC`
          )
          .all(crawlId) as Array<{ page_url: string }>;
        return rows.map((row) => row.page_url);
      },
      catch: (e) => StorageError.read(e),
    });
  }

  getPageCount(crawlId: string): Effect.Effect<number, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        // Pages, not redirect rows (#1762): the engine's marker, mirrored in SQL (`isRedirectRecord`): a 3xx whose
        // chain resolved to another URL (more than one hop, no error, no loop). Such a row takes no maxPages slot
        // and is not in the report's totals. A 3xx that ended in an error or looped is a page row in both.
        const stmt = db.prepare(
          `SELECT COUNT(*) as count FROM pages WHERE crawl_id = ? AND NOT (
            status BETWEEN 300 AND 399 AND final_url IS NOT NULL AND final_url <> normalized_url
            AND CASE WHEN redirect_chain IS NOT NULL AND json_valid(redirect_chain)
              THEN COALESCE(json_extract(redirect_chain, '$.endsInError'), 0) = 0
                AND COALESCE(json_extract(redirect_chain, '$.isLoop'), 0) = 0
                AND COALESCE(json_array_length(redirect_chain, '$.hops'), 0) > 1
              ELSE 0 END
          )`
        );
        const row = stmt.get(crawlId) as { count: number };
        return row.count;
      },
      catch: (e) => StorageError.read(e),
    });
  }

  hasPage(
    crawlId: string,
    normalizedUrl: string
  ): Effect.Effect<boolean, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.query(
          "SELECT 1 FROM pages WHERE crawl_id = ? AND normalized_url = ? LIMIT 1"
        );
        // bun:sqlite returns NULL (not undefined) for no row, so a
        // `!== undefined` test here is always true. See hasFrontierEntry.
        return stmt.get(crawlId, normalizedUrl) != null;
      },
      catch: (e) => StorageError.read(e),
    });
  }

  getCachedPage(
    normalizedUrl: string
  ): Effect.Effect<PageRecord | null, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        // Get most recent page by fetched_at across all crawls. `rowid DESC` is
        // a deterministic tie-break (#846): reuseCachedPage copies a cached row
        // into the current crawl without bumping fetched_at, so a hash_match
        // reuse (which persists a freshly-computed source_hash onto the copy)
        // ties the original row on fetched_at. Without the tie-break, SQLite's
        // pick between tied rows is unspecified and can return the older row,
        // shadowing the just-persisted source_hash. `rowid` tracks insert order
        // for this retained, append-like pages table (it isn't WITHOUT ROWID),
        // so DESC prefers the most recently written row on a tie.
        // Cached: once per URL on the incremental path, which the CLI takes by
        // default (#1911). Same SQL text, so the plan and the tie-break above
        // are unchanged; only the compilation is reused.
        const stmt = db.query(`
          SELECT * FROM pages
          WHERE normalized_url = ?
          ORDER BY fetched_at DESC, rowid DESC
          LIMIT 1
        `);
        const row = stmt.get(normalizedUrl) as
          | Record<string, unknown>
          | undefined;
        if (!row) return null;
        const page = this.rowToPageRecord(row);
        // The body went to the content store and the store's size cap has
        // since evicted it (#2342). Reusing the entry would answer a 304 with a
        // page that has no HTML, which then drops out of every rule without a
        // word. A miss makes the crawler fetch it in full instead.
        if (this.isBodyEvicted(page)) {
          this.evictedCacheEntries.add(normalizedUrl);
          return null;
        }
        // A row from before `html_hash` existed (schema < 28) cannot say
        // whether its body went to the store. An HTML page with a content hash
        // and no body either lost it or never had one, and fetching it in full
        // is right both ways. Not counted as an eviction: it may not be one.
        if (
          this.contentStore !== null &&
          page.html === null &&
          !page.htmlHash &&
          !!page.contentHash &&
          // No content type counts: the crawler sniffs headerless HTML too.
          (!page.contentType || /html/i.test(page.contentType))
        ) {
          return null;
        }
        return page;
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /**
   * True when a page's body was written to the content store and is no longer
   * there. `htmlHash` is set only on the content-store path, so an inline or
   * bodiless page (a redirect, a non-HTML response) never reads as evicted.
   */
  private isBodyEvicted(page: PageRecord): boolean {
    return this.contentStore !== null && page.html === null && !!page.htmlHash;
  }

  /**
   * How many cached entries this instance skipped because their body had been
   * evicted, and so fetched again in full (#2342).
   */
  evictedCacheEntryCount(): number {
    return this.evictedCacheEntries.size;
  }

  /**
   * Mark every body this crawl stored as recently used, without reading any
   * (#2342). A resumed crawl calls it under its retention lease: the pages
   * stored before the interruption are skipped as done and read again only in
   * the rules phase, so without this the resumed crawl's own puts could evict
   * them first. Returns how many bodies were still there.
   */
  retainPageBodies(
    crawlId: string
  ): Effect.Effect<number, StorageError, never> {
    return Effect.try({
      try: () => {
        const store = this.contentStore;
        if (!store?.touch) return 0;
        const db = this.getDb();
        const rows = db
          .prepare(
            "SELECT content_hash FROM pages WHERE crawl_id = ? AND html IS NULL AND content_hash IS NOT NULL"
          )
          .all(crawlId) as Array<{ content_hash: string }>;
        // Stored scripts (#1255) are kept like the HTML they belong to.
        const scripts = db
          .prepare(
            "SELECT DISTINCT content_hash FROM crawl_scripts WHERE crawl_id = ? AND content_hash IS NOT NULL"
          )
          .all(crawlId) as Array<{ content_hash: string }>;
        return store.touch([
          ...rows.map((r) => r.content_hash),
          ...scripts.map((r) => r.content_hash),
        ]);
      },
      catch: (e) => StorageError.write(e),
    });
  }

  // ── Stored scripts (#1255) ──────────────────────────────────────────

  /**
   * Keep the first-party scripts a crawl fetched in the content store and index
   * them by URL. Opt-in: the caller decides, and a storage with no content store
   * (the cloud runner) stores nothing.
   *
   * Bounded work: a script over `maxBytes` is recorded as skipped with its size
   * and its body is never hashed or compressed; the DISTINCT bytes stored stop at
   * `totalBytes` (a bundle shared by many pages counts once, the rest are
   * skipped); each body is one hash, one gzip and one write, with nothing held
   * after it. Identical bodies share one content-store row.
   */
  storeCrawlScripts(
    crawlId: string,
    scripts: ReadonlyArray<StoredScriptInput>,
    limits: { maxBytes: number; totalBytes: number },
    fetch?: StoredScriptsFetchSummary
  ): Effect.Effect<StoredScriptsSummary, StorageError, never> {
    return Effect.try({
      try: () => {
        const summary: StoredScriptsSummary = {
          stored: 0,
          skipped: 0,
          skippedByReason: {},
          distinct: 0,
          distinctBytes: 0,
        };
        const store = this.contentStore;
        if (!store) return summary;
        const db = this.getDb();
        const insert = db.prepare(
          `INSERT OR REPLACE INTO crawl_scripts
             (crawl_id, url, content_hash, size_bytes, status, skip_reason, source_pages, final_url)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        );
        const seen = new Map<string, number>(); // hash -> bytes, this crawl
        let distinctBytes = 0;
        db.exec("BEGIN IMMEDIATE");
        try {
          for (const script of scripts) {
            if (script.fetchSkipReason) {
              // Referenced but never requested (the fetch hit its memory or time
              // bound): no size, no body, and the reason is the whole record.
              insert.run(
                crawlId,
                script.url,
                null,
                null,
                "skipped",
                script.fetchSkipReason,
                JSON.stringify(script.sourcePages),
                null
              );
              summary.skipped++;
              summary.skippedByReason[script.fetchSkipReason] =
                (summary.skippedByReason[script.fetchSkipReason] ?? 0) + 1;
              continue;
            }
            if (
              script.status === null ||
              script.status < 200 ||
              script.status >= 300
            )
              continue;
            const size =
              script.content !== null
                ? Buffer.byteLength(script.content)
                : script.sizeBytes;
            if (size === null) continue;
            const pages = JSON.stringify(script.sourcePages);
            const skip = (reason: StoredScriptSkipReason): void => {
              insert.run(
                crawlId,
                script.url,
                null,
                size,
                "skipped",
                reason,
                pages,
                script.finalUrl ?? null
              );
              summary.skipped++;
              summary.skippedByReason[reason] =
                (summary.skippedByReason[reason] ?? 0) + 1;
            };
            if (size > limits.maxBytes) {
              skip("too-large");
              continue;
            }
            // Under the per-file cap but with no body in hand (the fetcher keeps
            // JavaScript only): nothing to store and nothing to say.
            if (script.content === null) continue;
            // A 200 that is a page, not a script (a SPA fallback behind a
            // JavaScript content type): not a bundle.
            if (looksLikeHtml(script.content)) {
              skip("not-javascript");
              continue;
            }
            const hash = createHash("sha256")
              .update(script.content)
              .digest("hex");
            if (!seen.has(hash)) {
              if (distinctBytes + size > limits.totalBytes) {
                skip("total-cap");
                continue;
              }
              let stored = hash;
              try {
                stored = store.put(script.content, "application/javascript");
              } catch {
                skip("store-error");
                continue;
              }
              seen.set(hash, size);
              distinctBytes += size;
              summary.distinct++;
              summary.distinctBytes = distinctBytes;
              insert.run(
                crawlId,
                script.url,
                stored,
                size,
                "stored",
                null,
                pages,
                script.finalUrl ?? null
              );
              summary.stored++;
              continue;
            }
            insert.run(
              crawlId,
              script.url,
              hash,
              size,
              "stored",
              null,
              pages,
              script.finalUrl ?? null
            );
            summary.stored++;
          }
          if (fetch) {
            db.prepare(
              `INSERT OR REPLACE INTO crawl_scripts_summary (crawl_id, fetch_limit, dropped_by_limit)
               VALUES (?, ?, ?)`
            ).run(crawlId, fetch.fetchLimit, fetch.droppedByLimit);
          }
          db.exec("COMMIT");
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
        return summary;
      },
      catch: (e) => StorageError.write(e),
    });
  }

  /** The scripts this crawl stored or skipped, in URL order. */
  getCrawlScripts(
    crawlId: string,
    opts: { pageUrl?: string } = {}
  ): Effect.Effect<StoredScriptRecord[], StorageError, never> {
    return Effect.try({
      try: () => {
        const rows = this.getDb()
          .prepare(
            `SELECT url, content_hash, size_bytes, status, skip_reason, source_pages, final_url
             FROM crawl_scripts WHERE crawl_id = ? ORDER BY url`
          )
          .all(crawlId) as Array<{
          url: string;
          content_hash: string | null;
          size_bytes: number | null;
          status: string;
          skip_reason: string | null;
          source_pages: string;
          final_url: string | null;
        }>;
        const store = this.contentStore;
        const records = rows.map(
          (row): StoredScriptRecord => ({
            url: row.url,
            contentHash: row.content_hash,
            sizeBytes: row.size_bytes,
            status: row.status === "stored" ? "stored" : "skipped",
            skipReason:
              (row.skip_reason as StoredScriptSkipReason | null) ?? null,
            sourcePages: JSON.parse(row.source_pages) as string[],
            finalUrl: row.final_url,
            evicted:
              row.status === "stored" &&
              row.content_hash !== null &&
              store !== null &&
              !(store.has
                ? store.has(row.content_hash)
                : store.getString(row.content_hash) !== null),
          })
        );
        const { pageUrl } = opts;
        return pageUrl === undefined
          ? records
          : records.filter((record) => record.sourcePages.includes(pageUrl));
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /** What the script fetch left out of this crawl's index, when it was recorded. */
  getCrawlScriptsSummary(
    crawlId: string
  ): Effect.Effect<StoredScriptsFetchSummary | null, StorageError, never> {
    return Effect.try({
      try: () => {
        const row = this.getDb()
          .prepare(
            "SELECT fetch_limit, dropped_by_limit FROM crawl_scripts_summary WHERE crawl_id = ?"
          )
          .get(crawlId) as
          | { fetch_limit: number | null; dropped_by_limit: number }
          | undefined;
        return row
          ? {
              fetchLimit: row.fetch_limit,
              droppedByLimit: row.dropped_by_limit,
            }
          : null;
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /** A stored script's body by URL (requested or final) for this crawl; null when skipped or evicted. */
  getCrawlScriptBody(
    crawlId: string,
    url: string
  ): Effect.Effect<string | null, StorageError, never> {
    return Effect.try({
      try: () => {
        const row = this.getDb()
          .prepare(
            "SELECT content_hash FROM crawl_scripts WHERE crawl_id = ? AND (url = ? OR final_url = ?) AND content_hash IS NOT NULL"
          )
          .get(crawlId, url, url) as { content_hash: string } | undefined;
        if (!row || !this.contentStore) return null;
        return this.contentStore.getString(row.content_hash);
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /**
   * Of a crawl's pages whose body lives in the content store, how many are no
   * longer there (#2342). A presence check per page, no body reads, and it
   * does not refresh anything's place in the store's eviction order.
   */
  countEvictedPageBodies(
    crawlId: string
  ): Effect.Effect<{ evicted: number; stored: number }, StorageError, never> {
    return Effect.try({
      try: () => {
        const store = this.contentStore;
        if (!store) return { evicted: 0, stored: 0 };
        const rows = this.getDb()
          .prepare(
            "SELECT content_hash FROM pages WHERE crawl_id = ? AND html IS NULL AND html_hash IS NOT NULL AND content_hash IS NOT NULL"
          )
          .all(crawlId) as Array<{ content_hash: string }>;
        let evicted = 0;
        for (const { content_hash: hash } of rows) {
          const present = store.has
            ? store.has(hash)
            : store.getString(hash) !== null;
          if (!present) evicted++;
        }
        return { evicted, stored: rows.length };
      },
      catch: (e) => StorageError.read(e),
    });
  }

  private rowToPageRecord(
    row: Record<string, unknown>,
    opts?: { body?: boolean }
  ): PageRecord {
    const defaultHeaders: ResponseHeaders = {
      contentType: null,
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
    };
    const defaultSecurityHeaders: SecurityHeaders = {
      hsts: null,
      csp: null,
      xFrameOptions: null,
      xContentTypeOptions: null,
      referrerPolicy: null,
      permissionsPolicy: null,
      xRobotsTag: null,
    };

    // Try to retrieve HTML from content-store if not in local DB. A caller that
    // asked for no body (getPagesWithoutBodies) gets null, not a store read.
    let html = (row.html as string | null | undefined) ?? null;
    const contentHash = row.content_hash as string;
    // An empty inline string is a captured zero-byte response, not a missing
    // body. Only a null column means the body may live in the content store.
    if (
      opts?.body !== false &&
      html === null &&
      contentHash &&
      this.contentStore
    ) {
      html = this.contentStore.getString(contentHash);
    }

    return {
      url: row.url as string,
      normalizedUrl: row.normalized_url as string,
      finalUrl: (row.final_url as string | null) ?? (row.url as string),
      depth: row.depth as number,
      parentUrl: (row.parent_url as string | null) ?? undefined,
      redirectChain: row.redirect_chain
        ? this.safeJsonParse(row.redirect_chain as string, undefined)
        : undefined,
      status: row.status as number,
      contentType: row.content_type as string | null,
      sizeBytes: row.size_bytes as number,
      loadTimeMs: row.load_time_ms as number,
      ttfb: (row.ttfb as number | null) ?? undefined,
      downloadTime: (row.download_time as number | null) ?? undefined,
      fetchedAt: row.fetched_at as number,
      etag: row.etag as string | null,
      lastModified: row.last_modified as string | null,
      contentHash,
      html, // Retrieved from content-store if not in local DB
      parsedData: (row.parsed_data as string | null | undefined) ?? null,
      headers: this.safeJsonParse(row.headers as string, defaultHeaders),
      securityHeaders: this.safeJsonParse(
        row.security_headers as string,
        defaultSecurityHeaders
      ),
      requestHeaders: row.request_headers
        ? this.safeJsonParse<Record<string, string>>(
            row.request_headers as string,
            {}
          )
        : null,
      fetcherId: (row.fetcher_id as string | null) ?? undefined,
      fallbackReason: (row.fallback_reason as string | null) ?? undefined,
      sourceHash: (row.source_hash as string | null) ?? null,
      htmlHash: (row.html_hash as string | null) ?? null,
    };
  }

  // Frontier
  upsertFrontier(
    crawlId: string,
    entry: FrontierRecord
  ): Effect.Effect<void, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        // Cached: once per newly discovered URL (#1911).
        const stmt = db.query(`
          INSERT OR REPLACE INTO frontier (
            crawl_id, normalized_url, raw_url, depth, parent_url,
            priority, status, source, enqueued_at, fetched_at, retry_count, reason
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        stmt.run(
          crawlId,
          entry.normalizedUrl,
          entry.rawUrl,
          entry.depth,
          entry.parentUrl ?? null,
          entry.priority,
          entry.status,
          entry.source,
          entry.enqueuedAt,
          entry.fetchedAt ?? null,
          entry.retryCount,
          entry.reason ?? null
        );
      },
      catch: (e) => StorageError.write(e),
    });
  }

  /**
   * Existence-only frontier lookup for the enqueue path.
   *
   * `enqueueUrl` runs this once per discovered link -- the highest-frequency
   * read in a crawl, roughly 50x per page on a link-dense site -- and only
   * needs to know whether the URL is already known. `getFrontierEntry` stays
   * for the watchdog path, which reads `status` off the record.
   */
  hasFrontierEntry(
    crawlId: string,
    normalizedUrl: string
  ): Effect.Effect<boolean, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.query(
          "SELECT 1 FROM frontier WHERE crawl_id = ? AND normalized_url = ? LIMIT 1"
        );
        // `!= null`, NOT `!== undefined`: bun:sqlite's Statement.get() returns
        // NULL when no row matches, so an undefined test never fails and the
        // helper answers "yes" for every URL.
        return stmt.get(crawlId, normalizedUrl) != null;
      },
      catch: (e) => StorageError.read(e),
    });
  }

  getFrontierEntry(
    crawlId: string,
    normalizedUrl: string
  ): Effect.Effect<FrontierRecord | null, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.query(
          "SELECT * FROM frontier WHERE crawl_id = ? AND normalized_url = ?"
        );
        const row = stmt.get(crawlId, normalizedUrl) as
          | Record<string, unknown>
          | undefined;
        if (!row) return null;
        return this.rowToFrontierRecord(row);
      },
      catch: (e) => StorageError.read(e),
    });
  }

  popNextUrl(
    crawlId: string
  ): Effect.Effect<FrontierRecord | null, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();

        // Get next pending URL with highest priority (lowest priority value)
        const selectStmt = db.prepare(`
          SELECT * FROM frontier
          WHERE crawl_id = ? AND status = 'pending'
          ORDER BY priority ASC, enqueued_at ASC
          LIMIT 1
        `);
        const row = selectStmt.get(crawlId) as
          | Record<string, unknown>
          | undefined;

        if (!row) return null;

        // Update status to fetching
        const updateStmt = db.query(`
          UPDATE frontier SET status = 'fetching'
          WHERE crawl_id = ? AND normalized_url = ?
        `);
        updateStmt.run(crawlId, row.normalized_url as string);

        const record = this.rowToFrontierRecord(row);
        return { ...record, status: "fetching" as const };
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /**
   * Pop multiple URLs at once for parallel processing.
   * Returns up to `count` pending URLs and marks them as fetching.
   * `perHostLimit` (#440): cap URLs per host within the batch so one busy host
   * can't crowd out the others while its per-host throttle stalls the workers.
   */
  popNextUrls(
    crawlId: string,
    count: number,
    perHostLimit?: number
  ): Effect.Effect<FrontierRecord[], StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();

        // Get next N pending URLs with highest priority
        const selectStmt = db.query(`
          SELECT * FROM frontier
          WHERE crawl_id = ? AND status = 'pending'
          ORDER BY priority ASC, enqueued_at ASC
          LIMIT ?
        `);
        const candidates = selectStmt.all(crawlId, count) as Record<
          string,
          unknown
        >[];

        if (candidates.length === 0) return [];

        const rows = capBatchPerHost(candidates, perHostLimit);

        // Update all selected to fetching in one transaction
        const updateStmt = db.query(`
          UPDATE frontier SET status = 'fetching'
          WHERE crawl_id = ? AND normalized_url = ?
        `);
        const updateAll = db.transaction(() => {
          for (const row of rows) {
            updateStmt.run(crawlId, row.normalized_url as string);
          }
        });
        updateAll();

        return rows.map((row) => ({
          ...this.rowToFrontierRecord(row),
          status: "fetching" as const,
        }));
      },
      catch: (e) => StorageError.read(e),
    });
  }

  getRobotsDisallowedCount(
    crawlId: string
  ): Effect.Effect<number, StorageError, never> {
    return Effect.try({
      try: () => {
        const row = this.getDb()
          .query(
            "SELECT COUNT(*) as count FROM frontier WHERE crawl_id = ? AND status = 'skipped' AND reason = 'robots_disallowed'"
          )
          .get(crawlId) as { count: number };
        return row.count;
      },
      catch: (e) => StorageError.read(e),
    });
  }

  getRateLimitedFrontierUrls(
    crawlId: string,
    limit: number
  ): Effect.Effect<
    Array<{ url: string; status: number }>,
    StorageError,
    never
  > {
    return Effect.try({
      try: () => {
        // substr, not LIKE: LIKE is case-insensitive and treats `_` and `%` in
        // the prefix as wildcards.
        const rows = this.getDb()
          .query(
            "SELECT f.normalized_url AS url, f.reason AS reason FROM frontier f WHERE f.crawl_id = ? AND f.status = 'failed' AND substr(f.reason, 1, ?) = ? AND NOT EXISTS (SELECT 1 FROM pages p WHERE p.crawl_id = f.crawl_id AND p.normalized_url = f.normalized_url) ORDER BY f.enqueued_at, f.normalized_url LIMIT ?"
          )
          .all(
            crawlId,
            RATE_LIMITED_FRONTIER_REASON_PREFIX.length,
            RATE_LIMITED_FRONTIER_REASON_PREFIX,
            Math.max(0, Math.floor(limit))
          ) as Array<{ url: string; reason: string }>;
        return rows.map((row) => {
          // The fetcher writes "Rate limited (430)"; the crawler's own backoff
          // writes "Rate limited by <host>", which names no status.
          const named = /^ \((\d{3})\)/.exec(
            row.reason.slice(RATE_LIMITED_FRONTIER_REASON_PREFIX.length)
          );
          return { url: row.url, status: named ? Number(named[1]) : 429 };
        });
      },
      catch: (e) => StorageError.read(e),
    });
  }

  getPendingCount(crawlId: string): Effect.Effect<number, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.query(
          "SELECT COUNT(*) as count FROM frontier WHERE crawl_id = ? AND status = 'pending'"
        );
        const row = stmt.get(crawlId) as { count: number };
        return row.count;
      },
      catch: (e) => StorageError.read(e),
    });
  }

  getFetchingCount(
    crawlId: string
  ): Effect.Effect<number, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.query(
          "SELECT COUNT(*) as count FROM frontier WHERE crawl_id = ? AND status = 'fetching'"
        );
        const row = stmt.get(crawlId) as { count: number };
        return row.count;
      },
      catch: (e) => StorageError.read(e),
    });
  }

  updateFrontierStatus(
    crawlId: string,
    normalizedUrl: string,
    status: FrontierStatus,
    reason?: string
  ): Effect.Effect<void, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const fetchedAt =
          status === "done" || status === "failed" ? Date.now() : null;

        // #1659: only the allowed-from statuses move (see FRONTIER_STATUS_TRANSITIONS):
        // a URL finishes from `fetching`, so a late worker cannot rewrite one a resume
        // already re-queued, and a URL that was never reserved cannot be marked done.
        // The list is a bound parameter so the statement text stays one per shape.
        const allowedFrom = `,${FRONTIER_STATUS_TRANSITIONS[status].join(",")},`;
        const result =
          reason !== undefined
            ? db
                .query(
                  `
            UPDATE frontier
            SET status = ?, reason = ?, fetched_at = COALESCE(?, fetched_at)
            WHERE crawl_id = ? AND normalized_url = ? AND instr(?, ',' || status || ',') > 0
          `
                )
                .run(
                  status,
                  reason,
                  fetchedAt,
                  crawlId,
                  normalizedUrl,
                  allowedFrom
                )
            : db
                .query(
                  `
            UPDATE frontier
            SET status = ?, fetched_at = COALESCE(?, fetched_at)
            WHERE crawl_id = ? AND normalized_url = ? AND instr(?, ',' || status || ',') > 0
          `
                )
                .run(status, fetchedAt, crawlId, normalizedUrl, allowedFrom);
        if (result.changes === 0) {
          const row = db
            .query(
              "SELECT status FROM frontier WHERE crawl_id = ? AND normalized_url = ?"
            )
            .get(crawlId, normalizedUrl) as { status: string } | undefined;
          if (row) {
            this.onIgnoredTransition?.({
              kind: "frontier",
              id: normalizedUrl,
              from: row.status,
              to: status,
            });
          }
        }
      },
      catch: (e) => StorageError.write(e),
    });
  }

  resetStaleFetching(
    crawlId: string
  ): Effect.Effect<number, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare(`
          UPDATE frontier
          SET status = 'pending', reason = NULL, fetched_at = NULL
          WHERE crawl_id = ? AND status = 'fetching'
        `);
        const result = stmt.run(crawlId);
        return result.changes;
      },
      catch: (e) => StorageError.write(e),
    });
  }

  getAllFrontierEntries(
    crawlId: string
  ): Effect.Effect<FrontierRecord[], StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare("SELECT * FROM frontier WHERE crawl_id = ?");
        const rows = stmt.all(crawlId) as Record<string, unknown>[];
        return rows.map((row) => this.rowToFrontierRecord(row));
      },
      catch: (e) => StorageError.read(e),
    });
  }

  clearFrontier(crawlId: string): Effect.Effect<void, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        db.prepare("DELETE FROM frontier WHERE crawl_id = ?").run(crawlId);
      },
      catch: (e) => StorageError.write(e),
    });
  }

  /**
   * Drop one crawl's rule results, and nothing else (repo#2343).
   *
   * {@link clearCrawlData} is the wrong tool at the rules phase: it also deletes
   * the links, images, sitemaps and robots rows the CRAWL just wrote, which the
   * rules are about to read.
   *
   * Since the rules phase spills its checks as it produces them, a run killed
   * part way through leaves rows behind where it used to leave none, and running
   * rules again over the same crawl_id would append a second copy of every
   * check. An audit does not re-run rules over a crawl (a resume calls
   * `clearCrawlData` before re-crawling, and every other path takes a fresh
   * crawl id), and a half-written crawl is stuck at `crawled`, which the report
   * refuses. This makes the invariant local to the phase that now depends on it
   * rather than an inference across three call sites. `squirrel analyze` does
   * re-run rules over a stored crawl; it replaces the results through
   * `saveRuleResultsBatch(..., { replace: true })` (#844).
   */
  clearRuleResults(crawlId: string): Effect.Effect<void, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        db.prepare("DELETE FROM rule_results WHERE crawl_id = ?").run(crawlId);
      },
      catch: (e) => StorageError.write(e),
    });
  }

  clearCrawlData(crawlId: string): Effect.Effect<void, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        // Clear all derived data, but keep pages for conditional GET cache
        // Pages will be upserted (updated) during re-crawl
        db.prepare("DELETE FROM rule_results WHERE crawl_id = ?").run(crawlId);
        db.prepare("DELETE FROM image_appearances WHERE crawl_id = ?").run(
          crawlId
        );
        db.prepare("DELETE FROM images WHERE crawl_id = ?").run(crawlId);
        db.prepare("DELETE FROM link_appearances WHERE crawl_id = ?").run(
          crawlId
        );
        db.prepare("DELETE FROM links WHERE crawl_id = ?").run(crawlId);
        db.prepare("DELETE FROM sitemap_urls WHERE crawl_id = ?").run(crawlId);
        db.prepare("DELETE FROM sitemaps WHERE crawl_id = ?").run(crawlId);
        db.prepare("DELETE FROM robots_txt WHERE crawl_id = ?").run(crawlId);
        db.prepare("DELETE FROM llms_txt WHERE crawl_id = ?").run(crawlId);
        db.prepare("DELETE FROM markdown_response WHERE crawl_id = ?").run(
          crawlId
        );
        db.prepare("DELETE FROM agent_well_known WHERE crawl_id = ?").run(
          crawlId
        );
        db.prepare("DELETE FROM agent_access WHERE crawl_id = ?").run(crawlId);
        db.prepare("DELETE FROM agent_rsl WHERE crawl_id = ?").run(crawlId);
        // NOTE: pages intentionally NOT cleared - used for conditional GET cache
        db.prepare("DELETE FROM frontier WHERE crawl_id = ?").run(crawlId);
      },
      catch: (e) => StorageError.write(e),
    });
  }

  private rowToFrontierRecord(row: Record<string, unknown>): FrontierRecord {
    return {
      normalizedUrl: row.normalized_url as string,
      rawUrl: row.raw_url as string,
      depth: row.depth as number,
      parentUrl: (row.parent_url as string | null) ?? undefined,
      priority: row.priority as number,
      status: row.status as FrontierStatus,
      source: row.source as FrontierRecord["source"],
      enqueuedAt: row.enqueued_at as number,
      fetchedAt: (row.fetched_at as number | null) ?? undefined,
      retryCount: row.retry_count as number,
      reason: (row.reason as string | null) ?? undefined,
    };
  }

  // Links
  upsertLink(
    crawlId: string,
    link: LinkRecord
  ): Effect.Effect<void, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare(`
          INSERT OR REPLACE INTO links (crawl_id, href, is_internal, status, error, checked_at, waf_blocked, waf_provider, rate_limited, unverified_reason)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        stmt.run(
          crawlId,
          link.href,
          link.isInternal ? 1 : 0,
          link.status ?? null,
          link.error ?? null,
          link.checkedAt ?? null,
          link.wafBlocked ? 1 : null,
          link.wafProvider ?? null,
          link.rateLimited ? 1 : null,
          link.unverifiedReason ?? null
        );
      },
      catch: (e) => StorageError.write(e),
    });
  }

  getLink(
    crawlId: string,
    href: string
  ): Effect.Effect<LinkRecord | null, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare(
          "SELECT * FROM links WHERE crawl_id = ? AND href = ?"
        );
        const row = stmt.get(crawlId, href) as
          | Record<string, unknown>
          | undefined;
        if (!row) return null;
        return this.rowToLinkRecord(row);
      },
      catch: (e) => StorageError.read(e),
    });
  }

  addLinkAppearance(
    crawlId: string,
    appearance: LinkAppearanceRecord
  ): Effect.Effect<void, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare(`
          INSERT INTO link_appearances (crawl_id, href, page_url, anchor_text, position, rel, is_nofollow)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `);
        stmt.run(
          crawlId,
          appearance.href,
          appearance.pageUrl,
          appearance.anchorText,
          appearance.position,
          appearance.rel ? JSON.stringify(appearance.rel) : null,
          appearance.isNofollow ? 1 : 0
        );
      },
      catch: (e) => StorageError.write(e),
    });
  }

  /**
   * Batch insert link appearances in a single transaction.
   * Much faster than individual inserts for pages with many links.
   */
  addLinkAppearancesBatch(
    crawlId: string,
    appearances: LinkAppearanceRecord[]
  ): Effect.Effect<void, StorageError, never> {
    if (appearances.length === 0) {
      return Effect.void;
    }
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare(`
          INSERT INTO link_appearances (crawl_id, href, page_url, anchor_text, position, rel, is_nofollow)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `);
        const insertAll = db.transaction(() => {
          for (const appearance of appearances) {
            stmt.run(
              crawlId,
              appearance.href,
              appearance.pageUrl,
              appearance.anchorText,
              appearance.position,
              appearance.rel ? JSON.stringify(appearance.rel) : null,
              appearance.isNofollow ? 1 : 0
            );
          }
        });
        insertAll();
      },
      catch: (e) => StorageError.write(e),
    });
  }

  getLinks(
    crawlId: string,
    options?: { unchecked?: boolean }
  ): Effect.Effect<LinkRecord[], StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        let query = "SELECT * FROM links WHERE crawl_id = ?";
        if (options?.unchecked) {
          query += " AND status IS NULL";
        }
        // Deterministic order so repeat audits emit affected-URL lists in a
        // stable order (#150). href is the per-link primary key here (the
        // links table has no normalized_url column).
        query += " ORDER BY href ASC";
        const stmt = db.prepare(query);
        const rows = stmt.all(crawlId) as Record<string, unknown>[];
        return rows.map((row) => this.rowToLinkRecord(row));
      },
      catch: (e) => StorageError.read(e),
    });
  }

  getLinkAppearances(
    crawlId: string,
    href: string
  ): Effect.Effect<LinkAppearanceRecord[], StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare(
          "SELECT * FROM link_appearances WHERE crawl_id = ? AND href = ?"
        );
        const rows = stmt.all(crawlId, href) as Record<string, unknown>[];
        return rows.map((row) => this.rowToLinkAppearanceRecord(row));
      },
      catch: (e) => StorageError.read(e),
    });
  }

  getIncomingLinkCount(
    crawlId: string,
    normalizedUrl: string
  ): Effect.Effect<number, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        // Cached: once per newly discovered URL, on the enqueue path that has no
        // link-count cache to read from (#1911).
        const stmt = db.query(
          "SELECT COUNT(*) as count FROM link_appearances WHERE crawl_id = ? AND href = ?"
        );
        const row = stmt.get(crawlId, normalizedUrl) as { count: number };
        return row.count;
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /**
   * Get all incoming link counts in a single query.
   * Eliminates N+1 queries when prioritizing URLs during crawl.
   */
  getAllIncomingLinkCounts(
    crawlId: string
  ): Effect.Effect<Map<string, number>, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare(`
          SELECT href, COUNT(*) as count
          FROM link_appearances
          WHERE crawl_id = ?
          GROUP BY href
        `);
        const rows = stmt.all(crawlId) as Array<{
          href: string;
          count: number;
        }>;
        const map = new Map<string, number>();
        for (const row of rows) {
          map.set(row.href, row.count);
        }
        return map;
      },
      catch: (e) => StorageError.read(e),
    });
  }

  getLinksByPage(
    pageUrl: string
  ): Effect.Effect<LinkRecord[], StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        // Get links that appear on this page (most recent crawl that has them)
        // Cached: once per REUSED page on a warm incremental crawl (#1911).
        const stmt = db.query(`
          SELECT DISTINCT l.* FROM links l
          INNER JOIN link_appearances la ON l.crawl_id = la.crawl_id AND l.href = la.href
          WHERE la.page_url = ?
          ORDER BY l.crawl_id DESC
        `);
        const rows = stmt.all(pageUrl) as Record<string, unknown>[];
        return rows.map((row) => this.rowToLinkRecord(row));
      },
      catch: (e) => StorageError.read(e),
    });
  }

  private rowToLinkRecord(row: Record<string, unknown>): LinkRecord {
    return {
      href: row.href as string,
      isInternal: (row.is_internal as number) === 1,
      status: (row.status as number | null) ?? undefined,
      error: (row.error as string | null) ?? undefined,
      checkedAt: (row.checked_at as number | null) ?? undefined,
      wafBlocked: (row.waf_blocked as number | null) === 1 ? true : undefined,
      rateLimited: (row.rate_limited as number | null) === 1 ? true : undefined,
      wafProvider: (row.waf_provider as string | null) ?? undefined,
      unverifiedReason: parseUnverifiedReason(row.unverified_reason),
    };
  }

  private rowToLinkAppearanceRecord(
    row: Record<string, unknown>
  ): LinkAppearanceRecord {
    return {
      href: row.href as string,
      pageUrl: row.page_url as string,
      anchorText: row.anchor_text as string,
      position: row.position as LinkAppearanceRecord["position"],
      rel: row.rel
        ? this.safeJsonParse<string[]>(row.rel as string, [])
        : undefined,
      isNofollow: (row.is_nofollow as number) === 1,
    };
  }

  // Images
  upsertImage(
    crawlId: string,
    image: ImageRecord
  ): Effect.Effect<void, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare(`
          INSERT OR REPLACE INTO images (crawl_id, src, status, error, checked_at, content_type, size)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `);
        stmt.run(
          crawlId,
          image.src,
          image.status ?? null,
          image.error ?? null,
          image.checkedAt ?? null,
          image.contentType ?? null,
          image.size ?? null
        );
      },
      catch: (e) => StorageError.write(e),
    });
  }

  getImage(
    crawlId: string,
    src: string
  ): Effect.Effect<ImageRecord | null, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare(
          "SELECT * FROM images WHERE crawl_id = ? AND src = ?"
        );
        const row = stmt.get(crawlId, src) as
          | Record<string, unknown>
          | undefined;
        if (!row) return null;
        return this.rowToImageRecord(row);
      },
      catch: (e) => StorageError.read(e),
    });
  }

  addImageAppearance(
    crawlId: string,
    appearance: ImageAppearanceRecord
  ): Effect.Effect<void, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare(`
          INSERT INTO image_appearances (crawl_id, src, page_url, alt, width, height, is_lazy_loaded, in_figure)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `);
        stmt.run(
          crawlId,
          appearance.src,
          appearance.pageUrl,
          appearance.alt ?? null,
          appearance.width ?? null,
          appearance.height ?? null,
          appearance.isLazyLoaded ? 1 : 0,
          appearance.inFigure ? 1 : 0
        );
      },
      catch: (e) => StorageError.write(e),
    });
  }

  getImages(
    crawlId: string
  ): Effect.Effect<ImageRecord[], StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        // Deterministic order so repeat audits emit affected-URL lists in a
        // stable order (#150). src is the per-image primary key here (the
        // images table has no normalized_url column).
        const stmt = db.prepare(
          "SELECT * FROM images WHERE crawl_id = ? ORDER BY src ASC"
        );
        const rows = stmt.all(crawlId) as Record<string, unknown>[];
        return rows.map((row) => this.rowToImageRecord(row));
      },
      catch: (e) => StorageError.read(e),
    });
  }

  getImageAppearances(
    crawlId: string,
    src: string
  ): Effect.Effect<ImageAppearanceRecord[], StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare(
          "SELECT * FROM image_appearances WHERE crawl_id = ? AND src = ?"
        );
        const rows = stmt.all(crawlId, src) as Record<string, unknown>[];
        return rows.map((row) => this.rowToImageAppearanceRecord(row));
      },
      catch: (e) => StorageError.read(e),
    });
  }

  getImagesByPage(
    pageUrl: string
  ): Effect.Effect<ImageRecord[], StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        // Get images that appear on this page (most recent crawl that has them)
        // Cached: once per REUSED page on a warm incremental crawl (#1911).
        const stmt = db.query(`
          SELECT DISTINCT i.* FROM images i
          INNER JOIN image_appearances ia ON i.crawl_id = ia.crawl_id AND i.src = ia.src
          WHERE ia.page_url = ?
          ORDER BY i.crawl_id DESC
        `);
        const rows = stmt.all(pageUrl) as Record<string, unknown>[];
        return rows.map((row) => this.rowToImageRecord(row));
      },
      catch: (e) => StorageError.read(e),
    });
  }

  private rowToImageRecord(row: Record<string, unknown>): ImageRecord {
    return {
      src: row.src as string,
      status: (row.status as number | null) ?? undefined,
      error: (row.error as string | null) ?? undefined,
      checkedAt: (row.checked_at as number | null) ?? undefined,
      contentType: (row.content_type as string | null) ?? undefined,
      size: (row.size as number | null) ?? undefined,
    };
  }

  private rowToImageAppearanceRecord(
    row: Record<string, unknown>
  ): ImageAppearanceRecord {
    return {
      src: row.src as string,
      pageUrl: row.page_url as string,
      alt: (row.alt as string | null) ?? undefined,
      width: (row.width as string | null) ?? undefined,
      height: (row.height as string | null) ?? undefined,
      isLazyLoaded: (row.is_lazy_loaded as number) === 1,
      inFigure: (row.in_figure as number) === 1,
    };
  }

  // Robots & Sitemaps
  setRobotsTxt(
    crawlId: string,
    robots: RobotsTxtRecord
  ): Effect.Effect<void, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare(`
          INSERT OR REPLACE INTO robots_txt (crawl_id, url, found, content, size_bytes, sitemaps, fetched_at, error)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `);
        stmt.run(
          crawlId,
          robots.url,
          robots.exists ? 1 : 0,
          robots.content,
          robots.sizeBytes,
          JSON.stringify(robots.sitemaps),
          robots.fetchedAt,
          robots.error ?? null
        );
      },
      catch: (e) => StorageError.write(e),
    });
  }

  getRobotsTxt(
    crawlId: string
  ): Effect.Effect<RobotsTxtRecord | null, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare("SELECT * FROM robots_txt WHERE crawl_id = ?");
        const row = stmt.get(crawlId) as Record<string, unknown> | undefined;
        if (!row) return null;
        return {
          url: row.url as string,
          exists: (row.found as number) === 1,
          content: row.content as string | null,
          sizeBytes: row.size_bytes as number,
          sitemaps: this.safeJsonParse<string[]>(row.sitemaps as string, []),
          fetchedAt: row.fetched_at as number,
          error: (row.error as string | null) ?? null,
        };
      },
      catch: (e) => StorageError.read(e),
    });
  }

  setLlmsTxt(
    crawlId: string,
    llms: LlmsTxtRecord
  ): Effect.Effect<void, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare(`
          INSERT OR REPLACE INTO llms_txt (crawl_id, llms_url, llms_found, llms_content, llms_size_bytes, full_url, full_found, full_content, full_size_bytes, fetched_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        stmt.run(
          crawlId,
          llms.llmsTxt.url,
          llms.llmsTxt.exists ? 1 : 0,
          llms.llmsTxt.content,
          llms.llmsTxt.sizeBytes,
          llms.llmsFullTxt.url,
          llms.llmsFullTxt.exists ? 1 : 0,
          llms.llmsFullTxt.content,
          llms.llmsFullTxt.sizeBytes,
          llms.fetchedAt
        );
      },
      catch: (e) => StorageError.write(e),
    });
  }

  getLlmsTxt(
    crawlId: string
  ): Effect.Effect<LlmsTxtRecord | null, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare("SELECT * FROM llms_txt WHERE crawl_id = ?");
        const row = stmt.get(crawlId) as Record<string, unknown> | undefined;
        if (!row) return null;
        return {
          llmsTxt: {
            url: row.llms_url as string,
            exists: (row.llms_found as number) === 1,
            content: row.llms_content as string | null,
            sizeBytes: row.llms_size_bytes as number,
          },
          llmsFullTxt: {
            url: row.full_url as string,
            exists: (row.full_found as number) === 1,
            content: row.full_content as string | null,
            sizeBytes: row.full_size_bytes as number,
          },
          fetchedAt: row.fetched_at as number,
        };
      },
      catch: (e) => StorageError.read(e),
    });
  }

  setMarkdownProbe(
    crawlId: string,
    probe: MarkdownProbeRecord
  ): Effect.Effect<void, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare(`
          INSERT OR REPLACE INTO markdown_response (crawl_id, negotiated_url, negotiated_content_type, serves_markdown, md_variant_url, md_variant_exists, md_variant_content_type, negotiated_vary, markdown_tokens_header, original_tokens_header, alternate_markdown_url, negotiated_status, strict_negotiated_status, strict_negotiated_content_type, strict_negotiation_answered, md_variant_answered, fetched_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        stmt.run(
          crawlId,
          probe.negotiatedUrl,
          probe.negotiatedContentType,
          probe.servesMarkdown ? 1 : 0,
          probe.mdVariantUrl,
          probe.mdVariantExists ? 1 : 0,
          probe.mdVariantContentType,
          probe.negotiatedVary ?? null,
          probe.markdownTokensHeader ?? null,
          probe.originalTokensHeader ?? null,
          probe.alternateMarkdownUrl ?? null,
          probe.negotiatedStatus ?? null,
          probe.strictNegotiatedStatus ?? null,
          probe.strictNegotiatedContentType ?? null,
          probe.strictNegotiationAnswered === undefined
            ? null
            : probe.strictNegotiationAnswered
              ? 1
              : 0,
          probe.mdVariantAnswered === undefined
            ? null
            : probe.mdVariantAnswered
              ? 1
              : 0,
          probe.fetchedAt
        );
      },
      catch: (e) => StorageError.write(e),
    });
  }

  getMarkdownProbe(
    crawlId: string
  ): Effect.Effect<MarkdownProbeRecord | null, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare(
          "SELECT * FROM markdown_response WHERE crawl_id = ?"
        );
        const row = stmt.get(crawlId) as Record<string, unknown> | undefined;
        if (!row) return null;
        return {
          negotiatedUrl: row.negotiated_url as string,
          negotiatedContentType: row.negotiated_content_type as string | null,
          servesMarkdown: (row.serves_markdown as number) === 1,
          mdVariantUrl: row.md_variant_url as string,
          mdVariantExists: (row.md_variant_exists as number) === 1,
          mdVariantContentType: row.md_variant_content_type as string | null,
          // Columns added in schema v17, undefined (not null) on rows persisted
          // before this migration ran, since `row.x` is `undefined` for a column
          // SQLite has no value for yet vs. a column that exists and is NULL.
          negotiatedVary:
            (row.negotiated_vary as string | null | undefined) ?? null,
          markdownTokensHeader:
            (row.markdown_tokens_header as string | null | undefined) ?? null,
          originalTokensHeader:
            (row.original_tokens_header as string | null | undefined) ?? null,
          alternateMarkdownUrl:
            (row.alternate_markdown_url as string | null | undefined) ?? null,
          negotiatedStatus:
            (row.negotiated_status as number | null | undefined) ?? null,
          strictNegotiatedStatus:
            (row.strict_negotiated_status as number | null | undefined) ?? null,
          strictNegotiatedContentType:
            (row.strict_negotiated_content_type as string | null | undefined) ??
            null,
          ...answeredFlag(
            "strictNegotiationAnswered",
            row.strict_negotiation_answered
          ),
          ...answeredFlag("mdVariantAnswered", row.md_variant_answered),
          fetchedAt: row.fetched_at as number,
        };
      },
      catch: (e) => StorageError.read(e),
    });
  }

  // AX: well-known/agent-file probes, JSON blob per crawl.
  setWellKnownProbe(
    crawlId: string,
    probe: WellKnownProbeRecord
  ): Effect.Effect<void, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare(`
          INSERT OR REPLACE INTO agent_well_known (crawl_id, probes, fetched_at)
          VALUES (?, ?, ?)
        `);
        stmt.run(crawlId, JSON.stringify(probe.probes), probe.fetchedAt);
      },
      catch: (e) => StorageError.write(e),
    });
  }

  getWellKnownProbe(
    crawlId: string
  ): Effect.Effect<WellKnownProbeRecord | null, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare(
          "SELECT * FROM agent_well_known WHERE crawl_id = ?"
        );
        const row = stmt.get(crawlId) as Record<string, unknown> | undefined;
        if (!row) return null;
        return {
          probes: this.safeJsonParse<WellKnownProbeRecord["probes"]>(
            row.probes as string,
            []
          ),
          fetchedAt: row.fetched_at as number,
        };
      },
      catch: (e) => StorageError.read(e),
    });
  }

  // AX: homepage access probes (browser/gptbot/claude-user), JSON blob per crawl.
  setAgentAccess(
    crawlId: string,
    access: AgentAccessRecord
  ): Effect.Effect<void, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare(`
          INSERT OR REPLACE INTO agent_access (crawl_id, probes, fetched_at)
          VALUES (?, ?, ?)
        `);
        stmt.run(crawlId, JSON.stringify(access.probes), access.fetchedAt);
      },
      catch: (e) => StorageError.write(e),
    });
  }

  getAgentAccess(
    crawlId: string
  ): Effect.Effect<AgentAccessRecord | null, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare(
          "SELECT * FROM agent_access WHERE crawl_id = ?"
        );
        const row = stmt.get(crawlId) as Record<string, unknown> | undefined;
        if (!row) return null;
        return {
          probes: this.safeJsonParse<AgentAccessRecord["probes"]>(
            row.probes as string,
            []
          ),
          fetchedAt: row.fetched_at as number,
        };
      },
      catch: (e) => StorageError.read(e),
    });
  }

  // AX: robots.txt-derived RSL licensing fetch.
  setRsl(
    crawlId: string,
    rsl: RslRecord
  ): Effect.Effect<void, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare(`
          INSERT OR REPLACE INTO agent_rsl (crawl_id, license_urls, robots_has_license, link_header_present, documents, fetched_at)
          VALUES (?, ?, ?, ?, ?, ?)
        `);
        stmt.run(
          crawlId,
          JSON.stringify(rsl.licenseUrls),
          rsl.robotsHasLicense ? 1 : 0,
          rsl.linkHeaderPresent ? 1 : 0,
          JSON.stringify(rsl.documents),
          rsl.fetchedAt
        );
      },
      catch: (e) => StorageError.write(e),
    });
  }

  getRsl(
    crawlId: string
  ): Effect.Effect<RslRecord | null, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare("SELECT * FROM agent_rsl WHERE crawl_id = ?");
        const row = stmt.get(crawlId) as Record<string, unknown> | undefined;
        if (!row) return null;
        return {
          licenseUrls: this.safeJsonParse<string[]>(
            row.license_urls as string,
            []
          ),
          robotsHasLicense: (row.robots_has_license as number) === 1,
          linkHeaderPresent: (row.link_header_present as number) === 1,
          documents: this.safeJsonParse<RslRecord["documents"]>(
            row.documents as string,
            []
          ),
          fetchedAt: row.fetched_at as number,
        };
      },
      catch: (e) => StorageError.read(e),
    });
  }

  addSitemap(
    crawlId: string,
    sitemap: SitemapRecord
  ): Effect.Effect<void, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare(`
          INSERT OR REPLACE INTO sitemaps (crawl_id, url, type, url_count, child_sitemaps, errors, fetched_at, is_news_sitemap)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `);
        stmt.run(
          crawlId,
          sitemap.url,
          sitemap.type,
          sitemap.urlCount,
          JSON.stringify(sitemap.childSitemaps),
          JSON.stringify(sitemap.errors),
          sitemap.fetchedAt,
          sitemap.isNewsSitemap ? 1 : 0
        );
      },
      catch: (e) => StorageError.write(e),
    });
  }

  getSitemaps(
    crawlId: string
  ): Effect.Effect<SitemapRecord[], StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare("SELECT * FROM sitemaps WHERE crawl_id = ?");
        const rows = stmt.all(crawlId) as Record<string, unknown>[];
        return rows.map((row) => ({
          url: row.url as string,
          type: row.type as SitemapRecord["type"],
          urlCount: row.url_count as number,
          childSitemaps: this.safeJsonParse<string[]>(
            row.child_sitemaps as string,
            []
          ),
          errors: this.safeJsonParse<string[]>(row.errors as string, []),
          fetchedAt: row.fetched_at as number,
          // NULL on any sitemap stored before v21, reads back false, the old behaviour.
          isNewsSitemap: Boolean(row.is_news_sitemap),
        }));
      },
      catch: (e) => StorageError.read(e),
    });
  }

  addSitemapUrls(
    crawlId: string,
    urls: SitemapUrlRecord[]
  ): Effect.Effect<void, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare(`
          INSERT INTO sitemap_urls (crawl_id, sitemap_url, loc, lastmod, changefreq, priority, images, images_truncated)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `);

        const transaction = db.transaction(() => {
          for (const url of urls) {
            stmt.run(
              crawlId,
              url.sitemapUrl,
              url.loc,
              url.lastmod ?? null,
              url.changefreq ?? null,
              url.priority ?? null,
              url.images && url.images.length > 0
                ? JSON.stringify(url.images)
                : null,
              url.imagesTruncated ? 1 : null
            );
          }
        });
        transaction();
      },
      catch: (e) => StorageError.write(e),
    });
  }

  getSitemapUrls(
    crawlId: string,
    sitemapUrl: string
  ): Effect.Effect<SitemapUrlRecord[], StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare(
          "SELECT * FROM sitemap_urls WHERE crawl_id = ? AND sitemap_url = ?"
        );
        const rows = stmt.all(crawlId, sitemapUrl) as Record<string, unknown>[];
        return rows.map((row) => ({
          sitemapUrl: row.sitemap_url as string,
          loc: row.loc as string,
          lastmod: (row.lastmod as string | null) ?? undefined,
          changefreq: (row.changefreq as string | null) ?? undefined,
          priority: (row.priority as number | null) ?? undefined,
          // NULL on rows written before v50, or when the entry declared none: no image entries.
          ...sitemapUrlImages(row),
        }));
      },
      catch: (e) => StorageError.read(e),
    });
  }

  // Stats
  updateStats(
    crawlId: string,
    updates: Partial<CrawlStats>
  ): Effect.Effect<void, StorageError, never> {
    return Effect.gen(this, function* () {
      const crawl = yield* this.getCrawl(crawlId);
      if (!crawl) return;

      const newStats = { ...crawl.stats, ...updates };
      yield* this.updateCrawl(crawlId, { stats: newStats });
    });
  }

  getStats(
    crawlId: string
  ): Effect.Effect<CrawlStats | null, StorageError, never> {
    return Effect.gen(this, function* () {
      const crawl = yield* this.getCrawl(crawlId);
      return crawl?.stats ?? null;
    });
  }

  saveResourceSizes(
    crawlId: string,
    records: ResourceSizeRecord[]
  ): Effect.Effect<void, StorageError, never> {
    return Effect.try({
      try: () => {
        if (records.length === 0) return;
        const db = this.getDb();
        const stmt = db.prepare(`
          INSERT OR REPLACE INTO resource_sizes (
            crawl_id, type, url, status, error, content_type, size_bytes, source_pages,
            content_encoding, transfer_bytes, cache_control, etag, last_modified, vary, cache_reason,
            natural_width, natural_height, animated
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        const transaction = db.transaction(() => {
          for (const record of records) {
            stmt.run(
              crawlId,
              record.type,
              record.url,
              record.status,
              record.error,
              record.contentType,
              record.sizeBytes,
              JSON.stringify(record.sourcePages),
              record.contentEncoding ?? null,
              record.transferBytes ?? null,
              record.cacheControl ?? null,
              record.etag ?? null,
              record.lastModified ?? null,
              record.vary ?? null,
              record.cacheReason ?? null,
              record.naturalWidth ?? null,
              record.naturalHeight ?? null,
              record.animated == null ? null : record.animated ? 1 : 0
            );
          }
        });
        transaction();
      },
      catch: (e) => StorageError.write(e),
    });
  }

  getResourceSizes(
    crawlId: string
  ): Effect.Effect<ResourceSizeRecord[], StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare(
          "SELECT * FROM resource_sizes WHERE crawl_id = ?"
        );
        const rows = stmt.all(crawlId) as Record<string, unknown>[];
        return rows.map((row) => this.rowToResourceSizeRecord(row));
      },
      catch: (e) => StorageError.read(e),
    });
  }

  getCachedResources(
    crawlId: string
  ): Effect.Effect<CachedResourceRecord[], StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        // The single most-recent resource per (type, url) across all OTHER
        // crawls, paired with that crawl's start time (resource_sizes has no
        // per-row timestamp). "Most recent" is ordered by (started_at, crawl_id)
        // so ties on started_at resolve deterministically to ONE row, exactly
        // one row per (type, url), no dupes. Expressed as a NOT EXISTS
        // anti-join (no window functions) for the bun:sqlite version in use.
        const stmt = db.prepare(`
          SELECT rs.*, c.started_at AS started_at
          FROM resource_sizes rs
          JOIN crawls c ON c.id = rs.crawl_id
          WHERE rs.crawl_id != ?
            AND NOT EXISTS (
              SELECT 1
              FROM resource_sizes rs2
              JOIN crawls c2 ON c2.id = rs2.crawl_id
              WHERE rs2.type = rs.type
                AND rs2.url = rs.url
                AND rs2.crawl_id != ?
                AND (
                  c2.started_at > c.started_at
                  OR (c2.started_at = c.started_at AND rs2.crawl_id > rs.crawl_id)
                )
            )
        `);
        const rows = stmt.all(crawlId, crawlId) as Record<string, unknown>[];
        return rows.map((row) => ({
          ...this.rowToResourceSizeRecord(row),
          fetchedAt: (row.started_at as number | null) ?? 0,
        }));
      },
      catch: (e) => StorageError.read(e),
    });
  }

  saveSitemapUrlStatuses(
    crawlId: string,
    statuses: SitemapUrlStatusRecord[]
  ): Effect.Effect<void, StorageError, never> {
    return Effect.try({
      try: () => {
        if (statuses.length === 0) return;
        const db = this.getDb();
        const stmt = db.prepare(`
          INSERT OR REPLACE INTO sitemap_url_statuses (
            crawl_id, url, status, error, rate_limited
          ) VALUES (?, ?, ?, ?, ?)
        `);
        const transaction = db.transaction(() => {
          for (const status of statuses) {
            stmt.run(
              crawlId,
              status.url,
              status.status,
              status.error,
              status.rateLimited ? 1 : null
            );
          }
        });
        transaction();
      },
      catch: (e) => StorageError.write(e),
    });
  }

  getSitemapUrlStatuses(
    crawlId: string
  ): Effect.Effect<SitemapUrlStatusRecord[], StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare(
          "SELECT * FROM sitemap_url_statuses WHERE crawl_id = ?"
        );
        const rows = stmt.all(crawlId) as Record<string, unknown>[];
        return rows.map((row) => ({
          url: row.url as string,
          status: (row.status as number | null) ?? null,
          error: (row.error as string | null) ?? null,
          rateLimited:
            (row.rate_limited as number | null) === 1 ? true : undefined,
        }));
      },
      catch: (e) => StorageError.read(e),
    });
  }

  // Rule results
  saveRuleResults(
    crawlId: string,
    pageUrl: string,
    ruleId: string,
    checks: CheckResult[]
  ): Effect.Effect<void, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare(`
          INSERT INTO rule_results (
            crawl_id, page_url, rule_id, check_name, status, message,
            value, expected, items, details, pages, skip_reason,
            component_occurrences, component_evidence, site_resource_occurrences,
            site_resource_evidence, observation, created_at
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);

        const timestamp = Date.now();
        const transaction = db.transaction(() => {
          for (const check of checks) {
            stmt.run(
              crawlId,
              pageUrl,
              ruleId,
              check.name,
              check.status,
              check.message,
              // `!= null`, not `!== undefined`: `String(null)` is the STRING
              // "null", and a check whose value is genuinely null then reads
              // back as a literal "null" in the report (repo#2343). The report
              // is the only reader, and it renders a missing value as absent.
              check.value != null ? String(check.value) : null,
              check.expected != null ? String(check.expected) : null,
              check.items ? JSON.stringify(check.items) : null,
              check.details ? JSON.stringify(check.details) : null,
              check.pages ? JSON.stringify(check.pages) : null,
              check.skipReason || null,
              check.componentOccurrences?.length
                ? JSON.stringify(
                    packComponentOccurrences(check.componentOccurrences)
                  )
                : null,
              check.componentEvidence
                ? JSON.stringify(check.componentEvidence)
                : null,
              // Stored unpacked: unlike component occurrences, which repeat six
              // 128-bit digests per row, a resource occurrence is four short
              // strings, so a shape table would cost more than it saves.
              check.siteResourceOccurrences?.length
                ? JSON.stringify(check.siteResourceOccurrences)
                : null,
              check.siteResourceEvidence
                ? JSON.stringify(check.siteResourceEvidence)
                : null,
              check.observation ? JSON.stringify(check.observation) : null,
              timestamp
            );
          }
        });
        transaction();
      },
      catch: (e) => StorageError.write(e),
    });
  }

  getRuleResults(
    crawlId: string,
    pageUrl?: string
  ): Effect.Effect<CheckResult[], StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        let query = "SELECT * FROM rule_results WHERE crawl_id = ?";
        const params: unknown[] = [crawlId];

        if (pageUrl !== undefined) {
          query += " AND page_url = ?";
          params.push(pageUrl);
        }

        const stmt = db.prepare(query);
        const rows = stmt.all(
          ...(params as (string | number | null)[])
        ) as Record<string, unknown>[];

        return rows.map((row) => ({
          name: row.check_name as string,
          status: row.status as CheckResult["status"],
          message: row.message as string,
          value:
            row.value !== null ? (row.value as string | number) : undefined,
          expected:
            row.expected !== null
              ? (row.expected as string | number)
              : undefined,
        }));
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /**
   * Batch save rule results for multiple pages in a single transaction
   */
  /**
   * Newest cached page-rule payload for each of `cacheKeys` (#1990).
   *
   * The key already encodes the page's url and every input its rules read, so a
   * hit is exact and a miss is silent. Read across crawls: a warm audit looks up
   * what the PREVIOUS audit stored. Chunked because SQLite caps bound parameters
   * (default 32k) and a page batch could otherwise exceed it on a large crawl.
   *
   * Returns the payload as the JSON text that was stored; decoding it is the
   * engine's business, not storage's.
   */
  loadPageRuleCache(
    cacheKeys: readonly string[]
  ): Effect.Effect<Map<string, string>, StorageError, never> {
    return Effect.try({
      try: () => {
        const out = new Map<string, string>();
        if (cacheKeys.length === 0) return out;
        const db = this.getDb();
        const CHUNK = 400;
        for (let i = 0; i < cacheKeys.length; i += CHUNK) {
          const chunk = cacheKeys.slice(i, i + CHUNK);
          const placeholders = chunk.map(() => "?").join(",");
          // ONE row per key, chosen in SQL. Every retained audit holds a row for
          // an unchanged page, so selecting them all and letting the last write
          // win would decompress (pages x retained audits) payloads per audit ,
          // work that grows with history rather than with the crawl, which is
          // exactly what a per-page cache must not do (#1908).
          //
          // `max(created_at)` with bare columns is SQLite's documented
          // min/max-aggregate case: the other columns come from the row holding
          // the maximum. Rows tie when two audits land in the same millisecond and
          // SQLite may then return either, harmless HERE and only here, because
          // the key covers every input that determines the payload, so two rows
          // sharing a key hold the same bytes.
          const rows = db
            .query(
              `SELECT cache_key, payload, max(created_at) AS newest
               FROM page_rule_cache
               WHERE cache_key IN (${placeholders})
               GROUP BY cache_key`
            )
            .all(...chunk) as Array<{
            cache_key: string;
            payload: Uint8Array<ArrayBuffer>;
          }>;
          for (const row of rows) {
            out.set(
              row.cache_key,
              Buffer.from(Bun.gunzipSync(row.payload)).toString("utf8")
            );
          }
        }
        return out;
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /**
   * Write this crawl's page-rule cache entries (#1990), gzipped, in one
   * transaction.
   *
   * Called with EVERY page the audit scored, replayed pages included, that
   * carry-forward is what lets `retireCrawls` delete an older crawl's rows
   * without making the next audit cold.
   */
  savePageRuleCacheBatch(
    crawlId: string,
    entries: ReadonlyArray<{
      normalizedUrl: string;
      cacheKey: string;
      payload: string;
    }>
  ): Effect.Effect<void, StorageError, never> {
    return Effect.try({
      try: () => {
        if (entries.length === 0) return;
        const db = this.getDb();
        const stmt = db.prepare(`
          INSERT OR REPLACE INTO page_rule_cache (
            crawl_id, normalized_url, cache_key, payload, created_at
          ) VALUES (?, ?, ?, ?, ?)
        `);
        const now = Date.now();
        const transaction = db.transaction(() => {
          for (const entry of entries) {
            stmt.run(
              crawlId,
              entry.normalizedUrl,
              entry.cacheKey,
              gzipped(entry.payload),
              now
            );
          }
        });
        transaction();
      },
      catch: (e) => StorageError.write(e),
    });
  }

  /**
   * Write this crawl's entity map (#2091) into `entities`, `entity_edges` and
   * `entity_occurrences`, in one transaction.
   *
   * Replaces the crawl's rows rather than merging: the map is rebuilt from every
   * page on every audit, so a leftover row from a previous write of the SAME
   * crawl id (a resumed or re-analyzed run) would be an entity the site no
   * longer declares. `squirrel analyze` re-running over an existing crawl is
   * exactly that case, and it is the normal path, not an edge case.
   *
   * `pages` is the UNCAPPED declaring-page list per entity. The document caps
   * `node.pages` for size; this table does not, so "every page that declares
   * this Organization" stays answerable.
   */
  saveEntityMap(
    crawlId: string,
    map: {
      nodes: ReadonlyArray<{
        key: string;
        id: string | null;
        types: string[];
        name: string | null;
        properties: unknown;
        occurrences: number;
        conflicts: unknown;
        danglingRefs: number;
        pageLocal: boolean;
      }>;
      edges: ReadonlyArray<{
        source: string;
        predicate: string;
        target: string;
        dangling: boolean;
        occurrences: number;
        pages: readonly string[];
        morePages: number;
      }>;
      occurrences: ReadonlyArray<{ key: string; normalizedUrl: string }>;
      /** Per-page figures (#2105). Omitted by a caller that has none. */
      pages?: ReadonlyArray<{
        url: string;
        entityCount: number;
        references: readonly string[];
      }>;
    }
  ): Effect.Effect<void, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const pageCounts = new Map<string, number>();
        for (const row of map.occurrences) {
          pageCounts.set(row.key, (pageCounts.get(row.key) ?? 0) + 1);
        }

        const insertNode = db.prepare(`
          INSERT OR REPLACE INTO entities (
            crawl_id, key, entity_id, types, name, properties,
            occurrences, page_count, conflicts, dangling_refs, page_local
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        const insertEdge = db.prepare(`
          INSERT OR REPLACE INTO entity_edges (
            crawl_id, source, predicate, target, dangling, occurrences, pages, more_pages
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `);
        const insertOccurrence = db.prepare(`
          INSERT OR REPLACE INTO entity_occurrences (crawl_id, key, normalized_url)
          VALUES (?, ?, ?)
        `);

        const transaction = db.transaction(() => {
          db.prepare("DELETE FROM entity_map_pages WHERE crawl_id = ?").run(
            crawlId
          );
          db.prepare("DELETE FROM entity_map_runs WHERE crawl_id = ?").run(
            crawlId
          );
          db.prepare("DELETE FROM entity_occurrences WHERE crawl_id = ?").run(
            crawlId
          );
          db.prepare("DELETE FROM entity_edges WHERE crawl_id = ?").run(
            crawlId
          );
          db.prepare("DELETE FROM entities WHERE crawl_id = ?").run(crawlId);

          for (const node of map.nodes) {
            insertNode.run(
              crawlId,
              node.key,
              node.id,
              JSON.stringify(node.types),
              node.name,
              JSON.stringify(node.properties),
              node.occurrences,
              pageCounts.get(node.key) ?? 0,
              JSON.stringify(node.conflicts),
              node.danglingRefs,
              node.pageLocal ? 1 : 0
            );
          }
          const edgesPerSource = new Map<string, number>();
          for (const edge of map.edges) {
            const kept = edgesPerSource.get(edge.source) ?? 0;
            if (kept >= MAX_STORED_EDGES_PER_SOURCE) continue;
            edgesPerSource.set(edge.source, kept + 1);
            insertEdge.run(
              crawlId,
              edge.source,
              edge.predicate,
              edge.target,
              edge.dangling ? 1 : 0,
              edge.occurrences,
              JSON.stringify(edge.pages),
              edge.morePages
            );
          }
          for (const row of map.occurrences) {
            insertOccurrence.run(crawlId, row.key, row.normalizedUrl);
          }
          const insertPage = db.prepare(`
            INSERT OR REPLACE INTO entity_map_pages (crawl_id, normalized_url, entity_count, refs)
            VALUES (?, ?, ?, ?)
          `);
          for (const page of map.pages ?? []) {
            if (page.entityCount === 0 && page.references.length === 0)
              continue;
            const sorted =
              page.references.length > MAX_STORED_PAGE_REFS
                ? [...page.references].sort()
                : page.references;
            insertPage.run(
              crawlId,
              page.url,
              page.entityCount,
              JSON.stringify(
                sorted.length > MAX_STORED_PAGE_REFS
                  ? {
                      keys: sorted.slice(0, MAX_STORED_PAGE_REFS),
                      total: sorted.length,
                    }
                  : sorted
              )
            );
          }
          db.prepare(
            "INSERT OR REPLACE INTO entity_map_runs (crawl_id, written_at) VALUES (?, ?)"
          ).run(crawlId, Date.now());
        });
        transaction();
      },
      catch: (e) => StorageError.write(e),
    });
  }

  /**
   * Read back one crawl's stored entity rows (#2091).
   *
   * Returns the rows as stored, JSON columns decoded. Deliberately not the
   * `EntityMap` document: the document carries a summary and per-page lists the
   * tables do not, and reconstructing a half-true one would be worse than
   * handing back exactly what is there.
   */
  getEntityMapRows(crawlId: string): Effect.Effect<
    {
      nodes: Array<{
        key: string;
        id: string | null;
        types: string[];
        name: string | null;
        properties: Record<string, unknown>;
        occurrences: number;
        pageCount: number;
        conflicts: unknown[];
        danglingRefs: number;
        pageLocal: boolean;
      }>;
      edges: Array<{
        source: string;
        predicate: string;
        target: string;
        dangling: boolean;
        occurrences: number;
        /** Null when the row predates migration 31 and the pages were not recorded. */
        pages: string[] | null;
        morePages: number;
      }>;
      occurrences: Array<{ key: string; normalizedUrl: string }>;
      /** True when this crawl's map was written, even if it came out empty (#2105). */
      written: boolean;
      /** Per-page figures; empty on a crawl that did not record them. */
      pages: Array<{
        url: string;
        entityCount: number;
        /** At most MAX_STORED_PAGE_REFS sorted keys (#2135). */
        references: string[];
        /** Distinct keys the page referenced before the cap. */
        referencesTotal: number;
      }>;
      /** Rows skipped because they could not be decoded (#2135). */
      warnings: string[];
    },
    StorageError,
    never
  > {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const nodeRows = db
          .prepare(
            `SELECT key, entity_id, types, name, properties, occurrences,
                    page_count, conflicts, dangling_refs, page_local
             FROM entities WHERE crawl_id = ? ORDER BY key`
          )
          .all(crawlId) as Array<{
          key: string;
          entity_id: string | null;
          types: string;
          name: string | null;
          properties: string;
          occurrences: number;
          page_count: number;
          conflicts: string;
          dangling_refs: number;
          page_local: number;
        }>;
        const edgeRows = db
          .prepare(
            `SELECT source, predicate, target, dangling, occurrences, pages, more_pages
             FROM entity_edges WHERE crawl_id = ? ORDER BY source, target, predicate`
          )
          .all(crawlId) as Array<{
          source: string;
          predicate: string;
          target: string;
          dangling: number;
          occurrences: number;
          pages: string | null;
          more_pages: number | null;
        }>;
        const occurrenceRows = db
          .prepare(
            `SELECT key, normalized_url FROM entity_occurrences
             WHERE crawl_id = ? ORDER BY key, normalized_url`
          )
          .all(crawlId) as Array<{ key: string; normalized_url: string }>;

        const written =
          db
            .prepare("SELECT 1 AS one FROM entity_map_runs WHERE crawl_id = ?")
            .get(crawlId) != null;
        const pageRows = db
          .prepare(
            `SELECT normalized_url, entity_count, refs FROM entity_map_pages
             WHERE crawl_id = ? ORDER BY normalized_url`
          )
          .all(crawlId) as Array<{
          normalized_url: string;
          entity_count: number;
          refs: string;
        }>;

        const warnings: string[] = [];
        const pages: Array<{
          url: string;
          entityCount: number;
          references: string[];
          referencesTotal: number;
        }> = [];
        for (const row of pageRows) {
          try {
            const { keys, total } = decodeStoredRefs(row.refs);
            pages.push({
              url: row.normalized_url,
              entityCount: row.entity_count,
              references: keys,
              referencesTotal: total,
            });
          } catch (e) {
            // One corrupt row must not fail the whole crawl's map (#2135).
            warnings.push(
              `skipped corrupt entity refs for ${row.normalized_url}: ${e instanceof Error ? e.message : String(e)}`
            );
          }
        }

        return {
          written,
          warnings,
          pages,
          nodes: nodeRows.map((row) => ({
            key: row.key,
            id: row.entity_id,
            // Written by this class from a validated document, so a parse
            // failure means a corrupt DB, not untrusted input.
            types: JSON.parse(row.types) as string[],
            name: row.name,
            properties: JSON.parse(row.properties) as Record<string, unknown>,
            occurrences: row.occurrences,
            pageCount: row.page_count,
            conflicts: JSON.parse(row.conflicts) as unknown[],
            danglingRefs: row.dangling_refs,
            pageLocal: row.page_local === 1,
          })),
          edges: edgeRows.map((row) => ({
            source: row.source,
            predicate: row.predicate,
            target: row.target,
            dangling: row.dangling === 1,
            occurrences: row.occurrences,
            pages:
              row.pages === null ? null : (JSON.parse(row.pages) as string[]),
            morePages: row.more_pages ?? 0,
          })),
          occurrences: occurrenceRows.map((row) => ({
            key: row.key,
            normalizedUrl: row.normalized_url,
          })),
        };
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /**
   * Copy existing cache entries into this crawl, by key (#1990).
   *
   * A replayed page's stored bytes are already exactly right, so this is a pure
   * SQL row copy: no decode, no re-encode, no re-compress. Doing it the other way
   * would put a full serialize + gzip of every page back on the warm run, which is
   * the run the whole feature exists to make cheap.
   *
   * Silently skips a key with no row, the only way that happens is the entry
   * being retired between the read and the write, and a missing carry-forward
   * costs the NEXT audit a page's rules, never this one's correctness.
   */
  carryForwardPageRuleCache(
    crawlId: string,
    entries: ReadonlyArray<{ normalizedUrl: string; cacheKey: string }>
  ): Effect.Effect<void, StorageError, never> {
    return Effect.try({
      try: () => {
        if (entries.length === 0) return;
        const db = this.getDb();
        const stmt = db.prepare(`
          INSERT OR REPLACE INTO page_rule_cache (
            crawl_id, normalized_url, cache_key, payload, created_at
          )
          SELECT ?, ?, cache_key, payload, ?
          FROM page_rule_cache WHERE cache_key = ?
          ORDER BY created_at DESC LIMIT 1
        `);
        const now = Date.now();
        const transaction = db.transaction(() => {
          for (const entry of entries) {
            stmt.run(crawlId, entry.normalizedUrl, now, entry.cacheKey);
          }
        });
        transaction();
      },
      catch: (e) => StorageError.write(e),
    });
  }

  /**
   * Insert a batch of rule results in one transaction. `replace` first deletes
   * the crawl's existing rule results in the same transaction, so re-running
   * the rules over a stored crawl (`squirrel analyze`, #844) leaves exactly one
   * set, and a failed write leaves the old set in place.
   */
  saveRuleResultsBatch(
    crawlId: string,
    pageResults: Map<string, { ruleId: string; checks: CheckResult[] }[]>,
    options: { replace?: boolean } = {}
  ): Effect.Effect<void, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const clear = db.prepare("DELETE FROM rule_results WHERE crawl_id = ?");
        const stmt = db.prepare(`
          INSERT INTO rule_results (
            crawl_id, page_url, rule_id, check_name, status, message,
            value, expected, items, details, pages, skip_reason,
            component_occurrences, component_evidence, site_resource_occurrences,
            site_resource_evidence, observation, created_at
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);

        const timestamp = Date.now();
        const transaction = db.transaction(() => {
          if (options.replace) clear.run(crawlId);
          for (const [pageUrl, results] of pageResults) {
            for (const { ruleId, checks } of results) {
              for (const check of checks) {
                stmt.run(
                  crawlId,
                  pageUrl,
                  ruleId,
                  check.name,
                  check.status,
                  check.message,
                  // See the single-row writer above (repo#2343).
                  check.value != null ? String(check.value) : null,
                  check.expected != null ? String(check.expected) : null,
                  check.items ? JSON.stringify(check.items) : null,
                  check.details ? JSON.stringify(check.details) : null,
                  check.pages ? JSON.stringify(check.pages) : null,
                  check.skipReason || null,
                  check.componentOccurrences?.length
                    ? JSON.stringify(
                        packComponentOccurrences(check.componentOccurrences)
                      )
                    : null,
                  check.componentEvidence
                    ? JSON.stringify(check.componentEvidence)
                    : null,
                  check.siteResourceOccurrences?.length
                    ? JSON.stringify(check.siteResourceOccurrences)
                    : null,
                  check.siteResourceEvidence
                    ? JSON.stringify(check.siteResourceEvidence)
                    : null,
                  check.observation ? JSON.stringify(check.observation) : null,
                  timestamp
                );
              }
            }
          }
        });
        transaction();
      },
      catch: (e) => StorageError.write(e),
    });
  }

  /**
   * Get all link appearances grouped by page URL
   * Returns Map<pageUrl, LinkAppearanceRecord[]>
   */
  getAllLinkAppearancesByPage(
    crawlId: string
  ): Effect.Effect<Map<string, LinkAppearanceRecord[]>, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare(
          "SELECT * FROM link_appearances WHERE crawl_id = ? ORDER BY page_url"
        );
        const rows = stmt.all(crawlId) as Record<string, unknown>[];

        const result = new Map<string, LinkAppearanceRecord[]>();
        for (const row of rows) {
          const record = this.rowToLinkAppearanceRecord(row);
          const existing = result.get(record.pageUrl) ?? [];
          existing.push(record);
          result.set(record.pageUrl, existing);
        }
        return result;
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /**
   * Get all image appearances grouped by page URL
   * Returns Map<pageUrl, ImageAppearanceRecord[]>
   */
  getAllImageAppearancesByPage(
    crawlId: string
  ): Effect.Effect<Map<string, ImageAppearanceRecord[]>, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare(
          "SELECT * FROM image_appearances WHERE crawl_id = ? ORDER BY page_url"
        );
        const rows = stmt.all(crawlId) as Record<string, unknown>[];

        const result = new Map<string, ImageAppearanceRecord[]>();
        for (const row of rows) {
          const record = this.rowToImageAppearanceRecord(row);
          const existing = result.get(record.pageUrl) ?? [];
          existing.push(record);
          result.set(record.pageUrl, existing);
        }
        return result;
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /**
   * Get all link appearances grouped by href
   * Returns Map<href, LinkAppearanceRecord[]>
   * Used to batch-lookup appearances for multiple links in one query
   */
  getAllLinkAppearancesByHref(
    crawlId: string
  ): Effect.Effect<Map<string, LinkAppearanceRecord[]>, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare(
          "SELECT * FROM link_appearances WHERE crawl_id = ? ORDER BY href"
        );
        const rows = stmt.all(crawlId) as Record<string, unknown>[];

        const result = new Map<string, LinkAppearanceRecord[]>();
        for (const row of rows) {
          const record = this.rowToLinkAppearanceRecord(row);
          const existing = result.get(record.href) ?? [];
          existing.push(record);
          result.set(record.href, existing);
        }
        return result;
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /**
   * Get all image appearances grouped by src
   * Returns Map<src, ImageAppearanceRecord[]>
   * Used to batch-lookup appearances for multiple images in one query
   */
  getAllImageAppearancesBySrc(
    crawlId: string
  ): Effect.Effect<Map<string, ImageAppearanceRecord[]>, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare(
          "SELECT * FROM image_appearances WHERE crawl_id = ? ORDER BY src"
        );
        const rows = stmt.all(crawlId) as Record<string, unknown>[];

        const result = new Map<string, ImageAppearanceRecord[]>();
        for (const row of rows) {
          const record = this.rowToImageAppearanceRecord(row);
          const existing = result.get(record.src) ?? [];
          existing.push(record);
          result.set(record.src, existing);
        }
        return result;
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /**
   * Get link appearances for a specific page (uses index on page_url)
   */
  getLinkAppearancesForPage(
    crawlId: string,
    pageUrl: string
  ): Effect.Effect<LinkAppearanceRecord[], StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare(
          "SELECT * FROM link_appearances WHERE crawl_id = ? AND page_url = ?"
        );
        const rows = stmt.all(crawlId, pageUrl) as Record<string, unknown>[];
        return rows.map((row) => this.rowToLinkAppearanceRecord(row));
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /**
   * Get image appearances for a specific page (uses index on page_url)
   */
  getImageAppearancesForPage(
    crawlId: string,
    pageUrl: string
  ): Effect.Effect<ImageAppearanceRecord[], StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare(
          "SELECT * FROM image_appearances WHERE crawl_id = ? AND page_url = ?"
        );
        const rows = stmt.all(crawlId, pageUrl) as Record<string, unknown>[];
        return rows.map((row) => this.rowToImageAppearanceRecord(row));
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /**
   * Get rule results grouped by page URL
   * Returns Map<pageUrl, CheckResult[]>
   */
  getRuleResultsByPage(
    crawlId: string
  ): Effect.Effect<Map<string, CheckResult[]>, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare(
          "SELECT * FROM rule_results WHERE crawl_id = ? ORDER BY page_url"
        );
        const rows = stmt.all(crawlId) as Record<string, unknown>[];

        const result = new Map<string, CheckResult[]>();
        for (const row of rows) {
          const pageUrl = row.page_url as string;
          const check = this.rowToCheckResult(row);
          const existing = result.get(pageUrl) ?? [];
          existing.push(check);
          result.set(pageUrl, existing);
        }
        return result;
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /**
   * Get rule results grouped by rule_id
   * Returns Map<ruleId, CheckResult[]>
   */
  getRuleResultsByRuleId(
    crawlId: string
  ): Effect.Effect<Map<string, CheckResult[]>, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare(
          "SELECT * FROM rule_results WHERE crawl_id = ? ORDER BY rule_id"
        );
        const rows = stmt.all(crawlId) as Record<string, unknown>[];

        const result = new Map<string, CheckResult[]>();
        for (const row of rows) {
          const ruleId = row.rule_id as string;
          const check = this.rowToCheckResult(row);
          const existing = result.get(ruleId) ?? [];
          existing.push(check);
          result.set(ruleId, existing);
        }
        return result;
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /**
   * How many distinct rules reported on each page: rules with at least one
   * non-skipped check stored under that page (#1260). Site-scope results are stored
   * under the empty page url and are not counted. One indexed GROUP BY, no checks
   * materialized.
   */
  getRuleCountsByPage(
    crawlId: string
  ): Effect.Effect<Map<string, number>, StorageError, never> {
    return Effect.try({
      try: () => {
        const rows = this.getDb()
          .prepare(
            "SELECT page_url AS url, COUNT(DISTINCT rule_id) AS n FROM rule_results WHERE crawl_id = ? AND page_url != '' AND status != 'skipped' GROUP BY page_url"
          )
          .all(crawlId) as Array<{ url: string; n: number }>;
        return new Map(rows.map((row) => [row.url, row.n]));
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /**
   * The URLs the crawl requested but could not store a page for (#1396): frontier entries that failed (a connection
   * error, a rate limit, an HTTP error with no stored response) or were skipped (excluded, out of scope, blocked by
   * robots.txt), and have no stored page. At most `limit` entries, failed requests before skipped URLs (so a cap never cuts an error to keep a skip), each group oldest first then by URL, and the true `total`.
   */
  getUnstoredFrontierEntries(
    crawlId: string,
    limit: number
  ): Effect.Effect<
    {
      entries: Array<{
        url: string;
        status: "failed" | "skipped";
        reason: string | null;
      }>;
      total: number;
    },
    StorageError,
    never
  > {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const unstored =
          "FROM frontier f WHERE f.crawl_id = ? AND f.status IN ('failed', 'skipped') AND NOT EXISTS (SELECT 1 FROM pages p WHERE p.crawl_id = f.crawl_id AND p.normalized_url = f.normalized_url)";
        const rows = db
          .prepare(
            `SELECT f.normalized_url AS url, f.status AS status, f.reason AS reason ${unstored} ORDER BY (f.status = 'skipped'), f.enqueued_at, f.normalized_url LIMIT ?`
          )
          .all(crawlId, Math.max(0, Math.floor(limit))) as Array<{
          url: string;
          status: "failed" | "skipped";
          reason: string | null;
        }>;
        const total = (
          db.prepare(`SELECT COUNT(*) AS n ${unstored}`).get(crawlId) as {
            n: number;
          }
        ).n;
        return { entries: rows, total };
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /**
   * Both groupings of a crawl's rule results, from ONE materialization (#1920).
   *
   * `getRuleResultsByPage` and `getRuleResultsByRuleId` differ only in their
   * `ORDER BY`; every other line, including the CheckResult built per row, is
   * the same. The report path calls both, so a crawl's checks were read twice
   * and materialized twice: at 1,000 pages that is 203,687 rows, 204 per page,
   * and about 500 bytes of object per 55 bytes of data. Measured in isolation,
   * the two reads grow RSS by 441 MB against 249 MB for this one.
   *
   * ORDER COMES FROM SQLITE, not from a rule about ties. An earlier version of
   * this read once `ORDER BY id` and grouped, having measured that both original
   * queries returned their ties in `id` order. That was incidental to today's
   * indexes: with an index on `(crawl_id, rule_id, page_url)` the per-rule query
   * returns its ties in page_url order instead, and the emitted issue order
   * changes with it. SQLite leaves tied `ORDER BY` rows unordered by contract.
   *
   * So the heavy work happens once and the ORDER is asked for twice, with the
   * same `ORDER BY` each original used, reading only `id` and the grouping key.
   * Those two extra queries carry integers and one short string per row instead
   * of a parsed CheckResult, and the result is byte-identical to the readers
   * this replaces under any index or query plan.
   *
   * The materialization is compact: rows stream through `iterate()`, each check
   * carries only its defined keys, and repeated primitive strings are interned
   * within the call (1,474 distinct messages over 223,132 rows on a 1,000-page
   * crawl, and a page url repeats once per check on its page). On that crawl the
   * read's retained heap fell from 96 to 63 MB. Objects parsed from JSON columns
   * stay per row, since downstream code mutates checks.
   */
  getRuleResultsGrouped(crawlId: string): Effect.Effect<
    {
      byPage: Map<string, CheckResult[]>;
      byRuleId: Map<string, CheckResult[]>;
    },
    StorageError,
    never
  > {
    return Effect.try({
      try: () => {
        const db = this.getDb();

        // The one materialization. Keyed by row id so the ordering passes below
        // can address a check without rebuilding it.
        const byId = new Map<number, CheckResult>();
        // Local to this call, dropped on return. Check names, statuses, messages
        // and page urls repeat massively (a page url once per rule on that page).
        const strings = new Map<string, string>();
        const intern = (s: string): string => {
          const hit = strings.get(s);
          if (hit !== undefined) return hit;
          strings.set(s, s);
          return s;
        };
        // iterate() streams rows so the raw row objects are not all resident.
        for (const row of db
          .prepare("SELECT * FROM rule_results WHERE crawl_id = ?")
          .iterate(crawlId) as Iterable<Record<string, unknown>>) {
          byId.set(row.id as number, this.rowToCheckResult(row, intern));
        }

        // `ORDER BY <column>` verbatim from the reader being replaced, so the
        // sequence is whatever SQLite would have produced there.
        const groupBy = (
          column: "page_url" | "rule_id"
        ): Map<string, CheckResult[]> => {
          const ordered = db
            .prepare(
              `SELECT id, ${column} AS k FROM rule_results WHERE crawl_id = ? ORDER BY ${column}`
            )
            .all(crawlId) as Array<{ id: number; k: string }>;
          const out = new Map<string, CheckResult[]>();
          for (const { id, k } of ordered) {
            const check = byId.get(id);
            // Unreachable: both statements read the same rows in one connection.
            // Skipping rather than asserting keeps a torn read from throwing in
            // the report path, where the alternative is no report at all.
            if (!check) continue;
            const list = out.get(k);
            if (list) list.push(check);
            else out.set(k, [check]);
          }
          return out;
        };

        return { byPage: groupBy("page_url"), byRuleId: groupBy("rule_id") };
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /** How many rule_results rows a crawl has: one indexed COUNT, no row materialized (repo#2352). */
  countRuleResults(
    crawlId: string
  ): Effect.Effect<number, StorageError, never> {
    return Effect.try({
      try: () =>
        (
          this.getDb()
            .prepare(
              "SELECT COUNT(*) AS n FROM rule_results WHERE crawl_id = ?"
            )
            .get(crawlId) as { n: number }
        ).n,
      catch: (e) => StorageError.read(e),
    });
  }

  /**
   * Visit a crawl's rule results one RULE at a time, in rule id order, handing the
   * visitor that rule's checks and dropping them before the next rule is read
   * (repo#2352). The bounded twin of {@link getRuleResultsGrouped}: resident
   * checks are one rule's, never the crawl's. Site checks (`page_url = ''`) are
   * included in their rule's group like any other.
   */
  forEachRuleResultGroup(
    crawlId: string,
    visit: (ruleId: string, checks: CheckResult[]) => void
  ): Effect.Effect<void, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const strings = new Map<string, string>();
        const intern = (s: string): string => {
          const hit = strings.get(s);
          if (hit !== undefined) return hit;
          strings.set(s, s);
          return s;
        };
        let current: string | undefined;
        let checks: CheckResult[] = [];
        for (const row of db
          .prepare(
            "SELECT * FROM rule_results WHERE crawl_id = ? ORDER BY rule_id, id"
          )
          .iterate(crawlId) as Iterable<Record<string, unknown>>) {
          const ruleId = row.rule_id as string;
          if (current !== undefined && ruleId !== current) {
            visit(current, checks);
            checks = [];
            strings.clear();
          }
          current = ruleId;
          checks.push(this.rowToCheckResult(row, intern));
        }
        if (current !== undefined) visit(current, checks);
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /**
   * The pages each of `ruleIds` failed or warned on, for the page map's flags (#701). A page
   * rule stores its page in `page_url`; a site rule stores the pages it names in `items`
   * (`id` for `links/orphan-pages`, `sourcePages` for the duplicate rules), so both are read. Only the rule id, the page
   * and the item ids come back, never a whole check.
   */
  getFlaggedPages(
    crawlId: string,
    ruleIds: readonly string[]
  ): Effect.Effect<Map<string, string[]>, StorageError, never> {
    return Effect.try({
      try: () => {
        const out = new Map<string, string[]>();
        if (ruleIds.length === 0) return out;
        const marks = ruleIds.map(() => "?").join(", ");
        const rows = this.getDb()
          .prepare(
            `SELECT rule_id, page_url, items FROM rule_results WHERE crawl_id = ? AND status IN ('fail', 'warn') AND rule_id IN (${marks})`
          )
          .all(crawlId, ...ruleIds) as Array<{
          rule_id: string;
          page_url: string;
          items: string | null;
        }>;
        for (const row of rows) {
          const urls = new Set<string>();
          if (row.page_url) urls.add(row.page_url);
          if (row.items) {
            try {
              const items = JSON.parse(row.items) as unknown;
              if (Array.isArray(items)) {
                for (const item of items) {
                  const entry = item as {
                    id?: unknown;
                    sourcePages?: unknown;
                  } | null;
                  // A duplicate group names its pages in `sourcePages` (its id is the title);
                  // an orphan names the page as its id.
                  if (Array.isArray(entry?.sourcePages)) {
                    for (const page of entry.sourcePages) {
                      if (typeof page === "string") urls.add(page);
                    }
                  }
                  if (
                    typeof entry?.id === "string" &&
                    /^https?:\/\//.test(entry.id)
                  ) {
                    urls.add(entry.id);
                  }
                }
              }
            } catch {
              // An unreadable items cell names no page.
            }
          }
          const list = out.get(row.rule_id);
          if (list) list.push(...urls);
          else out.set(row.rule_id, [...urls]);
        }
        return out;
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /** One `rule_results` row as a CheckResult. The single definition the three
   * readers share, so a column added to one cannot be forgotten in the others.
   *
   * Only defined keys are set (a key holding `undefined` still costs a slot per
   * row, and JSON.stringify drops it anyway), in a fixed order so serialized
   * output is stable. `intern` dedupes repeated primitive strings across rows;
   * objects parsed from JSON columns are always fresh per row because callers
   * mutate checks. */
  private rowToCheckResult(
    row: Record<string, unknown>,
    intern: (s: string) => string = (s) => s
  ): CheckResult {
    const pageUrl = row.page_url as string;
    const check: CheckResult = {
      name: intern(row.check_name as string),
      status: intern(row.status as string) as CheckResult["status"],
      message: intern(row.message as string),
    };
    if (row.value !== null) {
      const v = row.value as string | number;
      check.value = typeof v === "string" ? intern(v) : v;
    }
    if (row.expected !== null) {
      const v = row.expected as string | number;
      check.expected = typeof v === "string" ? intern(v) : v;
    }
    if (pageUrl) check.pageUrl = intern(pageUrl);
    if (row.items) check.items = JSON.parse(row.items as string);
    if (row.details) check.details = JSON.parse(row.details as string);
    if (row.pages) check.pages = JSON.parse(row.pages as string);
    if (row.skip_reason) check.skipReason = intern(row.skip_reason as string);
    // #2307: additive component evidence. Absent on rows written before the
    // v30 migration, so both stay absent rather than becoming empty arrays:
    // a reader must be able to tell "no evidence recorded" from "none found".
    // Reads BOTH the hoisted form and a plain occurrence array (see the codec).
    if (row.component_occurrences) {
      check.componentOccurrences = unpackComponentOccurrences(
        JSON.parse(row.component_occurrences as string)
      );
    }
    if (row.component_evidence) {
      check.componentEvidence = JSON.parse(
        row.component_evidence as string
      ) as CheckResult["componentEvidence"];
    }
    // #2341, same contract: absent on rows written before the v31 column,
    // never an empty array, so "nothing recorded" stays distinguishable from
    // "recorded nothing" and a legacy audit renders as it always did.
    if (row.site_resource_occurrences) {
      check.siteResourceOccurrences = JSON.parse(
        row.site_resource_occurrences as string
      ) as CheckResult["siteResourceOccurrences"];
    }
    if (row.site_resource_evidence) {
      check.siteResourceEvidence = JSON.parse(
        row.site_resource_evidence as string
      ) as CheckResult["siteResourceEvidence"];
    }
    // repo#2302: absent on rows written before the v42 column, so a legacy
    // audit's report leaves the field out exactly as it always did.
    if (row.observation) {
      check.observation = JSON.parse(
        row.observation as string
      ) as CheckResult["observation"];
    }
    return check;
  }

  /**
   * Tables holding a crawl's DERIVED output, everything that can be recomputed
   * by auditing again, and nothing another crawl reads (#1912).
   *
   * Deliberately excluded, and why:
   *  - `pages`, handled separately below: the newest row per url is the
   *    conditional-GET cache the next crawl reads.
   *  - `resource_sizes`: `getCachedResources` takes the most recent per
   *    (type, url) across OTHER crawls, so a retired crawl's rows may still be
   *    the freshest sub-resource record anyone has (#107). Small, and load-bearing.
   *  - `published_reports`: the record that this crawl was published. Not
   *    recomputable, and tiny.
   *  - `links`, `images` and their `_appearances`: read ACROSS crawls.
   *    `getLinksByPage` and `getImagesByPage` take the most recent crawl that
   *    has them, with no crawl_id filter, and `reuseCachedPage` copies the
   *    result into the next crawl when it serves a page from cache. Retiring
   *    them would leave a reused page with no links or images in the NEXT
   *    audit's report, which is a quiet wrong answer rather than a missing one.
   *  - `crawls` itself: the row stays so `report --list` can still show the
   *    audit and say it is no longer renderable, rather than the history
   *    silently shrinking.
   */
  private static readonly RETIREABLE_TABLES = [
    "rule_results",
    // Safe to retire even though the NEXT audit reads it (#1990), unlike `links`
    // and `images` below: every audit writes a row for every page it scored,
    // replayed pages included, so the newest crawl always holds a complete cache
    // and retiring an older one costs nothing. Recomputable by definition.
    "page_rule_cache",
    // The entity map (#2091) is recomputed from the pages on every audit, so an
    // older crawl's copy is pure history and the newest crawl always holds a
    // complete one.
    "entities",
    "entity_edges",
    "entity_occurrences",
    "entity_map_runs",
    "entity_map_pages",
    "sitemap_urls",
    "sitemaps",
    "sitemap_url_statuses",
    "page_features",
    "robots_txt",
    "llms_txt",
    "markdown_response",
    "agent_well_known",
    "agent_access",
    "agent_rsl",
    "frontier",
    // The script bodies stay in the content store under its own size cap, like
    // the HTML; only this crawl's index of them goes (#1255).
    "crawl_scripts",
    "crawl_scripts_summary",
  ] as const;

  /**
   * The audits automatic retention is allowed to count and to retire (#1912),
   * newest first. Everything excluded here is excluded from BOTH: it neither
   * holds a slot in the window nor is deleted.
   *
   *  - Already retired: not one of the "last 3 you can open", and re-retiring
   *    one would delete nothing at a cost. Dropping them also keeps the result
   *    bounded by the window rather than by the number of audits the project
   *    has ever run, which nothing ever removes.
   *  - Running or paused: retiring one deletes the frontier out from under a
   *    live crawl.
   *  - `report_status` of `failed` or `blocked`: the run finished but learned
   *    nothing about the site. Counting those would mean a week of downtime
   *    fills the window and the first successful audit afterwards deletes every
   *    audit from before the outage.
   *  - `report_status` of `building`: this crawl is `analyzed` but its own
   *    process is still reconstructing its report. Retiring it there is the one
   *    way an audit that was going to succeed can be made to fail. It holds no
   *    slot here; a `building` crawl idle for hours with no live owner is
   *    recovered separately ({@link listInterruptedReports}, #288), and only when
   *    at least `keep` audits listed here are newer than it.
   *
   * NULL `report_status` is an ordinary audit: it predates migration 27.
   *
   * Only finished, renderable audits are here. A running crawl is excluded
   * because retiring it would delete the frontier out from under a live audit,
   * and a FAILED one because it is not a renderable audit: counting it toward
   * "keep the last 3" would spend a slot of the window on a report nobody can
   * open, and retiring it would delete rows from a crawl the user never got an
   * answer from. `self disk --prune` still reaches them; this pass does not.
   *
   * The order is `started_at DESC, rowid DESC` rather than `listCrawls`'
   * `started_at DESC` alone, because which audits fall outside the window has to
   * be decided the same way every time. Two crawls stamped in the same
   * millisecond tie, and SQLite's pick between tied rows is whatever the plan
   * happens to produce, an index added later can flip it. `rowid` is insert
   * order on this table, so DESC breaks the tie toward the newer row.
   *
   * Reads three small columns from `crawls`, which holds one row per audit, so
   * this is bounded by the project's audit count rather than by its size.
   */
  listRetentionCandidates(): Effect.Effect<
    Array<{ id: string; startedAt: number }>,
    StorageError,
    never
  > {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const rows = db
          .prepare(
            `SELECT id, started_at FROM crawls
             WHERE retired_at IS NULL
               AND status IN ('completed', 'analyzed')
               AND (report_status IS NULL
                    OR report_status IN ('completed', 'partial'))
             ORDER BY started_at DESC, rowid DESC`
          )
          .all() as Array<{ id: string; started_at: number }>;
        return rows.map((row) => ({
          id: row.id,
          startedAt: row.started_at,
        }));
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /**
   * Crawls whose audit was killed while it was building its report (#288): still
   * stamped `building`, retired by nothing and counted by nothing, so their rows
   * (about 95 MB for 1,000 pages) stayed forever.
   *
   * A `building` crawl is only ever recovered when a LATER audit of the project
   * has completed with a report, and the crawl has shown no activity for
   * {@link INTERRUPTED_REPORT_IDLE_MS}. The first proves the project moved on, the
   * second that no process is still reading it, so a live audit (always newer
   * than every finished one, or recently active) is never listed. The same
   * predicate is re-checked inside {@link retireCrawlsDetailed}'s transaction.
   *
   * Bounded by the number of audits (one row each in `crawls`): the activity
   * lookups use the per-crawl indexes on `pages` and `frontier`.
   */
  listInterruptedReports(): Effect.Effect<
    Array<{ id: string; startedAt: number }>,
    StorageError,
    never
  > {
    return Effect.try({
      try: () => {
        const rows = this.getDb()
          .prepare(
            `SELECT id, started_at, heartbeat_at, owner_pid, owner_host FROM crawls
             WHERE ${SQLiteStorage.interruptedReportSql(this.leaseEnv.now())}
             ORDER BY started_at DESC, rowid DESC`
          )
          .all() as Array<{ id: string; started_at: number } & LeaseCrawlRow>;
        // A crawl whose owner is demonstrably alive is building its report right
        // now, however long ago it last touched a page.
        return rows
          .filter((row) => !isLeaseLive(row, this.leaseEnv))
          .map((row) => ({ id: row.id, startedAt: row.started_at }));
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /** The predicate behind {@link listInterruptedReports}, scoped to unaliased `crawls` rows. */
  private static interruptedReportSql(now: number): string {
    const idleCutoff = Math.floor(now - INTERRUPTED_REPORT_IDLE_MS);
    const legacyCutoff = Math.floor(now - INTERRUPTED_REPORT_LEGACY_IDLE_MS);
    return `
      retired_at IS NULL
      AND status IN ('completed', 'analyzed')
      AND report_status = 'building'
      AND started_at < COALESCE(
        (SELECT MAX(f.started_at) FROM crawls f
         WHERE f.retired_at IS NULL
           AND f.status IN ('completed', 'analyzed')
           AND (f.report_status IS NULL
                OR f.report_status IN ('completed', 'partial'))),
        0)
      AND (CASE
             WHEN building_at IS NOT NULL THEN building_at < ${idleCutoff}
             ELSE ${SQLiteStorage.LAST_ACTIVITY_SQL} < ${legacyCutoff}
           END)`;
  }

  /**
   * `building` crawls that are NOT interrupted (#288): still being built, or too
   * recent to say. `self disk --prune` plans around them rather than naming them
   * for a retirement the transaction would skip.
   */
  listLiveBuildingReports(): Effect.Effect<
    Array<{ id: string; startedAt: number }>,
    StorageError,
    never
  > {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const rows = db
          .prepare(
            `SELECT id, started_at FROM crawls
             WHERE retired_at IS NULL AND status IN ('completed', 'analyzed') AND report_status = 'building'
             ORDER BY started_at DESC, rowid DESC`
          )
          .all() as Array<{ id: string; started_at: number }>;
        const interrupted = new Set(
          (
            db
              .prepare(
                `SELECT id, heartbeat_at, owner_pid, owner_host FROM crawls WHERE ${SQLiteStorage.interruptedReportSql(this.leaseEnv.now())}`
              )
              .all() as Array<
              { id: string } & Pick<
                LeaseCrawlRow,
                "heartbeat_at" | "owner_pid" | "owner_host"
              >
            >
          )
            .filter((row) => !isLeaseLive(row, this.leaseEnv))
            .map((row) => row.id)
        );
        return rows
          .filter((row) => !interrupted.has(row.id))
          .map((row) => ({ id: row.id, startedAt: row.started_at }));
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /**
   * The statements of {@link repairSupersededPagesOnce}, kept as data so a test can ask SQLite for their query
   * plans (#289): a finished project pays the `probe` and nothing else, and a chunk reads the next `chunk` rows
   * by rowid and looks each one's newer copy up by url, never scanning the pages table or the retired crawls.
   */
  static readonly SUPERSEDED_REPAIR_SQL = {
    probe: "SELECT 1 FROM maintenance_marks WHERE name = 'superseded-pages'",
    cursor:
      "SELECT done_at AS at FROM maintenance_marks WHERE name = 'superseded-pages-cursor'",
    chunkUpper: `SELECT MAX(rid) AS upper FROM (
                   SELECT p.rowid AS rid FROM pages p
                   WHERE p.rowid > ?
                     AND p.crawl_id IN (SELECT id FROM crawls WHERE retired_at IS NOT NULL)
                   ORDER BY p.rowid LIMIT ?
                 )`,
    chunkDelete: `DELETE FROM pages WHERE rowid IN (
                   SELECT p.rowid FROM pages p
                   WHERE p.rowid > ? AND p.rowid <= ?
                     AND p.crawl_id IN (SELECT id FROM crawls WHERE retired_at IS NOT NULL)
                     AND EXISTS (
                       SELECT 1 FROM pages newer
                       WHERE newer.normalized_url = p.normalized_url
                         AND (newer.fetched_at, newer.rowid) > (p.fetched_at, p.rowid)
                     )
                 )`,
  } as const;

  /**
   * The one-time repair for page rows that retirement kept and a later audit
   * superseded before automatic retention existed (#289): rows of retired crawls
   * with a newer row for the same url. A url whose only row is in a retired crawl
   * keeps it.
   *
   * Chunked and budgeted: each pass is its own short transaction over the next
   * `chunk` rows of retired crawls by rowid (500 by default: a legacy database that
   * stored page HTML inline measured about 0.3 s of write lock per 500 rows of
   * 60 KB, and 3 s at 5,000, which is why the chunk is small). A cursor kept beside the marker means
   * a row that stays (an only copy) is never examined again, and a call stops
   * after `budgetMs` (2 s by default, at least one chunk), so an audit never waits
   * on a big project's whole history: the work spreads over its next audits and
   * an interrupted run resumes where it stopped. The marker is written only when a
   * pass finds no row left to examine.
   * Called from retention and `self disk --prune`, not from `init()`.
   * A database too old to have the marker table has nothing to repair.
   */
  repairSupersededPagesOnce(
    options: { chunk?: number; maxChunks?: number; budgetMs?: number } = {}
  ): Effect.Effect<number, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const chunk = Math.max(1, Math.floor(options.chunk ?? 500));
        const maxChunks = options.maxChunks ?? Number.POSITIVE_INFINITY;
        const budgetMs = options.budgetMs ?? 2000;
        try {
          if (db.prepare(SQLiteStorage.SUPERSEDED_REPAIR_SQL.probe).get()) {
            return 0;
          }
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          if (msg.includes("no such table")) return 0;
          throw e;
        }
        // Resume where the last call stopped: a rowid cursor, so a row examined
        // (and kept, an only copy) is never examined again, however many chunks
        // the project needs. Stored beside the marker.
        const saved = db
          .prepare(SQLiteStorage.SUPERSEDED_REPAIR_SQL.cursor)
          .get() as { at: number } | undefined;
        let cursor = saved?.at ?? 0;
        let total = 0;
        const startedAt = performance.now();
        for (let pass = 0; pass < maxChunks; pass++) {
          let deleted = 0;
          let upper: number | null = null;
          const run = db.transaction(() => {
            // The next `chunk` rows of retired crawls after the cursor, in rowid
            // order, and the highest rowid among them.
            const row = db
              .prepare(SQLiteStorage.SUPERSEDED_REPAIR_SQL.chunkUpper)
              .get(cursor, chunk) as { upper: number | null };
            upper = row.upper;
            if (upper === null) return;
            const result = db
              .prepare(SQLiteStorage.SUPERSEDED_REPAIR_SQL.chunkDelete)
              .run(cursor, upper);
            deleted = Number(result.changes ?? 0);
            db.prepare(
              "INSERT OR REPLACE INTO maintenance_marks (name, done_at) VALUES ('superseded-pages-cursor', ?)"
            ).run(upper);
          });
          run.immediate();
          total += deleted;
          if (upper === null) {
            // Every retired-crawl row examined: done for good, once.
            db.prepare(
              "INSERT OR REPLACE INTO maintenance_marks (name, done_at) VALUES ('superseded-pages', ?)"
            ).run(this.leaseEnv.now());
            break;
          }
          cursor = upper;
          // Budgeted per call: the repair is resumable, so an audit never waits on a
          // big project's whole history. At least one chunk per call.
          if (performance.now() - startedAt >= budgetMs) break;
        }
        return total;
      },
      catch: (e) => StorageError.write(e),
    });
  }

  /**
   * Crawls that were never finished and never will be: an audit killed before
   * its analyze step (watchdog, OOM, deploy, kill -9) leaves its crawl at
   * `running`, `paused`, `stopped` or `crawled` forever (#941).
   *
   * The predicate is "not finished, not already retired, STARTED BEFORE the
   * newest finished crawl of the project, and idle for 30 minutes" (7 days for
   * `stopped` and `paused`; latest page or frontier timestamp, not its start). A newer finished audit proves the
   * default flow moved on: `--resume` only continues the newest crawl of a base
   * URL, and `analyze` reads the newest, so nothing can reach the older one. A
   * non-finished crawl newer than every finished one may be a live audit or a
   * resting `crawled` crawl awaiting `analyze`, and is NOT abandoned.
   *
   * That is the rule for a crawl with no lease. A crawl whose owner is recorded
   * (#946) is decided by {@link isCrawlAbandoned} instead: a live lease is never
   * abandoned, a dead one is abandoned without waiting for a newer audit.
   *
   * `stopped` and `paused` are what `--resume` continues, so they need 7 days
   * idle instead of 30 minutes. `failed` is unfinished like the others: abandoned
   * under the same rule, and when newer than the newest finished audit it is
   * listed as possibly live rather than holding a retention slot. The listings
   * and {@link retireCrawlsDetailed} all use the one definition of "finished"
   * (`completed`, `analyzed`).
   */
  listAbandonedCrawls(): Effect.Effect<
    Array<{ id: string; status: string; startedAt: number }>,
    StorageError,
    never
  > {
    return Effect.try({
      try: () => {
        return this.unfinishedCrawlRows()
          .filter((row) => isCrawlAbandoned(row, this.leaseEnv))
          .map((row) => ({
            id: row.id,
            status: row.status,
            startedAt: row.started_at,
          }));
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /**
   * Not-finished, not-retired crawls that are NOT abandoned: newer than the
   * newest finished audit, or active in the last 30 minutes, so possibly a live
   * audit or a crawl awaiting `analyze`. Prune lists these as skipped, with their status and age.
   */
  listPossiblyLiveCrawls(): Effect.Effect<
    Array<{
      id: string;
      status: string;
      startedAt: number;
      lastActivityAt: number;
      /** The crawl lease (#946), when the crawl has an owner recorded. */
      ownerPid?: number;
      ownerHost?: string;
      heartbeatAt?: number;
    }>,
    StorageError,
    never
  > {
    return Effect.try({
      try: () => {
        return this.unfinishedCrawlRows()
          .filter((row) => !isCrawlAbandoned(row, this.leaseEnv))
          .map((row) => ({
            id: row.id,
            status: row.status,
            startedAt: row.started_at,
            lastActivityAt: row.last_activity,
            ...(row.owner_pid != null || row.owner_host != null
              ? {
                  ownerPid:
                    typeof row.owner_pid === "number"
                      ? row.owner_pid
                      : undefined,
                  ownerHost:
                    typeof row.owner_host === "string"
                      ? row.owner_host
                      : undefined,
                  heartbeatAt:
                    typeof row.heartbeat_at === "number"
                      ? row.heartbeat_at
                      : undefined,
                }
              : {}),
          }));
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /**
   * Record what the audit this crawl produced said (#1912).
   *
   * `building` is stamped when the crawl reaches `analyzed`, before its report
   * is reconstructed (with `building_at`, when), and replaced with the report's
   * own status once there is one. Automatic retention reads both: it does not
   * count a `failed` or `blocked` run as one of the audits you are keeping, and it
   * retires a crawl marked `building` only once it has been idle for hours with no
   * live owner and sits outside the window (#288), since the sentinel is the only
   * signal that another process is in the middle of reading it.
   */
  setReportStatus(
    crawlId: string,
    reportStatus: string,
    // `squirrel analyze` records an outcome on a crawl it did not run the audit
    // for: it must not clear the `building` sentinel of an audit that is still
    // reconstructing its report (#955).
    options?: { keepBuilding?: boolean }
  ): Effect.Effect<void, StorageError, never> {
    return Effect.try({
      try: () => {
        // `building_at` records when the sentinel was stamped (#288): the clock
        // that says how long a report has been building.
        this.getDb()
          .prepare(
            options?.keepBuilding
              ? "UPDATE crawls SET report_status = ? WHERE id = ? AND (report_status IS NULL OR report_status != 'building')"
              : "UPDATE crawls SET report_status = ?, building_at = CASE WHEN ? = 'building' THEN ? ELSE building_at END WHERE id = ?"
          )
          .run(
            ...(options?.keepBuilding
              ? [reportStatus, crawlId]
              : [reportStatus, reportStatus, this.leaseEnv.now(), crawlId])
          );
      },
      catch: (e) => StorageError.write(e),
    });
  }

  /**
   * Whether anything in this project has ever been retired.
   *
   * One indexed-free but bounded existence check, asked only when a retention
   * pass is about to delete something, so the notice can say "keep more with
   * [storage] keep_audits" the first time and stop repeating it after.
   */
  hasRetiredCrawls(): Effect.Effect<boolean, StorageError, never> {
    return Effect.try({
      try: () => {
        const row = this.getDb()
          .prepare(
            "SELECT 1 AS present FROM crawls WHERE retired_at IS NOT NULL LIMIT 1"
          )
          .get() as { present: number } | null;
        return row != null;
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /**
   * Page accounting for the file behind this connection.
   *
   * `freelistPages * pageSize` is what deleting has already freed INSIDE the
   * file: reused by the next audit's inserts, but not returned to the
   * filesystem until something rewrites the file. That is the number a caller
   * needs to decide whether a rewrite is worth it, see {@link vacuum} for why
   * it must not be routine.
   */
  databasePageStats(): Effect.Effect<
    { pageSize: number; pageCount: number; freelistPages: number },
    StorageError,
    never
  > {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const read = (pragma: string): number => {
          const row = db.prepare(`PRAGMA ${pragma}`).get() as Record<
            string,
            unknown
          > | null;
          const value = row ? Object.values(row)[0] : 0;
          return typeof value === "number" ? value : 0;
        };
        return {
          pageSize: read("page_size"),
          pageCount: read("page_count"),
          freelistPages: read("freelist_count"),
        };
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /**
   * Fold the write-ahead log back into the database file and truncate it.
   *
   * A bulk delete in WAL mode writes the freed pages to the `-wal` file, so
   * without this a retention pass leaves the project MEASURABLY larger on disk
   * than it started, having deleted rows. Cheap: the work is proportional to
   * the log, which is being written either way. A checkpoint that cannot get
   * its lock returns busy rather than failing, which is the right answer here ,
   * the next one will do it.
   */
  checkpointWal(): Effect.Effect<void, StorageError, never> {
    return Effect.try({
      try: () => {
        this.getDb().exec("PRAGMA wal_checkpoint(TRUNCATE)");
      },
      catch: (e) => StorageError.write(e),
    });
  }

  /**
   * What {@link retireCrawls} would delete, without deleting it.
   *
   * Counted rather than estimated: this is what a user sees before confirming
   * that some of their audit history stops being renderable, so it must be the
   * real number.
   */
  previewRetireCrawls(crawlIds: string[]): Effect.Effect<
    {
      rowsByTable: Record<string, number>;
      supersededPages: number;
      totalRows: number;
    },
    StorageError,
    never
  > {
    return Effect.try({
      try: () => {
        const rowsByTable: Record<string, number> = {};
        let totalRows = 0;
        if (crawlIds.length === 0)
          return { rowsByTable, supersededPages: 0, totalRows: 0 };

        const db = this.getDb();
        const placeholders = crawlIds.map(() => "?").join(", ");
        for (const table of SQLiteStorage.RETIREABLE_TABLES) {
          const row = db
            .prepare(
              `SELECT COUNT(*) AS c FROM ${table} WHERE crawl_id IN (${placeholders})`
            )
            .get(...crawlIds) as { c: number };
          if (row.c > 0) {
            rowsByTable[table] = row.c;
            totalRows += row.c;
          }
        }

        const superseded = db
          .prepare(this.supersededPagesSql("COUNT(*) AS c", placeholders))
          .get(...crawlIds) as { c: number };
        totalRows += superseded.c;
        return { rowsByTable, supersededPages: superseded.c, totalRows };
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /**
   * Pages belonging to the named crawls that a newer row already supersedes.
   *
   * `getCachedPage` reads `ORDER BY fetched_at DESC, rowid DESC LIMIT 1`, so a
   * row with a newer sibling for the same url can never be returned by it. The
   * predicate is that ordering, inverted, which is why these rows are dead to
   * the crawler even though the crawl they belong to is being retired for a
   * different reason. A page whose ONLY row belongs to a retired crawl is kept:
   * it is still the freshest thing known about that url.
   *
   * The recency test is written as a ROW VALUE comparison rather than the
   * `a > b OR (a = b AND c > d)` it expands to, because the two forms are
   * equivalent to SQLite's optimiser only in one direction: under `OR` the
   * subquery can seek to the url but must then walk every version of it, while
   * the row value gives a range seek on the index's second column. The plans,
   * on `idx_pages_url_recency`:
   *
   *   OR:        SEARCH newer USING COVERING INDEX (normalized_url=?)
   *   row value: SEARCH newer USING COVERING INDEX (normalized_url=? AND fetched_at>?)
   *
   * `fetched_at` is NOT NULL and every row has a rowid, so the comparison can
   * never meet a NULL and the two forms select the same rows, including the
   * ties, which is the case the rowid half exists for.
   */
  private supersededPagesSql(select: string, placeholders: string): string {
    return `
      SELECT ${select} FROM pages p
      WHERE p.crawl_id IN (${placeholders})
        AND EXISTS (
          SELECT 1 FROM pages newer
          WHERE newer.normalized_url = p.normalized_url
            AND (newer.fetched_at, newer.rowid) > (p.fetched_at, p.rowid)
        )
    `;
  }

  /**
   * Every unfinished, not-retired crawl (newest first) with what
   * {@link isCrawlAbandoned} needs: the lease columns and the #945 rule computed
   * in SQL. The ONE read behind both listings and the re-check inside the
   * retirement transaction, so they cannot disagree. `ids` narrows it.
   */
  private unfinishedCrawlRows(ids?: string[]): UnfinishedCrawlRow[] {
    const now = this.leaseEnv.now();
    const where = ids ? `AND id IN (${ids.map(() => "?").join(", ")})` : "";
    return this.getDb()
      .prepare(
        `SELECT id, status, started_at, heartbeat_at, owner_pid, owner_host,
                ${SQLiteStorage.LAST_ACTIVITY_SQL} AS last_activity,
                (${SQLiteStorage.abandonedSql(now)}) AS legacy_abandoned
         FROM crawls
         WHERE retired_at IS NULL
           AND status NOT IN ('completed', 'analyzed')
           ${where}
         ORDER BY started_at DESC, rowid DESC`
      )
      .all(...(ids ?? [])) as UnfinishedCrawlRow[];
  }

  /**
   * The abandoned-crawl predicate (#945, the legacy rule for a crawl with no
   * live-readable lease), shared by the listing and by the re-check
   * inside {@link retireCrawls}' transaction so the two cannot drift. Scoped to
   * `crawls` rows (unaliased).
   */
  private static abandonedSql(now: number = Date.now()): string {
    const idleCutoff = Math.floor(now - ABANDONED_IDLE_MS);
    const resumableCutoff = Math.floor(now - ABANDONED_RESUMABLE_IDLE_MS);
    return `
    retired_at IS NULL
    AND status NOT IN ('completed', 'analyzed')
    AND started_at < COALESCE(
      (SELECT MAX(f.started_at) FROM crawls f
       WHERE f.status IN ('completed', 'analyzed')),
      0)
    AND ${SQLiteStorage.LAST_ACTIVITY_SQL} < (
      CASE WHEN status IN ('stopped', 'paused')
        THEN ${resumableCutoff} ELSE ${idleCutoff} END)`;
  }

  /**
   * The latest sign of life of a crawl: its start, its newest page and its
   * newest processed frontier entry. Correlated on the outer `crawls` row.
   */
  private static readonly LAST_ACTIVITY_SQL = `MAX(
      started_at,
      COALESCE((SELECT MAX(p.fetched_at) FROM pages p WHERE p.crawl_id = crawls.id), 0),
      COALESCE((SELECT MAX(fr.fetched_at) FROM frontier fr WHERE fr.crawl_id = crawls.id), 0)
    )`;

  /**
   * Retire the derived output of the named crawls (#1912).
   *
   * Their reports stop being renderable and they are stamped `retired_at`, which
   * is what lets `report` say so instead of rebuilding an empty one; the crawl
   * rows remain, so the audits are still listed. Everything the NEXT crawl reads
   * is preserved, see RETIREABLE_TABLES for what is excluded
   * and why. One transaction, so a crash cannot leave a half-retired crawl that
   * renders a partial report.
   */
  retireCrawls(
    crawlIds: string[],
    retiredAt: number = Date.now(),
    options: { allowAbandoned?: boolean } = {}
  ): Effect.Effect<number, StorageError, never> {
    return Effect.map(
      this.retireCrawlsDetailed(crawlIds, retiredAt, options),
      (result) => result.deleted
    );
  }

  /**
   * {@link retireCrawls}, reporting which ids were retired and which skipped.
   *
   * Never a crawl that is still being written. A prune racing a live audit
   * would delete the frontier out from under it and leave a half-written run.
   * Checked HERE rather than only in the caller so the guard cannot be
   * bypassed by a future caller that forgets it.
   *
   * Without `allowAbandoned` an unfinished crawl in the batch throws. With it,
   * an unfinished crawl is retired only while it still satisfies the abandoned
   * predicate, re-checked INSIDE the transaction. One that stopped qualifying
   * between the caller's listing and this write (resumed, newer activity) is
   * SKIPPED and reported, and the rest of the batch is retired: one live crawl
   * must not roll back the whole pass.
   */
  retireCrawlsDetailed(
    crawlIds: string[],
    retiredAt: number = Date.now(),
    options: { allowAbandoned?: boolean } = {}
  ): Effect.Effect<
    { deleted: number; retired: string[]; skipped: string[] },
    StorageError,
    never
  > {
    return Effect.try({
      try: () => {
        if (crawlIds.length === 0)
          return { deleted: 0, retired: [], skipped: [] };
        const db = this.getDb();
        const marks = (n: number): string =>
          Array.from({ length: n }, () => "?").join(", ");
        let deleted = 0;
        let retired: string[] = [];
        let skipped: string[] = [];
        const run = db.transaction(() => {
          const unfinished = db
            .prepare(
              `SELECT id FROM crawls WHERE id IN (${marks(crawlIds.length)}) AND status NOT IN ('completed', 'analyzed')`
            )
            .all(...crawlIds) as Array<{ id: string }>;
          if (unfinished.length > 0 && !options.allowAbandoned) {
            throw new Error(
              `Refusing to retire ${unfinished.length} crawl(s) that are not finished: ${unfinished
                .map((c) => c.id)
                .join(", ")}`
            );
          }
          const unfinishedIds = new Set(unfinished.map((c) => c.id));
          // A crawl stamped `building` is retired only while it is still an
          // interrupted report (#288), decided HERE from the rows as they are now.
          // A process genuinely building its report is newer than every finished
          // audit or recently active, so it is skipped, whoever asked.
          const building = (
            db
              .prepare(
                `SELECT id FROM crawls WHERE id IN (${marks(crawlIds.length)}) AND report_status = 'building'`
              )
              .all(...crawlIds) as Array<{ id: string }>
          ).map((c) => c.id);
          const stillInterrupted = new Set(
            building.length === 0
              ? []
              : (
                  db
                    .prepare(
                      `SELECT id, heartbeat_at, owner_pid, owner_host FROM crawls WHERE id IN (${marks(building.length)}) AND ${SQLiteStorage.interruptedReportSql(this.leaseEnv.now())}`
                    )
                    .all(...building) as Array<
                    { id: string } & Pick<
                      LeaseCrawlRow,
                      "heartbeat_at" | "owner_pid" | "owner_host"
                    >
                  >
                )
                  .filter((row) => !isLeaseLive(row, this.leaseEnv))
                  .map((c) => c.id)
          );
          const liveBuilding = new Set(
            building.filter((id) => !stillInterrupted.has(id))
          );
          // Re-decided HERE, inside the transaction, from the rows as they are
          // now (a heartbeat may have landed since the listing). The pid probe
          // is a synchronous syscall, so it is legal in this transaction.
          const stillAbandoned = new Set(
            unfinished.length === 0
              ? []
              : this.unfinishedCrawlRows(crawlIds)
                  .filter((row) => isCrawlAbandoned(row, this.leaseEnv))
                  .map((row) => row.id)
          );
          retired = crawlIds.filter(
            (id) =>
              !liveBuilding.has(id) &&
              (!unfinishedIds.has(id) || stillAbandoned.has(id))
          );
          skipped = crawlIds.filter((id) => !retired.includes(id));
          if (retired.length === 0) return;
          const placeholders = marks(retired.length);
          for (const table of SQLiteStorage.RETIREABLE_TABLES) {
            const result = db
              .prepare(
                `DELETE FROM ${table} WHERE crawl_id IN (${placeholders})`
              )
              .run(...retired);
            deleted += Number(result.changes ?? 0);
          }
          const pageResult = db
            .prepare(
              `DELETE FROM pages WHERE rowid IN (${this.supersededPagesSql("p.rowid", placeholders)})`
            )
            .run(...retired);
          deleted += Number(pageResult.changes ?? 0);
          // Stamp INSIDE the transaction, so a crash can never leave a crawl
          // whose data is gone but which still reads as renderable. That state
          // is worse than either end of it: the report path would rebuild a
          // confident empty report from the pages that survive.
          db.prepare(
            `UPDATE crawls SET retired_at = ? WHERE id IN (${placeholders})`
          ).run(retiredAt, ...retired);
        });
        // IMMEDIATE: take the write lock before the liveness read. A deferred
        // transaction would read under a snapshot and then fail with
        // SQLITE_BUSY_SNAPSHOT when a heartbeat committed in between; this way
        // a beat waits for the lock and the verdict is made against current rows.
        run.immediate();
        return { deleted, retired, skipped };
      },
      catch: (e) => StorageError.write(e),
    });
  }

  /**
   * Delete page rows of ALREADY-retired crawls that a newer row now supersedes.
   *
   * {@link retireCrawls} runs the same predicate once, at the moment it retires
   * a crawl, and keeps any page whose row is then the freshest known record of
   * its url, correctly, because that row is the next crawl's cache entry. But
   * a LATER audit can crawl that url again and supersede it, and by then the
   * crawl it belongs to is retired and nothing looks at it again. On a site
   * whose url set moves between audits, one dead row per such url stays
   * forever, which is a slow leak in the feature that exists to stop growth.
   *
   * Deliberately NOT part of `retireCrawls`: calling that on an already-retired
   * crawl would re-stamp `retired_at`, moving the date a user is shown to the
   * day of an unrelated audit.
   *
   * Scoped to the urls `crawlId` wrote. Those are the only rows whose status can
   * have changed since the last pass. Rows superseded before this existed are
   * collected the next time their url is crawled rather than swept eagerly,
   * which is what keeps the cost proportional to the audit rather than to the
   * project history.
   *
   * Same predicate, same guarantee: a row only goes when a newer row for the
   * same url exists, so this can never take a cache entry the crawler reads.
   */
  collectSupersededPages(
    crawlId: string
  ): Effect.Effect<number, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        // Driven by the urls THIS crawl just wrote, not by the retired crawls.
        // Both alternatives are unbounded in the wrong variable: written as a
        // join SQLite drives the whole thing from `pages` and reads every row
        // in the table, live crawls included, and a list of every retired crawl
        // id costs one probe per audit the project has ever retired, forever.
        // Scoping to this crawl's urls is also exactly the set that can have
        // CHANGED, since a row only becomes superseded by an audit crawling its
        // url again:
        //
        //   SEARCH p USING INDEX idx_pages_url_recency (normalized_url=?)
        //   LIST SUBQUERY 1
        //     SEARCH pages USING COVERING INDEX sqlite_autoindex_pages_1 (crawl_id=?)
        //   CORRELATED SCALAR SUBQUERY 2
        //     SEARCH newer USING COVERING INDEX idx_pages_url_recency (...)
        //   CORRELATED SCALAR SUBQUERY 3
        //     SEARCH c USING INDEX sqlite_autoindex_crawls_1 (id=?)
        //
        // so the work is this audit's page count times the few rows sharing a
        // url, and nothing else.
        const result = db
          .prepare(
            `DELETE FROM pages WHERE rowid IN (
               SELECT p.rowid FROM pages p
               WHERE p.normalized_url IN (
                 SELECT normalized_url FROM pages WHERE crawl_id = ?
               )
               AND EXISTS (
                 SELECT 1 FROM pages newer
                 WHERE newer.normalized_url = p.normalized_url
                   AND (newer.fetched_at, newer.rowid) > (p.fetched_at, p.rowid)
               )
               AND (
                 SELECT retired_at FROM crawls c WHERE c.id = p.crawl_id
               ) IS NOT NULL
             )`
          )
          .run(crawlId);
        return Number(result.changes ?? 0);
      },
      catch: (e) => StorageError.write(e),
    });
  }

  /**
   * Rebuild the database file so deleted space returns to the filesystem.
   *
   * Separate from {@link retireCrawls} on purpose: SQLite only moves freed pages
   * to a freelist, so without this the file never shrinks, and VACUUM rewrites
   * the whole file, which is far too expensive to run as part of an audit
   * (#1908 is what happens when a per-audit full pass slips in).
   */
  vacuum(): Effect.Effect<void, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        db.exec("VACUUM");
        // In WAL mode the rewrite lands in the write-ahead log, so without this
        // the main file shrinks and the `-wal` beside it grows by more than was
        // saved: a prune measured 189 MB before and 239 MB after. TRUNCATE
        // folds the log back in and takes it to zero, which is what makes the
        // reclaimed space real rather than moved.
        db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      },
      catch: (e) => StorageError.write(e),
    });
  }

  getCrawlByUrl(
    baseUrl: string
  ): Effect.Effect<CrawlMetadata | null, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare(
          "SELECT * FROM crawls WHERE base_url = ? ORDER BY started_at DESC LIMIT 1"
        );
        const row = stmt.get(baseUrl) as Record<string, unknown> | undefined;
        if (!row) return null;
        return this.rowToCrawlMetadata(row);
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /**
   * Get crawls matching an ID prefix (first 8 hex chars)
   * Returns up to 2 matches to detect ambiguity
   */
  getCrawlsByPrefix(
    prefix: string
  ): Effect.Effect<CrawlMetadata[], StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare("SELECT * FROM crawls WHERE id LIKE ? LIMIT 2");
        const rows = stmt.all(`${prefix}%`) as Record<string, unknown>[];
        return rows.map((row) => this.rowToCrawlMetadata(row));
      },
      catch: (e) => StorageError.read(e),
    });
  }

  // ============================================
  // PUBLISHED REPORTS
  // ============================================

  /**
   * Save published report metadata
   */
  savePublishedReport(
    crawlId: string,
    reportId: string,
    url: string,
    visibility: string,
    publishedAt: string
  ): Effect.Effect<void, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare(`
          INSERT OR REPLACE INTO published_reports (crawl_id, report_id, url, visibility, published_at)
          VALUES (?, ?, ?, ?, ?)
        `);
        stmt.run(crawlId, reportId, url, visibility, publishedAt);
      },
      catch: (e) => StorageError.write(e),
    });
  }

  /**
   * Get published report for a crawl
   */
  getPublishedReport(
    crawlId: string
  ): Effect.Effect<PublishedReportRecord | null, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare(
          "SELECT * FROM published_reports WHERE crawl_id = ?"
        );
        const row = stmt.get(crawlId) as Record<string, unknown> | undefined;
        if (!row) return null;
        return {
          crawlId: row.crawl_id as string,
          reportId: row.report_id as string,
          url: row.url as string,
          visibility: row.visibility as PublishedReportRecord["visibility"],
          publishedAt: row.published_at as string,
        };
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /**
   * Get published reports for multiple crawls (batch query to avoid N+1)
   */
  getPublishedReportsBatch(
    crawlIds: string[]
  ): Effect.Effect<Map<string, PublishedReportRecord>, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const result = new Map<string, PublishedReportRecord>();

        if (crawlIds.length === 0) return result;

        // Use parameterized query with placeholders
        const placeholders = crawlIds.map(() => "?").join(",");
        const stmt = db.prepare(
          `SELECT * FROM published_reports WHERE crawl_id IN (${placeholders})`
        );
        const rows = stmt.all(...crawlIds) as Array<Record<string, unknown>>;

        for (const row of rows) {
          const record: PublishedReportRecord = {
            crawlId: row.crawl_id as string,
            reportId: row.report_id as string,
            url: row.url as string,
            visibility: row.visibility as PublishedReportRecord["visibility"],
            publishedAt: row.published_at as string,
          };
          result.set(record.crawlId, record);
        }

        return result;
      },
      catch: (e) => StorageError.read(e),
    });
  }

  // ============================================
  // SMART AUDITS, SITE-SCOPED FINDING STORE (#110)
  // ============================================

  /**
   * Upsert merged findings. Idempotent on the PK
   * (site_key, normalized_url, rule_id, check_name, locator).
   */
  upsertFindings(
    findings: PageFindingRecord[]
  ): Effect.Effect<void, StorageError, never> {
    if (findings.length === 0) return Effect.void;
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare(`
          INSERT OR REPLACE INTO page_findings (
            site_key, normalized_url, rule_id, check_name, locator,
            status, severity, message, value, expected, payload, fingerprint,
            first_seen_at, last_seen_crawl_id, last_seen_at, provenance, state
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        const insertAll = db.transaction(() => {
          for (const f of findings) {
            stmt.run(
              f.siteKey,
              f.normalizedUrl,
              f.ruleId,
              f.checkName,
              f.locator,
              f.status,
              f.severity,
              f.message,
              f.value,
              f.expected,
              f.payload,
              f.fingerprint,
              f.firstSeenAt,
              f.lastSeenCrawlId,
              f.lastSeenAt,
              f.provenance,
              f.state
            );
          }
        });
        insertAll();
      },
      catch: (e) => StorageError.write(e),
    });
  }

  getFindings(
    siteKey: string,
    states?: PageFindingRecord["state"][]
  ): Effect.Effect<PageFindingRecord[], StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        // Optional state filter, the merge hot-path passes ["open"] so it never
        // scans the resolved/stale history (can be large on churny sites, #197).
        // Deterministic order so repeat audits emit findings in a stable order
        // (#150), normalized_url is how findings are keyed (diff-friendly);
        // the rest of the primary key tie-breaks for total determinism.
        const orderBy =
          " ORDER BY normalized_url ASC, rule_id ASC, check_name ASC, locator ASC";
        if (states && states.length > 0) {
          const placeholders = states.map(() => "?").join(",");
          const stmt = db.prepare(
            `SELECT * FROM page_findings WHERE site_key = ? AND state IN (${placeholders})${orderBy}`
          );
          const rows = stmt.all(siteKey, ...states) as Record<
            string,
            unknown
          >[];
          return rows.map((row) => this.rowToPageFinding(row));
        }
        const stmt = db.prepare(
          `SELECT * FROM page_findings WHERE site_key = ?${orderBy}`
        );
        const rows = stmt.all(siteKey) as Record<string, unknown>[];
        return rows.map((row) => this.rowToPageFinding(row));
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /**
   * Mark a page removed (404/410) and stale all its findings. Both writes
   * happen in one transaction so a partial state can never persist.
   */
  markPageRemoved(
    siteKey: string,
    normalizedUrl: string,
    crawlId: string,
    lastStatus: number
  ): Effect.Effect<void, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const now = Date.now();
        const tx = db.transaction(() => {
          db.prepare(
            `INSERT OR REPLACE INTO site_pages
              (site_key, normalized_url, last_status, state, last_seen_crawl_id, last_seen_at)
             VALUES (?, ?, ?, 'removed', ?, ?)`
          ).run(siteKey, normalizedUrl, lastStatus, crawlId, now);
          db.prepare(
            `UPDATE page_findings SET state = 'stale', last_seen_crawl_id = ?, last_seen_at = ?
             WHERE site_key = ? AND normalized_url = ?`
          ).run(crawlId, now, siteKey, normalizedUrl);
        });
        tx();
      },
      catch: (e) => StorageError.write(e),
    });
  }

  upsertSitePages(
    pages: SitePageRecord[]
  ): Effect.Effect<void, StorageError, never> {
    if (pages.length === 0) return Effect.void;
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare(`
          INSERT OR REPLACE INTO site_pages (
            site_key, normalized_url, last_status, state, last_seen_crawl_id, last_seen_at,
            not_evaluated
          ) VALUES (?, ?, ?, ?, ?, ?, ?)
        `);
        const insertAll = db.transaction(() => {
          for (const p of pages) {
            stmt.run(
              p.siteKey,
              p.normalizedUrl,
              p.lastStatus,
              p.state,
              p.lastSeenCrawlId,
              p.lastSeenAt,
              // (pub#2099) NULL when absent, so a re-crawl that evaluated the
              // page in full clears the record an earlier crawl left.
              p.notEvaluated && p.notEvaluated.length > 0
                ? JSON.stringify(p.notEvaluated)
                : null
            );
          }
        });
        insertAll();
      },
      catch: (e) => StorageError.write(e),
    });
  }

  getSitePages(
    siteKey: string
  ): Effect.Effect<SitePageRecord[], StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        // Deterministic order so repeat audits emit pages in a stable order
        // (#150), normalized_url is the per-page key here.
        const stmt = db.prepare(
          `SELECT site_key, normalized_url, last_status, state, last_seen_crawl_id,
                  last_seen_at, not_evaluated
             FROM site_pages WHERE site_key = ? ORDER BY normalized_url ASC`
        );
        const rows = stmt.all(siteKey) as Record<string, unknown>[];
        return rows.map((row) => {
          const notEvaluated = parseNotEvaluated(row.not_evaluated);
          return {
            siteKey: row.site_key as string,
            normalizedUrl: row.normalized_url as string,
            lastStatus: row.last_status as number,
            state: row.state as SitePageRecord["state"],
            lastSeenCrawlId: row.last_seen_crawl_id as string,
            lastSeenAt: row.last_seen_at as number,
            ...(notEvaluated ? { notEvaluated } : {}),
          };
        });
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /**
   * Bounded single-site hygiene for churny sites (#197). Prunes ONLY terminal
   * rows for `siteKey`:
   *   - page_findings in state 'resolved' or 'stale'
   *   - site_pages in state 'removed'
   * age-bounded (older than maxAgeMs by last_seen_at), plus an optional
   * per-siteKey cap on terminal findings (keep the NEWEST maxTerminalFindings).
   *
   * The WHERE clauses NEVER match 'open' findings or 'active' pages, so the #110
   * carry-indefinitely invariant holds regardless of age or volume. Runs both
   * deletes in one transaction. Returns total rows deleted.
   */
  compactFindings(
    siteKey: string,
    opts?: CompactFindingsOptions
  ): Effect.Effect<number, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const now = opts?.now ?? Date.now();
        const maxAgeMs = opts?.maxAgeMs ?? COMPACT_DEFAULT_MAX_AGE_MS;
        const maxTerminalFindings =
          opts?.maxTerminalFindings ?? COMPACT_DEFAULT_MAX_TERMINAL_FINDINGS;
        const cutoff = now - maxAgeMs;

        const tx = db.transaction(() => {
          let deleted = 0;

          // 1. Age-prune terminal findings. `state IN ('resolved','stale')`
          //    guarantees 'open' (carried) rows are untouched.
          deleted += db
            .prepare(
              `DELETE FROM page_findings
               WHERE site_key = ?
                 AND state IN ('resolved', 'stale')
                 AND last_seen_at < ?`
            )
            .run(siteKey, cutoff).changes;

          // 2. Age-prune removed site_pages. `state = 'removed'` guarantees
          //    'active' pages are untouched.
          deleted += db
            .prepare(
              `DELETE FROM site_pages
               WHERE site_key = ?
                 AND state = 'removed'
                 AND last_seen_at < ?`
            )
            .run(siteKey, cutoff).changes;

          // 3. Cap terminal findings per site, keeping the NEWEST. Scoped to
          //    terminal states in BOTH the count and the delete so 'open' rows
          //    never count toward the cap nor get pruned. Keyed on the implicit
          //    `rowid` (page_findings is not WITHOUT ROWID), simpler and faster
          //    than a 4-column tuple NOT IN. rowid is stable within this tx.
          const terminalCount = (
            db
              .prepare(
                `SELECT COUNT(*) AS c FROM page_findings
                 WHERE site_key = ? AND state IN ('resolved', 'stale')`
              )
              .get(siteKey) as { c: number }
          ).c;

          if (terminalCount > maxTerminalFindings) {
            deleted += db
              .prepare(
                `DELETE FROM page_findings
                 WHERE site_key = ?
                   AND state IN ('resolved', 'stale')
                   AND rowid NOT IN (
                     SELECT rowid FROM page_findings
                     WHERE site_key = ? AND state IN ('resolved', 'stale')
                     ORDER BY last_seen_at DESC, rowid DESC
                     LIMIT ?
                   )`
              )
              .run(siteKey, siteKey, maxTerminalFindings).changes;
          }

          return deleted;
        });

        return tx();
      },
      catch: (e) => StorageError.write(e),
    });
  }

  // Project meta, cross-crawl key/value store (sticky user-agent, #875)
  getProjectMeta(
    key: string
  ): Effect.Effect<string | null, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const row = db
          .prepare("SELECT value FROM project_meta WHERE key = ?")
          .get(key) as { value: string } | undefined;
        return row?.value ?? null;
      },
      catch: (e) => StorageError.read(e),
    });
  }

  setProjectMeta(
    key: string,
    value: string
  ): Effect.Effect<void, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        db.prepare(
          `INSERT INTO project_meta (key, value, updated_at) VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
        ).run(key, value, Date.now());
      },
      catch: (e) => StorageError.write(e),
    });
  }

  private rowToPageFinding(row: Record<string, unknown>): PageFindingRecord {
    return {
      siteKey: row.site_key as string,
      normalizedUrl: row.normalized_url as string,
      ruleId: row.rule_id as string,
      checkName: row.check_name as string,
      locator: (row.locator as string) ?? "",
      status: row.status as string,
      severity: row.severity as string,
      message: row.message as string,
      value: (row.value as string | null) ?? null,
      expected: (row.expected as string | null) ?? null,
      payload: (row.payload as string | null) ?? null,
      fingerprint: row.fingerprint as string,
      firstSeenAt: row.first_seen_at as number,
      lastSeenCrawlId: row.last_seen_crawl_id as string,
      lastSeenAt: row.last_seen_at as number,
      provenance: row.provenance as PageFindingRecord["provenance"],
      state: row.state as PageFindingRecord["state"],
    };
  }

  // ============================================
  // PAGE FEATURES ACCUMULATOR (#1022)
  // ============================================
  //
  // Additive read/write surface over the page_features table. Nothing in the v1
  // pipeline reads these rows yet, the streaming rule loop (PR-E) will. Methods
  // are SQLite-only (not on the CrawlStorage interface), matching the existing
  // getAllLinkAppearancesByHref / getRuleResultsByPage precedent.

  private static readonly PAGE_FEATURES_INSERT_SQL = `
    INSERT OR REPLACE INTO page_features (
      crawl_id, normalized_url, status, depth,
      title, title_hash, description, desc_hash, content_hash,
      word_count, page_type, schema_types, robots_noindex, canonical,
      visible_author, visible_date, transfer_bytes, template_fp, secret_hits,
      meta_noindex, indexable_reasons, rich_result_types,
      nap_name, nap_phones, nap_phone_formats, nap_address, nap_address_format,
      nap_tel_link, nap_mailto_link,
      favicon_href, theme_color, og_image, report_scalars, hreflang_alternates, reading_level, terminology_variants, nav_link_set,
      content_simhash
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `;

  private pageFeatureParams(
    crawlId: string,
    row: PageFeatureRow
  ): (string | number | null)[] {
    return [
      crawlId,
      row.normalizedUrl,
      row.status,
      row.depth,
      row.title,
      row.titleHash,
      row.description,
      row.descHash,
      row.contentHash,
      row.wordCount ?? null,
      row.pageType,
      row.schemaTypes.length > 0 ? JSON.stringify(row.schemaTypes) : null,
      row.robotsNoindex ? 1 : 0,
      row.canonical,
      row.visibleAuthor ? 1 : 0,
      row.visibleDate ? 1 : 0,
      row.transferBytes ?? null,
      row.templateFp,
      row.secretHits ?? null,
      row.metaNoindex ? 1 : 0,
      row.indexableReasons.length > 0
        ? JSON.stringify(row.indexableReasons)
        : null,
      row.richResultTypes.length > 0
        ? JSON.stringify(row.richResultTypes)
        : null,
      row.napName,
      row.napPhones.length > 0 ? JSON.stringify(row.napPhones) : null,
      row.napPhoneFormats.length > 0
        ? JSON.stringify(row.napPhoneFormats)
        : null,
      row.napAddress,
      row.napAddressFormat,
      row.napTelLink ? 1 : 0,
      row.napMailtoLink ? 1 : 0,
      row.faviconHref,
      row.themeColor,
      row.ogImage,
      row.reportScalars ? JSON.stringify(row.reportScalars) : null,
      // Optional-chained: a rule-cache payload stored before #489 replays a
      // features object without the field, and stores as "no alternates".
      row.hreflangAlternates?.length
        ? JSON.stringify(row.hreflangAlternates)
        : null,
      row.readingLevel ?? null,
      // Bounded by the variant table; an empty map stores as null, like no alternates.
      row.terminologyVariants && Object.keys(row.terminologyVariants).length > 0
        ? JSON.stringify(row.terminologyVariants)
        : null,
      row.navLinkSet ? JSON.stringify(row.navLinkSet) : null,
      row.contentSimhash ?? null,
    ];
  }

  /** Upsert a single page-features row (PK conflict on (crawl_id, url) → replace). */
  upsertPageFeatures(
    crawlId: string,
    row: PageFeatureRow
  ): Effect.Effect<void, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        db.prepare(SQLiteStorage.PAGE_FEATURES_INSERT_SQL).run(
          ...this.pageFeatureParams(crawlId, row)
        );
      },
      catch: (e) => StorageError.write(e),
    });
  }

  /** Batch upsert page-features rows in one transaction (stream-loop write path). */
  upsertPageFeaturesBatch(
    crawlId: string,
    rows: PageFeatureRow[]
  ): Effect.Effect<void, StorageError, never> {
    if (rows.length === 0) return Effect.void;
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const stmt = db.prepare(SQLiteStorage.PAGE_FEATURES_INSERT_SQL);
        const insertAll = db.transaction(() => {
          for (const row of rows) {
            stmt.run(...this.pageFeatureParams(crawlId, row));
          }
        });
        insertAll();
      },
      catch: (e) => StorageError.write(e),
    });
  }

  /** Fetch one page-features row, or null when absent. */
  getPageFeatures(
    crawlId: string,
    normalizedUrl: string
  ): Effect.Effect<PageFeatureRow | null, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const row = db
          .prepare(
            "SELECT * FROM page_features WHERE crawl_id = ? AND normalized_url = ?"
          )
          .get(crawlId, normalizedUrl) as Record<string, unknown> | undefined;
        return row ? this.rowToPageFeature(row) : null;
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /** Count of accumulated page-features rows for the crawl (SiteQuery.pageCount). */
  getPageFeaturesCount(
    crawlId: string
  ): Effect.Effect<number, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const row = db
          .prepare(
            "SELECT COUNT(*) as count FROM page_features WHERE crawl_id = ?"
          )
          .get(crawlId) as { count: number };
        return row.count;
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /**
   * The homepage row = the shallowest crawled page (depth 0 seed), tie-broken by
   * normalized_url for determinism. Null on an empty crawl. (SiteQuery.homepage)
   */
  getHomepageFeature(
    crawlId: string
  ): Effect.Effect<PageFeatureRow | null, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const row = db
          .prepare(
            "SELECT * FROM page_features WHERE crawl_id = ? ORDER BY depth ASC, normalized_url ASC LIMIT 1"
          )
          .get(crawlId) as Record<string, unknown> | undefined;
        return row ? this.rowToPageFeature(row) : null;
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /**
   * Keyset-paginated page scan (the cursor primitive PR-E wraps into
   * SiteQuery.pagesMatching). Ordered by normalized_url ASC; pass the last
   * returned `normalizedUrl` as `after` to fetch the next page. Never returns a
   * full resident array, the caller bounds residency by consuming page-by-page.
   */
  getPageFeaturesPage(
    crawlId: string,
    opts?: { after?: string; limit?: number }
  ): Effect.Effect<PageFeatureRow[], StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const limit = opts?.limit ?? PAGE_FEATURE_DEFAULT_PAGE_SIZE;
        const params: (string | number)[] = [crawlId];
        let query = "SELECT * FROM page_features WHERE crawl_id = ?";
        if (opts?.after !== undefined) {
          query += " AND normalized_url > ?";
          params.push(opts.after);
        }
        query += " ORDER BY normalized_url ASC LIMIT ?";
        params.push(limit);
        const rows = db.prepare(query).all(...params) as Record<
          string,
          unknown
        >[];
        return rows.map((row) => this.rowToPageFeature(row));
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /** Normalized URLs of pages classified as `pageType`, ordered deterministically. */
  getPageFeaturesByType(
    crawlId: string,
    pageType: string
  ): Effect.Effect<string[], StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const rows = db
          .prepare(
            "SELECT normalized_url FROM page_features WHERE crawl_id = ? AND page_type = ? ORDER BY normalized_url ASC"
          )
          .all(crawlId, pageType) as Array<{ normalized_url: string }>;
        return rows.map((r) => r.normalized_url);
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /** Sum of per-page transfer bytes across the crawl (SiteQuery.sumTransferBytes). */
  sumPageFeatureTransferBytes(
    crawlId: string
  ): Effect.Effect<number, StorageError, never> {
    return this.sumPageFeatureColumn(crawlId, "transfer_bytes");
  }

  /** Sum of per-page leaked-secret hit counts (SiteQuery.sumSecretHits). */
  sumPageFeatureSecretHits(
    crawlId: string
  ): Effect.Effect<number, StorageError, never> {
    return this.sumPageFeatureColumn(crawlId, "secret_hits");
  }

  // `column` is only ever a class-internal constant string (never user input),
  // so splicing it into the SUM is injection-safe.
  private sumPageFeatureColumn(
    crawlId: string,
    column: "transfer_bytes" | "secret_hits"
  ): Effect.Effect<number, StorageError, never> {
    return Effect.try({
      try: () => {
        const db = this.getDb();
        const row = db
          .prepare(
            `SELECT COALESCE(SUM(${column}), 0) as total FROM page_features WHERE crawl_id = ?`
          )
          .get(crawlId) as { total: number };
        return row.total;
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /**
   * URL sets sharing an identical title/description/content hash (count > 1),
   * bounded to `maxGroups` groups and `maxUrlsPerGroup` sampled URLs each.
   * (SiteQuery.duplicateGroups)
   */
  getPageFeatureDuplicateGroups(
    crawlId: string,
    field: PageFeatureDuplicateField,
    opts?: { maxGroups?: number; maxUrlsPerGroup?: number }
  ): Effect.Effect<DuplicateGroup[], StorageError, never> {
    return Effect.try({
      try: () => {
        const cols = DUP_FIELD_COLUMNS[field];
        if (!cols) throw new Error(`unknown duplicate field: ${field}`);
        const groups = this.groupedByColumn(
          crawlId,
          cols.hash,
          cols.value,
          opts?.maxGroups ?? PAGE_FEATURE_DEFAULT_MAX_GROUPS,
          opts?.maxUrlsPerGroup ?? PAGE_FEATURE_DEFAULT_MAX_URLS_PER_GROUP
        );
        return groups.map((g) => ({
          hash: g.key,
          sample: g.sample,
          urls: g.urls,
          count: g.count,
        }));
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /**
   * URL sets sharing one template fingerprint (count > 1), bounded like
   * duplicate groups. (SiteQuery.templateClusters)
   */
  getPageFeatureTemplateClusters(
    crawlId: string,
    opts?: { maxGroups?: number; maxUrlsPerGroup?: number }
  ): Effect.Effect<TemplateCluster[], StorageError, never> {
    return Effect.try({
      try: () => {
        const groups = this.groupedByColumn(
          crawlId,
          "template_fp",
          "NULL",
          opts?.maxGroups ?? PAGE_FEATURE_DEFAULT_MAX_GROUPS,
          opts?.maxUrlsPerGroup ?? PAGE_FEATURE_DEFAULT_MAX_URLS_PER_GROUP
        );
        return groups.map((g) => ({
          fp: g.key,
          urls: g.urls,
          count: g.count,
        }));
      },
      catch: (e) => StorageError.read(e),
    });
  }

  /**
   * Shared GROUP BY-hash scan for duplicate/template aggregates. The inner CTE
   * caps the number of groups (LIMIT) and the ROW_NUMBER filter caps URLs per
   * group, so the result set is bounded regardless of crawl size. `hashCol` and
   * `valueExpr` are ONLY ever class-internal constants (DUP_FIELD_COLUMNS /
   * "template_fp" / "NULL"), never user input, so splicing them is
   * injection-safe.
   */
  private groupedByColumn(
    crawlId: string,
    hashCol: string,
    valueExpr: string,
    maxGroups: number,
    maxUrlsPerGroup: number
  ): Array<{
    key: string;
    sample: string | null;
    urls: string[];
    count: number;
  }> {
    const db = this.getDb();
    const stmt = db.prepare(`
      SELECT hash, sample, cnt, normalized_url FROM (
        SELECT g.hash AS hash, g.sample AS sample, g.cnt AS cnt,
               pf.normalized_url AS normalized_url,
               ROW_NUMBER() OVER (
                 PARTITION BY g.hash ORDER BY pf.normalized_url ASC
               ) AS rn
        FROM (
          SELECT ${hashCol} AS hash, COUNT(*) AS cnt, MAX(${valueExpr}) AS sample
          FROM page_features
          WHERE crawl_id = ? AND ${hashCol} IS NOT NULL AND ${hashCol} != ''
          GROUP BY ${hashCol}
          HAVING cnt > 1
          ORDER BY cnt DESC, hash ASC
          LIMIT ?
        ) g
        JOIN page_features pf
          ON pf.crawl_id = ? AND pf.${hashCol} = g.hash
      )
      WHERE rn <= ?
      ORDER BY cnt DESC, hash ASC, rn ASC
    `);
    const rows = stmt.all(
      crawlId,
      maxGroups,
      crawlId,
      maxUrlsPerGroup
    ) as Array<{
      hash: string;
      sample: string | null;
      cnt: number;
      normalized_url: string;
    }>;
    const groups: Array<{
      key: string;
      sample: string | null;
      urls: string[];
      count: number;
    }> = [];
    let current: {
      key: string;
      sample: string | null;
      urls: string[];
      count: number;
    } | null = null;
    for (const row of rows) {
      if (!current || current.key !== row.hash) {
        current = {
          key: row.hash,
          sample: row.sample ?? null,
          urls: [],
          count: row.cnt,
        };
        groups.push(current);
      }
      current.urls.push(row.normalized_url);
    }
    return groups;
  }

  private rowToPageFeature(row: Record<string, unknown>): PageFeatureRow {
    return {
      normalizedUrl: row.normalized_url as string,
      status: row.status as number,
      depth: row.depth as number,
      title: (row.title as string | null) ?? null,
      titleHash: (row.title_hash as string | null) ?? null,
      description: (row.description as string | null) ?? null,
      descHash: (row.desc_hash as string | null) ?? null,
      contentHash: (row.content_hash as string | null) ?? null,
      wordCount: (row.word_count as number | null) ?? null,
      pageType: (row.page_type as string | null) ?? null,
      schemaTypes: row.schema_types
        ? this.safeJsonParse(row.schema_types as string, [] as string[])
        : [],
      robotsNoindex: row.robots_noindex === 1,
      canonical: (row.canonical as string | null) ?? null,
      visibleAuthor: row.visible_author === 1,
      visibleDate: row.visible_date === 1,
      transferBytes: (row.transfer_bytes as number | null) ?? null,
      templateFp: (row.template_fp as string | null) ?? null,
      secretHits: (row.secret_hits as number | null) ?? null,
      metaNoindex: row.meta_noindex === 1,
      indexableReasons: row.indexable_reasons
        ? this.safeJsonParse(row.indexable_reasons as string, [] as string[])
        : [],
      richResultTypes: row.rich_result_types
        ? this.safeJsonParse(row.rich_result_types as string, [] as string[])
        : [],
      napName: (row.nap_name as string | null) ?? null,
      napPhones: row.nap_phones
        ? this.safeJsonParse(row.nap_phones as string, [] as string[])
        : [],
      napPhoneFormats: row.nap_phone_formats
        ? this.safeJsonParse(row.nap_phone_formats as string, [] as string[])
        : [],
      napAddress: (row.nap_address as string | null) ?? null,
      napAddressFormat: (row.nap_address_format as string | null) ?? null,
      napTelLink: row.nap_tel_link === 1,
      napMailtoLink: row.nap_mailto_link === 1,
      faviconHref: (row.favicon_href as string | null) ?? null,
      themeColor: (row.theme_color as string | null) ?? null,
      ogImage: (row.og_image as string | null) ?? null,
      reportScalars: row.report_scalars
        ? this.safeJsonParse(
            row.report_scalars as string,
            null as PageReportScalars | null
          )
        : null,
      hreflangAlternates: row.hreflang_alternates
        ? this.safeJsonParse(
            row.hreflang_alternates as string,
            null as HreflangAlternate[] | null
          )
        : null,
      readingLevel: (row.reading_level as number | null) ?? null,
      terminologyVariants: row.terminology_variants
        ? this.safeJsonParse(
            row.terminology_variants as string,
            null as Record<string, number> | null
          )
        : null,
      navLinkSet: row.nav_link_set
        ? this.safeJsonParse(
            row.nav_link_set as string,
            null as NavLinkSet | null
          )
        : null,
      contentSimhash: (row.content_simhash as string | null) ?? null,
    };
  }
}
