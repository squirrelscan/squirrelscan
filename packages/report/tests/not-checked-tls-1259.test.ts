// #1259: security/tls-certificate with no handshake (a proxy in the environment, an
// unreachable host) is listed as "Not checked" in every format, never left out so the
// rule reads as clean.

import { TLS_CERTIFICATE_NOT_CHECKED_SKIP_REASON } from "@squirrelscan/core-contracts";
import { describe, expect, test } from "bun:test";

import type { AuditReport } from "../src/types";

import { notCheckedLines, notCheckedRules } from "../src/not-checked";
import { renderHtml } from "../src/output/html";
import { renderJson } from "../src/output/json";
import { renderLlm } from "../src/output/llm";
import { renderMarkdown } from "../src/output/markdown";
import { renderText } from "../src/output/text";
import { renderXml } from "../src/output/xml";

const MESSAGE =
  "TLS certificate not checked: the proxy 127.0.0.1:3128 refused CONNECT to 93.184.216.34:443 with status 403";

function report(): AuditReport {
  return {
    baseUrl: "https://example.com",
    timestamp: "2026-10-30T10:00:00.000Z",
    totalPages: 1,
    passed: 0,
    warnings: 0,
    failed: 0,
    ruleResults: {
      "security/tls-certificate": {
        meta: {
          id: "security/tls-certificate",
          name: "TLS Certificate",
          description: "TLS certificate description",
          category: "security",
          scope: "site",
          severity: "error",
          weight: 6,
        },
        checks: [
          {
            name: "tls-certificate",
            status: "skipped",
            message: MESSAGE,
            value: "not-checked",
            skipReason: TLS_CERTIFICATE_NOT_CHECKED_SKIP_REASON,
          },
        ],
      },
    },
  } as unknown as AuditReport;
}

describe("security/tls-certificate not checked (#1259)", () => {
  test("it is collected with its reason, message and a hint", () => {
    const [rule] = notCheckedRules(report());
    expect(rule).toMatchObject({
      ruleId: "security/tls-certificate",
      name: "TLS Certificate",
      check: "tls-certificate",
      reason: TLS_CERTIFICATE_NOT_CHECKED_SKIP_REASON,
      message: MESSAGE,
    });
    expect(rule?.hint).toContain("CONNECT");
    expect(notCheckedLines(report())[0]).toStartWith(
      "Not checked: TLS Certificate."
    );
  });

  test("the JSON report lists it under notChecked", () => {
    const json = JSON.parse(renderJson(report() as never) as string) as {
      notChecked?: Array<{ ruleId: string; reason: string }>;
    };
    expect(json.notChecked).toEqual([
      expect.objectContaining({
        ruleId: "security/tls-certificate",
        reason: TLS_CERTIFICATE_NOT_CHECKED_SKIP_REASON,
      }),
    ]);
  });

  test("the llm and xml reports list it too and name the reason; html has no in-page notice", () => {
    const html = String(renderHtml(report() as never));
    expect(html).not.toContain("TLS certificate not checked");
    for (const out of [
      String(renderLlm(report() as never)),
      String(renderXml(report() as never)),
    ]) {
      expect(out).toContain('<not-checked count="1">');
      expect(out).toContain(
        'check="tls-certificate" reason="tls-certificate-not-checked"'
      );
      expect(out).toContain("TLS certificate not checked");
    }
  });

  test("the text and markdown reports show the same line", () => {
    for (const out of [
      renderText(report() as never),
      renderMarkdown(report() as never),
    ]) {
      expect(String(out)).toContain("TLS certificate not checked");
    }
  });
});
