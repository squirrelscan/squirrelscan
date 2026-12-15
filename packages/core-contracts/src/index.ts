// Re-export all storage types (CrawlStorage, PageRecord, etc.)
export * from "./storage";
export * from "./refused-fetch";
export * from "./waf-block";
// `[[ignore]]` waivers (#1262): what a waiver leaves in a check and a report.
export * from "./ignore";
export * from "./rule-outcome";
export * from "./rule-categories";
// Start URL redirects (#1281): chain, outcome and exit-code contract.
export * from "./seed-redirect";
export * from "./seed-verification";
export * from "./finding-coverage";

// Cache-stats aggregation helper (#108).
export * from "./cache-stats";

// "JavaScript shipped" report block (squirrelscan/repo#3397).
export * from "./javascript-shipped";

// Plans, credits, and service limits.
export * from "./plans";
export * from "./brand-color";
export * from "./credits";
// #2184: the one shape every surface reads a website's recurring audits from.
export * from "./schedule";
export * from "./limits";
export * from "./clamp";
export * from "./control-chars";
export * from "./untrusted-keys";

// Org-scoped API keys — token format, env→prefix map, scopes (shared by
// API mint/parse, dashboard display, CLI precedence).
export * from "./api-keys";

// Cloud-service request/response contracts.
export * from "./services";
export * from "./render-layout";

// Site-metadata cloud-service contracts (enums + SiteMetadata profile).
export * from "./site-metadata";

// Threat-intel contracts (#117) — feeds, lookups, signatures, ctx.intel handle.
export * from "./threat-intel";

// #1185: unsampled publish resolution signal (type + hash).
export * from "./resolution";

// #1822: failure classification for a zero-page audit (codes, reason text,
// next steps) — shared by the crawler, the engine, the renderers and the cloud.
export * from "./failure-reason";

// #2061: the structured entity map — site-wide JSON-LD graph of one audit.
export * from "./entity-map";

// #701 / repo#4172: the published per-page listing of an audit.
export * from "./page-map";

// pub#837: per-source link detail on check items and how every surface phrases it.
export * from "./item-sources";
// #2095: the entity MCP tool contract. Types only here, because `./entity-mcp`
// re-exports two entity-map schemas that `export *` above already provides and
// a star would collide. The CONSTANTS — names, descriptions, field specs,
// limits — are the half a second server actually needs, and both servers import
// them from the `@squirrelscan/core-contracts/entity-mcp` subpath.
export type {
  EntityMcpToolName,
  EntityMcpProblem,
  EntityMcpGraphFormat,
  EntityMcpFieldSpec,
  EntityMcpTruncation,
  EntityMcpListRow,
  EntityMcpListResult,
  EntityMcpEdge,
  EntityMcpEntityResult,
  EntityMcpGraphResult,
  EntityMcpCompareResult,
  EntityMcpFinding,
  EntityMcpFindingsResult,
} from "./entity-mcp";

import type { AuditLevel, ResolvedAuditSettings } from "./audit-levels";
// Import storage types needed locally by interfaces in this file
import type { CacheFreshness } from "./cache-stats";
import type { EntityMap } from "./entity-map";
import type { AuditStatusReasonCode } from "./failure-reason";
import type { FindingCoverage, RequestedPages } from "./finding-coverage";
import type { IgnoreSummary } from "./ignore";
import type { JavascriptShipped } from "./javascript-shipped";
import type { ReportCapTier } from "./limits";
import type { PageMap } from "./page-map";
import type { RefusedFetch } from "./refused-fetch";
import type { CompactResolutionSignal, ResolutionSignal } from "./resolution";
import type { DisplayCategory } from "./rule-categories";
import type { SeedRedirectHop, SeedRedirectRecord } from "./seed-redirect";
import type { SeedVerification } from "./seed-verification";
import type { SiteMetadata } from "./site-metadata";
import type {
  AgentAccessProbe,
  CacheHitReason,
  CacheStats,
  CheckProvenance,
  CrawlStats,
  HreflangAlternate,
  RslLicenseDoc,
  SecurityHeaders,
  WellKnownProbe,
} from "./storage";
import type { UndecodableFetch } from "./storage";
import type {
  SeedTwinFallback,
  WafBlockedSummary,
  WafSuspectSummary,
} from "./waf-block";

import { SKIP_REASON_CLASSES } from "./rule-outcome";

export interface CheckItem {
  id: string;
  label?: string;
  snippet?: string;
  /**
   * Where the element sits in the page, as a selector path (`html > body > form#f > select#s`), for a rule that
   * reports a DOM element (#1440). It lets an `[[ignore]]` entry with `selectors` waive that element. The rule
   * runner removes it before the report, so it never appears in an output.
   */
  selector?: string;
  sourcePages?: string[];
  /**
   * Pages the item was found on, when a published report keeps fewer of them
   * in `sourcePages` (repo#2656). Absent when `sourcePages` lists them all. A
   * floor when the item came out of an earlier fold, which keeps at most
   * `PUBLISH_LIMITS.maxSourcePagesPerItem` source pages and records no total.
   */
  pageCount?: number;
  /**
   * How the item sits on each page in `sourcePages` (pub#837): link rules say how many of the
   * page's links point at the item and in which sections. One entry per page. A page
   * `sourcePages` lists without an entry has nothing more to say, and an entry for a page it no
   * longer lists (a publish cap clipped it) is dropped by {@link alignItemSources}.
   */
  sources?: CheckItemSource[];
  /**
   * How many pages the item sits on, by the part of the page it sits in there (pub#846):
   * `{ footer: 49, content: 2 }`. A page counts once in each section the item has on it, and
   * pages with no known section are not counted. Unlike `sourcePages` it counts every page, so a
   * report can say "in the site footer, on 49 of 53 pages" from a capped list. A page-scope rule
   * sets 1 per section on its own page; the report and the fold add them up across pages.
   */
  regions?: LinkSectionCounts;
  meta?: Record<string, unknown>;
}

/** One source page of a {@link CheckItem}, and how the item sits on it (pub#837). */
export interface CheckItemSource {
  page: string;
  /** Links on the page that point at the item; absent when the producer did not count them. */
  links?: number;
  /** Where on the page the item sits; absent when no part of it had a known section. */
  sections?: LinkSectionCounts;
}

export type CheckStatus = "pass" | "warn" | "fail" | "info" | "skipped";

/**
 * THE site-identity function for component evidence. The rule that scopes a
 * component family to a site calls this once and RECORDS the result on the
 * occurrence (`siteOrigin`); every later consumer reads that field instead of
 * re-deriving one. An earlier revision derived the rule's scope from the
 * fetched URL and the report's from the source URL, which disagreed on a
 * cross-origin redirect — recording it makes that drift unrepresentable.
 *
 * A URL that will not parse cannot safely be shared across pages, so it becomes
 * its own scope rather than collapsing every unparseable page into one.
 */
export function componentSiteOrigin(pageUrl: string): string {
  try {
    return new URL(pageUrl).origin;
  } catch {
    return `invalid:${pageUrl}`;
  }
}

/**
 * Additive, DOM-observed evidence for a finding in a reusable page region.
 *
 * These keys identify an observed DOM shape, not a source-code component. The
 * values are deliberately hashes where crawler content could be sensitive.
 */
/**
 * One ancestor of a faulty element, described so the report stage can decide
 * whether that subtree is a component shared across pages.
 */
/**
 * A short, human-recognisable description of a component's root, so a reader
 * sees `in the "Install squirrel" block` rather than `div:1 > a:1`.
 *
 * This is site content in evidence, so it is deliberately three short fields
 * and nothing else, each sanitised and bounded. Field names match what the
 * renderers read, in their preference order: heading, then ariaLabel, then id.
 */
export interface RootHint {
  tag: string;
  /** Omitted when it looks generated: digits-only or hash-like. */
  id?: string;
  ariaLabel?: string;
  /** Nearest heading inside the root, else the closest preceding one. */
  heading?: string;
}

export interface SubtreeCandidate {
  /** Ancestors above the faulty element; the parent is 1. */
  level: number;
  /** Tags plus stable attributes, no text and no per-page attribute values. */
  skeletonSignature: string;
  /** The faulty element's path relative to THIS ancestor, so the same slot in
   * the same block matches across pages regardless of where the block sits. */
  locatorFromRoot: string;
  /** This ancestor's share of the region's text, 0..1 to 2dp. A candidate that
   * is most of the region is the page's own content, not a shared block. */
  textShareOfRegion: number;
  /** What this ancestor looks like to a person. Absent when nothing is legible. */
  rootHint?: RootHint;
}

export interface ComponentOccurrence {
  version: 1;
  pageUrl: string;
  /**
   * The site this observation is scoped to, from {@link componentSiteOrigin} on
   * the FETCHED url — a page that redirects off-origin belongs to where it
   * landed, while `pageUrl` above preserves where it was reached from. Recorded
   * rather than re-derived so no consumer can scope a component differently
   * from the rule that produced it.
   */
  siteOrigin: string;
  /** This describes the supplied DOM only; it does not claim a fresh fetch. */
  provenance: { source: "page-dom"; rendered: boolean };
  /** Report consumers must keep false/unknown evidence page-scoped. */
  groupable: boolean;
  confidence: "observed" | "uncertain";
  /**
   * Why an occurrence is `uncertain`, so a degraded observation is never a
   * silent one. Absent exactly when `confidence` is "observed".
   */
  uncertainReason?:
    | "no-region"
    | "content-nested"
    | "region-main"
    | "structure-truncated";
  region: {
    role: "footer" | "header" | "navigation" | "main" | "unknown";
    nestedIn: "article" | "main" | "none" | "unknown";
    structuralSignature: string;
  };
  family: { key: string; structuralSignature: string };
  variant: { key: string; structuralSignature: string; contentHash: string };
  element: { locator: string; structuralSignature: string };
  /**
   * Ancestor ladder for cross-page promotion, emitted only when
   * `uncertainReason` is "region-main". Rules see one page at a time and cannot
   * know whether a subtree repeats, so they record what each ancestor LOOKS
   * like and the report stage decides. Additive: the occurrence it rides on is
   * still emitted uncertain and ungroupable, and a reader may ignore this.
   */
  subtreeCandidates?: SubtreeCandidate[];
  defect: {
    kind: "stale-copyright" | "link-text-empty" | "link-text-generic";
    values: Record<string, string | number>;
    valueHashes: Record<string, string>;
  };
}

/**
 * One observation of a shared SITE RESOURCE on one page.
 *
 * The non-DOM sibling of {@link ComponentOccurrence}. A source map is not an
 * element: it has no region, no locator and no structural signature, so
 * borrowing that shape would mean inventing five fields a reader could not act
 * on and would push a URL through DOM-shaped grouping that asks the wrong
 * question. What a shared resource has instead is an IDENTITY (`key`) and the
 * set of pages that reference it, which is exactly what the report stage needs
 * to say "one build ships this, on N pages".
 *
 * Rules see one page at a time and so cannot know a resource is shared; they
 * record what they saw and the report stage, which sees every page, decides.
 * Emitted UNCAPPED, unlike `items` — a cap would turn affected-page membership
 * into an unlabelled guess, the same reason `componentOccurrences` is uncapped.
 */
export interface SiteResourceOccurrence {
  /**
   * What kind of shared resource this is. A consumer that does not know a kind
   * renders nothing for it rather than narrating it with borrowed confidence.
   */
  kind: "source-map";
  /** The resource's identity: for a source map, its absolute URL. */
  key: string;
  /** The page this observation was made on. */
  pageUrl: string;
  /**
   * Where on the page it was referenced from — a script `src`, `HTTP header`,
   * `inline style`. Carried so a reader can find the reference, never grouped
   * on: the same map reached through two references is still one repair.
   */
  source: string;
  /**
   * Site identity, from {@link componentSiteOrigin}. Two origins in one crawl
   * are two builds, and merging them would claim a fix that one of them does
   * not have.
   */
  siteOrigin: string;
}

export interface CheckResult {
  name: string;
  status: CheckStatus;
  message: string;
  pageUrl?: string;
  items?: CheckItem[];
  details?: Record<string, unknown>;
  pages?: string[];
  value?: string | number | null;
  expected?: string | number | null;
  skipReason?: string;
  /** How this check gathered evidence and whether its subject could be judged. */
  observation?: {
    mode: "static" | "crawl" | "browser" | "field";
    applicability: "applicable" | "not-applicable" | "unknown";
    uncertainty?: string;
  };
  /**
   * Complete, additive element evidence for component-aware report grouping.
   * It never replaces items, pages, or the original rule detection.
   */
  componentOccurrences?: ComponentOccurrence[];
  /**
   * Complete, additive evidence of the shared site RESOURCES behind a finding,
   * for report-stage site-level grouping. Like {@link componentOccurrences} it
   * never replaces items, pages, or the original rule detection: a rule emitting
   * this keeps its per-page checks byte-identical.
   */
  siteResourceOccurrences?: SiteResourceOccurrence[];
  /**
   * The honest counterpart of {@link siteResourceOccurrences}, with exactly the
   * meaning {@link componentEvidence} has for element evidence: a reader that
   * finds neither field knows the check never produced resource evidence, and a
   * reader that finds this one knows how much was dropped and why.
   *
   * It matters more here than it looks. The report stage groups resources by
   * PAGE SET, so silently losing some occurrences does not merely shrink the
   * evidence — it changes the answer, splitting one site-wide unit into a
   * narrower one that names fewer pages. Without this marker that wrong answer
   * is indistinguishable from a correct one.
   */
  siteResourceEvidence?: {
    state: "omitted";
    reason: "payload-limit" | "page-sample-limit" | "sibling-row";
    occurrenceCount: number;
  };
  /**
   * Evidence this check HAD but that a bounded surface could not carry. It is
   * the honest counterpart of {@link componentOccurrences}: a reader that finds
   * neither field knows the check never produced evidence, and a reader that
   * finds this one knows exactly how much was dropped and where.
   *
   * - `payload-limit`  — the finding payload would have exceeded
   *   `REPORT_LIMITS.maxFindingPayload`, so the evidence was left out of it.
   * - `page-sample-limit` — the aggregate's bounded `pages[]` sample does not
   *   contain these occurrences' pages, so unfolding cannot place them on a row
   *   without inventing per-page findings that the fold never recorded.
   * - `sibling-row` — one item row of this check owns the evidence; this row
   *   deliberately does not repeat it. Seeing only this reason after a rebuild
   *   means the owning row was lost in transit.
   */
  componentEvidence?: {
    state: "omitted";
    reason: "payload-limit" | "page-sample-limit" | "sibling-row";
    occurrenceCount: number;
  };
  /**
   * Smart audits (#110): provenance for findings carried across audits.
   * `carried` = re-injected from the per-page store for a page not re-crawled
   * this run; absent / `fresh` = evaluated this run. `lastSeenAt` = epoch ms of
   * the last run that observed it. Only set when `smart_audits` is enabled.
   *
   * `unrendered` (#1652) = the page has NEVER been rendered by any audit of this
   * site, so no earlier run observed the finding. It is not carry-over and never
   * carries a `lastSeenAt` — labelling it `carried` claims a prior audit that may
   * not exist (on a first run, none does).
   */
  provenance?: CheckProvenance;
  lastSeenAt?: number;
}

/**
 * `skipReason` of a check the rules runner skipped because the audited host is
 * a local or private-network address (pub#629) and the rule declares
 * `skipOnPrivateTarget`: the transport and delivery rules (HTTPS, HSTS,
 * caching, compression, HTTP/2) that judge a production edge a dev server is
 * not. A "does not apply" verdict, not an evaluation gap, so it is never
 * scored. Also the skip's `details.foldKey`, so a fold keeps it apart from the
 * rule's other skips.
 */
export const PRIVATE_TARGET_SKIP_REASON = "private-target";

/**
 * `skipReason` of `links/broken-external-links` (and `links/dead-links`) when
 * external link checking did not run for the audit (repo#2729): `--offline`,
 * `external_links.enabled = false`, or a website or run that switched it off.
 * An evaluation gap, not a pass: the external links on the pages were never
 * requested, so "no broken external links" would be a claim nothing tested.
 */
export const EXTERNAL_LINKS_NOT_CHECKED_SKIP_REASON =
  "external-links-not-checked";

/**
 * `skipReason` of a site-scope rule in a targeted run (#1777: `--target-url`, `targetUrls`). The run fetched
 * only the listed URLs, so a rule that judges the whole site (inbound links, sitemap coverage, discovery
 * probes) has nothing to judge. An evaluation gap, not a pass: never scored, never a finding.
 */
export const TARGETED_RUN_SKIP_REASON = "targeted-run";

/** `skipReason` of a live-probe rule under `squirrel analyze`, which runs offline over stored data (#1269). */
export const ANALYZE_OFFLINE_SKIP_REASON = "analyze-offline";

/**
 * `skipReason` of a probing rule that needs a higher `--probe` level than the run has (#1932): it sent no
 * request, so the report lists it as not checked and says which level turns it on.
 */
export const PROBE_LEVEL_TOO_LOW_SKIP_REASON = "probe-level-too-low";

/**
 * `skipReason` of a probing rule that stopped before it had probed everything (#1932): the site throttled it
 * (HTTP 429) or answered with a bot challenge, the shared probe budget ran out, or every request failed. The
 * paths it never reached may be exposed, so no finding is not a clean result.
 */
export const PROBE_INCOMPLETE_SKIP_REASON = "probe-incomplete";

/**
 * The `error` a link row carries when its host was CONFIRMED not to resolve (#1740): a definitive "no such
 * host" answer (NXDOMAIN, or no address records) that held on a second lookup. It is a verdict, stored like a
 * status (so it survives the cache and the database with no new column), and `links/broken-external-links`
 * reads it as confirmed broken. A resolver that failed to answer (a timeout, SERVFAIL) is never this: that
 * link is unverifiable. The same wording the cloud link checker already reports for a dead domain.
 */
