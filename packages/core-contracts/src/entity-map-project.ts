// Bound an entity map for a copy that travels (#2091).
//
// The local document stays complete — `-f json` is the canonical export. Two
// copies do not get to be complete:
//
//   - the PUBLISH body, measured against a hard size gate;
//   - the VIEWER payload, inlined into an HTML page as a JSON blob the browser
//     parses in full before it draws anything. That one grows linearly with the
//     crawl: 5,000 pages declaring four entities each measures 20,001 nodes and
//     15.3MB of inline JSON, to draw 400 nodes and 25 table rows.
//
// Counts alone do NOT bound bytes. Every string in this document is a
// site-controlled value, so fifty conflict values of a megabyte each pass a
// node-count cap and still blow the limit. Three layers, cheapest first: clamp
// every string, sample the conflict and page arrays, then sample the nodes
// themselves until the serialized document fits.
//
// That last sample is the part with judgement in it, and getting it wrong is
// quiet: the document still validates, still reports true totals in `summary`,
// and simply describes a different site than the one audited. See
// `projectEntityMap` for the tiers.
//
// Lives in core-contracts rather than in the engine because `@squirrelscan/report`
// needs it for the viewer payload and the engine depends on report, never the
// reverse. The engine re-exports it from `./entity-map/slim`.

import {
  ENTITY_MAP_DEFAULT_PAGE_LOCAL_SHARE,
  ENTITY_MAP_DEFAULT_PROBLEM_SHARE,
  ENTITY_MAP_PUBLISH_LIMITS,
  ENTITY_MAP_VIEWER_LIMITS,
  type EntityMap,
  type EntityMapConflict,
  type EntityMapEdge,
  type EntityMapLimits,
  type EntityMapNode,
  type EntityMapPage,
  type EntityMapProperties,
  type EntityMapTruncation,
} from "./entity-map";
import {
  ENTITY_PROBLEM_CLASSES,
  entityProblemNodes,
} from "./entity-map-findings";
import { buildGroups, groupNodes, type NodeGroups } from "./entity-map-groups";

function clampString(value: string, limits: EntityMapLimits): string {
  return value.length > limits.maxStringLength
    ? `${value.slice(0, limits.maxStringLength - 1)}…`
    : value;
}

function clampStrings(
  values: string[],
  max: number,
  limits: EntityMapLimits
): string[] {
  return values.slice(0, max).map((value) => clampString(value, limits));
}

/** Every property value clamped, and the array-valued ones sampled. */
function clampProperties(
  properties: EntityMapProperties,
  limits: EntityMapLimits
): EntityMapProperties {
  const out: EntityMapProperties = {};
  if (properties.name !== undefined)
    out.name = clampString(properties.name, limits);
  if (properties.url !== undefined)
    out.url = clampString(properties.url, limits);
  if (properties.logo !== undefined)
    out.logo = clampString(properties.logo, limits);
  if (properties.image !== undefined) {
    out.image = clampStrings(
      properties.image,
      limits.maxConflictValues,
      limits
    );
  }
  if (properties.sameAs !== undefined) {
    out.sameAs = clampStrings(
      properties.sameAs,
      limits.maxConflictValues,
      limits
    );
  }
  if (properties.telephone !== undefined) {
    out.telephone = clampString(properties.telephone, limits);
  }
  if (properties.email !== undefined)
    out.email = clampString(properties.email, limits);
  if (properties.address !== undefined)
    out.address = clampString(properties.address, limits);
  if (properties.description !== undefined) {
    out.description = clampString(properties.description, limits);
  }
  return out;
}

function clampConflicts(
  conflicts: EntityMapConflict[],
  limits: EntityMapLimits
): EntityMapConflict[] {
  return conflicts.map((conflict) => ({
    property: conflict.property,
    values: conflict.values.slice(0, limits.maxConflictValues).map((value) => ({
      value: clampString(value.value, limits),
      pages: clampStrings(value.pages, limits.maxPages, limits),
      // The dropped page URLs are still counted, so a reader sees the real
      // spread rather than a number that shrank with the payload.
      morePages:
        value.morePages + Math.max(0, value.pages.length - limits.maxPages),
    })),
  }));
}

