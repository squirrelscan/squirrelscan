// Shared cloud-service contracts: request/response shapes for the credit-gated
// LLM-backed enrichment services (CLI -> API). Dep-free plain TypeScript
// (type-only imports below are erased at compile time).

import type {
  DomainStatsMetrics,
  EditorSummaryCategory,
  EditorSummaryWin,
  EditorSummaryPriority,
  ReportTechnology,
  SoftwareAdvisory,
} from "./index";
import type { RenderLayout } from "./render-layout";

export type CloudServiceId =
  | "ai-parse"
  | "ai-content"
  | "authority-signals"
  | "site-metadata"
  | "blocklist-check"
  | "content-gaps"
  | "keyword-gaps"
  | "dead-links"
  | "tech-detect"
  | "editor-summary"
  | "domain-stats"
  | "archive-indexing"
  | "third-party-scan"
  | "runtime-perf"
  | "render"
  | "page-claims";

// Slim per-page payload sent from the CLI for AI analysis.
// textExcerpt is capped client-side (~6KB).
export interface CloudPagePayload {
  url: string;
  title?: string;
  textExcerpt: string;
  meta?: Record<string, string>;
  headings?: string[];
  links?: { href: string; text?: string }[];
}

// --- ai-parse -------------------------------------------------------------

export type AiParsePageType =
  | "article"
  | "product"
  | "homepage"
  | "contact"
  | "category"
  | "listing"
  | "about"
  | "docs"
  | "other";

export interface AiParseRequest {
  auditId?: string;
  pages: CloudPagePayload[];
}

export interface AiParseResult {
  url: string;
  pageType: AiParsePageType;
  parsabilityScore: number;
  confidence: number;
}

export interface AiParseResponse {
  results: AiParseResult[];
}

// --- authority-signals ----------------------------------------------------

export interface AuthorityRequest {
  auditId?: string;
  pages: CloudPagePayload[];
}

export interface AuthorityResult {
  url: string;
  authorPresent: boolean;
  citationCount: number;
  outboundLinkCount: number;
  signals: string[];
}

export interface AuthorityResponse {
  results: AuthorityResult[];
}

// --- dead-links -------------------------------------------------------------

export interface DeadLinksRequest {
  auditId?: string;
  urls: string[];
  /**
   * The signed-in CLI audit's registered run (#801): the batch's link checks
   * are billed to it, 1 credit per distinct external link the cloud answers,
   * at most one per page of its page cap. A call without one is billed to the
   * caller's org, 1 credit per distinct link it verifies, except from a CLI
   * before v0.0.114: that one is refused (426), never charged, and the CLI
   * checks its links locally.
   */
  runId?: string;
}

/**
 * Why a link could not be verified (pub#821): bot protection refused the check
 * (`blocked`), it timed out or failed to connect from the checker's network
 * (`unreachable`), or it answered 404 once and waits for a second check to
 * confirm it (`awaiting-confirmation`), a likely-broken link rather than a
 * blocked one.
 */
export type UnverifiedReason =
  | "blocked"
  | "unreachable"
  | "awaiting-confirmation";

export const UNVERIFIED_REASONS: readonly UnverifiedReason[] = [
  "blocked",
  "unreachable",
  "awaiting-confirmation",
];

/** `value` as an {@link UnverifiedReason}, or undefined for anything else (untrusted input). */
export function parseUnverifiedReason(
  value: unknown
): UnverifiedReason | undefined {
  return typeof value === "string" &&
    (UNVERIFIED_REASONS as readonly string[]).includes(value)
    ? (value as UnverifiedReason)
    : undefined;
}

