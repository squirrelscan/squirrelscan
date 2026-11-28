// pub#2430: a 25-page report's full sample was ~4.7 MB (45 MB on a real one) and forced
// the fitter to tier 3. The oversized input was none of the report sections, the entity
// map or the page map: it was `componentOccurrences`, the per-element evidence a link
// rule records for every link it flags. The fold concatenates that list whole and the
// sampler copied it onto every level, counts rows included. The capper now keeps it
// only while it fits one finding's payload, and says so with an `omitted` marker.

import type { CheckResult } from "@squirrelscan/core-contracts";
import type { EntityMap } from "@squirrelscan/core-contracts/entity-map";
import type { PageMap } from "@squirrelscan/core-contracts/page-map";

import { REPORT_LIMITS } from "@squirrelscan/core-contracts/limits";
import { SQLiteStorage } from "@squirrelscan/crawler/storage";
import {
  generateSiteModel,
  writeCrawlToStorage,
} from "@squirrelscan/synthetic-site";
import { byteLength } from "@squirrelscan/utils/bytes";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildEntityMap } from "../src/entity-map";
import { readPublishedPageMap } from "../src/page-map-rows";
import { capReportForPublish, type CappableReport } from "../src/publish-cap";
import {
  getGoldenBaselineConfig,
  run,
  runV1Pipeline,
} from "./helpers/golden-baseline";

const PAGES = 25;
// Generic-text links added to every page: a card grid of "read more" links.
const GENERIC_LINKS_PER_PAGE = 150;
// A report whose whole sample fits the budget, with a class past one finding's payload.
const SMALL_LINKS_PER_PAGE = 3;
/**
 * The ceiling for the fixture's full sample. Measured at about 240 KB with the
 * evidence bounded and 4.7 MB without; 400 KB leaves headroom for rules added later
 * and still fails by a factor of ten if the evidence comes back.
 */
const FULL_SAMPLE_BUDGET_BYTES = 400 * 1024;

const bytesOf = (value: unknown): number => byteLength(JSON.stringify(value));

const dirs: string[] = [];

/** The synthetic site with `linksPerPage` generic-text links added to every page. */
async function buildReport(
  seed: string,
  linksPerPage: number
): Promise<{ report: CappableReport; fullChecks: CheckResult[] }> {
  const model = generateSiteModel({
    seed,
    pageCount: PAGES,
    templateCount: 4,
    minPageSizeBytes: 20_000,
    maxPageSizeBytes: 60_000,
    cleanRatio: 0.35,
  });
  for (const page of model.pages) {
    for (let i = 0; i < linksPerPage; i++)
      page.outgoingLinks.push(
        `/more/${page.path.replaceAll("/", "")}-${i}/read-more`
      );
  }
  const dir = mkdtempSync(join(tmpdir(), "publish-cap-evidence-2430-"));
  dirs.push(dir);
  const { storage, crawlId } = await writeCrawlToStorage(
    model,
    join(dir, "crawl.sqlite")
  );
  try {
    const { report: full } = await runV1Pipeline(
      storage as SQLiteStorage,
      crawlId,
      getGoldenBaselineConfig()
    );
    const pageMap = (await run(
      readPublishedPageMap(
        storage as SQLiteStorage,
        { id: crawlId },
        "http://synthetic.example.com"
      )
    )) as PageMap;
    const entityMap = buildEntityMap(
      model.pages.map((page) => ({
        url: `http://synthetic.example.com${page.path}`,
        raw: JSON.stringify([
          {
            "@context": "https://schema.org",
            "@type": "Organization",
            "@id": "http://synthetic.example.com/#org",
            name: "Synthetic",
          },
        ]),
      })),
      "http://synthetic.example.com"
    ) as EntityMap;
    return {
      report: {
        ...(full as unknown as CappableReport),
        pageMap,
        entityMap,
      },
      fullChecks: Object.values(full.ruleResults).flatMap((r) => r.checks),
    };
  } finally {
    await run(storage.close());
  }
}

