// Category-grouped issues derived from rule results

import type {
  AuditStatus,
  CheckTallies,
  LinkSection,
} from "@squirrelscan/core-contracts";
import type { WcagCriterion } from "@squirrelscan/core-contracts/wcag";

import { isAuditFailed } from "@squirrelscan/core-contracts";
import {
  addRegions,
  pageRegions,
} from "@squirrelscan/core-contracts/item-sources";
import {
  LCP_PAGE_EVIDENCE,
  PUBLISH_LIMITS,
} from "@squirrelscan/core-contracts/limits";

import type {
  ReportRuleResult,
  CheckItem,
  CheckResult,
  ComponentOccurrence,
  SiteResourceOccurrence,
} from "./types";

import { checkAffectedPages } from "./affected-pages";
import {
  isValidCategory,
  getCategoryName,
  ruleCategoryCode,
  groupOverrideOf,
  getCategoryPriority,
  getCategoryGroup,
  getGroupName,
  getSubcategoryPriority,
  normalizeCategoryCode,
  deriveBlockingSubcategory,
  GROUP_CODES,
  OTHER_CATEGORY,
} from "./categories";
import {
  componentFixGroups,
  componentOccurrenceKey,
  type ComponentFixGroup,
} from "./component-fix-groups";
import { KEY_SEPARATOR } from "./constants";
import { ruleMixedProvenanceNote, type MixedProvenanceCheck } from "./coverage";
import {
  shapeOf,
  renderMergedMessage,
  type MessageShape,
} from "./message-merge";
import { checkOccurrences } from "./occurrences";
import { unitPageShare } from "./page-share";
import { prevalenceNote, type RulePrevalenceData } from "./rule-prevalence";

export interface GroupedCheck {
  name: string;
  status: "pass" | "warn" | "fail" | "info" | "skipped";
  message: string;
  count: number;
  pages: string[];

  // Structured data (preferred)
  items?: CheckItem[];
  details?: Record<string, unknown>;
  observation?: CheckResult["observation"];
  /** Complete raw occurrence evidence, including uncertain/page-scoped observations. */
  componentOccurrences?: ComponentOccurrence[];
  /** Complete raw shared-resource evidence, merged across this check's pages. */
  siteResourceOccurrences?: SiteResourceOccurrence[];
  siteResourceEvidence?: CheckResult["siteResourceEvidence"];
  componentEvidence?: CheckResult["componentEvidence"];

  // Legacy field (deprecated)
  value?: string;

  // Smart audits (#110): provenance of the merged checks. `carriedCount` =
  // merged checks that were carried forward (page not re-crawled this run);
  // `lastSeenAt` = most-recent epoch ms a carried instance was last observed.
  // Set only when `smart_audits` produced carried findings.
  carriedCount?: number;
  lastSeenAt?: number;
  // #1135: subset of this check's AFFECTED pages (pages + item.sourcePages /
  // page-URL item ids — same union as checkAffectedPages, NOT just `pages`)
  // that came from a carried (not re-crawled) check instance — lets renderers
  // tag individual affected-page rows as carried vs fresh instead of only a
  // check-level aggregate. Provenance is stamped per check BEFORE this merge,
  // so a page's membership here is exact (not inferred from the
  // carriedCount/count ratio).
  carriedPages?: string[];
  // (#1652) Merged checks on pages NO audit has ever rendered — known (sitemap,
  // aggregate page lists) but never crawled. Deliberately NOT folded into
  // `carriedCount`: "carried" tells the reader a previous audit saw the finding,
  // which on these pages (and on every first run) is false. No `lastSeenAt`
  // counterpart — there is no earlier observation to date.
  unrenderedCount?: number;
}

/** One page's own LCP candidates inside a grouped `lcp-preload` finding (#1656). */
export interface LcpPageEvidence {
  page: string;
  candidates: unknown[];
}

const LCP_PRELOAD_RULE = "perf/lcp-hints";
const LCP_PRELOAD_CHECK = "lcp-preload";

/**
 * Record this page's candidates under this page only. The grouped `details`
 * spread keeps whichever page merged last, so per-page evidence has to be
 * collected from each check's own details before that overwrite happens.
 */
function recordLcpEvidence(
  byPage: Map<string, unknown[]>,
  details: Record<string, unknown> | undefined,
  pageUrl: string | undefined
): void {
  const page = typeof details?.page === "string" ? details.page : pageUrl;
  if (!page || !Array.isArray(details?.candidates)) return;
  const kept = byPage.get(page) ?? [];
  for (const candidate of details.candidates as unknown[]) {
    if (kept.length >= LCP_PAGE_EVIDENCE.maxCandidatesPerPage) break;
    const src = (candidate as { src?: unknown } | null)?.src;
    // The same page can arrive twice (a carried finding re-merged with its
    // fresh re-observation); a repeated image is one candidate, not two.
    if (
      typeof src === "string" &&
      kept.some((k) => (k as { src?: unknown })?.src === src)
    )
      continue;
    kept.push(candidate);
  }
  byPage.set(page, kept);
}

