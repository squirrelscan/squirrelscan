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
// Real shop pages carry copy beside the grid: the verbatim deduction is capped at a share of the words.
const intro = `<p>${Array.from({ length: 1000 }, (_, i) => `${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + (Math.floor(i / 26) % 26))}${String.fromCharCode(97 + Math.floor(i / 676))}word`).join(" ")}</p>`;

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

describe("category menu of links (#2444, maintainer decision: navigation is not copy)", () => {
  const menuOf = (count: number, wrapper = "div") =>
    `<${wrapper}>${Array.from(
      { length: count },
      (_, i) =>
        `<a href="/c/${i}">Bademode Style collection category selection inspiration ${i + 1}</a>`
    ).join(" ")}</${wrapper}>`;
  const sentence = "<p>One sentence of body copy.</p>";

  test("24 links sharing six words plus one sentence of body copy do not warn", async () => {
    const html = `<html lang="en"><head><title>t</title></head><body>${menuOf(24)}${sentence}</body></html>`;
    const check = (await keywordStuffingRule.run(ctx(html))).checks.find(
      (c) => c.name === "keyword-stuffing"
    )!;
    expect(check.status).not.toBe("warn");
    expect(check.items).toBeUndefined();
  });

  test("the same menu in <nav>, role=navigation, <header> and <footer> does not warn", async () => {
    for (const wrapped of [
      `<nav>${menuOf(24)}</nav>`,
      `<div role="navigation">${menuOf(24)}</div>`,
      `<header>${menuOf(24)}</header>`,
      `<footer>${menuOf(24)}</footer>`,
    ]) {
      expect(await flagged(`${wrapped}${intro}`), wrapped.slice(0, 20)).toEqual(
        []
      );
    }
  });

  test("the menu is left out inside a measured <main> too", async () => {
    // 24 bademode links are 24 of ~264 words (9%) if counted; the 120 words of copy are distinct.
    const copy = Array.from(
      { length: 120 },
      (_, i) =>
        `copyword${"abcdefghij"[i % 10]}${"klmnopqrst"[Math.floor(i / 10) % 10]}${"uvwxyzabcd"[Math.floor(i / 100)]}`
    ).join(" ");
    expect(await flagged(`<main>${menuOf(24)}<p>${copy}</p></main>`)).toEqual(
      []
    );
  });

  test("stuffing in the body copy next to a menu still warns", async () => {
    expect(
      await flagged(`${menuOf(24)}<p>${"bademode ".repeat(60)}</p>${intro}`)
    ).toContain("bademode");
  });

  test("a block that repeats one anchor is not a menu and still warns", async () => {
    const one = `<div>${Array.from({ length: 80 }, () => '<a href="/p">bademode style</a>').join(" ")}</div>`;
    expect(await flagged(`${one}${intro}`)).toContain("bademode");
  });
});

describe("verbatim deduction is bounded (#2444)", () => {
  test("repeated texts cannot shrink the density basis past the share cap", async () => {
    // 600 words of three repeated phrases would, deducted in full, leave 400 words and put "xenon"
    // (23 times) at 5.75%. Capped at 20% of the page it stays at 2.9%, under the default 3%.
    const phrase = (a: string) =>
      Array.from({ length: 40 }, () => `<p>${a}</p>`).join("");
    const repeated =
      phrase("alpha bravo charlie delta echo") +
      phrase("foxtrot golf hotel india juliet") +
      phrase("kilo lima mike november oscar");
    const prose = Array.from(
      { length: 377 },
      (_, i) =>
        `${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + (Math.floor(i / 26) % 26))}${String.fromCharCode(97 + Math.floor(i / 676))}word`
    );
    const xenon = prose.slice(0, 23).map(() => "xenon");
    const body = `<p>${[...prose.slice(23), ...xenon].join(" ")}</p>${repeated}`;
    expect(await flagged(body)).not.toContain("xenon");
  });
});

