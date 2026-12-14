// #626 — top-level rule groups. Covers the group-nesting seam
// (groupCategoriesByGroup) shared by every renderer, plus renderer-level
// assertions that group scores + group labels actually surface.

import { describe, expect, test } from "bun:test";

import type { AuditReport, ReportRuleResult } from "../src/types";

import { GROUP_CODES } from "../src/categories";
import { groupIssuesByCategory, groupCategoriesByGroup } from "../src/grouping";
import { renderHtml } from "../src/output/html";
import { renderJson } from "../src/output/json";
import { renderMarkdown } from "../src/output/markdown";
import { renderText } from "../src/output/text";
import {
  GROUP_COLORS,
  SCORE_INK_COLORS,
  getGroupColor,
  getScoreInkColor,
} from "../src/scoring";

function rule(
  id: string,
  category: string,
  checks: ReportRuleResult["checks"]
): ReportRuleResult {
  return {
    meta: {
      id,
      name: id,
      description: "",
      category,
      scope: "page",
      severity: "error",
      weight: 5,
    },
    checks,
  };
}

const fail = (msg: string) => ({
  name: "c",
  status: "fail" as const,
  message: msg,
});
const warn = (msg: string) => ({
  name: "c",
  status: "warn" as const,
  message: msg,
});

// Categories spanning all four groups: core+links -> seo, perf -> performance,
// security -> security, ax -> ai.
function issuesAcrossGroups(): Record<string, ReportRuleResult> {
  return {
    "core/x": rule("core/x", "core", [fail("missing title")]),
    "links/x": rule("links/x", "links", [warn("slow link")]),
    "perf/x": rule("perf/x", "perf", [fail("slow LCP")]),
    "security/x": rule("security/x", "security", [warn("no CSP")]),
    "ax/x": rule("ax/x", "ax", [warn("no llms.txt")]),
  };
}

describe("groupCategoriesByGroup (#626)", () => {
  test("buckets categories under their group, in GROUP_CODES order", () => {
    const categories = groupIssuesByCategory(issuesAcrossGroups());
    const groups = groupCategoriesByGroup(categories);

    // Only groups with ≥1 category, emitted in canonical display order.
    expect(groups.map((g) => g.code)).toEqual([
      "seo",
      "performance",
      "security",
      "ai",
    ]);
    expect(groups.map((g) => g.code)).toEqual(
      GROUP_CODES.filter((c) => groups.some((g) => g.code === c))
    );

    const seo = groups.find((g) => g.code === "seo")!;
    expect(seo.categories.map((c) => c.code).sort()).toEqual([
      "links",
      "onpage",
    ]);
    expect(
      groups
        .find((g) => g.code === "performance")!
        .categories.map((c) => c.code)
    ).toEqual(["perf"]);
    expect(
      groups.find((g) => g.code === "ai")!.categories.map((c) => c.code)
    ).toEqual(["ax"]);
  });

  test("places every category exactly once", () => {
    const categories = groupIssuesByCategory(issuesAcrossGroups());
    const groups = groupCategoriesByGroup(categories);
    const placed = groups
      .flatMap((g) => g.categories.map((c) => c.code))
      .sort();
    expect(placed).toEqual(categories.map((c) => c.code).sort());
    expect(placed.length).toBe(categories.length); // no category in two groups
  });

  test("aggregates fail/warn counts from member categories", () => {
    const categories = groupIssuesByCategory(issuesAcrossGroups());
    const groups = groupCategoriesByGroup(categories);
    const seo = groups.find((g) => g.code === "seo")!;
    const seoCats = seo.categories;
    expect(seo.failCount).toBe(seoCats.reduce((n, c) => n + c.failCount, 0));
    expect(seo.warnCount).toBe(seoCats.reduce((n, c) => n + c.warnCount, 0));
    // core has 1 fail, links has 1 warn.
    expect(seo.failCount).toBe(1);
    expect(seo.warnCount).toBe(1);
  });

  test("empty input → no groups", () => {
    expect(groupCategoriesByGroup([])).toEqual([]);
  });
});

// A report carrying both the rolled-up group scores (for the score display) and
// the issues (for the group-nested issue sections).
function reportWithGroups(): AuditReport {
  return {
    baseUrl: "https://example.com",
    timestamp: "2026-07-03T00:00:00.000Z",
    totalPages: 3,
    passed: 0,
    warnings: 3,
    failed: 2,
    ruleResults: issuesAcrossGroups(),
    healthScore: {
      overall: 56,
      categories: [],
      groups: [
        {
          group: "seo",
          name: "SEO",
          score: 49,
          passed: 0,
          warnings: 1,
          failed: 1,
          total: 2,
        },
        {
          group: "performance",
          name: "Performance",
          score: 22,
          passed: 0,
          warnings: 0,
          failed: 1,
          total: 1,
        },
        {
          group: "security",
          name: "Security",
          score: 78,
          passed: 0,
          warnings: 1,
          failed: 0,
          total: 1,
        },
        {
          group: "ai",
          name: "AI Readiness",
          score: 67,
          passed: 0,
          warnings: 1,
          failed: 0,
          total: 1,
        },
      ],
      errorCount: 2,
      warningCount: 3,
      passedCount: 0,
    },
  } as unknown as AuditReport;
}

