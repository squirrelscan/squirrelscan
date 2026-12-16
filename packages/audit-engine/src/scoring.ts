// Health Score calculation with dynamic rebalancing
// Scores based ONLY on enabled rules - disabled rules don't affect score

import type {
  AuditFailureDetail,
  AuditFailureReasonCode,
  AuditStatus,
  CheckResult,
  CheckTallies,
  HealthScore,
  CategoryScore,
  GroupScore,
  NotApplicableCategory,
  RuleGroup,
  SiteMetadata,
  SitePageRecord,
} from "@squirrelscan/core-contracts";
// `/types` not the barrel: the barrel makes a type-only import pull every rule
// module's types, surfacing their linkedom DOM-typing quirks under a consumer's
// tsconfig (e.g. the API Worker). types.ts is the leaf type module. (#195)
import type { RuleRunResult } from "@squirrelscan/rules/types";

import {
  displayCategoryApplies,
  hasCommerceSignals,
  type CommerceSignalInput,
} from "@squirrelscan/core-contracts";
import { unpackComponentOccurrences } from "@squirrelscan/core-contracts/component-evidence";
import {
  auditFailureDetail,
  auditFailureReasonText,
} from "@squirrelscan/core-contracts/failure-reason";
import { RESOLUTION_ANY_CHECK } from "@squirrelscan/core-contracts/resolution";
import {
  getScoreGrade,
  getScoreColor,
} from "@squirrelscan/core-contracts/scoring";
import { unpackSiteResourceOccurrences } from "@squirrelscan/core-contracts/site-resource-evidence";
import {
  wafBlockReason,
  type WafBlockedPage,
} from "@squirrelscan/core-contracts/waf-block";
// Import the category-name helper from the `/categories` subpath, NOT the
// `@squirrelscan/rules` barrel: the barrel re-exports every rule module (which
// pull linkedom + node builtins), so importing it here would drag those into
// the API Worker bundle. categories.ts is leaf-clean. (#195)
import {
  DISPLAY_CATEGORIES,
  DISPLAY_CATEGORY_IDS,
  type DisplayCategory,
  displayCategoryOf,
  getCategoryGroup,
  getGroupName,
  groupOverrideOf,
  GROUP_CODES,
} from "@squirrelscan/rules/categories";
import {
  SCORING_CURVE_EXPONENT,
  SCORE_SCALE,
  PENALTY_NO_ROBOTS_TXT,
  PENALTY_ROBOTS_BLOCKS_ALL,
  PENALTY_NO_SITEMAP,
  RULE_ID_ROBOTS_TXT,
  RULE_ID_SITEMAP_EXISTS,
  CHECK_NAME_ROBOTS_DISALLOW,
  CHECK_NAME_ROBOTS_EXISTS,
  CHECK_NAME_SITEMAP_EXISTS,
  ISSUE_PENALTY_THRESHOLD,
  ISSUE_PENALTY_WARNING_WEIGHT,
  ISSUE_PENALTY_FAIL_WEIGHT,
  ISSUE_PENALTY_SCALE,
  ISSUE_PENALTY_MAX,
  ISSUE_PENALTY_ITEM_CAP,
  ISSUE_PENALTY_SHARED_CAP,
} from "@squirrelscan/utils/constants";
import { isRateLimitStatus } from "@squirrelscan/utils/rate-limit";

// Scoring context - expects RuleRunResult with meta.category
export interface ScoringContext {
  results: Map<string, RuleRunResult>;
  /**
   * The run's resolved Stage-0 site profile. Decides which display categories apply (Commerce is
   * scored for ecommerce and marketplace sites only). Absent or low confidence: `commerce` and the
   * results decide, and Commerce is Not applicable without a signal.
   */
  siteMetadata?: SiteMetadata;
  /**
   * What the engine can see of the site, used only when there is no usable `siteMetadata`: Commerce
   * is scored when it finds an ecommerce platform, Product data or cart and checkout URLs, and is Not
   * applicable otherwise. Product data and cart URLs are also read from `results`.
   */
  commerce?: CommerceSignalInput;
}

// ============================================
// SMART AUDITS — UNION SCORING (#110)
// ============================================

/** A carried finding (issue on an un-crawled, still-active page). */
export interface CarriedFinding {
  normalizedUrl: string;
  ruleId: string;
  checkName: string;
  /** "fail" | "warn" — carried findings are always issues, never passes. */
  status: string;
  message: string;
  value?: string | number | null;
  expected?: string | number | null;
  /**
   * JSON `{ items?, details?, pages? }` captured when the finding was first
   * recorded — replayed onto the union check so a carried finding renders with
   * the SAME per-item detail as a fresh one.
   */
  payload?: string | null;
  /**
   * (#1652) The finding's page has never been rendered by ANY audit of the site,
   * so no earlier run observed it. The replayed union check is stamped
   * `provenance: "unrendered"` here, which keeps the downstream carried-tagging
   * pass (CLI `tagCarriedCheck` / the hosted `applyUnionToReport`) from
   * relabelling it "carried" — both preserve an already-set provenance.
   */
  neverRendered?: boolean;
  /**
   * (#1876) When set, {@link carriedFindingToCheck} stamps the replayed check
   * `provenance: "carried"` + this `lastSeenAt` itself, instead of leaving the
   * caller to do it from a `${url}|${rule}|${check}` → lastSeenAt map.
   *
   * WHY IT MOVED: that map is one entry per carried finding, so a partial
   * re-audit of a site with tens of thousands of open findings has to build tens
   * of thousands of entries to tag a report that keeps a bounded sample of them.
   * Stamping at construction is the same information carried by the object that
   * needs it. Left undefined by the sampled path, where the caller's tagging pass
   * still runs and the map is bounded by the run.
   */
  lastSeenAt?: number;
}

/**
 * (#1876) The carried half of the union, pre-indexed and BOUNDED, for callers that
 * cannot hold the carried findings themselves.
 *
 * The complete-store finalize scores from tallies and uses the union map only as
 * the report body, so it folds carried findings into a per-rule sample as they
 * stream and hands the result over through this. `carriedFindings` stays the input
 * for the sampled path, where the union IS the score and is bounded by the run.
 */
export interface CarriedUnionSource {
  /** Rules with at least one carried finding (page-scope ones matter). */
  ruleIds(): Iterable<string>;
  /** The carried checks to replay into the union for a rule — already bounded. */
  checksFor(ruleId: string): readonly CheckResult[];
  /** How many pages in `carriedPageUrls` have a carried finding for this rule.
   *  `carriedPageUrls.size` minus this is the clean-carried pass count. */
  dirtyCarriedPageCount(ruleId: string): number;
  /**
   * (repo#3360) The carried pages' pass count for a rule, when the source models
   * more than one check per page (see {@link MergedScoringInput.carriedChecksPerPage}).
   * Absent: `carriedPageUrls.size` minus the dirty pages, one pass per clean page.
   */
  carriedPasses?(ruleId: string): number;
}

/**
 * (#497) A set of normalized page URLs as the union scorers read one: its size,
 * membership, and a walk in order. A `Set<string>` is one; the streaming merge
 * passes a view over the site's prior pages instead of copying them, so `has`
 * answers for that view's members only (a page known only from this run is not
 * carried, and is not in it).
 */
export interface PageUrlSet extends Iterable<string> {
  readonly size: number;
  has(normalizedUrl: string): boolean;
}

/** Minimal rule meta the union scorer needs. */
export interface UnionRuleMeta {
  meta: RuleRunResult["meta"];
}

export interface MergedScoringInput {
  /** Fresh rule results for THIS run (already correct for crawled pages). */
  freshResults: Map<string, RuleRunResult>;
  /** Issues on un-crawled, still-active pages carried forward from the store. */
  carriedFindings: CarriedFinding[];
  /** Normalized URLs of pages carried forward (un-crawled but still active). */
  carriedPageUrls: PageUrlSet;
  /** ruleId -> meta for rules absent from `freshResults` (carried-only rules). */
  ruleMetaIndex: Map<string, RuleRunResult["meta"]>;
  /** (#1876) Bounded pre-indexed carried side. When present it REPLACES
   *  `carriedFindings` entirely — pass `[]` for that. */
  carriedSource?: CarriedUnionSource;
  /**
   * (repo#3360) How many checks a page-scope rule evaluates on one page: a rule
   * with two check names (`img-alt`, `img-alt-empty`) scores two checks per page in
   * the full audit, so a carried page owes it that many. A carried page then earns
   * one pass for each of those names it holds no failing or warning row for.
   * Absent or 1: one pass per clean page, as before.
   */
  carriedChecksPerPage?: (ruleId: string) => number;
  /**
   * (pub#2099) Per rule, the (carried page, check) pairs the run that last crawled
   * the page did not evaluate there: {@link countCarriedNotEvaluated} over the
   * pages' {@link SitePageRecord.notEvaluated}. A full audit scores such a check on
   * the page neither way, so the carried pages earn that many fewer passes (the
   * rule's total clamped at 0). A record never names a check its page holds a row
   * for, so the count comes off without reading rows, and the materialized path
   * and the chunked fold take off the same figure. Absent: nothing recorded (rows
   * written before the record existed), every page scores as before.
   * Read by the materialized path only: with {@link carriedSource} the source
   * counts the carried passes itself.
   */
  carriedNotEvaluated?: ReadonlyMap<string, number>;
}