export const EXTERNAL_LINK_HOST_UNRESOLVED_ERROR = "domain does not exist";

/**
 * The `error` for a link whose host sits under a name that can never resolve (#1740): a suffix RFC 6761 reserves
 * (`.invalid`, `.test`, `.example`). A verdict without a lookup, in the cloud link checker's wording for an
 * invalid link, and a confirmed broken link for every visitor.
 */
export const EXTERNAL_LINK_INVALID_SUFFIX_ERROR =
  "invalid link: no such domain suffix";

/**
 * `skipReason` of `links/broken-links` when the crawl did not follow links
 * (the Quick level, or a sitemap-scoped crawl) and some internal link targets
 * were never fetched (repo#2729). Their status is unknown, so the rule cannot
 * say they are not broken. An evaluation gap, not a pass.
 */
export const LINK_TARGETS_NOT_FETCHED_SKIP_REASON = "link-targets-not-fetched";

/**
 * `skipReason` of an E-E-A-T presence rule (`eeat/about-page`, `eeat/privacy-policy`) whose candidate path was
 * not requested because `[crawler] exclude` (or `include`) refuses it (#2445). The page may exist, so the
 * rule does not say it is missing.
 */
export const EXCLUDED_BY_CONFIG_SKIP_REASON = "excluded-by-config";

/**
 * `skipReason` of an E-E-A-T presence rule whose configured path was not requested because the crawl was
 * stopped (a `--max-duration` or a manual stop) before the post-crawl request (#2445).
 */
export const CRAWL_STOPPED_SKIP_REASON = "crawl-stopped";

/** `skipReason` of a rule that needs response headers the page record does not carry (repo#4641). */
export const HEADERS_NOT_RECORDED_SKIP_REASON = "headers-not-recorded";

/**
 * `skipReason` of `reliability/js-errors` when the cloud render recorded no runtime data (page errors,
 * console errors, failed requests) for some or all of the pages it should have judged (#704). Nothing
 * was seen on those pages, so no error there is not a clean result: an evaluation gap, not a pass.
 */
export const RUNTIME_NOT_RECORDED_SKIP_REASON = "runtime-not-recorded";

/**
 * `details` keys `links/broken-links` sets on every row it emits (pub#794): how
 * many distinct internal link targets the pages link, how many nothing fetched,
 * how many the internal link check answered, how many answered a refusal
 * (401/403, a bot-wall challenge) or a throttle (429; pub#1679: counted neither
 * as broken nor as unfetched, and nothing is known of the page), and why the
 * unfetched ones were left out. They describe what the audit covered, not any
 * one broken link.
 */
export const LINK_COVERAGE_DETAIL_KEYS = [
  "linkTargets",
  "unfetchedTargets",
  "probedTargets",
  "refusedTargets",
  "rateLimitedTargets",
  "notFetched",
] as const;

/**
 * `error` the internal link check records on a target whose 4xx/5xx it set
 * aside because the site also answers status-only (HEAD) requests with errors
 * on a page it serves (repo#2729). `links/broken-links` counts such a target
 * as not trusted rather than unanswered (pub#726).
 */
export const LINK_PROBE_HEAD_UNRELIABLE_ERROR = "head unreliable";

/**
 * `skipReason` of `links/broken-external-links` for the external links an audit
 * found but did not check because they were over its per-audit limit
 * (`externalLinkCheckCap`, repo#2729). The most-linked ones are checked first.
 */
export const EXTERNAL_LINKS_OVER_CAP_SKIP_REASON = "external-links-over-cap";

/**
 * `skipReason` of `links/broken-external-links` for the external links an audit
 * selected to check but did not get answers for before the check's time budget
 * ran out (repo#2613). Set by a caller that gives the check a budget (the cloud).
 */
export const EXTERNAL_LINKS_OUT_OF_TIME_SKIP_REASON =
  "external-links-out-of-time";

/**
 * `skipReason` of the inbound-link rules (`links/orphan-pages`,
 * `links/weak-internal-links`, `links/no-contextual-inbound`) when the crawl
 * stopped at its page cap with URLs still queued (#1044, #1128): an uncrawled
 * page may hold the link that clears the finding, so the counts prove nothing.
 * Prose rather than an id: published reports already carry this exact text
 * (#1144).
 */
export const CRAWL_CAPPED_SKIP_REASON =
  "Crawl capped before the frontier was exhausted";

/**
 * `skipReason` of `crawl/server-errors` when the crawl gave up on some pages (a timeout, a refused
 * connection, a body it could not decode: `CrawlStats.pagesFailed`) and none of the pages it did
 * fetch answered 5xx (repo#2036). A page it failed to fetch may still answer 5xx, so the clean
 * verdict is not given and a stored finding for that page carries.
 */
export const PAGES_NOT_FETCHED_SKIP_REASON = "pages-not-fetched";

/**
 * `skipReason` of `ax/markdown-response`'s `markdown-negotiation-error` check when the strict
 * `Accept: text/markdown` request of the homepage got no answer the rule can judge (repo#1322): it
 * was refused or throttled (401/403/429, a bot wall), timed out, cut by the probe budget, or got a
 * 5xx while the lenient request got no answer either. A 5xx there is the defect the check looks for,
 * so no answer is not a clean verdict: a stored finding of the check stays open.
 */
export const STRICT_PROBE_UNANSWERED_SKIP_REASON = "strict-probe-unanswered";

/**
 * A cloud-backed check whose service had not answered when the cloud prefetch
 * hit its time budget (repo#2129). The prefetch keeps every result that did
 * return; the rest read this, so the rule is "not checked", never passed and
 * never silently missing. Prose rather than an id because cloud rules persist
 * their skip as the operator-facing sentence (`humanizeCloudSkip`).
 */
export const CLOUD_PREFETCH_OUT_OF_TIME_SKIP_REASON =
  "Cloud analysis not checked: the cloud prefetch ran out of its time budget before this result came back.";

/**
 * `skipReason` of `security/tls-certificate` when no TLS handshake was made or
 * none completed (#1259): a proxy is set in the environment (a direct socket
 * would go around it), `--offline` held the audit to the audited host, the
 * address was refused, the host did not resolve or answer. An evaluation gap,
 * not a pass: no certificate was read, so "no certificate problem" would be a
 * claim nothing tested.
 */
export const TLS_CERTIFICATE_NOT_CHECKED_SKIP_REASON =
  "tls-certificate-not-checked";

/**
 * `skipReason` of a `domain-trust/*` rule when its DNS or DNS-over-HTTPS lookup gave no answer: the
 * resolver timed out or failed, the audit may not contact other hosts (`--offline`, external link
 * checking off), or `squirrel analyze` made no live request. An evaluation gap, not a pass and never a
 * finding: a record that could not be looked up says nothing about whether it exists.
 */
export const DNS_NOT_CHECKED_SKIP_REASON = "dns-not-checked";

/**
 * `skipReason` of a rule whose discovery probe gave no verdict (#1794), so a consumer that resolves findings by
 * absence keeps them open: the file may exist. One per cause, from `ax/discovery-probe-state`:
 * - `discovery-probe-not-approved`: the path is not in `[crawler] discovery_probe_paths`, so it was never requested.
 * - `discovery-probe-not-sent`: no request went out (probes off, no enabled reader, or the time budget ran out first).
 * - `discovery-probe-refused`: the site refused or throttled the request (a bot wall, HTTP 429, a status that
 *   does not say whether the file exists).
 * - `discovery-probe-no-answer`: the request went out and nothing answered (a timeout or a refused connection).
 * - `discovery-probe-redirect-not-followed`: the request was redirected off its approved path.
 * A probe that got an answer, a 404 included, is a verdict and is never one of these.
 */
export const DISCOVERY_PROBE_NOT_APPROVED_SKIP_REASON =
  "discovery-probe-not-approved";
export const DISCOVERY_PROBE_NOT_SENT_SKIP_REASON = "discovery-probe-not-sent";
export const DISCOVERY_PROBE_REFUSED_SKIP_REASON = "discovery-probe-refused";
export const DISCOVERY_PROBE_NO_ANSWER_SKIP_REASON =
  "discovery-probe-no-answer";
export const DISCOVERY_PROBE_REDIRECT_NOT_FOLLOWED_SKIP_REASON =
  "discovery-probe-redirect-not-followed";
export const DISCOVERY_PROBE_SKIP_REASONS = [
  DISCOVERY_PROBE_NOT_APPROVED_SKIP_REASON,
  DISCOVERY_PROBE_NOT_SENT_SKIP_REASON,
  DISCOVERY_PROBE_REFUSED_SKIP_REASON,
  DISCOVERY_PROBE_NO_ANSWER_SKIP_REASON,
  DISCOVERY_PROBE_REDIRECT_NOT_FOLLOWED_SKIP_REASON,
] as const;
export type DiscoveryProbeSkipReason =
  (typeof DISCOVERY_PROBE_SKIP_REASONS)[number];

/** Whether `reason` is one of {@link DISCOVERY_PROBE_SKIP_REASONS}. */
export function isDiscoveryProbeSkipReason(
  reason: string | undefined
): reason is DiscoveryProbeSkipReason {
  return (
    reason !== undefined &&
    (DISCOVERY_PROBE_SKIP_REASONS as readonly string[]).includes(reason)
  );
}

/**
 * Skip reasons that mean "this check did not run for the audit", which every
 * report renders as a visible "Not checked" line instead of leaving the rule
 * looking clean (repo#2729), and which never resolve an open finding.
 */
export const NOT_CHECKED_SKIP_REASONS: ReadonlySet<string> = new Set(
  Object.keys(SKIP_REASON_CLASSES).filter(
    (reason) => SKIP_REASON_CLASSES[reason]!.notChecked
  )
);

import type { WcagCriterion, WcagLevel } from "./wcag";

export type RuleScope = "page" | "site";
export type RuleSeverity = "error" | "warning" | "info";

export interface RuleMetaLite {
  id: string;
  name: string;
  description: string;
  solution?: string;
  category: string;
  /** Optional sub-group within a category (e.g. blocking → "ad" | "privacy"). */
  subcategory?: string;
  /** WCAG success criteria (repo#3093); absent on rules outside a11y and on legacy reports. */
  wcag?: WcagCriterion[];
  scope: RuleScope;
  severity: RuleSeverity;
  weight: number;
  /**
   * Whether a finding is about one page or something shared across pages (repo#1885). Absent on
   * reports that predate it, and on rules that do not declare it: an absent value collapses like "resource" (grouping.ts), so only an explicit "page" is guarded.
   */
  findingScope?: "page" | "resource";
}

export interface ReportRuleResult {
  meta: RuleMetaLite;
  checks: CheckResult[];
}

/**
 * Legacy category-code aliases. Reports stored before a category rename keep
 * the old code; normalize before display/grouping. `adblock` → `blocking`,
 * `ai` → `ax` (AI Analysis folded into Agent Experience).
 *
 * CANONICAL definition. Mirrored (intentionally, to keep those packages
 * dep-light) in packages/rules/src/categories.ts,
 * packages/report/src/categories.ts, and packages/utils/src/rule-pattern.ts
 * (the alias-aware matcher) — update all four together when adding an alias
 * (guarded by apps/cli/tests/rules/category-alias-consistency.test.ts).
 * (Dedup into a single source is a tracked follow-up.)
 */
// A Map: a category code can arrive from user config, so `constructor` or `__proto__` must miss.
const CATEGORY_ALIASES: ReadonlyMap<string, string> = new Map([
  ["adblock", "blocking"],
  ["ai", "ax"],
]);

/** Map a (possibly legacy) category code to its current canonical code. */
export function normalizeCategoryCode(code: string): string {
  return CATEGORY_ALIASES.get(code) ?? code;
}

/**
 * Derive a blocking subcategory for legacy reports whose rule meta predates the
 * `subcategory` field. Keyed on the stable blocking rule IDs.
 *
 * New blocking rules MUST set `meta.subcategory` directly — this backfill only
 * covers reports stored before that field existed, so a new `adblock/*` rule
 * not listed here would render without a sub-group for those old reports.
 */
export function deriveBlockingSubcategory(ruleId: string): string | undefined {
  if (ruleId === "adblock/privacy-blocked") return "privacy";
  if (
    ruleId === "adblock/blocked-links" ||
    ruleId === "adblock/element-hiding"
  ) {
    return "ad";
  }
  return undefined;
}

/** Rule category codes — kept in sync with packages/rules/src/categories.ts */
export type RuleCategory =
  | "crawl"
  | "core"
  | "security"
  | "integrity"
  | "links"
  | "content"
  | "schema"
  | "images"
  | "perf"
  | "social"
  | "a11y"
  | "mobile"
  | "url"
  | "i18n"
  | "eeat"
  | "legal"
  | "local"
  | "video"
  | "analytics"
  | "ax"
  | "blocking"
  | "gaps"
  | "reliability"
  | "domain-trust"
  | "other";

/**
 * Top-level rule groups (#626): a coarse layer above the 24 categories. Every
 * category maps to exactly one group. Kept in sync with the `group` field on
 * CATEGORIES in packages/rules/src/categories.ts (canonical) and its dep-free
 * mirror packages/report/src/categories.ts.
 */
export type RuleGroup = "seo" | "performance" | "security" | "ai";

export interface CategoryScore {
  /**
   * A display category (rule categories v2: `DisplayCategory`) on a score with `taxonomy: 2`; a
   * legacy category code on a score stored before v2.
   */
  category: RuleCategory | DisplayCategory;
  name: string;
  score: number;
  passed: number;
  warnings: number;
  failed: number;
  total: number;
}

/**
 * Per-group aggregate score (#626) — the same shape as {@link CategoryScore},
 * summed over the categories in the group. `score` uses the same pass-ratio +
 * curve treatment as a category (no site-level penalties, which apply to
 * `overall` only).
 */
export interface GroupScore {
  group: RuleGroup;
  name: string;
  score: number;
  passed: number;
  warnings: number;
  failed: number;
  total: number;
}

/**
 * A display category that does not apply to this site (Commerce on a blog): unscored and excluded
 * from the overall score, but its findings stay visible. Counts are over its rules' checks.
 */
export interface NotApplicableCategory {
  category: DisplayCategory;
  name: string;
  reason: string;
  passed: number;
  warnings: number;
  failed: number;
  total: number;
}

export interface HealthScore {
  /**
   * 2: `categories` are display categories (rule categories v2). Absent on a score stored before v2,
   * whose `categories` are legacy category codes: renderers re-score such a report by rule id.
   */
  taxonomy?: 2;
  /** null when no real audit happened (0 pages / down / blocked) — N/A, not 0 (#586). */
  overall: number | null;
  categories: CategoryScore[];
  /**
   * Per-group aggregates (#626), coarser than `categories`. Optional for
   * back-compat: reports stored before #626 lack it (renderers read `?? []`).
   * `calculateHealthScore` always populates it.
   */
  groups?: GroupScore[];
  /** Display categories that do not apply to this site (unscored, not in the overall score). */
  notApplicable?: NotApplicableCategory[];
  errorCount: number;
  warningCount: number;
  passedCount: number;
  debug?: {
    base: number;
    curved: number;
    penalties: number;
    issuePenalty?: number;
    issueDensity?: number;
    /** (#2256) Issue-density units from shared-component findings, before the cap. Absent when none. */
    sharedComponentUnits?: number;
    /** (#2256) Of `issueDensity` (percent points), the part the shared-component findings account for after the cap. */
    issueDensityShared?: number;
  };
}

/**
 * Whether a real audit actually happened. `failed`/`blocked` mean there was
 * effectively no auditable content (site down/DNS-fail/0 pages, or every page
 * was blocked by a 403/bot-wall) — renderers show this state instead of a
 * meaningless grade. `partial` = a real audit, but some pages were blocked or
 * carried-forward. Absent ⇒ treat as `completed` (back-compat for older reports).
 */
export type AuditStatus = "completed" | "failed" | "blocked" | "partial";

/**
 * Collapse an {@link AuditStatus} onto the coarse lifecycle status used by the
 * stored audit record / DO (which has no `blocked`/`partial`): `failed` and
 * `blocked` → `"failed"`; everything else → `"completed"`. So a blocked/down
 * audit surfaces a failure badge in the dashboard audit list, not a 0%/F
 * "completed" row (#489).
 */
export function auditStatusToLifecycle(
  status: AuditStatus | null | undefined
): "completed" | "failed" {
  return isAuditFailed(status) ? "failed" : "completed";
}

/**
 * Whether the audit did not really happen: the site was down, walled or had no auditable page, so
 * `failed` or `blocked` (#1662). `partial` is not failed: a real audit ran and covered less than
 * the whole site. An absent status is `completed`, so it is not failed either. This is the one
 * definition behind every "failed or blocked" check, so a report rebuilt by `squirrel report` and
 * the live run cannot read the same status differently.
 */
export function isAuditFailed(status: AuditStatus | null | undefined): boolean {
  return status === "failed" || status === "blocked";
}

/**
 * Whether the health score must read N/A for this status. The same statuses as {@link isAuditFailed}
 * today (a `partial` audit keeps the score of the pages it graded, #1829); it is a separate name so
 * a status that fails but keeps a score, or the reverse, changes one place.
 */
export function isScoreless(status: AuditStatus | null | undefined): boolean {
  return isAuditFailed(status);
}

/**
 * Why a URL with no stored page is listed (#1396). Always one of these codes, never text from the crawl: `skipped` is the
 * fallback for a skip the crawl recorded without a known reason, `request-failed` for a failure no other code names, and
 * `http-<status>` for an HTTP error status.
 */
export const UNSTORED_PAGE_REASONS = [
  "robots-disallowed",
  "excluded",
  "not-included",
  "other-site",
  "url-too-long",
  "skipped",
  "rate-limited",
  "off-site-redirect",
  "blocked",
  "timeout",
  "connection-refused",
  "connection-reset",
  "dns",
  "tls",
  "too-many-redirects",
  "unreadable-body",
  "request-failed",
] as const;
export type UnstoredPageReason =
  | (typeof UNSTORED_PAGE_REASONS)[number]
  | `http-${number}`;

