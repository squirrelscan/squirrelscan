// LCP image candidates, shared by perf/lcp-hints and perf/lcp-fetchpriority (#516).
//
// Both rules reason about "the hero image", so they must pick it the same way. An
// eligible candidate is an eager (non-lazy) content image that is not a tracking
// pixel, SVG or icon, not inside a header or nav (site chrome), and not declared
// under 300px on both sides. Images with no declared dimensions stay eligible.

import { querySelectorAllOutsideNoscript } from "@squirrelscan/utils";

// Skip obvious non-LCP raster candidates (tracking pixels, spacers).
const NON_CONTENT_SRC = /pixel|spacer|blank|1x1|tracking/i;

// Below this (when BOTH dims are declared) the image is too small to be the LCP.
const MIN_HERO_DIMENSION = 300;

function isSmallDeclared(width: string | null, height: string | null): boolean {
  const w = width ? Number.parseInt(width, 10) : Number.NaN;
  const h = height ? Number.parseInt(height, 10) : Number.NaN;
  // Only judge when both dimensions are declared; undimensioned heroes stay eligible.
  if (Number.isNaN(w) || Number.isNaN(h)) return false;
  return Math.max(w, h) < MIN_HERO_DIMENSION;
}

// Comparison key for src/preload matching: absolute URL without query or hash, so
// a relative src, an absolute preload and a cache-busting query all match. Null
// when unparseable. Trade-off: images that differ only by query (an image proxy's
// `?id=1` and `?id=2`) share a key, so a preload for one clears the other. That
// errs toward not warning, which suits a heuristic rule.
function urlKey(value: string, base: string): string | null {
  try {
    const url = new URL(value, base);
    return `${url.origin}${url.pathname}`;
  } catch {
    return null;
  }
}

/** Absolute URL used when exposing an image or preload in report evidence. */
export function resolveImageUrl(value: string, base: string): string | null {
  try {
    return new URL(value, base).href;
  } catch {
    return null;
  }
}

function srcsetValues(value: string | null): string[] {
  if (!value) return [];
  const out: string[] = [];
  for (const part of value.split(",")) {
    const url = part.trim().split(/\s+/)[0];
    if (url) out.push(url);
  }
  return out;
}

// URL keys from a srcset / imagesrcset attribute (drops the descriptors).
function srcsetKeys(value: string | null, base: string): string[] {
  const out: string[] = [];
  for (const url of srcsetValues(value)) {
    const key = urlKey(url, base);
    if (key) out.push(key);
  }
  return out;
}

/** Eligible LCP candidates in document order, at most `limit`. */
export function findLcpCandidates(
  doc: Document,
  limit = Number.POSITIVE_INFINITY
): Element[] {
  const candidates: Element[] = [];
  for (const img of querySelectorAllOutsideNoscript(doc, "img")) {
    if (candidates.length >= limit) break;
    const src = img.getAttribute("src");
    if (!src || src.startsWith("data:")) continue;
    if (NON_CONTENT_SRC.test(src)) continue;
    const lower = src.toLowerCase().split("?")[0] ?? src;
    if (lower.endsWith(".svg") || lower.endsWith(".ico")) continue;
    if (img.getAttribute("loading") === "lazy") continue;
    if (isSmallDeclared(img.getAttribute("width"), img.getAttribute("height")))
      continue;
    // Skip logos inside header/nav; rarely the LCP element.
    if (img.closest("header, nav")) continue;
    candidates.push(img);
  }
  return candidates;
}

/** The page's hero candidate: the first eligible image, or null. */
export function findLcpCandidate(doc: Document): Element | null {
  return findLcpCandidates(doc, 1)[0] ?? null;
}

/** URL keys of every `<link rel="preload" as="image">` (href and imagesrcset). */
export function collectImagePreloadKeys(
  doc: Document,
  pageUrl: string
): Set<string> {
  const keys = new Set<string>();
  for (const link of querySelectorAllOutsideNoscript(
    doc,
    'link[rel~="preload"][as="image"]'
  )) {
    const href = link.getAttribute("href");
    if (href) {
      const key = urlKey(href, pageUrl);
      if (key) keys.add(key);
    }
    for (const key of srcsetKeys(link.getAttribute("imagesrcset"), pageUrl))
      keys.add(key);
  }
  return keys;
}

/** Resolved href and imagesrcset URLs from every image preload, in document order. */
export function collectImagePreloadUrls(
  doc: Document,
  pageUrl: string
): string[] {
  const urls = new Set<string>();
  const addResolved = (value: string) => {
    const resolved = resolveImageUrl(value, pageUrl);
    if (
      !resolved ||
      resolved.startsWith("data:") ||
      resolved.startsWith("blob:")
    )
      return;
    urls.add(resolved);
  };
  for (const link of querySelectorAllOutsideNoscript(
    doc,
    'link[rel~="preload"][as="image"]'
  )) {
    const href = link.getAttribute("href");
    if (href) addResolved(href);
    for (const value of srcsetValues(link.getAttribute("imagesrcset"))) {
      addResolved(value);
    }
  }
  return [...urls];
}

/**
 * True when an image preload matches the image's src or any of its srcset URLs
 * (a responsive hero preloads a srcset variant). URL-matched only: a preload for
 * some other image is no evidence this one is handled.
 */
export function isImagePreloaded(
  img: Element,
  preloadKeys: Set<string>,
  pageUrl: string
): boolean {
  const keys = srcsetKeys(img.getAttribute("srcset"), pageUrl);
  const src = img.getAttribute("src");
  const srcKey = src ? urlKey(src, pageUrl) : null;
  if (srcKey) keys.push(srcKey);
  return keys.some((key) => preloadKeys.has(key));
}

/**
 * True when a high-priority image preload matches no `<img>` or `<picture>`
 * source on the page: the hero is then most likely a CSS background that the page already
 * preloads, and the eager images further down (a services grid) are not the LCP.
 * Only `fetchpriority="high"` preloads count, since that is how a page marks its hero.
 */
export function hasBackgroundHeroPreload(
  doc: Document,
  candidates: Element[],
  pageUrl: string
): boolean {
  const heroKeys = new Set<string>();
  for (const link of querySelectorAllOutsideNoscript(
    doc,
    'link[rel~="preload"][as="image"]'
  )) {
    if (link.getAttribute("fetchpriority")?.toLowerCase() !== "high") continue;
    const href = link.getAttribute("href");
    const key = href ? urlKey(href, pageUrl) : null;
    if (key) heroKeys.add(key);
    for (const k of srcsetKeys(link.getAttribute("imagesrcset"), pageUrl))
      heroKeys.add(k);
  }
  if (heroKeys.size === 0 || candidates.length === 0) return false;
  // A preload that matches ANY image on the page (a header logo, a lazy image, the
  // 5th eager image, a <picture> source) is loaded through an <img>, not CSS.
  for (const el of querySelectorAllOutsideNoscript(doc, "img, source")) {
    const src = el.getAttribute("src");
    const srcKey = src ? urlKey(src, pageUrl) : null;
    if (srcKey) heroKeys.delete(srcKey);
    for (const k of srcsetKeys(el.getAttribute("srcset"), pageUrl))
      heroKeys.delete(k);
    if (heroKeys.size === 0) return false;
  }
  return true;
}