function clampNode(
  node: EntityMapNode,
  limits: EntityMapLimits
): EntityMapNode {
  return {
    ...node,
    id: node.id === null ? null : clampString(node.id, limits),
    types: clampStrings(node.types, limits.maxConflictValues, limits),
    name: node.name === null ? null : clampString(node.name, limits),
    properties: clampProperties(node.properties, limits),
    pages: clampStrings(node.pages, limits.maxPages, limits),
    morePages:
      node.morePages + Math.max(0, node.pages.length - limits.maxPages),
    conflicts: clampConflicts(node.conflicts, limits),
  };
}

function clampEdge(
  edge: EntityMapEdge,
  limits: EntityMapLimits
): EntityMapEdge {
  return {
    ...edge,
    source: clampString(edge.source, limits),
    target: clampString(edge.target, limits),
    pages: clampStrings(edge.pages, limits.maxPages, limits),
    morePages:
      edge.morePages + Math.max(0, edge.pages.length - limits.maxPages),
  };
}

function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

// ── Sampling ───────────────────────────────────────────────────────
//
// Ranking on occurrences alone spent the whole budget on whichever type sorted
// first. On a store that declares its entities per page — Shopify, WooCommerce,
// most of the CMS world — every Product, Offer, BreadcrumbList and WebPage
// occurs exactly once, so the ranking degenerated to its tie-break on `key`, and
// what that did depended on the theme. Both shapes measured on a 1,000-page
// synthetic store:
//
//   - page-local entities with no `@id` take `anon:`/`blank:` keys, which sort
//     ahead of every `id:` key: 748 BreadcrumbLists, the Organization, the Brand
//     and ZERO edges. A hosted graph of disconnected crumbs.
//   - `@id` everywhere: keys group by page URL, so the types interleave and the
//     body looks like a fair sample while being the alphabetically-first pages:
//     250 BreadcrumbLists, 249 Products, 249 WebPages, no Offers, two thirds of
//     it page-local. Neither grew more representative at 5,000 pages.
//
// So the budget is allocated in three tiers instead, and stratified by type
// inside each one.

/** Edges touching a node, inbound and outbound: how connected it is. */
function degreesByKey(edges: EntityMapEdge[]): Map<string, number> {
  // A Map, not a plain object: type names and node keys are site-controlled.
  const out = new Map<string, number>();
  for (const edge of edges) {
    out.set(edge.source, (out.get(edge.source) ?? 0) + 1);
    if (!edge.dangling) out.set(edge.target, (out.get(edge.target) ?? 0) + 1);
  }
  return out;
}

type NodeCompare = (a: EntityMapNode, b: EntityMapNode) => number;

/**
 * Nodes grouped by primary type, each group in priority order.
 *
 * Groups are ordered by their own best node, so a budget too small to reach
 * every type still spends itself on the types that reach furthest.
 */
function bucketsByType(
  nodes: EntityMapNode[],
  compare: NodeCompare
): EntityMapNode[][] {
  const byType = new Map<string, EntityMapNode[]>();
  for (const node of nodes) {
    const type = node.types[0] ?? "";
    const bucket = byType.get(type);
    if (bucket) bucket.push(node);
    else byType.set(type, [node]);
  }
  const buckets = [...byType.entries()].map(([type, bucket]) => {
    bucket.sort(compare);
    return { type, bucket };
  });
  buckets.sort(
    (a, b) => compare(a.bucket[0]!, b.bucket[0]!) || compareKeys(a.type, b.type)
  );
  return buckets.map(({ bucket }) => bucket);
}

/**
 * Round-robin across the type buckets until the budget runs out.
 *
 * Equal shares with redistribution, deliberately, rather than shares
 * proportional to how many nodes each type has: proportional is what the old
 * ranking effectively did, and on a 5,000-page store it hands 749 of 750 slots
 * to Product and leaves the one Organization the map exists to show fighting
 * for the last. A type that runs out early gives its remaining slots back to
 * the types that still have nodes, so nothing is wasted on a rare type.
 */
function takeStratified(
  buckets: EntityMapNode[][],
  budget: number
): EntityMapNode[] {
  const taken: EntityMapNode[] = [];
  for (let round = 0; taken.length < budget; round += 1) {
    let progressed = false;
    for (const bucket of buckets) {
      if (taken.length >= budget) break;
      const node = bucket[round];
      if (node === undefined) continue;
      taken.push(node);
      progressed = true;
    }
    if (!progressed) break;
  }
  return taken;
}