export interface DeadLinkResult {
  url: string;
  ok: boolean;
  /** HTTP status, or null for a transport failure. */
  status: number | null;
  redirectUrl?: string | null;
  error?: string | null;
  /** Served from the shared global cache (no fresh fetch this run). */
  fromCache: boolean;
  /**
   * The target answered with rate limiting rather than a real status
   * (squirrelscan/repo#1829). 429 and 430 are recoverable from `status` alone,
   * but a `503` carrying `Retry-After` is not: only the checker saw the header.
   * Without this the cloud path reports a throttled link as a dead one.
   * Optional so older service responses keep parsing.
   */
  rateLimited?: boolean;
  /**
   * The checker could not verify the link either way (squirrelscan/repo#2818):
   * bot protection refused it, it timed out or failed to connect from the
   * checker's network, or it is a first 404 still waiting for its confirming
   * check. Never a broken link: the rules list it with the WAF-blocked links
   * as "status unverifiable". `status` and `redirectUrl` are then null, a
   * refused 403 included, so a client that predates this field reads the link
   * as unchecked rather than broken. Optional so older service responses keep
   * parsing.
   */
  wafBlocked?: boolean;
  /** The bot-protection vendor when the checker named one (`cloudflare`, `akamai`, ...), else `unknown`. */
  wafProvider?: string;
  /**
   * Why the link is unverifiable, with `wafBlocked` (pub#821). Optional so
   * older service responses, and a value this client does not know, keep
   * parsing: the link then reads as plainly unverified.
   */
  unverifiedReason?: UnverifiedReason;
  /**
   * The checker refused to request the link because its name resolved to a
   * non-public address (or a redirect led to one), so it said nothing about
   * the link. Sent with `wafBlocked` and `unverifiedReason: "unreachable"`, so
   * a client that predates this field reads the link as unverifiable. A
   * client that reads it checks the link itself: an audit of a site on a
   * private network can reach it, and a public site's audit refuses it
   * locally as well. The refusal itself is never a broken link. Optional so
   * older service responses keep parsing.
   */
  egressRefused?: boolean;
}

export interface DeadLinksResponse {
  results: DeadLinkResult[];
  /**
   * Credits this call debited (#2291): 1 per external destination a CLOUD AUDIT
   * had not already paid for. Absent or 0 for a signed-in CLI's checks, which
   * are free, and on older servers.
   */
  charged?: number;
}

// --- blocklist-check --------------------------------------------------------

export interface BlocklistCheckRequest {
  auditId?: string;
  /** Outbound link / resource URLs to match against network filter rules. */
  urls?: string[];
  /** CSS selectors (classes/ids) present on pages, matched against cosmetic rules. */
  selectors?: string[];
}

export interface BlocklistMatch {
  /** The url or selector that matched. */
  value: string;
  kind: "url" | "selector";
  list: "easylist" | "easyprivacy";
  /** The filter rule that matched (for display). */
  rule?: string;
}

export interface BlocklistCheckResponse {
  matches: BlocklistMatch[];
  /** Version/date stamp of the server-side lists used. */
  listsVersion: string;
}

// --- keyword-gaps -----------------------------------------------------------

export interface KeywordGapsRequest {
  auditId?: string;
  /** Site apex domain (e.g. example.com). */
  domain: string;
  /** ISO country (default "US"). */
  country?: string;
  /** Language code (default "en"). */
  language?: string;
  /** Competitor domains to compare against (config-provided). */
  competitors?: string[];
  /** Seed keywords (from site titles/headings). */
  seedKeywords?: string[];
}

export interface KeywordGapItem {
  keyword: string;
  volume: number | null;
  cpc: number | null;
  competition: number | null;
}

export interface KeywordGapsResponse {
  gaps: KeywordGapItem[];
  summary: string;
}

// --- content-gaps -----------------------------------------------------------

export interface ContentGapsRequest {
  auditId?: string;
  domain: string;
  country?: string;
  language?: string;
  competitors?: string[];
  /** Topics the site already covers (from titles/headings). */
  coveredTopics?: string[];
}

export interface ContentGapItem {
  topic: string;
  volume: number | null;
  reason: string;
}

export interface ContentGapsResponse {
  gaps: ContentGapItem[];
  summary: string;
}

// --- page-claims -------------------------------------------------------------
// LLM claim extraction for content/cross-page-contradictions (LLM rule pack,
// opt-in, billed as `llm_rules_page`). The model only EXTRACTS structured claims
// from a bounded page sample; whether two claims contradict is decided by
// deterministic code in @squirrelscan/rules (never by the model).

export type PageClaimType =
  | "price"
  | "plan"
  | "phone"
  | "hours"
  | "shipping"
  | "returns"
  | "guarantee"
  | "headcount"
  | "founded";