/** A URL the crawl requested but could not store a page for (#1396), listed by `--include-pages`. */
/** A URL that redirected, in the `--include-pages` JSON `redirects` list (#1762). */
export interface RedirectRow {
  url: string;
  finalUrl: string;
  /** The status the URL itself answered with: its first hop's 3xx. */
  status: number;
  /** Redirect responses before the landing page. */
  hops: number;
}

export interface UnstoredPage {
  /** As the crawl recorded it, cut at 2,048 characters. */
  url: string;
  /** `skipped`: the crawl chose not to request it (excluded, other site, robots.txt). `error`: the request failed. */
  outcome: "error" | "skipped";
  reason: UnstoredPageReason;
}

/** Why a requested resume started a new crawl instead (#1658). */
export type ResumeRefusalReason =
  | "no-prior-crawl"
  | "refresh-requested"
  | "reclaimed"
  | "crawl-finished"
  | "crawl-failed"
  | "config-changed"
  | "lease-held"
  | "lease-unavailable";

export interface ResumeOutcome {
  requested: true;
  resumed: boolean;
  reason?: ResumeRefusalReason;
  message?: string;
}

/**
 * What the publish phase of an audit did (#1657). `failed` carries the structured error code as its
 * reason (never the server's message) and whether publishing was asked for (`explicit`, `--publish`)
 * or was the automatic side effect of a signed-in audit.
 */
export type PublishOutcome =
  | { status: "skipped"; reason: string }
  | { status: "published"; id: string }
  | { status: "failed"; reason: string; explicit: boolean };

/** The facts a CI gate or an agent reads off a finished audit (#1657). */
export interface AuditOutcome {
  /** The exit code the command ends with. */
  exit_code: number;
  /** The report's status. */
  status: AuditStatus;
  publish: {
    status: "skipped" | "published" | "failed";
    /** Why publishing was skipped, or the error code of a failed publish. */
    reason?: string;
  };
}

/**
 * Set on a report rebuilt from the store when some of its page bodies are gone from the local content
 * store (#1667). Absent when all are there. The findings in the report do not depend on the bodies.
 */
export interface StoreIntegrityEvicted {
  status: "evicted";
  /** Stored page bodies no longer in the content store. */
  evicted: number;
  /** Page bodies the audit stored. */
  stored: number;
}

/** How the crawl fetched pages: plain HTTP, HTTP first with a render for client-rendered shells, or a render for every page. */
export type ReportRenderMode = "http" | "auto" | "all";

/**
 * What cloud rendering did on this audit (#1664), so a user paying for it, or an agent reading the
 * report, can tell rendered pages from plain-HTTP ones and see why rendering stopped.
 */
export interface ReportRender {
  /** Cloud browser rendering was asked for (a flag, the config or the level), whether or not it ran. */
  requested: boolean;
  /** What the crawl did: see {@link ReportRenderMode}. `http` when nothing was rendered or rendering was unavailable. */
  mode: ReportRenderMode;
  /**
   * Why rendering fell back to plain HTTP when it was asked for and did not carry the crawl: the
   * cloud was unreachable or signed out, the balance ran out, the run ended, or the render service
   * kept failing. Absent when rendering was not asked for, or ran to the end.
   */
  fallbackReason?: string;
  /** Pages this audit fetched through a browser render. */
  pagesRendered: number;
  /** Pages this audit fetched over plain HTTP, including those a fallback served. */
  pagesFetchedPlain: number;
}

/**
 * Marks a report whose rules were narrowed with `--rule-include` / `--rule-exclude` (repo#1082) or
 * `--wcag-level` / `[rules] wcag_level` (repo#3093). The score covers `includedCategories` only, so the
 * report must not read as the site's full state. Absent on an unfiltered run.
 */
export interface PartialAudit {
  /** Resolved `--rule-include` patterns. */
  include: string[];
  /** Resolved `--rule-exclude` patterns. */
  exclude: string[];
  /** Categories that could run under the filter (canonical codes). */
  includedCategories: string[];
  /**
   * The WCAG level the run's accessibility rules were narrowed to (repo#3093): only rules mapped to a
   * criterion at or below it ran. Absent when no level was set.
   */
  wcagLevel?: WcagLevel;
}

export interface AuditReport {
  crawlId?: string;
  /**
   * What `--resume` came to, present only when the run was asked to resume (#1658). `resumed` is false
   * when a new crawl started instead, with the `reason` code and the `message` printed on stderr.
   */
  resume?: ResumeOutcome;
  baseUrl: string;
  /** The deep page the user asked for when the audit scope is the whole site. */
  requestedUrl?: string;
  /**
   * URLs the crawl requested but stored no page for, with why (#1396). Filled only for `--include-pages`; at most
   * `JSON_REPORT_PAGES.maxEntries`, with `unstoredPagesTotal` the real count.
   */
  unstoredPages?: UnstoredPage[];
  unstoredPagesTotal?: number;
  /**
   * URLs the crawl recorded as redirects, not pages (#1762), for `--include-pages`: they are not in `pages`, and a
   * consumer that read `finalUrl` from a page row finds it here. At most `JSON_REPORT_PAGES.maxEntries`, with
   * `redirectsTotal` the real count.
   */
  redirects?: RedirectRow[];
  redirectsTotal?: number;
  /**
   * Where the seed URL's redirects resolved to, when that is a DIFFERENT site
   * from `baseUrl` — i.e. the redirect left the seed's registrable domain and
   * was refused rather than adopted. `baseUrl` always stays the site the user
   * asked for; this records the redirect so it is still visible in the output.
   * Absent when the seed did not redirect off-site.
   */
  finalUrl?: string;
  /**
   * The start URL as the user gave it, when it redirected and the redirect was
   * followed (#1281): `baseUrl` is then the destination's origin. Absent when
   * the start URL did not redirect, or only within the one site. Pairs with
   * `redirectChain`.
   */
  originalUrl?: string;
  /** Every redirecting response between `originalUrl` and the audited URL, in order. */
  redirectChain?: SeedRedirectHop[];
  /**
   * What the config's `[[ignore]]` waivers removed from this audit (#1262). Absent
   * when the config has no waivers. Present (with zeros) when it has some, so a
   * report always says whether anything was waived.
   */
  ignored?: IgnoreSummary;
  timestamp: string;
  totalPages: number;
  passed: number;
  warnings: number;
  failed: number;
  /**
   * Audit validity (see {@link AuditStatus}). Set only when NOT `completed`;
   * absent ⇒ `completed`. Renderers suppress the grade ring for `failed`/`blocked`.
   */
  status?: AuditStatus;
  /** Exit code, audit status and publish result, stamped before the report is written (#1657). */
  outcome?: AuditOutcome;
  /** Page bodies evicted from the local content store since this audit ran (#1667); absent when none were. */
  storeIntegrity?: StoreIntegrityEvicted;
  /**
   * What cloud rendering did on this audit (#1664). Set by `squirrel audit` and restored by `squirrel report`
   * (repo#3094): exactly, from the block saved with the crawl; approximately, without `fallbackReason`, for an
   * audit stored before it was saved.
   */
  render?: ReportRender;
  /** Short human reason shown when `status` is failed/blocked (e.g. "No pages were crawled"). */
  statusReason?: string;
  /**
   * Coverage the crawl lost to rate limiting (#1829). Present only when a host
   * throttled the run; absent means nothing was rate limited.
   *
   * A machine-readable companion to `statusReason` rather than a duplicate of
   * it: a multi-site operator's first question about a report is "are these
   * numbers trustworthy?", and answering it by string-matching a prose reason
   * would break the moment the wording changed. Renderers print the count, and
   * `blocked` reports carry it to choose rate-limit copy over bot-wall copy —
   * which point at opposite remedies.
   */
  rateLimited?: {
    /** Pages the crawl could not verify because the host was throttling. */
    pages: number;
    /** Host(s) that throttled the crawl. */
    hosts: string[];
    /**
     * URLs the crawl discovered but never fetched: the ones it gave up on
     * because the host kept refusing, plus the ones still queued when it
     * stopped. Disjoint from the pages the report grades, so `coverage` can add
     * it to `auditedPages` to size the known site. Optional: reports built
     * before it omit it.
     */
    unfetched?: number;
  };
  /**
   * What the `--max-duration` time limit cut (#1271). Present only when the run hit the
   * limit and something was left undone; with it `status` is `partial` and
   * `statusReasonCode` is `max_duration` (unless the run was already failed or blocked).
   */
  maxDuration?: MaxDurationCut;
  /**
   * Present when the crawl-phase backstop (`--crawl-timeout`, #1639) stopped the crawl;
   * with it `status` is `partial` and `statusReasonCode` is `crawl_timeout` (unless the
   * run was already failed or blocked). `linkGraphComplete` is false.
   */
  crawlPhase?: CrawlPhaseCut;
  /**
   * Machine-readable class of the failure behind `statusReason` (#1822), so the
   * email template, the dashboard, the MCP tools and Sentry can branch on the
   * cause instead of substring-matching prose. Set alongside `statusReason`;
   * absent on reports stored before #1822, where
   * `classifyAuditFailureReasonText` recovers the class from the text.
   */
  statusReasonCode?: AuditStatusReasonCode;
  /**
   * Root fetches (robots.txt, sitemaps, llms.txt, the Markdown probe) the site
   * refused with a 401/403/429 or a bot-challenge 503. A refusal is a coverage
   * failure, not evidence the resource is absent, so the rules report these as
   * not checked and the renderers list them. Absent when nothing was refused.
   */
  refusedFetches?: RefusedFetch[];
  /**
   * Pages whose body could not be decoded (the server declared a
   * `content-encoding` its bytes do not honour), by URL and encoding, capped at
   * `MAX_UNDECODABLE_FETCHES` (repo#2557). The audit never saw them, so the
   * run is `partial`. Absent when none failed.
   */
  undecodableFetches?: UndecodableFetch[];
  /**
   * Pages a WAF or bot manager answered with a challenge or block page
   * (#1253). A blocked `seed` is why a `blocked` run failed
   * (`statusReason` names it); `pages` are the others, left out of rule
   * evaluation and never scored. Absent when no page was blocked.
   */
  wafBlocked?: WafBlockedSummary;
  /** The audit ran on the www/apex twin of a challenged seed host (#2257). Absent otherwise. */
  seedTwin?: SeedTwinFallback;
  /**
   * Pages that look like a provider's refusal but carry none of its block markers
   * (#1258). They were audited like any other page, so the findings on them may
   * describe the provider's page, not the site's. Absent when none was seen.
   */
  wafSuspect?: WafSuspectSummary;
  healthScore?: HealthScore;
  ruleResults: Record<string, ReportRuleResult>;
  /**
   * Detected technology stack — a REPORT-ONLY section, surfaced separately from
   * issues at the top of the report. It NEVER contributes to `healthScore`
   * (scoring is computed solely from ruleResults/categories). Present only when
   * the credited cloud tech-detect ran (logged-in users); absent otherwise.
   */
  technologies?: ReportTechnologies;
  /**
   * Resolved addresses, GeoIP country and connect latency of the audited host (#10). Report-only: never
   * contributes to `healthScore`. Absent when the host did not resolve.
   */
  host?: ReportHost;
  /**
   * Page structure (#2307): where the audited pages' links sit (header, footer, navigation,
   * sidebar, content, ...) and what type the page classifier says each page is. Like
   * `technologies`, REPORT-ONLY: it NEVER contributes to `healthScore`. Absent when no audited
   * page carries a link section or a classification, which is every crawl stored before the
   * page classifier existed.
   */
  structure?: ReportStructure;
  /**
   * Crawled pages counted with their canonical page instead of as pages of their own (#858):
   * query-string variants (`/contact?subject=Billing`) whose `rel=canonical` is another crawled
   * page of the same path. `totalPages`, `pages` and every affected-page count are canonical
   * groups; each variant still has its own checks, so tallies and the score are unchanged.
   * Absent when there were none.
   */
  canonicalVariants?: number;
  /** The folded variants and the page each is counted with (first 100), so no variant URL is lost (#858). */
  canonicalVariantPages?: Array<{ page: string; canonical: string }>;
  /**
   * (#1350) `false` when `canonicalVariantPages` was clipped: a producer that lists the crawl's variants
   * without folding them sends the list even when it is empty, and a server treats a list that is not
   * `false` here as the whole truth about the crawled pages. Absent otherwise.
   */
  canonicalVariantsComplete?: boolean;
  /**
   * Resolved site-metadata "profile" (site type, business category, country,
   * audience, identity, contacts, socials, domain age). Like `technologies`,
   * it is a REPORT-ONLY section that NEVER contributes to `healthScore`.
   * Present only when the credited Stage-0 cloud metadata call ran (or a fresh
   * cache hit); absent for anonymous/offline runs.
   */
  siteMetadata?: SiteMetadata;
  /**
   * Structured entity map (#2061) — the site-wide JSON-LD graph. Like
   * `technologies` / `siteMetadata`, REPORT-ONLY: it NEVER contributes to
   * `healthScore` and no rule reads it.
   *
   * Built on EVERY audit (#2091) — there is no flag. Absent only on a report
   * produced before the feature, or when the build itself failed.
   *
   * The publish capper (`capReportForPublish`, repo#2667) projects it to
   * `ENTITY_MAP_PUBLISH_LIMITS`, or drops it to fit the body, so a pathological
   * site cannot push the body over its budget. The project store keeps the
   * uncapped graph.
   *
   * NOTE for the cloud side: the API's publish schema must accept this field.
   * A strict schema rejects the whole body on an unknown key, and every publish
   * now carries this one.
   */
  entityMap?: EntityMap;
  /**
   * Per-page listing (#701, repo#4172): one row per crawled page, failed pages included,
   * capped at `PAGE_MAP_PUBLISH_LIMITS.maxRows` with `truncated: true`. REPORT-ONLY: never
   * contributes to `healthScore`. Carried by the CLI publish and the cloud worker; the API
   * validates it and serves it at `GET /v1/reports/:id/pages`.
   */
  pageMap?: PageMap;
  /**
   * Auto-generated "editor's-style" audit summary — prose narrative + point-form
   * big-ticket items, framed like a quick exec-email to management. Like
   * `technologies` / `siteMetadata`, a REPORT-ONLY section surfaced at the TOP of
   * the report that NEVER contributes to `healthScore`. Present only when the
   * credited cloud editor-summary call ran (any logged-in plan);
   * absent for anonymous/offline runs.
   */
  editorSummary?: EditorSummary;
  /**
   * Domain-level SEO stats (#111): backlink summary totals + organic/paid traffic
   * + keyword distribution from the credited cloud domain-stats call
   * (one DataForSEO whois/overview lookup). Like `technologies` / `siteMetadata`,
   * a REPORT-ONLY section that NEVER contributes to `healthScore`. Present for
   * any logged-in plan (or a fresh 30-day cache hit); absent otherwise.
   */
  domainStats?: DomainStats;
  /**
   * Smart audits (#110): present only when the `smart_audits` flag is on. The
   * health score + ruleResults cover the UNION of all known non-removed pages;
   * `auditedPages` of `knownPages` were freshly re-crawled this run, the rest
   * carried forward. Surfaced as a coverage line so a partial re-audit reads as
   * "audited N of M known pages" rather than silently dropping issues.
   */
  coverage?: {
    auditedPages: number;
    knownPages: number;
    /**
     * Findings inherited from an EARLIER audit of this site. 0 on a first run —
     * there is no earlier audit to inherit from (#1652).
     */
    carriedFindings: number;
    /**
     * (#1652) Findings on pages NO audit has ever rendered — known (sitemap,
     * aggregate page lists) but outside every run's page budget. Split out of
     * `carriedFindings` so "carried" keeps meaning "a previous audit saw this".
     * Optional: reports published before #1652 omit it.
     */
    unrenderedFindings?: number;
    /**
     * (#1031) Pages this run crawled that still carry findings from an earlier run (the rule gave
     * no verdict there). Omitted when none.
     */
    pagesWithStaleCarry?: number;
    /**
     * (#1031, #1350) Pages that carry a finding from an earlier run and are not in this run's crawl,
     * counted as the report counts pages (a query-string variant with its canonical page is one). Only
     * when the producer of the merge asked for it; omitted when zero.
     */
    carriedPagesOutsideCrawl?: number;
    /**
     * (#1759) What became of the known pages with open findings: re-verified (live, gone,
     * redirected) and left carried (skipped by the page budget, no longer linked). Only when
     * the run could say.
     */
    seedVerification?: SeedVerification;
    /** The page set the caller asked this run to check, and how much of it was re-observed (#2079). */
    requested?: RequestedPages;
    /** Per rule check: pages held with an open finding vs pages re-checked and carried (#2079). */
    findings?: FindingCoverage;
  };
  /**
   * Scan scope disclosure (#1180): where the audit ran and how much of the site
   * it crawled, so a score always reads with its basis ("crawled 100 of 505
   * known pages, capped at 100"). `capped` = the page limit was the binding
   * constraint, driving the "run a full scan for a full-site score" hint.
   * REPORT-ONLY — never feeds `healthScore`. Absent on pre-#1180 reports.
   */
  scanScope?: ScanScope;
  /** Set when the run was narrowed by `--rule-include`/`--rule-exclude` (repo#1082). REPORT-ONLY. */
  partialAudit?: PartialAudit;
  /**
   * JavaScript shipped (squirrelscan/repo#3397): the script bytes the audit
   * measured, the framework runtime carrying them and the heaviest pages.
   * REPORT-ONLY. Absent when no script was measured, and on older reports.
   */
  javascript?: JavascriptShipped;
  /**
   * Rule-result cache disclosure (#1990): how much of this audit's rules phase was
   * REPLAYED from a previous audit rather than evaluated now.
   *
   * An agent reading a report has to be able to tell a replay from a fresh
   * evaluation — the findings are identical by construction, so nothing else in
   * the report distinguishes them (#1981). LOCAL ONLY: the publish capper strips it,
   * because it describes how this machine produced the report and not the site.
   * REPORT-ONLY — never feeds `healthScore`.
   */
  /** First-party scripts the script rules evaluated (#1280). LOCAL ONLY, stripped on publish. */
  scriptsEvaluated?: number;
  rulesCache?: {
    /** Pages that skipped parse + page rules and replayed stored verdicts. */
    pagesReplayed: number;
    /** Pages whose rules ran this audit. */
    pagesEvaluated: number;
    /**
     * Present when the cache was available but deliberately not used, e.g.
     * `refresh-requested` for `--refresh` or `threat-intel-enabled`. Absent when
     * the cache was in use, whether or not anything actually hit.
     */
    disabledReason?: string;
  };
  /**
   * Smart audits CLOUD (#195): compact per-page HTTP status for THIS run, used
   * by the server-side finding merge at publish. `pages[]` is dropped on publish
   * (renderers use `ruleResults`), so this is the only signal the API has to tell
   * a page that 404/410'd this run (→ stale its carried findings) from an
   * un-crawled page (→ carry findings forward). Populated by the CLI publish path
   * only; absent → the server derives crawled pages from `ruleResults` check
   * `pageUrl`s and skips removed-page detection (carry-only). Capped to the
   * publish page limit. Like other publish-transport context it NEVER feeds
   * `healthScore` directly — it only shapes the cross-audit merge.
   */
  pageStatuses?: Array<{ url: string; status: number }>;
  /**
   * Smart audits CLOUD (#1185): compact UNSAMPLED per-run resolution signal —
   * crawled-URL list + per-rule-check failing-page hash sets — attached by the
   * publish producers BEFORE #1167 sampling clips `pages[]`, so the server
   * merge can resolve findings on pages crawled clean this run even when they
   * were clipped out of every check's published sample. Absent for older
   * CLIs/containers and local runs → the merge behaves exactly as pre-#1185.
   * Transport-only: NEVER rendered, NEVER feeds `healthScore` directly.
   *
   * Sent by CLIs and containers released before #2658, which replaced it with
   * {@link AuditReport.resolutionSignalCompact}; the API accepts either.
   */
  resolutionSignal?: ResolutionSignal;
  /**
   * (#2658) The same signal in a fixed byte budget: crawled URLs deflated,
   * failing pages as indexes into them (see CompactResolutionSignal). What the
   * publish producers send now; transport-only like `resolutionSignal`.
   */
  resolutionSignalCompact?: CompactResolutionSignal;
  /**
   * This run's evaluated-check counts per rule and check name (repo#2656),
   * counted BEFORE the publish capper sampled `ruleResults` and dropped the
   * per-page pass rows. Present on capped published reports only. See
   * {@link CheckTallies}. Read by the server rescore in place of the dropped
   * rows (repo#2657), and by the "fixed on all pages checked this run" note for
   * the passes the rows no longer list. Never rendered as data.
   */
  checkTallies?: CheckTallies;
  /**
   * The distinct pages a rule fails or warns on this run (replays left out, as
   * in `checkTallies`), counted BEFORE the publish capper sampled `ruleResults`
   * (repo#2935), for each rule whose issue classes reach pages its largest
   * class does not. A reader adding up a rule's sampled classes can only take
   * the largest as a floor; this is the exact union. Present on capped
   * published reports only, and only for the rules that need it.
   */
  rulePageCounts?: Record<string, number>;
  /**
   * Every target each link rule reported broken, and every one it could not
   * verify, as hash sets (repo#2861), keyed by rule id: built by the publish
   * capper from the full rows, BEFORE it sampled them, and kept whole at every
   * tier. A broken link alert reads them to tell a link that broke since the
   * previous audit from one that was already broken, which a sampled list
   * cannot. Present on capped published reports only, for the rules in
   * {@link LINK_TARGET_SET_RULES} that ran. Never rendered as data.
   */
  linkTargetSets?: Record<string, LinkTargetSets>;
  /**
   * Set when the report is a capped published summary (repo#2656): every issue
   * class carries a sample plus its true counts, and the full per-page detail
   * lives elsewhere. Absent on local reports and on reports published before
   * the cap.
   */
  detail?: PublishedReportDetail;
  /**
   * Aggregate crawl-cache stats for this audit — hit rate, bytes saved, and a
   * hits-by-reason breakdown across pages AND sub-resources (#108). Derived from
   * the crawl + sub-resource cache results via `buildCacheStats`. Present only
   * for incremental re-audits with cache reuse; absent on a first/cold run.
   * REPORT-ONLY context — NEVER contributes to `healthScore`.
   */
  cacheStats?: CacheStats;
  /**
   * Fresh-fetch note (#2032, schema 1.26): the crawl sent `Cache-Control: no-cache`, which pages still looked
   * cached, and whether the caller asked for the fresh-render statement. Absent on ordinary audits.
   * REPORT-ONLY, never scored.
   */
  cacheFreshness?: CacheFreshness;
  /**
   * Resolved, absolute URL of the website's full-page screenshot in R2/assets
   * (`getScreenshotUrl(websiteId)`), injected into the rendered public HTML at
   * publish time so the report shows the screenshot ALONGSIDE the category
   * reports. A REPORT-ONLY field that NEVER contributes to `healthScore`.
   * Optional and backward-compatible: absent for local/offline/logged-out runs
   * and for reports published before this field existed — renderers show
   * nothing then. The image may 404 (screenshot capture is async/best-effort)
   * so the renderer hides it on load error.
   */
  screenshotUrl?: string;
  /**
   * Homepage <title>/<meta description> carried through publish (full `pages[]`
   * is dropped) so the API can seed the website record AND the report header can
   * show the site's real title/description. Set by the CLI publish path; absent
   * for local/offline runs. REPORT-ONLY — never feeds `healthScore`.
   */
  homepage?: { title: string | null; description: string | null };
  /**
   * Version of the generator (`squirrel` CLI) that produced this report, shown
   * in the report footer. Optional + backward-compatible: absent for reports
   * generated before this field existed.
   */
  generatorVersion?: string;
  /**
   * Cloud-/Pro-gated rules that did NOT run this audit (free/offline runs skip
   * the credited cloud services). Surfaced at the bottom of the report as a
   * "locked" upsell. REPORT-ONLY. Empty/absent → no upsell shown (e.g. a Pro run
   * that exercised every cloud check). Computed by the CLI publish path.
   */
  lockedRules?: LockedRule[];
  /**
   * Account tier that generated this report (#368). Drives the locked-rules
   * messaging: signed-in ("free"/"paid") runs never show the "get a free
   * account" upsell. REPORT-ONLY. Absent → treated as "anonymous" (the legacy
   * free-account upsell), keeping old reports rendering as before.
   */
  cloudPlan?: CloudPlanTier;
  /**
   * Resolved cloud fetch mode for this run (#368). "http" = the user opted out of
   * cloud rendering (--http / [cloud] rendering = "http"), so locked cloud checks
   * are a deliberate choice — never framed as "temporarily unavailable". REPORT-ONLY.
   */
  cloudMode?: CloudRenderMode;
  /**
   * Coverage mode this audit ran with (#747). CLI quick coverage skips ALL
   * cloud enrichment by design, so the renderer frames locked cloud rules as a
   * coverage choice ("re-run with -C surface/full") — never a cloud outage.
   * Stamped by the CLI publish path only; absent for cloud-triggered runs
   * (cloud enrichment runs there regardless of coverage) and pre-#747 reports,
   * which keep the legacy messaging. REPORT-ONLY.
   */
  coverageMode?: CoverageMode;
  /**
   * The audit level this run used, with the settings it resolved to: the level
   * name (or `custom`), the level it started from, which settings were changed
   * from it, and every setting's value. A snapshot, so a report still says what
   * ran after the level's definition changes. Absent on reports from writers
   * that do not stamp it yet, and on reports written before audit levels.
   * REPORT-ONLY.
   */
  auditLevel?: ResolvedAuditSettings;
  /**
   * Render-block recovery summary (#512/#490): pages whose browser/cloud render
   * was blocked (403/WAF) and were recovered via a non-browser fallback fetch.
   * Surfaced as an informational note. REPORT-ONLY — never feeds `healthScore`.
   * Absent when nothing was recovered.
   */
  fetchFallbacks?: { recovered: number };
  /**
   * The crawl ran with the honest `SquirrelScan/...` User-Agent because the site reset
   * browser-like clients (pub#2140). Informational, REPORT-ONLY. Absent otherwise.
   */
  userAgentFallback?: { userAgent: string };
}

