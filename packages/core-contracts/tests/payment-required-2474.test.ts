// #2474 - the two 402 shapes keep the http_4xx code and get their own wording.

import { describe, expect, test } from "bun:test";

import {
  auditFailureCause,
  auditFailureDetail,
  auditFailureNextStep,
  auditFailureReasonText,
  classifyAuditFailureCategory,
  classifyAuditFailureReasonText,
} from "../src/failure-reason";

const reasonFor = (category?: "pay_per_crawl" | "payment_required") =>
  auditFailureReasonText(
    auditFailureDetail({
      code: "http_4xx",
      status: 402,
      host: "example.com",
      category,
    })
  );

describe("402 failure categories (#2474)", () => {
  test("a plain 402 is payment_required and keeps the http_4xx code", () => {
    const reason = reasonFor("payment_required");
    expect(classifyAuditFailureReasonText(reason)).toBe("http_4xx");
    expect(classifyAuditFailureCategory(reason)).toBe("payment_required");
    for (const voice of ["second", "third"] as const) {
      const step = auditFailureNextStep("http_4xx", voice, reason);
      expect(step.toLowerCase()).toContain("billing");
    }
    expect(auditFailureCause("http_4xx", reason)).toContain("paused or unpaid");
    expect(auditFailureNextStep("http_4xx", "second", reason)).not.toMatch(
      /allowlist the squirrelscan/i
    );
  });

  test("a 402 with payment terms is pay_per_crawl and says squirrelscan does not pay", () => {
    const reason = reasonFor("pay_per_crawl");
    expect(classifyAuditFailureReasonText(reason)).toBe("http_4xx");
    expect(classifyAuditFailureCategory(reason)).toBe("pay_per_crawl");
    expect(auditFailureCause("http_4xx", reason)).toContain("does not pay");
    expect(auditFailureNextStep("http_4xx", "third", reason)).toContain(
      "does not pay"
    );
  });

  test("a bare stored 402 sentence from an older report reads as payment_required", () => {
    expect(
      classifyAuditFailureCategory("example.com returned 402 Payment Required")
    ).toBe("payment_required");
  });

  test("other statuses have no category and keep the generic wording", () => {
    const reason = "example.com returned 404 Not Found";
    expect(classifyAuditFailureCategory(reason)).toBeUndefined();
    expect(auditFailureNextStep("http_4xx", "second", reason)).toContain(
      "allowlist"
    );
  });

  test("a category on a non-402 detail is dropped", () => {
    expect(
      auditFailureDetail({
        code: "http_4xx",
        status: 403,
        category: "pay_per_crawl",
      }).category
    ).toBeUndefined();
  });
});