/**
 * (pub#2099) Count the recorded not-evaluated checks of the carried pages, per
 * rule: one per `${ruleId}|${checkName}` entry of a page in `carriedPageUrls`,
 * reading each url's last row (as the merge session does for a url listed twice).
 * A row without the record counts nothing. Bounded by the site's pages, which the
 * caller already holds.
 */
export function countCarriedNotEvaluated(
  pages: readonly SitePageRecord[],
  carriedPageUrls: PageUrlSet
): Map<string, number> {
  const last = new Map<string, SitePageRecord>();
  for (const p of pages) last.set(p.normalizedUrl, p);
  const counts = new Map<string, number>();
  for (const [url, p] of last) {
    if (
      !p.notEvaluated ||
      p.notEvaluated.length === 0 ||
      !carriedPageUrls.has(url)
    )
      continue;
    for (const key of new Set(p.notEvaluated)) {
      // A rule id never holds the separator; a check name may.
      const sep = key.indexOf("|");
      if (sep <= 0 || key.slice(sep + 1) === RESOLUTION_ANY_CHECK) continue;
      const ruleId = key.slice(0, sep);
      counts.set(ruleId, (counts.get(ruleId) ?? 0) + 1);
    }
  }
  return counts;
}

/**
 * Build a `Map<ruleId, RuleRunResult>` over the UNION of active pages so a
 * partial re-audit never inflates the score.
 *
 * Strategy: start from the fresh per-page results (correct denominators + pass
 * counts for crawled pages), then for every page-scope rule add, per carried
 * page, either the carried fail/warn check or a synthetic `pass` check. The
 * synthetic passes keep the rule's pass-ratio DENOMINATOR covering the whole
 * union — without them, dropping the clean carried pages would let a partial
 * re-audit drift the score. Carried fails are appended exactly once (carried
 * pages are never in `freshResults`), so there is no double-penalty.
 *
 * Site-scope rules are page-independent — their fresh checks pass through
 * unchanged (a site rule runs over whatever pages this run crawled).
 */
/**
 * Replay ONE carried finding as a union check. Extracted so the bounded
 * complete-store fold (#1873) builds carried checks with byte-identical shape to
 * the materialized union built here — the two must stay one construction, or the
 * two scoring paths diverge on carried detail.
 *
 * The captured payload (items/details/pages) is replayed so a carried finding
 * renders with the same per-item detail as a fresh one. (#1652) The
 * never-rendered case is stamped HERE, at the one place a union check is
 * created, so every consumer (report rendering, the hosted rescore, issue-sync)
 * inherits it without a second lookup — and deliberately WITHOUT `lastSeenAt`:
 * nothing has ever observed this finding, so there is no date to show.
 */
export function carriedFindingToCheck(
  f: CarriedFinding,
  normalizedUrl: string
): CheckResult {
  const payload = parseCarriedPayload(f.payload);
  const carriedOccurrences = unpackComponentOccurrences(
    payload.componentOccurrences
  );
  const carriedResources = unpackSiteResourceOccurrences(
    payload.siteResourceOccurrences
  );
  return {
    name: f.checkName,
    status: f.status === "fail" ? "fail" : "warn",
    // (#1881) Restore the parent check's page-level text for an item row, so the
    // replayed union check renders exactly as it did before item rows became
    // item-scoped. Report grouping keys on the message, so reading the item's own
    // text here would split one carried aggregate into one group per item. `m`
    // is the sole marker (see reconstructRuleChecks): when it is present the
    // row's own value/expected are null by construction, so an absent `v`/`e`
    // means the source check carried none.
    message: payload.m ?? f.message,
    pageUrl: normalizedUrl,
    value: (payload.m !== undefined ? payload.v : f.value) ?? undefined,
    expected: (payload.m !== undefined ? payload.e : f.expected) ?? undefined,
    // Arrays only: a corrupt non-iterable value would throw in foldGroup (#504).
    ...(Array.isArray(payload.items) ? { items: payload.items } : {}),
    ...(payload.details ? { details: payload.details } : {}),
    ...(payload.pages ? { pages: payload.pages } : {}),
    ...(carriedOccurrences ? { componentOccurrences: carriedOccurrences } : {}),
    ...(payload.componentEvidence
      ? { componentEvidence: payload.componentEvidence }
      : {}),
    ...(carriedResources ? { siteResourceOccurrences: carriedResources } : {}),
    ...(payload.siteResourceEvidence
      ? { siteResourceEvidence: payload.siteResourceEvidence }
      : {}),
    // Key ORDER matters: the sampled path's caller ASSIGNS provenance then
    // lastSeenAt after this returns, so stamping them last here serializes
    // identically to a check the caller tagged (#1876).
    ...(f.neverRendered
      ? { provenance: "unrendered" as const }
      : f.lastSeenAt !== undefined
        ? { provenance: "carried" as const, lastSeenAt: f.lastSeenAt }
        : {}),
  };
}

/**
 * (repo#3360) Carried rows that repeat a check a page already has a row for.
 *
 * `flattenChecks` stores one row per item of a multi-item check (12 images
 * missing alt = 12 rows), and the replay builds one check per row. The full audit
 * counted that as ONE failed check on the page with 12 items, so every row after
 * the first of a (check name, status) on a page is a continuation: it still adds
 * its item units to the density penalty, but it is not another check in the pass
 * ratio. Kept in a WeakSet so a replayed check serializes exactly as before.
 */
const CARRIED_CONTINUATIONS = new WeakSet<CheckResult>();

/**
 * Mark the continuation rows among ONE page's carried checks for ONE rule, in
 * replay order. Every carried replay site calls this once per (page, rule), so
 * the materialized union, the streaming fold and the untouched aggregate count
 * the same checks.
 */
export function markCarriedContinuations(checks: readonly CheckResult[]): void {
  if (checks.length < 2) return;
  const seen = new Set<string>();
  for (const check of checks) {
    // NUL delimiter: cannot appear in a check name.
    const key = `${check.name}\u0000${check.status}`;
    if (seen.has(key)) CARRIED_CONTINUATIONS.add(check);
    else seen.add(key);
  }
}

/** Whether `check` is a carried continuation row (see {@link markCarriedContinuations}). */
export function isCarriedContinuation(check: CheckResult): boolean {
  return CARRIED_CONTINUATIONS.has(check);
}

/**
 * A copy of a carried check scored as a failure, still a continuation when the
 * original was: the conversion changes the status a row is counted under, not
 * how many checks the page's rows are.
 */
export function carriedCheckAsFailure(check: CheckResult): CheckResult {
  const out: CheckResult = { ...check, status: "fail" };
  if (CARRIED_CONTINUATIONS.has(check)) CARRIED_CONTINUATIONS.add(out);
  return out;
}

