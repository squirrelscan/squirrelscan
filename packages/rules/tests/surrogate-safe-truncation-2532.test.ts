// #2532: Truncation of page-derived strings in rule outputs must not split
// UTF-16 surrogate pairs (e.g. emoji straddling the cut boundary), which would
// emit lone surrogates (\ud83d) that strict JSON parsers reject.

import { parseHTML } from "@squirrelscan/parser/dom";
import { describe, expect, test } from "bun:test";

import type { CheckResult, ParsedPage, RuleContext } from "../src/types";

import { ariaLabelsRule } from "../src/a11y/aria-labels";
import { linkTextRule } from "../src/a11y/link-text";
import { videoCaptionsRule } from "../src/a11y/video-captions";
import { duplicateDescriptionRule } from "../src/content/duplicate-description";
import { duplicateTitleRule } from "../src/content/duplicate-title";
import { headingHierarchyRule } from "../src/content/heading-hierarchy";
import { titleUniqueRule } from "../src/core/title-unique";
import { cspRule } from "../src/security/csp";
import { permissionsPolicyRule } from "../src/security/permissions-policy";
import { ogImageSizeRule } from "../src/social/og-image-size";
import { urlLengthRule } from "../src/url/length";

// Matches a lone high surrogate escape (\ud800-\udbff not followed by \udc00-\udfff)
// or a lone low surrogate escape (\udc00-\udfff not preceded by \ud800-\udbff).
const LONE_SURROGATE_ESCAPE =
  /\\u[dD][89abAB][0-9a-fA-F]{2}(?!\\u[dD][c-fC-F][0-9a-fA-F]{2})|(?<!\\u[dD][89abAB][0-9a-fA-F]{2})\\u[dD][c-fC-F][0-9a-fA-F]{2}/;

function assertChecksWellFormed(checks: CheckResult[]): void {
  const json = JSON.stringify(checks);
  expect(LONE_SURROGATE_ESCAPE.test(json)).toBe(false);
  expect(json.toLowerCase()).not.toContain("\\ud83d");
  for (const check of checks) {
    expect(check.message.isWellFormed()).toBe(true);
    if (typeof check.value === "string") {
      expect(check.value.isWellFormed()).toBe(true);
    }
    for (const item of check.items ?? []) {
      expect(item.id.isWellFormed()).toBe(true);
      if (item.label !== undefined) {
        expect(item.label.isWellFormed()).toBe(true);
      }
    }
  }
}

function makeSitePage(
  url: string,
  meta: { title?: string; description?: string },
  headers: Record<string, string> = {}
) {
  return {
    url,
    finalUrl: url,
    html: "",
    statusCode: 200,
    loadTime: 0,
    headers,
    parsed: {
      meta: {
        title: meta.title,
        description: meta.description,
      },
      links: { internal: [], external: [], all: [] },
      alternates: [],
    } as unknown as ParsedPage,
  };
}

function makePageCtx(
  url: string,
  html: string,
  headers: Record<string, string> = {}
): RuleContext {
  return {
    page: { url, finalUrl: url, html, statusCode: 200, loadTime: 0, headers },
    parsed: {
      document: parseHTML(html).document,
      meta: {},
      links: [],
    } as unknown as ParsedPage,
    options: {},
  } as RuleContext;
}