/** Sorted so the listed subset does not depend on rule execution order. */
function lcpPageEvidenceDetails(byPage: Map<string, unknown[]>): {
  pageEvidence: LcpPageEvidence[];
  pageEvidenceOmittedPages: number;
} {
  const pages = [...byPage.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const pageEvidence: LcpPageEvidence[] = [];
  // Page and image URLs can be 2048 chars, so the count cap alone does not
  // bound the bytes. Trailing pages (URL-sorted) are dropped until the list
  // fits the byte budget, and every dropped page is counted.
  for (const page of pages.slice(0, LCP_PAGE_EVIDENCE.maxPages)) {
    const next = [...pageEvidence, { page, candidates: byPage.get(page)! }];
    if (JSON.stringify(next).length > LCP_PAGE_EVIDENCE.maxBytes) break;
    pageEvidence.push(next[next.length - 1]!);
  }
  return {
    pageEvidence,
    pageEvidenceOmittedPages: pages.length - pageEvidence.length,
  };
}

export interface GroupedRule {
  id: string;
  name: string;
  description: string;
  solution?: string;
  severity: "error" | "warning" | "info";
  weight: number;
  /** Optional sub-group within the category (e.g. blocking → "ad" | "privacy"). */
  subcategory?: string;
  /** WCAG criteria (a11y rules, repo#3093). */
  wcag?: WcagCriterion[];
  /** repo#1885: a "page" rule is never collapsed across pages, whatever its locators say. */
  findingScope?: "page" | "resource";
  checks: GroupedCheck[];
  failCount: number;
  warnCount: number;
  // #1135: set when this rule passed fresh on every page checked this run but
  // still shows red only from pages carried forward (not re-crawled) — e.g.
  // "Fixed on all 75 pages checked this run; 28 pages pending re-check."
  mixedProvenanceNote?: string;
  /** #2491: set when the rule fires on most audited sites; it ranks below same-severity rules. */
  prevalenceNote?: string;
  /** Additive actionable groups derived only from component occurrence evidence. */
  componentFixGroups?: ComponentFixGroup[];
  /**
   * The score group this rule counts in: its legacy category's group, unless overridden. It can differ
   * from its display category's group (an integrity rule sits in Reliability but scores under Security).
   */
  scoreGroup?: string;
  /**
   * The crawl size the rule's fix-once units take their page share of (repo#1885). Absent when the
   * caller did not pass one, and then no unit carries a share.
   */
  crawledPages?: number;
}

export interface GroupedCategory {
  code: string;
  name: string;
  /** Top-level group this category rolls up into (#626), e.g. "seo". */
  group: string;
  rules: GroupedRule[];
  failCount: number;
  warnCount: number;
}

/** A top-level group with its member categories (#626), for group → category → rules rendering. */
export interface GroupedGroup {
  code: string;
  name: string;
  categories: GroupedCategory[];
  failCount: number;
  warnCount: number;
}

/**
 * Sort rank for a rule's effective severity within a category: errors lead,
 * then recommendations (info), then warnings — product ordering is
 * "Error, Recommendation, Warning" top to bottom (info displays as
 * "Recommendation" in human renderers, see categories.ts `severityLabel`).
 */
const RULE_SEVERITY_RANK: Record<"error" | "info" | "warning", number> = {
  error: 0,
  info: 1,
  warning: 2,
};

/** #2491: near-universal rules (see rule-prevalence.ts) sort after distinctive ones of the same severity. */
function prevalenceRank(rule: { prevalenceNote?: string }): number {
  return rule.prevalenceNote ? 1 : 0;
}

/**
 * An item a PER-PAGE check reports was found ON that page, so the page is the
 * item's source. Stamp it (the fold does exactly this when it merges per-page
 * checks into an aggregate) so `checkAffectedPages` attributes the item to the
 * page (case 2) instead of treating a bare-URL id as a page of its own (case 3:
 * a CDN script flagged on 3 pages otherwise reads as "3 pages + N scripts",
 * and the API's per-locator grouping counts 3). Case 3 stays for site-scope
 * checks (no `pageUrl`), where each item really is a page. Capped at the same
 * per-item bound the publish fold uses; `pages` already carries every member
 * page, so the cap never shrinks the affected-page union.
 */
function attributeItemToPage(
  item: CheckItem,
  pageUrl: string | undefined
): CheckItem {
  if (!pageUrl) return item;
  const sources = item.sourcePages ?? [];
  if (sources.includes(pageUrl)) return item;
  if (sources.length >= PUBLISH_LIMITS.maxSourcePagesPerItemPublish)
    return item;
  return { ...item, sourcePages: [...sources, pageUrl] };
}

/** Every page an item was met on, and the "page\0section" pairs counted into its `regions`. */
interface ItemSightings {
  pages: Set<string>;
  placed: Set<string>;
}

/**
 * One more sighting of an item on a per-page check (`pageUrl`), merged into what is known of it
 * (`prev`, absent the first time). The page joins `sourcePages` up to the cap; past it the page is
 * counted in `pageCount`, so a report can say how many it leaves out (pub#846). Where the item sits
 * on that page (the per-page item's `regions`) adds to its pages per section and to its row in
 * `sources`, once per page and section however often the id repeats. `seen` holds every page and
 * pair met so far, uncapped. Site-scope items (no `pageUrl`) keep their first sighting.
 */
function mergeItemOccurrence(
  prev: CheckItem | undefined,
  item: CheckItem,
  pageUrl: string | undefined,
  seenById: Map<string, ItemSightings>
): CheckItem {
  if (!pageUrl) return prev ?? item;
  let seen = seenById.get(item.id);
  if (!seen)
    seenById.set(item.id, (seen = { pages: new Set(), placed: new Set() }));
  let base: CheckItem;
  if (prev) base = prev;
  else {
    base = { ...item };
    delete base.regions;
    for (const page of item.sourcePages ?? []) seen.pages.add(page);
  }
  seen.pages.add(pageUrl);
  let next = attributeItemToPage(base, pageUrl);
  const listed = next.sourcePages?.length ?? 0;
  if (seen.pages.size > listed && seen.pages.size !== next.pageCount) {
    next = {
      ...next,
      pageCount: Math.max(seen.pages.size, next.pageCount ?? 0),
    };
  }
  if (!item.regions) return next;
  const fresh = pageRegions(
    (Object.keys(item.regions) as LinkSection[]).filter(
      (section) => !seen.placed.has(`${pageUrl}\u0000${section}`)
    )
  );
  if (!fresh) return next;
  for (const section of Object.keys(fresh))
    seen.placed.add(`${pageUrl}\u0000${section}`);
  const out: CheckItem = { ...next, regions: addRegions(next.regions, fresh) };
  // A row only for a page the item lists; past the cap the counts above still hold.
  if (out.sourcePages?.includes(pageUrl)) {
    const prior = out.sources?.find((source) => source.page === pageUrl);
    const row = { page: pageUrl, sections: { ...prior?.sections, ...fresh } };
    out.sources = prior
      ? (out.sources ?? []).map((source) =>
          source.page === pageUrl ? { ...source, ...row } : source
        )
      : [...(out.sources ?? []), row];
  }
  return out;
}

/**
 * Drop repeated observations while preserving order and the first reference of
 * each. Identity is the full observation key (page + component + provenance),
 * so this only ever collapses the SAME observation seen twice.
 */
/** The whole observation, as one string: page, kind, key and reference. */
function siteResourceKey(occurrence: SiteResourceOccurrence): string {
  return [
    occurrence.siteOrigin,
    occurrence.kind,
    occurrence.pageUrl,
    occurrence.key,
    occurrence.source,
  ].join("\u0000");
}

/** Drop repeated observations, preserving the first reference of each. */
function dedupeSiteResources(
  occurrences: readonly SiteResourceOccurrence[]
): SiteResourceOccurrence[] {
  const seen = new Set<string>();
  const out: SiteResourceOccurrence[] = [];
  for (const occurrence of occurrences) {
    const key = siteResourceKey(occurrence);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(occurrence);
  }
  return out;
}

function dedupeOccurrences(
  occurrences: ComponentOccurrence[]
): ComponentOccurrence[] {
  const seen = new Set<string>();
  const out: ComponentOccurrence[] = [];
  for (const occurrence of occurrences) {
    const key = componentOccurrenceKey(occurrence);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(occurrence);
  }
  return out;
}

/**
 * Group rule results by category for display
 * Only includes rules with issues (fail or warn)
 *
 * Accepts both Map and Record for compatibility with CLI and API.
 *
 * `checkTallies` is a capped published report's own (squirrelscan/repo#2657):
 * its rows hold no passes, so the "fixed on all pages" note reads them there.
 */
export function groupIssuesByCategory(
  ruleResults:
    | Record<string, ReportRuleResult>
    | Record<
        string,
        {
          meta: Record<string, unknown>;
          checks: Array<Record<string, unknown>>;
        }
      >
    | Map<string, ReportRuleResult>,
  checkTallies?: CheckTallies,
  /** Overrides the shipped corpus prevalence (#2491); tests only. */
  prevalence?: RulePrevalenceData,
  /** The report's `totalPages`: every fix-once unit carries its page share of it (repo#1885). */
  crawledPages?: number
): GroupedCategory[] {
  const categoryMap = new Map<string, GroupedRule[]>();
  const entries =
    ruleResults instanceof Map
      ? ruleResults.entries()
      : Object.entries(ruleResults);

  for (const [ruleId, result] of entries) {
    const meta = result.meta as {
      category: string;
      subcategory?: string;
      wcag?: WcagCriterion[];
      name: string;
      description: string;
      solution?: string;
      severity: string;
      weight: number;
      messageCountsItems?: boolean;
      findingScope?: "page" | "resource";
    };
    // Normalize legacy category codes (e.g. stored "adblock" → "blocking").
    // Display category (rule categories v2), by rule id: a stored legacy category is not trusted.
    const category = ruleCategoryCode(ruleId, meta.category);
    const categoryKey = isValidCategory(category) ? category : OTHER_CATEGORY;

    // Aggregate checks by name + status + normalized message
    // Normalize by replacing numbers so per-page counts don't prevent grouping
    // e.g. "Thin content: 233 words (min 300)" and "Thin content: 197 words (min 300)"
    // both normalize to "Thin content: # words (min #)" → same group
    const checkMap = new Map<
      string,
      GroupedCheck & {
        pageSet: Set<string>;
        itemById: Map<string, CheckItem>;
        /** pub#846: every page and section each item was met on, uncapped. */
        itemSeen: Map<string, ItemSightings>;
        carriedPageSet: Set<string>;
        /** The message's literal parts and the counts merged so far. */
        messageShape: MessageShape;
        /** #1656: lcp-preload candidates keyed by the page that owns them. */
        lcpEvidence?: Map<string, unknown[]>;
      }
    >();
    // #1135: the "fixed on all pages checked this run" note reads every
    // status (pass included), not just fail/warn — computed via the SAME
    // shared helper used by hosted report summaries as well. One implementation
    // in packages/report/src/coverage.ts backs both surfaces. The loose
    // `ruleResults` union this function accepts
    // (Map/Record, possibly untyped checks) is why this needs one cast —
    // same idiom as every other field read in this loop.
    const mixedProvenanceNote = ruleMixedProvenanceNote(
      result.checks as unknown as MixedProvenanceCheck[],
      checkTallies?.[ruleId]
    );
    for (const check of result.checks) {
      const status = (check as { status: string }).status;
      const pageUrl = (check as { pageUrl?: string }).pageUrl;
      // Folded aggregate checks (#910) and site-scope checks carry their
      // affected pages in `pages` instead of a single pageUrl.
      const checkPages = (check as { pages?: string[] }).pages ?? [];
      const items = (check as { items?: CheckItem[] }).items;
      const provenance = (check as { provenance?: string }).provenance;
      const isCarried = provenance === "carried";
      // (#1652) Never rendered by any audit — a separate bucket from carried.
      const isUnrendered = provenance === "unrendered";

      if (status !== "fail" && status !== "warn") continue;

      // #1135: affected pages for THIS check (pages + item.sourcePages /
      // page-URL item ids — the SAME definition ruleAffectedPageCount uses)
      // so a carried site-scope check (blocked-links, duplicate-title,
      // sitemap-*) whose pages live under `items` isn't undercounted in
      // GroupedCheck.carriedPages relative to the rule's total affected count.
      // Attributed the same way the merged items are below, so a carried
      // per-page check's resource items do not count as carried PAGES.
      const allPages = checkAffectedPages({
        pages: checkPages,
        items: items?.map((item) => attributeItemToPage(item, pageUrl)),
      });
      if (pageUrl) allPages.add(pageUrl);

      const checkName = (check as { name: string }).name;
      const checkMessage = (check as { message: string }).message;
      // Only counts are wildcarded. Everything else stays literal, so two
      // messages differing in a date, a decimal or a digit inside a word land
      // in different groups instead of being merged into a claim neither made.
      const shape = shapeOf(checkMessage);

      const key = `${checkName}${KEY_SEPARATOR}${status}${KEY_SEPARATOR}${shape.key}`;
      const existing = checkMap.get(key);

      const details = (check as { details?: Record<string, unknown> }).details;
      const componentOccurrences = (
        check as { componentOccurrences?: ComponentOccurrence[] }
      ).componentOccurrences;
      const siteResourceOccurrences = (
        check as { siteResourceOccurrences?: SiteResourceOccurrence[] }
      ).siteResourceOccurrences;
      const componentEvidence = (check as CheckResult).componentEvidence;
      const siteResourceEvidence = (check as CheckResult).siteResourceEvidence;
      // A folded aggregate check (#910) stands in for `details.occurrences`
      // per-page checks — count them all so "×N" badges stay truthful.
      const occurrences = checkOccurrences({ details });
      const checkLastSeen = (check as { lastSeenAt?: number }).lastSeenAt;

      // When message contains numbers that differ per page, auto-generate
      // an item to preserve per-page detail (only if check has no explicit items)
      const messageWasNormalized = shape.counts.length > 0;
      const autoItem =
        messageWasNormalized && pageUrl && !items?.length
          ? { id: pageUrl, label: checkMessage }
          : undefined;

      const tracksLcpEvidence =
        ruleId === LCP_PRELOAD_RULE && checkName === LCP_PRELOAD_CHECK;

      if (existing) {
        if (tracksLcpEvidence) {
          existing.lcpEvidence ??= new Map();
          recordLcpEvidence(existing.lcpEvidence, details, pageUrl);
        }
        existing.count += occurrences;
        if (isUnrendered) {
          existing.unrenderedCount =
            (existing.unrenderedCount ?? 0) + occurrences;
        }
        if (isCarried) {
          existing.carriedCount = (existing.carriedCount ?? 0) + occurrences;
          if (checkLastSeen !== undefined) {
            existing.lastSeenAt = Math.max(
              existing.lastSeenAt ?? 0,
              checkLastSeen
            );
          }
        }
        // Same key means the same literal text and the same count positions,
        // so the counts line up one for one. Widen each to the range it covers.
        if (existing.message !== checkMessage && messageWasNormalized) {
          for (const [index, incoming] of shape.counts.entries()) {
            const slot = existing.messageShape.counts[index];
            if (!slot) continue;
            slot.min = Math.min(slot.min, incoming.min);
            slot.max = Math.max(slot.max, incoming.max);
          }
          existing.message = renderMergedMessage(existing.messageShape);
        }
        if (pageUrl && !existing.pageSet.has(pageUrl)) {
          existing.pages.push(pageUrl);
          existing.pageSet.add(pageUrl);
        }
        for (const page of checkPages) {
          if (!existing.pageSet.has(page)) {
            existing.pages.push(page);
            existing.pageSet.add(page);
          }
        }
        if (isCarried) {
          for (const page of allPages) {
            if (!existing.carriedPageSet.has(page)) {
              existing.carriedPages = existing.carriedPages ?? [];
              existing.carriedPages.push(page);
              existing.carriedPageSet.add(page);
            }
          }
        }
        // Merge explicit items by id; a repeat of a known item (the same
        // script on another page) gains that page as a source, never a row.
        if (items) {
          for (const item of items) {
            const prev = existing.itemById.get(item.id);
            existing.itemById.set(
              item.id,
              mergeItemOccurrence(prev, item, pageUrl, existing.itemSeen)
            );
          }
        }
        // Merge auto-generated item from per-page message
        if (autoItem && !existing.itemById.has(autoItem.id)) {
          existing.itemById.set(autoItem.id, autoItem);
        }
        if (details) {
          existing.details = { ...existing.details, ...details };
        }
        if (componentOccurrences?.length) {
          // Two checks under one key can be the SAME observation arriving twice
          // (a carried finding re-merged with its fresh re-observation), which
          // would double every occurrence count. Dedupe on the full observation
          // key — page + component identity + provenance — so a genuinely
          // distinct element, which differs in its locator or structural
          // signature, is still kept alongside its lookalike.
          existing.componentOccurrences = dedupeOccurrences([
            ...(existing.componentOccurrences ?? []),
            ...componentOccurrences,
          ]);
        }
        if (siteResourceOccurrences?.length) {
          // Same hazard as the occurrence dedupe above: a carried finding
          // re-merged with its fresh re-observation would land twice and
          // double-count the pages a resource is claimed to reach. Identity is
          // the whole observation, so two genuinely different references to the
          // same map from one page are still both kept.
          existing.siteResourceOccurrences = dedupeSiteResources([
            ...(existing.siteResourceOccurrences ?? []),
            ...siteResourceOccurrences,
          ]);
        }
        if (componentEvidence) existing.componentEvidence = componentEvidence;
        if (siteResourceEvidence)
          existing.siteResourceEvidence = siteResourceEvidence;
      } else {
        const itemById = new Map<string, CheckItem>();
        const itemSeen = new Map<string, ItemSightings>();
        for (const item of items ?? []) {
          itemById.set(
            item.id,
            mergeItemOccurrence(itemById.get(item.id), item, pageUrl, itemSeen)
          );
        }
        // Add auto-generated item if not already covered by explicit items
        if (autoItem && !itemById.has(autoItem.id))
          itemById.set(autoItem.id, autoItem);
        const initialPages = pageUrl ? [pageUrl] : [];
        const initialPageSet = new Set(initialPages);
        for (const page of checkPages) {
          if (!initialPageSet.has(page)) {
            initialPages.push(page);
            initialPageSet.add(page);
          }
        }
        let lcpEvidence: Map<string, unknown[]> | undefined;
        if (tracksLcpEvidence) {
          lcpEvidence = new Map();
          recordLcpEvidence(lcpEvidence, details, pageUrl);
        }
        const initialCarriedPages = isCarried ? [...allPages] : [];
        const initialCarriedPageSet = new Set(initialCarriedPages);
        checkMap.set(key, {
          name: checkName,
          status: status as "fail" | "warn",
          message: checkMessage,
          messageShape: shape,
          count: occurrences,
          pages: initialPages,
          pageSet: initialPageSet,
          // Materialized from itemById once the rule's checks are all merged.
          items: undefined,
          itemById,
          itemSeen,
          carriedPages:
            initialCarriedPages.length > 0 ? initialCarriedPages : undefined,
          carriedPageSet: initialCarriedPageSet,
          details: details ? { ...details } : undefined,
          observation: (check as CheckResult).observation,
          lcpEvidence,
          componentOccurrences: componentOccurrences
            ? [...componentOccurrences]
            : undefined,
          siteResourceOccurrences: siteResourceOccurrences
            ? dedupeSiteResources(siteResourceOccurrences)
            : undefined,
          siteResourceEvidence,
          componentEvidence,
          value:
            typeof (check as { value?: unknown }).value === "string"
              ? (check as { value: string }).value
              : undefined,
          carriedCount: isCarried ? occurrences : undefined,
          lastSeenAt: isCarried ? checkLastSeen : undefined,
          unrenderedCount: isUnrendered ? occurrences : undefined,
        });
      }
    }

    // Strip internal Sets before output. Sort each check's pages/items by a
    // stable key so repeat audits emit affected-URL lists in identical order
    // (#150) — #114's bounded-concurrency rule execution otherwise leaves them
    // in nondeterministic insertion order, churning report diffs run-to-run.
    const checks = Array.from(checkMap.values()).map(
      ({
        pageSet: _,
        itemById,
        itemSeen: _____,
        carriedPageSet: ___,
        messageShape,
        lcpEvidence,
        ...check
      }) => {
        // #2300: pages can each list a different cookie and agree on the count
        // ("1 cookie(s)" on two pages, two cookies between them). A rule whose
        // message opens with its item count must not state fewer than the items
        // it lists, so the count widens to the range up to the merged items.
        const lead = messageShape.counts[0];
        if (
          meta.messageCountsItems === true &&
          lead &&
          messageShape.parts[0] === "" &&
          itemById.size > lead.max
        ) {
          lead.max = itemById.size;
          check.message = renderMergedMessage(messageShape);
        }
        if (lcpEvidence && lcpEvidence.size > 0) {
          // Added beside the legacy single-page fields, which stay for compatibility.
          check.details = {
            ...check.details,
            ...lcpPageEvidenceDetails(lcpEvidence),
          };
        }
        check.pages = [...check.pages].sort((a, b) =>
          a < b ? -1 : a > b ? 1 : 0
        );
        if (itemById.size > 0) {
          check.items = [...itemById.values()].sort((a, b) =>
            a.id < b.id ? -1 : a.id > b.id ? 1 : 0
          );
        }
        if (check.carriedPages) {
          check.carriedPages = [...check.carriedPages].sort((a, b) =>
            a < b ? -1 : a > b ? 1 : 0
          );
        }
        if (check.componentOccurrences) {
          // Codepoint order over the canonical observation key. `localeCompare`
          // over `JSON.stringify` would order by ICU collation AND by key
          // insertion order, so the same report could serialize differently on
          // two machines or after a payload round-trip.
          // Decorate-sort-undecorate: the key is a canonical serialization of
          // the whole observation, too expensive to rebuild inside a comparator.
          check.componentOccurrences = check.componentOccurrences
            .map((occurrence) => ({
              occurrence,
              key: componentOccurrenceKey(occurrence),
            }))
            .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
            .map((entry) => entry.occurrence);
        }
        if (check.siteResourceOccurrences) {
          // Codepoint order over the canonical observation key, for the same
          // reason as the occurrences above: `localeCompare` over a stringified
          // object orders by ICU collation and by key insertion order, so one
          // report could serialize two ways on two machines.
          check.siteResourceOccurrences = check.siteResourceOccurrences
            .map((occurrence) => ({
              occurrence,
              key: siteResourceKey(occurrence),
            }))
            .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
            .map((entry) => entry.occurrence);
        }
        return check;
      }
    );
    // Order the checks themselves deterministically too: checkMap preserves
    // first-seen insertion order, which depends on rule-execution order (#114),
    // so without this the per-rule check list still churns run-to-run (#150).
    checks.sort((a, b) => {
      const nameDiff = a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
      if (nameDiff !== 0) return nameDiff;
      const statusDiff = a.status < b.status ? -1 : a.status > b.status ? 1 : 0;
      if (statusDiff !== 0) return statusDiff;
      return a.message < b.message ? -1 : a.message > b.message ? 1 : 0;
    });
    const failCount = checks
      .filter((c) => c.status === "fail")
      .reduce((sum, c) => sum + c.count, 0);
    const warnCount = checks
      .filter((c) => c.status === "warn")
      .reduce((sum, c) => sum + c.count, 0);

    if (failCount === 0 && warnCount === 0) continue;

    // Effective severity derives from what actually happened: the rule's
    // meta severity only applies when a check failed. A rule with
    // severity "error" whose checks all came back "warn" is a warning —
    // reporting it as an error misstates the audit result.
    const metaSeverity = meta.severity as "error" | "warning" | "info";
    const severity: "error" | "warning" | "info" =
      failCount > 0
        ? metaSeverity
        : metaSeverity === "error"
          ? "warning"
          : metaSeverity;

    // A rule declared page-scope states facts about single pages: matching locators never merge them.
    const actionableComponentFixGroups =
      meta.findingScope === "page"
        ? []
        : componentFixGroups(ruleId, result.checks).map((group) => {
            const share = unitPageShare(group.affectedPageCount, crawledPages);
            return share ? { ...group, pageShare: share } : group;
          });
    const ruleNote = prevalenceNote(ruleId, prevalence);
    const rule: GroupedRule = {
      id: ruleId,
      scoreGroup:
        groupOverrideOf(ruleId) ??
        getCategoryGroup(normalizeCategoryCode(meta.category)),
      name: meta.name,
      description: meta.description,
      solution: meta.solution,
      severity,
      weight: meta.weight,
      // Fall back to deriving the sub-group for legacy reports whose meta
      // predates the subcategory field.
      subcategory:
        meta.subcategory ??
        (categoryKey === "blocking"
          ? deriveBlockingSubcategory(ruleId)
          : undefined),
      ...(meta.wcag && meta.wcag.length > 0 ? { wcag: meta.wcag } : {}),
      ...(meta.findingScope ? { findingScope: meta.findingScope } : {}),
      checks,
      failCount,
      warnCount,
      mixedProvenanceNote,
      ...(ruleNote ? { prevalenceNote: ruleNote } : {}),
      ...(actionableComponentFixGroups.length > 0
        ? { componentFixGroups: actionableComponentFixGroups }
        : {}),
      ...(crawledPages !== undefined && crawledPages > 0
        ? { crawledPages }
        : {}),
    };

    const rules = categoryMap.get(categoryKey) || [];
    rules.push(rule);
    categoryMap.set(categoryKey, rules);
  }

  const categories: GroupedCategory[] = [];
  for (const [code, rules] of categoryMap) {
    const failCount = rules.reduce((sum, r) => sum + r.failCount, 0);
    const warnCount = rules.reduce((sum, r) => sum + r.warnCount, 0);

    // Cluster by subcategory (higher priority first) so sub-grouped renderers
    // can emit a header on change; rules without a subcategory keep pure
    // weight ordering (all share priority 0).
    categories.push({
      code,
      name: getCategoryName(code),
      group: getCategoryGroup(code),
      rules: rules.sort((a, b) => {
        // Severity leads (error → recommendation/info → warning), then the
        // existing subcategory/weight/id tiebreakers within each severity.
        const sevDiff =
          RULE_SEVERITY_RANK[a.severity] - RULE_SEVERITY_RANK[b.severity];
        if (sevDiff !== 0) return sevDiff;
        const prevDiff = prevalenceRank(a) - prevalenceRank(b);
        if (prevDiff !== 0) return prevDiff;
        const subDiff =
          getSubcategoryPriority(b.subcategory ?? "") -
          getSubcategoryPriority(a.subcategory ?? "");
        if (subDiff !== 0) return subDiff;
        const weightDiff = b.weight - a.weight;
        if (weightDiff !== 0) return weightDiff;
        // Tie-break EQUAL-weight, equal-subcategory rules by id so repeat audits
        // emit rules in a stable order (#150). Weight/subcategory stay the
        // PRIMARY keys — id only breaks exact ties.
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      }),
      failCount,
      warnCount,
    });
  }

  return categories.sort((a, b) => {
    // Severity leads (error → recommendation/info → warning, #1017), matching
    // the per-rule ordering above and cloud's category-score ordering: a
    // category's rules are already severity-sorted, so rules[0] IS its most
    // severe rule. Falls back to the topic-priority table, then category
    // code, as before.
    const aSev = RULE_SEVERITY_RANK[a.rules[0].severity];
    const bSev = RULE_SEVERITY_RANK[b.rules[0].severity];
    if (aSev !== bSev) return aSev - bSev;

    const aPri = getCategoryPriority(a.code);
    const bPri = getCategoryPriority(b.code);
    const priDiff = bPri - aPri;
    if (priDiff !== 0) return priDiff;
    // Tie-break equal-priority categories by code so repeat audits emit
    // categories in a stable order (#150). categoryMap preserves first-seen
    // insertion order, which follows nondeterministic rule iteration.
    return a.code < b.code ? -1 : a.code > b.code ? 1 : 0;
  });
}

/**
 * Bucket already-grouped categories into their top-level groups (#626), for
 * renderers that show a group → category → rules tree. Groups are emitted in
 * canonical display order (GROUP_CODES); categories keep their incoming order
 * (severity-then-priority-sorted by {@link groupIssuesByCategory}, #1017).
 * Only groups with at least one category are returned.
 */
export function groupCategoriesByGroup(
  categories: GroupedCategory[]
): GroupedGroup[] {
  const byGroup = new Map<string, GroupedCategory[]>();
  for (const category of categories) {
    const list = byGroup.get(category.group) ?? [];
    list.push(category);
    byGroup.set(category.group, list);
  }

  const groups: GroupedGroup[] = [];
  for (const code of GROUP_CODES) {
    const cats = byGroup.get(code);
    if (!cats || cats.length === 0) continue;
    groups.push({
      code,
      name: getGroupName(code),
      categories: cats,
      failCount: cats.reduce((sum, c) => sum + c.failCount, 0),
      warnCount: cats.reduce((sum, c) => sum + c.warnCount, 0),
    });
  }
  return groups;
}

/** A rule lifted out of its category, carrying the category context a flat renderer needs. */
export interface FlatIssue extends GroupedRule {
  /** Category code, e.g. "crawl". */
  categoryCode: string;
  /** Category display name, e.g. "Crawlability". */
  categoryName: string;
  /** Top-level group code (#626), e.g. "seo". */
  group: string;
}

/**
 * Flatten every category's rules into ONE list ordered by severity first
 * (#1536): error → recommendation (info) → warning, then category priority,
 * then rule weight, then rule id.
 *
 * {@link groupIssuesByCategory} sorts severity only WITHIN a category, so a
 * renderer that concatenates categories interleaves severities — crawl's
 * errors and warnings both land above a11y's errors. Severity is the property
 * a reader (or a coding agent) triages on, so it has to be the outermost key.
 * Renderers that still want the category tree keep using the grouped shape.
 */
export function flattenIssuesBySeverity(
  categories: GroupedCategory[]
): FlatIssue[] {
  const flat: FlatIssue[] = categories.flatMap((category) =>
    category.rules.map((rule) => ({
      ...rule,
      categoryCode: category.code,
      categoryName: category.name,
      group: rule.scoreGroup ?? category.group,
    }))
  );

  return flat.sort((a, b) => {
    const sevDiff =
      RULE_SEVERITY_RANK[a.severity] - RULE_SEVERITY_RANK[b.severity];
    if (sevDiff !== 0) return sevDiff;
    const prevDiff = prevalenceRank(a) - prevalenceRank(b);
    if (prevDiff !== 0) return prevDiff;
    const priDiff =
      getCategoryPriority(b.categoryCode) - getCategoryPriority(a.categoryCode);
    if (priDiff !== 0) return priDiff;
    // Equal-priority categories: keep each one's rules together rather than
    // interleaving two categories that happen to share a priority.
    if (a.categoryCode !== b.categoryCode) {
      return a.categoryCode < b.categoryCode ? -1 : 1;
    }
    const weightDiff = b.weight - a.weight;
    if (weightDiff !== 0) return weightDiff;
    // Stable across repeat audits (#150).
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

/** A rule that ran and found nothing to report, for `--include-passed`. */
export interface PassedRule {
  id: string;
  name: string;
  /** Category code, e.g. "core". */
  categoryCode: string;
  /** Category display name, e.g. "Core SEO". */
  categoryName: string;
  /** The rule's declared scope: a site rule checks the site once. */
  scope: "page" | "site";
  /**
   * Distinct pages with a passing check. Usually 0 for a site-scope rule, and
   * 0 for a page-scope rule whose pass rows carry no page.
   */
  pages: number;
}

/**
 * The rules that passed: at least one passing check and no failing or warning
 * one. {@link groupIssuesByCategory} drops passes, so without this a report
 * says how many checks passed but never which.
 *
 * Info and skipped checks neither qualify nor disqualify a rule. A capped
 * published report and a JSON report read back with `--input` hold no pass
 * rows, so they list nothing.
 *
 * Ordered like {@link flattenIssuesBySeverity} without the severity key:
 * category priority, category code, rule weight, rule id.
 */
export function listPassedRules(
  ruleResults: Record<
    string,
    {
      meta: { name: string; category: string; weight: number; scope?: string };
      checks: ReadonlyArray<{
        status: string;
        pageUrl?: string;
        pages?: string[];
      }>;
    }
  >
): PassedRule[] {
  const passed: Array<PassedRule & { weight: number }> = [];
  for (const [ruleId, result] of Object.entries(ruleResults)) {
    const pages = new Set<string>();
    let hasPass = false;
    let hasIssue = false;
    for (const check of result.checks) {
      if (check.status === "fail" || check.status === "warn") {
        hasIssue = true;
        break;
      }
      if (check.status !== "pass") continue;
      hasPass = true;
      if (check.pageUrl) pages.add(check.pageUrl);
      for (const page of check.pages ?? []) pages.add(page);
    }
    if (!hasPass || hasIssue) continue;

    const category = ruleCategoryCode(ruleId, result.meta.category);
    const categoryCode = isValidCategory(category) ? category : OTHER_CATEGORY;
    passed.push({
      id: ruleId,
      name: result.meta.name,
      categoryCode,
      categoryName: getCategoryName(categoryCode),
      // Read from the rule, never inferred from missing pageUrls: a page rule
      // whose pass rows carry no page is not site-wide.
      scope: result.meta.scope === "site" ? "site" : "page",
      pages: pages.size,
      weight: result.meta.weight,
    });
  }

  return passed
    .sort((a, b) => {
      const priDiff =
        getCategoryPriority(b.categoryCode) -
        getCategoryPriority(a.categoryCode);
      if (priDiff !== 0) return priDiff;
      if (a.categoryCode !== b.categoryCode) {
        return a.categoryCode < b.categoryCode ? -1 : 1;
      }
      const weightDiff = b.weight - a.weight;
      if (weightDiff !== 0) return weightDiff;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    })
    .map(({ weight: _, ...rule }) => rule);
}

/**
 * The passed rules a report lists with `--include-passed`: none without the
 * flag, and none for a failed or blocked run, whose few passes (site checks run
 * against the seed) say nothing about the site.
 */
export function reportPassedRules(
  report: {
    status?: AuditStatus;
    ruleResults: Parameters<typeof listPassedRules>[0];
  },
  includePassed: boolean | undefined
): PassedRule[] {
  if (!includePassed || isAuditFailed(report.status)) return [];
  return listPassedRules(report.ruleResults);
}

/**
 * Where a passed rule held: "site-wide", "12 pages", "1 page", or "pages not
 * recorded" for a page rule whose pass rows carry no page.
 */
export function passedRuleScope(rule: PassedRule): string {
  if (rule.scope === "site") return "site-wide";
  if (rule.pages === 0) return "pages not recorded";
  return `${rule.pages} page${rule.pages === 1 ? "" : "s"}`;
}
