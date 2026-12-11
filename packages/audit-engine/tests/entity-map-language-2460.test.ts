// #2460: an entity is compared between pages of one language only. The same word names two
// different pages in two languages (`CollectionPage "Sko"` in nb and da).

import { describe, expect, test } from "bun:test";

import { buildEntityMap, type EntityMapPageInput } from "../src/entity-map";

const AT = "2026-01-01T00:00:00.000Z";

const collection = (url: string, description: string, htmlLang?: string) =>
  ({
    url,
    raw: JSON.stringify({
      "@context": "https://schema.org",
      "@type": "CollectionPage",
      name: "Sko",
      url,
      description,
    }),
    ...(htmlLang ? { htmlLang } : {}),
  }) satisfies EntityMapPageInput;

const NB = "https://example.com/nb-no/collections/sko";
const DA = "https://example.com/da-dk/collections/sko-i-laeder";

const conflictProperties = (pages: EntityMapPageInput[]): string[] =>
  buildEntityMap(pages, "https://example.com/", {
    generatedAt: AT,
  }).nodes.flatMap((node) =>
    node.conflicts.map((conflict) => conflict.property)
  );

describe("entity map conflicts are scoped to one language (#2460)", () => {
  test("same name on pages with different lang records no url or description conflict", () => {
    expect(
      conflictProperties([
        collection(NB, "Sko for alle", "nb"),
        collection(DA, "Sko til alle", "da"),
      ])
    ).toEqual([]);
  });

  test("the same pair without a known lang still conflicts", () => {
    expect(
      conflictProperties([
        collection(NB, "Sko for alle"),
        collection(DA, "Sko til alle"),
      ]).sort()
    ).toEqual(["description", "url"]);
  });

  test("two pages of one language, regions apart, still conflict", () => {
    expect(
      conflictProperties([
        collection(NB, "Sko for alle", "nb"),
        collection(`${NB}-2`, "Sko til alle", "nb-NO"),
      ]).sort()
    ).toEqual(["description", "url"]);
  });

  test("a third page in the same language keeps only its own disagreement", () => {
    const map = buildEntityMap(
      [
        collection(NB, "Sko for alle", "nb"),
        collection(`${NB}-2`, "Sko for alle", "nb"),
        collection(DA, "Sko til alle", "da"),
      ],
      "https://example.com/",
      { generatedAt: AT }
    );
    const conflicts = map.nodes.flatMap((node) => node.conflicts);
    expect(conflicts.map((c) => c.property)).toEqual(["url"]);
    expect(conflicts[0]!.values.map((v) => v.value)).toEqual([NB, `${NB}-2`]);
  });
});
