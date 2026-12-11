// The hosted copy of the map rides the publish body, which is measured against
// a hard size gate. What it drops, and what it must never drop, is the contract
// with the cloud side.

import { REPORT_CAPS } from "@squirrelscan/core-contracts";
import {
  ENTITY_MAP_FORMAT,
  ENTITY_MAP_PUBLISH_LIMITS,
  ENTITY_MAP_VERSION,
  ENTITY_MAP_VIEWER_LIMITS,
  type EntityMap,
  type EntityMapEdge,
  type EntityMapNode,
} from "@squirrelscan/core-contracts/entity-map";
import { describe, expect, test } from "bun:test";

import { projectEntityMap, slimEntityMapForViewer } from "../src/entity-map";
import { createEntityMapBuilder } from "../src/entity-map/build";
import { diffEntityMaps } from "../src/entity-map/diff";

// These tests pin the SAMPLING fallback (what survives when nothing summarizes),
// so they run the publish limits with summarization off. Summarization has its
// own file: entity-map-summarize.test.ts (#407).
const { summarize: _summarize, ...SAMPLING_PUBLISH_LIMITS } =
  ENTITY_MAP_PUBLISH_LIMITS;
function slimEntityMapForPublish(map: EntityMap): EntityMap {
  return projectEntityMap(map, SAMPLING_PUBLISH_LIMITS, "publish");
}

function node(
  key: string,
  occurrences: number,
  extra: Partial<EntityMapNode> = {}
): EntityMapNode {
  return {
    key,
    id: null,
    types: ["Thing"],
    name: key,
    properties: {},
    occurrences,
    pages: [],
    morePages: 0,
    conflicts: [],
    danglingRefs: 0,
    pageLocal: false,
    ...extra,
  };
}

function edge(source: string, target: string, dangling = false): EntityMapEdge {
  return {
    source,
    predicate: "about",
    target,
    dangling,
    occurrences: 1,
    pages: [],
    morePages: 0,
  };
}

function map(
  nodes: EntityMapNode[],
  edges: EntityMapEdge[],
  pageCount = 0
): EntityMap {
  return {
    format: ENTITY_MAP_FORMAT,
    version: ENTITY_MAP_VERSION,
    site: "https://example.com/",
    generatedAt: "2026-01-01T00:00:00.000Z",
    summary: {
      nodeCount: nodes.length,
      edgeCount: edges.length,
      danglingCount: edges.filter((e) => e.dangling).length,
      pagesTotal: pageCount,
      pagesWithoutEntities: 0,
      nodesWithStableId: 0,
      stableIdShare: 0,
      countsByType: { Thing: nodes.length },
    } as never,
    nodes,
    edges,
    pages: Array.from({ length: pageCount }, (_, i) => ({
      url: `https://example.com/${i}`,
      declares: [],
      references: [],
      entityCount: 0,
    })),
  };
}

describe("slimEntityMapForPublish", () => {
  test("leaves a small map's content alone", () => {
    const small = map([node("a", 3)], [], 0);
    const slim = slimEntityMapForPublish(small);
    // A fresh object every time — the projection always clamps strings, so it
    // can never hand back the caller's own map to be mutated downstream.
    expect(slim).not.toBe(small);
    expect(slim.nodes).toEqual(small.nodes);
    expect(slim.edges).toEqual(small.edges);
    expect(slim.summary).toEqual(small.summary);
  });

  test("clamps a site-controlled string that no count would bound", () => {
    const huge = node("a", 3);
    huge.name = "x".repeat(50_000);
    huge.properties = { name: huge.name, description: "y".repeat(50_000) };
    const slim = slimEntityMapForPublish(map([huge], []));

    expect(slim.nodes[0]!.name!.length).toBeLessThanOrEqual(
      ENTITY_MAP_PUBLISH_LIMITS.maxStringLength
    );
    expect(slim.nodes[0]!.properties.description!.length).toBeLessThanOrEqual(
      ENTITY_MAP_PUBLISH_LIMITS.maxStringLength
    );
  });

  test("drops nodes until the serialized map fits the byte budget", () => {
    // Node and edge counts alone do NOT bound bytes: these are all under the
    // node cap and still enormous, which is the case that blew the publish gate.
    // Sized against what SURVIVES clamping, not against raw input: each node
    // keeps 5 conflicts x 5 values x ~512 chars ≈ 18KB, so 400 of them is ~7MB
    // against a 512KB budget and the loop has to drop most of them.
    const fat: EntityMapNode[] = [];
    for (let i = 0; i < 400; i += 1) {
      const n = node(`n${String(i).padStart(4, "0")}`, i);
      n.conflicts = Array.from({ length: 5 }, (_, c) => ({
        property: `p${c}`,
        values: Array.from({ length: 8 }, (_, v) => ({
          value: "z".repeat(4000),
          pages: Array.from(
            { length: 20 },
            (_, p) => `https://example.com/${v}/${p}`
          ),
          morePages: 0,
        })),
      }));
      fat.push(n);
    }
    const slim = slimEntityMapForPublish(map(fat, []));

    expect(JSON.stringify(slim).length).toBeLessThanOrEqual(
      ENTITY_MAP_PUBLISH_LIMITS.maxBytes
    );
    // The busiest entities are the ones that survived.
    expect(slim.nodes.length).toBeGreaterThan(0);
    expect(slim.summary.nodeCount).toBe(400);
  });

  test("counts the pages it dropped rather than losing them", () => {
    const wide = node("a", 60);
    wide.pages = Array.from(
      { length: 50 },
      (_, i) => `https://example.com/${i}`
    );
    wide.morePages = 10;
    const slim = slimEntityMapForPublish(map([wide], []));

    expect(slim.nodes[0]!.pages).toHaveLength(
      ENTITY_MAP_PUBLISH_LIMITS.maxPages
    );
    // 10 already beyond the document cap, plus the 45 this projection dropped.
    expect(slim.nodes[0]!.morePages).toBe(
      10 + 50 - ENTITY_MAP_PUBLISH_LIMITS.maxPages
    );
  });

  test("keeps a compact page index, and the viewer still drops pages", () => {
    const withPages = map([node("a", 3)], [], 4);
    withPages.pages[0]!.declares = ["a"];
    withPages.pages[0]!.references = ["a"];
    withPages.pages[0]!.entityCount = 9;
    const slim = slimEntityMapForPublish(withPages);
    expect(slim.pages).toHaveLength(4);
    expect(slim.pages[0]).toEqual({
      url: "https://example.com/0",
      declares: ["a"],
    });
    expect(slimEntityMapForViewer(withPages).pages).toEqual([]);
    // The summary still describes the site, not the projection.
    expect(slim.summary.pagesTotal).toBe(4);
  });

  test("keeps the most-declared entities when over the node cap", () => {
    const many: EntityMapNode[] = [];
    for (let i = 0; i < ENTITY_MAP_PUBLISH_LIMITS.maxNodes + 50; i += 1) {
      many.push(node(`n${String(i).padStart(4, "0")}`, i));
    }
    const slim = slimEntityMapForPublish(map(many, []));

    expect(slim.nodes).toHaveLength(ENTITY_MAP_PUBLISH_LIMITS.maxNodes);
    // The 50 least-declared went, the busiest stayed.
    const keys = new Set(slim.nodes.map((n) => n.key));
    expect(keys.has("n0000")).toBe(false);
    expect(keys.has(`n${String(many.length - 1).padStart(4, "0")}`)).toBe(true);
    // Still sorted by key, like the document it came from.
    expect(slim.nodes.map((n) => n.key)).toEqual(
      [...slim.nodes.map((n) => n.key)].sort()
    );
    // And the true totals survive so a reader can see it was clipped.
    expect(slim.summary.nodeCount).toBe(many.length);
  });

  test("drops an edge whose endpoint was clipped but keeps a dangling one", () => {
    const many: EntityMapNode[] = [];
    for (let i = 0; i < ENTITY_MAP_PUBLISH_LIMITS.maxNodes + 2; i += 1) {
      many.push(node(`n${String(i).padStart(4, "0")}`, i));
    }
    const busiest = `n${String(many.length - 1).padStart(4, "0")}`;
    const clipped = "n0000";
    const edges = [
      edge(busiest, clipped),
      edge(busiest, "id:https://example.com/#missing", true),
    ];
    const slim = slimEntityMapForPublish(map(many, edges));

    expect(slim.edges).toHaveLength(1);
    expect(slim.edges[0]!.dangling).toBe(true);
  });

  test("is deterministic", () => {
    const many: EntityMapNode[] = [];
    for (let i = 0; i < ENTITY_MAP_PUBLISH_LIMITS.maxNodes + 30; i += 1) {
      many.push(node(`n${String(i).padStart(4, "0")}`, i % 7));
    }
    const source = map(many, []);
    expect(JSON.stringify(slimEntityMapForPublish(source))).toBe(
      JSON.stringify(slimEntityMapForPublish(source))
    );
  });
});

