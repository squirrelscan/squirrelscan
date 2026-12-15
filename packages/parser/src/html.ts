// Core parsing module - extracts all data from HTML
// This module consolidates all extraction functions for use by the rule runner
// IMPORTANT: HTML is parsed ONCE and the document is reused by all extractors and rules

import type {
  ContactLinkData,
  ContentAnalysis,
  HeadingData,
  HreflangAlternate,
  HeadingHierarchy,
  ImageData,
  LinkData,
  MetaData,
  OpenGraphData,
  ParsedPage as BaseParsedPage,
  SchemaData,
  TwitterData,
} from "@squirrelscan/core-contracts";
import type { Document, Element } from "linkedom";

import { clampItemString } from "@squirrelscan/core-contracts/clamp";
import { REPORT_LIMITS } from "@squirrelscan/core-contracts/limits";
import {
  coerceSchemelessUrl,
  decodeCloudflareEmail,
  getAttrCI,
  isCloudflareEmailProtectionUrl,
  querySelectorAllOutsideNoscript,
  shouldSkipUrl,
} from "@squirrelscan/utils";

import type { PageType } from "./page-type";
import type { AuthorInfo } from "./schema";
import type { SchemaCollection } from "./schema/collection";
import type { Soft404Confirmation, Soft404Signal } from "./soft404";

import { runClassifier, type ParsePageOptions } from "./classifier-hook";
import { parseHTML, parseNotices } from "./dom";
import { anchorText, anchorTextResult } from "./extractors/anchor-text";
import { createSiteChromeTest } from "./extractors/chrome";
import {
  makeLinkSectionResolver,
  type LinkPlacer,
} from "./extractors/link-section";
import { hasNofollow, parseRel } from "./extractors/links";
import { isHiddenFromMarkup } from "./hidden-markup";
import { hasErrorShellMarker } from "./soft404";

// Full ParsedPage with DOM reference (extends core-contracts version)
export interface ParsedPage extends BaseParsedPage {
  document: Document | null;
  schemas: SchemaCollection;
  author: AuthorInfo | null;
  pageType: PageType;
  // Soft-404 signal — set per-run by the rule runner (needs the page status
  // code), not by `parsePage`. See @squirrelscan/parser `detectSoft404`.
  isSoft404?: boolean;
  soft404Signals?: Soft404Signal[];
  // Verdict of the end-of-crawl confirmation re-fetch (#1177); absent until the
  // audit-engine confirm pass runs (e.g. runner-only paths / storage reads).
  soft404Confirmation?: Soft404Confirmation;
  // Framework error-shell marker on the document root (`hasErrorShellMarker`),
  // captured at parse time so soft-404 candidate selection still sees it after
  // the DOM is released (#235). Absent on a parse stored before it existed,
  // which reads as the old DOM-only behaviour.
  errorShell?: boolean;
  /** Set when the page's markup had to be degraded to be read at all (an oversized class attribute cut, or an empty document): see `parseNotices` (#1557). */
  parseNotices?: string[];
}

// Crawl-time ParsedPage keyed by normalizedUrl, so an audit reuses the DOM (#267)
export type ParsedPageCache = Map<string, ParsedPage>;

import { detectPageType } from "./page-type";
import { parseSchemas, extractAuthorFromSchema } from "./schema";
import { extractVisibleMeta } from "./visible-meta";

// Extract meta tags from parsed document
export function extractMeta(doc: Document): MetaData {
  return {
    title: doc.querySelector("title")?.textContent ?? null,
    description:
      doc.querySelector('meta[name="description"]')?.getAttribute("content") ??
      null,
    canonical:
      doc.querySelector('link[rel="canonical"]')?.getAttribute("href") ?? null,
    robots:
      doc.querySelector('meta[name="robots"]')?.getAttribute("content") ?? null,
  };
}

/** Longest `<html lang>` kept; a BCP 47 tag is well under this. */
const HTML_LANG_MAX_CHARS = 35;