// ── Problem nodes ──────────────────────────────────────────────────
//
// Reach and type say nothing about which nodes carry the site's problems, so an
// entity that is the sole reason a `schema/entity-*` rule failed can fall out of
// the sample and leave a report stating a finding the reader cannot open (the
// verdicts themselves stay right: rules run on the full map before slimming).
// A slice of the budget is therefore set aside for them first.
//
// What counts as a problem node is decided in `./entity-map-findings`, the same
// predicates the rules import, so the two cannot drift.

/** Nodes per problem class, each in `compare` order. A node may sit in several. */
function problemBuckets(
  map: EntityMap,
  compare: NodeCompare
): EntityMapNode[][] {
  const byClass = entityProblemNodes(map);
  return ENTITY_PROBLEM_CLASSES.flatMap((cls) => {
    const bucket = byClass[cls];
    if (!bucket || bucket.length === 0) return [];
    return [[...bucket].sort(compare)];
  });
}

/**
 * Round-robin across the problem classes, skipping a node already taken through
 * another class, so every class present gets its first node before any gets a
 * second.
 */
function takeProblems(
  buckets: EntityMapNode[][],
  budget: number
): EntityMapNode[] {
  const taken: EntityMapNode[] = [];
  const seen = new Set<string>();
  const cursors = buckets.map(() => 0);
  for (let progressed = true; progressed && taken.length < budget; ) {
    progressed = false;
    for (const [i, bucket] of buckets.entries()) {
      if (taken.length >= budget) break;
      let node = bucket[cursors[i]!];
      while (node !== undefined && seen.has(node.key))
        node = bucket[++cursors[i]!];
      if (node === undefined) continue;
      cursors[i]! += 1;
      seen.add(node.key);
      taken.push(node);
      progressed = true;
    }
  }
  return taken;
}

/**
 * The edges between surviving nodes; a dangling edge keeps regardless of its
 * target. `rank` is each surviving node's position in the sample, most
 * important first. Over `maxEdges`, the edges kept are the best ranked, not the
 * map's alphabetical prefix (#405): an edge ranks by its less important end, so
 * edges between high-reach nodes come first, and a dangling edge by its source
 * alone, so a dangling reference ranks with the problem node that makes it.
 * Ties keep map order, and the kept edges come back in map order.
 */
function edgesFor(
  edges: EntityMapEdge[],
  rank: ReadonlyMap<string, number>,
  limits: EntityMapLimits
): EntityMapEdge[] {
  // Each surviving edge with its score, in one pass: the rank of its less
  // important end, or of its source alone when it dangles.
  const candidates: Array<{ edge: EntityMapEdge; score: number }> = [];
  for (const edge of edges) {
    const source = rank.get(edge.source);
    if (source === undefined) continue;
    if (edge.dangling) {
      candidates.push({ edge, score: source });
      continue;
    }
    const target = rank.get(edge.target);
    if (target !== undefined)
      candidates.push({ edge, score: Math.max(source, target) });
  }
  if (candidates.length <= limits.maxEdges)
    return candidates.map(({ edge }) => edge);
  const kept = new Set(
    candidates
      .map(({ score }, index) => ({ index, score }))
      .sort((a, b) => a.score - b.score || a.index - b.index)
      .slice(0, Math.max(0, limits.maxEdges))
      .map(({ index }) => index)
  );
  return candidates
    .filter((_, index) => kept.has(index))
    .map(({ edge }) => edge);
}