let report: CappableReport;
let fullChecks: CheckResult[];
let smallReport: CappableReport;
let smallChecks: CheckResult[];

beforeAll(async () => {
  ({ report, fullChecks } = await buildReport(
    "publish-cap-evidence-2430",
    GENERIC_LINKS_PER_PAGE
  ));
  ({ report: smallReport, fullChecks: smallChecks } = await buildReport(
    "publish-cap-evidence-2430-small",
    SMALL_LINKS_PER_PAGE
  ));
}, 240_000);

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe("publish cap, a 25-page report with a link rule firing on every card (pub#2430)", () => {
  test("the fixture really carries the evidence that was the oversized input", () => {
    const evidence = fullChecks.reduce(
      (sum, check) => sum + bytesOf(check.componentOccurrences ?? []),
      0
    );
    expect(evidence).toBeGreaterThan(2 * 1024 * 1024);
  });

  test("publishes at tier 0 with every class, the entity map and the page map", () => {
    const out = capReportForPublish(report);
    expect(out.detail.tier).toBe(0);
    expect(out.detail.classesReduced).toBeUndefined();
    expect(out.detail.classesDropped).toBeUndefined();
    expect(out.detail.entityMapDropped).toBeUndefined();
    expect(out.detail.pageMapDropped).toBeUndefined();
    expect(out.detail.fullSampleBytes).toBeUndefined();
    expect(out.entityMap).toBeDefined();
    expect(out.pageMap?.stored).toBeGreaterThanOrEqual(PAGES);
    expect(out.pageMap?.truncated).toBe(false);
  });

  test("the published body stays under its byte budget", () => {
    // The bounded full sample: 4.7 MB without the bound.
    const out = capReportForPublish(report);
    expect(out.detail.tier).toBe(0);
    expect(bytesOf(out)).toBeLessThan(FULL_SAMPLE_BUDGET_BYTES);
  });

  test("the class that carried the evidence says it was left out", () => {
    const out = capReportForPublish(report);
    const checks = (out.ruleResults["a11y/link-text"]?.checks ??
      []) as CheckResult[];
    const generic = checks.find((c) => c.name === "link-text-generic");
    expect(generic).toBeDefined();
    expect(generic!.componentOccurrences).toBeUndefined();
    expect(generic!.componentEvidence).toEqual({
      state: "omitted",
      reason: "payload-limit",
      occurrenceCount: PAGES * GENERIC_LINKS_PER_PAGE,
    });
  });
});

describe("publish cap, a report that fits whole keeps its evidence (pub#2430)", () => {
  const genericOf = (checks: CheckResult[]) =>
    checks.find((c) => c.name === "link-text-generic");

  test("the fixture's class carries more evidence than one finding's payload, yet the report fits", () => {
    // One check per page before the fold: the class's evidence is their sum.
    const generic = smallChecks.filter((c) => c.name === "link-text-generic");
    const records = generic.flatMap((c) => c.componentOccurrences ?? []);
    expect(records).toHaveLength(PAGES * SMALL_LINKS_PER_PAGE);
    expect(bytesOf(records)).toBeGreaterThan(REPORT_LIMITS.maxFindingPayload);
  });

  test("it publishes at tier 0 with every occurrence and no marker", () => {
    const out = capReportForPublish(smallReport);
    expect(out.detail.tier).toBe(0);
    expect(out.detail.fullSampleBytes).toBeUndefined();
    const checks = (out.ruleResults["a11y/link-text"]?.checks ??
      []) as CheckResult[];
    const generic = genericOf(checks);
    expect(generic).toBeDefined();
    expect(generic!.componentOccurrences).toHaveLength(
      PAGES * SMALL_LINKS_PER_PAGE
    );
    expect(generic!.componentEvidence).toBeUndefined();
  });

  test("it publishes byte for byte what the unbounded full sample is", () => {
    // A ceiling no body can reach takes the same first attempt, which never
    // bounds a class, so the two bodies match exactly.
    const roomy = capReportForPublish(smallReport, {
      maxBytes: 256 * 1024 * 1024,
    });
    expect(JSON.stringify(capReportForPublish(smallReport))).toBe(
      JSON.stringify(roomy)
    );
    expect(JSON.stringify(roomy)).not.toContain("payload-limit");
  });
});

