// #2460: htmlLang flows from parsePage through the collector into the entity map.

import { parsePage } from "@squirrelscan/parser";
import { describe, expect, test } from "bun:test";

import { createEntityMapCollector } from "../src/entity-map/collect";

const ld = (url: string, description: string) =>
  JSON.stringify({
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    name: "Sko",
    url,
    description,
  });

const NB = "https://example.com/nb/sko";
const DA = "https://example.com/da/sko";

const record = (url: string, lang: string, description: string) => {
  const html = `<!doctype html><html lang="${lang}"><head><title>t</title></head><body></body></html>`;
  const parsed = parsePage(html, url);
  return {
    page: { url, finalUrl: url, status: 200 },
    parsed: {
      schemas: { raw: ld(url, description) },
      htmlLang: parsed.htmlLang,
    },
  };
};

describe("htmlLang reaches the entity map (#2460)", () => {
  test("parsePage reads the html lang", () => {
    const parsed = parsePage(
      '<!doctype html><html lang="nb-NO"><head><title>t</title></head><body></body></html>',
      NB
    );
    expect(parsed.htmlLang).toBe("nb-NO");
  });

  test("pages of different languages record no conflict", () => {
    const collector = createEntityMapCollector();
    collector.absorb([
      record(NB, "nb", "Sko for alle"),
      record(DA, "da", "Sko til alle"),
    ] as never);
    const map = collector.build("https://example.com/", {
      generatedAt: "2026-01-01T00:00:00.000Z",
    });
    expect(map.nodes.flatMap((n) => n.conflicts)).toEqual([]);
  });

  test("pages of one language still conflict", () => {
    const collector = createEntityMapCollector();
    collector.absorb([
      record(NB, "nb", "Sko for alle"),
      record(DA, "nb", "Sko til alle"),
    ] as never);
    const map = collector.build("https://example.com/", {
      generatedAt: "2026-01-01T00:00:00.000Z",
    });
    expect(map.nodes.flatMap((n) => n.conflicts).length).toBeGreaterThan(0);
  });
});
