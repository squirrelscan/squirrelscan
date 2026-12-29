// content/duplicate-title - Duplicate title detection across site

import type { SiteQuery } from "@squirrelscan/core-contracts";

import { clampItemString } from "@squirrelscan/core-contracts/clamp";
import { crawledPageKeys, redirectedAway } from "@squirrelscan/utils/url";

import type { Rule, RuleContext, RuleResult, CheckResult } from "../types";

import {
  canonicalTargetId,
  canonicalizedAway,
  canonicalizedAwayUrls,
} from "../shared/canonical-consolidated";
import { excludesNoindexPage, skipsNoindexPages } from "../shared/noindex";
import { RegionVariantIndex } from "../shared/region-variants";

const SKIP_CHECK: CheckResult = {
  name: "duplicate-title",
  status: "skipped",
  message: "Insufficient pages to check for duplicates",
};

// First-seen-ordered duplicate groups (>1 url) from a title→urls map. Shared so
// the legacy and streaming paths produce an identical `duplicates` list.
function findDuplicates(
  titleToUrls: Map<string, string[]>
): { title: string; urls: string[] }[] {
  const duplicates: { title: string; urls: string[] }[] = [];
  for (const [title, urls] of titleToUrls) {
    if (urls.length > 1) {
      duplicates.push({ title, urls });
    }
  }
  return duplicates;
}

// Shared result builder — identical output regardless of how the map was built.
function buildCheck(
  duplicates: { title: string; urls: string[] }[]
): CheckResult {
  if (duplicates.length > 0) {
    const totalDuplicatePages = duplicates.reduce(
      (sum, d) => sum + d.urls.length,
      0
    );
    return {
      name: "duplicate-title",
      status: "warn",
      message: `${duplicates.length} duplicate title(s) found across ${totalDuplicatePages} pages`,
      items: duplicates.map((d) => ({
        id: clampItemString(d.title, 60),
        label: `"${clampItemString(d.title, 40)}..." (${d.urls.length} pages)`,
        sourcePages: d.urls,
        meta: { pageCount: d.urls.length },
      })),
      details: {
        totalDuplicates: duplicates.length,
        totalPages: totalDuplicatePages,
      },
    };
  }
  return {
    name: "duplicate-title",
    status: "pass",
    message: "All pages have unique titles",
  };
}

// Streaming path (#1022): build the title→urls map from page_features scalars via
// the async cursor, in normalized_url order (== the legacy site.pages order),
// re-deriving the lowercase/trim key exactly as the legacy path does. Keeps only
// bounded scalars resident — no parsed pages. Noindex pages are left out of both
// paths (pub#457): a title that never appears in search cannot compete there.
// Pages canonicalised to another crawled page are left out of both paths (#2452).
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

  const titleToUrls = new Map<string, string[]>();
  // Pages naming another URL as canonical, resolved against the crawl below (#2452).
  const canonicalTargets = new Map<string, string>();
  for await (const row of siteQuery.pagesMatching(() => true)) {
    if (skipNoindex && row.robotsNoindex) continue;
    const title = row.title?.trim().toLowerCase();
    if (!title) continue;

    const target = canonicalTargetId(row.normalizedUrl, row.canonical);
    if (target !== null) canonicalTargets.set(row.normalizedUrl, target);
    const urls = titleToUrls.get(title) || [];
    urls.push(row.normalizedUrl);
    titleToUrls.set(title, urls);
  }
  const consolidated = await canonicalizedAwayUrls(siteQuery, canonicalTargets);
  if (consolidated.size > 0) {
    for (const [key, urls] of titleToUrls) {
      titleToUrls.set(
        key,
        urls.filter((u) => !consolidated.has(u))
      );
    }
  }

  const duplicates = findDuplicates(titleToUrls);
  const variants = await RegionVariantIndex.fromSiteQuery(
    siteQuery,
    duplicates.flatMap((d) => d.urls)
  );
  checks.push(
    buildCheck(variants.withoutVariantOnlyGroups(duplicates, (d) => d.urls))
  );
  return { checks };
}

export const duplicateTitleRule: Rule = {
  meta: {
    id: "content/duplicate-title",
    name: "Duplicate Title",
    description: "Checks for duplicate title tags across the site",
    solution:
      "Each page should have a unique title tag that accurately describes its content. Duplicate titles confuse search engines about which page to rank and make your pages less distinguishable in search results. Use unique, descriptive titles that include relevant keywords. For similar pages (e.g., pagination), add differentiating elements like page numbers or category names.",
    category: "content",
    scope: "site",
    findingScope: "resource",
    severity: "warning",
    weight: 6,
    // Check names by outcome class (#1741, #2346).
    checks: [
      { name: "duplicate-title", outcome: "problem" },
      {
        name: "duplicate-title",
        outcome: "clean",
        clears: ["duplicate-title"],
      },
      { name: "duplicate-title", outcome: "skipped" },
    ],
  },

  run(ctx: RuleContext): RuleResult | Promise<RuleResult> {
    if (ctx.siteQuery) {
      return runViaSiteQuery(ctx.siteQuery, skipsNoindexPages(ctx.site));
    }

    const checks: CheckResult[] = [];
    const pages = ctx.site?.pages;

    if (!pages || pages.length < 2) {
      checks.push(SKIP_CHECK);
      return { checks };
    }

    // Group pages by title
    const titleToUrls = new Map<string, string[]>();

    const crawled = crawledPageKeys(pages.map((p) => p.url));
    for (const page of pages) {
      if (excludesNoindexPage(ctx.site, page.parsed, page.headers)) continue;
      if (redirectedAway(page.url, page.finalUrl, crawled)) continue;
      if (canonicalizedAway(page.url, page.parsed.meta.canonical, crawled)) {
        continue;
      }
      const title = page.parsed.meta.title?.trim().toLowerCase();
      if (!title) continue;

      const urls = titleToUrls.get(title) || [];
      urls.push(page.url);
      titleToUrls.set(title, urls);
    }

    const duplicates = findDuplicates(titleToUrls);
    const variants = RegionVariantIndex.fromPages(
      pages,
      duplicates.flatMap((d) => d.urls)
    );
    checks.push(
      buildCheck(variants.withoutVariantOnlyGroups(duplicates, (d) => d.urls))
    );
    return { checks };
  },
};