export const PAGE_CLAIM_TYPES: readonly PageClaimType[] = [
  "price",
  "plan",
  "phone",
  "hours",
  "shipping",
  "returns",
  "guarantee",
  "headcount",
  "founded",
];

export interface PageClaim {
  /** Page the claim was read from. */
  url: string;
  type: PageClaimType;
  /** What the claim is about: the plan name, the department, the weekday, the policy. Required. */
  subject: string;
  /**
   * Everything that legitimately changes the value: currency, billing period,
   * region, customer segment. Empty string when the page states none.
   */
  context: string;
  /** The claimed value, as the page states it. */
  value: string;
  /** The sentence or phrase the claim was read from, verbatim from the page. */
  quote: string;
  /** Model confidence in the extraction, 0 to 1. */
  confidence: number;
}

export interface PageClaimsRequest {
  auditId?: string;
  pages: CloudPagePayload[];
}

export interface PageClaimsResponse {
  claims: PageClaim[];
  /** Pages the model actually read (the bounded sample). */
  pagesSampled: number;
}

// --- tech-detect ------------------------------------------------------------
// Deterministic, server-side technology fingerprinting (run-unit feature
// `tech_detect`). The CLI sends a slim sample of crawled pages (home page +
// a few others) carrying response headers, raw HTML, and discovered script
// URLs/content. The server runs the fingerprint engine, persists a per-(org,
// domain) snapshot, and returns the current stack plus the added/removed diff
// vs the org's previous scan of that domain. Report-only — never scores.

/** One page's raw signals for fingerprinting. HTML is capped server-side. */
export interface TechDetectPagePayload {
  url: string;
  /** Lowercased response header name → value (subset relevant to detection). */
  headers?: Record<string, string>;
  /** Raw HTML (caller pre-caps; server re-caps defensively). */
  html: string;
  /** Discovered scripts — URL always, content only for small inline/critical. */
  scripts?: { url: string; content?: string }[];
  /** <meta name> → content. */
  meta?: Record<string, string>;
}

export interface TechDetectRequest {
  auditId?: string;
  /** Optional registered website id (unused for diffing — domain is the key). */
  websiteId?: string;
  /** Site base URL — its apex/host is the per-org snapshot key. */
  url: string;
  /** Sampled pages (first entry SHOULD be the home page). */
  pages: TechDetectPagePayload[];
}

export interface TechDetectResponse {
  /** Current detected stack. */
  technologies: ReportTechnology[];
  /** techIds newly seen since the org's previous scan of this domain. */
  added: string[];
  /** techIds present previously but absent now. */
  removed: string[];
  /** True when this is the first scan recorded globally for this domain. */
  firstScan: boolean;
  /** Scaffold — always empty today (see plans/technology-version-security.md). */
  advisories?: SoftwareAdvisory[];
}

// --- editor-summary ---------------------------------------------------------
// An auto-generated "editor's-style" audit summary (credit-only, any signed-in
// plan), framed like a
// quick exec-email to management: prose narrative + ranked priorities.
// ONE model call per audit from the audit aggregate. Credited,
// report-only / non-scoring. The CLI sends a slim, pre-aggregated digest (never
// the full report) — the server is a thin, untrusted wrapper around the model.

/** One audit-category score line fed to the summary model. */
export interface EditorSummaryCategoryInput {
  /** Category code (e.g. "security"). */
  category: string;
  /** Human label (e.g. "Security"). */
  name: string;
  /** 0–100 category score. */
  score: number;
  failed: number;
  warnings: number;
}

/** One top issue fed to the summary model (already ranked by the CLI). */
export interface EditorSummaryIssueInput {
  ruleId: string;
  title: string;
  category: string;
  /** "error" (fail) or "warning". */
  severity: "error" | "warning";
  /** Rule weight — higher = bigger score impact. */
  weight: number;
  /** Pages/occurrences affected by this rule, when known. */
  occurrences?: number;
}

/**
 * Optional deltas vs the previous audit of the same site. Omit entirely when no
 * prior run is available — the model degrades to a first-run framing.
 */