/**
 * One (rule, check name)'s evaluated checks in THIS run, counted before the
 * publish capper sampled them (repo#2656). The capped report keeps a 10-page
 * sample per issue class and no per-page pass rows, so a reader that needs the
 * real numbers (the server rescore, repo#2657) reads them here instead of
 * counting rows.
 *
 * The fields are the scorer's own (`IssueTally` in audit-engine scoring.ts),
 * computed by the same function over the unfolded checks, so summing a rule's
 * check names gives exactly the fresh tally the server's union rescore folds for
 * it from an uncapped report:
 *  - `passed` / `warnings` / `failed`: check counts. Warns of a severity-"info"
 *    rule are advisory and already excluded, as the scorer excludes them.
 *  - `warnUnits` / `failUnits`: the item-aware density units (#683).
 *  - `skipped`: checks that did not evaluate (not scored; for display).
 *
 * Only FRESH checks are counted: a carried or unrendered check is a replay of
 * an earlier audit, which the server re-derives from its own store. Checks on a
 * page that returned 404/410 this run are left out too, as the server's rescore
 * leaves them out (repo#2657). Zero fields are omitted, so a clean class is
 * `{ "passed": 49 }`. Bounded by rules × check names, never by pages.
 */
export interface CheckTally {
  passed?: number;
  warnings?: number;
  failed?: number;
  warnUnits?: number;
  failUnits?: number;
  /** (#2256) The part of `warnUnits` / `failUnits` from shared-component findings. A subset, not extra. */
  sharedWarnUnits?: number;
  sharedFailUnits?: number;
  skipped?: number;
  /**
   * Of the `skipped` checks, the ones that are a gap rather than a "does not
   * apply" (`classifyRuleOutcome` of `coverage_gap`, `timed_out` or `errored`),
   * counted by skip reason (#1775). Present only when a gap exists, so a reader
   * of a capped report sees one even when no gap row survived the cap. A
   * `skipped` with no `gaps` entry is not a gap.
   */
  gaps?: Record<string, number>;
}

/** `ruleId` → `checkName` → {@link CheckTally}. */
export type CheckTallies = Record<string, Record<string, CheckTally>>;

/**
 * A set of link targets as hashes (repo#2861): `linkTargetHash` from
 * `@squirrelscan/utils/link-target-set`, 8 bytes each, sorted, base64url.
 */
export interface LinkTargetSet {
  hashes: string;
  /** Distinct targets the rows listed; more than `hashes` holds when not complete. */
  count: number;
  /** `hashes` holds every target the rule found: none left out by the rule or the cap. */
  complete: boolean;
}

/** One link rule's targets: the ones it reported broken, and the ones it could not verify. */
export interface LinkTargetSets {
  broken: LinkTargetSet;
  unverified: LinkTargetSet;
}

/**
 * The link rules a report carries target sets for, and which of their checks
 * list the broken targets and which the ones they could not verify (walled
 * off, rate limited, refused, not requested).
 */
export const LINK_TARGET_SET_RULES: Readonly<
  Record<
    string,
    { broken: string; sitewide: string; unverified: readonly string[] }
  >
> = {
  "links/broken-links": {
    broken: "broken-links",
    // A broken link in header, navigation or footer chrome of most pages is its own check (#1772).
    sitewide: "broken-links-sitewide",
    unverified: ["refused-links", "rate-limited-links"],
  },
  "links/broken-external-links": {
    broken: "broken-external-links",
    sitewide: "broken-external-links-sitewide",
    // Every check below lists links whose status is not settled: a 5xx or timeout that may be transient
    // (possibly-broken), a first failure still being confirmed (awaiting-confirmation), walled, throttled,
    // refused or never requested. Pinned to the rule's emitted names by rules/tests/link-target-set-rules-3022.test.ts.
    unverified: [
      "possibly-broken-external-links",
      "awaiting-confirmation-external-links",
      "waf-blocked-external-links",
      "rate-limited-external-links",
      "refused-external-links",
      "not-requested-external-links",
    ],
  },
};

/**
 * The stamp on a capped published report (repo#2656). It tells a viewer that
 * every list in `ruleResults` is a sample, what the sample kept, and where the
 * rest lives, so it can say "N more" and point there instead of presenting the
 * sample as the whole.
 */
export interface PublishedReportDetail {
  capped: true;
  /**
   * How far the byte fitter had to go: 0 = every class kept the full sample;
   * 1 = filled breadth first, some classes kept a smaller sample or counts only
   * (`classesReduced`); 2 = the same with the display sections at their minimum
   * and the entity map dropped; 3 = counts rows admitted by byte budget, some
   * classes left out (`classesDropped`).
   */
  tier: number;
  /** The full sample: the most any issue class kept. */
  caps: ReportCapTier & { classesPerRule: number };
  /**
   * Issue classes kept at less than the full sample (a smaller sample, or
   * counts only). Their true totals are in their `details` either way. Absent
   * when every kept class has the full sample.
   */
  classesReduced?: number;
  /**
   * UTF-8 bytes the whole body would have been with every class at the full
   * sample: the "before" of a reduced body, whose own size is the "after".
   * Set only when `tier` is past 0 (repo#2669 reports the pair).
   */
  fullSampleBytes?: number;
  /**
   * Where the full per-page detail is: `local` = the project database on the
   * machine that ran the audit (`squirrel report --format json`); `findings` =
   * the cloud findings store. Absent when the producer did not say.
   */
  fullDetail?: "local" | "findings";
  /** Set when the fitter dropped the entity map to fit the budget. */
  entityMapDropped?: true;
  /**
   * Set when the report had an entity map that could not be projected to its
   * publish bound, so it was left out. Never set together with a map.
   */
  entityMapFailed?: true;
  /** Set when the fitter dropped the page map to fit the budget. */
  pageMapDropped?: true;
  /** Set when the report had a page map that could not be projected to its publish bound. */
  pageMapFailed?: true;
  /**
   * Issue classes left out entirely by the last-resort byte admission. Their
   * counts survive in `checkTallies`. Absent when every class fit.
   */
  classesDropped?: number;
}

/** What the crawl-phase backstop cut from a run (#1639). */
export interface CrawlPhaseCut {
  /** The crawl-phase budget that fired, in seconds. */
  seconds: number;
  /** Pages the crawl had collected when it stopped. */
  pagesCollected: number;
  /** Page cap in effect, when there was one. */
  pageBudget?: number;
  /** Discovered pages never fetched. */
  unfetchedPages: number;
  /** Always false: site-wide link and sitemap conclusions rest on an incomplete graph. */
  linkGraphComplete: false;
}

/** What a `--max-duration` time limit cut from a run (#1271). */
export interface MaxDurationCut {
  /** The budget, in seconds. */
  seconds: number;
  /** Pages discovered and queued but never fetched. */
  unfetchedPages: number;
  /** Pages fetched whose rules never ran. */
  pagesNotEvaluated: number;
  /** Pages over the size a budgeted run parses (5 MiB), stored but not evaluated (#1332). Absent when none. */
  pagesTooLarge?: number;
  /** The first 20 of them, by URL. */
  tooLargePages?: string[];
  /** The rules phase was cut: site-wide checks are missing from the report. */
  siteChecksCut: boolean;
  /** The resource (CSS, image, script) checks ran out of time: some size and script findings may be incomplete. Absent when not cut. */
  resourceChecksCut?: boolean;
  /** Probes before the page rules that hit their own deadline and were skipped, e.g. `soft-404-confirmation` (#1327). Absent when none. */
  probesSkipped?: string[];
}

export interface ScanScopeDiscovered {
  /** Distinct in-scope URLs known to the crawl, fetched or not. `sitemap + links`. */
  total: number;
  /** Of `total`, URLs the sitemap contributed. */
  sitemap: number;
  /** Of `total`, URLs found only by following links (or the start URL, or carried over). */
  links: number;
}

export interface ScanScopePageType {
  /** The crawler's URL-based page type, e.g. `product`, `article`, `home`, or `unknown`. */
  type: string;
  /** Pages of this type the crawl knows of: audited plus discovered (links, sitemap) and not fetched. */
  discovered: number;
  /** Pages of this type that were fetched and audited. */
  audited: number;
}

/** Why a URL named by `targetUrls` was not audited (#1777). */
export interface TargetedRunUnaudited {
  url: string;
  /**
   * Why: `robots_disallowed`, `url_too_long`, `over_max_pages`, `invalid_url`, `failed`, `redirected` (the URL
   * redirects, so it is recorded as a redirect and not audited as a page), or the crawler's scope reason for
   * a URL outside the site or the include and exclude rules.
   */
  reason: string;
  /** Where a `redirected` URL led, when that destination was NOT audited (it was not in the list). */
  destination?: string;
}

/**
 * A targeted run (#1777): the audit fetched exactly the URLs it was given and nothing else. Every URL given
 * is accounted for: audited, or listed in `unaudited` with its reason.
 */
export interface ScanScopeTargeted {
  /** URLs given, after dropping duplicates. */
  requested: number;
  /** URLs fetched and audited. */
  audited: number;
  /** URLs in the list past the limit (`MAX_TARGET_URLS`), counted in `requested` and not audited. Absent when none. */
  overLimit?: number;
  /** The URLs given that were not audited, with the reason (capped at 100 rows; `requested - audited` is the true count). */
  unaudited: TargetedRunUnaudited[];
}