/** The `<html lang>` as a spreadable field, absent when the page declares none (#2460). */
function htmlLangField(doc: Document): { htmlLang?: string } {
  let value: string | null | undefined;
  try {
    value = doc.documentElement?.getAttribute("lang");
  } catch {
    return {};
  }
  const lang = value?.trim().slice(0, HTML_LANG_MAX_CHARS);
  return lang ? { htmlLang: lang } : {};
}

/** Most hreflang alternates kept per page (#489). Large sets list ~60 locales. */
export const HREFLANG_ALTERNATES_MAX = 100;
/** Longest href kept; a longer one is dropped rather than truncated. */
const HREFLANG_HREF_MAX_CHARS = 2048;
/** Longest hreflang value kept (a BCP 47 tag is well under this). */
const HREFLANG_VALUE_MAX_CHARS = 35;

/**
 * `<link rel="alternate" hreflang>` annotations, for the duplicate title and
 * description rules (#489). The value is lowercased and the href resolved
 * against the page URL; entries with an empty value, an unresolvable href or an
 * oversize field are dropped, an exact (value, href) repeat is kept once, and
 * the list stops at {@link HREFLANG_ALTERNATES_MAX} in document order, so a page
 * cannot grow the stored record without bound. Markup only: Link headers and
 * sitemap annotations are not read here.
 */
