// #2460: which pages RegionVariantIndex joins as same-language variants. Every one-way
// same-language link joins, so i18n/hreflang-targets must report each of them, including one to
// a target with no hreflang (see hreflang-no-return-no-hreflang-2460.test.ts).

import { describe, expect, test } from "bun:test";

import { RegionVariantIndex } from "../src/shared/region-variants";

const B = "https://shop.example";
const alt = (hreflang: string, path: string) => ({
  hreflang,
  href: `${B}${path}`,
});

describe("RegionVariantIndex one-way joins (#2460)", () => {
  test("a hub joins pages transitively through other indexed pages", () => {
    const index = new RegionVariantIndex();
    index.add(`${B}/jp`, null, [
      alt("en", "/jp"),
      alt("en", "/a"),
      alt("en", "/b"),
    ]);
    // /a and /b declare nothing here, so /jp must list them for them to be joined at all.
    index.add(`${B}/a`, null, [alt("en", "/a"), alt("en", "/jp")]);
    index.add(`${B}/b`, null, [alt("en", "/b"), alt("en", "/jp")]);
    expect(index.areJoinedVariantIds(`${B}/a`, `${B}/b`)).toBe(true);
  });

  test("a one-way link to a target with no hreflang joins (hreflang-targets reports it)", () => {
    const index = new RegionVariantIndex();
    index.add(`${B}/jp`, null, [alt("en", "/jp"), alt("en", "/a")]);
    expect(index.areJoinedVariantIds(`${B}/jp`, `${B}/a`)).toBe(true);
  });

  test("a one-way link to a target that has hreflang joins", () => {
    const index = new RegionVariantIndex();
    index.add(`${B}/jp`, null, [alt("en", "/jp"), alt("en", "/a")]);
    index.add(`${B}/a`, null, [alt("en", "/a"), alt("en", "/other")]);
    expect(index.areJoinedVariantIds(`${B}/jp`, `${B}/a`)).toBe(true);
  });
});