/**
 * Why a cloud audit's page limit was lowered because credits could not cover every requested page (#2476).
 * Set by the cloud from the run's recorded clamp; local audits never set it, and its absence is the normal case.
 */
export interface ScanScopeCreditClamp {
  /** The page cap before the credit clamp. */
  requestedMaxPages: number;
  /** The page cap the run used. */
  effectiveMaxPages: number;
  /** What bound it: the account's credit `balance`, or the website's per-audit credit `cap`. */
  limitedBy: "balance" | "cap";
}

/** Where an audit executed + how much of the site it crawled (#1180). */
export interface ScanScope {
  /** "cli" = local machine, "ci" = CI runner, "cloud" = squirrelscan cloud container. */
  origin: "cli" | "ci" | "cloud";
  /** Query-string variants counted with their canonical page: `pagesCrawled` excludes them (#858). */
  canonicalVariants?: number;
  /** Page cap in effect for this run; absent when the runner had no cap. */
  maxPages?: number;
  /**
   * What the run ASKED for, present only when that exceeded the ceiling and was
   * clamped down to `maxPages` (#1909). Absent on every ordinary run, so a
   * caller detects a clamp by its presence rather than by comparing to a cap it
   * would have to know.
   */
  requestedMaxPages?: number;
  /** The credit clamp behind `requestedMaxPages`, when credits were the cause (#2476). Cloud only. */
  creditClamp?: ScanScopeCreditClamp;
  /** Pages freshly crawled this run (the report.pages basis, before publish drops pages[]). */
  pagesCrawled: number;
  /**
   * Of `pagesCrawled`, the pages that answered 4xx or 5xx (repo#2404): kept as pages but never rule-audited, so the
   * scan line says why the crawled count is larger than the audited one. Absent when none, and on older reports.
   */
  errorPages?: number;
  /**
   * The `render` block the audit wrote (repo#3094), saved with the crawl so `squirrel report` restores
   * it exactly. Stored crawl data: a report does not carry it under `scanScope`, only as top-level
   * `render`. Absent on a crawl stored before it was saved.
   */
  render?: ReportRender;
  /**
   * Whether the crawl honoured robots.txt (`[crawler] respect_robots`, #1782). robots.txt is read either
   * way: false means pages it disallows were fetched and audited. Absent on reports from before it.
   */
  respectRobots?: boolean;
  /**
   * Frontier URLs skipped as `robots_disallowed` (#1782): the pages robots.txt kept out of the audit. Zero
   * when robots.txt was not honoured or disallowed nothing. Absent on reports from before it.
   */
  robotsBlockedPages?: number;
  /** The page cap was the binding constraint — the site likely has more pages. */
  capped: boolean;
  /**
   * Why the crawl ended before it ran out of pages, when the page cap was not
   * the reason. `"time"` = the crawl time budget fired with pages already
   * collected, so the report is an audit of the pages reached in time, not of
   * the whole site. Absent on every run that finished or hit the page cap, so a
   * caller detects a time stop by its presence. `"credits"` = a cloud audit
   * reached its credit budget mid-run: pages in flight finished, the rest were
   * not fetched, and the report is "capped by credits" (never "partial").
   * REPORT-ONLY — never feeds `healthScore`.
   */
  stopReason?: "time" | "credits";
  /**
   * In-scope URLs the crawl queued but never fetched: sitemap entries, links
   * and pages carried from earlier audits that passed the scope, robots and
   * dedupe checks and were still pending when the crawl stopped (page limit,
   * time budget, or an interrupted run). Disjoint from `pagesCrawled`, so their
   * sum is how many pages the crawl knows of. A floor, not the site's size: the
   * links on the pages still queued are unknown, and sitemap intake is capped.
   * A rate-limited run's `rateLimited.unfetched` already includes these. Absent
   * when nothing was left over, and on reports from before it. REPORT-ONLY.
   */
  unfetched?: number;
  /**
   * Distinct in-scope URLs the crawl knew of, deduped by normalised URL: the pages it fetched plus the
   * ones it queued and never fetched. `sitemap` counts those the sitemap put in the frontier first and
   * `links` the rest (found by following links, the start URL, or carried from earlier audits), so
   * `total = sitemap + links`. A URL in both the sitemap and a page's links counts under whichever the
   * crawler queued first. A floor, like `unfetched`. REPORT-ONLY: never feeds `healthScore`. Absent on
   * reports from before it; readers fall back to sitemap URLs plus crawled pages missing from them.
   */
  discovered?: ScanScopeDiscovered;
  /**
   * Discovered and audited page counts per page type (#1744), so a sampled audit can say
   * "1 of 36 product pages". `discovered >= audited` for every row, and `discovered` is
   * `audited` plus the queued-but-unfetched pages of that type, so a complete crawl has equal
   * counts. Types come from the URL (the only label an unfetched page has). Most pages
   * first. Absent on reports from before it. REPORT-ONLY.
   */
  pageTypes?: ScanScopePageType[];
  /**
   * Present only on a targeted run (#1777): the audit was given an explicit URL list and fetched those URLs
   * only, so site-wide rules skipped with `targeted-run` and the score covers just these pages.
   */
  targeted?: ScanScopeTargeted;
  /**
   * The start URL's followed redirect (#1281), kept here so a report rebuilt
   * from the crawl later still names the URL the user gave. The report's
   * `originalUrl` and `redirectChain` are read from it.
   */
  startRedirect?: SeedRedirectRecord;
  /**
   * What the `--max-duration` time limit cut (#1271), kept here so a report rebuilt
   * from the crawl later is still `partial` with reason code `max_duration`.
   */
  maxDuration?: MaxDurationCut;
  /** The crawl-phase backstop cut (#1639), kept so a rebuilt report is still partial. */
  crawlPhase?: CrawlPhaseCut;
  /**
   * The `--rule-include` / `--rule-exclude` marker (repo#1082), kept here so a report rebuilt from the
   * crawl later (`squirrel report`, `squirrel report --publish`) still carries `partialAudit`. The
   * report's `partialAudit` is read from it. Absent on an unfiltered run.
   */
  partialAudit?: PartialAudit;
  /**
   * The config's `[[ignore]]` list as this audit ran it (#1262): each entry's rule
   * pattern and reason, in order, so a report rebuilt later can name the entries
   * and list the ones that waived nothing. `disabled` is set by `--no-ignore`.
   */
  ignore?: {
    entries: Array<{ rule: string; reason?: string }>;
    disabled?: boolean;
    fingerprint?: string;
    /** Entries that ran over their regex work budget and stopped waiving (indexes). */
    timedOut?: number[];
    /** This audit carried findings recorded under an older `[[ignore]]` list (kept so the next partial audit still says so). */
    carriedStale?: boolean;
  };
}

/** Locked-rules audience for a report — anonymous/local vs signed-in tier (#368). */
export type CloudPlanTier = "anonymous" | "free" | "paid";

/** Resolved cloud fetch mode stamped on a report — plain HTTP vs browser render (#368). */
export type CloudRenderMode = "http" | "browser";

/**
 * Why a locked rule did not run (#1734), a closed set so an agent can tell a plan
 * exclusion (retrying spends credits and changes nothing) from an audit that ran out of
 * credits (add credits, then re-run, #1792) from a provider failure (a re-run may help)
 * from a check that cannot run in that environment.
 */
export const LOCKED_RULE_REASONS = [
  "plan",
  // #1792: the audit ran out of credits partway. Not a plan exclusion (a paid org has the check) and not an
  // environment limit: adding credits and re-running includes it. A reader that predates the code reads it
  // as "no reason" and keeps the audience wording.
  "credits",
  "provider_error",
  "unsupported_environment",
] as const;
export type LockedRuleReason = (typeof LOCKED_RULE_REASONS)[number];

/** Whether `value` is one of {@link LOCKED_RULE_REASONS}. */
export function isLockedRuleReason(value: unknown): value is LockedRuleReason {
  return (
    typeof value === "string" &&
    (LOCKED_RULE_REASONS as readonly string[]).includes(value)
  );
}

/** A cloud-/Pro-gated rule that was not run — shown locked in the report upsell. */
export interface LockedRule {
  id: string;
  name: string;
  /**
   * Why it did not run. Optional: a report from an older publisher has none and
   * keeps the audience wording chosen by plan alone.
   */
  reason?: LockedRuleReason;
  /** Free-text detail for `reason` (for `unsupported_environment`, where the check can run). Short, never page content. */
  detail?: string;
}

/**
 * Report-stored editor's summary (the persisted slice of `EditorSummaryResponse`
 * — drops the transport-only fields not needed by renderers). Exec-email shape:
 * prose paragraphs + point-form big-ticket items + a one-line verdict.
 */
export interface EditorSummary {
  /** 2–3 short prose paragraphs (joined by blank lines). */
  prose: string;
  /** Point-form big-ticket items (highest-impact things to act on). */
  bigTicket: string[];
  /** One-line bottom-line verdict. */
  verdict: string;
  /** Model id that produced this. */
  model: string;
  /** ISO timestamp the summary was generated. */
  generatedAt: string;
  /**
   * Ranked next steps, highest impact first. Absent on summaries from servers
   * that predate it; renderers fall back to `bigTicket`.
   */
  priorities?: EditorSummaryPriority[];
  /**
   * The fix text per scored category, keyed by category id (`a11y`, `ax`, ...). The renderer lays out one row per
   * category from the report's own scores and puts this text beside each; a category with no entry gets a line the
   * renderer writes from its flagged rules. The model never writes scores. Absent on older summaries.
   */
  categories?: EditorSummaryCategory[];
  /** Up to 3 top wins, worded by the model from the digest (categories scoring 85+, what the site already has). */
  wins?: EditorSummaryWin[];
}

/** One top win in the editor's summary. */
export interface EditorSummaryWin {
  /** Short: what is going well. */
  title: string;
  /** One short sentence: why it matters. */
  why: string;
}

/** The fix text for one category in the editor's summary. */
export interface EditorSummaryCategory {
  /** Category id, as `CategoryScore.category` has it. */
  id: string;
  /** One or two sentences: the top fixes, named after the flagged rules. No scores. */
  text: string;
  /** Rule ids of the category the text covers. */
  ruleIds: string[];
}

/** One ranked next step in the editor's summary. */
export interface EditorSummaryPriority {
  /** Short imperative title. */
  title: string;
  /** Why it matters for this site, in one sentence. */
  why: string;
  /** The concrete action, naming the platform, plugin or setting where known. */
  action: string;
  effort: "quick-win" | "moderate" | "significant";
  /** Rule ids this priority addresses. */
  ruleIds: string[];
  /** Detected technology ids it refers to. */
  technologies: string[];
}

// ── Domain stats (report-only, non-scoring) ───────────────────────

/**
 * Organic SERP position distribution buckets, as returned by DataForSEO's
 * whois/overview `metrics.organic`. Each is the count of keywords the domain
 * ranks for in that position band. Null = not reported for the domain.
 */
export interface DomainStatsPositions {
  pos1: number | null;
  pos2_3: number | null;
  pos4_10: number | null;
  pos11_20: number | null;
  pos21_30: number | null;
  pos31_40: number | null;
  pos41_50: number | null;
  pos51_60: number | null;
  pos61_70: number | null;
  pos71_80: number | null;
  pos81_90: number | null;
  pos91_100: number | null;
}

/**
 * Domain-level SEO metrics — backlink SUMMARY totals + organic/paid traffic +
 * keyword distribution. Summary stats ONLY: NO full backlink crawl (no anchors,
 * referring-page lists, or link-level new/lost). Every field is nullable: the
 * provider omits metrics it can't resolve for a domain. Shared shape across the
 * cloud response, the report section, and the history snapshot blob.
 */
export interface DomainStatsMetrics {
  // ── Backlink summary (DataForSEO backlinks_info) ──
  /** Total backlinks pointing at the domain. */
  backlinks: number | null;
  /** Distinct referring domains. */
  referringDomains: number | null;
  /** Distinct referring registered (main) domains. */
  referringMainDomains: number | null;
  /** Distinct referring pages. */
  referringPages: number | null;
  /** Dofollow backlinks. */
  dofollow: number | null;
  /** Domain rank (0–1000 backlink-authority scale). */
  rank: number | null;
  /** ISO timestamp the provider's backlink index was last updated. */
  backlinksUpdatedAt: string | null;
  // ── Organic search/traffic (DataForSEO metrics.organic) ──
  /** Ranked organic keyword count (SERP results the domain appears in). */
  organicKeywords: number | null;
  /** Estimated monthly organic traffic (etv). */
  organicTraffic: number | null;
  /** Estimated monthly organic impressions (impressions_etv). */
  organicImpressions: number | null;
  /** Organic SERP position distribution. */
  positions: DomainStatsPositions | null;
  // ── Paid search (DataForSEO metrics.paid) ──
  /** Ranked paid keyword count. */
  paidKeywords: number | null;
  /** Estimated monthly paid traffic (etv). */
  paidTraffic: number | null;
  /** Estimated monthly paid traffic cost (USD). */
  paidTrafficCost: number | null;
}

/**
 * Report-stored domain stats — the persisted slice of `DomainStatsResponse`
 * (drops transport-only fields). A REPORT-ONLY section that NEVER affects the
 * health score.
 */
export interface DomainStats {
  /** Normalized domain the stats are for (lowercase host, no leading www). */
  domain: string;
  metrics: DomainStatsMetrics;
  /** ISO timestamp the snapshot was captured. */
  capturedAt: string;
}

// ── Technologies (report-only, non-scoring) ───────────────────────

/** Coarse technology grouping. Mirrors @squirrelscan/tech-detect's TechCategory. */
export type TechnologyCategory =
  | "cms"
  | "framework"
  | "analytics"
  | "cdn"
  | "ad-network"
  | "payment"
  | "web-server"
  | "hosting"
  | "security"
  | "tag-manager"
  | "chat"
  | "font"
  | "video"
  | "widget"
  | "cache"
  | "seo"
  | "images"
  | "other";

/** A single detected technology, serializable for the report + cloud transport. */
export interface ReportTechnology {
  id: string;
  name: string;
  category: TechnologyCategory;
  /** Resolved version when a versionPattern matched, else null. */
  version: string | null;
  confidence: "high" | "medium" | "low";
  /** Short label of the detector that matched (e.g. "html:cdn.shopify.com"). */
  detectedBy: string;
  /** Vendor homepage (for report links). */
  website?: string;
  /** Icon slug (logo asset key). */
  icon?: string;
  /**
   * `local`: found only by the free local whole-bundle scan, not by the cloud scan of the same audit (#1406).
   * It has no scan diff (never in `added`). Absent: the cloud scan found it, or the section is local.
   */
  origin?: "local";
}

/**
 * Forward-looking software-version advisory. SCAFFOLD ONLY for now — the
 * detector never emits these yet (see plans/technology-version-security.md).
 * When implemented it maps a detected (tech, version) to known EOL / CVE data.
 */
export interface SoftwareAdvisory {
  techId: string;
  techName: string;
  installedVersion: string | null;
  /** "info" until severity scoring exists. */
  severity: "info" | "low" | "medium" | "high" | "critical";
  kind: "outdated" | "eol" | "vulnerability";
  title: string;
  detail?: string;
  /** Associated CVE identifiers, when kind === "vulnerability". */
  cve?: string[];
  /** Earliest non-vulnerable / supported version, when known. */
  fixedVersion?: string | null;
  reference?: string;
}

/** The report-level technologies section: current stack + change tracking. */
export interface ReportTechnologies {
  /** Current detected stack (sorted by category then name by the renderer). */
  items: ReportTechnology[];
  /** techIds newly seen since this org's previous scan of the domain. */
  added: string[];
  /** techIds present in the previous scan but gone now. */
  removed: string[];
  /** True when this is the first scan recorded globally for this domain. */
  firstScan: boolean;
  /**
   * Software-version advisories. Empty/absent today (scaffold). Surfaced as a
   * future report sub-section; will NOT affect healthScore unless a later
   * decision wires version-security into the security category.
   */
  advisories?: SoftwareAdvisory[];
  /** ISO timestamp of the scan that produced this snapshot. */
  scannedAt?: string;
  /**
   * Which detection produced it (#1263). `local`: the free signature scan over the
   * pages the crawl already fetched (no extra request, no account, no history, so
   * `added`, `removed` and `firstScan` say nothing). `cloud`: the credited cloud scan,
   * which adds the cross-scan diff. Absent on reports written before this field.
   */
  source?: "local" | "cloud";
  /**
   * Present when a byte cap or the time budget cut the local scan short, so fewer
   * technologies than the site runs may be listed (#1387). Absent: the scan read
   * everything it was given.
   */
  truncated?: {
    /** `bundle-bytes`: a script past `[tech_detect] bundle_bytes`; `page-bytes` / `audit-bytes`: a script left out by the page or audit budget; `time-budget`: the per-page time budget ran out; `script-too-large`: the crawl dropped a first-party script over its fetch cap (5 MB), so detection never saw it; `script-limit`: first-party scripts the page references were not read because the audit's script limit was reached. */
    reasons: Array<
      | "bundle-bytes"
      | "page-bytes"
      | "audit-bytes"
      | "time-budget"
      | "script-too-large"
      | "script-limit"
    >;
    /** Scripts read only in part or not at all. */
    scripts: number;
  };
}

