// ax/archive-indexing — Wayback + Common Crawl presence (cloud, site-scope).
//
// Verifies: graceful skip with no cloud result, skip envelope passthrough,
// warn on Common Crawl absence, warn on Wayback absence, pass when both are
// indexed with fresh captures, and stale-capture warns.

import type { ArchiveIndexingResponse } from "@squirrelscan/core-contracts";

import { describe, expect, test } from "bun:test";

import type { CheckResult, RuleContext } from "../src/types";

import { archiveIndexingRule } from "../src/ax/archive-indexing";
import {
  CLOUD_SITE_KEY,
  type CloudResultEnvelope,
  type CloudResultStore,
} from "../src/cloud";

const NOW = "2026-07-09T00:00:00.000Z";
const FRESH = "2026-06-01T00:00:00.000Z";
const STALE = "2024-01-01T00:00:00.000Z";

function makeCtx(
  envelope?: CloudResultEnvelope<ArchiveIndexingResponse>
): RuleContext {
  const cloudResults: CloudResultStore | undefined = envelope
    ? new Map([
        [
          "archive-indexing",
          new Map([[CLOUD_SITE_KEY, envelope as CloudResultEnvelope]]),
        ],
      ])
    : undefined;
  return { cloudResults, options: {} } as RuleContext;
}

function data(over: Partial<ArchiveIndexingResponse>): ArchiveIndexingResponse {
  return {
    domain: "example.com",
    wayback: { indexed: true, latestCapture: FRESH },
    commonCrawl: {
      indexed: true,
      latestCapture: FRESH,
      source: "CC-MAIN-2026-26",
    },
    capturedAt: NOW,
    cached: false,
    ...over,
  };
}

async function run(ctx: RuleContext): Promise<CheckResult[]> {
  return ((await archiveIndexingRule.run(ctx)) as { checks: CheckResult[] })
    .checks;
}

function byName(checks: CheckResult[], name: string): CheckResult {
  const c = checks.find((x) => x.name === name);
  expect(c).toBeDefined();
  return c!;
}

describe("ax/archive-indexing", () => {
  test("skips gracefully with no cloud result", async () => {
    const checks = await run(makeCtx());
    expect(checks).toHaveLength(1);
    expect(checks[0]?.status).toBe("skipped");
  });

  test("passes a skip envelope through with its reason", async () => {
    const checks = await run(
      makeCtx({ status: "skipped", skipReason: "not-authenticated" })
    );
    expect(checks[0]?.status).toBe("skipped");
    expect(checks[0]?.skipReason).toContain("log");
  });

  test("passes when both archives have fresh captures", async () => {
    const checks = await run(makeCtx({ status: "ok", data: data({}) }));
    expect(byName(checks, "common-crawl-indexed").status).toBe("pass");
    expect(byName(checks, "wayback-archived").status).toBe("pass");
  });

  test("warns when the domain is not in Common Crawl", async () => {
    const checks = await run(
      makeCtx({
        status: "ok",
        data: data({
          commonCrawl: { indexed: false, source: "CC-MAIN-2026-26" },
        }),
      })
    );
    expect(byName(checks, "common-crawl-indexed").status).toBe("warn");
    expect(byName(checks, "wayback-archived").status).toBe("pass");
  });

  test("warns when there is no Wayback snapshot", async () => {
    const checks = await run(
      makeCtx({ status: "ok", data: data({ wayback: { indexed: false } }) })
    );
    expect(byName(checks, "wayback-archived").status).toBe("warn");
  });

  test("warns on a stale (>1y) capture even when indexed", async () => {
    const checks = await run(
      makeCtx({
        status: "ok",
        data: data({
          commonCrawl: {
            indexed: true,
            latestCapture: STALE,
            source: "CC-MAIN-2024-10",
          },
        }),
      })
    );
    expect(byName(checks, "common-crawl-indexed").status).toBe("warn");
  });

  test("reports Wayback and says Common Crawl could not be checked when CC is unknown", async () => {
    const checks = await run(
      makeCtx({
        status: "ok",
        data: data({ commonCrawl: { indexed: false, unknown: true } }),
      })
    );
    expect(byName(checks, "wayback-archived").status).toBe("pass");
    const cc = byName(checks, "common-crawl-indexed");
    expect(cc.status).toBe("skipped");
    expect(cc.message).toContain("Common Crawl could not be checked");
    expect(cc.message).not.toContain("not in the Common Crawl");
    expect(cc.value).toBeUndefined();
  });

  test("reports a Wayback absence next to an unknown Common Crawl", async () => {
    const checks = await run(
      makeCtx({
        status: "ok",
        data: data({
          wayback: { indexed: false },
          commonCrawl: { indexed: false, unknown: true },
        }),
      })
    );
    expect(byName(checks, "wayback-archived").status).toBe("warn");
    expect(byName(checks, "common-crawl-indexed").status).toBe("skipped");
  });

  test("an unknown Wayback side is not claimed as absent", async () => {
    const checks = await run(
      makeCtx({
        status: "ok",
        data: data({ wayback: { indexed: false, unknown: true } }),
      })
    );
    expect(byName(checks, "common-crawl-indexed").status).toBe("pass");
    const wb = byName(checks, "wayback-archived");
    expect(wb.status).toBe("skipped");
    expect(wb.message).not.toContain("no Wayback Machine snapshot");
  });

  test("both sides unknown is the provider-error skip", async () => {
    const checks = await run(
      makeCtx({
        status: "ok",
        data: data({
          wayback: { indexed: false, unknown: true },
          commonCrawl: { indexed: false, unknown: true },
        }),
      })
    );
    const provider = await run(
      makeCtx({ status: "skipped", skipReason: "service-unavailable" })
    );
    expect(checks).toHaveLength(1);
    expect(checks[0]?.name).toBe("archive-indexing");
    expect(checks[0]?.status).toBe("skipped");
    expect(checks[0]?.skipReason).toBe(provider[0]?.skipReason);
  });

  test("a payload without `unknown` still reads as indexed or absent", async () => {
    const checks = await run(
      makeCtx({
        status: "ok",
        data: data({ commonCrawl: { indexed: false } }),
      })
    );
    expect(byName(checks, "common-crawl-indexed").status).toBe("warn");
  });
});