export interface EditorSummaryDeltaInput {
  previousHealthScore?: number | null;
  previousFailed?: number | null;
  previousWarnings?: number | null;
}

export interface EditorSummaryRequest {
  auditId?: string;
  websiteId?: string;
  /** Site base URL — its apex/host is the idempotency/ref key. */
  url: string;
  /** Overall 0–100 health score (null when unscored). */
  healthScore: number | null;
  totalPages: number;
  passed: number;
  warnings: number;
  failed: number;
  /** Per-category scores (CLI pre-caps to the worst few). */
  categories: EditorSummaryCategoryInput[];
  /** Highest-impact issues, pre-ranked + pre-capped by the CLI. */
  topIssues: EditorSummaryIssueInput[];
  /** Deltas vs the previous audit, when the CLI has a prior run. */
  delta?: EditorSummaryDeltaInput;
  /**
   * Resolved Stage-0 site-metadata profile for framing (site type, identity,
   * audience). Slimmed by the CLI; absent when no metadata was resolved.
   */
  siteProfile?: EditorSummarySiteProfile;
  /**
   * Checks this audit did not run (repo#2729): link checks off, or a crawl
   * that did not follow links. The summary must say so rather than imply the
   * site has no broken links. Absent when every check ran.
   */
  notChecked?: EditorSummaryNotCheckedInput[];
  /**
   * Technologies the audit detected, so action points can name the platform,
   * plugin or setting to change. Capped by the CLI; absent when tech detection
   * found nothing. Older servers ignore it.
   */
  technologies?: EditorSummaryTechnologyInput[];
  /**
   * Every rule id that failed or warned (not just the ranked top issues),
   * capped by the CLI. Older servers ignore it.
   */
  failingRuleIds?: string[];
  /**
   * Check-level evidence as `ruleId|checkName` keys (#3944): the checks that
   * failed or warned, and the security and agent-experience checks that ran and
   * positively found the thing (a pass, or an info note with a positive value such
   * as an llms.txt that is present; a check that did not run is never listed). Lets the summary recommend only what the site
   * lacks. Capped by the client; absent when there is nothing to send. Older
   * servers ignore it.
   */
  checks?: { failing: string[]; confirmed: string[] };
  /**
   * How much of the site this audit covered, so the summary can say plainly
   * when it read only part of it and suggest a deeper audit. Engine counts,
   * never estimated. Absent when the report has no scan scope. Older servers
   * ignore it.
   */
  coverage?: EditorSummaryCoverageInput;
}

/** The audit's coverage facts for the summary (from scanScope, coverage, rateLimited). */
export interface EditorSummaryCoverageInput {
  /** Pages freshly crawled this run (`scanScope.pagesCrawled`). */
  scannedPages: number;
  /** Page cap in effect, when the runner had one. */
  maxPages?: number;
  /** The page cap was the binding constraint. */
  capped: boolean;
  /** The crawl time budget stopped the crawl (`scanScope.stopReason === "time"`). */
  timeStopped: boolean;
  /** The audit's credit budget stopped the crawl (`scanScope.stopReason === "credits"`). Absent reads as false. */
  creditsStopped?: boolean;
  /** Pages the audit knows exist (`coverage.knownPages`), when reported. */
  knownPages?: number;
  /**
   * Pages discovered but never fetched (`rateLimited.unfetched`, else
   * `scanScope.unfetched`), when reported.
   */
  unfetchedPages?: number;
  /**
   * The whole site is one page with in-page sections (`crawl/single-page-site`
   * fired on a complete crawl), so the summary can say so instead of treating
   * one page as a thin audit. Absent otherwise. Older servers ignore it.
   */
  singlePageSite?: true;
  /** How many in-page sections were found. Present with `singlePageSite`. */
  sectionCount?: number;
}

/** One detected technology fed to the summary. */
export interface EditorSummaryTechnologyInput {
  /** Fingerprint id, e.g. "wordpress". */
  id: string;
  /** Display name, e.g. "WordPress". */
  name: string;
  /** Category, e.g. "cms", "cdn", "web-server". */
  category: string;
  version?: string | null;
  /** Detector that matched, e.g. "header:server" or "html:wp-content/". */
  detectedBy?: string;
}