describe("renderers surface groups (#626)", () => {
  test("json: score.groups[] is populated and each issue carries a group code", () => {
    const parsed = JSON.parse(renderJson(reportWithGroups()));
    // Names derive from the group CODE (the fixture stores the pre-rename
    // "AI Readiness"), so renames apply to already-stored reports.
    expect(parsed.score.groups.map((g: { name: string }) => g.name)).toEqual([
      "SEO",
      "Performance",
      "Security",
      "Agents",
    ]);
    expect(parsed.score.groups[0]).toMatchObject({ group: "seo", score: 49 });
    // Every issue is labelled with its group code.
    expect(parsed.issues.length).toBeGreaterThan(0);
    for (const issue of parsed.issues) {
      expect(["seo", "performance", "security", "ai"]).toContain(issue.group);
    }
    expect(
      parsed.issues.find((i: { ruleId: string }) => i.ruleId === "ax/x").group
    ).toBe("ai");
  });

  test("json: groups is [] when the report has no group scores", () => {
    const r = reportWithGroups();
    delete (r.healthScore as { groups?: unknown }).groups;
    const parsed = JSON.parse(renderJson(r));
    expect(parsed.score.groups).toEqual([]);
  });

  test("text: emits severity headings above the category sections (#1536)", () => {
    const out = renderText(reportWithGroups());
    // #1536 replaced the group headings in the ISSUES body with severity ones;
    // the group breakdown up in the score section is unaffected.
    expect(out).toContain("=== ERRORS ===");
    expect(out).toContain("=== WARNINGS ===");
    expect(out).toContain("[ON-PAGE SEO]");
    expect(out).toContain("[PERFORMANCE]");
    // Presentation is by display category: no group breakdown on the page, the groups stay in the data.
    expect(out).not.toContain("Group Breakdown");
    expect(out).not.toContain("AI Readiness");
  });

  test("score ink colors read on the white card: AA text (4.5:1) and ring (3:1)", () => {
    const channel = (c: number) => {
      const v = c / 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    };
    const luminance = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) =>
        channel(parseInt(hex.slice(i, i + 2), 16))
      );
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    for (const color of Object.values(SCORE_INK_COLORS)) {
      expect((1 + 0.05) / (luminance(color) + 0.05)).toBeGreaterThanOrEqual(
        4.5
      );
    }
  });
});

