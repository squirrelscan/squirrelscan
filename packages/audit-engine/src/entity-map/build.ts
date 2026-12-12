// Entity-map builder (#2061) — collapses the JSON-LD of every crawled page into
// one site-wide graph of entities and the references between them.
//
// Pure and streaming-friendly: the caller hands it `{ url, raw }` per page and
// gets the finished document back. Nothing here touches the network, the DOM or
// the filesystem.
//
// EVERY value read here comes from an audited page and is attacker controlled —
// type names, `@id`s, property values. Two consequences run through the file:
// keyed lookups use `Map`, never a plain object, so a type literally named
// `__proto__` cannot reach an inherited setter; and nothing is ever rendered,
// only stored (see ./html for the escaping side).

import {
  ENTITY_IDENTITY_GUARD_PROPERTY,
  ENTITY_IDENTITY_PREDICATES,
  ENTITY_LEGAL_IDENTIFIER_KEYS,
  ENTITY_MAP_CONFLICT_PAGES_CAP,
  ENTITY_MAP_DESCRIPTION_MAX,
  ENTITY_MAP_FORMAT,
  ENTITY_MAP_PAGES_CAP,
  ENTITY_MAP_PREDICATES,
  ENTITY_MAP_PROPERTY_KEYS,
  ENTITY_MAP_VERSION,
  isPageLocalEntity,
  type EntityMap,
  type EntityMapConflict,
  type EntityMapEdge,
  type EntityMapNode,
  type EntityMapPage,
  type EntityMapProperties,
} from "@squirrelscan/core-contracts/entity-map";
import { flattenJsonLdNodes } from "@squirrelscan/utils/schema-rich-results";

/** One crawled page's JSON-LD, as the builder wants it. */
export interface EntityMapPageInput {
  /** Absolute page URL — the base every relative `@id` resolves against. */
  url: string;
  /** Raw `<script type="application/ld+json">` payload (`parsed.schemas.raw`). */
  raw: string | null;
  /** `<html lang>` of the page, when known (#2460). */
  htmlLang?: string;
}

export interface BuildEntityMapOptions {
  /** Overrides `new Date().toISOString()`. Tests pin it to diff two builds. */
  generatedAt?: string;
}

const PREDICATES: ReadonlySet<string> = new Set<string>(ENTITY_MAP_PREDICATES);

/**
 * Distinct values kept per conflicting property. A site that emits a unique
 * logo URL per page would otherwise accumulate one entry per page.
 */
const MAX_CONFLICT_VALUES = 50;

/**
 * The pseudo-property under which a node's per-page `@type` sets are compared.
 *
 * `@type` is not one of `ENTITY_MAP_PROPERTY_KEYS` and is not a property of the
 * entity in the same sense, but a conflict's `property` is a free string and a
 * disagreement about type is exactly the same shape of finding, so it rides the
 * same channel rather than growing the document a second one.
 */
const TYPE_CONFLICT_PROPERTY = "@type";

/** Longest raw legal identifier kept for display in a conflict entry. */
const LEGAL_IDENTIFIER_DISPLAY_MAX = 200;

/** Guard against a page declaring a pathologically deep nested object. */
const MAX_NESTING_DEPTH = 12;

// ── Value coercion ─────────────────────────────────────────────────

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** JSON-LD lets any property be a single value or an array of them. */
function toArray(value: unknown): unknown[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

/**
 * A displayable string for a JSON-LD value: the string itself, a number or
 * boolean, an `{"@value": …}` wrapper, or the `url`/`contentUrl`/`name` of an
 * object. Returns null when there is nothing worth showing.
 */
function toDisplayString(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === "number" || typeof value === "boolean")
    return String(value);
  if (isObject(value)) {
    const wrapped = value["@value"];
    if (typeof wrapped === "string" || typeof wrapped === "number") {
      return toDisplayString(wrapped);
    }
    for (const key of ["url", "contentUrl", "@id", "name"]) {
      const nested = value[key];
      if (typeof nested === "string" && nested.trim().length > 0)
        return nested.trim();
    }
  }
  return null;
}

/** Flatten a `PostalAddress` (or a plain string address) to one line. */
function toAddressString(value: unknown): string | null {
  if (!isObject(value)) return toDisplayString(value);
  const parts: string[] = [];
  for (const key of [
    "streetAddress",
    "addressLocality",
    "addressRegion",
    "postalCode",
    "addressCountry",
  ]) {
    const part = toDisplayString(value[key]);
    if (part) parts.push(part);
  }
  if (parts.length === 0) return toDisplayString(value);
  return parts.join(", ");
}

function toStringList(value: unknown): string[] {
  const out: string[] = [];
  for (const entry of toArray(value)) {
    const text = toDisplayString(entry);
    if (text) out.push(text);
  }
  return out;
}

// ── Identity ───────────────────────────────────────────────────────

/**
 * Resolve an `@id` (often a bare `#organization` fragment) against the page
 * that declared it. A fragment-only `@id` is genuinely page-scoped, so two
 * pages declaring `#organization` produce two nodes — which is the finding, not
 * a bug.
 */
