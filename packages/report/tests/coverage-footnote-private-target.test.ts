import { PRIVATE_TARGET_SKIP_REASON } from "@squirrelscan/core-contracts";
import { describe, expect, test } from "bun:test";

import type { AuditReport } from "../src/types";

import { renderHtml } from "../src/output/html";

function report(privateTarget: boolean): AuditReport {
  return {
    baseUrl: "http://localhost:3000",
    timestamp: "2026-12-11T00:00:00.000Z",
    totalPages: 3,
    passed: 4,
    warnings: 1,
    failed: 0,
    ruleResults: privateTarget
      ? {
          "security/https": {
            meta: {
              id: "security/https",
              name: "HTTPS",
              description: "",
              category: "security",
              scope: "site",
              severity: "error",
              weight: 5,
            },
            checks: [
              {
                name: "https",
                status: "skipped",
                message: "skipped",
                skipReason: PRIVATE_TARGET_SKIP_REASON,
              },
            ],
          },
        }
      : {},
    healthScore: {
      overall: 80,
      taxonomy: 2,
      categories: [
        {
          category: "onpage",
          name: "On-page SEO",
          score: 80,
          passed: 4,
          warnings: 1,
          failed: 0,
          total: 5,
        },
      ],
      errorCount: 0,
      warningCount: 1,
      passedCount: 4,
    },
  } as unknown as AuditReport;
}

describe("coverage footnote: private target", () => {
  test("a local or private host is named in the one footnote line", () => {
    const html = renderHtml(report(true));
    expect(html).toContain(
      "local or private address target, some network checks skipped"
    );
  });
  test("a public host has no such note", () => {
    expect(renderHtml(report(false))).not.toContain("private address target");
  });
});