/**
 * Cap an entity map for a copy that travels.
 *
 * The surviving nodes are a SAMPLE of the map, not its head. Four tiers, in
 * order:
 *
 *   0. problem nodes — entities carrying a finding the `schema/entity-*` rules
 *      report: every class `entityProblemNodes` names: conflicts, dangling
 *      references, a missing or unstable `@id`, split identity, orphans, a
 *      missing `sameAs`, a stray publisher, anonymous authors, a per-page
 *      LocalBusiness. At least one per class present, up to
 *      `maxProblemShare` of the budget, so a finding is never published without
 *      its evidence and a pathological site cannot spend the map on one class.
 *   1. shared subjects — entities declared on more than one page. The
 *      Organization, the WebSite, the Brand every product points at: the things
 *      the map exists to show, ranked by occurrences then by degree.
 *   2. one-off subjects — everything else that is not page-local, stratified by
 *      type so a 5,000-product catalogue cannot crowd out its own Offers,
 *      ranked inside a type by degree, since a connected node explains more of
 *      the graph than an isolated one.
 *   3. page-local entities — the per-page BreadcrumbList and WebPage a graph
 *      hides by default. Capped at `maxPageLocalShare` of the budget, because
 *      there is one of them per page and they say nothing about the site.
 *
 * Edges follow the nodes they connect; a dangling edge is kept regardless of
 * its target, because the missing target IS the finding. Past `maxEdges`, the
 * edges kept are ranked by where their endpoints sit in the sample above (see
 * `edgesFor`), not cut at the map's alphabetical order. `pages` is reduced to a
 * compact `url` plus `declares` index when the limits give it a byte budget
 * (publish), and dropped otherwise (viewer). See `projectPageIndex`.
 *
 * `summary` is NOT recomputed. It describes the site, not this projection, so a
 * clipped map still reports the true node and edge counts. What was dropped is
 * stated in `truncated` rather than left to be inferred by comparing `summary`
 * against two array lengths — an inference every consumer would otherwise have
 * to make independently, and one a renderer that forgets silently turns into
 * "this site has 2,000 entities".
 */
