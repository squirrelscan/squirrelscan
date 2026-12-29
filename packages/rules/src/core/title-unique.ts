// core/title-unique - Unique title check (site-scope)

import type { SiteQuery } from "@squirrelscan/core-contracts";

import { clampItemString } from "@squirrelscan/core-contracts/clamp";
import { crawledPageKeys, redirectedAway } from "@squirrelscan/utils/url";

import type { Rule, RuleContext, RuleResult, CheckResult } from "../types";

import { excludesNoindexPage, skipsNoindexPages } from "../shared/noindex";
import { RegionVariantIndex } from "../shared/region-variants";

const SKIP_CHECK: CheckResult = {
  name: "title-unique",
  status: "skipped",
  message: "Need multiple pages to check uniqueness",
};

// This rule normalizes titles by lowercasing AND collapsing internal whitespace
// (distinct from content/duplicate-title, which only lowercases).
function normalizeTitle(rawTitle: string): string {
  return rawTitle.toLowerCase().replace(/\s+/g, " ");
}

// First-seen-ordered duplicate groups (>1 url). Shared so the legacy and
// streaming paths produce an identical `duplicates` list.
function findDuplicates(
  titleMap: Map<string, string[]>
): Array<{ title: string; count: number; urls: string[] }> {
  const duplicates: Array<{ title: string; count: number; urls: string[] }> =
    [];
  for (const [title, urls] of titleMap) {
    if (urls.length > 1) {
      duplicates.push({ title, count: urls.length, urls });
    }
  }
  return duplicates;
}

// Shared result builder — identical output regardless of how the map was built.
function buildCheck(
  duplicates: Array<{ title: string; count: number; urls: string[] }>
): CheckResult {
  if (duplicates.length === 0) {
    return {
      name: "title-unique",
      status: "pass",
      message: "All page titles are unique",
    };
  }

  const totalDuplicatePages = duplicates.reduce((sum, d) => sum + d.count, 0);
  return {
    name: "title-unique",
    status: "warn",
    message: `${duplicates.length} duplicate title(s) affecting ${totalDuplicatePages} pages`,
    items: duplicates.map((d) => ({
      id: clampItemString(d.title, 60),
      label: `"${clampItemString(d.title, 40)}..." (${d.count} pages)`,
      sourcePages: d.urls,
      meta: { pageCount: d.count },
    })),
    details: {
      totalDuplicates: duplicates.length,
      totalPages: totalDuplicatePages,
    },
  };
}

// Streaming path (#1022): build the normalizedTitle→urls map from page_features
// scalars via the async cursor, in normalized_url order (== the legacy
// site.pages order), re-deriving the key exactly as the legacy path does. Noindex
// pages are left out of both paths (pub#457): their titles never meet in search.
// Reciprocal same-language hreflang variants count as one page on both paths
// (#489), read from the same parser-extracted alternates.
async function runViaSiteQuery(
  siteQuery: SiteQuery,
  skipNoindex: boolean
): Promise<RuleResult> {
  const checks: CheckResult[] = [];
  if (siteQuery.pageCount() < 2) {
    checks.push(SKIP_CHECK);
    return { checks };
  }

  const titleMap = new Map<string, string[]>();
  for await (const row of siteQuery.pagesMatching(() => true)) {
    if (skipNoindex && row.robotsNoindex) continue;
    const title = row.title?.trim() || "";
    if (!title) continue;

    const normalizedTitle = normalizeTitle(title);
    if (!titleMap.has(normalizedTitle)) {
      titleMap.set(normalizedTitle, []);
    }
    titleMap.get(normalizedTitle)!.push(row.normalizedUrl);
  }

  const duplicates = findDuplicates(titleMap);
  const variants = await RegionVariantIndex.fromSiteQuery(
    siteQuery,
    duplicates.flatMap((d) => d.urls)
  );
  checks.push(
    buildCheck(variants.withoutVariantOnlyGroups(duplicates, (d) => d.urls))
  );
  return { checks };
}

export const titleUniqueRule: Rule = {
  meta: {
    id: "core/title-unique",
    name: "Title Uniqueness",
    description: "Checks that page titles are unique across the site",
    solution:
      "Each page should have a unique title that accurately describes its content. Duplicate titles confuse search engines and users about which page to display. Use a pattern like 'Page Topic | Brand Name' to ensure uniqueness. CMS often generate duplicate titles - audit and customize them.",
    category: "core",
    scope: "site",
    findingScope: "resource",
    severity: "warning",
    weight: 5,
    // Check names by outcome class (#1741, #2218).
    checks: [
      { name: "title-unique", outcome: "problem" },
      { name: "title-unique", outcome: "clean", clears: ["title-unique"] },
      { name: "title-unique", outcome: "skipped" },
    ],
  },

  run(ctx: RuleContext): RuleResult | Promise<RuleResult> {
    if (ctx.siteQuery) {
      return runViaSiteQuery(ctx.siteQuery, skipsNoindexPages(ctx.site));
    }

    const checks: CheckResult[] = [];

    if (!ctx.site?.pages || ctx.site.pages.length < 2) {
      checks.push(SKIP_CHECK);
      return { checks };
    }

    // Collect all titles and their pages
    const titleMap = new Map<string, string[]>();

    const crawled = crawledPageKeys(ctx.site.pages.map((p) => p.url));
    for (const page of ctx.site.pages) {
      if (excludesNoindexPage(ctx.site, page.parsed, page.headers)) continue;
      if (redirectedAway(page.url, page.finalUrl, crawled)) continue;
      const title = page.parsed.meta.title?.trim() || "";
      if (!title) continue;

      // Normalize for comparison (lowercase, collapse whitespace)
      const normalizedTitle = normalizeTitle(title);

      if (!titleMap.has(normalizedTitle)) {
        titleMap.set(normalizedTitle, []);
      }
      titleMap.get(normalizedTitle)!.push(page.url);
    }

    const duplicates = findDuplicates(titleMap);
    const variants = RegionVariantIndex.fromPages(
      ctx.site.pages,
      duplicates.flatMap((d) => d.urls)
    );
    checks.push(
      buildCheck(variants.withoutVariantOnlyGroups(duplicates, (d) => d.urls))
    );
    return { checks };
  },
};