// Every projection states what it dropped. The alternative is a consumer
// inferring it from `summary.nodeCount` against `nodes.length`, which is an
// inference each one has to make separately and any one of them can forget.
describe("projection truncation", () => {
  test("reports the nodes, edges and pages it dropped", () => {
    const many: EntityMapNode[] = [];
    for (let i = 0; i < ENTITY_MAP_PUBLISH_LIMITS.maxNodes + 40; i += 1) {
      many.push(node(`n${String(i).padStart(4, "0")}`, i));
    }
    // An edge between two clipped nodes, so edges are dropped as well.
    const edges = [edge("n0000", "n0001")];
    const slim = slimEntityMapForPublish(map(many, edges, 7));

    expect(slim.truncated).toEqual({
      reason: "publish",
      nodes: 40,
      edges: 1,
      pages: 0,
    });
    // And the counts really do reconcile against the full document.
    expect(slim.nodes.length + slim.truncated!.nodes).toBe(many.length);
    expect(slim.edges.length + slim.truncated!.edges).toBe(edges.length);
  });

  test("still marks a map that lost only its pages", () => {
    // The viewer drops every page record. Zero node loss must not read as
    // "nothing was dropped".
    const slim = slimEntityMapForViewer(map([node("a", 1)], [], 3));
    expect(slim.pages).toEqual([]);
    expect(slim.truncated).toEqual({
      reason: "viewer",
      nodes: 0,
      edges: 0,
      pages: 3,
    });
  });

  test("names which projection clipped it", () => {
    const small = map([node("a", 1)], [], 0);
    expect(slimEntityMapForPublish(small).truncated!.reason).toBe("publish");
    expect(slimEntityMapForViewer(small).truncated!.reason).toBe("viewer");
  });
});

describe("slimEntityMapForViewer", () => {
  test("bounds the payload a browser has to parse", () => {
    // The shape that made a 5,000-page crawl a 15.3MB inline blob: four
    // entities per page, every one of them carried into the HTML.
    const many: EntityMapNode[] = [];
    for (let i = 0; i < 20_001; i += 1) {
      many.push(node(`n${String(i).padStart(5, "0")}`, (i % 40) + 1));
    }
    const full = map(many, []);
    const viewer = slimEntityMapForViewer(full);

    expect(viewer.nodes).toHaveLength(ENTITY_MAP_VIEWER_LIMITS.maxNodes);
    expect(viewer.truncated!.nodes).toBe(
      20_001 - ENTITY_MAP_VIEWER_LIMITS.maxNodes
    );
    expect(JSON.stringify(viewer).length).toBeLessThanOrEqual(
      ENTITY_MAP_VIEWER_LIMITS.maxBytes
    );
    // An order of magnitude, not a few percent — the point of the projection.
    expect(JSON.stringify(viewer).length).toBeLessThan(
      JSON.stringify(full).length / 5
    );
  });

  test("keeps more per node than the publish copy, because this one is read", () => {
    const wide = node("a", 3);
    wide.pages = Array.from(
      { length: 50 },
      (_, i) => `https://example.com/p${i}`
    );
    wide.morePages = 10;
    wide.properties = { description: "d".repeat(1500) };

    const viewer = slimEntityMapForViewer(map([wide], []));
    const published = slimEntityMapForPublish(map([wide], []));

    // The detail panel lists twelve pages; the publish copy keeps five.
    expect(viewer.nodes[0]!.pages).toHaveLength(
      ENTITY_MAP_VIEWER_LIMITS.maxPages
    );
    expect(published.nodes[0]!.pages).toHaveLength(
      ENTITY_MAP_PUBLISH_LIMITS.maxPages
    );
    // Both still account for every page they did not list.
    expect(viewer.nodes[0]!.pages.length + viewer.nodes[0]!.morePages).toBe(60);
    expect(
      published.nodes[0]!.pages.length + published.nodes[0]!.morePages
    ).toBe(60);
    // A description survives at viewer width and is cut at publish width.
    expect(viewer.nodes[0]!.properties.description).toHaveLength(1500);
    expect(published.nodes[0]!.properties.description).toHaveLength(
      ENTITY_MAP_PUBLISH_LIMITS.maxStringLength
    );
  });

  test("leaves the summary describing the site, not the projection", () => {
    const many: EntityMapNode[] = [];
    for (let i = 0; i < ENTITY_MAP_VIEWER_LIMITS.maxNodes + 500; i += 1) {
      many.push(node(`n${String(i).padStart(5, "0")}`, i));
    }
    const viewer = slimEntityMapForViewer(map(many, [], 5_000));
    expect(viewer.summary.nodeCount).toBe(many.length);
    expect(viewer.summary.pagesTotal).toBe(5_000);
  });

  test("is deterministic", () => {
    const many: EntityMapNode[] = [];
    for (let i = 0; i < ENTITY_MAP_VIEWER_LIMITS.maxNodes + 30; i += 1) {
      many.push(node(`n${String(i).padStart(5, "0")}`, i % 7));
    }
    const source = map(many, []);
    expect(JSON.stringify(slimEntityMapForViewer(source))).toBe(
      JSON.stringify(slimEntityMapForViewer(source))
    );
  });
});

