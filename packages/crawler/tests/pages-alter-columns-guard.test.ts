// #921 drift guard: every column any migration adds to `pages` must also be in
// PAGES_ALTER_COLUMNS, so a future `ALTER TABLE pages ADD COLUMN` can't silently
// reintroduce the migration-renumbering gap that made upsertPage throw when
// someone forgets to update the reconciler's self-heal list.
//
// (The zero-success circuit breaker itself is exercised end to end by the
// release-gating cloud e2e — its invalid-site case asserts a fast fail rather
// than a grind. A focused in-harness unit test hit an unrelated store-failure
// edge in the test harness; tracked as a follow-up.)

import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";

describe("PAGES_ALTER_COLUMNS drift guard (#921)", () => {
  test("every 'ALTER TABLE pages ADD COLUMN' in MIGRATIONS is in PAGES_ALTER_COLUMNS", () => {
    const src = readFileSync(
      new URL("../src/storage/sqlite.ts", import.meta.url),
      "utf8"
    );

    // Columns that any migration adds to `pages`.
    const migrationCols = new Set<string>();
    for (const m of src.matchAll(/ALTER TABLE pages ADD COLUMN\s+(\w+)/g)) {
      migrationCols.add(m[1]!);
    }

    // Columns the reconciler self-heals (parsed from the PAGES_ALTER_COLUMNS literal).
    const listBlock = src.match(/PAGES_ALTER_COLUMNS[^[]*\[([\s\S]*?)\];/);
    expect(listBlock).not.toBeNull();
    const reconciledCols = new Set<string>();
    for (const m of listBlock![1]!.matchAll(/name:\s*"(\w+)"/g)) {
      reconciledCols.add(m[1]!);
    }

    expect(migrationCols.size).toBeGreaterThan(0);
    const missing = [...migrationCols].filter((c) => !reconciledCols.has(c));
    expect(missing).toEqual([]);
  });

  // The same gap bit `sitemaps`: DBs recorded at 22 without is_news_sitemap
  // (migration 21) failed every audit at the first sitemap write.
  test("every 'ALTER TABLE sitemaps ADD COLUMN' in MIGRATIONS is in SITEMAPS_ALTER_COLUMNS", () => {
    const src = readFileSync(
      new URL("../src/storage/sqlite.ts", import.meta.url),
      "utf8"
    );

    const migrationCols = new Set<string>();
    for (const m of src.matchAll(/ALTER TABLE sitemaps ADD COLUMN\s+(\w+)/g)) {
      migrationCols.add(m[1]!);
    }

    const listBlock = src.match(/SITEMAPS_ALTER_COLUMNS[^[]*\[([\s\S]*?)\];/);
    expect(listBlock).not.toBeNull();
    const reconciledCols = new Set<string>();
    for (const m of listBlock![1]!.matchAll(/name:\s*"(\w+)"/g)) {
      reconciledCols.add(m[1]!);
    }

    expect(migrationCols.size).toBeGreaterThan(0);
    const missing = [...migrationCols].filter((c) => !reconciledCols.has(c));
    expect(missing).toEqual([]);
  });

  // And `robots_txt`, whose `error` column (migration 23) carries WHY a fetch
  // produced nothing — without it setRobotsTxt throws on a version-collided DB
  // and the crawl fails at its first write (squirrelscan/repo#1733).
  test("every 'ALTER TABLE robots_txt ADD COLUMN' in MIGRATIONS is in ROBOTS_TXT_ALTER_COLUMNS", () => {
    const src = readFileSync(
      new URL("../src/storage/sqlite.ts", import.meta.url),
      "utf8"
    );

    const migrationCols = new Set<string>();
    for (const m of src.matchAll(
      /ALTER TABLE robots_txt ADD COLUMN\s+(\w+)/g
    )) {
      migrationCols.add(m[1]!);
    }

    const listBlock = src.match(/ROBOTS_TXT_ALTER_COLUMNS[^[]*\[([\s\S]*?)\];/);
    expect(listBlock).not.toBeNull();
    const reconciledCols = new Set<string>();
    for (const m of listBlock![1]!.matchAll(/name:\s*"(\w+)"/g)) {
      reconciledCols.add(m[1]!);
    }

    expect(migrationCols.size).toBeGreaterThan(0);
    const missing = [...migrationCols].filter((c) => !reconciledCols.has(c));
    expect(missing).toEqual([]);
  });

  // And `links`: `rate_limited` (migration 24) and `unverified_reason`
  // (migration 34, pub#821) are written by every upsertLink, so a
  // version-collided DB without them fails the whole external-link phase.
  test("every 'ALTER TABLE links ADD COLUMN' in MIGRATIONS is in LINKS_ALTER_COLUMNS", () => {
    const src = readFileSync(
      new URL("../src/storage/sqlite.ts", import.meta.url),
      "utf8"
    );

    const migrationCols = new Set<string>();
    for (const m of src.matchAll(/ALTER TABLE links ADD COLUMN\s+(\w+)/g)) {
      migrationCols.add(m[1]!);
    }

    const listBlock = src.match(/LINKS_ALTER_COLUMNS[^[]*\[([\s\S]*?)\];/);
    expect(listBlock).not.toBeNull();
    const reconciledCols = new Set<string>();
    for (const m of listBlock![1]!.matchAll(/name:\s*"(\w+)"/g)) {
      reconciledCols.add(m[1]!);
    }

    expect(migrationCols.has("unverified_reason")).toBe(true);
    const missing = [...migrationCols].filter((c) => !reconciledCols.has(c));
    expect(missing).toEqual([]);
  });

  // And `site_pages`: `not_evaluated` (migration 49, pub#2099) is written by every
  // upsertSitePages, so a version-collided DB without it fails every smart-audit
  // page write.
  test("every 'ALTER TABLE site_pages ADD COLUMN' in MIGRATIONS is in SITE_PAGES_ALTER_COLUMNS", () => {
    const src = readFileSync(
      new URL("../src/storage/sqlite.ts", import.meta.url),
      "utf8"
    );

    const migrationCols = new Set<string>();
    for (const m of src.matchAll(
      /ALTER TABLE site_pages ADD COLUMN\s+(\w+)/g
    )) {
      migrationCols.add(m[1]!);
    }

    const listBlock = src.match(
      /const SITE_PAGES_ALTER_COLUMNS[^[]*\[([\s\S]*?)\];/
    );
    expect(listBlock).not.toBeNull();
    const reconciledCols = new Set<string>();
    for (const m of listBlock![1]!.matchAll(/name:\s*"(\w+)"/g)) {
      reconciledCols.add(m[1]!);
    }

    expect(migrationCols.has("not_evaluated")).toBe(true);
    const missing = [...migrationCols].filter((c) => !reconciledCols.has(c));
    expect(missing).toEqual([]);
  });

  // And `sitemap_urls`: `images` and `images_truncated` (migration 50, pub#2093) are named by every
  // addSitemapUrls INSERT, so a version-collided DB without them fails the crawl's sitemap write.
  test("every 'ALTER TABLE sitemap_urls ADD COLUMN' in MIGRATIONS is in SITEMAP_URLS_ALTER_COLUMNS", () => {
    const src = readFileSync(
      new URL("../src/storage/sqlite.ts", import.meta.url),
      "utf8"
    );

    const migrationCols = new Set<string>();
    for (const m of src.matchAll(
      /ALTER TABLE sitemap_urls ADD COLUMN\s+(\w+)/g
    )) {
      migrationCols.add(m[1]!);
    }

    const listBlock = src.match(
      /SITEMAP_URLS_ALTER_COLUMNS[^[]*\[([\s\S]*?)\];/
    );
    expect(listBlock).not.toBeNull();
    const reconciledCols = new Set<string>();
    for (const m of listBlock![1]!.matchAll(/name:\s*"(\w+)"/g)) {
      reconciledCols.add(m[1]!);
    }

    expect(migrationCols.has("images")).toBe(true);
    const missing = [...migrationCols].filter((c) => !reconciledCols.has(c));
    expect(missing).toEqual([]);
  });
});