/** Where the audited host's resolved address sits, and how its address was measured (#10). Report-only. */
export interface ReportHost {
  /** The audited hostname. */
  host: string;
  /** Resolved addresses (A and AAAA answers). Either list may be empty. */
  addresses: { ipv4: string[]; ipv6: string[] };
  /**
   * GeoIP country of the first resolved address. Absent when the bundled database has no country for it:
   * a missing country is never filled by a guess. `location` is `edge` when technology detection found a
   * CDN or edge platform in front of the site (Cloudflare, CloudFront, Vercel, Netlify, Fastly, Akamai):
   * the address then belongs to that edge/anycast network, so the country is where the edge node is, not
   * where the site is hosted.
   */
  country?: {
    /** ISO 3166-1 alpha-2 code. */
    code: string;
    name: string;
    location: "origin" | "edge";
    /** The detected edge provider when `location` is `edge`. */
    edge?: { id: string; name: string };
    /** The address the country was looked up for. */
    address: string;
  };
  /** Time to open a TCP connection to the host, in ms. Not an ICMP ping and not a page load time. */
  latency?: {
    ms: number;
    measure: "tcp-connect";
    address: string;
    port: number;
  };
  /** Month of the bundled DB-IP Lite snapshot the country came from (CC BY 4.0, DB-IP.com). */
  geoipSnapshot?: string;
  /**
   * The CDN or edge platform that answers for the host, kept apart from the origin (#1807). Absent when no
   * edge was detected. Report-only.
   */
  edge?: ReportHostEdge;
  /**
   * The resolved address is in a provider's published whole-cloud range list (Google Cloud). This is provider
   * information only: it never makes the address an edge, so `edge` stays absent unless a header or a
   * CDN-specific range or ASN says so. Absent when no such list contains the address. Report-only.
   */
  cloudRange?: ReportHostCloudRange;
}

/** A published whole-cloud range list that contains the resolved address (#1807). Not evidence of an edge. */
export interface ReportHostCloudRange {
  /** Provider key, e.g. google-cloud. */
  id: string;
  name: string;
  /** Resolved address inside the list. */
  address: string;
}

/** Where an edge detection came from. `header`: platform response headers; `ip-range`: the resolved address is in the provider's published ranges; `asn`: its ASN belongs to the provider. */
export type ReportEdgeSource = "header" | "ip-range" | "asn";

/** The edge provider of the audited host and what is known of the origin behind it (#1807). */
export interface ReportHostEdge {
  /** Provider key: cloudflare, cloudfront, fastly, akamai, vercel, netlify, azure-front-door. */
  id: string;
  name: string;
  /** The strongest source that matched (header, then ip-range, then asn). */
  source: ReportEdgeSource;
  /** Every source that matched this provider, strongest first. */
  matched: ReportEdgeSource[];
  /** Resolved address that matched an ip-range or asn source. */
  address?: string;
  /** ASN that matched, for the asn source. */
  asn?: number;
  /** The platform is both edge and host (Vercel, Netlify, Cloudflare Pages): there is no separate origin. */
  edgeHosted: boolean;
  /** `unknown` is reported, never the edge itself, when no origin could be told apart. */
  origin:
    | { status: "edge-hosted" }
    | { status: "unknown" }
    | { status: "identified"; id: string; name: string };
  /** Other providers some source matched, when sources disagree. */
  alsoMatched?: Array<{ id: string; name: string; source: ReportEdgeSource }>;
}

/** One link section's footprint across the audited pages. */
export interface ReportStructureSection {
  section: Exclude<LinkSection, "unknown">;
  /** Audited pages with at least one link in this section. */
  pages: number;
  /** Links in this section, summed over those pages (every anchor counts, repeats included). */
  links: number;
}

/** How many audited pages the classifier gave each page type. */
export interface ReportStructurePageType {
  label: string;
  pages: number;
}

/**
 * The report-level page structure block (#2307). Computed over the audited pages that carry
 * link-section or classification data.
 */
export interface ReportStructure {
  /** Audited pages that carry section or classification data. */
  pages: number;
  /** Sections other than `unknown`, most links first; sections with no links are left out. */
  sections: ReportStructureSection[];
  /** Links whose section is `unknown`. */
  unknownLinks: number;
  /** Every link counted above, `unknown` included. */
  totalLinks: number;
  /**
   * Internal links in the header, footer, navigation and sidebar against internal links in the
   * page content. `share` is chrome over chrome plus content, 0 to 1, rounded to three
   * decimals; null when the audited pages have no internal link in either.
   */
  chrome: { links: number; contentLinks: number; share: number | null };
  pageTypes: {
    /**
     * Labels the report stands behind: a model answer, or a markup-rules answer at 0.8
     * confidence or more. Most pages first.
     */
    counts: ReportStructurePageType[];
    /** Pages with no standing label: no answer, `unknown`, or a weak rules answer. */
    notClassified: number;
    /** Pages whose counted label came from the model. */
    byModel: number;
    /** Pages where part of the classification fell back to the markup rules. */
    degraded: number;
  };
}

// RedirectHop and RedirectChain are now in ./storage.ts (re-exported above)

/**
 * Every event a crawl emits. This is the one declaration (#251): the crawler
 * package re-exports these types rather than restating them, so an event added
 * here is visible to the crawler's emit sites and to every consumer at once.
 */
export type CrawlerEvent =
  | CrawlerStartedEvent
  | CrawlerPageFetchingEvent
  | CrawlerPageFetchedEvent
  | CrawlerPageFailedEvent
  | CrawlerPageSkippedEvent
  | CrawlerPageUnchangedEvent
  | CrawlerUrlDiscoveredEvent
  | CrawlerUrlEnqueuedEvent
  | CrawlerProgressEvent
  | CrawlerPausedEvent
  | CrawlerResumedEvent
  | CrawlerRateLimitedEvent
  | CrawlerCompletedEvent
  | CrawlerWarningEvent
  | CrawlerErrorEvent;

export interface CrawlerStartedEvent {
  type: "started";
  crawlId: string;
  baseUrl: string;
  timestamp: number;
}

export interface CrawlerPageFetchingEvent {
  type: "page:fetching";
  url: string;
  depth: number;
  timestamp: number;
}

export interface CrawlerPageFetchedEvent {
  type: "page:fetched";
  url: string;
  status: number;
  loadTimeMs: number;
  ttfbMs?: number;
  sizeBytes: number;
  depth: number;
  fetcherId?: string;
  timestamp: number;
  /** Browser render cost only, set only for browser-queue-rendered pages (#826). */
  renderTimeMs?: number;
  /** Queue delivery lag + browser-pool acquisition + concurrency-slot wait, set only for browser-queue-rendered pages (#826). */
  queueWaitMs?: number;
}

export interface CrawlerPageFailedEvent {
  type: "page:failed";
  url: string;
  error: string;
  retryable: boolean;
  depth: number;
  timestamp: number;
}

export interface CrawlerPageSkippedEvent {
  type: "page:skipped";
  url: string;
  reason: string;
  depth: number;
  timestamp: number;
}

export interface CrawlerPageUnchangedEvent {
  type: "page:unchanged";
  url: string;
  reason:
    | "304"
    | "hash_match"
    | "etag_match"
    // Served from cache without any request (origin freshness honored)
    | "max-age"
    | "s-maxage"
    | "expires"
    | "immutable"
    // Served stale from cache while a background revalidation refreshes it
    | "stale-while-revalidate";
  depth: number;
  timestamp: number;
}

export interface CrawlerUrlDiscoveredEvent {
  type: "url:discovered";
  url: string;
  fromUrl: string;
  depth: number;
  timestamp: number;
}

export interface CrawlerUrlEnqueuedEvent {
  type: "url:enqueued";
  url: string;
  priority: number;
  source: "seed" | "sitemap" | "discovered" | "carried";
  depth: number;
  timestamp: number;
}

export interface CrawlerProgressEvent {
  type: "progress";
  fetched: number;
  pending: number;
  failed: number;
  skipped: number;
  unchanged: number;
  total: number;
  bytesTotal: number;
  avgLoadTimeMs: number;
  timestamp: number;
}

export interface CrawlerPausedEvent {
  type: "paused";
  reason: string;
  timestamp: number;
}

export interface CrawlerResumedEvent {
  type: "resumed";
  timestamp: number;
}

/**
 * A host is throttling the crawl and it is waiting the host out (#1829).
 *
 * Distinct from `paused`, which means the USER paused the crawl. Emitted once
 * per backoff wait so the CLI progress line and the cloud phase timeline can
 * say why a crawl went quiet instead of looking wedged. `backoffMs` of 0 with
 * `exhausted: true` means the host spent its whole budget and its remaining
 * URLs are being recorded as rate-limited without further requests.
 */
export interface CrawlerRateLimitedEvent {
  type: "rate-limited";
  /** Host key being backed off from. */
  host: string;
  /** URL whose response triggered this backoff. */
  url: string;
  /** How long the crawl will wait before the next request to this host. */
  backoffMs: number;
  /** Minimum wait the origin asked for, when it sent `Retry-After`. */
  retryAfterMs?: number;
  /** Rate-limit responses seen for this URL so far (1-based). */
  attempt: number;
  /** The host gave up its backoff budget; remaining URLs are not fetched. */
  exhausted: boolean;
  timestamp: number;
}

export interface CrawlerCompletedEvent {
  type: "completed";
  stats: CrawlStats;
  durationMs: number;
  timestamp: number;
}

/**
 * The crawl found something a human should see and carried on anyway.
 * Non-fatal by construction — `error` is the other case — so a consumer
 * that ignores this type loses information but never correctness.
 *
 * Added for squirrelscan/repo#1899, where a crawl audited the wrong half
 * of an apex/www pair and said nothing: `logger.warn` reaches a terminal
 * or a container's stdout, neither of which is where a hosted run is
 * investigated weeks later. This rides the event stream the run already
 * records.
 */
export interface CrawlerWarningEvent {
  type: "warning";
  code: CrawlWarningCode;
  message: string;
  timestamp: number;
}

export interface CrawlerErrorEvent {
  type: "error";
  error: string;
  fatal: boolean;
  timestamp: number;
}

/**
 * Stable keys for {@link CrawlerEvent} warnings, so a consumer can branch or
 * aggregate without parsing the prose in `message`.
 *
 * `seed-base-mismatch`: the crawl's base origin disagrees with where the seed
 * page itself landed, or with the canonical the seed page declares, on the same
 * site. The base is pinned from one probe before anything is fetched; when that
 * probe cannot see an apex→www redirect the whole audit describes the wrong
 * host. The page fetch is the first evidence that contradicts it.
 */
export type CrawlWarningCode =
  | "seed-base-mismatch"
  /**
   * The entry URL's fetch timed out before any page was stored, and the crawl
   * is retrying it once through a plain fetch with a relaxed deadline
   * (squirrelscan/repo#1699). The message names both deadlines.
   */
  | "entry-fetch-retried"
  /**
   * The crawl preamble's wall-clock budget ran out, so the root probes that
   * had not started were skipped and the crawl went ahead with what it had
   * (squirrelscan/repo#1699). Their records carry the not-attempted marker,
   * never a confirmed absence.
   */
  | "preamble-budget-exhausted"
  /**
   * An absolute-URL `include` pattern matched a URL whose host `allowedDomains`
   * does not list, so the URL was refused. `allowedDomains` is a hard
   * allowlist; the message names the include pattern and the host.
   */
  | "include-vetoed-by-allowed-domains";

export interface AuditLifecycleEvent {
  type:
    | "audit:started"
    | "audit:crawling"
    | "audit:external-links"
    | "audit:rules"
    | "audit:report"
    | "audit:completed"
    | "audit:failed";
  timestamp: number;
  data?: Record<string, unknown>;
}

export interface ComponentError {
  code: string;
  message: string;
  cause?: unknown;
}

export type CompletionReason =
  | "success"
  | "timeout"
  | "turn_limit"
  | "credit_cap"
  | "credit_limit"
  | "user_cancel"
  | "error"
  | "container_exit"
  | "context_overflow"
  | "stale";

export type UsageMetric =
  | "audits"
  | "pages"
  | "fixes"
  | "input_tokens"
  | "output_tokens"
  | "llm_cost"
  | "infra_cost";

export interface QuotaDecision {
  allowed: boolean;
  reason?: string;
  remaining?: Partial<Record<UsageMetric, number>>;
}

export interface UsageEvent {
  idempotencyKey: string;
  userId: string;
  runId?: string;
  crawlId?: string;
  metric: UsageMetric;
  quantity: number;
  unit: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
}

export interface AuditIssueAggregate {
  category: string;
  severity: "error" | "warning" | "info";
  count: number;
}

export interface AuditHistorySnapshot {
  runId: string;
  siteKey: string;
  url: string;
  score: number | null;
  issuesFound: number;
  auditedAt: string;
  createdAt: string;
  issueAggregates: AuditIssueAggregate[];
}

export interface AuditHistoryDelta {
  runId: string;
  previousRunId: string | null;
  scoreDelta: number | null;
  issueDelta: number | null;
}

export interface AuditHistorySite {
  siteKey: string;
  canonicalUrl: string;
  latestRunId: string;
  latestAuditedAt: string;
  latestScore: number | null;
  latestIssueCount: number;
}

export interface AuditHistoryStore {
  upsertSnapshot(userId: string, snapshot: AuditHistorySnapshot): Promise<void>;
  listSites(userId: string, limit?: number): Promise<AuditHistorySite[]>;
  listHistory(
    userId: string,
    siteKey: string,
    limit?: number
  ): Promise<AuditHistorySnapshot[]>;
  computeDelta(
    userId: string,
    siteKey: string,
    runId: string
  ): Promise<AuditHistoryDelta | null>;
}

export type ArtifactKind = "page" | "script" | "link-index" | "image-index";

export interface ArtifactRef {
  key: string;
  contentHash: string;
  kind: ArtifactKind;
  contentType: string;
  sizeBytes: number;
  createdAt: string;
}

export interface PageArtifactRecord {
  crawlId: string;
  url: string;
  normalizedUrl: string;
  status: number;
  depth: number;
  parentUrl?: string;
  headers: Record<string, string>;
  html: string;
  links: string[];
  fetcherId: string;
  rendered: boolean;
  fetchedAt: string;
  renderTimeMs: number;
}

export interface ArtifactStore {
  putPageArtifact(record: PageArtifactRecord): Promise<ArtifactRef>;
  getPageArtifactByUrl(
    normalizedUrl: string
  ): Promise<PageArtifactRecord | null>;
  getPageArtifactByRef(ref: ArtifactRef): Promise<PageArtifactRecord | null>;
}

export type CrawlFrontierStatus =
  | "pending"
  | "processing"
  | "done"
  | "failed"
  | "skipped";

export interface CrawlFrontierEntry {
  normalizedUrl: string;
  rawUrl: string;
  depth: number;
  parentUrl?: string;
  status: CrawlFrontierStatus;
  retries: number;
  reason?: string;
  enqueuedAt: number;
  updatedAt: number;
}

export interface CrawlStateSnapshot {
  crawlId: string;
  baseUrl: string;
  startedAt: string;
  completedAt?: string;
  status: "pending" | "running" | "completed" | "failed" | "cancelled";
  pagesFetched: number;
  pagesFailed: number;
  pagesSkipped: number;
}

export interface CrawlStateStore {
  createCrawl(snapshot: CrawlStateSnapshot): Promise<void>;
  upsertFrontier(crawlId: string, entry: CrawlFrontierEntry): Promise<void>;
  reserveNextFrontier(
    crawlId: string,
    limit: number
  ): Promise<CrawlFrontierEntry[]>;
  completeFrontier(crawlId: string, normalizedUrl: string): Promise<void>;
  failFrontier(
    crawlId: string,
    normalizedUrl: string,
    reason: string
  ): Promise<void>;
  updateStats(
    crawlId: string,
    patch: Partial<
      Pick<
        CrawlStateSnapshot,
        | "pagesFetched"
        | "pagesFailed"
        | "pagesSkipped"
        | "status"
        | "completedAt"
      >
    >
  ): Promise<void>;
  getCrawl(crawlId: string): Promise<CrawlStateSnapshot | null>;
}

export interface UsageStore {
  record(event: UsageEvent): Promise<void>;
  recordBatch(events: UsageEvent[]): Promise<void>;
  getUsage(userId: string, metric: UsageMetric, month: string): Promise<number>;
  checkQuota(userId: string, month: string): Promise<QuotaDecision>;
}

export interface RunLifecycleEvent {
  schemaVersion: 1;
  idempotencyKey: string;
  runId: string;
  userId: string;
  type: "run:created" | "run:started" | "run:completed" | "run:failed";
  timestamp: string;
  data?: Record<string, unknown>;
}

export interface CrawlProgressEvent {
  schemaVersion: 1;
  idempotencyKey: string;
  crawlId: string;
  runId?: string;
  userId: string;
  timestamp: string;
  fetched: number;
  failed: number;
  skipped: number;
  pending: number;
}

// ============================================
// DOMAIN TYPES (shared across packages)
// ============================================