/** One check the audit did not run, for the summary prompt. */
export interface EditorSummaryNotCheckedInput {
  ruleId: string;
  /** Rule display name, e.g. "Broken External Links". */
  title: string;
  /** Skip reason, e.g. "external-links-not-checked". */
  reason: string;
}

/** Slim site-metadata context for the summary prompt (never the full profile). */
export interface EditorSummarySiteProfile {
  siteType?: string | null;
  businessCategory?: string | null;
  audienceScope?: string | null;
  primaryCountry?: string | null;
  entityName?: string | null;
  isYMYL?: boolean;
  isLocalBusiness?: boolean;
}

/**
 * The generated summary. `prose` is 2–3 short exec-email paragraphs; `bigTicket`
 * is the point-form list of highest-impact action items. `verdict` is a single
 * one-line bottom-line. Report-only — NEVER affects the health score.
 */
export interface EditorSummaryResponse {
  /** 2–3 short prose paragraphs (joined by blank lines). */
  prose: string;
  /** Point-form big-ticket items (highest-impact things to act on). */
  bigTicket: string[];
  /** One-line bottom-line verdict. */
  verdict: string;
  /**
   * Ranked next steps, highest impact first, when the server supports them.
   * `bigTicket` is still sent for older clients.
   */
  priorities?: EditorSummaryPriority[];
  /** The fix text per scored category (see `EditorSummary.categories`). */
  categories?: EditorSummaryCategory[];
  /** Top wins (see `EditorSummary.wins`). */
  wins?: EditorSummaryWin[];
  /** Model id that produced this (e.g. "openai/gpt-6-luna"). */
  model: string;
  /** ISO timestamp the summary was generated. */
  generatedAt: string;
  /**
   * Served from the digest content cache (#1012) — no fresh provider call;
   * `generatedAt` is the original generation time. Absent on fresh results.
   */
  cached?: boolean;
}

// --- domain-stats -----------------------------------------------------------
// Credited domain-level SEO stats (#111, credit-only, any signed-in plan): ONE DataForSEO
// whois/overview lookup per domain → backlink SUMMARY totals + organic/paid
// traffic + keyword distribution. Summary stats ONLY (no full backlink crawl).
// Report-only / non-scoring. 30-day per-domain cache → a repeat audit of the
// same domain in-window is a 0-credit cache hit. History snapshots fill the
// dashboard trend graphs (schema shared with GSC #103).

export interface DomainStatsRequest {
  auditId?: string;
  websiteId?: string;
  /** Site base URL — its apex/host is the per-domain snapshot/cache key. */
  url: string;
  /** ISO country for traffic/keyword metrics (default "US"). */
  country?: string;
}

export interface DomainStatsResponse {
  /** Normalized domain the stats are for. */
  domain: string;
  metrics: DomainStatsMetrics;
  /** ISO timestamp the snapshot was captured. */
  capturedAt: string;
  /** Served from the 30-day per-domain cache (no fresh provider call). */
  cached: boolean;
}

/** One point-in-time snapshot for the dashboard trend graphs. */
export interface DomainStatsSnapshot {
  metrics: DomainStatsMetrics;
  /** ISO timestamp the snapshot was captured. */
  capturedAt: string;
}

/**
 * Dashboard read: the latest snapshot + the full history series for a domain.
 * PUBLIC PROJECTION — provenance (org/audit) is never exposed.
 */
export interface DomainStatsHistoryResponse {
  domain: string;
  latest: DomainStatsSnapshot | null;
  history: DomainStatsSnapshot[];
  /** True when the history series was capped (more rows exist). */
  hasMore: boolean;
}

// --- archive-indexing ---------------------------------------------------------
// Archive Indexing (#789, Pro): is the site present in the web archives that
// feed AI training corpora? Two independent lookups per domain — the Wayback
// Machine availability API and the latest Common Crawl CDX index. They are NOT
// subsets of each other: Common Crawl runs its own crawler (CCBot) and the
// Internet Archive ingests CC's crawls, so a Wayback snapshot does not imply
// CC inclusion. Per-domain snapshot cache: negative results re-check after 7
// days, positive after 30. Report via ax/archive-indexing.

