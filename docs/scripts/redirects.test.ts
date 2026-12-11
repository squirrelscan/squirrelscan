import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { generateRedirects, renderRedirectsFile, withGeneratedJson, type Redirect } from "./redirects";

const DOCS = join(import.meta.dir, "..");

/** The routes the docs build serves: every .mdx (index files at their directory), plus `/`. */
function pageRoutes(): Set<string> {
  const routes = new Set<string>(["/"]);
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name.startsWith(".")) continue;
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (name.endsWith(".mdx")) {
        let route = `/${relative(DOCS, full).slice(0, -4)}`;
        if (route.endsWith("/index")) route = route.slice(0, -6) || "/";
        routes.add(route);
      }
    }
  };
  walk(DOCS);
  return routes;
}

function parseRedirects(text: string): Redirect[] {
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"))
    .map((l) => {
      const [source, destination] = l.split(/\s+/);
      return { source: source!, destination: destination! };
    });
}

/** The first redirect that matches `path` (exact, or a trailing `/*` splat), as Cloudflare applies them. */
function resolve(redirects: Redirect[], path: string): string | null {
  for (const r of redirects) {
    if (r.source === path) return r.destination;
    if (r.source.endsWith("/*") && path.startsWith(r.source.slice(0, -1)))
      return r.destination.replace(":splat", path.slice(r.source.length - 1));
  }
  return null;
}

const redirects = parseRedirects(readFileSync(join(DOCS, "_redirects"), "utf8"));
const routes = pageRoutes();
// The live sitemap when the move was made, committed so the test needs no network.
const snapshot = readFileSync(join(import.meta.dir, "redirects/live-sitemap.txt"), "utf8").split("\n").filter(Boolean);

describe("rule page redirects", () => {
  test("every URL in the live sitemap snapshot is still a page, or redirects once to a page", () => {
    const bad: string[] = [];
    for (const path of snapshot) {
      if (routes.has(path)) continue;
      const dest = resolve(redirects, path);
      if (dest === null) bad.push(`${path}: no page and no redirect`);
      else if (!routes.has(dest)) bad.push(`${path} -> ${dest}: destination is not a page`);
    }
    expect(bad).toEqual([]);
  });

  test("no redirect chains or loops: a destination is never itself redirected", () => {
    const bad: string[] = [];
    for (const r of redirects) {
      if (r.destination.includes(":splat") || r.source.includes("*")) continue;
      if (r.destination === r.source) bad.push(`${r.source}: loops to itself`);
      else if (resolve(redirects, r.destination) !== null) bad.push(`${r.source} -> ${r.destination}: destination redirects again`);
    }
    expect(bad).toEqual([]);
  });

  test("a redirect's source is no longer a page (a live page is never shadowed)", () => {
    const shadowed = redirects.filter((r) => !r.source.includes("*") && routes.has(r.source)).map((r) => r.source);
    expect(shadowed).toEqual([]);
  });

  test("the generated redirects in _redirects and docs.json are up to date", () => {
    const generated = generateRedirects(DOCS);
    const file = readFileSync(join(DOCS, "_redirects"), "utf8");
    expect(renderRedirectsFile(generated)).toBe(file);
    const json = JSON.parse(readFileSync(join(DOCS, "docs.json"), "utf8")) as { redirects: Array<{ source: string }> };
    expect(withGeneratedJson(json, generated)).toEqual(json.redirects);
  });

  test("a rule moved between categories gets its page, md twin and og image redirected", () => {
    expect(resolve(redirects, "/rules/core/meta-title")).toBe("/rules/onpage/meta-title");
    expect(resolve(redirects, "/rules/core/meta-title.md")).toBe("/rules/onpage/meta-title.md");
    expect(resolve(redirects, "/og/rules/core/meta-title.png")).toBe("/og/rules/onpage/meta-title.png");
    // a rule that left a category that keeps its hub: per-rule line, not a splat
    expect(resolve(redirects, "/rules/security/tls-certificate")).toBe("/rules/domain-trust/tls-certificate");
    // slug collision
    expect(resolve(redirects, "/rules/legal/privacy-policy")).toBe("/rules/trust/legal-privacy-policy");
    expect(existsSync(join(DOCS, "rules/trust/legal-privacy-policy.mdx"))).toBe(true);
  });
});

describe("_redirects layout for Cloudflare", () => {
  test("every static rule comes before the first splat rule, and splat rules stay under 100", () => {
    const isDyn = (r: Redirect) => r.source.includes("*") || r.source.includes(":");
    const firstDyn = redirects.findIndex(isDyn);
    expect(redirects.slice(firstDyn).filter((r) => !isDyn(r))).toEqual([]);
    expect(redirects.filter(isDyn).length).toBeLessThanOrEqual(100);
    expect(redirects.filter((r) => !isDyn(r)).length).toBeLessThanOrEqual(2000);
  });
});