export interface RobotsRule {
  userAgent: string;
  rules: { type: "allow" | "disallow"; path: string }[];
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

// One well-known llms.txt-family file fetched at the domain root.
export interface LlmsTxtFile {
  url: string;
  exists: boolean;
  content: string | null;
  sizeBytes: number;
}

// Both llms.txt-family files, threaded onto SiteData for the ax/llms-txt rule.
export interface LlmsTxtData {
  llmsTxt: LlmsTxtFile;
  llmsFullTxt: LlmsTxtFile;
}

// Homepage markdown content-negotiation + .md variant probe for ax/markdown-response.
export interface MarkdownProbeData {
  // Homepage requested with `Accept: text/markdown`.
  negotiatedUrl: string;
  negotiatedContentType: string | null;
  servesMarkdown: boolean;
  // `.md` variant of the homepage (e.g. /index.md).
  mdVariantUrl: string;
  mdVariantExists: boolean;
  mdVariantContentType: string | null;
  // `Vary` response header on the negotiated fetch (should list `Accept` when
  // content negotiation is genuinely in play, so caches don't serve the wrong variant).
  // Optional: undefined for storage rows persisted before these fields existed.
  negotiatedVary?: string | null;
  // Cloudflare AI Crawl Control markdown-transform fingerprint headers, if present.
  markdownTokensHeader?: string | null;
  originalTokensHeader?: string | null;
  // Absolute URL from a `Link: <...>; rel="alternate"; type="text/markdown"`
  // response header on the negotiated fetch, or null if none was sent.
  alternateMarkdownUrl?: string | null;
  // HTTP status of the lenient negotiation fetch (`Accept: text/markdown,
  // text/x-markdown, */*`), or null when it got no answer (repo#1322).
  // Optional: undefined for storage rows persisted before these fields existed.
  negotiatedStatus?: number | null;
  // HTTP status and Content-Type of the strict fetch (`Accept: text/markdown`,
  // what a Markdown-only agent sends). A 5xx here, while the lenient fetch was
  // answered, means the site breaks agents that negotiate Markdown (repo#1322).
  // null when the strict fetch got no answer; undefined on older rows.
  strictNegotiatedStatus?: number | null;
  strictNegotiatedContentType?: string | null;
  // false when the strict fetch gave no answer the rule can judge: refused or
  // throttled (401/403/429, a bot wall), timed out, cut by the probe budget, or a
  // 5xx while the lenient fetch got no answer either (a site that is down). The
  // rule then reports `markdown-negotiation-error` as not checked instead of clean,
  // so a stored finding stays open. undefined on rows persisted before it existed.
  strictNegotiationAnswered?: boolean;
  // false when `/index.md` gave no answer (refused, a timeout, the budget, a 5xx):
  // no answer is never reported as an absent `.md` variant. undefined on older rows.
  mdVariantAnswered?: boolean;
}

// One differential cloaking probe of a suspicious path (integrity Phase 3, #118).
// The probe re-fetches the path with the DEFAULT crawl UA (baseline) and with a
// Googlebot UA, and optionally with an appended query token, then records the
// responses + a similarity verdict for `integrity/cloaking` to compare. Opt-in &
// bounded — the array is absent when the probe feature is off.
export interface CloakingProbeData {
  /** The probed URL (absolute). */
  url: string;
  /** Why this path was selected as suspicious. */
  reason: "orphan" | "recent-lastmod";
  /** Baseline fetch (default crawl UA) HTTP status; 0 = network error. */
  defaultStatus: number;
  /** Baseline response body size (bytes of decoded text). */
  defaultBytes: number;
  /** Googlebot-UA fetch HTTP status; 0 = network error. */
  googlebotStatus: number;
  /** Googlebot-UA response body size. */
  googlebotBytes: number;
  /** Visible-text Jaccard similarity default-UA vs googlebot-UA (0..1). */
  uaSimilarity: number;
  /** True when googlebot content materially diverges from default (UA cloaking). */
  uaCloaking: boolean;
  /** Query-variation probe URL (default UA + appended token), or null if not run. */
  queryUrl: string | null;
  /** Query-variation HTTP status; null when not run. */
  queryStatus: number | null;
  /** Query-variation response body size; null when not run. */
  queryBytes: number | null;
  /** Visible-text Jaccard similarity baseline vs query-variation; null when not run. */
  querySimilarity: number | null;
  /** True when the appended query token materially changes the response (token-gating). */
  tokenGated: boolean;
  /** Non-fatal note when a fetch failed (kept for transparency); null otherwise. */
  error: string | null;
}

// ---- Agent Experience (AX) prefetch data, threaded onto SiteData ----
// Element + Record types live in ./storage; these Data wrappers reuse them.
// Fixed-list well-known/agent-file probes for ax/well-known-agent & ax/api-discovery.
export interface WellKnownProbeData {
  probes: WellKnownProbe[];
}

// Homepage fetched under browser + GPTBot + Claude-User for ax/agent-blocking & ax/pay-per-crawl.
export interface AgentAccessData {
  probes: AgentAccessProbe[];
}

// robots.txt-derived RSL licensing for ax/rsl.
export interface RslData {
  /** Absolute license URLs from robots.txt `License:` + `Link: rel=license`. */
  licenseUrls: string[];
  robotsHasLicense: boolean;
  linkHeaderPresent: boolean;
  documents: RslLicenseDoc[];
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

/**
 * Which part of a page an anchor sits in, for findings ("broken link in the footer"). Landmark tags
 * and ARIA roles plus a markup-only comment-thread rule (parser `link-section.ts`) answer first.
 * Where the markup says nothing, the page classifier fills in: the section purposes after
 * `unknown` below come from its section head, and a region answer can name header, footer,
 * navigation, sidebar or content. `comments` is never a model answer.
 */
export type LinkSection =
  | "header"
  | "footer"
  | "navigation"
  | "sidebar"
  | "comments"
  | "content"
  | "unknown"
  | "pagination"
  | "breadcrumbs"
  | "related_content"
  | "business_info"
  | "social_share"
  | "account_login"
  | "author_byline"
  | "newsletter_signup";

/** Links per section, unknown left out. Keys appear only when the count is above zero. */
export type LinkSectionCounts = Partial<
  Record<Exclude<LinkSection, "unknown">, number>
>;

/** Where an answer came from: the page's markup (`rules`) or the page classifier's model. */
export type ClassifierSource = "rules" | "model";

/**
 * The page classifier's page type answer. A different label space from `ParsedPage.pageType`
 * (schema and URL based): homepage, product_detail, product_listing, article, blog_post, about,
 * contact, docs, legal, pricing, listing_index, other, or `unknown` when nothing answered.
 */
export interface ClassifiedPageType {
  label: string;
  confidence: number;
  source: ClassifierSource;
}

/**
 * What the page classifier said about one page. Absent when the classifier was off or this parse
 * was stored before it existed; readers treat absent as "not classified".
 */
export interface PageClassification {
  pageType: ClassifiedPageType;
  /** Why any part of the page fell back to the rules path, or "" when nothing did. */
  degraded: string;
}

export interface LinkData {
  url: string;
  text: string;
  isInternal: boolean;
  status?: number;
  error?: string;
  rel?: string[];
  isNofollow?: boolean;
  /**
   * The anchor sat inside a `nav`/`header`/`footer`/`aside` landmark, i.e. in
   * sitewide chrome rather than editorial body copy (#109). Optional because
   * crawls stored before this field existed simply omit it; readers MUST treat
   * `undefined` as "not chrome" so an old crawl degrades to the previous
   * behaviour (every link contextual) instead of flagging the whole site.
   */
  isChrome?: boolean;
  /**
   * The link text joined text of adjacent elements with no whitespace or block boundary, so its
   * words may really be separate (#110). Present only when true; a reader comparing the text
   * should then be lenient.
   */
  textGlued?: boolean;
  /** With `textGlued`: the text cut at each join, so a reader can compare each piece's own words. */
  textParts?: string[];
  /**
   * Part of the page the anchor sat in (#2307). Optional: crawls stored before this field existed
   * omit it; readers treat `undefined` as unknown and say nothing about placement.
   */
  section?: LinkSection;
  /**
   * Who answered `section` when the page classifier did, "model"; absent means the markup rules
   * did (or the section is unknown). Stored compactly: one key per link only when it matters.
   */
  sectionSource?: ClassifierSource;
  /** The classifier's confidence in `section`; present only with a `model` source. */
  sectionConfidence?: number;
}

/**
 * A `tel:` / `mailto:` anchor. These are absent from {@link LinkData} on purpose
 * (they are not crawlable and would pollute the link graph), but they are a
 * page's DECLARED contact details, so they are carried separately.
 */
export interface ContactLinkData {
  scheme: "tel" | "mailto";
  /** The href payload with any `?subject=`/`;phone-context=` params stripped. */
  value: string;
  /** The anchor's visible text — how the page actually renders the contact. */
  text: string;
  /**
   * Set on an email address Cloudflare's email obfuscation rewrote to a
   * `/cdn-cgi/l/email-protection` link (pub#811). Carried as the `mailto:` it
   * stands for, with `value` decoded from the link's payload, or empty when
   * the payload did not decode to an address. Such links are not in
   * {@link LinkData}: they are not pages.
   */
  obfuscated?: "cloudflare";
  /** Part of the page the anchor sat in (#2307); absent on a parse stored before it. */
  section?: LinkSection;
  /** Who answered `section` when the page classifier did; see {@link LinkData.sectionSource}. */
  sectionSource?: ClassifierSource;
  /** The classifier's confidence in `section`; present only with a `model` source. */
  sectionConfidence?: number;
}

export interface ImageData {
  src: string;
  alt: string | null;
  width: string | null;
  height: string | null;
  /** `srcset` (or `data-srcset`) as written; absent when the image has none. (#1251) */
  srcset?: string;
  /** `sizes` (or `data-sizes`) as written; absent when the image has none. (#1251) */
  sizes?: string;
  /** The `loading` attribute as written; absent when the image has none. (#1252) */
  loading?: string;
  /** The image sits in a `<picture>`, where `<source>` elements may choose the file. (#1251) */
  inPicture?: boolean;
}

export interface HeadingData {
  level: number;
  text: string;
  order: number;
  /**
   * Set only when the markup hides the heading (#547): `hidden`, inline
   * `display:none` or `visibility:hidden`, or a hidden ancestor. Stored with the
   * parse, so a replayed parse and a fresh one agree.
   */
  hidden?: boolean;
}

export interface HeadingHierarchy {
  headings: HeadingData[];
  h1Count: number;
  h1Texts: string[];
  hasSkippedLevels: boolean;
  skippedLevels: string[];
  emptyHeadings: HeadingData[];
  longHeadings: HeadingData[];
  duplicateHeadings: string[];
  outline: string;
}

export interface ContentAnalysis {
  wordCount: number;
  textLength: number;
  htmlLength: number;
  textToHtmlRatio: number;
  isThinContent: boolean;
  contentHash: string;
  textContent: string;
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
  /** Expires header verbatim, observed on this fetch (repo#4492). */
  expires?: string | null;
  /** Date header verbatim, the reference an Expires is judged against (repo#4492). */
  date?: string | null;
  /** ETag validator, if present. (#107) */
  etag?: string | null;
  /** Last-Modified validator, if present. (#107) */
  lastModified?: string | null;
  /** Vary header verbatim; gates cache reuse. (#107) */
  vary?: string | null;
  /** Cache-hit reason if reused from a prior crawl; null on a real fetch. (#107) */
  cacheReason?: CacheHitReason | null;
  /**
   * Natural pixel size read from the image's first bytes by the image pool
   * (#470). Null when unknown: not a PNG, GIF, WebP, AVIF or JPEG header the
   * parser reads to its size (a JPEG's SOF can sit past the bytes read), or
   * the read failed. Absent on CSS entries.
   */
  naturalWidth?: number | null;
  naturalHeight?: number | null;
  /** APNG, animated GIF/WebP or AVIF sequence; null when not settled. (#470) */
  animated?: boolean | null;
  /**
   * Images only (#1251): the file is referenced as an `<img src>` fallback that a
   * browser would not download, because every `<img>` naming it also has a `srcset`
   * whose selected candidate is a different file. Measured for responsive-size,
   * but not a file visitors load, so size and weight rules skip it. Absent when false.
   */
  fallbackOnly?: boolean;
  /**
   * Images only (#1252): pages on which every load of this file is a
   * `loading="lazy"` image below the initial viewport, so it is not fetched at
   * page load. Subset of `sourcePages`. Absent when empty.
   */
  deferredPages?: string[];
  /**
   * The origin throttled us (429/430, or 503 with `Retry-After`), so `status`
   * describes our request rate, not the file (#703). Absent or false otherwise.
   */
  rateLimited?: boolean;
  /**
   * A WAF or bot challenge answered in place of the file (#703). Absent or
   * false otherwise.
   */
  wafBlocked?: boolean;
  /**
   * The audit's custom headers were withheld from this host (not the audited
   * origin, not named in `header_hosts`), so a 401 or 403 says it wants them,
   * not that the file is gone (#732). Absent or false otherwise.
   */
  headersWithheld?: boolean;
}

export interface ScriptContentData {
  url: string;
  status: number | null;
  error: string | null;
  contentType: string | null;
  sizeBytes: number | null;
  content: string | null;
  sourcePages: string[];
  redirected?: boolean;
  finalUrl?: string;
  sourceMapHeader?: string;
  /**
   * content-encoding observed on THIS fetch, normalized like the sub-resource
   * checker's: a transfer coding (gzip/br/…) or `null` for identity/absent.
   * `undefined` means the encoding was never observed (e.g. the CLI's
   * content-store cache hit, which skips the network) — callers must treat
   * that as unknown, NOT as uncompressed. (#9)
   */
  contentEncoding?: string | null;
  /**
   * Caching headers observed on THIS fetch (repo#4492). Absent when no response
   * was seen (a content-store hit), which perf/bad-caching reads as unknown.
   */
  cacheHeaders?: {
    cacheControl: string | null;
    expires: string | null;
    date: string | null;
    etag: string | null;
    lastModified: string | null;
  };
  /** Throttled by the origin: `status` is unverified, not a broken file (#703). */
  rateLimited?: boolean;
  /** A WAF or bot challenge answered in place of the script (#703). */
  wafBlocked?: boolean;
  /** Custom headers were withheld from this host: a 401 or 403 is unverified (#732). */
  headersWithheld?: boolean;
  /**
   * Why a script that is referenced was never requested, when a `store_scripts`
   * run bounded its fetch (#1255): the memory or time budget ran out.
   */
  fetchSkipReason?: "memory-cap" | "time-budget";
  /**
   * Milliseconds this audit's request for the script took to answer (#1751).
   * `undefined` when no request was timed: a skipped or refused fetch, a network
   * error, or a content-store cache hit. Treat that as unknown, never as fast.
   */
  responseMs?: number;
  /**
   * This was the first script fetched from its host in the audit, so `responseMs` includes the connection
   * setup (DNS, TLS) a later script on that host does not pay (#1751). Absent when `responseMs` is.
   */
  hostFirst?: boolean;
}

export interface SitemapUrl {
  loc: string;
  lastmod?: string;
  changefreq?: string;
  priority?: number;
  /**
   * `<image:image><image:loc>` entries under this `<url>` (Google image sitemap extension), absolute URLs as
   * written, capped per URL. Absent when the entry declares none.
   */
  images?: string[];
  /** The entry declared more image entries than were kept, so `images` is a prefix, not the full list. */
  imagesTruncated?: boolean;
}

export interface SitemapData {
  url: string;
  type: "urlset" | "index";
  urls: SitemapUrl[];
  childSitemaps: string[];
  errors: string[];
  urlCount: number;
  /**
   * The sitemap declared the Google News namespace (`xmlns:news`).
   *
   * A news sitemap holds only ~48 hours of articles by specification, so its `lastmod` values always
   * collapse onto one or two days. Any freshness heuristic that pools lastmod across sitemaps has to
   * exclude these, or it accuses every publisher of stamping lastmod at build time. Detected from the
   * namespace, never the filename: `google-news-sitemap.xml` is a convention, not part of the spec.
   */
  isNewsSitemap?: boolean;
}

export interface SitemapFetchFailure {
  url: string;
  source: "robots.txt" | "common";
  error: string;
}

/**
 * How completely the sitemap walk read the sitemaps:
 * - `complete`: every sitemap it found was read, with no URL cap, walk deadline or child failure.
 * - `partial`: something was read, but a child failed, an entry point failed, or a cap or deadline stopped the walk.
 * - `unreadable`: the root sitemap(s) the site declared could not be read.
 */
export type SitemapReadState = "complete" | "partial" | "unreadable";

export interface SitemapDiscovery {
  discovered: SitemapData[];
  sources: { robotsTxt: string[]; commonLocations: string[] };
  totalUrls: number;
  orphanPages: string[];
  missingPages: string[];
  /**
   * How many orphan pages there were before `orphanPages` was cut to the
   * report's array cap, so a rule can still state the exact count
   * (repo#2320). Absent reads as the array's length. `missingPages` needs no
   * twin: it lists crawled pages, which the crawl's own page cap bounds.
   */
  orphanPagesTotal?: number;
  failed: SitemapFetchFailure[];
  /**
   * Discovery stopped before visiting every candidate location, so an empty
   * `discovered` is unknown rather than absent (squirrelscan/repo#1733).
   * Optional: absent reads as "the walk completed".
   */
  truncated?: boolean;
  /**
   * How completely the sitemaps were read. Absent reads as unknown (a crawl
   * stored before it was recorded), never as complete.
   */
  readState?: SitemapReadState;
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

// SecurityHeaders is now in ./storage.ts (re-exported above)

export interface HreflangTag {
  hreflang: string;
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

// Minimal SchemaCollection interface for cross-package use.
// Full class is in @squirrelscan/parser.
export interface SchemaCollectionLike {
  types: string[];
  valid: boolean;
  errors: string[];
  raw: string | null;
}

// Use SchemaCollectionLike as the cross-package type
export type { SchemaCollectionLike as SchemaCollection };

// Minimal ParsedPage for cross-package use (without DOM reference).
// Full type with Document is in @squirrelscan/parser.
export interface ParsedPage {
  meta: MetaData;
  h1: { count: number; texts: string[] };
  og: OpenGraphData;
  twitter: TwitterData;
  links: LinkData[];
  /**
   * `tel:`/`mailto:` anchors. Optional so parsed records serialized before this
   * field existed stay valid; readers must treat absent as "none declared".
   */
  contactLinks?: ContactLinkData[];
  images: ImageData[];
  headings: HeadingHierarchy;
  content: ContentAnalysis;
  schemas: SchemaCollectionLike;
  schema: SchemaData;
  // Visible (non-schema) author/date markup — hCard byline, entry-meta <time>.
  // Optional so deserialized/legacy parsed records without these stay valid.
  visibleAuthor?: string | null;
  visibleDatePublished?: string | null;
  visibleDateModified?: string | null;
  /**
   * `<link rel="alternate" hreflang>` annotations from the page markup, hrefs
   * resolved against the page URL, deduplicated and capped (#489). Optional so
   * parsed records serialized before this field existed stay valid; readers
   * must treat absent as "not extracted", which exempts nothing.
   */
  hreflangAlternates?: HreflangAlternate[];
  /**
   * The `lang` attribute of `<html>`, trimmed and clamped. Absent when the page declares none, and
   * on parsed records stored before the field existed. `schema/entity-conflicts` compares an
   * entity only between pages of one language (#2460).
   */
  htmlLang?: string;
  /**
   * The page classifier's answer for this page: page type and why it degraded, when it ran. Absent
   * when it did not (`--no-classifier`, `classifier.enabled = false`, or a parse stored before it
   * existed). `pageType` above is the schema and URL based label; this is the model's.
   */
  classification?: PageClassification;
  /**
   * Which classifier this page was parsed with: the model artifact's hash, the featurizer version
   * and the rules version (see `CLASSIFIER_RULES_VERSION`). Stamped whenever a classifier ran, even
   * when it returned no answer, so a page it could not classify still caches. A crawl that reuses an
   * unchanged page from its cache fetches it again when this differs from the running classifier, so
   * a model or rules change relabels the page (pub#841). Absent when no classifier ran.
   */
  classifierVersion?: string;
}

/** The crawler's name for an audit level: quick, surface or full (see audit-levels.ts). */
export type CoverageMode = AuditLevel;

// Per-website cloud-render override (#318): auto = engine decides, always =
// force browser render, never = plain HTTP fetch.
export type RenderMode = "auto" | "always" | "never";

// Websites list sort (#815). "name" compares title-or-domain
// case-insensitively; null score/issue-count always sorts last.
export type WebsiteSortField = "recent" | "name" | "score" | "issues";
export type WebsiteSortOrder = "asc" | "desc";

// ── Audit source / runner ──────────────────────────────────────────
// Where an audit was initiated from — surfaced in the dashboard. Derived from
// the storage-level `agent_runs.trigger` so the UI has a single, stable
// taxonomy regardless of internal trigger values.
export type AuditSource = "cli" | "cloud" | "scheduled" | "github";

/** Map a raw `agent_runs.trigger` value to a user-facing audit source. */
export function triggerToAuditSource(
  trigger: string | null | undefined
): AuditSource {
  switch (trigger) {
    case "cli":
      return "cli";
    case "scheduled":
      return "scheduled";
    case "github":
      return "github";
    // "api"/"observer" are dashboard-initiated; null/undefined = no linked run.
    // Any future/unknown trigger also falls through to "cloud" — the safe
    // default. (No console.warn here: this package runs in the browser bundle,
    // and a prod console spam isn't worth it. New triggers are added on the API
    // side, which is where a mapping gap should be caught.)
    default:
      return "cloud";
  }
}

// ── Agent-run lifecycle & org-sync `runs` delta ────────────────────

/**
 * Hosted agent-run status lifecycle. `queued` is a run waiting for a container slot that starts by
 * itself (#1665): the cloud has always stored it, but clients typed it away. It is not terminal.
 */
export type AgentRunStatus =
  | "queued"
  | "pending"
  | "running"
  | "completed"
  | "failed"
  | "cancelled";

/**
 * Statuses where a run is finished — it leaves live "running now" feeds and
 * worker-agent stops reconciling it. Typed `ReadonlySet<string>` so callers
 * holding a raw status string can `.has()` without a cast; the `Set<AgentRunStatus>`
 * literal still rejects typos at the definition.
 */
export const TERMINAL_AGENT_RUN_STATUSES: ReadonlySet<string> =
  new Set<AgentRunStatus>(["completed", "failed", "cancelled"]);

/**
 * The phases of an audit a person watching it sees, in the order a run goes through them. The CLI's
 * progress line and a hosted run's live progress use the same names.
 */
export const RUN_PHASES = [
  "crawling",
  "external-links",
  "cloud",
  "rules",
  "walk",
  "publishing",
  "complete",
] as const;
export type RunPhase = (typeof RUN_PHASES)[number];

/**
 * Raw worker and API stage names that all mean "the audit is done and the report is being assembled
 * and published". A hosted run shows them as the single `publishing` phase.
 */
export const PUBLISH_STAGE_RAW_PHASES: ReadonlySet<string> = new Set([
  "complete",
  "editor_summary",
  "publish-init",
  "publish-chunk",
  "publish-finalize",
  "publish-finalizing",
]);

/**
 * The phase a person watching a hosted run sees for a raw stage name. The raw publish-stage names
 * (`complete` included) collapse into `publishing`, `crawl` is `crawling`, any other known phase is
 * itself, and a name this version does not know is null.
 */
export function visiblePhaseOf(
  raw: string | null | undefined
): RunPhase | null {
  if (typeof raw !== "string") return null;
  if (PUBLISH_STAGE_RAW_PHASES.has(raw)) return "publishing";
  if (raw === "crawl") return "crawling";
  return isRunPhase(raw) ? raw : null;
}

/**
 * Events a run reports that are not a phase: they say something happened (memory was tight, the crawl
 * scope was cut) and must never replace the visible phase.
 */
export const RUN_NOTICES = ["memory_pressure", "crawl_scope"] as const;
export type RunNotice = (typeof RUN_NOTICES)[number];

export function isRunPhase(value: unknown): value is RunPhase {
  return (
    typeof value === "string" &&
    (RUN_PHASES as readonly string[]).includes(value)
  );
}

export function isRunNotice(value: unknown): value is RunNotice {
  return (
    typeof value === "string" &&
    (RUN_NOTICES as readonly string[]).includes(value)
  );
}

/**
 * The phase to show after a run reports `incoming` while `current` is showing. A phase replaces the
 * current one; a notice, a stage name this version does not know, an empty value or null leaves it
 * alone, so a notice cannot overwrite the phase.
 */
export function nextVisiblePhase(
  current: RunPhase | null,
  incoming: string | null | undefined
): RunPhase | null {
  return isRunPhase(incoming) ? incoming : current;
}

/**
 * Coarse org-sync `runs` oplog payload — produced by the api tee
 * (`buildRunEventChange`/`buildRunStatusChange`, #459), consumed by the
 * dashboard live-sync (#460). Partial delta merged by runId. `progress` is the
 * raw crawler progress event (`{fetched,total,…}`, worker-agent
 * postCrawlerProgress) — NOT the CLI `/progress` `progressRunSchema`
 * (`pagesFetched`/…).
 */
export interface RunSyncDelta {
  status?: AgentRunStatus;
  /** The visible phase of the run, never a notice (see {@link RunNotice} and {@link nextVisiblePhase}). */
  phase?: RunPhase | null;
  progress?: { fetched?: number; total?: number } | null;
}

// ── Organization & Plan types ──────────────────────────────────────

/**
 * `enterprise` is INTERNAL / invite-only (2026-08-28): it has no price, no
 * checkout, and never appears on pricing, marketing, docs, dashboard plan
 * pickers or CLI upsells. An admin assigns it from the admin dashboard. Public
 * surfaces must enumerate `SELF_SERVE_PLAN_IDS`, never `Object.keys(PLANS)`.
 *
 * `team_legacy` (squirrelscan/repo#5002) is the per-seat Team plan, kept for subscribers who bought it
 * before Team went flat; it is not self-serve and ranks with `team`. `business` is the tier above Team,
 * not self-serve (unlisted) until it is switched on.
 */
export type PlanId =
  | "free"
  | "starter"
  | "team"
  | "team_legacy"
  | "business"
  | "enterprise";
export type OrgRole = "owner" | "admin" | "editor" | "viewer" | "billing";

/** Stripe subscription billing interval. Annual prepays 12 months at the
 * price of 10 — credits are still granted MONTHLY (see credits:annual-monthly-grant). */
export type BillingInterval = "month" | "year";

/**
 * Cadence a website's recurring audit runs at. `SCHEDULE_FREQUENCIES` (plans.ts)
 * orders these most → least frequent, which is what makes "clamp a request the
 * plan does not allow down to the nearest one it does" a total function.
 */
export type ScheduledAuditFrequency = "daily" | "weekly" | "monthly";

export interface PlanDefinition {
  id: PlanId;
  name: string;
  priceMonthUsd?: number;
  /** Annual price (12 months prepaid at the cost of 10). Absent = no annual option. */
  priceYearUsd?: number;
  monthlyCredits: number;
  maxOrgs: number;
  maxWebsites: number;
  maxMembers: number;
  /**
   * A HIDDEN abuse cap on members for a plan whose `maxMembers` is -1 (sold as unlimited), like
   * `maxWebsites` is for websites: never surfaced in UI or marketing. Absent = no cap. Optional, so a
   * plan arriving over the wire from an older server reads as uncapped.
   */
  memberAbuseCap?: number;
  /**
   * Max cloud renders in flight per audit. The hosted runner holds a cloud
   * audit's renders to it, and an all-rendered crawl also runs exactly that
   * wide (squirrelscan/repo#2480). It also clamps the CLI's
   * `[cloud].render_concurrency` (schema max 10), client-side: the binary
   * fetches it from `GET /v1/credits` at crawl start.
   */
  renderConcurrency: number;
  /**
   * Recurring scheduled audits at all. The `audit:scheduled` handler skips —
   * and switches OFF — any schedule whose org lacks this, so it is the kill
   * switch for the whole capability, not a tier marker.
   *
   * Every plan carries it since #1704: the free tier's differentiator is now
   * CADENCE and BREADTH (`scheduleFrequencies` / `maxScheduledWebsites`), not
   * access. Never gate an upsell on this flag alone — a free org has it too;
   * gate on the two limits below.
   */
  scheduledCrawls: boolean;
  /**
   * How many websites in one org may have an ENABLED recurring audit schedule
   * at the same time. `-1` = uncapped (same sentinel as maxWebsites/maxMembers).
   *
   * Free is 1 (#1704): one weekly audit is the tier's recurring value, and a
   * second site is the upgrade. The cap counts ENABLED schedules, not
   * websites — a free org may register as many sites as the hidden
   * `maxWebsites` abuse cap allows and choose which single one recurs.
   *
   * OPTIONAL on purpose, like `balance.unlimited` above and for the same
   * reason: a `PlanDefinition` does not only come from `PLANS`, it also arrives
   * over the wire as `CreditsResponse.plan`, which cloud-client hands back as a
   * plain-JSON cast. That cast is additive-safe but NOT subtractive-safe, so a
   * CLI built against this file and talking to an older (or rolled-back) server
   * would hold a type promising a field that is simply absent at runtime.
   * Never read it directly — go through `resolvePlanScheduleLimits`, which
   * degrades an absent value to the free tier's limits rather than `undefined`.
   */
  maxScheduledWebsites?: number;
  /**
   * Cadences this plan may schedule at, as a subset of `SCHEDULE_FREQUENCIES`.
   *
   * A request outside the list is CLAMPED down to the nearest allowed cadence
   * (`clampScheduleFrequency`), never rejected — the same clamp-and-notify rule
   * the per-audit page ceiling uses. Free omits `daily` (#1704): a daily audit
   * would exhaust the 500-credit monthly grant in a week, so weekly is the
   * cadence the grant actually funds and daily is the upgrade.
   *
   * OPTIONAL for the same version-skew reason as `maxScheduledWebsites` above,
   * and with the same rule: read it through `resolvePlanScheduleLimits`, never
   * directly. An absent list degrading to `undefined` would turn every
   * `.includes(...)` on a stale server's response into a crash.
   */
  scheduleFrequencies?: readonly ScheduledAuditFrequency[];
  /**
   * Raw per-plan cloud-audit page ceiling (#1028 ladder: Free 500 / Pro 2,000 /
   * Team 10,000 / Enterprise 10,000). This is the plan's OWN allowance, not the
   * effective runtime ceiling — hosted dispatch sites clamp it further to
   * `REPORT_LIMITS.maxPages`, the report/publish ingest cap. Every ladder value
   * is at or under that cap today, so nothing is silently clamped; the
   * `Math.min` in `planMaxPages()` stays as the backstop for the case where the
   * ingest cap is lowered without the ladder following.
   *
   * The ladder is bounded by container MEMORY, not by pricing: a 10,000-page
   * audit retains ~4.4 GB, which fits the paid standard-4 class (#1869) and not
   * free's 4 GiB. Local CLI audits are UNAFFECTED — they use MAX_PAGES_CAP
   * regardless of plan.
   */
  maxPagesPerAudit: number;
  /**
   * Per-website custom HTTP request headers (e.g. Web Bot Auth signatures)
   * applied to cloud audits (#494). Paid-plan upsell: the settings route rejects
   * free orgs with 403 `upgrade_required`, and `resolveWebsiteRunConfig` never
   * forwards stored headers for a non-capable plan (defense in depth).
   */
  customHeaders: boolean;
  /**
   * Per-website broken link alerts (squirrelscan/repo#2772): after a cloud
   * audit, an alert lists the broken links that were not in the previous
   * audit. Only links confirmed broken count, never ones that could not be
   * verified. A website on a plan with the flag has them on until its owner
   * turns them off; the cloud settings route refuses to switch them on for a
   * plan without it (403 `upgrade_required`). A feature flag only: it changes
   * no price and no credit charge. Read off a server that predates it (absent
   * over the wire), it is `undefined`, which reads as false.
   */
  brokenLinkAlerts: boolean;
  /**
   * Credits are not metered for this plan: no debit is ever rejected for
   * insufficient funds and `credit_balances` is never mutated. Every debit,
   * credit, refund and grant is still WRITTEN to `credit_ledger` exactly as it
   * would be on a metered plan (same entry_type/amount/feature/units/
   * idempotency key) with `metadata.accounting = "unlimited"`, so usage stays
   * fully accounted for later invoicing. The stored balance is therefore FROZEN
   * while the org is on such a plan and resumes from that frozen value if the
   * org moves back to a metered plan.
   *
   * `false`/absent = normal metered billing.
   */
  unlimitedCredits: boolean;
  /**
   * The plan can be bought by the customer without talking to us. Public
   * surfaces (pricing page, dashboard plan comparison / upgrade funnel, CLI
   * upsells, checkout) must enumerate only self-serve plans; a non-self-serve
   * plan is admin-assigned and invisible to end users.
   */
  selfServe: boolean;
  /**
   * Per-seat pricing (#625). Since squirrelscan/repo#5002 only `team_legacy` sets it: the grandfathered
   * per-seat Team subscription, whose monthly grant is pooled as `seats * includedCreditsPerSeat` and
   * whose Stripe quantity tracks seats with a `minSeats` floor. `undefined` = flat pricing (every other
   * plan, the flat Team included).
   */
  perSeat?: {
    priceMonthUsd: number;
    /** Annual per-seat price (12 months prepaid at the cost of 10). */
    priceYearUsd?: number;
    includedCreditsPerSeat: number;
    minSeats: number;
  };
}

export interface Organization {
  id: string;
  name: string;
  slug: string;
  planId: PlanId;
  avatarUrl: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface OrgMember {
  id: string;
  orgId: string;
  userId: string;
  role: OrgRole;
  createdAt: string;
  updatedAt: string;
}

export interface OrgInvite {
  id: string;
  orgId: string;
  email: string;
  role: OrgRole;
  invitedBy: string;
  acceptedAt: string | null;
  expiresAt: string;
  createdAt: string;
}

export interface SecurityAnalysis {
  isHttps: boolean;
  hasMixedContent: boolean;
  mixedContentUrls: string[];
  insecureFormActions: string[];
  headers: SecurityHeaders;
  httpToHttpsRedirect: boolean;
}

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
  depth: number;
}

export interface EnhancedImageData extends ImageData {
  format: string | null;
  hasLazyLoading: boolean;
  hasSrcset: boolean;
  hasSizes: boolean;
  isDecorativeAlt: boolean;
  filenameQuality: "good" | "generic" | "random";
  inFigure: boolean;
  hasFigcaption: boolean;
}

export interface CWVHints {
  largeImagesWithoutPreload: string[];
  imagePreloadUrls: string[];
  renderBlockingResources: string[];
  fontsWithoutSwap: string[];
  missingPreconnect: string[];
  imagesWithoutDimensions: string[];
  iframesWithoutDimensions: string[];
  largeScripts: { src: string; size?: number }[];
  thirdPartyScripts: string[];
  preloadTags: string[];
  prefetchTags: string[];
  preconnectTags: string[];
  dnsPrefetchTags: string[];
  asyncScripts: number;
  deferScripts: number;
  blockingScripts: number;
  totalScripts: number;
}

// ── Issues & Recommendations ──────────────────────────────────────

export type CommentType = "user" | "recommendation" | "review";

export interface IssueComment {
  id: string;
  issueId: string;
  userId: string | null;
  type: CommentType;
  body: string;
  metadata: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}

export type IssueStatus = "open" | "in_progress" | "resolved" | "dismissed";
export type IssueSeverity = "critical" | "high" | "medium" | "low";
export type IssueSource = "audit" | "recommendation";
export type IssueEffort = "quick-win" | "moderate" | "significant";

export interface Issue {
  id: string;
  number: number;
  websiteId: string;
  userId: string;
  orgId: string | null;
  assignedTo: string | null;
  ruleId: string | null;
  auditId: string | null;
  runId: string | null;
  source: IssueSource;
  status: IssueStatus;
  severity: IssueSeverity;
  category: string;
  title: string;
  description: string;
  impact: string | null;
  recommendation: string | null;
  platformGuide: string | null;
  platform: string | null;
  affectedPages: string[] | null;
  occurrences: number;
  firstDetectedAt: string;
  lastDetectedAt: string | null;
  resolvedAt: string | null;
  fixRunId: string | null;
  fixPrUrl: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}

export interface RecommendationSummary {
  overview: string;
  topPriorities: string[];
  estimatedEffort: string;
}

export interface RecommendationOutput {
  summary: RecommendationSummary;
  issues: Array<{
    ruleId: string | null;
    severity: IssueSeverity;
    title: string;
    description: string;
    impact: string;
    recommendation: string;
    platformGuide: string;
    effort: IssueEffort;
  }>;
}
