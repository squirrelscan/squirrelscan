// repo#1885: the CLI builds every report with reconstructReport, so the rule
// meta's findingScope has to survive it or the page guards never fire.

import type { CrawlMetadata } from "@squirrelscan/core-contracts/storage";

import { expect, test } from "bun:test";
import { Effect } from "effect";

import { SQLiteStorage } from "@/crawler/storage/sqlite";
import { reconstructReport } from "@/reports/reconstruct";

const SITE = "https://example.com";

function run<A>(effect: Effect.Effect<A, unknown, never>): Promise<A> {
  return Effect.runPromise(Effect.orDie(effect));
}

test("reconstructReport keeps findingScope and leaves meta unchanged without it", async () => {
  const store = new SQLiteStorage(":memory:");
  await run(store.init());
  const crawlId = await run(
    store.createCrawl({
      baseUrl: SITE,
      originalUrl: SITE,
      startedAt: 1,
      status: "analyzed",
      config: { maxPages: 1 } as CrawlMetadata["config"],
      stats: {
        pagesTotal: 1,
        pagesFetched: 1,
        pagesFailed: 0,
        pagesSkipped: 0,
        pagesUnchanged: 0,
        linksTotal: 0,
        imagesTotal: 0,
        bytesTotal: 0,
        avgLoadTimeMs: 0,
      },
    })
  );
  await run(
    store.saveRuleResults(crawlId, `${SITE}/`, "core/meta-title", [
      { name: "title-present", status: "fail", message: "Title missing" },
    ])
  );
  // Not a registry rule: takes the fallback meta, which has no findingScope.
  await run(
    store.saveRuleResults(crawlId, `${SITE}/`, "crawl/asset-fetch-degraded", [
      { name: "degraded", status: "warn", message: "cut short" },
    ])
  );

  const report = await run(reconstructReport(store, crawlId));
  expect(report.ruleResults["core/meta-title"]?.meta.findingScope).toBe("page");
  const fallback = report.ruleResults["crawl/asset-fetch-degraded"];
  expect(fallback).toBeDefined();
  expect(fallback!.meta).not.toHaveProperty("findingScope");
});
