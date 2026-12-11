// #2452: a page whose rel=canonical names another crawled page is consolidated
// into it, so duplicate title and description count the content once.

import type { PageFeatureRow, SiteQuery } from "@squirrelscan/core-contracts";

import { parsePage } from "@squirrelscan/parser";
import { describe, expect, test } from "bun:test";

import type { Rule, RuleContext, SiteData } from "../src/types";

import { duplicateDescriptionRule } from "../src/content/duplicate-description";
import { duplicateTitleRule } from "../src/content/duplicate-title";

const BASE = "https://shop.example";
const SAME = { title: "Saddle shop", description: "A saddle shop description" };

interface P {
  path: string;
  canonical?: string;
  title?: string;
  description?: string;
}

const html = (p: P) =>
  `<!doctype html><html lang="en"><head><title>${p.title ?? SAME.title}</title>` +
  `<meta name="description" content="${p.description ?? SAME.description}">` +
  (p.canonical ? `<link rel="canonical" href="${p.canonical}">` : "") +
  `</head><body><h1>x</h1></body></html>`;

function site(pages: P[]): SiteData {
  return {
    baseUrl: BASE,
    pages: pages.map((p) => ({
      url: `${BASE}${p.path}`,
      statusCode: 200,
      parsed: parsePage(html(p), `${BASE}${p.path}`) as never,
    })),
    robotsTxt: null,
    sitemaps: null,
  };
}

function query(pages: P[]): SiteQuery {
  const rows = pages.map((p) => {
    const parsed = parsePage(html(p), `${BASE}${p.path}`);
    return {
      normalizedUrl: `${BASE}${p.path}`,
      title: parsed.meta.title,
      description: parsed.meta.description,
      canonical: parsed.meta.canonical ?? null,
      robotsNoindex: false,
      hreflangAlternates: [],
    } as unknown as PageFeatureRow;
  });
  return {
    pageCount: () => rows.length,
    async *pagesMatching(pred: (r: PageFeatureRow) => boolean) {
      for (const r of rows) if (pred(r)) yield r;
    },
  } as unknown as SiteQuery;
}

async function status(
  rule: Rule,
  pages: P[],
  path: "legacy" | "streaming"
): Promise<string> {
  const ctx = {
    page: { url: BASE, html: "", statusCode: 200, loadTime: 0, headers: {} },
    parsed: {} as never,
    options: {},
    ...(path === "legacy"
      ? { site: site(pages) }
      : { siteQuery: query(pages) }),
  } as unknown as RuleContext;
  const result = await rule.run(ctx);
  return result.checks[0]!.status;
}

const RULES = [
  ["content/duplicate-description", duplicateDescriptionRule],
  ["content/duplicate-title", duplicateTitleRule],
] as const;

describe("duplicate title and description skip canonicalized pages (#2452)", () => {
  for (const [name, rule] of RULES) {
    for (const path of ["legacy", "streaming"] as const) {
      describe(`${name} (${path})`, () => {
        test("a page canonical to another crawled page is not a duplicate of it", async () => {
          const pages: P[] = [
            { path: "/", title: "Home", description: "Home description" },
            { path: "/a", canonical: `${BASE}/b` },
            { path: "/b", canonical: `${BASE}/b` },
          ];
          expect(await status(rule, pages, path)).toBe("pass");
        });
        test("a relative canonical and a missing canonical resolve the same way", async () => {
          const pages: P[] = [{ path: "/a", canonical: "/b" }, { path: "/b" }];
          expect(await status(rule, pages, path)).toBe("pass");
        });
        test("two self-canonical pages are still duplicates", async () => {
          const pages: P[] = [
            { path: "/a", canonical: `${BASE}/a` },
            { path: "/b", canonical: `${BASE}/b` },
          ];
          expect(await status(rule, pages, path)).toBe("warn");
        });
        test("pages canonical to different targets are still duplicates", async () => {
          const pages: P[] = [
            { path: "/a", canonical: `${BASE}/x` },
            { path: "/b", canonical: `${BASE}/y` },
          ];
          expect(await status(rule, pages, path)).toBe("warn");
        });
        test("a canonical to a page the crawl never reached does not hide a duplicate", async () => {
          const pages: P[] = [
            { path: "/a", canonical: `${BASE}/gone` },
            { path: "/b" },
          ];
          expect(await status(rule, pages, path)).toBe("warn");
        });
      });
    }
  }
});
