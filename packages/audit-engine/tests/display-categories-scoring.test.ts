// Rule categories v2 in scoring: scores bucket by DISPLAY category (by rule id), a gated category
// (Commerce) is Not applicable off-site-type, and the four group scores keep each rule's legacy group.

import type { CheckResult, SiteMetadata } from "@squirrelscan/core-contracts";
import type { RuleMeta, RuleRunResult } from "@squirrelscan/rules";

import { describe, expect, test } from "bun:test";

import { calculateHealthScore, rescoreStoredHealthScore } from "../src/scoring";

function rule(
  id: string,
  category: string,
  status: CheckResult["status"],
  over: Partial<RuleMeta> = {}
): RuleRunResult {
  return {
    meta: {
      id,
      name: id,
      description: "",
      category,
      scope: "site",
      severity: "warning",
      weight: 5,
      ...over,
    } as RuleMeta,
    checks: [
      { name: "c", status, message: status, pageUrl: "https://example.com/" },
    ],
  };
}

const site = (siteType: string, confidence = "high") =>
  ({ siteType, confidence }) as unknown as SiteMetadata;

const results = () =>
  new Map<string, RuleRunResult>(
    [
      rule("core/meta-title", "core", "pass"),
      rule("eeat/about-page", "eeat", "pass"),
      rule("legal/privacy-policy", "legal", "fail"),
      rule("integrity/cloaking", "integrity", "pass"),
      rule("schema/product", "schema", "fail"),
      rule("ax/commerce-readiness", "ax", "warn"),
    ].map((r) => [r.meta.id, r])
  );

describe("display categories in scoring", () => {
  test("categories are the display categories, resolved by rule id", () => {
    const s = calculateHealthScore({ results: results() });
    const codes = s.categories.map((c) => c.category).sort();
    expect(codes).toEqual(["commerce", "onpage", "reliability", "trust"]);
    expect(s.taxonomy).toBe(2);
    // legal + eeat share Trust: one pass, one fail.
    const trust = s.categories.find((c) => c.category === "trust")!;
    expect([trust.passed, trust.failed]).toEqual([1, 1]);
  });

  test("Commerce is scored on an ecommerce site and Not applicable on a blog", () => {
    const shop = calculateHealthScore({
      results: results(),
      siteMetadata: site("ecommerce"),
    });
    expect(shop.categories.some((c) => c.category === "commerce")).toBe(true);
    expect(shop.notApplicable).toBeUndefined();

    const blog = calculateHealthScore({
      results: results(),
      siteMetadata: site("blog"),
    });
    expect(blog.categories.some((c) => c.category === "commerce")).toBe(false);
    expect(blog.notApplicable?.map((n) => n.category)).toEqual(["commerce"]);
    // Its findings stay visible as counts, unscored.
    expect(blog.notApplicable?.[0]?.failed).toBe(1);
    // ...and out of the overall score: a failing commerce rule cannot lower it.
    expect(blog.overall!).toBeGreaterThan(shop.overall!);
  });

  describe("with no usable site profile, Commerce is scored only on engine signals", () => {
    const quiet = () =>
      new Map<string, RuleRunResult>(
        [
          rule("core/meta-title", "core", "pass"),
          {
            ...rule("schema/product", "schema", "info"),
            checks: [
              {
                name: "product-schema",
                status: "info" as const,
                message: "No Product schema found",
                pageUrl: "https://example.com/",
              },
            ],
          },
        ].map((r) => [r.meta.id, r])
      );
    const na = (s: ReturnType<typeof calculateHealthScore>) =>
      s.notApplicable?.map((n) => n.category);

    test("no signals: Not applicable, never scored by default", () => {
      for (const siteMetadata of [undefined, site("ecommerce", "low")]) {
        const s = calculateHealthScore({ results: quiet(), siteMetadata });
        expect(na(s)).toEqual(["commerce"]);
        expect(s.categories.some((c) => c.category === "commerce")).toBe(false);
      }
    });

    test("an ecommerce platform, Product data or a cart URL scores it", () => {
      const byTech = calculateHealthScore({
        results: quiet(),
        commerce: { technologies: [{ id: "shopify" }] },
      });
      const byUrl = calculateHealthScore({
        results: quiet(),
        commerce: { urls: ["https://example.com/cart"] },
      });
      const byData = calculateHealthScore({ results: results() });
      // Applicable, so not listed Not applicable; it has a score only when a commerce rule scored.
      for (const s of [byTech, byUrl, byData])
        expect(s.notApplicable).toBeUndefined();
      expect(byData.categories.some((c) => c.category === "commerce")).toBe(
        true
      );
      // a path segment, not a substring
      const not = calculateHealthScore({
        results: quiet(),
        commerce: { urls: ["https://example.com/discarding"] },
      });
      expect(na(not)).toEqual(["commerce"]);
    });

    test("a usable profile wins over the signals, both ways", () => {
      const signals = {
        technologies: [{ id: "shopify" }],
        urls: ["https://example.com/checkout"],
      };
      expect(
        na(
          calculateHealthScore({
            results: results(),
            siteMetadata: site("saas"),
            commerce: signals,
          })
        )
      ).toEqual(["commerce"]);
      const shop = calculateHealthScore({
        results: quiet(),
        siteMetadata: site("ecommerce"),
      });
      expect(shop.notApplicable).toBeUndefined();
    });

    test("stored-report rescoring reads the report's technologies", () => {
      const fresh = calculateHealthScore({ results: quiet() });
      const stored = { ...fresh, taxonomy: undefined } as typeof fresh;
      const ruleResults = Object.fromEntries(quiet());
      expect(
        na(rescoreStoredHealthScore({ healthScore: stored, ruleResults }))
      ).toEqual(["commerce"]);
      const withTech = rescoreStoredHealthScore({
        healthScore: stored,
        ruleResults,
        technologies: [{ id: "woocommerce" }],
      });
      expect(withTech.notApplicable).toBeUndefined();
    });
  });

  test("a gated category whose rules all skipped is still listed Not applicable", () => {
    const only = new Map<string, RuleRunResult>([
      ["core/meta-title", rule("core/meta-title", "core", "pass")],
      ["ax/commerce-readiness", rule("ax/commerce-readiness", "ax", "skipped")],
    ]);
    const s = calculateHealthScore({
      results: only,
      siteMetadata: site("saas"),
    });
    expect(s.notApplicable?.map((n) => n.category)).toEqual(["commerce"]);
  });

  test("group scores keep each rule's legacy group: integrity stays Security though filed under Reliability", () => {
    const s = calculateHealthScore({
      results: new Map([
        ["integrity/cloaking", rule("integrity/cloaking", "integrity", "fail")],
        ["perf/ttfb", rule("perf/ttfb", "perf", "pass")],
      ]),
    });
    const groups = new Map(s.groups?.map((g) => [g.group, g.score]));
    expect([...groups.keys()].sort()).toEqual(["performance", "security"]);
    expect(groups.get("security")!).toBeLessThan(groups.get("performance")!);
  });

  test("rescoring a stored legacy report reproduces overall and the group scores", () => {
    const legacyResults = results();
    const fresh = calculateHealthScore({ results: legacyResults });
    const stored = { ...fresh, taxonomy: undefined } as typeof fresh;
    const out = rescoreStoredHealthScore({
      healthScore: stored,
      ruleResults: Object.fromEntries(legacyResults),
    });
    expect(out.overall).toBe(fresh.overall);
    expect(out.groups).toEqual(fresh.groups);
    expect(out.taxonomy).toBe(2);
  });
});