export function extractHreflangAlternates(
  doc: Document,
  pageUrl: string
): HreflangAlternate[] {
  const out: HreflangAlternate[] = [];
  const seen = new Set<string>();
  for (const node of doc.querySelectorAll("link[hreflang]")) {
    const el = node as Element;
    const rel = (el.getAttribute("rel") ?? "").toLowerCase().split(/\s+/);
    if (!rel.includes("alternate")) continue;
    const hreflang = (el.getAttribute("hreflang") ?? "").trim().toLowerCase();
    const rawHref = (el.getAttribute("href") ?? "").trim();
    if (!hreflang || !rawHref || hreflang.length > HREFLANG_VALUE_MAX_CHARS)
      continue;
    let href: string;
    try {
      href = new URL(rawHref, pageUrl).toString();
    } catch {
      continue;
    }
    if (href.length > HREFLANG_HREF_MAX_CHARS) continue;
    const key = `${hreflang} ${href}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ hreflang, href });
    if (out.length >= HREFLANG_ALTERNATES_MAX) break;
  }
  return out;
}

// Extract H1 tags from parsed document
export function extractH1(doc: Document): { count: number; texts: string[] } {
  const h1s = doc.querySelectorAll("h1");
  const h1Array = Array.from(h1s) as Element[];

  return {
    count: h1s.length,
    // Cap at extraction (#1216/#1228): the publishers read `parsed.h1.texts`
    // (NOT `headings.h1Texts`), so an unbounded h1 here 400'd whole publishes
    // before the server clamp existed — same cap as extractHeadings.
    texts: h1Array.map((h1) =>
      clampItemString(
        h1.textContent?.trim() ?? "",
        REPORT_LIMITS.maxMediumString
      )
    ),
  };
}

// Extract Open Graph tags from parsed document
export function extractOG(doc: Document): OpenGraphData {
  const getOG = (property: string): string | null =>
    doc
      .querySelector(`meta[property="og:${property}"]`)
      ?.getAttribute("content") ?? null;

  return {
    title: getOG("title"),
    description: getOG("description"),
    url: getOG("url"),
    type: getOG("type"),
    image: getOG("image"),
    siteName: getOG("site_name"),
  };
}

// Extract Twitter Card tags from parsed document
export function extractTwitter(doc: Document): TwitterData {
  const getTwitter = (name: string): string | null =>
    doc
      .querySelector(`meta[name="twitter:${name}"]`)
      ?.getAttribute("content") ?? null;

  return {
    card: getTwitter("card"),
    title: getTwitter("title"),
    description: getTwitter("description"),
    image: getTwitter("image"),
  };
}

// Extract links from parsed document. `placeLink` is the page classifier's placer when the caller
// ran it: it fills in `section` where the markup says nothing (see ./extractors/link-section.ts).
export function extractLinks(
  doc: Document,
  baseUrl: string,
  placeLink?: LinkPlacer
): LinkData[] {
  const anchors = doc.querySelectorAll("a[href]");
  const links: LinkData[] = [];
  const baseUrlObj = new URL(baseUrl);
  const sectionOf = makeLinkSectionResolver(placeLink);

  const shouldSkip = (href: string): boolean => {
    return shouldSkipUrl(href);
  };
  // squirrelscan/repo#3356: one ancestor walk for the page, not one per link.
  const isInSiteChrome = createSiteChromeTest();

  for (const anchor of anchors) {
    const href = (anchor as Element).getAttribute("href");
    if (!href) continue;
    if (shouldSkip(href)) continue;

    try {
      const normalizedHref = coerceSchemelessUrl(href.trim());
      const url = new URL(normalizedHref, baseUrl).toString();
      // pub#811: an obfuscated email address, carried in `contactLinks`.
      if (isCloudflareEmailProtectionUrl(url)) continue;
      const { text, glued, parts } = anchorTextResult(anchor as Element);
      const isInternal = new URL(url).hostname === baseUrlObj.hostname;
      // Whether the anchor sat in sitewide chrome (#109). This extractor is the
      // one whose output the crawler SERIALIZES into `parsedData`, which both the
      // legacy `site.pages` path and `createSiteQuery` re-read — so a flag set
      // only in the extractors/links.ts variant would be absent everywhere it
      // matters. Cheap: an ancestor tagName walk, no attribute reads.
      const isChrome = isInSiteChrome(anchor as Element);

      // The stored parse marks nofollow like extractors/links.ts does, so the link-graph rules
      // that read parsedData (the streaming path) exclude the same links as the legacy path.
      const rel = parseRel((anchor as Element).getAttribute("rel"));
      const nofollow = hasNofollow(rel);
      links.push({
        url,
        text,
        isInternal,
        isChrome,
        ...(glued ? { textGlued: true, textParts: parts } : {}),
        ...(rel.length > 0 ? { rel } : {}),
        ...(nofollow ? { isNofollow: true } : {}),
        ...sectionOf(anchor as Element),
      });
    } catch {
      // Skip invalid URLs. Still placed: `links/invalid-links` says where the bad link sits.
      links.push({
        url: href.trim(),
        text: anchorText(anchor as Element),
        isInternal: false,
        error: "Invalid URL format",
        ...sectionOf(anchor as Element),
      });
    }
  }

  return links;
}

// Cap on carried contact anchors — a footer repeating one number does not need
// an unbounded array on every parsed page.
export const MAX_CONTACT_LINKS = 32;

/**
 * `tel:` / `mailto:` anchors, which `extractLinks` deliberately drops: they are
 * not crawlable, so they never belonged in the link graph. They ARE the page's
 * declared contact details though, so site rules that compare contact data across
 * pages (local/nap-consistency) need them somewhere, and re-walking the DOM is
 * not an option for a site rule — by then only the ParsedPage survives.
 *
 * pub#811: so are Cloudflare email-protection links, the `mailto:` links (and
 * addresses in the text) Cloudflare's email obfuscation rewrote. Each is
 * carried as the `mailto:` it stands for, flagged `obfuscated`.
 */
export function extractContactLinks(
  doc: Document,
  placeLink?: LinkPlacer
): ContactLinkData[] {
  const contacts: ContactLinkData[] = [];
  // Obfuscated addresses get a cap of their own, so a footer of them cannot
  // push out the `tel:` links local/nap-consistency compares.
  let plain = 0;
  let obfuscated = 0;
  const sectionOf = makeLinkSectionResolver(placeLink);
  // Where the anchor sat (#2307), for `links/tel-mailto` findings. Left off when the answer is
  // `unknown`: an anchor outside every landmark carries nothing worth storing.
  const placedOf = (anchor: Element) => {
    const placed = sectionOf(anchor);
    return placed.section !== "unknown" ? placed : {};
  };

  for (const anchor of doc.querySelectorAll(
    'a[href^="tel:" i], a[href^="mailto:" i], a[href*="/cdn-cgi/l/email-protection" i]'
  )) {
    if (plain >= MAX_CONTACT_LINKS && obfuscated >= MAX_CONTACT_LINKS) break;
    const href = (anchor as Element).getAttribute("href");
    if (!href) continue;

    const trimmed = href.trim();
    if (isCloudflareEmailProtectionUrl(trimmed)) {
      if (obfuscated >= MAX_CONTACT_LINKS) continue;
      obfuscated++;
      contacts.push({
        ...cloudflareEmailContact(anchor as Element, trimmed),
        ...placedOf(anchor as Element),
      });
      continue;
    }
    if (plain >= MAX_CONTACT_LINKS) continue;
    const colon = trimmed.indexOf(":");
    const scheme = trimmed.slice(0, colon).toLowerCase();
    if (scheme !== "tel" && scheme !== "mailto") continue;

    plain++;
    contacts.push({
      scheme,
      // `?subject=…` / `;phone-context=…` are routing params, not the address.
      value: trimmed.slice(colon + 1).split(/[?;]/)[0] ?? "",
      text: (anchor as Element).textContent?.trim() ?? "",
      ...placedOf(anchor as Element),
    });
  }

  return contacts;
}

/**
 * A Cloudflare email-protection anchor as the `mailto:` it stands for. The
 * payload is the link's `#<hex>` (a rewritten `mailto:` link) or a
 * `data-cfemail` on the anchor or inside it (a rewritten address in the text).
 */
function cloudflareEmailContact(
  anchor: Element,
  href: string
): ContactLinkData {
  const hash = href.indexOf("#");
  const payload =
    (hash >= 0 ? href.slice(hash + 1) : "") ||
    anchor.getAttribute("data-cfemail") ||
    anchor.querySelector("[data-cfemail]")?.getAttribute("data-cfemail") ||
    "";
  const decoded = decodeCloudflareEmail(payload.trim());
  return {
    scheme: "mailto",
    // The same params as a plain `mailto:` are stripped (`?subject=…`).
    value: decoded?.includes("@") ? (decoded.split(/[?;]/)[0] ?? "") : "",
    text: anchor.textContent?.trim() ?? "",
    obfuscated: "cloudflare",
  };
}

// Extract images from parsed document
export function extractImages(doc: Document, baseUrl: string): ImageData[] {
  // A <noscript> fallback image (tracking pixel, lazy-load fallback) never
  // loads in a browser with scripting on, so it is not one of the page's
  // images (#434). extractLinks still reads <noscript> anchors: link discovery
  // is a crawl question, not a rendering one.
  const imgs = querySelectorAllOutsideNoscript(doc, "img");
  const images: ImageData[] = [];

  for (const img of imgs) {
    // Try data-src first (lazy loading), fall back to src
    const src =
      (img as Element).getAttribute("data-src") ||
      (img as Element).getAttribute("data-original") ||
      (img as Element).getAttribute("data-lazy-src") ||
      (img as Element).getAttribute("src");

    if (!src) continue;

    // Skip data: URLs
    if (src.startsWith("data:")) continue;

    try {
      const absoluteSrc = new URL(src, baseUrl).toString();
      const el = img as Element;
      const srcset =
        el.getAttribute("srcset") || el.getAttribute("data-srcset");
      const sizes = el.getAttribute("sizes") || el.getAttribute("data-sizes");
      const loading = el.getAttribute("loading");
      images.push({
        src: absoluteSrc,
        // Case-insensitive: HTML attribute names are, but linkedom keeps the
        // source case, so getAttribute("alt") misses ALT="" and reads it as an
        // absent attribute (#143).
        alt: getAttrCI(img as Element, "alt"),
        width: (img as Element).getAttribute("width"),
        height: (img as Element).getAttribute("height"),
        ...(srcset ? { srcset } : {}),
        ...(sizes ? { sizes } : {}),
        ...(loading ? { loading } : {}),
        ...(el.parentElement?.tagName.toLowerCase() === "picture"
          ? { inPicture: true }
          : {}),
      });
    } catch {
      // Skip invalid URLs
    }
  }

  return images;
}

// Extract JSON-LD schema from parsed document
export function extractSchema(doc: Document): SchemaData {
  const scripts = doc.querySelectorAll('script[type="application/ld+json"]');
  const types: string[] = [];
  const errors: string[] = [];
  let raw: string | null = null;

  for (const script of scripts) {
    const content = (script as Element).textContent;
    if (!content) continue;

    raw = content;
    try {
      const json = JSON.parse(content);
      if (Array.isArray(json)) {
        for (const item of json) {
          if (item["@type"]) types.push(item["@type"]);
        }
      } else if (json["@type"]) {
        types.push(json["@type"]);
      }
    } catch (e) {
      errors.push(`Invalid JSON-LD: ${(e as Error).message}`);
    }
  }

  return {
    types,
    valid: errors.length === 0,
    errors,
    raw,
  };
}

// Extract heading hierarchy from parsed document
export function extractHeadings(doc: Document): HeadingHierarchy {
  const headings: HeadingHierarchy["headings"] = [];
  const h1Texts: string[] = [];
  const skippedLevels: string[] = [];
  const emptyHeadings: HeadingHierarchy["headings"] = [];
  const longHeadings: HeadingHierarchy["headings"] = [];
  const headingTexts: string[] = [];

  let lastLevel = 0;
  let order = 0;

  for (const level of [1, 2, 3, 4, 5, 6]) {
    const elements = doc.querySelectorAll(`h${level}`);
    for (const el of elements) {
      // Cap at the publish schema's medium-string limit (#1216) — same clamp
      // as extractors/headings.ts; oversize h1s must never leave the parser.
      const text = clampItemString(
        (el as Element).textContent?.trim() ?? "",
        REPORT_LIMITS.maxMediumString
      );
      const heading: HeadingHierarchy["headings"][number] = {
        level,
        text,
        order: order++,
      };
      // A placeholder the reader never sees is not an empty heading (#547).
      if (!text && isHiddenFromMarkup(el as Element)) heading.hidden = true;
      headings.push(heading);

      if (level === 1) h1Texts.push(text);
      if (!text) emptyHeadings.push(heading);
      if (text.length > 70) longHeadings.push(heading);
      headingTexts.push(text);

      // Check for skipped levels
      if (lastLevel > 0 && level > lastLevel + 1) {
        skippedLevels.push(`H${lastLevel} -> H${level}`);
      }
      lastLevel = level;
    }
  }

  // Find duplicates
  const duplicateHeadings = headingTexts.filter(
    (text, index) => headingTexts.indexOf(text) !== index && text !== ""
  );

  // Build outline
  const outline = headings
    .map(
      (h: HeadingData) => `${"  ".repeat(h.level - 1)}H${h.level}: ${h.text}`
    )
    .join("\n");

  return {
    headings,
    h1Count: h1Texts.length,
    h1Texts,
    hasSkippedLevels: skippedLevels.length > 0,
    skippedLevels,
    emptyHeadings,
    longHeadings,
    duplicateHeadings: [...new Set(duplicateHeadings)],
    outline,
  };
}

// Extract content analysis from parsed document
export function extractContent(doc: Document, html: string): ContentAnalysis {
  // Get text content (excluding scripts/styles)
  const body = doc.querySelector("body");
  if (!body) {
    return {
      wordCount: 0,
      textLength: 0,
      htmlLength: html.length,
      textToHtmlRatio: 0,
      isThinContent: true,
      contentHash: "",
      textContent: "",
    };
  }

  // Remove script and style elements for text extraction
  const clone = body.cloneNode(true) as Element;
  for (const el of clone.querySelectorAll("script, style")) {
    el.remove();
  }

  const text = clone.textContent?.trim() ?? "";
  // Normalize whitespace for clean textContent
  const textContent = text.replace(/\s+/g, " ");
  const words = text.split(/\s+/).filter((w) => w.length > 0);

  // Simple hash for duplicate detection
  const hash = simpleHash(text);

  return {
    wordCount: words.length,
    textLength: text.length,
    htmlLength: html.length,
    textToHtmlRatio: html.length > 0 ? text.length / html.length : 0,
    isThinContent: words.length < 300,
    contentHash: hash,
    textContent,
  };
}

// Simple string hash
function simpleHash(str: string): string {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i);
    hash = (hash << 5) - hash + char;
    hash = hash & hash; // Convert to 32bit integer
  }
  return hash.toString(16);
}

