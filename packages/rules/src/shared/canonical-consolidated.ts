// Pages consolidated by rel=canonical, for the duplicate title and description
// rules (squirrelscan/squirrelscan#2452).
//
// A page whose rel=canonical names another crawled URL is already merged into
// that URL by search engines: only the target is indexed, so the text they share
// has no effect and the finding could not be fixed without removing the
// canonical. The rules count the content once, on the target. A target the crawl
// never reached leaves the page as the only copy, so it still counts (the same
// rule as `redirectedAway`). A missing canonical is self-referencing.

import type { SiteQuery } from "@squirrelscan/core-contracts";

import { identity } from "./region-variants";

/** Identity of the other page `canonical` names, or null when it is self, absent or unparseable. */
export function canonicalTargetId(
  url: string,
  canonical: string | null | undefined
): string | null {
  const declared = canonical?.trim();
  if (!declared) return null;
  const self = identity(url);
  const target = identity(declared, url);
  if (self === null || target === null || target === self) return null;
  return target;
}

/** Legacy path: whether the page canonicalises to a different page that is in the crawl. */
export function canonicalizedAway(
  url: string,
  canonical: string | null | undefined,
  crawled: ReadonlySet<string> // crawledPageKeys of every page
): boolean {
  const target = canonicalTargetId(url, canonical);
  return target !== null && crawled.has(target);
}

/**
 * Streaming path: of `pending` (page url -> canonical target identity), the urls whose
 * target is a crawled row. One cursor pass, made only when some page names another canonical.
 */
export async function canonicalizedAwayUrls(
  siteQuery: SiteQuery,
  pending: ReadonlyMap<string, string>
): Promise<Set<string>> {
  const out = new Set<string>();
  if (pending.size === 0) return out;
  const targets = new Set(pending.values());
  const found = new Set<string>();
  for await (const row of siteQuery.pagesMatching((r) => {
    const id = identity(r.normalizedUrl);
    return id !== null && targets.has(id);
  })) {
    const id = identity(row.normalizedUrl);
    if (id !== null) found.add(id);
  }
  for (const [url, target] of pending) if (found.has(target)) out.add(url);
  return out;
}