export function buildScoringResultsFromMerged(
  input: MergedScoringInput
): Map<string, RuleRunResult> {
  const {
    freshResults,
    carriedFindings,
    carriedPageUrls,
    ruleMetaIndex,
    carriedSource,
  } = input;
  const checksPerPage = input.carriedChecksPerPage;

  // Clone fresh results (don't mutate the caller's map / arrays). Preserve any
  // incoming `syntheticPassCount`: the #1023 complete-store reconstruction folds
  // fresh crawled-clean pages into it (rather than materializing pass checks),
  // and the carried-clean count below ADDS to it. Normal (sample) callers never
  // set it, so this is a no-op there.
  const union = new Map<string, RuleRunResult>();
  for (const [ruleId, result] of freshResults) {
    union.set(ruleId, {
      meta: result.meta,
      checks: [...result.checks],
      ...(result.syntheticPassCount !== undefined
        ? { syntheticPassCount: result.syntheticPassCount }
        : {}),
    });
  }

  // Index carried findings by (ruleId -> normalizedUrl -> findings). Skipped when
  // the caller supplied a pre-indexed bounded source (#1876).
  const carriedByRule = new Map<string, Map<string, CarriedFinding[]>>();
  if (!carriedSource) {
    for (const f of carriedFindings) {
      let byUrl = carriedByRule.get(f.ruleId);
      if (!byUrl) {
        byUrl = new Map();
        carriedByRule.set(f.ruleId, byUrl);
      }
      const list = byUrl.get(f.normalizedUrl) ?? [];
      list.push(f);
      byUrl.set(f.normalizedUrl, list);
    }
  }

  // Every page-scope rule that exists this run OR carried a finding applies to
  // the full carried-page set (page rules run on every page).
  const pageScopeRuleIds = new Set<string>();
  for (const [ruleId, result] of union) {
    if (result.meta.scope === "page") pageScopeRuleIds.add(ruleId);
  }
  for (const ruleId of carriedSource?.ruleIds() ?? carriedByRule.keys()) {
    const meta = union.get(ruleId)?.meta ?? ruleMetaIndex.get(ruleId);
    if (meta?.scope === "page") pageScopeRuleIds.add(ruleId);
  }

  for (const ruleId of pageScopeRuleIds) {
    let result = union.get(ruleId);
    if (!result) {
      const meta = ruleMetaIndex.get(ruleId);
      if (!meta) continue; // unknown rule — skip rather than fabricate scoring
      result = { meta, checks: [] };
      union.set(ruleId, result);
    }
    const carriedForRule = carriedByRule.get(ruleId);
    // Replay EVERY carried finding for this rule, regardless of whether its page
    // is in `carriedPageUrls`. A carried finding is an active open finding on a
    // known page; its inclusion in the union must not depend on the page being
    // un-crawled. Pre-#1167 every carried finding sat on an un-crawled page (⊆
    // carriedPageUrls), so this was equivalent to the old carriedPageUrls-gated
    // replay — but #1167 publish page-sampling can carry a finding on a page that
    // WAS crawled (still failing, but clipped out of the check's page sample). If
    // the replay were gated on carriedPageUrls (which excludes crawled pages) that
    // finding would persist open in storage yet vanish from the union score,
    // report, and issue-sync — re-inflating exactly the score #1167 protects.
    if (carriedSource) {
      // Already built and already bounded — the caller replayed each carried
      // finding as it streamed and kept a per-rule sample.
      for (const check of carriedSource.checksFor(ruleId))
        result.checks.push(check);
    } else if (carriedForRule) {
      for (const [url, findings] of carriedForRule) {
        const replayed = findings.map((f) => carriedFindingToCheck(f, url));
        markCarriedContinuations(replayed);
        for (const check of replayed) result.checks.push(check);
      }
    }
    // Clean carried pages — carried pages with NO finding for this rule count
    // toward the pass-ratio DENOMINATOR. Folded to a count (not one synthetic
    // "pass" CheckResult per page) so a partial re-audit of a large site can't
    // materialize (page-scope rules × thousands of carried pages) pass objects and
    // OOM the Worker (#918). calculateHealthScore adds syntheticPassCount to
    // passed+total. Only carriedPageUrls (un-crawled active pages) are eligible —
    // a crawled page's pass/fail is already counted by its fresh (or replayed
    // carried) check, so it must not also count here.
    // (#1876) Counted, not enumerated, when the caller pre-indexed: it tracked how
    // many carried pages have a finding for the rule as they streamed, and
    // |carriedPageUrls| minus that is the same set difference.
    let cleanCarriedPasses = 0;
    const perPage = Math.max(1, Math.floor(checksPerPage?.(ruleId) ?? 1));
    if (carriedSource) {
      cleanCarriedPasses =
        carriedSource.carriedPasses?.(ruleId) ??
        carriedPageUrls.size - carriedSource.dirtyCarriedPageCount(ruleId);
    } else {
      for (const url of carriedPageUrls) {
        const findings = carriedForRule?.get(url);
        if (!findings || findings.length === 0) {
          cleanCarriedPasses += perPage;
        } else if (perPage > 1) {
          // (repo#3360) Each check name the page holds no row for passed there.
          cleanCarriedPasses +=
            perPage - new Set(findings.map((f) => f.checkName)).size;
        } else {
          // One check per page: a page with a row has no pass left.
        }
      }
      // (pub#2099) No pass for a check the page's last crawl did not evaluate.
      cleanCarriedPasses -= input.carriedNotEvaluated?.get(ruleId) ?? 0;
      if (cleanCarriedPasses < 0) cleanCarriedPasses = 0;
    }
    // ADD to any fresh-clean count the reconstruction stamped (#1023), rather
    // than overwrite — a complete-store re-audit has BOTH fresh crawled-clean
    // passes and carried-clean passes, and the union denominator must count both.
    const totalSyntheticPasses =
      (result.syntheticPassCount ?? 0) + cleanCarriedPasses;
    if (totalSyntheticPasses > 0)
      result.syntheticPassCount = totalSyntheticPasses;
  }

  return union;
}

interface CarriedPayload {
  items?: CheckResult["items"];
  details?: CheckResult["details"];
  pages?: CheckResult["pages"];
  /** (#1881) Parent check's PAGE-LEVEL message/value/expected, stashed by
   * `flattenChecks` because an item row's own columns describe the ITEM (so its
   * fingerprint follows the defect, not the page's item count). Absent on
   * pre-#1881 rows and on whole-check rows, whose columns already hold the
   * page-level text. */
  m?: string;
  v?: string;
  e?: string;
  /** (#2307) Component evidence stashed by `flattenChecks` on the owning item
   * row. Carried replay must restore it, or a page carried from an earlier
   * audit renders without the evidence a freshly crawled page shows. */
  componentOccurrences?: unknown;
  componentEvidence?: CheckResult["componentEvidence"];
  /** (#2341) Resource evidence, stashed the same way and restored for the same
   * reason: a carried page must group into the same shared-bundle unit a freshly
   * crawled one does, or the unit's page count silently shrinks on a partial
   * re-audit and reports a narrower fix than the site actually needs. */
  siteResourceOccurrences?: unknown;
  siteResourceEvidence?: CheckResult["siteResourceEvidence"];
}