export interface ArchiveIndexingRequest {
  auditId?: string;
  /** Site base URL — its apex/host is the per-domain snapshot/cache key. */
  url: string;
}

/** One archive's verdict for the domain. */
export interface ArchivePresence {
  /**
   * At least one capture of the domain exists in this archive. Always `false`
   * when `unknown` is true: read `unknown` first, never treat that `false` as
   * "not indexed".
   */
  indexed: boolean;
  /**
   * The lookup against this archive failed (5xx, timeout), so nothing is known
   * about the domain. Distinct from `indexed: false`, which means the archive
   * answered and holds no capture. Optional so payloads that predate it parse
   * unchanged (absent means the lookup answered).
   */
  unknown?: boolean;
  /** ISO timestamp of the most recent capture found (absent when not indexed). */
  latestCapture?: string;
  /** Human id of the index consulted (e.g. Common Crawl "CC-MAIN-2026-26"). */
  source?: string;
}

export interface ArchiveIndexingResponse {
  /** Normalized domain the lookups ran against. */
  domain: string;
  wayback: ArchivePresence;
  commonCrawl: ArchivePresence;
  /** ISO timestamp the snapshot was captured. */
  capturedAt: string;
  /** Served from the per-domain cache (no fresh archive lookups). */
  cached: boolean;
}

// --- render -----------------------------------------------------------------

export interface RenderRequest {
  urls: string[];
  /** Per-page render timeout. Server clamps to BROWSER_QUEUE bounds. */
  timeoutMs?: number;
  /**
   * Cloud run this render batch belongs to (#1134). Tags the render debit with
   * `metadata.runId` + `ref_id` so per-audit credit accounting can attribute
   * rendered-page spend to the run. Optional + backward-compatible: the CLI's
   * dualAuth render path (which carries no server-side run context) supplies it
   * so its debits stop landing untagged; container runs already carry the run
   * via the internal-auth header, so it's redundant-but-harmless there.
   */
  runId?: string;
  /**
   * Optional client-computed sha256 (64 lowercase hex) of each url's RAW source,
   * keyed by url (render cache, #822). Used ONLY as a fallback when the server's
   * own source probe can't reach the origin (e.g. a Cloudflare bot wall 403s our
   * API-worker egress) — the server probe stays authoritative when it succeeds.
   * Entries for urls not in `urls`, or that aren't 64-hex, are ignored.
   */
  sourceHashes?: Record<string, string>;
}

/**
 * One per-feature debit line for a render batch. #279. Inside an audit run every
 * billed url is an `audit_page` (#2290); `render`/`render_cached` (misses vs
 * cache hits) are standalone renders that belong to no run, or an older server.
 */
export interface RenderChargeLine {
  feature: "render" | "render_cached" | "audit_page";
  units: number;
  credits: number;
}

export interface RenderJobResponse {
  jobId: string;
  status: "queued" | "running" | "done" | "error";
  /** Credits actually debited at submit (render misses + render_cached hits); absent on older servers. */
  charged?: number;
  /** Per-feature debit split so the CLI shows render_cached cache savings as its own line; absent on older servers. #279 */
  chargedBreakdown?: RenderChargeLine[];
}

/**
 * One request a rendered page issued, as the render service saw it. Only the
 * fetch and XHR ones are kept (`resourceType`), already capped by the service.
 */
export interface RenderedRequest {
  url: string;
  /** Upper-case HTTP method, when the service sent one. */
  method?: string;
  /** Browser resource type: `fetch` or `xhr`. */
  resourceType?: string;
}

/** Rendered-page requests retained per page. The endpoint surface caps further. */
export const MAX_RENDERED_REQUESTS_PER_PAGE = 100;

/** Rendered requests by the page's normalized URL, filled during a crawl and read by the audit. */
export type RenderedRequestSink = Map<string, RenderedRequest[]>;

/** One uncaught exception or `console.error` the browser raised while rendering a page (#704). */
export interface RenderRuntimeError {
  message: string;
  /** Script the error came from, when the browser reported one. */
  sourceUrl?: string;
  line?: number;
  column?: number;
}