// The published body is a SAMPLE of the map, and a sample that misrepresents the
// site is worse than a smaller one: it still validates, still carries true
// totals in `summary`, and quietly describes a different store.
//
// The shape that broke it is the ordinary one. A Shopify or WooCommerce store
// declares its entities per page, so Product, Offer, BreadcrumbList and WebPage
// all occur exactly once and a ranking on occurrences alone falls through to its
// tie-break. What the tie-break then did depended on whether the theme gave its
// per-page entities an `@id`, and BOTH shapes are in the wild:
//
//   - no `@id` (many themes): those nodes get `anon:`/`blank:` keys, which sort
//     ahead of every `id:` key, so they took the whole budget. Measured on the
//     fixture below at 1,000 pages: 748 BreadcrumbLists, the Organization, the
//     Brand, and NO edges at all — a hosted graph of 750 disconnected crumbs,
//     nothing about what the store sells.
//   - `@id` everywhere (Yoast and friends): keys group by page URL, so the types
//     interleave evenly and the body reads as a fair sample while being the
//     alphabetically-first pages — 250 BreadcrumbLists, 249 Products, 249
//     WebPages, zero Offers, two thirds of it page-local.
const SITE = "https://shop.test";

function countsByType(nodes: EntityMapNode[]): Record<string, number> {
  const counts = new Map<string, number>();
  for (const n of nodes)
    counts.set(n.types[0]!, (counts.get(n.types[0]!) ?? 0) + 1);
  return Object.fromEntries(counts);
}

/**
 * One page of a per-page-entity store.
 *
 * `blankLocals` drops the `@id` from the two page-local entities, which is the
 * difference between the two shapes above and nothing else.
 */
function storePageJsonLd(i: number, blankLocals: boolean): string {
  const url = `${SITE}/products/item-${i}`;
  const crumb: Record<string, unknown> = {
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Home", item: SITE },
      { "@type": "ListItem", position: 2, name: `Item ${i}`, item: url },
    ],
  };
  const webPage: Record<string, unknown> = {
    "@type": "WebPage",
    url,
    name: `Item ${i}`,
    publisher: { "@id": `${SITE}/#organization` },
  };
  if (!blankLocals) {
    crumb["@id"] = `${url}#breadcrumb`;
    webPage["@id"] = `${url}#webpage`;
  }
  return JSON.stringify({
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Product",
        "@id": `${url}#product`,
        name: `Product ${i}`,
        url,
        description: `Synthetic product ${i}. `.repeat(3),
        image: Array.from({ length: 5 }, (_, k) => `${SITE}/cdn/${i}-${k}.jpg`),
        brand: { "@id": `${SITE}/#brand` },
        offers: {
          "@type": "Offer",
          price: String(10 + (i % 90)),
          priceCurrency: "USD",
          url,
        },
      },
      {
        "@type": "Organization",
        "@id": `${SITE}/#organization`,
        name: "Shop Co",
        url: SITE,
        logo: `${SITE}/cdn/logo.png`,
        sameAs: ["https://example.com/shopco"],
      },
      { "@type": "Brand", "@id": `${SITE}/#brand`, name: "Shop Brand" },
      crumb,
      webPage,
    ],
  });
}

function storeMap(pages: number, blankLocals: boolean): EntityMap {
  const builder = createEntityMapBuilder();
  for (let i = 0; i < pages; i += 1) {
    builder.addPage(
      `${SITE}/products/item-${i}`,
      storePageJsonLd(i, blankLocals)
    );
  }
  return builder.finish(SITE, { generatedAt: "2026-01-01T00:00:00.000Z" });
}

