// domain-trust/*: a DNS lookup that gave no answer is listed as "Not checked", also for an info-severity
// rule (caa, dnssec), which the list otherwise leaves out because an info rule restates another rule.

import { DNS_NOT_CHECKED_SKIP_REASON } from "@squirrelscan/core-contracts";
import { describe, expect, test } from "bun:test";

import type { AuditReport } from "../src/types";

import { notCheckedRules } from "../src/not-checked";

function report(severity: "info" | "warning", skipReason: string): AuditReport {
  return {
    baseUrl: "https://example.com",
    ruleResults: {
      "domain-trust/dnssec": {
        meta: {
          id: "domain-trust/dnssec",
          name: "DNSSEC",
          description: "DNSSEC",
          category: "security",
          scope: "site",
          severity,
          weight: 2,
        },
        checks: [
          {
            name: "dnssec-not-checked",
            status: "skipped",
            message:
              "Not checked: the DNS-over-HTTPS lookup failed (ETIMEOUT), so the record may exist",
            value: "not-checked",
            skipReason,
          },
        ],
      },
    },
  } as unknown as AuditReport;
}

describe("domain-trust not checked", () => {
  test.each(["info", "warning"] as const)(
    "a %s-severity rule with no DNS answer is listed with a hint",
    (severity) => {
      const [rule] = notCheckedRules(
        report(severity, DNS_NOT_CHECKED_SKIP_REASON)
      );
      expect(rule).toMatchObject({
        ruleId: "domain-trust/dnssec",
        check: "dnssec-not-checked",
        reason: "dns-not-checked",
        outcome: "coverage_gap",
      });
      expect(rule!.hint).toContain("DNS-over-HTTPS");
    }
  );

  test("an info rule skipped for another not-checked reason stays out of the list", () => {
    expect(
      notCheckedRules(report("info", "tls-certificate-not-checked"))
    ).toEqual([]);
  });
});
