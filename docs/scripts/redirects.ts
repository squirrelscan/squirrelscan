#!/usr/bin/env bun
/**
 * Permanent redirects for rule pages that moved into the category namespace.
 *
 * A rule's id never changes, and its old docs URL was always `/rules/<id>` (`/rules/core/meta-title`).
 * Its page now lives under its category (`rules/<category>/<slug>.mdx`, the dir its **Category** row
 * links). This script derives every redirect from the pages themselves, so a later rule move only needs
 * the page moved and `bun scripts/redirects.ts --write` run:
 *
 * - per rule whose page is not at `/rules/<id>`: the page, its `.md` twin and its `og` image;
 * - per old category with no hub of its own any more: the hub, and a splat for the rest of its pages
 *   (per-rule lines come first, so a rule that went elsewhere keeps its own line).
 *
 * Output goes to `_redirects` (real 301s on the Cloudflare deploy) between generated markers, and to the
 * `redirects` of docs.json (permanent). Hand-written redirects are kept.
 *
 * Usage: `bun scripts/redirects.ts --check|--write [docs-root]`.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface Redirect {
  source: string;
  destination: string;
}

/**
 * Redirects written by hand. `_redirects` is rendered whole from these plus the generated ones:
 * Cloudflare treats every rule after the first splat as dynamic, and allows only 100 of those
 * (2000 static), so the file puts every static line first and every splat line last.
 */
export const HAND_REDIRECTS: Redirect[] = [
  { source: "/agents", destination: "/developers/agents" },
  { source: "/agents/*", destination: "/developers/agents/:splat" },
  { source: "/entity-map", destination: "/guides/entity-map" },
  { source: "/entity-map.md", destination: "/guides/entity-map.md" },
  { source: "/entity-map/*", destination: "/guides/entity-map/:splat" },
  { source: "/og/entity-map.png", destination: "/og/guides/entity-map.png" },
  { source: "/og/entity-map/*", destination: "/og/guides/entity-map/:splat" },
  { source: "/rules/content/article-toc", destination: "/rules/content" },
  { source: "/rules/third-party", destination: "/cloud/third-party" },
  { source: "/rules/third-party/*", destination: "/cloud/third-party/:splat" },
];
const HAND_SOURCES = new Set(["/rules/content/article-toc", "/rules/third-party", "/rules/third-party/*"]);

interface RulePage {
  id: string;
  dir: string;
  slug: string;
}