for (const shape of [
  { name: "page-local entities as blank nodes", blankLocals: true },
  { name: "every entity carrying an @id", blankLocals: false },
]) {
  describe(`publish sample composition: ${shape.name}`, () => {
    // Built once: 1,000 pages of JSON-LD is the fixture, not the thing measured.
    const thousand = storeMap(1_000, shape.blankLocals);
    const published = slimEntityMapForPublish(thousand);
    const counts = countsByType(published.nodes);

    test("the fixture really is the degenerate case", () => {
      // Every assertion below is only interesting because these hold: one entity
      // of each type per page, all of them occurring exactly once.
      expect(thousand.nodes.length).toBe(4_002);
      expect(thousand.nodes.filter((n) => n.occurrences === 1).length).toBe(
        4_000
      );

      // And the key order really is the one that broke the old ranking. Without
      // an `@id` the page-local nodes sort ahead of everything; with one, the
      // catalogue sorts by page and the types interleave.
      const sorted = [...thousand.nodes].sort((a, b) =>
        a.key < b.key ? -1 : a.key > b.key ? 1 : 0
      );
      if (shape.blankLocals) {
        expect(sorted.slice(0, 20).every((n) => n.pageLocal)).toBe(true);
      } else {
        // Past the two site-wide `@id`s, one page's entities sit together.
        const head = new Set(sorted.slice(2, 8).map((n) => n.types[0]!));
        expect([...head].sort()).toEqual([
          "BreadcrumbList",
          "Product",
          "WebPage",
        ]);
      }
    });

    test("publishes every entity type, not the ones whose keys sort first", () => {
      // Offer is the type both old shapes lost completely: revert the ranking to
      // `occurrences || key` and this line fails with `undefined`.
      for (const type of [
        "Product",
        "Offer",
        "Organization",
        "Brand",
        "BreadcrumbList",
        "WebPage",
      ]) {
        expect(counts[type]).toBeGreaterThan(0);
      }
      expect(Object.keys(counts).length).toBe(6);
    });

    test("no type takes more than its quota of the sample", () => {
      // Equal shares with redistribution, so no type may hold more than a
      // round-robin over the types present could have handed it. The tier of
      // one-off subjects is where the old ranking collapsed: it gave one type a
      // third of the entire body, or all of it, and another type nothing.
      const oneOff = published.nodes.filter(
        (n) => !n.pageLocal && n.occurrences === 1
      );
      const types = new Set(oneOff.map((n) => n.types[0]!));
      const quota = Math.ceil(oneOff.length / types.size);
      expect(types.size).toBe(2);
      for (const count of Object.values(countsByType(oneOff))) {
        expect(count).toBeLessThanOrEqual(quota);
      }
    });

    test("the site-wide subjects always survive", () => {
      // Declared on all 1,000 pages: whatever else is clipped, these are the
      // entities the map exists to show.
      const keys = new Set(published.nodes.map((n) => n.key));
      expect(keys.has(`id:${SITE}/#organization`)).toBe(true);
      expect(keys.has(`id:${SITE}/#brand`)).toBe(true);
    });

    test("page-local entities are capped, not ranked alongside subjects", () => {
      const pageLocal = published.nodes.filter((n) => n.pageLocal);
      expect(pageLocal.length).toBeGreaterThan(0);
      expect(pageLocal.length).toBeLessThanOrEqual(
        Math.ceil(
          published.nodes.length * ENTITY_MAP_PUBLISH_LIMITS.maxPageLocalShare
        )
      );
      // Both page-local types are represented inside that slice.
      const localTypes = countsByType(pageLocal);
      expect(localTypes.BreadcrumbList).toBeGreaterThan(0);
      expect(localTypes.WebPage).toBeGreaterThan(0);
    });

    test("spends the whole node budget on a store this size", () => {
      // 4,002 entities to choose 750 from, and the clamped sample fits the gate
      // on the first attempt, so nothing here is decided by the byte loop.
      expect(published.nodes).toHaveLength(ENTITY_MAP_PUBLISH_LIMITS.maxNodes);
      expect(JSON.stringify(published).length).toBeLessThanOrEqual(
        ENTITY_MAP_PUBLISH_LIMITS.maxBytes
      );
    });

    test("publishes a connected graph, not a pile of leaves", () => {
      // The blank-node shape published ZERO edges before this: it kept 748
      // breadcrumbs, and a breadcrumb points at nothing.
      expect(published.edges.length).toBeGreaterThan(500);
      const keys = new Set(published.nodes.map((n) => n.key));
      for (const e of published.edges) {
        expect(keys.has(e.source)).toBe(true);
        if (!e.dangling) expect(keys.has(e.target)).toBe(true);
      }
      expect(published.summary.nodeCount).toBe(thousand.nodes.length);
      expect(published.nodes.length + published.truncated!.nodes).toBe(
        thousand.nodes.length
      );
    });

    test("does not get less representative as the crawl grows", () => {
      // The old sampler published the same alphabetical nodes at 500 pages and
      // at 5,000, so the map stopped describing the store somewhere around 500.
      for (const pages of [200, 2_000]) {
        const slim = slimEntityMapForPublish(
          storeMap(pages, shape.blankLocals)
        );
        const types = countsByType(slim.nodes);
        expect(types.Offer).toBeGreaterThan(0);
        expect(types.Product).toBeGreaterThan(0);
        expect(types.Organization).toBe(1);
        expect(JSON.stringify(slim).length).toBeLessThanOrEqual(
          ENTITY_MAP_PUBLISH_LIMITS.maxBytes
        );
      }
    }, 30_000);

    test("is deterministic", () => {
      expect(JSON.stringify(slimEntityMapForPublish(thousand))).toBe(
        JSON.stringify(published)
      );
    });
  });
}

describe("publish sample tiers", () => {
  test("gives a type-poor map's unused page-local slice back to the subjects", () => {
    // The reserve is a cap on page-local entities, not a floor under them: a map
    // with almost nothing but page-local nodes still publishes a full budget.
    const nodes = [
      node("subject", 40),
      ...Array.from({ length: 2_000 }, (_, i) =>
        node(`local:${String(i).padStart(4, "0")}`, 1, {
          types: ["WebPage"],
          pageLocal: true,
        })
      ),
    ];
    const slim = slimEntityMapForPublish(map(nodes, []));
    expect(slim.nodes).toHaveLength(ENTITY_MAP_PUBLISH_LIMITS.maxNodes);
    expect(slim.nodes.filter((n) => n.pageLocal)).toHaveLength(
      ENTITY_MAP_PUBLISH_LIMITS.maxNodes - 1
    );
  });

  test("scales the sample to a byte overshoot instead of halving it", () => {
    // Every node the same size, so what survives is decided by the byte loop and
    // nothing else: 750 of them clear the gate by a little, and halving the
    // budget at the first overshoot threw away half the map to shed that little.
    const heavy = Array.from({ length: 1_000 }, (_, i) => {
      const n = node(`n${String(i).padStart(4, "0")}`, 1_000 - i);
      n.properties = { description: "d".repeat(600) };
      n.pages = Array.from(
        { length: 5 },
        (_, p) => `https://example.com/page-${p}`
      );
      return n;
    });
    const slim = slimEntityMapForPublish(map(heavy, []));
    const bytes = JSON.stringify(slim).length;

    expect(bytes).toBeLessThanOrEqual(ENTITY_MAP_PUBLISH_LIMITS.maxBytes);
    // Halving lands on 375 nodes and roughly 265KB of a 512KB gate.
    expect(slim.nodes.length).toBeGreaterThan(450);
    // The graph is fitted to the limit minus the page index's own budget.
    const graphBudget =
      ENTITY_MAP_PUBLISH_LIMITS.maxBytes -
      ENTITY_MAP_PUBLISH_LIMITS.maxPageIndexBytes;
    expect(bytes).toBeGreaterThan(graphBudget * 0.9);
  });

  test("a one-off entity's inbound edges decide which of its type survives", () => {
    // Degree counts BOTH directions: an Offer is only ever pointed AT, so
    // ranking on outbound edges alone would leave every one of them at zero.
    const nodes = [
      node("hub", 5),
      ...Array.from({ length: 1_000 }, (_, i) =>
        node(`off:${String(i).padStart(4, "0")}`, 1, { types: ["Offer"] })
      ),
    ];
    // Only the LAST of them is referenced, so alphabetical order would drop it.
    const referenced = "off:0999";
    const slim = slimEntityMapForPublish(map(nodes, [edge("hub", referenced)]));
    expect(slim.nodes.map((n) => n.key)).toContain(referenced);
    expect(slim.edges).toHaveLength(1);
  });
});

