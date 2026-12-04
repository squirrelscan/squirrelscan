// #2460: pages of one language joined by hreflang in one direction only are alternates for the
// duplicate rules. The missing return link is `i18n/hreflang-targets`' finding, not theirs.

import type { PageFeatureRow, SiteQuery } from "@squirrelscan/core-contracts";

import { parsePage } from "@squirrelscan/parser";
import { describe, expect, test } from "bun:test";

import type { Rule, RuleContext, SiteData } from "../src/types";

import { duplicateDescriptionRule } from "../src/content/duplicate-description";
import { duplicateTitleRule } from "../src/content/duplicate-title";

const BASE = "https://shop.example";
const TITLE = "Shoes";
const DESCRIPTION = "Shoes for every market";

interface P {
  path: string;
  /** [hreflang, path] pairs the page lists. */
  alternates?: Array<[string, string]>;
  title?: string;
  description?: string;
}

const html = (p: P) =>
  `<!doctype html><html lang="en"><head><title>${p.title ?? TITLE}</title>` +
  `<meta name="description" content="${p.description ?? DESCRIPTION}">` +
  (p.alternates ?? [])
    .map(
      ([lang, path]) =>
        `<link rel="alternate" hreflang="${lang}" href="${BASE}${path}">`
    )
    .join("") +
  `</head><body><h1>x</h1></body></html>`;

const site = (pages: P[]): SiteData => ({
  baseUrl: BASE,
  pages: pages.map((p) => ({
    url: `${BASE}${p.path}`,
    statusCode: 200,
    parsed: parsePage(html(p), `${BASE}${p.path}`) as never,
  })),
  robotsTxt: null,
  sitemaps: null,
});

const query = (pages: P[]): SiteQuery => {
  const rows = pages.map((p) => {
    const parsed = parsePage(html(p), `${BASE}${p.path}`);
    return {
      normalizedUrl: `${BASE}${p.path}`,
      title: parsed.meta.title,
      description: parsed.meta.description,
      canonical: parsed.meta.canonical ?? null,
      robotsNoindex: false,
      hreflangAlternates: parsed.hreflangAlternates,
    } as unknown as PageFeatureRow;
  });
  return {
    pageCount: () => rows.length,
    async *pagesMatching(pred: (r: PageFeatureRow) => boolean) {
      for (const r of rows) if (pred(r)) yield r;
    },
  } as unknown as SiteQuery;
};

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

/** The Shopify Markets shape: only /en-jp lists the other two markets (and itself). */
const markets = (lang = "en"): P[] => [
  { path: "/collections/shoes" },
  { path: "/en-eu/collections/shoes" },
  {
    path: "/en-jp/collections/shoes",
    alternates: [
      [lang, "/en-jp/collections/shoes"],
      [lang, "/collections/shoes"],
      [lang, "/en-eu/collections/shoes"],
    ],
  },
];

const RULES = [
  ["content/duplicate-description", duplicateDescriptionRule],
  ["content/duplicate-title", duplicateTitleRule],
] as const;

describe("one-way same-language hreflang alternates are not duplicates (#2460)", () => {
  for (const [name, rule] of RULES) {
    for (const path of ["legacy", "streaming"] as const) {
      describe(`${name} (${path})`, () => {
        test("three markets of one language joined one-way pass", async () => {
          expect(await status(rule, markets(), path)).toBe("pass");
        });
        test("a one-way link to another language is still a duplicate", async () => {
          const pages: P[] = [
            { path: "/a" },
            {
              path: "/b",
              alternates: [
                ["en", "/b"],
                ["de", "/a"],
              ],
            },
          ];
          expect(await status(rule, pages, path)).toBe("warn");
        });
        test("a one-way link without a self-referencing hreflang proves no language", async () => {
          const pages: P[] = [
            { path: "/a" },
            { path: "/b", alternates: [["en", "/a"]] },
          ];
          expect(await status(rule, pages, path)).toBe("warn");
        });
        test("unrelated pages of one language are still duplicates", async () => {
          const pages: P[] = [
            ...markets(),
            { path: "/collections/boots" },
            { path: "/collections/sandals" },
          ];
          expect(await status(rule, pages, path)).toBe("warn");
        });
      });
    }
  }
});
