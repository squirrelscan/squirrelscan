// Type definitions for SEO audit

import type { ProbeLevel } from "@squirrelscan/config";
import type {
  AuditOutcome,
  ReportRender,
  ResumeOutcome,
  StoreIntegrityEvicted,
} from "@squirrelscan/core-contracts";
import type {
  AuditLevel,
  ResolvedAuditSettings,
} from "@squirrelscan/core-contracts/audit-levels";
import type { IgnoreSummary } from "@squirrelscan/core-contracts/ignore";
import type {
  SeedRedirectHop,
  SeedRedirectRecord,
} from "@squirrelscan/core-contracts/seed-redirect";
import type { WcagCriterion } from "@squirrelscan/core-contracts/wcag";

export interface AuditResult {
  url: string;
  status: "pass" | "warn" | "fail";
  checks: CheckResult[];
  timestamp: string;
}

// ============================================
// ROBOTS.TXT TYPES
// ============================================

export interface RobotsRule {
  userAgent: string;
  rules: {
    type: "allow" | "disallow";
    path: string;
  }[];
  crawlDelay?: number;
}

export interface RobotsTxtData {
  exists: boolean;
  url: string;
  content: string | null;
  sizeBytes: number;
  sitemaps: string[];
  rules: RobotsRule[];
  errors: string[];
}

// ============================================
// SITEMAP TYPES
// ============================================

export interface SitemapUrl {
  loc: string;
  lastmod?: string;
  changefreq?: string;
  priority?: number;
}

export interface SitemapData {
  url: string;
  type: "urlset" | "index";
  urls: SitemapUrl[];
  childSitemaps: string[];
  errors: string[];
  urlCount: number;
}

export interface SitemapFetchFailure {
  url: string;
  source: "robots.txt" | "common";
  error: string; // "HTTP 404", "Network error", etc.
}

export interface SitemapDiscovery {
  discovered: SitemapData[];
  sources: {
    robotsTxt: string[];
    commonLocations: string[];
  };
  totalUrls: number;
  orphanPages: string[]; // in sitemap but not crawled
  missingPages: string[]; // crawled but not in sitemap
  failed: SitemapFetchFailure[]; // sitemaps that failed to fetch
  /**
   * Discovery stopped before visiting every candidate location, so an empty
   * `discovered` is unknown rather than absent (squirrelscan/repo#1733).
   * Optional: absent reads as "the walk completed".
   */
  truncated?: boolean;
}

// ============================================
// URL STRUCTURE TYPES
// ============================================

export interface UrlAnalysis {
  url: string;
  length: number;
  hasNonAscii: boolean;
  hasUnderscores: boolean;
  hasUppercase: boolean;
  hasParameters: boolean;
  parameterCount: number;
  hasTrailingSlash: boolean;
  hasDoubleSlashes: boolean;
  hasSessionId: boolean;
  fileExtension: string | null;
  depth: number; // path segments count
}

// ============================================
// REDIRECT TYPES (canonical source: @squirrelscan/core-contracts)
// ============================================

import type {
  RedirectHop as _RedirectHop,
  RedirectChain as _RedirectChain,
  SecurityHeaders as _SecurityHeaders,
} from "@squirrelscan/core-contracts";
export type RedirectHop = _RedirectHop;
export type RedirectChain = _RedirectChain;

// ============================================
// CONTENT ANALYSIS TYPES
// ============================================

export interface HeadingData {
  level: number; // 1-6
  text: string;
  order: number; // position in document
}

export interface HeadingHierarchy {
  headings: HeadingData[];
  h1Count: number;
  h1Texts: string[];
  hasSkippedLevels: boolean;
  skippedLevels: string[]; // e.g., ["H1 -> H3"]
  emptyHeadings: HeadingData[];
  longHeadings: HeadingData[]; // > 70 chars
  duplicateHeadings: string[];
  outline: string; // text outline
}

export interface ContentAnalysis {
  wordCount: number;
  textLength: number;
  htmlLength: number;
  textToHtmlRatio: number;
  isThinContent: boolean; // < 300 words
  contentHash: string; // for duplicate detection
  textContent: string; // clean text extracted via DOM (scripts/styles removed)
}

// ============================================
// SECURITY TYPES
// ============================================

export type SecurityHeaders = _SecurityHeaders;

export interface SecurityAnalysis {
  isHttps: boolean;
  hasMixedContent: boolean;
  mixedContentUrls: string[];
  insecureFormActions: string[];
  headers: SecurityHeaders;
  httpToHttpsRedirect: boolean;
}

// ============================================
// RESPONSE HEADERS
// ============================================

export interface ResponseHeaders {
  contentType: string | null;
  contentEncoding: string | null;
  cacheControl: string | null;
  vary: string | null;
  etag: string | null;
  server: string | null;
  lastModified: string | null;
  // Additional headers for SEO/performance rules
  link: string | null; // canonical-header rule
  serverTiming: string | null; // performance metrics
  age: string | null; // cache age
  xCache: string | null; // CDN cache status
  cfCacheStatus: string | null; // Cloudflare cache
  xVercelCache: string | null; // Vercel cache
  altSvc: string | null; // HTTP/2/3 support
  acceptRanges: string | null; // range request support
}

