// #2512: the CLI scores without a site profile, the cloud scores with one. Given the same crawl
// evidence (technologies, URLs, rule results), both must agree on the overall score and on which
// categories apply.

import type { CheckResult, SiteMetadata } from "@squirrelscan/core-contracts";
import type { RuleMeta, RuleRunResult } from "@squirrelscan/rules";

import { describe, expect, test } from "bun:test";

import { calculateHealthScore } from "../src/scoring";

function rule(
  id: string,
  category: string,
  status: CheckResult["status"]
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
    } as RuleMeta,
    checks: [
      { name: "c", status, message: status, pageUrl: "https://example.com/" },
    ],
  };
}

// A storefront whose crawl found no product data and no cart URLs.
const crawl = () =>
  new Map<string, RuleRunResult>(
    [
      rule("core/meta-title", "core", "pass"),
      rule("ax/commerce-readiness", "ax", "fail"),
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

const profile = (siteType: string) =>
  ({ siteType, confidence: "high" }) as unknown as SiteMetadata;
const applicable = (s: ReturnType<typeof calculateHealthScore>) =>
  s.categories.map((c) => c.category).sort();

describe("CLI path and cloud path agree on category applicability (#2512)", () => {
  test("a Shopify site with no product data or cart URLs scores Commerce on both", () => {
    const evidence = {
      technologies: [{ id: "shopify" }],
      urls: ["https://example.com/", "https://example.com/about"],
    };
    // CLI: technologies and URLs, no profile.
    const cli = calculateHealthScore({
      results: crawl(),
      commerce: evidence,
    });
    // Cloud: the same inputs plus the site profile.
    const cloud = calculateHealthScore({
      results: crawl(),
      commerce: evidence,
      siteMetadata: profile("ecommerce"),
    });
    expect(cli.overall).toBe(cloud.overall);
    expect(applicable(cli)).toEqual(applicable(cloud));
    expect(cli.notApplicable ?? []).toEqual(cloud.notApplicable ?? []);
    expect(applicable(cli)).toContain("commerce");
    // Without the technologies (the old CLI call) Commerce was dropped: the bug.
    const old = calculateHealthScore({ results: crawl() });
    expect(applicable(old)).not.toContain("commerce");
    expect(old.overall).not.toBe(cloud.overall);
  });

  test("a site with no commerce evidence leaves Commerce out on both", () => {
    const evidence = { technologies: [{ id: "wordpress" }], urls: [] };
    const cli = calculateHealthScore({ results: crawl(), commerce: evidence });
    const cloud = calculateHealthScore({
      results: crawl(),
      commerce: evidence,
      siteMetadata: profile("blog"),
    });
    expect(cli.overall).toBe(cloud.overall);
    expect(applicable(cli)).toEqual(applicable(cloud));
    expect(cli.notApplicable?.map((n) => n.category)).toEqual(["commerce"]);
  });
});