/** Safely parse a carried finding's stored payload JSON. */
function parseCarriedPayload(payload?: string | null): CarriedPayload {
  if (!payload) return {};
  try {
    const parsed = JSON.parse(payload) as CarriedPayload;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

// Calculate earned weight for a rule's checks
// Returns -1 for fully-skipped rules (should be excluded from scoring)
// `advisory` (severity "info" rules): warn checks surface in the report as
// recommendations but are score-neutral — only fails count against the score.
// `syntheticPasses` (#918): carried-clean passes counted, not materialized.
function calculateRuleScore(
  checks: CheckResult[],
  advisory = false,
  syntheticPasses = 0
): number {
  // no checks AND no carried-clean passes = exclude from scoring
  if (checks.length === 0 && syntheticPasses === 0) return -1;

  let passed = 0;
  let total = 0;

  for (const check of checks) {
    // Skipped and info checks don't count toward score
    if (check.status === "skipped" || check.status === "info") continue;
    if (advisory && check.status === "warn") continue;
    if (isCarriedContinuation(check)) continue;

    total++;
    if (check.status === "pass") {
      passed += 1;
    } else if (check.status === "warn") {
      passed += 0.5; // warnings count as half
    }
    // fail = 0
  }

  // Carried-clean synthetic passes (#918): counted, not materialized — each is
  // one ordinary pass on a clean carried page (+1 passed, +1 total). Equivalent
  // to pushing N "carried (clean)" pass checks, without the per-page objects.
  passed += syntheticPasses;
  total += syntheticPasses;

  // If only skipped/info checks (and no synthetic passes), exclude from scoring
  return total > 0 ? passed / total : -1;
}

// Apply scoring curve to compress high scores
// Scores are normalized to 0-1 range, curved via exponential function, then scaled back to SCORE_SCALE
function applyScoringCurve(baseScore: number): number {
  const normalized = baseScore / SCORE_SCALE; // Normalize to 0-1 range
  const curved = Math.pow(normalized, SCORING_CURVE_EXPONENT);
  return Math.round(curved * SCORE_SCALE); // Scale back to SCORE_SCALE range
}

// Per-bucket issue tally: check-level counts (for display / roll-up) plus
// item-aware issue UNITS (for the density penalty). warnUnits/failUnits equal
// warnings/failed when no check carries `items[]`, so behavior is unchanged
// for item-less checks. (#683)
// Exported (#1021) so the streaming rules loop can fold per-page results into
// per-rule tallies with the EXACT same item-aware math, then score from those
// tallies via `calculateHealthScoreFromTallies` — byte-identical to scoring the
// fully-materialized checks array. Item semantics documented on addChecksToTally.
export interface IssueTally {
  passed: number;
  warnings: number;
  failed: number;
  warnUnits: number;
  failUnits: number;
  /**
   * (#2256) The part of `warnUnits` / `failUnits` that comes from findings the
   * checks themselves mark as ONE shared component (observed, groupable
   * component evidence: a header logo link, a footer icon). A SUBSET of the
   * totals above, never extra. The density penalty caps what this part can
   * weigh, see {@link calculateIssueDensityPenalty}. Absent reads as 0.
   */
  sharedWarnUnits?: number;
  sharedFailUnits?: number;
}

export function emptyTally(): IssueTally {
  return { passed: 0, warnings: 0, failed: 0, warnUnits: 0, failUnits: 0 };
}

// (#2256) A check is "shared chrome" when every occurrence of component evidence
// it carries is an observed, groupable one: the same predicate the report's
// fix-once groups use for a cross-page component. A check with no evidence, or
// with any uncertain or page-scoped occurrence, stays an ordinary per-page issue.
function isSharedComponentCheck(check: CheckResult): boolean {
  const occurrences = check.componentOccurrences;
  if (!occurrences || occurrences.length === 0) return false;
  return occurrences.every(
    (o) => o.groupable === true && o.confidence === "observed"
  );
}

// (#2304) The non-owning item row of a multi-item check: no occurrences and a
// `sibling-row` marker. The owning row of the same key decides sharedness.
function isSiblingRow(check: CheckResult): boolean {
  return (
    (check.componentOccurrences?.length ?? 0) === 0 &&
    check.componentEvidence?.reason === "sibling-row"
  );
}

// Add ONE rule's checks to a tally.
//
// FAIL units are item-aware: a failed check contributes its `items[]` count
// (e.g. 50 unnamed buttons on a page), floored at 1, capped per
// (checkName, pageUrl) GROUP by ISSUE_PENALTY_ITEM_CAP — not per check — so one
// pathological page can't zero a bucket AND a fresh multi-item check caps
// identically to its smart-audit carried form, which `flattenChecks` explodes
// into one finding row per item and `buildScoringResultsFromMerged` replays as
// one check per item. That keeps a partial re-audit's score in lockstep with
// the full audit. (#683)
//
// WARN units are check-level (one distinct (checkName, pageUrl) = 1 unit,
// regardless of item volume): the #683 complaint is about ERRORS reading green;
// making warnings item-aware let a single many-item warning (e.g. CSP hints on
// every page) drag a zero-error category to red. Distinct-key counting (not raw
// check counting) keeps the same carried-form symmetry as fails.
//
// Most rules truncate `items` to ~10 and record the true remainder as
// `details.additional` (e.g. button-name: 50 unnamed buttons → 10 items +
// additional: 40), so units must include it or a11y-heavy pages — the exact
// family behind #683 — undercount. `additional` is summed as a per-key MAX,
// not per check: the carried form replays one row per item, each copying the
// ORIGINAL check's details, so summing would count the remainder once per row
// while the fresh form counts it once.
//
// Called once per rule, so keys are naturally rule-scoped (no cross-rule
// checkName collisions).
function checkAdditional(check: CheckResult): number {
  const extra = check.details?.additional;
  return typeof extra === "number" && Number.isFinite(extra) && extra > 0
    ? Math.floor(extra)
    : 0;
}

// `advisory` mirrors calculateRuleScore: warn checks in severity-"info" rules
// are recommendations — kept out of warning counts and the density penalty.
// `syntheticPasses` (#918): carried-clean passes bump the pass tally by count.
export function addChecksToTally(
  tally: IssueTally,
  checks: CheckResult[],
  advisory = false,
  syntheticPasses = 0
): void {
  const failUnitsByKey = new Map<string, number>();
  const failExtraByKey = new Map<string, number>();
  const warnKeys = new Set<string>();
  // (#2256) Keys whose every counted check is shared-component evidence.
  const unsharedKeys = new Set<string>();
  const sharedKeys = new Set<string>();
  for (const check of checks) {
    if (advisory && check.status === "warn") continue;
    if (check.status === "pass") {
      tally.passed++;
    } else if (check.status === "warn" || check.status === "fail") {
      // NUL delimiter: cannot appear in a check name or URL, so pairs never collide.
      const key = `${check.name}\u0000${check.pageUrl ?? ""}`;
      const units = Math.max(check.items?.length ?? 0, 1);
      const continuation = isCarriedContinuation(check);
      // (#2304) A sibling row of a multi-item check carries no evidence by
      // design (flattenChecks stamps it on ONE row), so it says nothing about
      // sharedness: neutral. Any other evidence-less row, including a
      // `payload-limit` marker, is unshared.
      if (isSiblingRow(check)) {
        // neutral
      } else if (isSharedComponentCheck(check)) sharedKeys.add(key);
      else unsharedKeys.add(key);
      if (check.status === "warn") {
        if (!continuation) tally.warnings++;
        warnKeys.add(key);
      } else {
        if (!continuation) tally.failed++;
        failUnitsByKey.set(key, (failUnitsByKey.get(key) ?? 0) + units);
        const extra = checkAdditional(check);
        if (extra > 0) {
          failExtraByKey.set(
            key,
            Math.max(failExtraByKey.get(key) ?? 0, extra)
          );
        }
      }
    }
    // "skipped" and "info" don't count toward totals
  }
  const isShared = (key: string): boolean =>
    sharedKeys.has(key) && !unsharedKeys.has(key);
  tally.warnUnits += warnKeys.size;
  for (const key of warnKeys) {
    if (isShared(key)) tally.sharedWarnUnits = (tally.sharedWarnUnits ?? 0) + 1;
  }
  for (const [key, units] of failUnitsByKey) {
    const capped = Math.min(
      units + (failExtraByKey.get(key) ?? 0),
      ISSUE_PENALTY_ITEM_CAP
    );
    tally.failUnits += capped;
    if (isShared(key))
      tally.sharedFailUnits = (tally.sharedFailUnits ?? 0) + capped;
  }
  // Carried-clean synthetic passes (#918): each is one pass, so bump the pass
  // tally by the count — equivalent to N "carried (clean)" pass checks.
  tally.passed += syntheticPasses;
}

export function addTally(target: IssueTally, source: IssueTally): void {
  target.passed += source.passed;
  target.warnings += source.warnings;
  target.failed += source.failed;
  target.warnUnits += source.warnUnits;
  target.failUnits += source.failUnits;
  if (source.sharedWarnUnits)
    target.sharedWarnUnits =
      (target.sharedWarnUnits ?? 0) + source.sharedWarnUnits;
  if (source.sharedFailUnits)
    target.sharedFailUnits =
      (target.sharedFailUnits ?? 0) + source.sharedFailUnits;
}

/**
 * Per-rule pass ratio derived from a folded {@link IssueTally}, byte-identical to
 * {@link calculateRuleScore}(checks, advisory, synthetic). Synthetic passes are
 * already baked into `tally.passed` by addChecksToTally, and advisory `warn`s are
 * already excluded there, so this needs no advisory flag: numerator = passed +
 * 0.5·warnings, denominator = passed + warnings + failed, and `-1` (exclude from
 * scoring) when the denominator is 0.
 */
export function ruleScoreFromTally(tally: IssueTally): number {
  const total = tally.passed + tally.warnings + tally.failed;
  if (total === 0) return -1;
  return (tally.passed + 0.5 * tally.warnings) / total;
}

// Internal result type that includes weight metadata for overall score calculation
// Calculate penalty multiplier for critical crawl failures
// Returns a multiplier (0-1) to apply to the curved score
// Penalties are applied multiplicatively - each reduces the remaining score
// Example: 80% score with robots.txt missing (15%) and no sitemap (20%):
//   80 × (1 - 0.15) × (1 - 0.20) = 80 × 0.85 × 0.80 = 54.4
//
// Graceful degradation: If rules or checks don't exist (e.g., rules disabled or renamed),
// penalties simply don't apply (multiplier stays at 1.0). This is intentional - we don't
// want to fail scoring if rules change. The constants prevent accidental silent failures
// from typos, while allowing intentional structural changes.
//
// This function depends on rule implementation behavior:
//   - robots-txt rule returns early when file is missing, creating only an 'exists' check
//   - When robots.txt exists but blocks all, both 'exists' and 'disallow' checks are created
function calculatePenaltyMultiplier(
  results: Map<string, RuleRunResult>
): number {
  let multiplier = 1.0; // Start with no penalty

  // Check robots.txt rule - gracefully handles missing rule/checks
  const robotsRule = results.get(RULE_ID_ROBOTS_TXT);
  if (robotsRule) {
    const disallowCheck = robotsRule.checks.find(
      (c) => c.name === CHECK_NAME_ROBOTS_DISALLOW
    );
    const existsCheck = robotsRule.checks.find(
      (c) => c.name === CHECK_NAME_ROBOTS_EXISTS
    );

    // These are independent checks - both penalties can apply multiplicatively
    if (disallowCheck?.status === "fail") {
      multiplier *= 1 - PENALTY_ROBOTS_BLOCKS_ALL; // Blocks all
    }
    // "fail" is the current status for a missing robots.txt; "warn" is kept
    // for reports scored before this check's severity was corrected (#1535).
    if (existsCheck?.status === "fail" || existsCheck?.status === "warn") {
      multiplier *= 1 - PENALTY_NO_ROBOTS_TXT; // Missing
    }
  }

  // Check sitemap rule using constants to prevent silent failures
  const sitemapRule = results.get(RULE_ID_SITEMAP_EXISTS);
  if (sitemapRule) {
    const existsCheck = sitemapRule.checks.find(
      (c) => c.name === CHECK_NAME_SITEMAP_EXISTS
    );
    if (existsCheck?.status === "fail") {
      multiplier *= 1 - PENALTY_NO_SITEMAP; // Missing
    }
  }

  return multiplier;
}

// Item-aware issue-density penalty (#683). Inputs are item-aware issue UNITS
// (see addChecksToTally) rather than raw check counts, so 100 element-level
// errors weigh ~100 — not the ~3-5 failed checks that carry them. Applied to
// the overall score AND to each group/category using that bucket's local units,
// with a per-check item cap upstream so one page can't dominate. Reduces to the
// pre-#683 check-level behavior when no check carries `items[]`.
function calculateIssueDensityPenalty(
  passed: number,
  warnUnits: number,
  failUnits: number,
  sharedWarnUnits = 0,
  sharedFailUnits = 0
): { multiplier: number; deduction: number; sharedDeduction: number } {
  // (#2256) One shared component (a header logo link) repeated on every page is
  // one repair, so the units that come from shared-component evidence, pooled,
  // can weigh at most ISSUE_PENALTY_SHARED_CAP. Scaling both kinds by the same
  // factor keeps their fail/warn proportion. Below the cap nothing changes.
  const sharedWarn = Math.min(sharedWarnUnits, warnUnits);
  const sharedFail = Math.min(sharedFailUnits, failUnits);
  const sharedWeight =
    sharedFail * ISSUE_PENALTY_FAIL_WEIGHT +
    sharedWarn * ISSUE_PENALTY_WARNING_WEIGHT;
  const scale =
    sharedWeight > ISSUE_PENALTY_SHARED_CAP
      ? ISSUE_PENALTY_SHARED_CAP / sharedWeight
      : 1;
  const effWarn = warnUnits - sharedWarn * (1 - scale);
  const effFail = failUnits - sharedFail * (1 - scale);

  const penaltyFor = (warn: number, fail: number): number => {
    const issues = warn + fail;
    const total = passed + issues;
    if (issues < ISSUE_PENALTY_THRESHOLD || total === 0) return 0;
    const weighted =
      fail * ISSUE_PENALTY_FAIL_WEIGHT + warn * ISSUE_PENALTY_WARNING_WEIGHT;
    return Math.min(
      ISSUE_PENALTY_MAX,
      (weighted / total) * ISSUE_PENALTY_SCALE
    );
  };

  const penalty = penaltyFor(effWarn, effFail);
  // What the shared units add to the penalty (after the cap): the same audit
  // with them removed, subtracted. Reported so a report can say how much of the
  // adjustment came from shared components.
  const sharedDeduction =
    sharedWeight > 0
      ? Math.max(
          0,
          penalty -
            penaltyFor(
              effWarn - sharedWarn * scale,
              effFail - sharedFail * scale
            )
        )
      : 0;
  return { multiplier: 1 - penalty, deduction: penalty, sharedDeduction };
}

/** Crawl-outcome signals used to decide whether a real audit happened (#489). */
export interface AuditStatusSignals {
  /** Total pages the crawler produced for this run. */
  pagesCrawled: number;
  /** Pages that returned fetchable content (final status 2xx). */
  contentPages: number;
  /**
   * Pages whose final status means the site actively refused the crawler —
   * auth/bot-wall/rate-limit (401, 403, 429). NOT 503 (server-unavailable →
   * `failed`). Used only to distinguish a `blocked` site from a `failed`
   * (unreachable/unavailable) one when there is no content.
   */
  blockedPages: number;
  /**
   * Blocked fetches (403) that failed BEFORE any page record was stored — the
   * most common block shape is the ROOT page getting walled, which fails the
   * fetch so no 403 page exists and `pagesCrawled` is 0. Sourced from crawl
   * stats (`pagesBlocked`, #792). Optional/backward-compatible: absent ⇒
   * treated as 0, preserving the pre-#792 pages-only behavior.
   */
  blockedErrors?: number;
  /**
   * Fetches abandoned because the host was rate limiting (crawl stats
   * `pagesRateLimited`, #1829). Counted toward "the site refused us" for the
   * purpose of choosing `blocked` over `failed`, but reported with its own
   * reason: telling a Shopify operator their store has bot protection when it
   * was throttling sends them to the wrong fix.
   */
  rateLimitedErrors?: number;
  /**
   * Pages a completed crawl could not verify because of rate limiting. Non-zero
   * with content present ⇒ `partial`, not `completed` (#1829).
   */
  rateLimitedPages?: number;
  /** Host(s) that throttled the crawl, for the reason text. */
  rateLimitedHosts?: readonly string[];
  /**
   * URLs the crawl discovered but never fetched when rate limiting stopped it. Named
   * in the `partial` reason beside the failed count, so the summary says how
   * much of the site is missing and not only how many fetches were refused.
   */
  rateLimitedUnfetched?: number;
  /**
   * Pages whose response arrived but whose body could not be decoded (crawl
   * stats `pagesUndecodable`). They are missing from the analysis, so content
   * present with a non-zero count is `partial`, not `completed`.
   */
  undecodablePages?: number;
  /**
   * Why the entry URL could not be audited, recorded by the crawler on
   * `CrawlStats.rootFailure` (#1822). Read ONLY in the no-content branches that
   * are neither blocked nor rate limited, so it can never change the status of
   * a run that produced content, and never displaces the #792 or #1829 reason.
   * Absent ⇒ the pre-#1822 generic reasons, which is what every stats blob
   * written before it has.
   */
  rootFailure?: AuditFailureDetail;
  /**
   * The audited page itself was a WAF or bot-manager challenge or block page
   * (crawl stats `wafBlocked.seed`, #1253). Makes the run `blocked` whatever
   * else the crawl reached: pages fetched past a refused front door describe
   * the provider's rules, not the site, so no score is published. Absent when
   * the seed was served.
   */
  seedBlock?: WafBlockedPage;
}

/**
 * Derive an {@link AuditStatus} from crawl outcome so a down/403/0-page site
 * doesn't publish a fake "A / 100%". Returns `completed` for a normal run; the
 * caller only stamps the report when status !== "completed". `partial` is left
 * for the render-block fallback / smart-audits paths to set.
 */
export function deriveAuditStatus(s: AuditStatusSignals): {
  status: AuditStatus;
  reason?: string;
  reasonCode?: AuditFailureReasonCode;
} {
  const BLOCKED_REASON =
    "Site blocked the crawler (bot protection / auth / rate limit)";
  // A refusal shows up either as a stored 401/403 page OR as a 403 fetch that
  // failed before any page was stored (walled root, #792). Either means the
  // site actively blocked us, not that it was unreachable.
  const blocked = s.blockedPages + (s.blockedErrors ?? 0);
  const rateLimited = (s.rateLimitedErrors ?? 0) + (s.rateLimitedPages ?? 0);
  const hostText = formatRateLimitedHosts(s.rateLimitedHosts);
  const unfetched = s.rateLimitedUnfetched ?? 0;

  // #1829: rate limiting gets its OWN blocked reason. It reads as "blocked"
  // because nothing was auditable, but the remedy is to slow the crawl down,
  // not to allowlist the crawler through a WAF. #1822 adds only the code: a 429
  // is a 4xx refusal like the others, even though its fix differs.
  const rateLimitedResult = (): {
    status: AuditStatus;
    reason: string;
    reasonCode: "http_4xx";
  } => ({
    status: "blocked",
    reason: `Rate limited by ${hostText}; no pages could be fetched`,
    reasonCode: "http_4xx",
  });

  // #1822: a block keeps its #792 status AND its #792 sentence — the copy is
  // load-bearing for the Sentry classifier and for the renderers' blocked
  // branch. Only the machine-readable code is added, plus the crawler's own
  // detail (which carries the status and the WAF provider when it detected one)
  // appended to the end of the same sentence.
  const blockedResult = (): {
    status: AuditStatus;
    reason: string;
    reasonCode: "http_4xx";
  } => {
    const detail =
      s.rootFailure?.code === "http_4xx" ? s.rootFailure.detail : undefined;
    return {
      status: "blocked",
      reason: detail ? `${BLOCKED_REASON}: ${detail}` : BLOCKED_REASON,
      reasonCode: "http_4xx",
    };
  };

  // The generic fallbacks are kept verbatim for a crawl that recorded nothing
  // (an older stats blob, or a failure shape the crawler cannot attribute), and
  // classified `unknown` — which the renderers still print as a failure.
  const failedResult = (fallback: string) => {
    const failure = s.rootFailure;
    if (!failure) {
      return {
        status: "failed" as const,
        reason: fallback,
        reasonCode: "unknown" as const,
      };
    }
    return {
      status: "failed" as const,
      reason: auditFailureReasonText(failure),
      reasonCode: failure.code,
    };
  };

  // #1253: a blocked seed fails the audit even when the sitemap's pages were
  // fetched. The reason names the class, the provider, the signal and the status.
  if (s.seedBlock) {
    return {
      status: "blocked",
      reason: wafBlockReason(s.seedBlock),
      reasonCode: "http_4xx",
    };
  }

  if (s.pagesCrawled === 0) {
    if (rateLimited > 0 && blocked === 0) return rateLimitedResult();
    return blocked > 0
      ? blockedResult()
      : failedResult("No pages were crawled");
  }
  if (s.contentPages === 0) {
    if (rateLimited > 0 && blocked === 0) return rateLimitedResult();
    return blocked > 0
      ? blockedResult()
      : failedResult("Site unreachable, no pages could be fetched");
  }
  // Content WAS gathered, but rate limiting shrank the audited set. The numbers
  // present are trustworthy; the coverage is not, and a multi-site operator has
  // to be able to tell those apart (#1829).
  const undecodable = s.undecodablePages ?? 0;
  if (rateLimited > 0 || undecodable > 0) {
    const reasons: string[] = [];
    if (rateLimited > 0) {
      reasons.push(
        `${rateLimited} page${rateLimited === 1 ? "" : "s"} rate limited by ${hostText}` +
          (unfetched > 0
            ? `; ${unfetched} more discovered but not fetched`
            : "")
      );
    }
    // A page whose body could not be decoded is absent from every rule, so a
    // rule reporting an absence cannot tell it from a page that lacks the thing.
    if (undecodable > 0) {
      reasons.push(
        `${undecodable} page${undecodable === 1 ? "" : "s"} could not be decoded (bad content-encoding)`
      );
    }
    return { status: "partial", reason: reasons.join("; ") };
  }
  return { status: "completed" };
}

/** Host list for a rate-limit reason: names up to two, then counts the rest. */
function formatRateLimitedHosts(hosts: readonly string[] | undefined): string {
  if (!hosts || hosts.length === 0) return "the host";
  if (hosts.length <= 2) return hosts.join(" and ");
  return `${hosts.slice(0, 2).join(", ")} and ${hosts.length - 2} other host(s)`;
}

/**
 * Derive the audit status straight from stored page records — the single source
 * of the 0-page/403/all-error detection shared by the CLI report path
 * (`reconstruct.ts`) AND the cloud/live report builder (`generateReportFromStorage`).
 * Only `status` is read; 2xx = content (the crawler follows redirects, so a
 * stored 3xx is an unfollowed hop, not content), 401/403/429 = active refusal.
 *
 * `blockedErrors` (crawl stats `pagesBlocked`) covers 403/429 fetches that
 * failed before a page was stored — the walled-root case where `pages` is empty
 * (#792). Defaults to 0 so callers without stats keep the pages-only behavior.
 */
export function deriveAuditStatusFromPages(
  pages: readonly { status: number }[],
  blockedErrors = 0,
  rateLimit: {
    errors?: number;
    hosts?: readonly string[];
    unfetched?: number;
  } = {},
  rootFailure?: AuditFailureDetail,
  undecodablePages = 0,
  seedBlock?: WafBlockedPage
): {
  status: AuditStatus;
  reason?: string;
  reasonCode?: AuditFailureReasonCode;
} {
  // #1829: a stored 429/430 page is rate limiting, not a bot wall. Counted into
  // its own bucket so the reason text sends the reader to the right fix.
  const rateLimitedPages = pages.filter((p) =>
    isRateLimitStatus(p.status)
  ).length;
  return deriveAuditStatus({
    pagesCrawled: pages.length,
    contentPages: pages.filter((p) => p.status >= 200 && p.status < 300).length,
    blockedPages: pages.filter((p) => p.status === 401 || p.status === 403)
      .length,
    blockedErrors,
    rateLimitedErrors: rateLimit.errors ?? 0,
    rateLimitedPages,
    rateLimitedHosts: rateLimit.hosts,
    rateLimitedUnfetched: rateLimit.unfetched,
    undecodablePages,
    seedBlock,
    // #1822: the crawl stats are the source of truth. When they carry nothing —
    // a report reconstructed from pages alone, or a pre-#1822 crawl — fall back
    // to the stored statuses, which still name the class for an all-4xx site.
    rootFailure: rootFailure ?? rootFailureFromPages(pages),
  });
}

/**
 * A health score for a run that observed nothing.
 *
 * A `failed`/`blocked` audit has no auditable content, so a per-category or
 * per-group score is computed off findings it could not have observed: a
 * blocked site once scored Crawlability 0 off a sitemap and a robots.txt it was
 * never allowed to fetch. Blanking `overall` alone (#586) left those standing,
 * so every score goes. The counts stay: they describe the checks that ran.
 */
export function withoutUnobservedScores(healthScore: HealthScore): HealthScore {
  return {
    ...healthScore,
    overall: null,
    categories: [],
    groups: [],
    notApplicable: undefined,
  };
}

/**
 * Last-resort root failure built from stored page statuses (#1822), for reports
 * whose crawl stats predate `rootFailure`. Only meaningful when NO page
 * returned content, which is the only situation `deriveAuditStatus` consults
 * it in; the dominant non-2xx status names the class.
 */
function rootFailureFromPages(
  pages: readonly { status: number }[]
): AuditFailureDetail | undefined {
  const errors = pages.filter((p) => p.status >= 400);
  if (errors.length === 0 || errors.length !== pages.length) return undefined;
  const counts = new Map<number, number>();
  for (const page of errors)
    counts.set(page.status, (counts.get(page.status) ?? 0) + 1);
  let dominant = errors[0]!.status;
  let best = 0;
  for (const [status, count] of counts) {
    if (count > best) {
      best = count;
      dominant = status;
    }
  }
  return auditFailureDetail({
    code: dominant >= 500 ? "http_5xx" : "http_4xx",
    status: dominant,
  });
}

// One rule's contribution to the score: its weight, earned weight and item-aware tally.
// Both scoring paths (full checks, folded tallies) reduce to this, then share `assembleHealthScore`.
interface ScoredRule {
  id: string;
  category: DisplayCategory;
  group: RuleGroup;
  totalWeight: number;
  earnedWeight: number;
  tally: IssueTally;
}

/** A rule's score group: its legacy category's group (so the four group scores never shift), unless overridden. */
function groupOfRule(ruleId: string, legacyCategory: string): RuleGroup {
  return groupOverrideOf(ruleId) ?? getCategoryGroup(legacyCategory);
}

/**
 * Category scores (display taxonomy), group scores, the overall score and the Not applicable
 * categories, from per-rule contributions. A category that does not apply to this site (Commerce on
 * a blog) is unscored: it contributes no weight to its group or the overall score, and is listed in
 * `notApplicable` with its counts so findings stay visible.
 */
/**
 * Does a display category apply? A usable site profile decides. Without one, a gated category
 * (Commerce) is scored only when the engine found signals of it, and is Not applicable otherwise: it
 * is never scored by default.
 */
function categoryVerdict(
  code: DisplayCategory,
  siteMetadata: SiteMetadata | undefined,
  commerceSignal: boolean
): { applies: true } | { applies: false; reason: string } {
  const gate = DISPLAY_CATEGORIES[code].appliesWhen;
  const usable =
    siteMetadata !== undefined && siteMetadata.confidence !== "low";
  if (!gate || usable) return displayCategoryApplies(code, siteMetadata);
  if (commerceSignal) return { applies: true };
  return {
    applies: false,
    reason: `${DISPLAY_CATEGORIES[code].notApplicableReason ?? DISPLAY_CATEGORIES[code].name}; no site profile, and no ecommerce platform, product data or cart pages were found`,
  };
}

function assembleHealthScore(
  scored: ScoredRule[],
  penaltyResults: Map<string, RuleRunResult>,
  siteMetadata: SiteMetadata | undefined,
  commerceSignal: boolean
): HealthScore {
  const byCategory = new Map<DisplayCategory, ScoredRule[]>();
  for (const rule of scored) {
    const list = byCategory.get(rule.category);
    if (list) list.push(rule);
    else byCategory.set(rule.category, [rule]);
  }

  const categories: CategoryScore[] = [];
  const notApplicable: NotApplicableCategory[] = [];
  let totalWeight = 0;
  let earnedWeight = 0;
  const overallTally = emptyTally();
  const groupAgg = new Map<
    RuleGroup,
    { totalWeight: number; earnedWeight: number; tally: IssueTally }
  >();

  for (const [category, rules] of byCategory) {
    const catTally = emptyTally();
    let catTotalWeight = 0;
    let catEarnedWeight = 0;
    for (const rule of rules) {
      catTotalWeight += rule.totalWeight;
      catEarnedWeight += rule.earnedWeight;
      addTally(catTally, rule.tally);
    }
    const verdict = categoryVerdict(category, siteMetadata, commerceSignal);
    // A category with no weight is skipped, unless it does not apply to this site: that one is still
    // listed as Not applicable (below), whatever its rules did.
    if (catTotalWeight === 0 && verdict.applies) continue;
    if (!verdict.applies) {
      notApplicable.push({
        category,
        name: DISPLAY_CATEGORIES[category].name,
        reason: verdict.reason,
        passed: catTally.passed,
        warnings: catTally.warnings,
        failed: catTally.failed,
        total: catTally.passed + catTally.warnings + catTally.failed,
      });
      continue;
    }

    const baseScore = (catEarnedWeight / catTotalWeight) * SCORE_SCALE;
    const curved = applyScoringCurve(baseScore);
    // Item-aware issue-density penalty per category (#683), from the category's LOCAL counts.
    const { multiplier } = calculateIssueDensityPenalty(
      catTally.passed,
      catTally.warnUnits,
      catTally.failUnits,
      catTally.sharedWarnUnits,
      catTally.sharedFailUnits
    );
    categories.push({
      category,
      name: DISPLAY_CATEGORIES[category].name,
      score: Math.round(curved * multiplier),
      passed: catTally.passed,
      warnings: catTally.warnings,
      failed: catTally.failed,
      total: catTally.passed + catTally.warnings + catTally.failed,
    });

    totalWeight += catTotalWeight;
    earnedWeight += catEarnedWeight;
    addTally(overallTally, catTally);

    // Group roll-up (#626) per RULE, so a category that mixes legacy groups (Reliability) leaves
    // each rule counting in the group it always counted in.
    for (const rule of rules) {
      const agg = groupAgg.get(rule.group) ?? {
        totalWeight: 0,
        earnedWeight: 0,
        tally: emptyTally(),
      };
      agg.totalWeight += rule.totalWeight;
      agg.earnedWeight += rule.earnedWeight;
      addTally(agg.tally, rule.tally);
      groupAgg.set(rule.group, agg);
    }
  }

  // A gated category none of whose rules produced a scored check (Commerce's rules all skipped on a
  // blog) is Not applicable too, so the report says so instead of silently omitting the category.
  for (const code of DISPLAY_CATEGORY_IDS) {
    if (!DISPLAY_CATEGORIES[code].appliesWhen) continue;
    if (notApplicable.some((n) => n.category === code)) continue;
    const verdict = categoryVerdict(code, siteMetadata, commerceSignal);
    if (verdict.applies) continue;
    notApplicable.push({
      category: code,
      name: DISPLAY_CATEGORIES[code].name,
      reason: verdict.reason,
      passed: 0,
      warnings: 0,
      failed: 0,
      total: 0,
    });
  }

  // Emit groups in canonical display order (GROUP_CODES), skipping groups with no applicable rules.
  const groups: GroupScore[] = [];
  for (const group of GROUP_CODES) {
    const agg = groupAgg.get(group);
    if (!agg || agg.totalWeight === 0) continue;
    const groupBase = (agg.earnedWeight / agg.totalWeight) * SCORE_SCALE;
    const groupCurved = applyScoringCurve(groupBase);
    const { multiplier: groupMultiplier } = calculateIssueDensityPenalty(
      agg.tally.passed,
      agg.tally.warnUnits,
      agg.tally.failUnits,
      agg.tally.sharedWarnUnits,
      agg.tally.sharedFailUnits
    );
    groups.push({
      group,
      name: getGroupName(group),
      score: Math.round(groupCurved * groupMultiplier),
      passed: agg.tally.passed,
      warnings: agg.tally.warnings,
      failed: agg.tally.failed,
      total: agg.tally.passed + agg.tally.warnings + agg.tally.failed,
    });
  }

  // Sort by error count (most errors first), then warnings, then score.
  // Perfect categories (100%, no issues) go last for positive feedback.
  categories.sort((a, b) => {
    const aPerfect = a.score === 100 && a.failed === 0 && a.warnings === 0;
    const bPerfect = b.score === 100 && b.failed === 0 && b.warnings === 0;
    if (aPerfect && !bPerfect) return 1;
    if (!aPerfect && bPerfect) return -1;
    if (a.failed !== b.failed) return b.failed - a.failed;
    if (a.warnings !== b.warnings) return b.warnings - a.warnings;
    return a.score - b.score;
  });

  // `totalWeight === 0` here means rules DID run but every applicable check was skipped/info (an
  // issue-free audit) => full score. The genuine "no audit happened" case is caught by the callers.
  const baseScore =
    totalWeight > 0 ? (earnedWeight / totalWeight) * SCORE_SCALE : SCORE_SCALE;
  const curvedScore = applyScoringCurve(baseScore);
  const penaltyMultiplier = calculatePenaltyMultiplier(penaltyResults);
  const {
    multiplier: issuePenaltyMultiplier,
    deduction: issuePenalty,
    sharedDeduction,
  } = calculateIssueDensityPenalty(
    overallTally.passed,
    overallTally.warnUnits,
    overallTally.failUnits,
    overallTally.sharedWarnUnits,
    overallTally.sharedFailUnits
  );

  const overall = Math.round(
    curvedScore * penaltyMultiplier * issuePenaltyMultiplier
  );
  const penaltyFromCritical = curvedScore * (1 - penaltyMultiplier);
  const penaltyFromIssues =
    curvedScore * penaltyMultiplier * (1 - issuePenaltyMultiplier);

  return {
    overall,
    taxonomy: 2,
    categories,
    ...(notApplicable.length > 0 ? { notApplicable } : {}),
    groups,
    errorCount: overallTally.failed,
    warningCount: overallTally.warnings,
    passedCount: overallTally.passed,
    debug: {
      base: Math.round(baseScore),
      curved: curvedScore,
      penalties: Math.round(penaltyFromCritical + penaltyFromIssues),
      issuePenalty: Math.round(penaltyFromIssues),
      issueDensity: Number((issuePenalty * 100).toFixed(1)),
      ...sharedDebug(overallTally, sharedDeduction),
    },
  };
}

function emptyHealthScore(): HealthScore {
  return {
    overall: null,
    taxonomy: 2,
    categories: [],
    groups: [],
    errorCount: 0,
    warningCount: 0,
    passedCount: 0,
    debug: { base: 0, curved: 0, penalties: 0 },
  };
}

// Main scoring function - only scores enabled rules
export function calculateHealthScore(ctx: ScoringContext): HealthScore {
  const { results, siteMetadata, commerce } = ctx;

  // No rules ran (0 pages, or every page errored/was blocked) => no audit happened. Must NOT read
  // as a perfect 100/A: the score is null / N-A (#586), surfaced via AuditReport.status.
  if (results.size === 0) return emptyHealthScore();

  const scored: ScoredRule[] = [];
  for (const [ruleId, { meta, checks, syntheticPassCount }] of results) {
    const advisory = meta.severity === "info";
    // #918: carried-clean passes ride as a count, not per-page objects.
    const synthetic = syntheticPassCount ?? 0;
    const passRate = calculateRuleScore(checks, advisory, synthetic);
    // Skip fully-skipped rules (passRate === -1)
    if (passRate === -1) continue;
    const tally = emptyTally();
    addChecksToTally(tally, checks, advisory, synthetic);
    scored.push({
      id: ruleId,
      category: displayCategoryOf(ruleId, meta.category),
      group: groupOfRule(ruleId, meta.category),
      totalWeight: meta.weight,
      earnedWeight: meta.weight * passRate,
      tally,
    });
  }
  return assembleHealthScore(
    scored,
    results,
    siteMetadata,
    hasCommerceSignals({
      ...commerce,
      productData: commerce?.productData || productDataInResults(results),
      urls: [...(commerce?.urls ?? []), ...urlsInResults(results)],
    })
  );
}

/** The one check `schema/product` emits for a page with no Product data. */
const NO_PRODUCT_CHECK = "product-schema";

function productDataInResults(results: Map<string, RuleRunResult>): boolean {
  const product = results.get("schema/product");
  return (
    product?.checks.some(
      (c) => c.name !== NO_PRODUCT_CHECK && c.status !== "skipped"
    ) ?? false
  );
}

function urlsInResults(results: Map<string, RuleRunResult>): string[] {
  const urls = new Set<string>();
  for (const { checks } of results.values())
    for (const c of checks) if (c.pageUrl) urls.add(c.pageUrl);
  return [...urls];
}

// (#2256) The debug fields that say how much of the density penalty came from
// shared components. Omitted when the audit has none, so a report with no shared
// chrome reads exactly as before.
function sharedDebug(
  tally: IssueTally,
  sharedDeduction: number
): { sharedComponentUnits?: number; issueDensityShared?: number } {
  const units = (tally.sharedWarnUnits ?? 0) + (tally.sharedFailUnits ?? 0);
  if (units === 0) return {};
  return {
    sharedComponentUnits: units,
    issueDensityShared: Number((sharedDeduction * 100).toFixed(1)),
  };
}

// A per-rule folded tally + its meta — the streaming loop's replacement for a
// per-rule RuleRunResult once the checks array has been folded away (#1021).
export interface RuleTally {
  meta: RuleRunResult["meta"];
  tally: IssueTally;
  /** `schema/product` only: Product data was found on a page (a commerce signal). */
  productData?: boolean;
}

/**
 * Fold one rule's per-page (or site) result into the running per-rule tally map
 * (#1021). Incremental folding is byte-identical to `addChecksToTally` over the
 * fully-concatenated per-rule checks array because the item-aware keys are
 * `${name}\0${pageUrl}` and page-rule checks are stamped with their page's
 * URL before folding — so every (name,pageUrl) bucket is confined to a single
 * fold call and the per-key sums/max/distinct-counts add up identically across
 * calls. Mirrors mergeRuleRunResult's "meta from first insert" semantics.
 */
export function foldRuleResultIntoTallies(
  tallies: Map<string, RuleTally>,
  ruleId: string,
  result: RuleRunResult
): void {
  let entry = tallies.get(ruleId);
  if (!entry) {
    entry = { meta: result.meta, tally: emptyTally() };
    tallies.set(ruleId, entry);
  }
  if (
    ruleId === "schema/product" &&
    result.checks.some(
      (c) => c.name !== NO_PRODUCT_CHECK && c.status !== "skipped"
    )
  )
    entry.productData = true;
  const advisory = result.meta.severity === "info";
  addChecksToTally(
    entry.tally,
    result.checks,
    advisory,
    result.syntheticPassCount ?? 0
  );
}

/**
 * Health score from PRE-FOLDED per-rule tallies (#1021). Byte-identical twin of
 * {@link calculateHealthScore}: it reproduces the exact category → group →
 * overall weighting, curve, item-aware density penalties, category sort, and
 * debug fields, deriving each rule's pass ratio from its tally via
 * {@link ruleScoreFromTally} and merging tallies with {@link addTally} instead of
 * re-scanning checks. The GOLDEN INVARIANT (streaming-golden test): for any run,
 * folding page/site checks into these tallies then calling this === calling
 * calculateHealthScore over the fully-materialized checks map.
 *
 * `penaltyResults` carries ONLY the rules the critical robots/sitemap penalty
 * reads ({@link RULE_ID_ROBOTS_TXT}, {@link RULE_ID_SITEMAP_EXISTS}) with their
 * real checks — they are site rules with O(1) checks, so keeping them is free and
 * lets {@link calculatePenaltyMultiplier} run verbatim (the penalty reads named
 * check statuses a tally cannot carry).
 */
export function calculateHealthScoreFromTallies(
  tallies: Map<string, RuleTally>,
  penaltyResults: Map<string, RuleRunResult>,
  siteMetadata?: SiteMetadata,
  commerce?: CommerceSignalInput
): HealthScore {
  if (tallies.size === 0) return emptyHealthScore();

  const scored: ScoredRule[] = [];
  for (const [ruleId, { meta, tally }] of tallies) {
    const passRate = ruleScoreFromTally(tally);
    if (passRate === -1) continue; // fully skipped/info rule: exclude
    scored.push({
      id: ruleId,
      category: displayCategoryOf(ruleId, meta.category),
      group: groupOfRule(ruleId, meta.category),
      totalWeight: meta.weight,
      earnedWeight: meta.weight * passRate,
      tally,
    });
  }
  return assembleHealthScore(
    scored,
    penaltyResults,
    siteMetadata,
    hasCommerceSignals({
      ...commerce,
      productData:
        commerce?.productData ||
        tallies.get("schema/product")?.productData === true,
    })
  );
}

/**
 * The stored headline numbers (overall, groups, counts) with the re-scored categories: a stored
 * report keeps the score it was published with; only its category bucketing moves to the display
 * taxonomy. (From complete rule data the two agree anyway; a capped report's sample would not.)
 */
function keepStoredHeadline(
  stored: HealthScore,
  rescored: HealthScore
): HealthScore {
  return {
    ...stored,
    taxonomy: 2,
    categories: rescored.categories,
    notApplicable: rescored.notApplicable,
  };
}

/**
 * A stored report's health score in the display taxonomy (rule categories v2).
 *
 * A report stored before v2 carries category scores under the legacy codes. Category scores cannot
 * be re-bucketed from those, so re-score from the rule-level data the report kept: the per-check
 * tallies (`checkTallies`, counted before the publish capper sampled anything) or, on an uncapped
 * report, the checks themselves. Overall and the four group scores stay as stored; only the
 * category bucketing differs. A score already in v2, or a report with no rule data, is returned
 * as is.
 */
export function rescoreStoredHealthScore(report: {
  healthScore: HealthScore;
  ruleResults?: Record<string, RuleRunResult>;
  checkTallies?: CheckTallies;
  siteMetadata?: SiteMetadata;
  /** The report's detected technologies and crawled page URLs: commerce signals when there is no profile. */
  technologies?: Iterable<{ id: string }>;
  urls?: Iterable<string>;
}): HealthScore {
  const { healthScore, ruleResults, checkTallies, siteMetadata } = report;
  const commerce: CommerceSignalInput = {
    technologies: report.technologies,
    urls: report.urls,
  };
  if (healthScore.taxonomy === 2 || healthScore.overall === null)
    return healthScore;
  if (!ruleResults || Object.keys(ruleResults).length === 0) return healthScore;

  const penaltyResults = new Map<string, RuleRunResult>();
  for (const id of [RULE_ID_ROBOTS_TXT, RULE_ID_SITEMAP_EXISTS]) {
    const r = ruleResults[id];
    if (r) penaltyResults.set(id, r);
  }

  if (checkTallies && Object.keys(checkTallies).length > 0) {
    const tallies = new Map<string, RuleTally>();
    for (const [ruleId, byCheck] of Object.entries(checkTallies)) {
      const meta = ruleResults[ruleId]?.meta;
      if (!meta) continue;
      const tally = emptyTally();
      for (const c of Object.values(byCheck)) {
        tally.passed += c.passed ?? 0;
        tally.warnings += c.warnings ?? 0;
        tally.failed += c.failed ?? 0;
        tally.warnUnits += c.warnUnits ?? 0;
        tally.failUnits += c.failUnits ?? 0;
        tally.sharedWarnUnits =
          (tally.sharedWarnUnits ?? 0) + (c.sharedWarnUnits ?? 0);
        tally.sharedFailUnits =
          (tally.sharedFailUnits ?? 0) + (c.sharedFailUnits ?? 0);
      }
      const productData =
        ruleId === "schema/product" &&
        Object.entries(byCheck).some(
          ([name, c]) =>
            name !== NO_PRODUCT_CHECK &&
            (c.passed ?? 0) + (c.warnings ?? 0) + (c.failed ?? 0) > 0
        );
      tallies.set(ruleId, {
        meta,
        tally,
        ...(productData ? { productData } : {}),
      });
    }
    return keepStoredHeadline(
      healthScore,
      calculateHealthScoreFromTallies(
        tallies,
        penaltyResults,
        siteMetadata,
        commerce
      )
    );
  }

  return keepStoredHeadline(
    healthScore,
    calculateHealthScore({
      results: new Map(Object.entries(ruleResults)),
      siteMetadata,
      commerce,
    })
  );
}

// Score → grade/color thresholds live once in core-contracts; re-export the
// display helpers so audit-engine (and the CLI, which re-exports from here)
// share the canonical scheme. Imported (not `export ... from`) because
// formatHealthScore below needs getScoreGrade in local scope.
export { getScoreGrade, getScoreColor };

export function formatHealthScore(score: HealthScore): string {
  const lines: string[] = [];

  lines.push(
    score.overall === null
      ? "Health Score: N/A (no auditable pages)"
      : `Health Score: ${score.overall}/100 (${getScoreGrade(score.overall)})`
  );
  lines.push("");

  if (score.categories.length > 0) {
    lines.push("Category Breakdown:");
    lines.push("-".repeat(50));

    for (const cat of score.categories) {
      const bar =
        "█".repeat(Math.floor(cat.score / 10)) +
        "░".repeat(10 - Math.floor(cat.score / 10));
      lines.push(`${cat.name.padEnd(20)} ${bar} ${cat.score}%`);
      lines.push(
        `  Passed: ${cat.passed} | Warnings: ${cat.warnings} | Failed: ${cat.failed}`
      );
    }

    lines.push("");
  }

  lines.push(
    `Total: ${score.passedCount} passed, ${score.warningCount} warnings, ${score.errorCount} errors`
  );

  return lines.join("\n");
}