// A finding the rules report must keep its evidence in the published map (pub#406).
// Every case builds a map whose problem entity has the LOWEST reach among far more
// nodes than the budget, so reach and type alone would drop it, and pairs it with a
// negative control: the same map with the problem removed drops that node.
const ENTITY_PUBLISH_TINY = { ...ENTITY_MAP_PUBLISH_LIMITS, maxNodes: 3 };

describe("problem nodes survive the publish sample", () => {
  const conflict = {
    property: "name",
    values: [
      { value: "Acme", pages: ["https://example.com/a"], morePages: 0 },
      { value: "ACME Inc", pages: ["https://example.com/b"], morePages: 0 },
    ],
  };

  /** 1,000 well-reached, healthy shared nodes: more than the 750 budget. */
  // Same primary type as the entity under test: type stratification would
  // otherwise keep a lone Organization on its own merits and prove nothing.
  const crowd = (type = "Product") =>
    Array.from({ length: 1_000 }, (_, i) =>
      node(`id:crowd-${String(i).padStart(4, "0")}`, 500 + i, { types: [type] })
    );

  const keysOf = (nodes: EntityMapNode[]) => map(nodes, []);
  const kept = (m: EntityMap) =>
    slimEntityMapForPublish(m).nodes.map((n) => n.key);

  test("the only conflicted entity, with the lowest reach, survives", () => {
    const lone = node("id:lone", 2, {
      types: ["Product"],
      conflicts: [conflict],
    });
    expect(kept(keysOf([...crowd(), lone]))).toContain("id:lone");

    // Negative control: without the conflict the same node is sampled out.
    const healthy = node("id:lone", 2, { types: ["Product"] });
    expect(kept(keysOf([...crowd(), healthy]))).not.toContain("id:lone");
  });

  test("an entity with dangling references survives", () => {
    const lone = node("id:dangler", 2, { types: ["Product"], danglingRefs: 1 });
    expect(kept(keysOf([...crowd(), lone]))).toContain("id:dangler");

    const healthy = node("id:dangler", 2, { types: ["Product"] });
    expect(kept(keysOf([...crowd(), healthy]))).not.toContain("id:dangler");
  });

  test("a multi-page identity entity with no @id survives", () => {
    const noId = (pages: number) =>
      node("anon:org", 2, {
        types: ["Organization"],
        name: "Acme",
        pages: ["https://example.com/a", "https://example.com/b"].slice(
          0,
          pages
        ),
      });
    expect(kept(keysOf([...crowd("Organization"), noId(2)]))).toContain(
      "anon:org"
    );

    // Negative control: one declaring page is ordinary, not a finding.
    expect(kept(keysOf([...crowd("Organization"), noId(1)]))).not.toContain(
      "anon:org"
    );
  });

  test("split-identity twins that share a page survive", () => {
    const twin = (id: string, pages: string[]) =>
      node(`id:${id}`, 2, { id, types: ["Organization"], name: "Acme", pages });
    // Two declaring pages each, so neither twin is an orphan on its own account.
    const together = [
      twin("https://example.com/#org", [
        "https://example.com/",
        "https://example.com/a",
      ]),
      twin("https://data.example.org/acme", [
        "https://example.com/",
        "https://example.com/b",
      ]),
    ];
    const keys = kept(keysOf([...crowd("Organization"), ...together]));
    expect(keys).toContain("id:https://example.com/#org");
    expect(keys).toContain("id:https://data.example.org/acme");

    // Negative control: same name and type but never declared together is two
    // different things, not a split (what the rule itself concludes).
    const apart = [
      twin("https://example.com/#org", [
        "https://example.com/a",
        "https://example.com/a2",
      ]),
      twin("https://data.example.org/acme", [
        "https://example.com/b",
        "https://example.com/b2",
      ]),
    ];
    const apartKeys = kept(keysOf([...crowd("Organization"), ...apart]));
    expect(apartKeys).not.toContain("id:https://example.com/#org");
    expect(apartKeys).not.toContain("id:https://data.example.org/acme");
  });

  // The other classes the entity rules report. Each pairs the node with the
  // nearest variant the rule would not report, drowned in a same-typed crowd.
  const pageUrl = (n: string) => `https://example.com/${n}`;

  test("an identified entity nothing references survives, a referenced one does not", () => {
    const orphan = (id = "https://example.com/#orphan") =>
      node(`id:${id}`, 1, { id, types: ["Offer"], pages: [pageUrl("p1")] });
    expect(kept(keysOf([...crowd("Offer"), orphan()]))).toContain(
      "id:https://example.com/#orphan"
    );

    // Referenced by another node: not an orphan, sampled out.
    const referenced = map(
      [...crowd("Offer"), orphan()],
      [edge("id:crowd-0000", "id:https://example.com/#orphan")]
    );
    expect(kept(referenced)).not.toContain("id:https://example.com/#orphan");

    // A page subject is expected to be unreferenced.
    const subject = node("id:https://example.com/#sub", 1, {
      id: "https://example.com/#sub",
      types: ["Offer", "Article"],
      pages: [pageUrl("p1")],
    });
    // (Offer leads, Article is a page-subject type among the node's types.)
    expect(kept(keysOf([...crowd("Offer"), subject]))).not.toContain(
      "id:https://example.com/#sub"
    );
  });

  test("an @id that is not an absolute URL survives, an absolute one does not", () => {
    const shaped = (id: string) =>
      node("id:shaped", 2, {
        id,
        types: ["Offer"],
        pages: [pageUrl("a"), pageUrl("b")],
      });
    expect(kept(keysOf([...crowd("Offer"), shaped("#offer")]))).toContain(
      "id:shaped"
    );
    expect(
      kept(keysOf([...crowd("Offer"), shaped("https://example.com/#offer")]))
    ).not.toContain("id:shaped");
  });

  test("a primary organization with no sameAs survives, one with sameAs does not", () => {
    // A one-off sits in tier 2, which a crowd of 1,000 shared nodes never lets
    // the budget reach, so only the reservation can keep it.
    const primary = (properties: EntityMapNode["properties"]) =>
      node("id:primary", 1, { types: ["Organization"], properties });
    expect(kept(keysOf([...crowd(), primary({})]))).toContain("id:primary");
    expect(
      kept(keysOf([...crowd(), primary({ sameAs: ["https://x.com/a"] })]))
    ).not.toContain("id:primary");
  });

  test("an outlier publisher survives, a lone consistent publisher does not", () => {
    const publisherEdge = (
      source: string,
      target: string,
      occurrences: number
    ): EntityMapEdge => ({
      ...edge(source, target),
      predicate: "publisher",
      occurrences,
    });
    const sameAs = { sameAs: ["https://x.com/a"] };
    const main = node("id:pub-main", 1, {
      types: ["Organization"],
      properties: sameAs,
    });
    const stray = node("id:pub-stray", 1, {
      types: ["Organization"],
      properties: sameAs,
    });
    const base = crowd();

    const withStray = map(
      [...base, main, stray],
      [
        publisherEdge("id:crowd-0000", "id:pub-main", 9),
        publisherEdge("id:crowd-0001", "id:pub-stray", 1),
      ]
    );
    expect(kept(withStray)).toContain("id:pub-stray");

    // Negative control: the same stray node with no publisher reference at all.
    const noStray = map(
      [...base, main, stray],
      [publisherEdge("id:crowd-0000", "id:pub-main", 10)]
    );
    expect(kept(noStray)).not.toContain("id:pub-stray");
  });

  test("a balanced publisher split reserves nothing", () => {
    const publisherEdge = (
      source: string,
      target: string,
      occurrences: number
    ): EntityMapEdge => ({
      ...edge(source, target),
      predicate: "publisher",
      occurrences,
    });
    const sameAs = { sameAs: ["https://x.com/a"] };
    const main = node("id:pub-main", 1, {
      types: ["Organization"],
      properties: sameAs,
    });
    const other = node("id:pub-other", 1, {
      types: ["Organization"],
      properties: sameAs,
    });
    const balanced = map(
      [...crowd(), main, other],
      [
        publisherEdge("id:crowd-0000", "id:pub-main", 5),
        publisherEdge("id:crowd-0001", "id:pub-other", 5),
      ]
    );
    expect(kept(balanced)).not.toContain("id:pub-other");
    // Control: the same two publishers at 9/1 reserve the outlier.
    const lopsided = map(
      [...crowd(), main, other],
      [
        publisherEdge("id:crowd-0000", "id:pub-main", 9),
        publisherEdge("id:crowd-0001", "id:pub-other", 1),
      ]
    );
    expect(kept(lopsided)).toContain("id:pub-other");
  });

  test("a Person with no url or sameAs survives, an identified one does not", () => {
    const person = (properties: EntityMapNode["properties"]) =>
      node("id:person", 1, { types: ["Person"], properties });
    expect(kept(keysOf([...crowd(), person({})]))).toContain("id:person");
    expect(
      kept(keysOf([...crowd(), person({ url: "https://example.com/ada" })]))
    ).not.toContain("id:person");
  });

  test("a LocalBusiness declared on nearly every page survives, one on a few does not", () => {
    const urls = Array.from({ length: 10 }, (_, i) => pageUrl(`p${i}`));
    const business = (declaredOn: number) =>
      node("id:biz", 1, {
        id: "https://example.com/#biz",
        types: ["LocalBusiness"],
        properties: { sameAs: ["https://x.com/a"] },
        pages: urls.slice(0, declaredOn),
      });
    const base = crowd();
    // `map`'s last argument is the crawled page count the rule measures against.
    expect(kept(map([...base, business(9)], [], 10))).toContain("id:biz");
    expect(kept(map([...base, business(2)], [], 10))).not.toContain("id:biz");
  });

  test("a dangling edge of a kept problem node is kept with it", () => {
    const lone = node("id:dangler", 2, { types: ["Product"], danglingRefs: 1 });
    const slim = slimEntityMapForPublish(
      map([...crowd(), lone], [edge("id:dangler", "id:missing", true)])
    );
    expect(slim.edges.map((e) => e.target)).toContain("id:missing");
  });

  test("the reservation is bounded and every class present still gets a node", () => {
    const flood = Array.from({ length: 2_000 }, (_, i) =>
      node(`id:flood-${String(i).padStart(4, "0")}`, 1, {
        types: ["Product"],
        conflicts: [conflict],
      })
    );
    const dangler = node("id:one-dangler", 1, {
      types: ["Product"],
      danglingRefs: 2,
    });
    const slim = slimEntityMapForPublish(
      map([...crowd(), ...flood, dangler], [])
    );

    const problems = slim.nodes.filter(
      (n) => n.conflicts.length > 0 || n.danglingRefs > 0
    );
    const share = ENTITY_MAP_PUBLISH_LIMITS.maxProblemShare;
    expect(problems.length).toBeLessThanOrEqual(
      Math.ceil(ENTITY_MAP_PUBLISH_LIMITS.maxNodes * share)
    );
    // The healthy majority of the budget is still spent on the rest of the site.
    expect(slim.nodes.length - problems.length).toBeGreaterThan(400);
    // One class flooding did not crowd out the other.
    expect(slim.nodes.map((n) => n.key)).toContain("id:one-dangler");
  });

  test("reserved nodes still answer to the byte budget and truncated counts every drop", () => {
    const fat = Array.from({ length: 300 }, (_, i) =>
      node(`id:fat-${String(i).padStart(3, "0")}`, 1, {
        conflicts: [
          {
            property: "name",
            values: [
              {
                value: "v".repeat(400),
                pages: ["https://example.com/a"],
                morePages: 0,
              },
            ],
          },
        ],
      })
    );
    const input = map([...crowd(), ...fat], []);
    const limits = { ...ENTITY_MAP_PUBLISH_LIMITS, maxBytes: 60_000 };
    const slim = projectEntityMap(input, limits, "publish");

    expect(JSON.stringify(slim).length).toBeLessThanOrEqual(limits.maxBytes);
    expect(slim.truncated).toMatchObject({
      reason: "publish",
      nodes: input.nodes.length - slim.nodes.length,
    });
    expect(slim.truncated!.nodes).toBeGreaterThan(0);
  });

  test("a tiny budget is never exceeded by the one-per-class floor", () => {
    const classes = [
      node("id:c", 1, { conflicts: [conflict] }),
      node("id:d", 1, { danglingRefs: 1 }),
      node("anon:n", 2, {
        types: ["Organization"],
        pages: ["https://example.com/a", "https://example.com/b"],
      }),
      node("id:e", 1, {
        id: "#relative",
        types: ["Offer"],
        pages: ["https://example.com/a", "https://example.com/b"],
      }),
    ];
    const slim = projectEntityMap(
      map(classes, []),
      ENTITY_PUBLISH_TINY,
      "publish"
    );
    expect(slim.nodes.length).toBeLessThanOrEqual(3);
    expect(slim.truncated!.nodes).toBe(classes.length - slim.nodes.length);
  });

  test("the viewer projection classifies the full map, not a pre-slimmed one", () => {
    // 2,500 shared nodes overflow the viewer's 2,000-node budget, and the only
    // evidence for the finding (a one-off Person with no url or sameAs) has the
    // lowest reach. It survives only if the viewer gets the whole map.
    const many = Array.from({ length: 2_500 }, (_, i) =>
      node(`id:crowd-${String(i).padStart(4, "0")}`, 500 + i, {
        types: ["Product"],
      })
    );
    const lone = node("id:person", 1, { types: ["Person"], properties: {} });
    const full = map([...many, lone], []);
    const viewer = slimEntityMapForViewer(full);
    expect(viewer.nodes.length).toBeLessThanOrEqual(
      ENTITY_MAP_VIEWER_LIMITS.maxNodes
    );
    expect(viewer.nodes.map((n) => n.key)).toContain("id:person");

    // Negative control: classified from a map that was already clipped to the
    // viewer budget, the finding's node is gone before the projection can see it.
    const clipped = map(many.slice(-ENTITY_MAP_VIEWER_LIMITS.maxNodes), []);
    expect(
      slimEntityMapForViewer(clipped).nodes.map((n) => n.key)
    ).not.toContain("id:person");
  });
});

