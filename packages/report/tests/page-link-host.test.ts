import { describe, expect, test } from "bun:test";

import type { AuditReport } from "../src/types";

import { pageLinkText, renderHtml } from "../src/output/html";

function report(pages: string[], itemId?: string): AuditReport {
  return {
    baseUrl: "https://www.example.com/",
    timestamp: "2026-12-14T00:00:00.000Z",
    totalPages: 3,
    passed: 0,
    warnings: 0,
    failed: 1,
    ruleResults: {
      "links/broken-links": {
        meta: {
          id: "links/broken-links",
          name: "Broken links",
          description: "d",
          category: "links",
          scope: "page",
          severity: "error",
          weight: 5,
        },
        checks: [
          {
            name: "broken",
            status: "fail",
            message: "Broken link",
            pages,
            ...(itemId ? { items: [{ id: itemId, label: "dead" }] } : {}),
          },
        ],
      },
    },
  } as unknown as AuditReport;
}

describe("a link's text names its host when it is not the audited one", () => {
  test("the helper: path on the audited site (www or not), host and path elsewhere", () => {
    expect(pageLinkText("https://www.example.com/a/b", "www.example.com")).toBe(
      "/a/b"
    );
    expect(pageLinkText("https://example.com/a", "www.example.com")).toBe("/a");
    expect(
      pageLinkText("https://evil.example/account/verify", "www.example.com")
    ).toBe("evil.example/account/verify");
    expect(pageLinkText("https://evil.example", "www.example.com")).toBe(
      "evil.example/"
    );
    expect(pageLinkText("https://x.test/p", undefined)).toBe("/p");
  });

  test("the rendered report never shows another host's page as a bare path", () => {
    const html = renderHtml(
      report([
        "https://www.example.com/pricing",
        "https://evil.example/account/verify",
      ])
    );
    expect(html).toContain(">/pricing<");
    expect(html).toContain(">evil.example/account/verify<");
    expect(html).not.toContain(">/account/verify<");
  });

  test("an item that is itself a page URL on another host shows its host too", () => {
    const html = renderHtml(report([], "https://evil.example/login"));
    expect(html).toContain("evil.example/login");
    expect(html).not.toContain(">/login");
  });
});