export function projectEntityMap(
  map: EntityMap,
  limits: EntityMapLimits,
  reason: EntityMapTruncation["reason"]
): EntityMap {
  const degrees = degreesByKey(map.edges);
  const groups: NodeGroups | null = limits.summarize
    ? groupNodes(map, limits.summarize.minGroupSize)
    : null;
  const degree = (node: EntityMapNode): number => degrees.get(node.key) ?? 0;
  const byReach: NodeCompare = (a, b) =>
    b.occurrences - a.occurrences ||
    degree(b) - degree(a) ||
    compareKeys(a.key, b.key);
  const byDegree: NodeCompare = (a, b) =>
    degree(b) - degree(a) ||
    b.occurrences - a.occurrences ||
    compareKeys(a.key, b.key);

  // Summarize first (#407): a grouped node outside its group's exemplars leaves
  // the sampling pools, so the budget goes to distinct shapes. Problem nodes
  // are read from the full map below and so stay eligible whatever their group.
  const exemplarKeys = new Set<string>();
  if (groups && limits.summarize) {
    for (const members of groups.members.values()) {
      for (const node of [...members]
        .sort(byReach)
        .slice(0, limits.summarize.exemplars)) {
        exemplarKeys.add(node.key);
      }
    }
  }
  const sampled =
    groups && groups.members.size > 0
      ? map.nodes.filter((node) => {
          const signature = groups.signatureOf.get(node.key);
          return (
            !(signature && groups.members.has(signature)) ||
            exemplarKeys.has(node.key)
          );
        })
      : map.nodes;

  const shared: EntityMapNode[] = [];
  const oneOff: EntityMapNode[] = [];
  const pageLocal: EntityMapNode[] = [];
  for (const node of sampled) {
    if (node.pageLocal) pageLocal.push(node);
    else if (node.occurrences > 1) shared.push(node);
    else oneOff.push(node);
  }

  // Ranked once; only the budget moves between attempts.
  const problemPool = problemBuckets(map, byReach);
  const problemCount = new Set(problemPool.flat().map((node) => node.key)).size;
  const sharedBuckets = bucketsByType(shared, byReach);
  const oneOffBuckets = bucketsByType(oneOff, byDegree);
  const pageLocalBuckets = bucketsByType(pageLocal, byReach);
  const pageLocalShare =
    limits.maxPageLocalShare ?? ENTITY_MAP_DEFAULT_PAGE_LOCAL_SHARE;
  const problemShare =
    limits.maxProblemShare ?? ENTITY_MAP_DEFAULT_PROBLEM_SHARE;

  const without = (
    buckets: EntityMapNode[][],
    keys: Set<string>
  ): EntityMapNode[][] =>
    keys.size === 0
      ? buckets
      : buckets.map((bucket) => bucket.filter((node) => !keys.has(node.key)));

  const select = (budget: number): EntityMapNode[] => {
    // Reserved first: at least one node per class present, never more than the
    // share, and never more than the pools hold. Still inside `budget`, so the
    // byte shrink below applies to these nodes like any other.
    // The class count is a floor that can exceed the share on a tiny budget (after
    // heavy byte shrinking): "at least one per class while the budget allows" wins
    // over the ceiling, and `budget` still caps it. A node in several classes
    // spends one slot, so it may use up one class's first pick; that is intended.
    const problemBudget = Math.min(
      problemCount,
      budget,
      Math.max(Math.floor(budget * problemShare), problemPool.length)
    );
    const problems = takeProblems(problemPool, problemBudget);
    const taken = new Set(problems.map((node) => node.key));
    const room = budget - problems.length;

    // Reserved, not merely capped: the page-local slice is set aside first so
    // tier 3 still gets its share, and held to what the pool actually holds so
    // a site with none of them spends the whole budget on subjects.
    const localPool = without(pageLocalBuckets, taken);
    const localAvailable = localPool.reduce(
      (n, bucket) => n + bucket.length,
      0
    );
    const localBudget = Math.min(
      localAvailable,
      Math.floor(budget * pageLocalShare),
      room
    );
    const subjects = takeStratified(
      without(sharedBuckets, taken),
      room - localBudget
    );
    const rest = takeStratified(
      without(oneOffBuckets, taken),
      room - localBudget - subjects.length
    );
    // Whatever tiers 1 and 2 could not fill falls back here rather than going
    // unspent, so a page-local-heavy map still publishes a full budget.
    const locals = takeStratified(
      localPool,
      room - subjects.length - rest.length
    );
    return [...problems, ...subjects, ...rest, ...locals];
  };

  let budget = Math.min(sampled.length, limits.maxNodes);
  let result = project(select(budget), map, limits, reason, groups);
  // The graph is sized against `maxBytes` minus the index's reserved floor
  // (`pageIndexBudget`), so a large crawl never pays for its index by losing
  // nodes (#2117). Once the graph is sized, the index gets whatever remains
  // (up to `maxPageIndexBytes`), so a small graph does not starve it (#2433).
  const graphLimit = limits.maxBytes - (pageIndexBudget(limits) ?? 0);
  const graphSize = (r: EntityMap): number =>
    JSON.stringify(r).length -
    (r.pages.length === 0 ? 0 : JSON.stringify(r.pages).length - 2);
  let size = graphSize(result);

  // Only now does byte size enter, and only when the clamps were not enough.
  // Scaled to the overshoot rather than halved: halving cost a 5,000-page map
  // half its budget (750 to 375 nodes) to shed 4% of its bytes. Shrinking the
  // budget shrinks every tier and every type bucket with it, so the mix of the
  // sample survives the shrink; only its resolution drops. `budget - 1` bounds
  // the loop when the fixed overhead alone is over the limit.
  while (budget > 0 && size > graphLimit) {
    const scaled = Math.floor((budget * graphLimit) / size);
    budget = Math.max(0, Math.min(budget - 1, scaled));
    result = project(select(budget), map, limits, reason, groups);
    size = graphSize(result);
  }
  const floor = pageIndexBudget(limits);
  if (floor !== undefined && limits.maxPageIndexBytes !== undefined) {
    const remaining = Math.min(
      limits.maxPageIndexBytes,
      limits.maxBytes - size
    );
    if (remaining > floor)
      result = project(select(budget), map, limits, reason, groups, remaining);
  }
  return result;
}

/**
 * The share of `maxBytes` reserved for the page index while the graph is sized,
 * so a tighter cap (the publish capper's 131,072) is not eaten by a fixed
 * 128,000 index (#2433). A floor, not a ceiling: once the graph is sized the
 * index takes whatever remains, up to `maxPageIndexBytes`. The share equals the
 * default limits' ratio (128,000 of 640,000).
 */
const PAGE_INDEX_MAX_SHARE = 0.2;

function pageIndexBudget(limits: EntityMapLimits): number | undefined {
  if (limits.maxPageIndexBytes === undefined) return undefined;
  return Math.min(
    limits.maxPageIndexBytes,
    Math.floor(limits.maxBytes * PAGE_INDEX_MAX_SHARE)
  );
}