// pub#405: past `maxEdges` the edges kept used to be the map's alphabetical
// prefix, so late-alphabet entities published unconnected.
describe("edges past maxEdges (#405)", () => {
  const TWO_EDGES = { ...ENTITY_MAP_PUBLISH_LIMITS, maxEdges: 2 };
  const thing = (
    key: string,
    occurrences: number,
    extra: Partial<EntityMapNode> = {}
  ) => node(key, occurrences, { types: ["Product"], ...extra });
  // Map order, as the builder sorts edges: (source, target, predicate).
  const nodes = [
    thing("id:a0", 1),
    thing("id:a1", 1),
    thing("id:a2", 1),
    thing("id:a3", 1),
    thing("id:s1", 5),
    thing("id:s2", 5),
    thing("id:zdangle", 1, { danglingRefs: 1 }),
    thing("id:zhub", 10),
  ];
  const edges = [
    edge("id:a0", "id:a1"),
    edge("id:a1", "id:a2"),
    edge("id:a2", "id:a3"),
    edge("id:zdangle", "id:missing", true),
    edge("id:zhub", "id:s1"),
    edge("id:zhub", "id:s2"),
  ];
  const pairs = (m: EntityMap) => m.edges.map((e) => `${e.source}>${e.target}`);

  test("keeps the edges between the best-ranked nodes, not the alphabetical prefix", () => {
    const slim = projectEntityMap(map(nodes, edges), TWO_EDGES, "publish");
    expect(pairs(slim)).not.toEqual(["id:a0>id:a1", "id:a1>id:a2"]);
    expect(pairs(slim)).toEqual(["id:zdangle>id:missing", "id:zhub>id:s1"]);
    expect(slim.truncated?.edges).toBe(4);
  });

  test("a dangling edge from a problem node is not starved by the ranking", () => {
    const one = { ...ENTITY_MAP_PUBLISH_LIMITS, maxEdges: 1 };
    expect(pairs(projectEntityMap(map(nodes, edges), one, "publish"))).toEqual([
      "id:zdangle>id:missing",
    ]);
  });

  test("a cap of 0 keeps no edges and counts every one as dropped", () => {
    const none = { ...ENTITY_MAP_PUBLISH_LIMITS, maxEdges: 0 };
    const slim = projectEntityMap(map(nodes, edges), none, "publish");
    expect(slim.edges).toEqual([]);
    expect(slim.truncated?.edges).toBe(edges.length);
  });

  test("under the cap every edge is kept, in map order", () => {
    const slim = projectEntityMap(
      map(nodes, edges),
      ENTITY_MAP_PUBLISH_LIMITS,
      "publish"
    );
    expect(pairs(slim)).toEqual(edges.map((e) => `${e.source}>${e.target}`));
  });
});