// Fixture: seo has 2 categories (core, links); performance/security/ai have 1
// each — and perf/security display names literally equal their group name.
describe("severity headings replace the group headings (#1536)", () => {
  test("text: severity sections, with every category labeled under them", () => {
    const out = renderText(reportWithGroups());
    // #1536: the ISSUES body is keyed on severity, so the group headings the
    // category lines used to be redundant with are gone — every category now
    // carries its own label, including the single-category ones.
    expect(out).not.toContain("=== SEO ===");
    expect(out).toContain("=== ERRORS ===");
    expect(out).toContain("=== WARNINGS ===");
    expect(out).toContain("[PERFORMANCE]");
    expect(out).toContain("[SECURITY]");
    expect(out).toContain("[ON-PAGE SEO]");
    expect(out).toContain("[LINKS]");
    // One label per category (5 categories in this fixture, one rule each).
    expect((out.match(/^\[[A-Z]/gm) || []).length).toBe(5);
    // Errors lead: both failing rules sit above every warning.
    expect(out.indexOf("core/x")).toBeLessThan(out.indexOf("=== WARNINGS ==="));
    expect(out.indexOf("perf/x")).toBeLessThan(out.indexOf("=== WARNINGS ==="));
  });

  test("html: no group/category headings — every rule carries its parent group label", () => {
    const html = renderHtml(reportWithGroups());
    // No heading hierarchy: one Findings section banded by severity, one
    // filter anchor per group, and a group tag on each rule row.
    expect(html).toContain('<section id="findings">');
    expect(html).not.toContain('class="category-header"');
    expect(html).not.toContain('class="group-heading"');
    // 5 rules → 5 tags, each named by its display category (never the parent group's name), tinted by the group.
    expect((html.match(/class="gtag"/g) || []).length).toBe(5);
    expect(html).toContain(">On-page SEO</span>");
    expect(html).not.toContain(">SEO</span>");
    // Categories carry no colour: the group is data on the pill, not a tint.
    for (const code of ["seo", "performance", "security", "ai"] as const) {
      expect(html).toContain(`data-g="${code}"`);
      expect(html).not.toContain(GROUP_COLORS[code].text);
    }
  });

  test("markdown: severity (h3) → category (h4) → rule (h5), levels contiguous", () => {
    const md = renderMarkdown(reportWithGroups());
    expect(md).toContain("### Errors");
    expect(md).toContain("### Warnings");
    // Group headings are gone — "SEO" was one and has no category of that name.
    expect(md).not.toMatch(/^### SEO$/m);
    // Every category gets an h4 now, single-category groups included.
    expect(md).toContain("#### Performance");
    expect(md).toContain("#### On-page SEO");
    expect(md).toContain("#### Links");
    expect(md).toContain("##### core/x");
    expect(md).toContain("##### perf/x");
    expect(md.indexOf("##### perf/x")).toBeLessThan(md.indexOf("### Warnings"));
  });

  // A single-category group whose sole category has subcategories (blocking →
  // ad/privacy, in the security group). Collapsing the category header must not
  // orphan the subcategory heading at h4 under the group's h2.
  function reportBlockingOnly(): AuditReport {
    const meta = (id: string, subcategory: string) => ({
      id,
      name: id,
      description: "",
      category: "blocking",
      subcategory,
      scope: "page",
      severity: "error",
      weight: 5,
    });
    return {
      baseUrl: "https://example.com",
      timestamp: "2026-07-03T00:00:00.000Z",
      totalPages: 1,
      passed: 0,
      warnings: 0,
      failed: 2,
      ruleResults: {
        "blocking/tracker": {
          meta: meta("blocking/tracker", "ad"),
          checks: [fail("ad tracker")],
        },
        "blocking/pixel": {
          meta: meta("blocking/pixel", "privacy"),
          checks: [fail("privacy pixel")],
        },
      },
      healthScore: {
        overall: 50,
        categories: [],
        groups: [
          {
            group: "security",
            name: "Security",
            score: 50,
            passed: 0,
            warnings: 0,
            failed: 2,
            total: 2,
          },
        ],
        errorCount: 2,
        warningCount: 0,
        passedCount: 0,
      },
    } as unknown as AuditReport;
  }

  test("html: subcategories render no headers — rules stay flat under the group anchor", () => {
    const html = renderHtml(reportBlockingOnly());
    // The flat redesign has no subcategory headers in HTML (text/md keep them);
    // both blocking rules sit in the security group section with its label.
    expect(html).not.toContain("subcategory-header");
    expect(html).toContain('id="g-reliability"');
    expect(html).not.toContain('id="g-security"');
    // Blocking rules sit in Reliability (v2) but still score under Security: badged by category, tinted by the score group.
    expect(
      (html.match(/data-g="security"[^>]*>Reliability<\/span>/g) || []).length
    ).toBe(2);
  });

  test("markdown: subcategories nest under the category (### sev → #### cat → ##### sub → ###### rule)", () => {
    const md = renderMarkdown(reportBlockingOnly());
    expect(md).toContain("### Errors"); // severity heading (h3), #1536
    expect(md).toContain("#### Reliability"); // category heading (h4)
    // Levels stay contiguous: subcategory at h5, rule demoted to h6 beneath it.
    expect(md).toContain("##### Ad blocking");
    expect(md).toContain("###### blocking/tracker");
  });

  test("html: the findings filter has one tab per display category, most findings first", () => {
    // A second category joins blocking: Reliability (2 findings) then Security (1), each its own tab and badge.
    const r = reportBlockingOnly();
    (r.ruleResults as Record<string, unknown>)["security/https"] = {
      meta: {
        id: "security/https",
        name: "https",
        description: "",
        category: "security",
        scope: "page",
        severity: "error",
        weight: 5,
      },
      checks: [fail("no https")],
    };
    const html = renderHtml(r);
    expect((html.match(/id="g-reliability"/g) || []).length).toBe(1);
    expect((html.match(/id="g-security"/g) || []).length).toBe(1);
    expect(html).toMatch(
      /href="#g-reliability"[^>]*>[^<]*Reliability <b>2<\/b>/
    );
    expect(html).toMatch(/href="#g-security"[^>]*>[^<]*Security <b>1<\/b>/);
    const tab = (c: string) => html.indexOf(`chip-group" href="#g-${c}"`);
    expect(tab("reliability")).toBeGreaterThan(-1);
    expect(tab("reliability")).toBeLessThan(tab("security"));
    expect(html).not.toContain("SEO <b>");
    expect(
      (html.match(/data-g="security"[^>]*>Security<\/span>/g) || []).length
    ).toBe(1);
  });
});