/** The publish body. The smallest copy: stored, not read. */
export function slimEntityMapForPublish(map: EntityMap): EntityMap {
  return projectEntityMap(map, ENTITY_MAP_PUBLISH_LIMITS, "publish");
}

/**
 * The copy inlined into an HTML page for the entities viewer.
 *
 * Looser per-node caps than the publish body, because this one is read on the
 * page, and a hard bound on the whole payload, because the browser parses all
 * of it before the graph appears.
 */
export function slimEntityMapForViewer(map: EntityMap): EntityMap {
  return projectEntityMap(map, ENTITY_MAP_VIEWER_LIMITS, "viewer");
}

function project(
  selected: EntityMapNode[],
  map: EntityMap,
  limits: EntityMapLimits,
  reason: EntityMapTruncation["reason"],
  groups: NodeGroups | null = null,
  indexBudget: number | undefined = pageIndexBudget(limits)
): EntityMap {
  // Sample order, before the nodes are sorted for output: it ranks the edges.
  const rank = new Map(selected.map((node, index) => [node.key, index]));
  const kept = selected
    .map((node) => clampNode(node, limits))
    .sort((a, b) => compareKeys(a.key, b.key));
  const edges = edgesFor(map.edges, rank, limits).map((edge) =>
    clampEdge(edge, limits)
  );
  const index = projectPageIndex(map, selected, limits, indexBudget);
  return {
    ...map,
    site: clampString(map.site, limits),
    nodes: kept,
    edges,
    pages: index.pages,
    truncated: {
      reason,
      nodes: Math.max(0, map.nodes.length - kept.length),
      edges: Math.max(0, map.edges.length - edges.length),
      pages: map.pages.length - index.pages.length,
      ...(index.truncated ? { pagesTruncated: true } : {}),
    },
    ...(groups && groups.members.size > 0
      ? { groups: buildGroups(map, groups, selected) }
      : {}),
  };
}

/**
 * The compact per-page index (#2117): `url` and `declares` keys only, for the
 * keys of nodes that survived, inside `maxPageIndexBytes`.
 *
 * Page records are kept even when they declare nothing: the set of recrawled
 * pages is half of the proof. Over budget, the lowest-occurrence keys go first
 * (a shared Organization is worth more than a one-off), found by binary search
 * on how many to drop because size only shrinks as keys are dropped. Only if the
 * URLs alone are over budget are trailing page records dropped. Either loss sets
 * `truncated`, so a reader never mistakes a clipped index for a complete one.
 */
function projectPageIndex(
  map: EntityMap,
  kept: EntityMapNode[],
  limits: EntityMapLimits,
  budget: number | undefined
): { pages: EntityMapPage[]; truncated: boolean } {
  if (budget === undefined || map.pages.length === 0)
    return { pages: [], truncated: false };

  // Fewest occurrences first; the key breaks ties so the cut is deterministic.
  const keyRank = [...kept]
    .sort((a, b) => a.occurrences - b.occurrences || compareKeys(b.key, a.key))
    .map((node) => node.key);
  const rankOf = new Map(keyRank.map((key, index) => [key, index]));
  const sizeOf = (page: EntityMapPage): number =>
    JSON.stringify(page).length + 1;
  const build = (dropped: number): EntityMapPage[] =>
    map.pages.map((page) => ({
      url: clampString(page.url, limits),
      declares: page.declares
        .filter((key) => (rankOf.get(key) ?? -1) >= dropped)
        .map((key) => clampString(key, limits)),
    }));
  const total = (pages: EntityMapPage[]): number =>
    pages.reduce((sum, page) => sum + sizeOf(page), 2);

  const complete = build(0);
  // Keys of nodes that were not kept never made it into the index, which is not
  // a clip of the index: the node is gone from the document too.
  if (total(complete) <= budget) return { pages: complete, truncated: false };

  let low = 0;
  let high = keyRank.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (total(build(mid)) <= budget) high = mid;
    else low = mid + 1;
  }
  let pages = build(low);
  if (total(pages) > budget) {
    let used = 2;
    pages = pages.filter((page) => {
      used += sizeOf(page);
      return used <= budget;
    });
  }
  return { pages, truncated: true };
}
