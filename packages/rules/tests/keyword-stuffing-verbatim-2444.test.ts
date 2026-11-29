// content/keyword-stuffing: text repeated verbatim across sibling items leaves the density basis (#2444).

import { parseHTML } from "@squirrelscan/parser/dom";
import { describe, expect, test } from "bun:test";

import type { ParsedPage, RuleContext } from "../src/types";

import { keywordStuffingRule } from "../src/content/keyword-stuffing";

function ctx(html: string): RuleContext {
  return {
    page: {
      url: "https://example.com/",
      html,
      statusCode: 200,
      loadTime: 0,
      headers: {},
    },
    parsed: { document: parseHTML(html).document } as unknown as ParsedPage,
    options: {},
  } as unknown as RuleContext;
}
const flagged = async (body: string): Promise<string[]> => {
  const html = `<html lang="en"><head><title>t</title></head><body>${body}</body></html>`;
  const result = await keywordStuffingRule.run(ctx(html));
  const check = result.checks.find((c) => c.name === "keyword-stuffing")!;
  return (check.items ?? []).map((i) => i.id);
};

const card = (n: number) =>
  `<h2>Product ${n}</h2><p>Average rating 4.5 of 5 stars</p><p>Shipping costs from $4.90</p><p>Subscription prices plus delivery</p>`;
const cards = (wrap: boolean) =>
  Array.from({ length: 24 }, (_, i) =>
    wrap ? `<div class="card">${card(i + 1)}</div>` : card(i + 1)
  ).join("");
const intro = "<p>Welcome to our little shop today.</p>";

describe("product cards with repeated microcopy (#2444)", () => {
  test("24 sibling cards under one parent raise nothing", async () => {
    expect(await flagged(intro + cards(false))).toEqual([]);
  });

  test("24 wrapped cards raise nothing", async () => {
    expect(await flagged(intro + cards(true))).toEqual([]);
  });

  test("one repeated phrase alone is still counted: a single kind is not a card grid", async () => {
    const spam = Array.from(
      { length: 40 },
      () => "<p>bademode style collection</p>"
    ).join("");
    expect(await flagged(intro + spam)).toContain("bademode");
  });
});

describe("the control page still warns (#2444)", () => {
  test("'bademode ' repeated 100 times in one paragraph", async () => {
    expect(await flagged(`<p>${"bademode ".repeat(100)}</p>`)).toContain(
      "bademode"
    );
  });
});

describe("category menu of links (#2444, #1441 trade-off kept)", () => {
  test("24 links sharing six words still warn: link text is not microcopy", async () => {
    const menu = `<div>${Array.from(
      { length: 24 },
      (_, i) =>
        `<a href="/c/${i}">Bademode Style collection category selection inspiration ${i + 1}</a>`
    ).join(" ")}</div>`;
    expect(await flagged(`${menu}<p>One sentence of body copy.</p>`)).toContain(
      "bademode"
    );
  });
});
