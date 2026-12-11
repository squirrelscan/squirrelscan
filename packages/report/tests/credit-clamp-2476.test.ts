// #2476: a credit clamp names credits as the cause of a lowered page limit, in
// every human output and in JSON. A report without one renders as before.

import { describe, expect, test } from "bun:test";

import type { AuditReport } from "../src/types";

import {
  creditClampLine,
  creditClampLineAfter,
  fullScanHint,
} from "../src/coverage";
import { renderHtml } from "../src/output/html";
import { renderJson } from "../src/output/json";
import { renderLlm } from "../src/output/llm";
import { renderMarkdown } from "../src/output/markdown";
import { renderText } from "../src/output/text";
import { renderXml } from "../src/output/xml";

const scope = {
  origin: "cloud" as const,
  maxPages: 40,
  requestedMaxPages: 100,
  pagesCrawled: 40,
  capped: true,
};

function report(creditClamp?: {
  requestedMaxPages: number;
  effectiveMaxPages: number;
  limitedBy: "balance" | "cap";
}): AuditReport {
  return {
    baseUrl: "https://example.com",
    timestamp: "2026-06-16T14:30:00.000Z",
    totalPages: 40,
    passed: 0,
    warnings: 0,
    failed: 0,
    ruleResults: {},
    // One scored category, so the redesigned summary (which carries the coverage footnote) renders.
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
    scanScope: { ...scope, ...(creditClamp ? { creditClamp } : {}) },
  };
}

const balance = {
  requestedMaxPages: 100,
  effectiveMaxPages: 40,
  limitedBy: "balance" as const,
};
const cap = { ...balance, limitedBy: "cap" as const };
const BALANCE_LINE =
  "This run was limited by the account's credits to 40 of the 100 pages requested.";
const CAP_LINE =
  "This run was limited by the website's per-audit credit cap to 40 of the 100 pages requested.";
const OLD = "raising the limit alone will not extend it";

describe("credit clamp (#2476)", () => {
  test("line wording for balance and cap, null without a clamp", () => {
    expect(creditClampLine(report(balance))).toBe(BALANCE_LINE);
    expect(creditClampLine(report(cap))).toBe(CAP_LINE);
    expect(creditClampLine(report())).toBeNull();
  });

  test("equal numbers are not a clamp", () => {
    const r = report({ ...balance, effectiveMaxPages: 100 });
    expect(creditClampLine(r)).toBeNull();
  });

  test("a hint that already carries the line is not repeated", () => {
    const r = report(balance);
    const hint = fullScanHint(r);
    expect(hint).toContain(BALANCE_LINE);
    expect(creditClampLineAfter(r, hint)).toBeNull();
    expect(creditClampLineAfter(r, null)).toBe(BALANCE_LINE);
  });

  for (const [name, clamp, line] of [
    ["balance", balance, BALANCE_LINE],
    ["cap", cap, CAP_LINE],
  ] as const) {
    describe(name, () => {
      const r = report(clamp);
      test("html", () => {
        const html = renderHtml(r, { reportId: "TESTID" });
        // The redesigned report folds the cause into its one coverage footnote.
        expect(html).toContain("Partial audit: 40 of");
        expect(html).toContain(
          name === "balance"
            ? "(limited by your credit balance)"
            : "(limited by the website&#x27;s per-audit credit cap)"
        );
        expect(html).not.toContain(OLD);
        expect(html).not.toMatch(/upgrade/i);
      });
      test("markdown", () => {
        const md = renderMarkdown(r);
        expect(md).toContain(line);
        expect(md).not.toContain(OLD);
      });
      test("text", () => {
        const text = renderText(r);
        expect(text).toContain(line);
        expect(text).not.toContain(OLD);
      });
      test("json", () => {
        const parsed = JSON.parse(renderJson(r)) as {
          meta: { creditClamp: unknown };
        };
        expect(parsed.meta.creditClamp).toEqual(clamp);
      });
    });
  }

  test("no clamp: nothing credit-related, and the generic clamp wording stays", () => {
    const r = report();
    for (const out of [
      renderHtml(r, { reportId: "TESTID" }),
      renderMarkdown(r),
      renderText(r),
      renderJson(r),
    ]) {
      expect(out).not.toContain("creditClamp");
      expect(out).not.toContain("credit cap");
      expect(out).not.toContain("account's credits");
    }
    expect(renderText(r)).toContain(OLD);
  });

  test("no clamp output is unchanged by an ignored (non-lowering) clamp", () => {
    const plain = report();
    const noop = report({ ...balance, effectiveMaxPages: 100 });
    expect(renderMarkdown(noop)).toBe(renderMarkdown(plain));
    expect(renderText(noop)).toBe(renderText(plain));
  });

  test("LLM and XML name the cause", () => {
    const llm = renderLlm(report(balance));
    expect(llm).toContain('credit-limited-by="balance"');
    expect(llm).toContain(
      `<credit-clamp limited-by="balance">${BALANCE_LINE.replace("'", "&apos;")}`
    );
    expect(renderLlm(report(cap))).toContain('credit-limited-by="cap"');
    expect(renderXml(report(balance))).toContain('credit-limited-by="balance"');
    expect(renderXml(report(cap))).toContain('credit-limited-by="cap"');
    for (const out of [renderLlm(report()), renderXml(report())]) {
      expect(out).not.toContain("credit-limited-by");
      expect(out).not.toContain("credit-clamp");
    }
  });
});