// ============================================
// HEALTH SCORE TYPES
// ============================================

// Re-export from core-contracts (canonical source)
import type {
  AuditFailureReasonCode as _AFRC,
  AuditStatus as _AS,
  AuditStatusReasonCode as _ASRC,
  MaxDurationCut as _MDC,
  CrawlPhaseCut as _CPC,
  CacheStats as _CST,
  CacheFreshness as _CFR,
  CategoryScore as _CS,
  CheckItemSource,
  ComponentOccurrence as _CO,
  LinkSectionCounts,
  DomainStats as _DST,
  EditorSummary as _ES,
  EntityMap as _EM,
  GroupScore as _GS,
  HealthScore as _HS,
  JavascriptShipped as _JS,
  RefusedFetch,
  SeedTwinFallback,
  WafBlockedSummary,
  WafSuspectSummary,
  ReportStructure as _RST,
  ReportHost as _RH,
  ReportTechnologies as _RT,
  RuleCategory as _RC,
  SiteMetadata as _SM,
  SiteResourceOccurrence as _SRO,
} from "@squirrelscan/core-contracts";
export type AuditStatus = _AS;
export type AuditFailureReasonCode = _AFRC;
export type AuditStatusReasonCode = _ASRC;
export type MaxDurationCut = _MDC;
export type CrawlPhaseCut = _CPC;
export type CategoryScore = _CS;
export type GroupScore = _GS;
export type HealthScore = _HS;
export type RuleCategory = _RC;
export type ReportTechnologies = _RT;
export type ReportHost = _RH;
export type ReportStructure = _RST;
export type SiteMetadata = _SM;
export type EditorSummary = _ES;
export type EntityMap = _EM;
export type DomainStats = _DST;
export type CacheStats = _CST;
export type CacheFreshness = _CFR;
export type JavascriptShipped = _JS;
export type ComponentOccurrence = _CO;
export type SiteResourceOccurrence = _SRO;

// Structured item for CheckResult - represents a single affected resource
export interface CheckItem {
  id: string; // URL, selector, keyword, element ID, etc.
  label?: string; // Human-readable label (defaults to id if not set)
  snippet?: string; // Truncated HTML context (e.g., '<img src="..." alt="">')
  sourcePages?: string[]; // Pages where this item appears (for site-scope rules)
  pageCount?: number; // Pages it was found on when sourcePages lists fewer (published reports)
  sources?: CheckItemSource[]; // Per source page: links to the item and their sections (pub#837)
  regions?: LinkSectionCounts; // Pages it sits on, per page section (pub#846)
  meta?: Record<string, unknown>; // Rule-specific metadata (e.g., { status: 404, density: 3.2 })
}

export interface CheckResult {
  name: string;
  status: "pass" | "warn" | "fail" | "info" | "skipped";
  message: string;
  pageUrl?: string; // URL of page where issue was found (for page-scope rules)

  // Structured data fields (preferred)
  items?: CheckItem[]; // List of affected items with metadata
  details?: Record<string, unknown>; // Rule-level metadata
  pages?: string[]; // Affected pages (for page-scope rules)

  // Legacy fields (deprecated - use items/details instead)
  value?: string | number | null;
  expected?: string | number | null;
  skipReason?: string; // Why rule was skipped (e.g., "LLM unavailable")
  observation?: {
    mode: "static" | "crawl" | "browser" | "field";
    applicability: "applicable" | "not-applicable" | "unknown";
    uncertainty?: string;
  };

  // #2307: additive DOM evidence for component-aware fix grouping. This
  // interface is a hand-maintained twin of the core-contracts CheckResult, so a
  // field missing here is silently dropped by every CLI path typed against it —
  // which is how the feature reached production emitting nothing.
  componentOccurrences?: ComponentOccurrence[];
  componentEvidence?: {
    state: "omitted";
    reason: "payload-limit" | "page-sample-limit" | "sibling-row";
    occurrenceCount: number;
  };
  // #2341: additive shared-resource evidence. Here for exactly the reason the
  // twin warning above gives — omitting it from this interface is how the
  // field reaches production silently dropped.
  siteResourceOccurrences?: SiteResourceOccurrence[];
  siteResourceEvidence?: {
    state: "omitted";
    reason: "payload-limit" | "page-sample-limit" | "sibling-row";
    occurrenceCount: number;
  };

  // Smart audits (#110): provenance for findings carried across audits.
  // `carried` = re-injected from the store for a page not re-crawled this run.
  // Absent (or `fresh`) = evaluated this run. `lastSeenAt` = epoch ms of the
  // last run that observed it. Only set when `smart_audits` is enabled.
  // `unrendered` (#1652) = no audit of this site has ever rendered the page, so
  // nothing earlier observed the finding and it carries no `lastSeenAt`.
  provenance?: "fresh" | "carried" | "unrendered";
  lastSeenAt?: number;
}

