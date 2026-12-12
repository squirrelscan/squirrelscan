// repo#1885: findingScope survives the publish cap, so the report stage can honour it.

import type { CheckResult } from "@squirrelscan/core-contracts";

import {
  groupIssuesByCategory,
  siteResourceFixGroups,
} from "@squirrelscan/report";
import { describe, expect, test } from "bun:test";

import { capReportForPublish } from "../src/publish-cap";

const ORIGIN = "https://example.com";
const PAGES = [`${ORIGIN}/`, `${ORIGIN}/about`, `${ORIGIN}/pricing`];

function checks(): CheckResult[] {
  return PAGES.map(
    (p) =>
      ({
        name: "source-maps-exposed",
        status: "warn",
        message: "1 potential source map(s) detected",
        pageUrl: p,
        pages: [p],
        items: [
          { id: `${ORIGIN}/assets/app.js.map`, label: "from /assets/app.js" },
        ],
        siteResourceOccurrences: [
          {
            kind: "source-map",
            key: `${ORIGIN}/assets/app.js.map`,
            pageUrl: p,
            source: "/assets/app.js",
            siteOrigin: ORIGIN,
          },
        ],
      }) as unknown as CheckResult
  );
}

function ruleResult(id: string, findingScope?: "page") {
  return {
    meta: {
      id,
      name: id,
      description: "d",
      category: "perf",
      scope: "page" as const,
      severity: "info" as const,
      weight: 3,
      ...(findingScope ? { findingScope } : {}),
    },
    checks: checks(),
  };
}

describe("findingScope through the publish cap and grouping (#1885)", () => {
  test("a page rule is not collapsed, an undeclared one still is", () => {
    const capped = capReportForPublish({
      ruleResults: {
        "perf/scoped": ruleResult("perf/scoped", "page"),
        "perf/plain": ruleResult("perf/plain"),
      },
      pages: [],
    });
    expect(capped.ruleResults["perf/scoped"]?.meta.findingScope).toBe("page");
    expect(capped.ruleResults["perf/plain"]?.meta.findingScope).toBeUndefined();
    const rules = groupIssuesByCategory(capped.ruleResults as never).flatMap(
      (c) => c.rules
    );
    const scoped = rules.find((r) => r.id === "perf/scoped")!;
    const plain = rules.find((r) => r.id === "perf/plain")!;
    expect(siteResourceFixGroups(scoped)).toHaveLength(0);
    expect(siteResourceFixGroups(plain)).toHaveLength(1);
  });
});