// Parse all data from HTML - parses ONCE, reuses document for all extractors
export function parsePage(
  html: string,
  url: string,
  options?: ParsePageOptions
): ParsedPage {
  // Single DOM parse - this document is reused by all extractors and available to rules
  const { document: doc } = parseHTML(html);

  // The page classifier, when the caller supplied one (#2307): it reads the DOM once, before
  // anything else touches it, and its placer fills in link sections the markup leaves unknown.
  const classified = runClassifier(options?.classify, doc, url, html);

  // Parse schemas (new rich collection)
  const schemas = parseSchemas(doc);

  // Extract author from schema
  const author = extractAuthorFromSchema(schemas);

  // Extract visible author/date markup (hCard byline, entry-meta <time>) so the
  // eeat rules can fall back to it when JSON-LD omits these signals.
  const visibleMeta = extractVisibleMeta(doc);

  // Detect page type from schema + URL
  const pageType = detectPageType(url, schemas);

  // Legacy schema format (backwards compat)
  const schema: SchemaData = {
    types: schemas.types,
    valid: schemas.valid,
    errors: schemas.errors,
    raw: schemas.raw,
  };

  return {
    document: doc,
    // FIRST key after `document` (which is never stored), so the stored JSON starts with it and the
    // crawl cache reads it as a prefix, never from a nested property. Stamped even when the classifier
    // returned nothing, so the cache can tell "classified by this version, no answer" from "never
    // classified" (pub#841).
    ...(options?.classify?.version
      ? { classifierVersion: options.classify.version }
      : {}),
    meta: extractMeta(doc),
    h1: extractH1(doc),
    og: extractOG(doc),
    twitter: extractTwitter(doc),
    links: extractLinks(doc, url, classified?.placeLink),
    contactLinks: extractContactLinks(doc, classified?.placeLink),
    images: extractImages(doc, url),
    headings: extractHeadings(doc),
    content: extractContent(doc, html),
    errorShell: hasErrorShellMarker(doc),
    ...(parseNotices(doc).length > 0
      ? { parseNotices: parseNotices(doc) }
      : {}),

    // New schema data
    schemas,
    author,
    pageType,

    // Visible (non-schema) author/date markup
    visibleAuthor: visibleMeta.visibleAuthor,
    visibleDatePublished: visibleMeta.visibleDatePublished,
    visibleDateModified: visibleMeta.visibleDateModified,

    hreflangAlternates: extractHreflangAlternates(doc, url),
    ...htmlLangField(doc),

    // Present only when the classifier ran, so a parse without one is byte-identical to before.
    ...(classified ? { classification: classified.classification } : {}),

    // Legacy (deprecated)
    schema,
  };
}