export interface MetaData {
  title: string | null;
  description: string | null;
  canonical: string | null;
  robots: string | null;
}

export interface OpenGraphData {
  title: string | null;
  description: string | null;
  url: string | null;
  type: string | null;
  image: string | null;
  siteName: string | null;
}

export interface TwitterData {
  card: string | null;
  title: string | null;
  description: string | null;
  image: string | null;
}

export interface SchemaData {
  types: string[];
  valid: boolean;
  errors: string[];
  raw: string | null;
}

export interface LinkData {
  url: string;
  text: string;
  isInternal: boolean;
  status?: number;
  error?: string;
  rel?: string[];
  isNofollow?: boolean;
  /** Anchor sat in a `nav`/`header`/`footer`/`aside` landmark (#109). */
  isChrome?: boolean;
  /** Part of the page the anchor sat in (#2307). */
  section?: import("@squirrelscan/core-contracts").LinkSection;
}

export interface ResourceSizeData {
  url: string;
  status: number | null;
  error: string | null;
  contentType: string | null;
  sizeBytes: number | null;
  sourcePages: string[];
  /** content-encoding (gzip/br/deflate/zstd) or null. (#107) */
  contentEncoding?: string | null;
  /** Bytes transferred over the wire (compressed body). (#107) */
  transferBytes?: number | null;
  /** Cache-Control header verbatim. (#107) */
  cacheControl?: string | null;
  /** ETag validator, if present. (#107) */
  etag?: string | null;
  /** Last-Modified validator, if present. (#107) */
  lastModified?: string | null;
  /** Vary header verbatim; gates cache reuse. (#107) */
  vary?: string | null;
  /** Cache-hit reason if reused from a prior crawl; null on a real fetch. (#107) */
  cacheReason?: import("@squirrelscan/core-contracts").CacheHitReason | null;
  /** Natural pixel size from the image's header; null when unknown. (#470) */
  naturalWidth?: number | null;
  naturalHeight?: number | null;
  /** APNG, animated GIF/WebP or AVIF sequence; null when not settled. (#470) */
  animated?: boolean | null;
}

export interface ScriptContentData {
  url: string;
  status: number | null;
  error: string | null;
  contentType: string | null;
  sizeBytes: number | null;
  content: string | null; // Actual JS content for scanning
  sourcePages: string[];
  redirected?: boolean;
  finalUrl?: string;
  /** SourceMap or X-SourceMap response header value, if present */
  sourceMapHeader?: string;
  /**
   * content-encoding observed on THIS fetch: a transfer coding (gzip/br/…) or
   * `null` for identity/absent. `undefined` means never observed (content-store
   * cache hit) — treat as unknown, NOT as uncompressed. (#9)
   */
  contentEncoding?: string | null;
}

