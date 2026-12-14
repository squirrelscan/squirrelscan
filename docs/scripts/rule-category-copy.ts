#!/usr/bin/env bun
/**
 * The category boilerplate on every rule page, kept in step with the rule's category.
 *
 * A rule page names its category in three places that are written from its **Category** row (the display name and
 * the hub id the page links, rule categories v2): the "Disable all <Category> rules" config example (whose glob is
 * `<category id>/*`), the closing "<Category> findings ship in every audit" line, and the "What the <Category>
 * section looks like on a real site" caption. When a rule moves category, or a category is renamed, this
 * regenerates them, so no page keeps an old name.
 *
 * Usage: `bun scripts/rule-category-copy.ts --check|--write [docs-root]`.
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";


interface Category {
  id: string;
  name: string;
}

export function categoryOf(source: string): Category | null {
  const m = /^\|\s*\*\*Category\*\*\s*\|\s*\[([^\]]+)\]\(\/rules\/([a-z0-9-]+)\)/m.exec(source);
  return m ? { name: m[1]!, id: m[2]! } : null;
}

/** `source` with its category boilerplate written from `category`. */
export function withCategoryCopy(source: string, category: Category): string {
  const { id, name } = category;
  // "On-page SEO rules" is a phrase the docs copy check bans: say the category, not the rules.
  const heading = id === "onpage" ? `### Disable the whole ${name} category` : `### Disable all ${name} rules`;
  return source
    .replace(
      /^### Disable (?:all .+? rules|the whole .+? category)\n(\s*```toml squirrel\.toml\n\[rules\]\ndisable = \[")[a-z0-9-]+(\/\*"\])/m,
      (_m, a: string, b: string) => `${heading}\n${a}${id}${b}`,
    )
    .replace(/^(?:[A-Z][^\n]*?) findings ship in every audit next to the ([^\n]*?) rules\./m, (m) =>
      m
        .replace(/^[^\n]*? findings ship/, `${name} findings ship`)
        .replace(/core SEO/g, "on-page SEO")
        .replace(/the SEO, performance/, "the performance, SEO"),
    )
    .replace(/What the (?!report )[^\n]*? section looks like on a real site\./g, `What the ${name} section looks like on a real site.`)
    .replace(/(open the) [^\n]*? (section of the report\.)/g, `$1 ${name} $2`)
    .replace(/\b((?:lowest|highest) in the) [^\n.]*? (category\b)/g, `$1 ${name} $2`);
}

function main(): number {
  const write = process.argv.includes("--write");
  const root = process.argv.find((a, i) => i > 1 && !a.startsWith("--")) ?? join(import.meta.dir, "..");
  const problems: string[] = [];
  for (const dir of readdirSync(join(root, "rules"), { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    for (const file of readdirSync(join(root, "rules", dir.name))) {
      if (!file.endsWith(".mdx") || file === "index.mdx") continue;
      const path = join(root, "rules", dir.name, file);
      const source = readFileSync(path, "utf8");
      const category = categoryOf(source);
      if (!category) continue;
      const next = withCategoryCopy(source, category);
      if (next === source) continue;
      if (write) writeFileSync(path, next);
      else problems.push(`rules/${dir.name}/${file}: category copy is out of date for ${category.name}`);
    }
  }
  if (problems.length > 0) {
    console.error(`${problems.join("\n")}\n\n${problems.length} page(s): run \`bun scripts/rule-category-copy.ts --write\``);
    return 1;
  }
  console.log(write ? "Rule category copy written." : "Rule category copy: all good.");
  return 0;
}

if (import.meta.main) process.exit(main());