describe("keyword links are not navigation (#2444 review)", () => {
  const places = ["uk", "us", "de", "fr", "es"];
  const a = (label: string, i = 0) => `<a href="/p/${i}">${label}</a>`;
  const farm = (count: number, label: (i: number) => string) =>
    Array.from({ length: count }, (_, i) => a(label(i), i));
  const copy300 = `<p>${Array.from({ length: 300 }, (_, i) => `copyword${i.toString(36).replaceAll(/\d/g, (d) => "qrstuvwxyz"[Number(d)])}`).join(" ")}</p>`;
  const warns = async (body: string) =>
    expect(await flagged(body)).toContain("viagra");

  test("40 anchors with five repeated labels in one div warn", async () => {
    await warns(
      `<div>${farm(40, (i) => `cheap viagra online pharmacy ${places[i % 5]}`).join(" ")}</div>${copy300}`
    );
  });

  test("60 keyword anchors in one paragraph warn", async () => {
    await warns(
      `<p>${farm(60, (i) => `cheap viagra online pharmacy ${places[i % 4]}`).join(" and ")}</p>${copy300}`
    );
  });

  test("even 24 distinct labels inside a paragraph warn: a paragraph is prose, not a menu", async () => {
    await warns(
      `<p>${farm(24, (i) => `cheap viagra online pharmacy ${"abcdefghijklmnopqrstuvwx"[i]}${i}`).join(" ")}</p>${copy300}`
    );
  });

  test("40 list items with four repeated labels warn", async () => {
    const lis = farm(40, (i) => `cheap viagra online pharmacy ${places[i % 4]}`)
      .map((l) => `<li>${l}</li>`)
      .join("");
    await warns(`<ul>${lis}</ul>${copy300}`);
  });

  test("a 40-anchor farm whose labels all differ by a number still warns: one keyword over 30 links", async () => {
    await warns(
      `<div>${farm(40, (i) => `cheap viagra online pharmacy ${i + 1}`).join(" ")}</div>${copy300}`
    );
  });

  test("anchors separated by plain text fall under the 85% link-text share and warn", async () => {
    await warns(
      `<div>${farm(24, (i) => `cheap viagra online pharmacy ${i + 1}`).join(" buy it now cheap ")}</div>${copy300}`
    );
  });

  test("the boundary: the same 24 distinct labels in a div are navigation", async () => {
    expect(
      await flagged(
        `<div>${farm(24, (i) => `cheap viagra online pharmacy ${i + 1}`).join(" ")}</div>${copy300}`
      )
    ).not.toContain("viagra");
  });

  test("the boundary: fewer than four labels, or fewer than six links, warn", async () => {
    const three = farm(24, (i) => `cheap viagra online ${places[i % 3]}`);
    await warns(`<div>${three.join(" ")}</div>${copy300}`);
    const five = farm(5, (i) => `cheap viagra online pharmacy ${places[i]}`);
    await warns(
      `<div>${five.join(" ")}</div><p>${"cheap viagra online ".repeat(10)}</p>${copy300}`
    );
  });
});

describe("verbatim microcopy needs sibling structure (#2444 review)", () => {
  const prose = (n: number) =>
    `<p>${Array.from({ length: 12 }, (_, i) => `filler${"abcdefghij"[n % 10]}${"klmnopqrst"[i % 10]}${"uvwxyz"[Math.floor(i / 10)]}`).join(" ")}</p>`;
  const phrases = ["cheap shoes online", "buy shoes now", "best shoes london"];

  test("three phrases repeated eight times between prose paragraphs still warn", async () => {
    const scattered = Array.from({ length: 8 }, (_, i) =>
      phrases.map((t) => `${prose(i)}<p>${t}</p>`).join("")
    ).join("");
    expect(await flagged(scattered)).toContain("shoes");
  });

  test("the same phrases in a run of sibling items are item microcopy", async () => {
    const run = Array.from({ length: 8 }, () =>
      phrases.map((t) => `<p>${t}</p>`).join("")
    ).join("");
    expect(await flagged(intro + run)).toEqual([]);
  });
});