export interface SitemapUrlStatusData {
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

export interface ImageData {
  src: string;
  alt: string | null;
  width: string | null;
  height: string | null;
}

/**
 * One page in a report.
 *
 * Several fields are optional because the CLI's report builder stopped
 * populating them (#1938): nothing read them. No output format emits
 * `report.pages` at all, and the publish path sends `pages: []` after taking
 * the urls, the statuses and the home page's title. They stay in the type,
 * optional, so anything constructing or consuming a PageAudit still compiles —
 * and so the hosted builder, which DOES publish these, keeps the same shape.
 *
 * Read by production code: `url`, `statusCode`, `checks`, `meta` and `og` (the
 * home-page summary that seeds the website record), `fallbackReason`.
 */
export interface PageAudit {
  url: string;
  /** Where the page was served from after redirects (#1260); absent on a report read from JSON. */
  finalUrl?: string;
  statusCode: number;
  loadTime?: number;
  meta: MetaData;
  og: OpenGraphData;
  twitter?: TwitterData;
  schema?: SchemaData;
  links?: LinkData[];
  images?: ImageData[];
  h1Count?: number;
  h1Text?: string[];
  checks: CheckResult[];
  /** Distinct rules that reported on this page (#1260); set when the report is read from the store. */
  ruleCount?: number;
  // New fields for expanded audit
  urlAnalysis?: UrlAnalysis;
  headingHierarchy?: HeadingHierarchy;
  contentAnalysis?: ContentAnalysis;
  security?: SecurityAnalysis;
  responseHeaders?: ResponseHeaders;
  redirectChain?: RedirectChain;
  /** Which egress/method served this page + any fallback reason (#512). */
  fetcherId?: string;
  fallbackReason?: string;
}

// Rule result type for report
export interface ReportRuleResult {
  meta: {
    id: string;
    name: string;
    description: string;
    solution?: string;
    category: RuleCategory;
    subcategory?: string;
    wcag?: WcagCriterion[];
    scope: "page" | "site";
    severity: "error" | "warning" | "info";
    weight: number;
    /** Page-scoped vs shared finding (repo#1885); absent when the rule declares none. */
    findingScope?: "page" | "resource";
  };
  checks: CheckResult[];
}

export type PartialAudit = import("@squirrelscan/core-contracts").PartialAudit;

export interface AuditReport {
  /** Set when `--rule-include`/`--rule-exclude` narrowed the run (repo#1082). Mirrors core-contracts. */
  partialAudit?: PartialAudit;
  /**
   * Set on a report rebuilt from a slim JSON export (`squirrel report --input`, #1748): that file carries a
   * sample of each check's pages and no passing rows, so a comparison cannot read an absent finding as fixed.
   * `rules` is the export's per-rule status list when it has one (schema 1.20); `truncatedChecks` are the
   * `<ruleId>|<check>` whose page list was cut. LOCAL ONLY, never published.
   */
  slimSource?: {
    rules?: Array<{
      ruleId: string;
      status: "ran" | "skipped" | "timed_out";
      scope: { pages: number } | { origin: string; targeted?: true };
      reason?: string;
    }>;
    truncatedChecks: string[];
  };
  crawlId?: string; // UUID of the crawl this report was generated from
  baseUrl: string;
  /** What `--resume` came to (#1658); present only when the run was asked to resume. Mirrors core-contracts `AuditReport`. */
  resume?: ResumeOutcome;
  /** The deep page the user asked for when the audit scope is the whole site. */
  requestedUrl?: string;
  /** URLs the crawl requested but stored no page for, for `--include-pages` (#1396). Mirrors core-contracts `AuditReport`. */
  unstoredPages?: import("@squirrelscan/core-contracts").UnstoredPage[];
  unstoredPagesTotal?: number;
  /** URLs recorded as redirects, not pages (#1762), for `--include-pages`. Mirrors core-contracts `AuditReport`. */
  redirects?: import("@squirrelscan/core-contracts").RedirectRow[];
  redirectsTotal?: number;
  /**
   * Where the seed's redirects resolved to, when that is a DIFFERENT site from
   * `baseUrl` — the redirect left the seed's site and was refused, not adopted.
   * Absent when the seed did not redirect off-site.
   */
  finalUrl?: string;
  /** The start URL as given, when its redirect was followed (#1281). Mirrors core-contracts `AuditReport`. */
  originalUrl?: string;
  /** Redirecting responses between `originalUrl` and the audited URL (#1281). */
  redirectChain?: SeedRedirectHop[];
  /** What the config's `[[ignore]]` waivers removed from this audit (#1262). Mirrors core-contracts `AuditReport`. */
  ignored?: IgnoreSummary;
  timestamp: string;
  totalPages: number;
  passed: number;
  warnings: number;
  failed: number;
  /** Audit validity (#489) — set only when not `completed`; absent ⇒ completed. */
  status?: AuditStatus;
  /** Exit code, audit status and publish result (#1657). Mirrors core-contracts `AuditReport`. */
  outcome?: AuditOutcome;
  /** Page bodies evicted from the local content store since this audit ran (#1667); absent when none were. Mirrors core-contracts `AuditReport`. */
  storeIntegrity?: StoreIntegrityEvicted;
  /** What cloud rendering did on this audit (#1664). Mirrors core-contracts `AuditReport`. */
  render?: ReportRender;
  /** Short human reason shown when `status` is failed/blocked. */
  statusReason?: string;
  /**
   * Coverage the crawl lost to rate limiting (#1829). Present only when a host
   * throttled the run. Mirrors the field on the engine's AuditReport; the two
   * types are structurally different, so it has to be declared in both.
   */
  rateLimited?: {
    /** Pages the crawl could not verify because the host was throttling. */
    pages: number;
    /** Host(s) that throttled the crawl. */
    hosts: string[];
  };
  /** Machine-readable class behind `statusReason` (#1822); `max_duration` on a partial report cut by `--max-duration` (#1271). */
  statusReasonCode?: AuditStatusReasonCode;
  /** What the `--max-duration` time limit cut (#1271). Mirrors core-contracts `AuditReport`. */
  maxDuration?: MaxDurationCut;
  /** What the crawl-phase backstop cut (#1639). Mirrors core-contracts `AuditReport`. */
  crawlPhase?: CrawlPhaseCut;
  /**
   * Root fetches the site refused (401/403/429, a bot wall). Mirrors the field
   * on the engine's AuditReport; the two types are structurally different, so
   * it has to be declared in both.
   */
  refusedFetches?: RefusedFetch[];
  /** Pages whose body could not be decoded, by URL and declared content-encoding (repo#2557). */
  undecodableFetches?: { url: string; contentEncoding: string }[];
  /**
   * Pages a WAF or bot manager answered with a challenge or block page (#1253).
   * Mirrors the field on the engine's AuditReport; the two types are
   * structurally different, so it has to be declared in both.
   */
  wafBlocked?: WafBlockedSummary;
  /** The audit ran on the www/apex twin of a challenged seed host (#2257). Mirrors core-contracts `AuditReport`. */
  seedTwin?: SeedTwinFallback;
  /** Pages that look like a provider's refusal without its block marker (#1258); audited. Mirrors core-contracts `AuditReport`. */
  wafSuspect?: WafSuspectSummary;
  siteChecks: CheckResult[];
  pages: PageAudit[];
  summary: {
    missingTitles: string[];
    missingDescriptions: string[];
    missingOgTags: string[];
    missingTwitterCards: string[];
    missingSchemas: string[];
    missingAltText: { page: string; image: string }[];
    multipleH1s: string[];
    // New summary fields
    thinContentPages: string[];
    urlIssues: { url: string; issues: string[] }[];
    redirectChains: RedirectChain[];
    securityIssues: { url: string; issues: string[] }[];
  };
  // New report sections
  robotsTxt?: RobotsTxtData;
  sitemaps?: SitemapDiscovery;
  healthScore?: HealthScore;
  resourceSizes?: {
    css: ResourceSizeData[];
    images: ResourceSizeData[];
  };
  sitemapUrlStatuses?: SitemapUrlStatusData[];
  ruleResults: Record<string, ReportRuleResult>;
  /**
   * Detected technology stack — REPORT-ONLY, surfaced separately from issues.
   * Never contributes to `healthScore`. Present only when the credited cloud
   * tech-detect ran (logged-in users with cloud enabled).
   */
  technologies?: ReportTechnologies;
  /** Resolved addresses, GeoIP country (edge-labelled behind a CDN) and connect time (#10). REPORT-ONLY. */
  host?: ReportHost;
  /**
   * Page structure (#2307) — REPORT-ONLY / non-scoring. Where the audited pages' links sit and
   * the page types the classifier gave them. Mirrors core-contracts `AuditReport`. Absent when no
   * audited page carries a link section or a classification.
   */
  structure?: ReportStructure;
  /**
   * Set when a very large crawl got a sampled local report body (repo#2352): exact score and
   * totals, per-rule check lists folded to a cap, no per-page check lists. Absent on a full body.
   */
  reportBody?: {
    mode: "sampled";
    /** Checks stored for the crawl. */
    totalChecks: number;
    /** Checks left in `ruleResults` after folding. */
    keptChecks: number;
    /** Rules whose check list was folded to the per-rule cap. */
    rulesFolded: number;
    /** `pages[].checks` is empty; findings live in `ruleResults`. */
    pageChecksOmitted: true;
    reason: string;
  };
  /** Query-string variants counted with their canonical page (#858). */
  canonicalVariants?: number;
  /** The folded variants and the page each is counted with (first 100) (#858). */
  canonicalVariantPages?: Array<{ page: string; canonical: string }>;
  /**
   * Resolved Stage-0 site profile — REPORT-ONLY / non-scoring. Present only when
   * the credited cloud `site-metadata` service resolved it (logged-in + cloud +
   * credits). Persisted for explainability: it drives which cloud features and
   * audit rules applied this run. Null/absent → no metadata gating occurred.
   */
  siteMetadata?: SiteMetadata;
  /**
   * Structured entity map (#2091) — REPORT-ONLY / non-scoring. Mirrors
   * core-contracts `AuditReport`. Built on every audit, so every report format
   * can render it. Capped by `slimEntityMapForPublish` before it is attached,
   * since it rides the publish payload; the project store keeps the full graph.
   */
  entityMap?: EntityMap;
  /**
   * Auto-generated editor's summary — REPORT-ONLY / non-scoring, surfaced at the
   * TOP of the report. Present only when the credited cloud
   * editor-summary call ran (any logged-in plan with cloud enabled).
   */
  editorSummary?: EditorSummary;
  /**
   * Domain-level SEO stats (#111) — REPORT-ONLY / non-scoring. Present only when
   * the credited cloud domain-stats call returned data (any logged-in
   * plan with cloud enabled); absent otherwise.
   */
  domainStats?: DomainStats;
  /**
   * Aggregate crawl-cache stats (#108) — hit rate, bytes saved, hits-by-reason
   * across pages + sub-resources. REPORT-ONLY / non-scoring. Present only on
   * incremental re-audits with cache reuse; absent on a cold run.
   */
  cacheStats?: CacheStats;
  /** Fresh-fetch note (#2032). REPORT-ONLY. */
  cacheFreshness?: CacheFreshness;
  /**
   * Content-store outcomes for this run (#1914): DIAGNOSTIC / non-scoring.
   * `stored` bodies were written fresh; `reused` were already in the global
   * content store (shared by every project), so a high `reused` count means the
   * run was not cold.
   */
  contentStore?: { stored: number; reused: number };
  /**
   * Per-phase wall-clock breakdown in ms (#857) — DEBUG/DIAGNOSTIC ONLY, never
   * rendered in the report and never scoring. Keys are a fixed, low-cardinality
   * set (crawl, external_links, assets, cloud_prefetch, tech_detect, rules,
   * smart_merge, report, editor_summary, domain_stats, publish); a phase that
   * didn't run this audit is simply absent. Populated by `runAudit`; `publish`
   * is added by the CLI command layer after `runAudit` returns.
   */
  phaseTimingsMs?: Record<string, number>;
  /** Cloud enrichment spend for this audit (present when any cloud call ran). */
  cloudSpend?: {
    lines: Array<{
      service: string;
      feature: string;
      units: number;
      credits: number;
    }>;
    totalSpent: number;
    balanceAfter: number | null;
  };
  /**
   * Failed cloud service calls (present when any attempted call failed).
   * Failed batches are uncharged — without this the only symptom is silently
   * reduced coverage in the cloud-backed checks.
   */
  cloudFailures?: Array<{
    service: string;
    /** Pages (or 1 for site-scope) that got no result. */
    failedUnits: number;
    /** Pages attempted for the service this run. */
    attemptedUnits: number;
    failedBatches: number;
    /** Short cause, e.g. "payload too large", "service error (502)". */
    detail: string;
  }>;
  /**
   * Smart audits (#110): present only when `smart_audits` is on. Records how
   * much of the known site this run actually re-crawled. `auditedPages` of
   * `knownPages` were freshly evaluated; the rest were carried forward.
   */
  coverage?: {
    auditedPages: number;
    knownPages: number;
    /** Findings a PREVIOUS audit observed. 0 on a first run (#1652). */
    carriedFindings: number;
    /** Findings on pages no audit has ever rendered (#1652). */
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
  /**
   * Scan scope disclosure (#1180): where the audit ran and how much of the site
   * it crawled. `capped` = the page limit was the binding constraint, driving
   * the full-scan hint. REPORT-ONLY. Mirrors core-contracts `AuditReport`.
   */
  scanScope?: {
    origin: "cli" | "ci" | "cloud";
    maxPages?: number;
    /** Requested page cap, when it exceeded MAX_PAGES_CAP and was clamped (#1909). */
    requestedMaxPages?: number;
    /** Credits lowered the page limit (#2476). */
    creditClamp?: import("@squirrelscan/core-contracts").ScanScopeCreditClamp;
    pagesCrawled: number;
    /** The `render` block the audit wrote, saved so a rebuilt report restores it (repo#3094). */
    render?: import("@squirrelscan/core-contracts").ReportRender;
    /** Whether robots.txt was honoured (#1782). */
    respectRobots?: boolean;
    /** Frontier URLs skipped as robots_disallowed (#1782). */
    robotsBlockedPages?: number;
    /** Query-string variants counted with their canonical page (#858). */
    canonicalVariants?: number;
    capped: boolean;
    /** The crawl time budget ended the crawl early (the page cap was not the reason). */
    stopReason?: "time" | "credits";
    /** In-scope URLs left queued, never fetched, when the crawl stopped. */
    unfetched?: number;
    /** Distinct in-scope URLs the crawl knew of, split by sitemap and links (repo#3079). */
    discovered?: { total: number; sitemap: number; links: number };
    /** Discovered and audited page counts per URL-based page type (#1744). */
    pageTypes?: Array<{ type: string; discovered: number; audited: number }>;
    /** The start URL's followed redirect (#1281), so a rebuilt report still carries it. */
    startRedirect?: SeedRedirectRecord;
    /** What the `--max-duration` time limit cut (#1271), so a rebuilt report is still partial. */
    maxDuration?: MaxDurationCut;
    /** The crawl-phase backstop cut (#1639), so a rebuilt report is still partial. */
    crawlPhase?: CrawlPhaseCut;
    /** The rule-filter marker (repo#1082), so a rebuilt report still carries `partialAudit`. */
    partialAudit?: PartialAudit;
    /** The `[[ignore]]` list as this audit ran it (#1262). */
    ignore?: {
      entries: Array<{ rule: string; reason?: string }>;
      disabled?: boolean;
      fingerprint?: string;
      timedOut?: number[];
      carriedStale?: boolean;
    };
  };
  /** JavaScript shipped (squirrelscan/repo#3397). Mirrors core-contracts `AuditReport`. */
  javascript?: JavascriptShipped;
  /**
   * Rule-result cache disclosure (#1990): how many pages replayed a previous
   * audit's rule results instead of being evaluated now. The findings are
   * identical by construction, so nothing else in the report tells an agent
   * which happened (#1981). LOCAL ONLY — stripped by `slimForPublish`.
   * REPORT-ONLY. Mirrors core-contracts `AuditReport`.
   */
  /**
   * First-party scripts the script rules (file size, minification, secrets,
   * source maps) evaluated (#1280): the same count with or without
   * `store_scripts`, so two runs compare. LOCAL ONLY, stripped on publish.
   */
  scriptsEvaluated?: number;
  rulesCache?: {
    pagesReplayed: number;
    pagesEvaluated: number;
    disabledReason?: string;
  };
  /** Generator (`squirrel` CLI) version, stamped at publish for the report footer. */
  generatorVersion?: string;
  /**
   * Homepage title/description, derived from `pages` at publish (pickHomepageSummary)
   * and carried through after `pages` is dropped. Mirrors core-contracts `AuditReport`.
   */
  homepage?: { title: string | null; description: string | null };
  /**
   * Cloud-/Pro-gated rules not run this audit — shown locked (upsell) in the
   * report. Computed at publish. Mirrors core-contracts `AuditReport`.
   */
  lockedRules?: Array<{ id: string; name: string }>;
  /**
   * Account tier that generated this report (#368). Drives the locked-rules
   * messaging: "anonymous"/absent → free-account upsell; "free"/"paid" →
   * signed-in framing (no signup upsell). Mirrors core-contracts `AuditReport`.
   */
  cloudPlan?: "anonymous" | "free" | "paid";
  /**
   * Resolved cloud fetch mode this run (#368). "http" = user opted out of cloud
   * rendering, so locked checks are deliberate (not "unavailable"). Mirrors
   * core-contracts `AuditReport`.
   */
  cloudMode?: "http" | "browser";
  /**
   * The audit level this run started from, in the crawler's words (#747).
   * "quick" makes locked cloud rules read as a level choice ("re-run at the
   * surface or full level"), never a cloud outage. Stamped at publish. Mirrors
   * core-contracts `AuditReport`.
   */
  coverageMode?: CoverageMode;
  /**
   * The audit level and the settings it resolved to: the level (or `custom`),
   * the level it started from, what changed, and every value. Mirrors
   * core-contracts `AuditReport`. REPORT-ONLY.
   */
  auditLevel?: ResolvedAuditSettings;
  /**
   * Render-block recovery summary (#512): pages whose render was blocked and
   * recovered via a non-browser fallback fetch. Mirrors core-contracts
   * `AuditReport`. REPORT-ONLY. Absent when nothing was recovered.
   */
  fetchFallbacks?: { recovered: number };
  /**
   * The crawl ran with the honest `SquirrelScan/...` User-Agent because the site reset
   * browser-like clients (pub#2140). Informational, REPORT-ONLY. Absent otherwise.
   */
  userAgentFallback?: { userAgent: string };
}

/** The crawler's name for an audit level (see core-contracts audit-levels). */
export type CoverageMode = AuditLevel;
export type { ProbeLevel };

export interface AuditOptions {
  url: string;
  /** The user-supplied start URL when a same-site redirect changed `url`. */
  requestedUrl?: string;
  maxPages?: number;
  /**
   * What the caller asked for BEFORE `MAX_PAGES_CAP` was applied (#1909).
   *
   * The command layer clamps `maxPages` for its own display and cost estimate,
   * so by the time the controller sees it the request is already gone. Passing
   * it separately is what lets the report record that a clamp happened at all.
   * Unset when nothing asked for more than the cap.
   */
  requestedMaxPages?: number;
  maxDepth?: number; // optional crawl-depth ceiling (#318); unset = unlimited
  /**
   * Audit exactly these URLs and nothing else (`--target-url`, #1777): absolute, or a path on the audited
   * site. No sitemap, discovery probes or link following; rules that need the whole site skip with
   * `targeted-run` (the site rules that can be judged from the listed pages alone still run, #1778).
   */
  targetUrls?: string[];
  /** Comparison set of a targeted run (`--compare-url`, #2096): fetched once next to `targetUrls`. */
  compareUrls?: string[];
  /** Wall-clock budget for the whole audit, seconds (#1271); unset = no limit. */
  maxDurationSeconds?: number;
  /** Epoch ms the budget counts from (the command's start); unset = when the audit starts. */
  maxDurationStartedAt?: number;
  outputFormat?:
    | "json"
    | "html"
    | "console"
    | "text"
    | "markdown"
    | "xml"
    | "llm";
  outputPath?: string;
  refresh?: boolean; // ignore cache, fetch all pages fresh
  storeScripts?: boolean; // #1255 / #1268: true keeps fetched first-party scripts in the content store for this run, false turns [storage] store_scripts off for it
  freshUa?: boolean; // re-roll the project's sticky random user-agent (#875)
  incremental?: boolean; // force conditional-GET re-scan on/off (overrides [crawler] incremental); --refresh wins
  resume?: boolean; // resume interrupted crawl for this domain
  verbose?: boolean;
  debug?: boolean;
  projectName?: string; // custom project name (for local addresses)
  coverageMode?: CoverageMode; // the crawl strategy, as the crawler names it
  /**
   * The audit level the command resolved, with every override applied. The
   * controller reads its cloud checks setting and stamps it on the report.
   * Absent for callers that predate audit levels: the coverage mode decides.
   */
  auditLevel?: ResolvedAuditSettings;
  // Crawl parallelism overrides (#1068): global worker pool + per-host cap.
  // Positive integers; override [crawler] concurrency / per_host_concurrency
  // and suppress the loopback fast path.
  concurrency?: number;
  perHostConcurrency?: number;
  // Smart audits (#110/#684): cross-audit finding carry + union scoring. Resolved
  // by the command (signed-in → on, anonymous → off) unless config sets it
  // explicitly. Undefined here → mergeOptionsToConfig falls back to config.
  smartAudits?: boolean;
  offline?: boolean; // disable all network features (cloud, publish, telemetry)
  // Custom HTTP request headers attached to every crawl request (#494); merged
  // over [crawler] headers. Values are secrets — never echo them, redact in logs.
  headers?: Record<string, string>;
  /** `--header-host`: extra hosts that get the custom headers on asset requests (#732). */
  headerHosts?: string[];
  /** `--bypass-cache`: send `Cache-Control: no-cache` on page fetches (#2032). */
  bypassCache?: boolean;
  // --rule-include/--rule-exclude (#1066): resolved patterns from
  // parseRuleFilters, applied over config.rules by mergeOptionsToConfig via
  // resolveRulesConfig. include REPLACES config.rules.enable, exclude APPENDS
  // to config.rules.disable.
  ruleInclude?: string[];
  ruleExclude?: string[];
  /** --wcag-level (repo#3093): overrides [rules] wcag_level for this run. */
  wcagLevel?: "A" | "AA" | "AAA";
  // --disable-discovery-probes (#409): overrides [crawler]
  // disable_discovery_probes for this run, either way (`=false` turns the
  // probes back on). Undefined → config decides.
  disableDiscoveryProbes?: boolean;
  /** `--discovery-probe-path`: replaces [crawler] discovery_probe_paths for this run (#1655). */
  discoveryProbePaths?: string[];
  // Probing intensity, resolved by the command (resolveProbeIntensity): the
  // level and the wall-clock cap for ALL probing rules together. The controller
  // turns it into the shared `ctx.probe` budget. Undefined → passive.
  probe?: { level: ProbeLevel; budgetMs: number };
  /**
   * The start URL's followed redirect (#1281). `url` is already the
   * destination; this records the URL the user gave and the chain, for the
   * report. Set by the command (or the MCP tool) after it resolved and
   * consented.
   */
  startRedirect?: SeedRedirectRecord;
  /** Whether the project folder existed before the command's first store check (#1269). */
  projectDirPreexisting?: { projectName: string; existed: boolean };
  /** `--no-ignore` (#1262): run without applying the config's `[[ignore]]` entries. */
  noIgnore?: boolean;
}

// ============================================
// HREFLANG TYPES (Phase 3)
// ============================================

export interface HreflangTag {
  hreflang: string; // e.g., "en-US", "x-default"
  href: string;
  source: "html" | "header" | "sitemap";
}

export interface HreflangAnalysis {
  tags: HreflangTag[];
  hasXDefault: boolean;
  hasSelfReference: boolean;
  languages: string[];
  regions: string[];
  errors: string[];
  returnLinks: { from: string; to: string; missing: boolean }[];
}

// ============================================
// CORE WEB VITALS TYPES (Phase 3)
// ============================================

export interface CWVHints {
  // LCP hints
  largeImagesWithoutPreload: string[];
  imagePreloadUrls: string[];
  renderBlockingResources: string[];
  fontsWithoutSwap: string[];
  missingPreconnect: string[];
  // CLS hints
  imagesWithoutDimensions: string[];
  iframesWithoutDimensions: string[];
  // INP hints
  largeScripts: { src: string; size?: number }[];
  thirdPartyScripts: string[];
  // Resource hints
  preloadTags: string[];
  prefetchTags: string[];
  preconnectTags: string[];
  dnsPrefetchTags: string[];
  // Script loading
  asyncScripts: number;
  deferScripts: number;
  blockingScripts: number;
  totalScripts: number;
}

// ============================================
// ENHANCED IMAGE TYPES (Phase 4)
// ============================================

export interface EnhancedImageData extends ImageData {
  format: string | null; // webp, avif, jpeg, png, gif, svg
  hasLazyLoading: boolean;
  hasSrcset: boolean;
  hasSizes: boolean;
  isDecorativeAlt: boolean; // empty alt intentional
  filenameQuality: "good" | "generic" | "random";
  inFigure: boolean;
  hasFigcaption: boolean;
}

// ============================================
// ENHANCED OG TYPES (Phase 4)
// ============================================

export interface EnhancedOpenGraphData extends OpenGraphData {
  imageWidth: number | null;
  imageHeight: number | null;
  imageAlt: string | null;
  locale: string | null;
  localeAlternate: number;
  hasVideo: boolean;
  hasAudio: boolean;
}

export interface EnhancedTwitterData extends TwitterData {
  imageWidth: number | null;
  imageHeight: number | null;
  imageAlt: string | null;
  site: string | null;
  creator: string | null;
  player: string | null;
  playerWidth: string | null;
  playerHeight: string | null;
}
