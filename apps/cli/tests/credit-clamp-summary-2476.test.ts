// #2476: the CLI's audit summary names a credit clamp as the cause.

import type { AuditReport } from "@squirrelscan/report";

import { creditClampLineAfter, fullScanHint } from "@squirrelscan/report";
import { describe, expect, test } from "bun:test";

function report(limitedBy?: "balance" | "cap"): AuditReport {
  return {
    baseUrl: "https://example.com",
    timestamp: "2026-06-16T14:30:00.000Z",
    totalPages: 40,
    passed: 0,
    warnings: 0,
    failed: 0,
    ruleResults: {},
    scanScope: {
      origin: "cloud",
      maxPages: 40,
      requestedMaxPages: 100,
      pagesCrawled: 40,
      capped: true,
      ...(limitedBy
        ? {
            creditClamp: {
              requestedMaxPages: 100,
              effectiveMaxPages: 40,
              limitedBy,
            },
          }
        : {}),
    },
  };
}

describe("CLI summary credit clamp line (#2476)", () => {
  test("balance clamp", () => {
    const r = report("balance");
    expect(fullScanHint(r)).toContain(
      "limited by the account's credits to 40 of the 100 pages requested"
    );
    expect(creditClampLineAfter(r, null)).toBe(
      "This run was limited by the account's credits to 40 of the 100 pages requested."
    );
  });

  test("cap clamp", () => {
    expect(creditClampLineAfter(report("cap"), null)).toBe(
      "This run was limited by the website's per-audit credit cap to 40 of the 100 pages requested."
    );
  });

  test("no clamp prints nothing extra", () => {
    const r = report();
    expect(creditClampLineAfter(r, fullScanHint(r))).toBeNull();
  });
});
