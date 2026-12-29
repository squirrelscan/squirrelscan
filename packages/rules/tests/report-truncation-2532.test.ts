import { parsePage } from "@squirrelscan/parser";
import { expect, test } from "bun:test";

import type { RuleContext } from "../src/types";

import { duplicateDescriptionRule } from "../src/content/duplicate-description";
import { duplicateTitleRule } from "../src/content/duplicate-title";
import { titleUniqueRule } from "../src/core/title-unique";
import { ogImageSizeRule } from "../src/social/og-image-size";
import { urlLengthRule } from "../src/url/length";

const base = "https://example.com/";
const prefix = base.padEnd(59, "a");
const url = prefix + "💡" + "b".repeat(50);
const label = "a".repeat(39);
const id = label + "💡" + "a".repeat(18);
const text = id + "💡 shop";
const html = `<html><head><title>${text}</title>
  <meta name="description" content="${text}">
  <meta property="og:image" content="${url}"></head><body></body></html>`;

function context(): RuleContext {
  const pages = ["a", "b"].map((path) => ({
    url: base + path,
    statusCode: 200,
    parsed: parsePage(html, base + path),
  }));
  return {
    page: { url, html, statusCode: 200, loadTime: 0, headers: {} },
    parsed: parsePage(html, url),
    site: { baseUrl: base, pages, robotsTxt: null, sitemaps: null },
    options: {},
  } as unknown as RuleContext;
}

for (const rule of [
  titleUniqueRule,
  duplicateTitleRule,
  duplicateDescriptionRule,
]) {
  test(`${rule.meta.id} keeps emoji intact at the label and id limits`, async () => {
    const result = await rule.run(context());
    const item = result.checks[0]?.items?.[0];
    expect(item?.id).toBe(id);
    expect(item?.label).toStartWith(`"${label}...`);
    expect(JSON.stringify(result)).not.toMatch(/\\ud83d/i);
  });
}

test("url/length stops before an emoji at the limit", async () => {
  const result = await urlLengthRule.run(context());
  expect(result.checks[0]?.value).toBe(prefix + "...");
});

test("social/og-image-size stops before an emoji at the limit", async () => {
  const result = await ogImageSizeRule.run(context());
  const check = result.checks.find((row) => row.name === "og-image-exists");
  expect(check?.value).toBe(prefix);
});
