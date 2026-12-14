// pub#836, pub#842, pub#843: a Reliability rule's badge names its category.
//
// Reliability rolls up into the Performance group, so the HTML badge, which names the
// rule's group, read "Performance" on a failed script. A Reliability rule's badge names
// its category; its score still counts toward its own group. Rule categories v2: the
// broken-link rules (`links/broken-*`) are back in Links, and the form rules
// (`security/form-https` and friends) joined Reliability while still scoring under Security.

import { describe, expect, test } from "bun:test";

import type { AuditReport, ReportRuleResult } from "../src/types";

import {
  getBadgeName,
  getBadgeTitle,
  getCategoryGroup,
} from "../src/categories";
import { renderHtml } from "../src/output/html";

function rule(id: string, category: string): ReportRuleResult {
  return {
    meta: {
      id,
      name: id,
      description: "",
      category,
      scope: "site",
      severity: "error",
      weight: 7,
    },
    checks: [
      {
        name: "c",
        status: "fail",
        message: "1 broken internal link(s) (4xx/5xx)",
      },
    ],
  };
}

function report(rules: ReportRuleResult[]): AuditReport {
  return {
    baseUrl: "https://example.com",
    timestamp: "2026-10-16T00:00:00.000Z",
    totalPages: 3,
    passed: 0,
    warnings: 0,
    failed: rules.length,
    ruleResults: Object.fromEntries(rules.map((r) => [r.meta.id, r])),
    healthScore: {
      overall: 80,
      categories: [],
      groups: [
        {
          group: "seo",
          name: "SEO",
          score: 80,
          passed: 1,
          warnings: 0,
          failed: 1,
          total: 2,
        },
        {
          group: "performance",
          name: "Performance",
          score: 80,
          passed: 1,
          warnings: 0,
          failed: 1,
          total: 2,
        },
      ],
      errorCount: rules.length,
      warningCount: 0,
      passedCount: 0,
    },
  } as unknown as AuditReport;
}

/** Every `gtag` pill as `title|text`. */
function badges(html: string): string[] {
  return [
    ...html.matchAll(
      /class="gtag" data-g="[^"]*" title="([^"]*)"[^>]*>([^<]*)<\/span>/g
    ),
  ].map((m) => `${m[1]}|${m[2]}`);
}

describe("reliability badges (pub#842)", () => {
  test("a Reliability rule's badge names its category; its score still rolls into Performance", () => {
    expect(getCategoryGroup("reliability")).toBe("performance");
    expect(getBadgeName("reliability")).toBe("Reliability");
    expect(getBadgeTitle("reliability")).toBe(
      "Reliability, scored under Performance"
    );
    // Every other category keeps its group's badge.
    expect(getBadgeName("perf")).toBe("Performance");
    expect(getBadgeName("links")).toBe("SEO");
    expect(getBadgeTitle("links")).toBe("SEO");
  });

  test("html: the Reliability rules read Reliability, a perf rule still reads Performance", () => {
    const html = renderHtml(
      report([
        rule("reliability/broken-resources", "reliability"),
        rule("reliability/js-errors", "reliability"),
        rule("perf/lcp", "perf"),
      ])
    );
    expect(badges(html).sort()).toEqual(
      [
        "Performance|Performance",
        "Reliability, scored under Performance|Reliability",
        "Reliability, scored under Performance|Reliability",
      ].sort()
    );
    expect(html).not.toMatch(
      />Performance<\/span>\s*<span class="rule-name">reliability\/js-errors/
    );
  });

  test("html: a form rule is Reliability but keeps its Security group in the title", () => {
    const html = renderHtml(report([rule("security/form-https", "security")]));
    expect(badges(html)).toEqual(["Reliability, scored under Security|Reliability"]);
  });

  test("html: the broken-link rules are Links (SEO badge); an old report that stored them as Reliability keeps the group it scored under", () => {
    expect(badges(renderHtml(report([rule("links/broken-links", "links")])))).toEqual(["SEO|SEO"]);
    expect(badges(renderHtml(report([rule("links/broken-links", "reliability")])))).toEqual([
      "Performance|Performance",
    ]);
  });

  test("html: a report stored with the Links category keeps its SEO badge", () => {
    const html = renderHtml(report([rule("links/broken-links", "links")]));
    expect(badges(html)).toEqual(["SEO|SEO"]);
  });
});
