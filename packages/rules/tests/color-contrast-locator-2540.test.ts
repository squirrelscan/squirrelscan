// a11y/color-contrast gives every failing element its own item, with a locator (#2540).
//
// Items used to be built from a Set of `tag: fg on bg (ratio)` strings, so two
// elements with the same tag and colors collapsed into one item, and no item
// said which element on the page it was. Each failing element now gets its own
// item whose id ends in a locator, `p[2]`: the element's tag and its position
// among the page's elements of that tag, in document order. `meta.locator`
// carries the same locator on its own.

import { parsePage } from "@squirrelscan/parser";
import { describe, expect, test } from "bun:test";

import type { CheckResult, RuleContext } from "../src/types";

import { colorContrastRule } from "../src/a11y/color-contrast";

function run(html: string): CheckResult {
  const url = "https://example.com/";
  const result = colorContrastRule.run({
    page: { url, html, statusCode: 200, loadTime: 0, headers: {} },
    parsed: parsePage(html, url),
    options: {},
  } as unknown as RuleContext);
  if (result instanceof Promise) throw new Error("color-contrast is async");
  const check = result.checks.find((c) => c.name === "color-contrast");
  if (!check) throw new Error("no color-contrast check");
  return check;
}

// The page from the issue: two <p> with the same colors, one low-contrast link.
const REPRO = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Contrast locator repro</title>
<meta name="description" content="Two low-contrast elements with the same colours on one page."></head>
<body style="background:#fff">
<h1>Contrast locator repro</h1>
<p style="color:#b9b9b9">First low-contrast paragraph</p>
<footer><p style="color:#b9b9b9">Second low-contrast paragraph in the footer</p></footer>
<a href="/other.html" style="color:#cccccc">Low-contrast link</a>
</body></html>`;

describe("a11y/color-contrast: one item per failing element (#2540)", () => {
  test("two paragraphs with the same colors are two items, each with a locator", () => {
    const check = run(REPRO);
    expect(check.status).toBe("warn");
    expect(check.message).toBe("3 color contrast issue(s) below 4.5:1");
    expect(check.items).toEqual([
      {
        id: "p: #b9b9b9 on #fff (1.96:1) at p[1]",
        meta: { locator: "p[1]" },
      },
      {
        id: "p: #b9b9b9 on #fff (1.96:1) at p[2]",
        meta: { locator: "p[2]" },
      },
      {
        id: "a: #cccccc on #fff (1.61:1) at a[1]",
        meta: { locator: "a[1]" },
      },
    ]);
  });

  test("the locator is the same on a repeat audit of the same page", () => {
    expect(run(REPRO).items).toEqual(run(REPRO).items);
  });

  test("the position counts every element of the tag, not only failing ones", () => {
    const html = (first: string) =>
      `<!doctype html><html lang="en"><head><title>t</title></head><body>
<p>Plain paragraph</p>
<p style="color:${first};background:#fff">Second</p>
<div><p style="color:#b9b9b9;background:#fff">Third</p></div>
</body></html>`;
    expect(run(html("#b9b9b9")).items?.map((i) => i.meta?.locator)).toEqual([
      "p[2]",
      "p[3]",
    ]);
    // Fixing one element leaves the other's locator, and so its finding, alone.
    expect(run(html("#111")).items).toEqual([
      {
        id: "p: #b9b9b9 on #fff (1.96:1) at p[3]",
        meta: { locator: "p[3]" },
      },
    ]);
  });

  test("more than ten failing elements are counted, not listed", () => {
    const rows = Array.from(
      { length: 12 },
      (_, i) => `<li style="color:#ccc;background:#fff">Item ${i}</li>`
    ).join("");
    const check = run(
      `<!doctype html><html lang="en"><head><title>t</title></head><body><ul>${rows}</ul></body></html>`
    );
    expect(check.message).toBe("12 color contrast issue(s) below 4.5:1");
    expect(check.items).toHaveLength(10);
    expect(check.items?.[9]?.meta?.locator).toBe("li[10]");
    expect(check.details?.additional).toBe(2);
  });
});