/** One request that failed while the page ran: `fetch`/XHR, an injected script, a lazy chunk (#704). */
export interface RenderFailedRequest {
  url: string;
  /** Browser resource type (`fetch`, `xhr`, `script`, `stylesheet`, `font`, `image`, ...). */
  resourceType?: string;
  /** HTTP status, or null/absent when the request failed at the network level. */
  status?: number | null;
  /** Network error text (`net::ERR_...`) when there was no status. */
  error?: string | null;
  /** The renderer itself blocked or aborted the request: never reported as a site fault. */
  blockedByRenderer?: boolean;
}

/**
 * One `securitypolicyviolation` event the page's Content-Security-Policy raised while it ran (#425). Field
 * names follow the browser's `SecurityPolicyViolationEvent`. The renderer registers the listener before any
 * page script runs, so blocks during hydration and in the few seconds after `load` are included.
 */
export interface RenderCspViolation {
  /** The directive the browser enforced (`script-src-elem`, `connect-src`, ...). */
  effectiveDirective: string;
  /** The directive as written in the policy that matched, when it differs (`script-src` for `script-src-elem`). */
  violatedDirective?: string;
  /** The blocked URL, or a keyword such as `inline`, `eval`, `data` or `blob`. Site-chosen: clamp before printing. */
  blockedURI: string;
  /** Script that triggered the load, when the browser reported one. */
  sourceFile?: string;
  lineNumber?: number;
  columnNumber?: number;
  /** `enforce` blocked the resource. `report` came from a report-only policy and blocked nothing. */
  disposition?: "enforce" | "report";
}

/** CSP violations retained per page; the rule groups them, so more adds nothing. */
export const MAX_CSP_VIOLATIONS_PER_PAGE = 200;

/** Runtime diagnostics of the crawl's own rendered pages, keyed by the page's normalized URL (#425). In memory only. */
export type RenderRuntimeSink = Map<string, RenderRuntimeDiagnostics>;

/**
 * What the browser saw while the page ran, kept listening after `load` (#704; the renderer side is tracked privately).
 * Absent from renderers that do not record it; reliability/js-errors then reports the coded gap
 * `runtime-not-recorded` for that page, never "clean".
 */
export interface RenderRuntimeDiagnostics {
  pageErrors?: RenderRuntimeError[];
  consoleErrors?: RenderRuntimeError[];
  failedRequests?: RenderFailedRequest[];
  /**
   * CSP violations (#425). Absent when the renderer did not listen for them, which is not "none": an empty
   * array is a page that raised none.
   */
  cspViolations?: RenderCspViolation[];
}

/** One element a layout probe flagged: a selector a coding agent can act on, plus what was measured. */
export interface RenderLayoutProbeElement {
  /** CSS selector path for the element, capped by the producer. */
  selector: string;
  /** Rendered width of the element in CSS px. */
  width?: number;
  /** Pixels of content hidden by clipping (scrollWidth/scrollHeight minus the box), for a clipped element. */
  clippedPx?: number;
}

/** One viewport or style condition the browser measured the page under. */
export interface RenderLayoutProbeResult {
  /** Width of the document's scrollable area under the condition, in CSS px. */
  scrollWidth: number;
  /** Viewport width the condition rendered at, in CSS px. */
  viewportWidth: number;
  /** Elements that overflow the viewport horizontally or clip their text, worst first, capped by the producer. */
  elements: RenderLayoutProbeElement[];
}

/**
 * Layout measurements from the render service's browser, taken in the SAME render as the page's HTML so
 * no second browser pass is paid for (repo#3091). Each key is one WCAG condition and is absent when the
 * producer did not run it.
 */
export interface RenderLayoutProbe {
  /** 1.4.10 Reflow: rendered at a 320 CSS px wide viewport. */
  reflow?: RenderLayoutProbeResult;
  /** 1.4.12 Text Spacing: line-height 1.5, paragraph spacing 2em, letter spacing 0.12em, word spacing 0.16em applied. */
  textSpacing?: RenderLayoutProbeResult;
  /** 1.4.4 Resize Text: text size raised to 200%. */
  textResize?: RenderLayoutProbeResult;
}