export function readRulePages(root: string): RulePage[] {
  const out: RulePage[] = [];
  for (const dir of readdirSync(join(root, "rules"), { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    for (const file of readdirSync(join(root, "rules", dir.name))) {
      if (!file.endsWith(".mdx") || file === "index.mdx") continue;
      const id = /^\|\s*\*\*Rule ID\*\*\s*\|\s*`([^`]+)`/m.exec(readFileSync(join(root, "rules", dir.name, file), "utf8"))?.[1];
      if (id) out.push({ id, dir: dir.name, slug: file.slice(0, -4) });
    }
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

/** Every generated redirect, in the order they must be matched (first match wins). */
export function generateRedirects(root: string): Redirect[] {
  const pages = readRulePages(root);
  const perRule: Redirect[] = [];
  const byPrefix = new Map<string, RulePage[]>();
  for (const page of pages) {
    const prefix = page.id.split("/")[0]!;
    byPrefix.set(prefix, [...(byPrefix.get(prefix) ?? []), page]);
    const name = page.id.slice(prefix.length + 1);
    if (page.dir === prefix && page.slug === name) continue; // not moved
    const from = `/rules/${page.id}`;
    const to = `/rules/${page.dir}/${page.slug}`;
    perRule.push({ source: from, destination: to }, { source: `${from}.md`, destination: `${to}.md` }, { source: `/og${from}.png`, destination: `/og${to}.png` });
  }
  const hubs: Redirect[] = [];
  const splats: Redirect[] = [];
  for (const [prefix, list] of [...byPrefix].sort(([a], [b]) => a.localeCompare(b))) {
    if (existsSync(join(root, "rules", prefix, "index.mdx"))) continue; // the old hub is still a page
    const counts = new Map<string, number>();
    for (const p of list) counts.set(p.dir, (counts.get(p.dir) ?? 0) + 1);
    const home = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]![0];
    hubs.push(
      { source: `/rules/${prefix}`, destination: `/rules/${home}` },
      { source: `/rules/${prefix}.md`, destination: `/rules/${home}.md` },
      { source: `/og/rules/${prefix}.png`, destination: `/og/rules/${home}.png` },
    );
    splats.push(
      { source: `/rules/${prefix}/*`, destination: `/rules/${home}/:splat` },
      { source: `/og/rules/${prefix}/*`, destination: `/og/rules/${home}/:splat` },
    );
  }
  return [...perRule, ...hubs, ...splats];
}

const isDynamic = (r: Redirect): boolean => r.source.includes("*") || r.source.includes(":");

/** The whole `_redirects` file: static rules first, splat rules last (see HAND_REDIRECTS). */
export function renderRedirectsFile(generated: Redirect[]): string {
  const all = [...HAND_REDIRECTS, ...generated];
  const lines = (list: Redirect[]): string[] => list.map((r) => `${r.source} ${r.destination} 301`);
  return [
    "# Generated by `bun scripts/redirects.ts --write`: edit HAND_REDIRECTS or move a page, then regenerate.",
    "# Static rules first, splat rules last: Cloudflare counts every rule after the first splat as dynamic (limit 100).",
    ...lines(all.filter((r) => !isDynamic(r))),
    ...lines(all.filter(isDynamic)),
    "",
  ].join("\n");
}

/** docs.json spells a splat `:slug*`. */
const toJson = (r: Redirect): { source: string; destination: string; permanent: true } => ({
  source: r.source.replace(/\/\*$/, "/:slug*"),
  destination: r.destination.replace(/\/:splat$/, "/:slug*"),
  permanent: true,
});

const isGeneratedSource = (source: string): boolean =>
  (source.startsWith("/rules/") || source === "/rules" || source.startsWith("/og/rules")) && !HAND_SOURCES.has(source.replace(/\/:slug\*$/, "/*"));

export function withGeneratedJson(json: { redirects: Array<{ source: string }> }, redirects: Redirect[]): unknown[] {
  const kept = json.redirects.filter((r) => !isGeneratedSource(r.source));
  return [...kept, ...redirects.map(toJson)];
}

function main(): number {
  const write = process.argv.includes("--write");
  const root = process.argv.find((a, i) => i > 1 && !a.startsWith("--")) ?? join(import.meta.dir, "..");
  const redirects = generateRedirects(root);
  const problems: string[] = [];

  const filePath = join(root, "_redirects");
  const file = readFileSync(filePath, "utf8");
  const nextFile = renderRedirectsFile(redirects);
  if (nextFile !== file) {
    if (write) writeFileSync(filePath, nextFile);
    else problems.push("_redirects: the generated rule redirects are out of date (run: bun scripts/redirects.ts --write)");
  }

  const jsonPath = join(root, "docs.json");
  const jsonText = readFileSync(jsonPath, "utf8");
  const json = JSON.parse(jsonText) as { redirects: Array<{ source: string }> };
  const nextJson = { ...json, redirects: withGeneratedJson(json, redirects) };
  const nextJsonText = `${JSON.stringify(nextJson, null, 2)}\n`;
  if (JSON.stringify(json.redirects) !== JSON.stringify(nextJson.redirects)) {
    if (write) writeFileSync(jsonPath, nextJsonText);
    else problems.push("docs.json: the generated rule redirects are out of date (run: bun scripts/redirects.ts --write)");
  }

  if (problems.length > 0) {
    console.error(problems.join("\n"));
    return 1;
  }
  console.log(write ? `Redirects written (${redirects.length} generated).` : `Redirects: all good (${redirects.length} generated).`);
  return 0;
}

if (import.meta.main) process.exit(main());
