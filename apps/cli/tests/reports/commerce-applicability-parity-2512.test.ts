// #2512: the CLI and the cloud must decide Commerce applicability from the same evidence. This
// drives the real CLI path (reconstructReport, with the options the audit controller passes, and
// with none as `squirrel report` does) and the cloud's engine path (generateReportFromStorage).

import type {
  CrawlMetadata,
  PageRecord,
} from "@squirrelscan/core-contracts/storage";

import { generateReportFromStorage } from "@squirrelscan/audit-engine";
import { loadAllRules, type RuleRunResult } from "@squirrelscan/rules";
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";

import { SQLiteStorage } from "@/crawler/storage/sqlite";
import { reconstructReport } from "@/reports/reconstruct";

import { isolateSquirrelHome } from "../helpers/scratch-squirrel-home";

isolateSquirrelHome("commerce-applicability-parity-2512");

const SITE = "https://example.com";

function run<A>(effect: Effect.Effect<A, unknown, never>): Promise<A> {
  return Effect.runPromise(Effect.orDie(effect));
}

const STATS = {
  pagesTotal: 5,
  pagesFetched: 5,
  pagesFailed: 0,
  pagesSkipped: 0,
  pagesUnchanged: 0,
  linksTotal: 0,
  imagesTotal: 0,
  bytesTotal: 0,
  avgLoadTimeMs: 0,
};

function page(path: string, status = 200): PageRecord {
  const url = `${SITE}${path}`;
  const html = "<html><head><title>T</title></head><body>T</body></html>";
  return {
    url,
    normalizedUrl: url,
    finalUrl: url,
    depth: 0,
    status,
    contentType: "text/html",
    sizeBytes: html.length,
    loadTimeMs: 1,
    fetchedAt: 1,
    etag: null,
    lastModified: null,
    contentHash: path,
    html,
    parsedData: null,
    headers: {
      contentType: "text/html",
      contentEncoding: null,
      cacheControl: null,
      vary: null,
      etag: null,
      server: null,
      lastModified: null,
      link: null,
      serverTiming: null,
      age: null,
      xCache: null,
      cfCacheStatus: null,
      xVercelCache: null,
      altSvc: null,
      acceptRanges: null,
    },
    securityHeaders: {
      hsts: null,
      csp: null,
      xFrameOptions: null,
      xContentTypeOptions: null,
      referrerPolicy: null,
      permissionsPolicy: null,
      xRobotsTag: null,
    },
  };
}

// A Shopify storefront whose crawl holds no Product data and no cart URL.
async function storedAudit(extraPages: Array<[string, number]> = []) {
  const store = new SQLiteStorage(":memory:");
  await run(store.init());
  const crawlId = await run(
    store.createCrawl({
      baseUrl: SITE,
      originalUrl: SITE,
      startedAt: 1,
      status: "analyzed",
      config: { maxPages: 5 } as CrawlMetadata["config"],
      stats: STATS,
    })
  );
  await run(store.upsertPage(crawlId, page("/")));
  await run(store.upsertPage(crawlId, page("/about")));
  for (const [path, status] of extraPages) {
    await run(store.upsertPage(crawlId, page(path, status)));
  }
  await run(
    store.saveRuleResults(crawlId, `${SITE}/`, "core/meta-title", [
      { name: "title-present", status: "pass", message: "Title present" },
    ])
  );
  await run(
    store.saveRuleResults(crawlId, `${SITE}/`, "ax/commerce-readiness", [
      { name: "commerce", status: "fail", message: "No checkout signals" },
    ])
  );
  return { store, crawlId };
}

// The same two rule results the stored crawl holds, as the cloud's engine hands them over.
function cloudRuleResults(): Map<string, RuleRunResult> {
  const rules = loadAllRules();
  const pageUrl = `${SITE}/`;
  const result = (id: string, status: "pass" | "fail", name: string) => ({
    meta: rules.get(id)!.meta,
    checks: [{ name, status, message: name, pageUrl }],
  });
  return new Map([
    ["core/meta-title", result("core/meta-title", "pass", "title-present")],
    [
      "ax/commerce-readiness",
      result("ax/commerce-readiness", "fail", "commerce"),
    ],
  ]);
}

const categories = (r: {
  healthScore?: { categories: Array<{ category: string }> };
}) => (r.healthScore?.categories ?? []).map((c) => c.category).sort();

describe("CLI and cloud agree on Commerce applicability (#2512)", () => {
  test("a detected Shopify makes Commerce apply on the CLI audit path, the report path and the cloud path", async () => {
    const { store, crawlId } = await storedAudit();
    const technologies = [{ id: "shopify" }];

    // Audit controller: passes the detected technologies.
    const audit = await run(
      reconstructReport(store, crawlId, undefined, { technologies })
    );
    expect(categories(audit)).toContain("commerce");

    // `squirrel report` later: no options, reads what the audit stored.
    const meta = await run(store.getCrawl(crawlId));
    await run(
      store.updateCrawl(crawlId, {
        stats: {
          ...meta!.stats,
          commerceInputs: { technologyIds: ["shopify"] },
        },
      })
    );
    const regenerated = await run(reconstructReport(store, crawlId));
    expect(regenerated.healthScore?.overall ?? null).toBe(
      audit.healthScore?.overall ?? null
    );
    expect(categories(regenerated)).toEqual(categories(audit));

    // Cloud: the engine path with the same evidence.
    const cloud = await run(
      generateReportFromStorage(store, crawlId, {
        pageResults: new Map(),
        pageRuleResults: new Map(),
        siteResults: [],
        siteRuleResults: new Map(),
        ruleResultsMap: cloudRuleResults(),
        parsedPages: new Map(),
        resourceSizes: { css: [], images: [] },
        sitemapUrlStatuses: [],
        commerce: { technologies, urls: [`${SITE}/`, `${SITE}/about`] },
      })
    );
    expect(cloud.healthScore?.overall ?? null).toBe(
      audit.healthScore?.overall ?? null
    );
    expect(categories(cloud)).toEqual(categories(audit));
  });

  test("without the inputs the same crawl leaves Commerce out (the old CLI behaviour)", async () => {
    const { store, crawlId } = await storedAudit();
    const bare = await run(reconstructReport(store, crawlId));
    expect(categories(bare)).not.toContain("commerce");
    const withTech = await run(
      reconstructReport(store, crawlId, undefined, {
        technologies: [{ id: "shopify" }],
      })
    );
    expect(withTech.healthScore?.overall ?? null).not.toBe(
      bare.healthScore?.overall ?? null
    );
  });

  test("a stored 404 /cart is not a cart", async () => {
    const { store, crawlId } = await storedAudit([["/cart", 404]]);
    const r = await run(reconstructReport(store, crawlId));
    expect(categories(r)).not.toContain("commerce");
  });
});
