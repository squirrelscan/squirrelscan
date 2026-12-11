// perf/lcp-hints — a preloaded CSS background hero is not a missing preload (#2478).

import { parsePage } from "@squirrelscan/parser";
import { describe, expect, test } from "bun:test";

import type { CheckResult, RuleContext } from "../src/types";

import { lcpHintsRule } from "../src/performance/lcp-hints";

const URL = "https://example.com/";

async function statuses(body: string, head: string): Promise<string[]> {
  const html = `<!DOCTYPE html><html><head><title>T</title>${head}</head><body>${body}</body></html>`;
  const parsed = parsePage(html, URL);
  const ctx: RuleContext = {
    page: { url: URL, html, statusCode: 200, loadTime: 0, headers: {}, parsed },
    parsed,
    options: {},
  };
  const { checks } = (await lcpHintsRule.run(ctx)) as { checks: CheckResult[] };
  return checks.filter((c) => c.name === "lcp-preload").map((c) => c.status);
}

const grid = [1, 2]
  .map((i) => `<img src="/icons/s-${i}.png" width="500" height="500">`)
  .join("");

describe("perf/lcp-hints background hero", () => {
  test("no warning when a high-priority preload matches no img", async () => {
    const s = await statuses(
      grid,
      `<link rel="preload" as="image" href="/hero-bg.webp" fetchpriority="high">`
    );
    expect(s).not.toContain("warn");
  });

  test("still warns for a real hero img with no preload", async () => {
    expect(await statuses(`<img src="/hero.jpg">${grid}`, "")).toContain(
      "warn"
    );
  });
});