// The per-page declares index (#2117): what lets the hosted diff prove a gained
// `@id` reached every page that declared the broken entity.
describe("publish page index", () => {
  function indexed(pageCount: number, keysPerPage: number): EntityMap {
    const nodes: EntityMapNode[] = [];
    for (let k = 0; k < keysPerPage; k += 1) nodes.push(node(`k${k}`, k + 1));
    const m = map(nodes, [], pageCount);
    m.pages = m.pages.map((page) => ({
      ...page,
      declares: nodes.map((n) => n.key).sort(),
    }));
    return m;
  }

  test("stays complete and unflagged inside the budget", () => {
    const slim = slimEntityMapForPublish(indexed(10, 3));
    expect(slim.pages).toHaveLength(10);
    expect(slim.pages[0]!.declares).toEqual(["k0", "k1", "k2"]);
    expect(slim.truncated!.pagesTruncated).toBeUndefined();
  });

  test("drops lowest-occurrence keys first and flags the clip", () => {
    const full = indexed(2_000, 40);
    const slim = slimEntityMapForPublish(full);
    expect(slim.truncated!.pagesTruncated).toBe(true);
    expect(slim.pages).toHaveLength(2_000);
    const kept = slim.pages[0]!.declares;
    expect(kept.length).toBeLessThan(40);
    // k39 occurs most; k0 least. Whatever survives is the high end.
    expect(kept).toContain("k39");
    expect(kept).not.toContain("k0");
    expect(JSON.stringify(slim.pages).length).toBeLessThanOrEqual(
      ENTITY_MAP_PUBLISH_LIMITS.maxPageIndexBytes
    );
    expect(JSON.stringify(slim).length).toBeLessThanOrEqual(
      ENTITY_MAP_PUBLISH_LIMITS.maxBytes +
        ENTITY_MAP_PUBLISH_LIMITS.maxPageIndexBytes
    );
  });

  test("a map that fits the publish capper's byte cap publishes whole (#2433)", () => {
    const pageCount = 25;
    const nodes: EntityMapNode[] = [];
    const edges: EntityMapEdge[] = [];
    for (let p = 0; p < pageCount; p += 1) {
      for (let e = 0; e < 3; e += 1) nodes.push(node(`p${p}-e${e}`, 2));
      edges.push(edge(`p${p}-e0`, `p${p}-e1`), edge(`p${p}-e1`, `p${p}-e2`));
    }
    const m = map(nodes, edges, pageCount);
    m.pages = m.pages.map((page, p) => ({
      ...page,
      declares: [0, 1, 2].map((e) => `p${p}-e${e}`).sort(),
    }));
    expect(JSON.stringify(m).length).toBeLessThan(
      REPORT_CAPS.entityMapMaxBytes
    );

    const slim = projectEntityMap(
      m,
      { ...SAMPLING_PUBLISH_LIMITS, maxBytes: REPORT_CAPS.entityMapMaxBytes },
      "publish"
    );
    expect(slim.nodes).toHaveLength(nodes.length);
    expect(slim.edges).toHaveLength(edges.length);
    expect(slim.truncated?.pagesTruncated).toBeUndefined();
  });

  test.each([
    [200, 3, 6],
    [500, 3, 6],
    [1_000, 1, 1],
  ])(
    "graph and a complete index both fit at %i pages, summarize on (#2433)",
    (pageCount, keysPerPage, urlDepth) => {
      const nodes: EntityMapNode[] = [];
      for (let k = 0; k < 40; k += 1) nodes.push(node(`k${k}`, k + 1));
      const m = map(nodes, [], pageCount);
      m.pages = m.pages.map((_page, p) => ({
        url: `https://example.com/${"s/".repeat(urlDepth - 1)}${p}`,
        declares: [0, 1, 2, 3, 4, 5]
          .slice(0, keysPerPage)
          .map((k) => `k${(k + p) % 40}`)
          .sort(),
      }));
      const limits = {
        ...ENTITY_MAP_PUBLISH_LIMITS,
        maxBytes: REPORT_CAPS.entityMapMaxBytes,
      };
      expect(limits.summarize).toBeDefined();
      const slim = projectEntityMap(m, limits, "publish");
      expect(slim.pages).toHaveLength(pageCount);
      expect(slim.truncated?.pagesTruncated).toBeUndefined();
      expect(slim.nodes.length).toBeGreaterThan(0);
      expect(JSON.stringify(slim).length).toBeLessThanOrEqual(131_072);
    }
  );

  test("drops trailing page records when the urls alone are over budget", () => {
    const slim = slimEntityMapForPublish(indexed(8_000, 1));
    expect(slim.truncated!.pagesTruncated).toBe(true);
    expect(slim.pages.length).toBeLessThan(8_000);
    expect(slim.truncated!.pages).toBe(8_000 - slim.pages.length);
  });
});

