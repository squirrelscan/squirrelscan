// content/duplicate-description - Duplicate meta description detection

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
  name: "duplicate-description",
  status: "skipped",
  message: "Insufficient pages to check for duplicates",
};

// First-seen-ordered duplicate groups (>1 url) from a desc→urls map. Shared so
// the legacy and streaming paths produce an identical `duplicates` list.
function findDuplicates(
  descToUrls: Map<string, string[]>
): { desc: string; urls: string[] }[] {
  const duplicates: { desc: string; urls: string[] }[] = [];
  for (const [desc, urls] of descToUrls) {
    if (urls.length > 1) {
      duplicates.push({ desc, urls });
    }
  }
  return duplicates;
}

// Shared result builder — identical output regardless of how the map was built.
function buildCheck(
  duplicates: { desc: string; urls: string[] }[]
): CheckResult {
  if (duplicates.length > 0) {
    const totalDuplicatePages = duplicates.reduce(
      (sum, d) => sum + d.urls.length,
      0
    );
    return {
      name: "duplicate-description",
      status: "warn",
      message: `${duplicates.length} duplicate description(s) found across ${totalDuplicatePages} pages`,
      items: duplicates.map((d) => ({
        id: clampItemString(d.desc, 60),
        label: `"${clampItemString(d.desc, 40)}..." (${d.urls.length} pages)`,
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
    name: "duplicate-description",
    status: "pass",
    message: "All pages have unique meta descriptions",
  };
}

// Streaming path (#1022): build the desc→urls map from page_features scalars via
// the async cursor, in normalized_url order (== the legacy site.pages order),
// re-deriving the lowercase/trim key exactly as the legacy path does. Noindex
// pages are left out of both paths (pub#457): their description is never shown.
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

  const descToUrls = new Map<string, string[]>();
  // Pages naming another URL as canonical, resolved against the crawl below (#2452).
  const canonicalTargets = new Map<string, string>();
  for await (const row of siteQuery.pagesMatching(() => true)) {
    if (skipNoindex && row.robotsNoindex) continue;
    const desc = row.description?.trim().toLowerCase();
    if (!desc) continue;

    const target = canonicalTargetId(row.normalizedUrl, row.canonical);
    if (target !== null) canonicalTargets.set(row.normalizedUrl, target);
    const urls = descToUrls.get(desc) || [];
    urls.push(row.normalizedUrl);
    descToUrls.set(desc, urls);
  }
  const consolidated = await canonicalizedAwayUrls(siteQuery, canonicalTargets);
  if (consolidated.size > 0) {
    for (const [key, urls] of descToUrls) {
      descToUrls.set(
        key,
        urls.filter((u) => !consolidated.has(u))
      );
    }
  }

  const duplicates = findDuplicates(descToUrls);
  const variants = await RegionVariantIndex.fromSiteQuery(
    siteQuery,
    duplicates.flatMap((d) => d.urls)
  );
  checks.push(
    buildCheck(variants.withoutVariantOnlyGroups(duplicates, (d) => d.urls))
  );
  return { checks };
}

export const duplicateDescriptionRule: Rule = {
  meta: {
    id: "content/duplicate-description",
    name: "Duplicate Description",
    description: "Checks for duplicate meta descriptions across the site",
    solution:
      "Each page should have a unique meta description that summarizes its specific content. Duplicate descriptions reduce click-through rates and provide poor user experience in search results. Write unique, compelling descriptions for each page. For pages without unique content (like paginated results), consider using no description rather than a duplicate.",
    category: "content",
    scope: "site",
    comparisonSet: "listed-pages",
    findingScope: "resource",
    severity: "warning",
    weight: 5,
    // Check names by outcome class (#1741, #2346).
    checks: [
      { name: "duplicate-description", outcome: "problem" },
      {
        name: "duplicate-description",
        outcome: "clean",
        clears: ["duplicate-description"],
      },
      { name: "duplicate-description", outcome: "skipped" },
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

    // Group pages by description
    const descToUrls = new Map<string, string[]>();

    const crawled = crawledPageKeys(pages.map((p) => p.url));
    for (const page of pages) {
      if (excludesNoindexPage(ctx.site, page.parsed, page.headers)) continue;
      if (redirectedAway(page.url, page.finalUrl, crawled)) continue;
      if (canonicalizedAway(page.url, page.parsed.meta.canonical, crawled)) {
        continue;
      }
      const desc = page.parsed.meta.description?.trim().toLowerCase();
      if (!desc) continue;

      const urls = descToUrls.get(desc) || [];
      urls.push(page.url);
      descToUrls.set(desc, urls);
    }

    const duplicates = findDuplicates(descToUrls);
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