describe("surrogate-safe truncation across rules (#2532)", () => {
  const titleAt60 = `${"a".repeat(59)}💡 shop`;
  const titleAt40 = `${"a".repeat(39)}💡 shop`;

  test("core/title-unique truncates id (60) and label (40) without splitting emoji", () => {
    for (const title of [titleAt60, titleAt40]) {
      const ctx = {
        page: makeSitePage("https://example.com/a", { title }),
        parsed: makeSitePage("https://example.com/a", { title }).parsed,
        site: {
          baseUrl: "https://example.com",
          pages: [
            makeSitePage("https://example.com/a", { title }),
            makeSitePage("https://example.com/b", { title }),
          ],
        },
        options: {},
      } as unknown as RuleContext;

      const result = titleUniqueRule.run(ctx);
      if (result instanceof Promise) throw new Error("unexpected async");
      const warn = result.checks.find((c) => c.status === "warn");
      expect(warn?.items?.length).toBe(1);
      if (title === titleAt60) {
        expect(warn?.items?.[0]?.id).toBe("a".repeat(59));
      } else {
        expect(warn?.items?.[0]?.label).toBe(
          `"${"a".repeat(39)}..." (2 pages)`
        );
      }
      assertChecksWellFormed(result.checks);
    }
  });

  test("content/duplicate-title truncates id (60) and label (40) without splitting emoji", () => {
    for (const title of [titleAt60, titleAt40]) {
      const ctx = {
        page: makeSitePage("https://example.com/a", { title }),
        parsed: makeSitePage("https://example.com/a", { title }).parsed,
        site: {
          baseUrl: "https://example.com",
          pages: [
            makeSitePage("https://example.com/a", { title }),
            makeSitePage("https://example.com/b", { title }),
          ],
        },
        options: {},
      } as unknown as RuleContext;

      const result = duplicateTitleRule.run(ctx);
      if (result instanceof Promise) throw new Error("unexpected async");
      const warn = result.checks.find((c) => c.status === "warn");
      expect(warn?.items?.length).toBe(1);
      if (title === titleAt60) {
        expect(warn?.items?.[0]?.id).toBe("a".repeat(59));
      } else {
        expect(warn?.items?.[0]?.label).toBe(
          `"${"a".repeat(39)}..." (2 pages)`
        );
      }
      assertChecksWellFormed(result.checks);
    }
  });

  test("content/duplicate-description truncates id (60) and label (40) without splitting emoji", () => {
    for (const description of [titleAt60, titleAt40]) {
      const ctx = {
        page: makeSitePage("https://example.com/a", { description }),
        parsed: makeSitePage("https://example.com/a", { description }).parsed,
        site: {
          baseUrl: "https://example.com",
          pages: [
            makeSitePage("https://example.com/a", { description }),
            makeSitePage("https://example.com/b", { description }),
          ],
        },
        options: {},
      } as unknown as RuleContext;

      const result = duplicateDescriptionRule.run(ctx);
      if (result instanceof Promise) throw new Error("unexpected async");
      const warn = result.checks.find((c) => c.status === "warn");
      expect(warn?.items?.length).toBe(1);
      if (description === titleAt60) {
        expect(warn?.items?.[0]?.id).toBe("a".repeat(59));
      } else {
        expect(warn?.items?.[0]?.label).toBe(
          `"${"a".repeat(39)}..." (2 pages)`
        );
      }
      assertChecksWellFormed(result.checks);
    }
  });

  test("url/length truncates value (60) without splitting emoji", () => {
    const prefix = "https://example.com/";
    const longUrl = `${prefix}${"a".repeat(59 - prefix.length)}💡/${"b".repeat(50)}`;
    const ctx = makePageCtx(
      longUrl,
      "<!doctype html><html><body></body></html>"
    );
    const result = urlLengthRule.run(ctx);
    if (result instanceof Promise) throw new Error("unexpected async");
    const warn = result.checks.find((c) => c.name === "url-length");
    expect(warn?.status).toBe("warn");
    assertChecksWellFormed(result.checks);
  });

  test("social/og-image-size truncates value (60) without splitting emoji", () => {
    const prefix = "https://example.com/";
    const imageUrl = `${prefix}${"a".repeat(59 - prefix.length)}💡.png`;
    const html = `<!doctype html><html><head><meta property="og:image" content="${imageUrl}"></head><body></body></html>`;
    const ctx = makePageCtx("https://example.com/", html);
    const result = ogImageSizeRule.run(ctx);
    if (result instanceof Promise) throw new Error("unexpected async");
    const exists = result.checks.find((c) => c.name === "og-image-exists");
    expect(exists?.value).toBe(`${prefix}${"a".repeat(59 - prefix.length)}`);
    assertChecksWellFormed(result.checks);
  });

  test("content/heading-hierarchy truncates long heading label (50) without splitting emoji", () => {
    const headingText = `${"a".repeat(49)}💡${"b".repeat(30)}`;
    const ctx = {
      page: makeSitePage("https://example.com/", {}),
      parsed: {
        headings: {
          headings: [{ level: 1, text: headingText }],
          hasSkippedLevels: false,
          skippedLevels: [],
          emptyHeadings: [],
          longHeadings: [{ level: 1, text: headingText }],
          duplicateHeadings: [],
        },
      } as unknown as ParsedPage,
      options: {},
    } as unknown as RuleContext;

    const result = headingHierarchyRule.run(ctx);
    if (result instanceof Promise) throw new Error("unexpected async");
    const longCheck = result.checks.find((c) => c.name === "long-headings");
    expect(longCheck?.items?.[0]?.label).toBe("a".repeat(49));
    assertChecksWellFormed(result.checks);
  });

  test("a11y/aria-labels, a11y/link-text, and a11y/video-captions truncate without splitting emoji", () => {
    const btnId = `${"a".repeat(29)}💡btn`;
    const href = `https://example.com/${"a".repeat(29)}💡link`;
    const videoSrc = `https://example.com/${"a".repeat(29)}💡.mp4`;
    const html = `<!doctype html><html><body>
      <button id="${btnId}"></button>
      <a href="${href}"></a>
      <video controls src="${videoSrc}"></video>
    </body></html>`;
    const ctx = makePageCtx("https://example.com/", html);

    for (const rule of [ariaLabelsRule, linkTextRule, videoCaptionsRule]) {
      const result = rule.run(ctx);
      if (result instanceof Promise) throw new Error("unexpected async");
      assertChecksWellFormed(result.checks);
    }
  });

  test("security/csp and security/permissions-policy truncate value (100) without splitting emoji", () => {
    const csp = `default-src 'self' https://example.com/${"a".repeat(60)}💡/path`;
    const pp = `geolocation=(self "https://example.com/${"a".repeat(60)}💡")`;
    const page = makeSitePage(
      "https://example.com/",
      {},
      { "content-security-policy": csp, "permissions-policy": pp }
    );
    const ctx = {
      page,
      parsed: page.parsed,
      site: { baseUrl: "https://example.com", pages: [page] },
      options: {},
    } as unknown as RuleContext;

    for (const rule of [cspRule, permissionsPolicyRule]) {
      const result = rule.run(ctx);
      if (result instanceof Promise) throw new Error("unexpected async");
      assertChecksWellFormed(result.checks);
    }
  });
});