function resolveId(rawId: string, pageUrl: string): string {
  const trimmed = rawId.trim();
  if (!trimmed) return trimmed;
  try {
    return new URL(trimmed, pageUrl).href;
  } catch {
    return trimmed;
  }
}

function normalizeText(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * Drop trailing slashes with a backward scan.
 *
 * `/\/+$/` backtracks quadratically on a site-controlled path that is a long
 * run of slashes, and every path here comes from an audited page.
 */
function trimTrailingSlashes(path: string): string {
  let end = path.length;
  while (end > 1 && path.charCodeAt(end - 1) === 47) end -= 1;
  return path.slice(0, end);
}

function normalizeUrlish(value: string, pageUrl: string): string {
  try {
    const url = new URL(value.trim(), pageUrl);
    const path =
      url.pathname.length > 1
        ? trimTrailingSlashes(url.pathname)
        : url.pathname;
    return `${url.protocol}//${url.host.toLowerCase()}${path}${url.search}`;
  } catch {
    return normalizeText(value);
  }
}

function idKey(resolvedId: string): string {
  return `id:${resolvedId}`;
}

/**
 * A JSON-LD blank-node identifier. Document-scoped by the spec, so it names a
 * DIFFERENT entity on every page.
 *
 * Resolving one as an ordinary relative URL turns `_:b0` into
 * `https://site/page/_:b0`, which then merges every page's first blank node
 * into one entity and reports it as a stable `@id`. Both are wrong.
 */
function isBlankNodeId(rawId: string): boolean {
  return rawId.trim().startsWith("_:");
}

/** Page-scoped key for a blank node, so two pages never collapse into one. */
function blankKey(rawId: string, pageUrl: string): string {
  return `blank:${pageUrl}:${rawId.trim()}`;
}

/** `@type` as a deduped string list. Non-string entries are dropped. */
function readTypes(node: JsonObject): string[] {
  const seen = new Set<string>();
  const types: string[] = [];
  for (const entry of toArray(node["@type"])) {
    if (typeof entry !== "string") continue;
    const trimmed = entry.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    types.push(trimmed);
  }
  return types;
}

/** The nine consistency properties, normalised. */
function readProperties(
  node: JsonObject,
  pageUrl: string
): EntityMapProperties {
  const properties: EntityMapProperties = {};

  const name = toDisplayString(node.name) ?? toDisplayString(node.headline);
  if (name) properties.name = name;

  const url = toDisplayString(node.url);
  if (url) properties.url = resolveId(url, pageUrl);

  const logo = toStringList(node.logo)[0];
  if (logo) properties.logo = resolveId(logo, pageUrl);

  const image = toStringList(node.image).map((entry) =>
    resolveId(entry, pageUrl)
  );
  if (image.length > 0) properties.image = image;

  // `sameAs` is a set, not a sequence: sort it so two pages listing the same
  // profiles in a different order are not reported as a conflict.
  const sameAs = toStringList(node.sameAs)
    .map((entry) => resolveId(entry, pageUrl))
    .sort(compareStrings);
  if (sameAs.length > 0) properties.sameAs = [...new Set(sameAs)];

  const telephone = toDisplayString(node.telephone);
  if (telephone) properties.telephone = telephone;

  const email = toDisplayString(node.email);
  if (email) properties.email = email;

  const address = toAddressString(node.address);
  if (address) properties.address = address;

  const description = toDisplayString(node.description);
  if (description) {
    properties.description =
      description.length > ENTITY_MAP_DESCRIPTION_MAX
        ? `${description.slice(0, ENTITY_MAP_DESCRIPTION_MAX - 1)}…`
        : description;
  }

  return properties;
}

/** The string written into a conflict entry for one property value. */
function propertyValueText(
  properties: EntityMapProperties,
  key: string
): string | null {
  const value = (properties as Record<string, unknown>)[key];
  if (value === undefined) return null;
  if (Array.isArray(value)) return value.length > 0 ? value.join(", ") : null;
  return typeof value === "string" ? value : null;
}

// ── Accumulators ───────────────────────────────────────────────────

/**
 * Where a value was first seen. Ordered by page URL then by position within the
 * page, so "first" is a property of the SITE and not of crawl order — which is
 * what lets pages stream in any order and still produce a byte-identical map.
 */
interface Origin {
  page: string;
  index: number;
}

function originBefore(a: Origin, b: Origin): boolean {
  return a.page < b.page || (a.page === b.page && a.index < b.index);
}

interface NodeAccumulator {
  key: string;
  id: string | null;
  /** Union of `@type` across occurrences, each with where it was first seen. */
  typeOrigin: Map<string, Origin>;
  /** Canonical value per property, with the origin that won it. */
  properties: EntityMapProperties;
  propertyOrigin: Map<string, Origin>;
  occurrences: number;
  pages: Set<string>;
  /** property -> value text -> pages carrying it. */
  values: Map<string, Map<string, Set<string>>>;
  danglingRefs: number;
  /** `<legal identifier>\0<compared text>` -> the page's own spelling shown in the conflict entry. */
  shown: Map<string, string>;
}

type EdgeKind = "node" | "idref" | "soft";

interface EdgeCandidate {
  source: string;
  predicate: string;
  target: string;
  kind: EdgeKind;
  page: string;
}

interface EdgeAccumulator {
  source: string;
  predicate: string;
  target: string;
  kind: EdgeKind;
  occurrences: number;
  pages: Set<string>;
}

interface PageAccumulator {
  url: string;
  declares: Set<string>;
  references: Set<string>;
  entityCount: number;
}

/** Primary language subtag of an `<html lang>` (`en` in `en-GB`), or null when absent or junk. */
function primaryLanguage(htmlLang: string | undefined): string | null {
  const primary = htmlLang?.trim().toLowerCase().split(/[-_]/)[0];
  return primary && /^[a-z]{2,8}$/.test(primary) ? primary : null;
}

/**
 * Properties compared only between pages of one language (#2460): the same word names two
 * different pages in two languages, and each page's own url, description and language differ by
 * design.
 */
const LANGUAGE_SCOPED_PROPERTIES: ReadonlySet<string> = new Set([
  "url",
  "name",
  "description",
  "inLanguage",
]);

/**
 * Whether `value` disagrees with another value on a page of the same language. A page whose
 * language is unknown is compared with every language, so a missing `lang` never hides a conflict.
 */
function inSameLanguageDisagreement(
  values: Map<string, Set<string>>,
  value: string,
  pageLanguages: ReadonlyMap<string, string>
): boolean {
  const languagesOf = (pages: Iterable<string>): Set<string | null> =>
    new Set([...pages].map((page) => pageLanguages.get(page) ?? null));
  const mine = languagesOf(values.get(value) ?? []);
  for (const [other, pages] of values) {
    if (other === value) continue;
    const theirs = languagesOf(pages);
    if (mine.has(null) || theirs.has(null)) return true;
    for (const language of mine) if (theirs.has(language)) return true;
  }
  return false;
}

// ── Builder ────────────────────────────────────────────────────────

/**
 * Accumulates one audit's entity map as pages arrive.
 *
 * Nothing but the accumulators stays resident: each page's raw JSON-LD is
 * parsed, folded in, and dropped. Pages may arrive in ANY order — every
 * "first occurrence" is decided by page URL rather than by arrival, so two runs
 * over an unchanged site still produce identical output apart from
 * `generatedAt`.
 */
export interface EntityMapBuilder {
  /** Fold one page in. A repeated URL after the first is ignored. */
  addPage(url: string, raw: string | null, htmlLang?: string): void;
  /** Assemble the document. The builder is not reusable afterwards. */
  finish(siteUrl: string, options?: BuildEntityMapOptions): EntityMap;
}

export function createEntityMapBuilder(): EntityMapBuilder {
  const nodes = new Map<string, NodeAccumulator>();
  const pageAccumulators = new Map<string, PageAccumulator>();
  const candidates: EdgeCandidate[] = [];
  const pageLanguages = new Map<string, string>();

  return {
    addPage(url: string, raw: string | null, htmlLang?: string): void {
      const language = primaryLanguage(htmlLang);
      if (language && !pageLanguages.has(url)) pageLanguages.set(url, language);
      // A redirect chain can land two crawl records on one final URL. The page
      // is counted once; a repeat is ignored UNLESS the first carried no
      // JSON-LD and this one does, because otherwise the order two records
      // happened to arrive in would decide whether the site's markup is seen.
      let pageAccumulator = pageAccumulators.get(url);
      if (pageAccumulator) {
        if (!raw || pageAccumulator.entityCount > 0) return;
      } else {
        pageAccumulator = {
          url,
          declares: new Set(),
          references: new Set(),
          entityCount: 0,
        };
        pageAccumulators.set(url, pageAccumulator);
      }
      if (!raw) return;

      // `flattenJsonLdNodes` handles multi-block raw, top-level arrays and
      // `@graph` (the Yoast/Rank Math shape). It does NOT descend into ordinary
      // properties — the nested walk below does that.
      const roots = flattenJsonLdNodes(raw);
      const counter = { index: 0 };
      for (const root of roots) {
        if (readTypes(root).length === 0) continue;
        registerNode(root, url, pageAccumulator, nodes, candidates, counter, 0);
      }
    },

    finish(siteUrl: string, options: BuildEntityMapOptions = {}): EntityMap {
      return assemble(
        nodes,
        pageAccumulators,
        candidates,
        siteUrl,
        options,
        pageLanguages
      );
    },
  };
}

/**
 * Build the entity map from a list of pages.
 *
 * A convenience wrapper over {@link createEntityMapBuilder} for callers that
 * already hold every page — tests, and `squirrel analyze`, which reads a
 * finished crawl. The audit path streams instead and never materializes this
 * list.
 */
export function buildEntityMap(
  pages: EntityMapPageInput[],
  siteUrl: string,
  options: BuildEntityMapOptions = {}
): EntityMap {
  const builder = createEntityMapBuilder();
  for (const page of pages) builder.addPage(page.url, page.raw, page.htmlLang);
  return builder.finish(siteUrl, options);
}

/**
 * Record one JSON-LD object as a node occurrence and queue its outgoing edges.
 * Returns the node key.
 */
function registerNode(
  raw: JsonObject,
  pageUrl: string,
  page: PageAccumulator,
  nodes: Map<string, NodeAccumulator>,
  candidates: EdgeCandidate[],
  counter: { index: number },
  depth: number
): string | null {
  const types = readTypes(raw);
  if (types.length === 0) return null;

  const properties = readProperties(raw, pageUrl);
  const rawId = typeof raw["@id"] === "string" ? raw["@id"] : null;
  // A blank node carries an identifier but NOT a stable one: `id` stays null so
  // it never counts toward the stable-`@id` share, and the key is page-scoped so
  // two pages' `_:b0` stay two entities.
  const blank = rawId !== null && isBlankNodeId(rawId);
  const resolvedId = rawId && !blank ? resolveId(rawId, pageUrl) : null;
  const key = blank
    ? blankKey(rawId, pageUrl)
    : resolvedId
      ? idKey(resolvedId)
      : syntheticKey(types, properties, pageUrl, counter.index);

  counter.index += 1;
  page.entityCount += 1;
  page.declares.add(key);

  let accumulator = nodes.get(key);
  if (!accumulator) {
    accumulator = {
      key,
      id: resolvedId,
      typeOrigin: new Map(),
      properties: {},
      propertyOrigin: new Map(),
      occurrences: 0,
      pages: new Set(),
      values: new Map(),
      danglingRefs: 0,
      shown: new Map(),
    };
    nodes.set(key, accumulator);
  }
  const origin: Origin = { page: pageUrl, index: counter.index - 1 };
  accumulator.occurrences += 1;
  accumulator.pages.add(pageUrl);
  for (const type of types) {
    const seen = accumulator.typeOrigin.get(type);
    if (!seen || originBefore(origin, seen))
      accumulator.typeOrigin.set(type, origin);
  }
  // The node's `types` is the UNION across occurrences, which is what a
  // consumer wants and which also erases the fact that two pages disagreed.
  // Record each page's own sorted set so the drift survives the merge (#2093);
  // it is reported as a `@type` conflict, which `property: string` already
  // allows, so this is additive to a v1 document rather than a shape change.
  recordTypeSet(accumulator, types, origin);
  mergeProperties(accumulator, properties, origin);
  recordLegalIdentifiers(accumulator, raw, origin);
  recordIdentitySignature(accumulator, raw, origin, counter.index);

  if (depth < MAX_NESTING_DEPTH) {
    collectEdges(raw, key, pageUrl, page, nodes, candidates, counter, depth);
  }
  return key;
}

/**
 * Remember this occurrence's own `@type` set, keyed the same way a property
 * conflict is.
 *
 * Sorted and deduped before joining, so `["Organization","LocalBusiness"]` and
 * `["LocalBusiness","Organization"]` are the same set rather than two values —
 * schema.org puts no meaning on `@type` order and neither should a finding. A
 * node with no `@type` at all records nothing: absence is not disagreement.
 */
function recordTypeSet(
  accumulator: NodeAccumulator,
  types: string[],
  origin: Origin
): void {
  if (types.length === 0) return;
  // JSON.stringify of the sorted set, not a delimiter join: `@type` is a
  // site-controlled string, so `["A, B"]` and `["A","B"]` would otherwise
  // produce the same text and a real disagreement would go unrecorded.
  const text = JSON.stringify([...new Set(types)].sort(compareStrings));
  let values = accumulator.values.get(TYPE_CONFLICT_PROPERTY);
  if (!values) {
    values = new Map();
    accumulator.values.set(TYPE_CONFLICT_PROPERTY, values);
  }
  recordValue(values, text, origin.page);
}

/**
 * Remember this occurrence's legal identifiers for conflict detection. Two values are one when they
 * agree without case, spaces, dots or hyphens (`DE 123.456` is `de123456`; a legal name: without case
 * or runs of spaces), and a multi-valued identifier is compared as a sorted set. The comparison key
 * is that normalised text; the conflict entry shows the page's own value (trimmed, bounded), the
 * lowest-sorting one when several spellings share a key, so the output does not depend on arrival
 * order. A legal name in two languages is two values: that is intentionally a conflict.
 */
function recordLegalIdentifiers(
  accumulator: NodeAccumulator,
  raw: JsonObject,
  origin: Origin
): void {
  for (const key of ENTITY_LEGAL_IDENTIFIER_KEYS) {
    const pairs = toStringList(raw[key]).map((entry) => ({
      shown: entry.slice(0, LEGAL_IDENTIFIER_DISPLAY_MAX),
      compared:
        key === "legalName"
          ? normalizeText(entry)
          : entry.toLowerCase().replace(/[\s.-]+/g, ""),
    }));
    const byCompared = new Map<string, string>();
    for (const pair of pairs) {
      if (pair.compared === "") continue;
      const seen = byCompared.get(pair.compared);
      if (seen === undefined || compareStrings(pair.shown, seen) < 0) {
        byCompared.set(pair.compared, pair.shown);
      }
    }
    if (byCompared.size === 0) continue;
    const compared = [...byCompared.keys()].sort(compareStrings);
    const text = compared.join(", ");
    const shown = compared.map((entry) => byCompared.get(entry)!).join(", ");
    let values = accumulator.values.get(key);
    if (!values) {
      values = new Map();
      accumulator.values.set(key, values);
    }
    recordValue(values, text, origin.page);
    // `recordValue` may have dropped this value or evicted another: keep a spelling only for the
    // values it still holds, so the map stays as small as the conflict values themselves.
    if (values.has(text)) {
      const slot = `${key}\u0000${text}`;
      const kept = accumulator.shown.get(slot);
      if (kept === undefined || compareStrings(shown, kept) < 0)
        accumulator.shown.set(slot, shown);
    }
    if (values.size >= MAX_CONFLICT_VALUES) {
      const prefix = `${key}\u0000`;
      for (const slot of accumulator.shown.keys()) {
        if (slot.startsWith(prefix) && !values.has(slot.slice(prefix.length))) {
          accumulator.shown.delete(slot);
        }
      }
    }
  }
}

/** 32-bit FNV-1a, so a long token stays distinguishable once shortened. */
function fnv1a(text: string): string {
  let hash = -2128831035; // 0x811c9dc5 as a signed 32-bit integer
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash.toString(16);
}

/** Longest identity signature kept; a longer one is cut and ends with the hash of the whole text. */
const SIGNATURE_MAX = 500;

/** A token of an identity signature, shortened with a hash when long so the text stays bounded. */
function signatureToken(token: string): string {
  return token.length <= 120 ? token : `${token.slice(0, 100)}#${fnv1a(token)}`;
}

/**
 * What one identity predicate points at, written so two pages agree exactly when they say the same
 * thing: a reference by its resolved `@id`, a nested object by the key the builder would give it
 * (an object with no name, url or sameAs is unique to its page, so it never agrees), a bare string
 * by its normalised text.
 */
function identityTarget(
  entry: unknown,
  pageUrl: string,
  index: number
): string | null {
  if (typeof entry === "string") {
    const text = normalizeText(entry);
    return text === "" ? null : `text:${signatureToken(text)}`;
  }
  if (!isObject(entry)) return null;
  const rawId = typeof entry["@id"] === "string" ? entry["@id"] : null;
  if (rawId && !isBlankNodeId(rawId))
    return `id:${signatureToken(resolveId(rawId, pageUrl))}`;
  return signatureToken(
    syntheticKey(
      readTypes(entry),
      readProperties(entry, pageUrl),
      pageUrl,
      index
    )
  );
}

/**
 * The occurrence's identity references as one text: every predicate in `ENTITY_IDENTITY_PREDICATES`
 * with its sorted targets, or `(none)`. Bare strings count, which the edge list never sees, and a
 * predicate present on some pages only makes two texts. See `ENTITY_IDENTITY_GUARD_PROPERTY`.
 */
function identitySignature(
  raw: JsonObject,
  pageUrl: string,
  index: number
): string {
  const parts: string[] = [];
  for (const predicate of ENTITY_IDENTITY_PREDICATES) {
    const targets = new Set<string>();
    for (const entry of toArray(raw[predicate])) {
      const target = identityTarget(entry, pageUrl, index);
      if (target) targets.add(target);
    }
    if (targets.size > 0)
      parts.push(
        `${predicate}=${[...targets].sort(compareStrings).join(", ")}`
      );
  }
  if (parts.length === 0) return "(none)";
  const text = parts.join("; ");
  // Bounded as a whole as well as per token: a long member list must not make one huge signature.
  return text.length <= SIGNATURE_MAX
    ? text
    : `${text.slice(0, SIGNATURE_MAX - 20)}#${fnv1a(text)}`;
}

function recordIdentitySignature(
  accumulator: NodeAccumulator,
  raw: JsonObject,
  origin: Origin,
  index: number
): void {
  let values = accumulator.values.get(ENTITY_IDENTITY_GUARD_PROPERTY);
  if (!values) {
    values = new Map();
    accumulator.values.set(ENTITY_IDENTITY_GUARD_PROPERTY, values);
  }
  recordValue(values, identitySignature(raw, origin.page, index), origin.page);
}

/**
 * Record one distinct value of a conflicting property, bounded and
 * order-independent.
 *
 * The bound has to be at insert: a hostile or merely broken site can declare
 * thousands of distinct values for one property, and collecting them all to
 * cap later is unbounded memory. But a plain "stop at N" keeps whichever N
 * arrived first, and pages arrive in whatever order the crawl finished them,
 * so two runs over an unchanged site could keep different values.
 *
 * Keeping the N lowest-sorted values instead is both bounded and decided by
 * the values themselves. Which N survive is then a property of the site rather
 * than of the crawl, which is the same guarantee every other part of this
 * builder makes.
 */
function recordValue(
  values: Map<string, Set<string>>,
  text: string,
  page: string
): void {
  const existing = values.get(text);
  if (existing) {
    existing.add(page);
    return;
  }
  if (values.size < MAX_CONFLICT_VALUES) {
    values.set(text, new Set([page]));
    return;
  }
  // Full. Evict the highest-sorted value, but only if this one sorts below it.
  let highest = text;
  for (const key of values.keys())
    if (compareStrings(key, highest) > 0) highest = key;
  if (highest === text) return;
  values.delete(highest);
  values.set(text, new Set([page]));
}

/**
 * Canonical properties are "the first occurrence that declares the property, in
 * page order" rather than "whatever the first occurrence happened to carry" —
 * a homepage Organization with a logo and forty inner pages without one should
 * still show the logo.
 */
function mergeProperties(
  accumulator: NodeAccumulator,
  properties: EntityMapProperties,
  origin: Origin
): void {
  for (const key of ENTITY_MAP_PROPERTY_KEYS) {
    const text = propertyValueText(properties, key);
    if (text === null) continue;

    // Lowest origin wins, rather than whichever page happened to stream first.
    const previous = accumulator.propertyOrigin.get(key);
    if (!previous || originBefore(origin, previous)) {
      accumulator.propertyOrigin.set(key, origin);
      (accumulator.properties as Record<string, unknown>)[key] = (
        properties as Record<string, unknown>
      )[key];
    }

    let values = accumulator.values.get(key);
    if (!values) {
      values = new Map();
      accumulator.values.set(key, values);
    }
    recordValue(values, text, origin.page);
  }
}

/** Queue an edge for every followed predicate present on `raw`. */
function collectEdges(
  raw: JsonObject,
  sourceKey: string,
  pageUrl: string,
  page: PageAccumulator,
  nodes: Map<string, NodeAccumulator>,
  candidates: EdgeCandidate[],
  counter: { index: number },
  depth: number
): void {
  for (const predicate of ENTITY_MAP_PREDICATES) {
    const value = raw[predicate];
    if (value === undefined || value === null) continue;

    for (const entry of toArray(value)) {
      // Breadcrumbs: the interesting target is the ListItem's `item`, not the
      // ListItem wrapper, so unwrap rather than minting a node per crumb. A
      // crumb that carries only a position and a name names no entity at all
      // and is dropped.
      let target: unknown = entry;
      if (
        predicate === "itemListElement" &&
        isObject(entry) &&
        readTypes(entry).includes("ListItem")
      ) {
        if (entry.item === undefined) continue;
        target = entry.item;
      }

      for (const resolvedTarget of toArray(target)) {
        pushEdge(
          resolvedTarget,
          predicate,
          sourceKey,
          pageUrl,
          page,
          nodes,
          candidates,
          counter,
          depth
        );
      }
    }
  }
}

function pushEdge(
  value: unknown,
  predicate: string,
  sourceKey: string,
  pageUrl: string,
  page: PageAccumulator,
  nodes: Map<string, NodeAccumulator>,
  candidates: EdgeCandidate[],
  counter: { index: number },
  depth: number
): void {
  if (isObject(value)) {
    if (readTypes(value).length > 0) {
      // An inline entity — becomes a node of its own and the edge can never
      // dangle.
      const targetKey = registerNode(
        value,
        pageUrl,
        page,
        nodes,
        candidates,
        counter,
        depth + 1
      );
      if (targetKey) {
        candidates.push({
          source: sourceKey,
          predicate,
          target: targetKey,
          kind: "node",
          page: pageUrl,
        });
      }
      return;
    }
    const reference = value["@id"];
    if (typeof reference === "string" && reference.trim().length > 0) {
      // A bare `{"@id": …}` is a promise that some page declares the entity.
      // When no page does, that promise is the finding.
      //
      // A blank-node reference resolves ONLY within the page that wrote it, per
      // the JSON-LD spec, so it targets that page's key and can only dangle
      // against that page's own declarations.
      candidates.push({
        source: sourceKey,
        predicate,
        target: isBlankNodeId(reference)
          ? blankKey(reference, pageUrl)
          : idKey(resolveId(reference, pageUrl)),
        kind: "idref",
        page: pageUrl,
      });
    }
    return;
  }

  if (typeof value === "string" && value.trim().length > 0) {
    // A bare string (a `sameAs` profile URL, a breadcrumb `item` URL) is a
    // value, not a promise. It only becomes an edge when some page really does
    // declare a node under that `@id`; it never dangles.
    candidates.push({
      source: sourceKey,
      predicate,
      target: isBlankNodeId(value)
        ? blankKey(value, pageUrl)
        : idKey(resolveId(value, pageUrl)),
      kind: "soft",
      page: pageUrl,
    });
  }
}

/**
 * Synthetic identity for an entity with no `@id`: type plus the first
 * distinguishing property. An entity with none of them gets a per-page
 * anonymous key so two unrelated blank nodes never collapse into one.
 */
function syntheticKey(
  types: string[],
  properties: EntityMapProperties,
  pageUrl: string,
  index: number
): string {
  // The SORTED set, not `types[0]`: schema.org puts no meaning on `@type`
  // order, so `["Organization","LocalBusiness"]` and the reverse are the same
  // entity and must not split into two nodes.
  const typeKey = [...new Set(types)].sort(compareStrings).join("+") || "Thing";
  if (properties.name)
    return `syn:${typeKey}|name:${normalizeText(properties.name)}`;
  if (properties.url)
    return `syn:${typeKey}|url:${normalizeUrlish(properties.url, pageUrl)}`;
  const sameAs = properties.sameAs?.[0];
  if (sameAs)
    return `syn:${typeKey}|sameAs:${normalizeUrlish(sameAs, pageUrl)}`;
  return `anon:${pageUrl}#${index}`;
}

// ── Assembly ───────────────────────────────────────────────────────

/** Stable, locale-independent string order. `localeCompare` is not portable. */
function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function capPages(
  pages: Set<string>,
  cap: number
): { pages: string[]; morePages: number } {
  const sorted = [...pages].sort(compareStrings);
  return {
    pages: sorted.slice(0, cap),
    morePages: Math.max(0, sorted.length - cap),
  };
}

function assemble(
  nodes: Map<string, NodeAccumulator>,
  pageAccumulators: Map<string, PageAccumulator>,
  candidates: EdgeCandidate[],
  siteUrl: string,
  options: BuildEntityMapOptions,
  pageLanguages: ReadonlyMap<string, string>
): EntityMap {
  // Pass 2: a candidate can only be classified once every declared key is known.
  const edges = new Map<string, EdgeAccumulator>();
  for (const candidate of candidates) {
    const declared = nodes.has(candidate.target);
    if (candidate.kind === "soft" && !declared) continue;
    if (candidate.source === candidate.target) continue;

    // JSON.stringify of the parts, not a delimiter join: source, predicate
    // and target are all site-controlled strings, so any separator can appear
    // inside one and make two different edges share a key.
    const dedupeKey = JSON.stringify([
      candidate.source,
      candidate.predicate,
      candidate.target,
    ]);
    let edge = edges.get(dedupeKey);
    if (!edge) {
      edge = {
        source: candidate.source,
        predicate: candidate.predicate,
        target: candidate.target,
        kind: candidate.kind,
        occurrences: 0,
        pages: new Set(),
      };
      edges.set(dedupeKey, edge);
    }
    edge.occurrences += 1;
    edge.pages.add(candidate.page);

    const page = pageAccumulators.get(candidate.page);
    if (page && !page.declares.has(candidate.target))
      page.references.add(candidate.target);
  }

  const outputEdges: EntityMapEdge[] = [];
  for (const edge of edges.values()) {
    const dangling = edge.kind === "idref" && !nodes.has(edge.target);
    if (dangling) {
      const source = nodes.get(edge.source);
      if (source) source.danglingRefs += 1;
    }
    const { pages, morePages } = capPages(edge.pages, ENTITY_MAP_PAGES_CAP);
    outputEdges.push({
      source: edge.source,
      predicate: edge.predicate,
      target: edge.target,
      dangling,
      occurrences: edge.occurrences,
      pages,
      morePages,
    });
  }
  outputEdges.sort(
    (a, b) =>
      compareStrings(a.source, b.source) ||
      compareStrings(a.target, b.target) ||
      compareStrings(a.predicate, b.predicate)
  );

  const outputNodes: EntityMapNode[] = [];
  const typeCounts = new Map<string, number>();
  let nodesWithStableId = 0;
  let pageLocalCount = 0;
  let nodesWithoutIdCount = 0;
  let conflictCount = 0;

  for (const accumulator of [...nodes.values()].sort((a, b) =>
    compareStrings(a.key, b.key)
  )) {
    if (accumulator.id) nodesWithStableId += 1;
    // Origin order, so the union is the same list regardless of page order.
    const types = [...accumulator.typeOrigin.entries()]
      .sort((a, b) =>
        a[1].page !== b[1].page
          ? compareStrings(a[1].page, b[1].page)
          : a[1].index !== b[1].index
            ? a[1].index - b[1].index
            : compareStrings(a[0], b[0])
      )
      .map(([type]) => type);
    for (const type of types) {
      typeCounts.set(
        type,
        (typeCounts.get(type) ?? 0) + accumulator.occurrences
      );
    }

    const conflicts: EntityMapConflict[] = [];
    // `@type` first: a node that disagrees about what it IS is a different and
    // larger problem than one that disagrees about its logo, so it leads.
    for (const property of [
      TYPE_CONFLICT_PROPERTY,
      ...ENTITY_MAP_PROPERTY_KEYS,
      ...ENTITY_LEGAL_IDENTIFIER_KEYS,
    ]) {
      const values = accumulator.values.get(property);
      if (!values || values.size < 2) continue;
      const entries = [...values.entries()]
        .filter(
          ([value]) =>
            !LANGUAGE_SCOPED_PROPERTIES.has(property) ||
            inSameLanguageDisagreement(values, value, pageLanguages)
        )
        .sort((a, b) => compareStrings(a[0], b[0]));
      if (entries.length < 2) continue;
      const legal = (
        ENTITY_LEGAL_IDENTIFIER_KEYS as readonly string[]
      ).includes(property);
      conflicts.push({
        property,
        values: entries.map(([value, pages]) => {
          const capped = capPages(pages, ENTITY_MAP_CONFLICT_PAGES_CAP);
          // A legal identifier shows the page's own spelling, compared by its normalised text.
          const shown = legal
            ? (accumulator.shown.get(`${property}\u0000${value}`) ?? value)
            : value;
          return {
            value: shown,
            pages: capped.pages,
            morePages: capped.morePages,
          };
        }),
      });
    }

    // The identity guard rides along only on a node that already has a `url` conflict: its one
    // reader decides whether that conflict is a localized alias, so anywhere else it is noise.
    const guard = accumulator.values.get(ENTITY_IDENTITY_GUARD_PROPERTY);
    if (
      guard &&
      guard.size >= 2 &&
      conflicts.some((conflict) => conflict.property === "url")
    ) {
      conflicts.push({
        property: ENTITY_IDENTITY_GUARD_PROPERTY,
        values: [...guard.entries()]
          .sort((a, b) => compareStrings(a[0], b[0]))
          .map(([value, pages]) => {
            const capped = capPages(pages, ENTITY_MAP_CONFLICT_PAGES_CAP);
            return { value, pages: capped.pages, morePages: capped.morePages };
          }),
      });
    }

    const { pages, morePages } = capPages(
      accumulator.pages,
      ENTITY_MAP_PAGES_CAP
    );
    const name = accumulator.properties.name ?? null;
    const pageLocal = isPageLocalEntity(types[0] ?? "Thing", name);

    if (pageLocal) pageLocalCount += 1;
    if (conflicts.length > 0) conflictCount += 1;
    // A one-page entity with no `@id` is normal; one repeated across pages with
    // nothing to reconcile it by is the finding the map exists for.
    if (!accumulator.id && pages.length + morePages > 1)
      nodesWithoutIdCount += 1;

    outputNodes.push({
      key: accumulator.key,
      id: accumulator.id,
      types,
      name,
      properties: orderProperties(accumulator.properties),
      occurrences: accumulator.occurrences,
      pages,
      morePages,
      conflicts,
      danglingRefs: accumulator.danglingRefs,
      pageLocal,
    });
  }

  const outputPages: EntityMapPage[] = [...pageAccumulators.values()]
    .sort((a, b) => compareStrings(a.url, b.url))
    .map((page) => ({
      url: page.url,
      declares: [...page.declares].sort(compareStrings),
      references: [...page.references].sort(compareStrings),
      entityCount: page.entityCount,
    }));

  const danglingCount = outputEdges.filter((edge) => edge.dangling).length;
  const pagesWithoutEntities = outputPages.filter(
    (page) => page.entityCount === 0
  ).length;

  return {
    format: ENTITY_MAP_FORMAT,
    version: ENTITY_MAP_VERSION,
    site: siteUrl,
    generatedAt: options.generatedAt ?? new Date().toISOString(),
    summary: {
      nodeCount: outputNodes.length,
      edgeCount: outputEdges.length,
      danglingCount,
      pagesTotal: outputPages.length,
      pagesWithoutEntities,
      nodesWithStableId,
      stableIdShare:
        outputNodes.length === 0 ? 0 : nodesWithStableId / outputNodes.length,
      pageLocalCount,
      nodesWithoutIdCount,
      conflictCount,
      // Type names come from audited pages, so a type called `__proto__` is
      // possible. `Object.fromEntries` uses CreateDataProperty and keeps it as
      // an own property instead of hitting the inherited setter.
      countsByType: Object.fromEntries(
        [...typeCounts.entries()].sort((a, b) => compareStrings(a[0], b[0]))
      ),
    },
    nodes: outputNodes,
    edges: outputEdges,
    pages: outputPages,
  };
}

/** Serialize properties in a fixed key order so JSON output is byte-stable. */
function orderProperties(properties: EntityMapProperties): EntityMapProperties {
  const ordered: EntityMapProperties = {};
  for (const key of ENTITY_MAP_PROPERTY_KEYS) {
    const value = (properties as Record<string, unknown>)[key];
    if (value !== undefined) (ordered as Record<string, unknown>)[key] = value;
  }
  return ordered;
}