describe("compare after publish projection", () => {
  function pair(extra = 5) {
    const anon = node("anon:org", 3, {
      name: "Acme",
      types: ["Organization"],
      pages: ["https://example.com/0"],
    });
    const withId = node("id:https://example.com/#org", 3, {
      id: "https://example.com/#org",
      name: "Acme",
      types: ["Organization"],
      pages: ["https://example.com/0"],
    });
    const older = map([anon], [], 3 + extra);
    const newer = map([withId], [], 3 + extra);
    for (const page of older.pages) page.declares = ["anon:org"];
    for (const page of newer.pages)
      page.declares = ["id:https://example.com/#org"];
    anon.morePages = 0;
    anon.occurrences = 3;
    anon.pages = older.pages.map((p) => p.url);
    withId.pages = newer.pages.map((p) => p.url);
    return { older, newer };
  }

  test("proves a gained id from published copies", () => {
    const { older, newer } = pair();
    const diff = diffEntityMaps(
      slimEntityMapForPublish(older),
      slimEntityMapForPublish(newer)
    );
    expect(diff.gainedId).toHaveLength(1);
    expect(diff.gainedId[0]!.coverage).toBe("proven");
  });

  test("matches the verdict on the uncapped maps when the index is complete", () => {
    const { older, newer } = pair();
    const full = diffEntityMaps(older, newer);
    const published = diffEntityMaps(
      slimEntityMapForPublish(older),
      slimEntityMapForPublish(newer)
    );
    expect(published.gainedId).toEqual(full.gainedId);
  });

  test("does not prove it when the older index was clipped", () => {
    const { older, newer } = pair();
    const clipped = slimEntityMapForPublish(older);
    clipped.truncated = { ...clipped.truncated!, pagesTruncated: true };
    const diff = diffEntityMaps(clipped, slimEntityMapForPublish(newer));
    expect(diff.gainedId[0]!.coverage).toBe("partial");
  });
});