describe("publish cap evidence bound", () => {
  const occurrence = (i: number) => ({
    pageUrl: `https://example.com/p/${i}`,
    family: { key: "f" },
    variant: { key: "v" },
    element: { locator: `a:${i}` },
    defect: { kind: "link-text-generic" },
  });
  const withEvidence = (
    n: number,
    extra: Partial<CheckResult> = {}
  ): CappableReport => ({
    pages: [],
    ruleResults: {
      "a11y/link-text": {
        meta: {
          id: "a11y/link-text",
          name: "Link text",
          category: "a11y",
          scope: "page",
          severity: "warning",
          weight: 5,
        },
        checks: [
          {
            name: "link-text-generic",
            status: "warn",
            message: "generic",
            pageUrl: "https://example.com/p/0",
            componentOccurrences: Array.from({ length: n }, (_, i) =>
              occurrence(i)
            ) as unknown as CheckResult["componentOccurrences"],
            ...extra,
          },
        ],
      },
    },
  });
  // A ceiling the unbounded sample of 400 records overruns, so the capper bounds each class.
  const TIGHT = { maxBytes: 64 * 1024 };
  const classOf = (out: ReturnType<typeof capReportForPublish>) =>
    (out.ruleResults["a11y/link-text"]!.checks as CheckResult[])[0]!;

  test("evidence that fits one finding's payload is published whole", () => {
    const out = capReportForPublish(withEvidence(5));
    expect(classOf(out).componentOccurrences).toHaveLength(5);
    expect(classOf(out).componentEvidence).toBeUndefined();
  });

  test("evidence past one finding's payload is published whole while the report fits", () => {
    const out = capReportForPublish(withEvidence(400));
    expect(classOf(out).componentOccurrences).toHaveLength(400);
    expect(classOf(out).componentEvidence).toBeUndefined();
  });

  test("evidence past one finding's payload is replaced by a marker once the report does not fit", () => {
    const n = 400;
    const input = withEvidence(n);
    expect(
      bytesOf(
        input.ruleResults["a11y/link-text"]!.checks[0]!.componentOccurrences
      )
    ).toBeGreaterThan(REPORT_LIMITS.maxFindingPayload);
    const out = capReportForPublish(input, TIGHT);
    expect(classOf(out).componentOccurrences).toBeUndefined();
    expect(classOf(out).componentEvidence).toEqual({
      state: "omitted",
      reason: "payload-limit",
      occurrenceCount: n,
    });
  });

  test("a marker the class already carried is added to, not replaced", () => {
    const out = capReportForPublish(
      withEvidence(400, {
        componentEvidence: {
          state: "omitted",
          reason: "page-sample-limit",
          occurrenceCount: 7,
        },
      }),
      TIGHT
    );
    expect(classOf(out).componentEvidence).toEqual({
      state: "omitted",
      reason: "payload-limit",
      occurrenceCount: 407,
    });
  });

  test("site resource evidence is bounded the same way", () => {
    const rows = Array.from({ length: 2000 }, (_, i) => ({
      pageUrl: `https://example.com/p/${i}`,
      kind: "script",
      key: `https://cdn.example.com/${i}.js`,
      source: "src",
    }));
    const input = withEvidence(0);
    input.ruleResults["a11y/link-text"]!.checks[0] = {
      ...input.ruleResults["a11y/link-text"]!.checks[0]!,
      siteResourceOccurrences:
        rows as unknown as CheckResult["siteResourceOccurrences"],
    };
    const out = capReportForPublish(input, TIGHT);
    expect(classOf(out).siteResourceOccurrences).toBeUndefined();
    expect(classOf(out).siteResourceEvidence).toEqual({
      state: "omitted",
      reason: "payload-limit",
      occurrenceCount: 2000,
    });
  });
});