export interface RenderResultItem {
  url: string;
  /** WCAG layout probe measured in the same browser render. Absent from services that do not send it (repo#3091). Named `layoutProbe` because `layout` is the mobile-pass payload below. */
  layoutProbe?: RenderLayoutProbe;
  status: number | null;
  html?: string;
  /** Response headers from the browser render (lowercase keys). Absent on failure. */
  headers?: Record<string, string>;
  error?: string | null;
  redirectChain?: { url: string; status: number }[];
  /**
   * The HTML the server sent for the main document, before any script ran (#1769, private half repo#4022).
   * Capped by the render service. Absent from services that do not send it, and then nothing changes: the
   * crawler stores the rendered DOM only. When present the crawler adds the scripts the server sent and client
   * code removed after hydration, so the script rules still see them.
   */
  serverHtml?: string;
  /**
   * Layout measured at a mobile viewport (repo#4218, prerequisite for repo#1381). Present only when the render
   * ran the mobile pass; absent on older results and renders without it, and then nothing changes.
   */
  layout?: RenderLayout;
  /**
   * The XHR and fetch requests the page issued while it rendered. Absent from services that do not send
   * it, and then nothing changes: endpoint discovery stays static.
   */
  requests?: RenderedRequest[];
  /** Runtime errors and failed requests recorded during the render (#704). Absent when not recorded. */
  runtime?: RenderRuntimeDiagnostics;
  /** Browser render cost only, mirrored from crawler-worker. Absent on a render-cache hit (#826). */
  renderTimeMs?: number;
  /** Queue delivery lag + browser-pool acquisition + concurrency-slot wait before rendering started. Absent on a render-cache hit (#826). */
  queueWaitMs?: number;
}

export interface RenderResultResponse {
  jobId: string;
  status: "queued" | "running" | "done" | "error";
  results?: RenderResultItem[];
  /**
   * Per-item early delivery (#992): on a NON-terminal poll (`queued`/`running`),
   * the items for jobs that already reached a per-job-terminal state
   * (completed/cached/failed) so the client can settle those pages' waiters
   * without waiting for the batch's slowest render. Additive + optional: absent
   * on older servers and on terminal responses (which carry everything in
   * `results`). `missing` jobs are NOT surfaced here — early in the poll window a
   * job may simply not be registered yet, so its terminal semantics are decided
   * only by the batch-level aggregation.
   */
  completed?: RenderResultItem[];
  error?: string | null;
}

// --- shared error envelope ------------------------------------------------

/** Typed error envelope from `/v1/services/*` (#214); `required` rides on 402s. */
export interface CloudServiceError {
  error: {
    code: string;
    message: string;
    required?: number;
  };
}

// --- runtime-perf ---------------------------------------------------------------
// Runtime performance signal from the cloud runner's browser (repo#4681). Cloud audits
// only: the browser render that fills it runs on squirrelscan's infrastructure, so the
// numbers describe that runner, never a visitor's device. The CLI never fetches it; the
// rules read the envelope from the collected signals and skip when it is absent.
// Read by perf/unused-javascript and perf/long-tasks.

/** One script's JavaScript coverage on one sampled page. */
export interface RuntimePerfScript {
  url: string;
  /** Bytes the script transferred as measured by coverage (its full text length). */
  totalBytes: number;
  /** Bytes of the script never executed during the measured load. */
  unusedBytes: number;
  /** The script is served from a different registrable domain than the audited site. */
  thirdParty: boolean;
}

/** Main-thread long-task measurement for one sampled page. */
export interface RuntimePerfLongTasks {
  /** Tasks over 50 ms between first contentful paint and the end of the measured load. */
  count: number;
  longestMs: number;
  /** Total blocking time: the sum of each long task's time past 50 ms. */
  tbtMs: number;
}

/** What the runner measured on one sampled page. */
export interface RuntimePerfPage {
  url: string;
  scripts: RuntimePerfScript[];
  longTasks: RuntimePerfLongTasks | null;
}

/** The runtime-perf envelope's `data`: only the pages the runner sampled. */
export interface RuntimePerfResult {
  pages: RuntimePerfPage[];
  /** Pages the audit crawled in total, so the rules can say how few were sampled. */
  totalPages?: number;
  capturedAt: string;
}
