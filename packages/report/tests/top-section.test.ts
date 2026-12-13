// The top of a report as data (what the dashboard lays out): built from a summary-shaped report, old runs (legacy
// categories) and new runs (display categories, with a not-applicable one) alike.
import { describe, expect, test } from "bun:test";

import {
  buildTopSection,
  coverageFootnote,
  EFFORT_LABEL,
  linkRuleSegments,
  type TopSectionIssue,
} from "../src/top-section";

const issue = (
  id: string,
  name: string,
  categoryCode: string,
  severity: TopSectionIssue["severity"] = "warning",
  message = "m"
): TopSectionIssue => ({
  id,
  name,
  categoryCode,
  severity,
  checks: [{ status: severity === "error" ? "fail" : "warn", message }],
});

const issues = [
  issue(
    "a11y/button-name",
    "Button Name",
    "a11y",
    "error",
    "Buttons without names"
  ),
  issue("perf/dom-size", "DOM Size", "perf"),
  issue("perf/js-size", "JS Size", "perf"),
];

const oldRun = {
  healthScore: {
    categories: [
      {
        category: "a11y",
        name: "Accessibility",
        score: 36,
        passed: 10,
        warnings: 0,
        failed: 3,
      },
      {
        category: "perf",
        name: "Performance",
        score: 40,
        passed: 20,
        warnings: 2,
        failed: 0,
      },
      {
        category: "analytics",
        name: "Analytics",
        score: 100,
        passed: 12,
        warnings: 0,
        failed: 0,
      },
    ],
  },
};

const newRun = {
  healthScore: {
    categories: [
      {
        category: "perf",
        name: "Performance",
        score: 40,
        passed: 20,
        warnings: 2,
        failed: 0,
      },
      {
        category: "a11y",
        name: "Accessibility",
        score: 36,
        passed: 10,
        warnings: 0,
        failed: 3,
      },
    ],
    notApplicable: [
      {
        category: "ecommerce",
        name: "Commerce",
        reason: "No cart detected",
        failed: 0,
        warnings: 1,
      },
    ],
  },
};

const run = (
  report: Parameters<typeof buildTopSection>[0]["report"],
  over = {}
) =>
  buildTopSection({
    report,
    es: null,
    issues,
    top: [],
    totalPages: 10,
    reachCount: () => 1,
    ...over,
  });

describe("buildTopSection", () => {
  test("rows are worst first, flagged ones carry a line from their top rules, clean ones have none", () => {
    const s = run(oldRun);
    expect(s.categoryRows.map((r) => r.id)).toEqual([
      "a11y",
      "perf",
      "analytics",
    ]);
    expect(s.categoryRows[0]!.text).toBe("Fix Button Name.");
    expect(s.categoryRows[1]!.text).toBe("Fix DOM Size and JS Size.");
    expect(s.categoryRows[2]!.text).toBeNull();
  });

  test("new runs carry their not-applicable categories, which are not scored rows", () => {
    const s = run(newRun);
    expect(s.categoryRows.map((r) => r.id)).toEqual(["a11y", "perf"]);
    expect(s.notApplicableRows).toEqual([
      {
        id: "ecommerce",
        name: "Commerce",
        reason: "No cart detected",
        flagged: 1,
      },
    ]);
    expect(run(oldRun).notApplicableRows).toEqual([]);
  });

  test("without a summary: top issues are the highest-impact flagged rules, linked to their findings, and a plain overview", () => {
    const s = run(oldRun, {
      hrefs: {
        issue: (k: string) => `#i-${k}`,
        rule: (id: string) => `#f-${id}`,
      },
    });
    expect(s.topIssueItems[0]).toEqual({
      title: "Button Name",
      why: "Buttons without names",
      href: "#f-a11y/button-name",
    });
    expect(s.plainOverview).toBe(
      "Accessibility is the weakest area (36) and Analytics the strongest (100)."
    );
    expect(s.topWinItems.map((w) => w.title)).toEqual(["Analytics scores 100"]);
  });

  test("with ranked issues: the first three, linked to their cards", () => {
    const top = ["a", "b", "c", "d"].map((k) => ({
      key: k,
      title: `T${k}`,
      why: `why ${k}`,
    }));
    const s = run(oldRun, { top });
    expect(s.topIssueItems.map((i) => i.href)).toEqual([
      "#issue-a",
      "#issue-b",
      "#issue-c",
    ]);
  });
});

describe("coverageFootnote", () => {
  test("is one line, and null when there is nothing to say", () => {
    expect(
      coverageFootnote({
        scanned: 10,
        discovered: "387+",
        partial: true,
        notChecked: ["links/x"],
      })
    ).toBe(
      "Partial audit: 10 of 387+ pages scanned; link checks not run. Raise the audit level or page limit to scan more."
    );
    expect(
      coverageFootnote({
        scanned: 10,
        discovered: "10",
        partial: false,
        notChecked: [],
      })
    ).toBeNull();
  });
  test("effort labels never read as a severity", () => {
    expect(EFFORT_LABEL).toEqual({
      "quick-win": "Quick win",
      moderate: "Medium effort",
      significant: "Big fix",
    });
  });
});

describe("linkRuleSegments", () => {
  test("links whole rule names, longest first, and leaves the rest plain", () => {
    const rules = [
      { id: "a/name", name: "Name" },
      { id: "a/button-name", name: "Button Name" },
    ];
    expect(
      linkRuleSegments("Fix Button Name and Name, not Namesake.", rules)
    ).toEqual([
      { text: "Fix " },
      { text: "Button Name", ruleId: "a/button-name" },
      { text: " and " },
      { text: "Name", ruleId: "a/name" },
      { text: ", not Namesake." },
    ]);
    expect(linkRuleSegments("nothing here", [])).toEqual([
      { text: "nothing here" },
    ]);
  });
});
