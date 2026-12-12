// perf/lcp-fetchpriority — hero image eager without fetchpriority/preload (#701).

import { parsePage } from "@squirrelscan/parser";
import { describe, expect, test } from "bun:test";

import type { CheckResult, RuleContext } from "../src/types";

import { lcpFetchpriorityRule } from "../src/performance/lcp-fetchpriority";

const URL = "https://example.com/";

function makeCtx(bodyOrDoc: string, head = ""): RuleContext {
  const html = `<!DOCTYPE html><html><head><title>T</title>${head}</head><body>${bodyOrDoc}</body></html>`;
  const parsed = parsePage(html, URL);
  return {
    page: { url: URL, html, statusCode: 200, loadTime: 0, headers: {}, parsed },
    parsed,
    options: {},
  };
}

async function run(ctx: RuleContext): Promise<CheckResult> {
  const checks = (
    (await lcpFetchpriorityRule.run(ctx)) as { checks: CheckResult[] }
  ).checks;
  expect(checks).toHaveLength(1);
  return checks[0] as CheckResult;
}

describe("perf/lcp-fetchpriority", () => {
  test("warns: eager hero without fetchpriority or preload", async () => {
    const c = await run(makeCtx(`<img src="/hero.jpg" alt="hero">`));
    expect(c.status).toBe("warn");
    expect(c.items?.[0]?.id).toBe("/hero.jpg");
  });

  test("passes: fetchpriority='high' present", async () => {
    const c = await run(makeCtx(`<img src="/hero.jpg" fetchpriority="high">`));
    expect(c.status).toBe("pass");
  });

  test("passes: preload as=image matches src", async () => {
    const c = await run(
      makeCtx(
        `<img src="/hero.jpg">`,
        `<link rel="preload" as="image" href="/hero.jpg">`
      )
    );
    expect(c.status).toBe("pass");
  });

  test("passes: responsive preload imagesrcset matches src", async () => {
    const c = await run(
      makeCtx(
        `<img src="/hero-800.jpg">`,
        `<link rel="preload" as="image" imagesrcset="/hero-400.jpg 400w, /hero-800.jpg 800w">`
      )
    );
    expect(c.status).toBe("pass");
  });

  test("warns: preload for a DIFFERENT image does not cover the hero", async () => {
    const c = await run(
      makeCtx(
        `<img src="/hero.jpg">`,
        `<link rel="preload" as="image" href="/other.jpg">`
      )
    );
    expect(c.status).toBe("warn");
  });

  test("info: no eager content image", async () => {
    const c = await run(makeCtx(`<p>no images</p>`));
    expect(c.status).toBe("info");
  });

  test("info: only lazy images (deferred to lazy rules)", async () => {
    const c = await run(makeCtx(`<img src="/hero.jpg" loading="lazy">`));
    expect(c.status).toBe("info");
  });

  test("skips header logo, flags the body hero", async () => {
    const c = await run(
      makeCtx(
        `<header><img src="/logo.png"></header><main><img src="/hero.jpg"></main>`
      )
    );
    expect(c.status).toBe("warn");
    expect(c.items?.[0]?.id).toBe("/hero.jpg");
  });

  test("skips data URI, svg, and tiny declared images", async () => {
    const c = await run(
      makeCtx(
        `<img src="data:image/png;base64,AAAA"><img src="/icon.svg"><img src="/badge.png" width="40" height="40">`
      )
    );
    // Only non-content candidates → no candidate found.
    expect(c.status).toBe("info");
  });

  test("skips tracking pixel by src pattern", async () => {
    const c = await run(
      makeCtx(
        `<img src="/tracking-pixel.gif"><main><img src="/hero.jpg"></main>`
      )
    );
    expect(c.status).toBe("warn");
    expect(c.items?.[0]?.id).toBe("/hero.jpg");
  });

  test("passes: candidate's own srcset variant is preloaded", async () => {
    const c = await run(
      makeCtx(
        `<img src="/hero-400.jpg" srcset="/hero-400.jpg 400w, /hero-800.jpg 800w">`,
        `<link rel="preload" as="image" imagesrcset="/hero-800.jpg 800w">`
      )
    );
    expect(c.status).toBe("pass");
  });

  test("info: small declared content image is not the LCP candidate", async () => {
    const c = await run(
      makeCtx(`<main><img src="/thumb.jpg" width="200" height="150"></main>`)
    );
    expect(c.status).toBe("info");
  });

  test("warns: large declared content image is a candidate", async () => {
    const c = await run(
      makeCtx(`<main><img src="/hero.jpg" width="1200" height="700"></main>`)
    );
    expect(c.status).toBe("warn");
  });

  const grid = [1, 2, 3]
    .map((i) => `<img src="/icons/service-${i}.png" width="500" height="500">`)
    .join("");

  test("passes: preloaded CSS background hero, then a grid of 500px icons", async () => {
    const c = await run(
      makeCtx(
        `<section style="background-image:url(/hero-bg.webp)"></section>${grid}`,
        `<link rel="preload" as="image" href="/hero-bg.webp" fetchpriority="high">`
      )
    );
    expect(c.status).toBe("pass");
    expect(c.message).toBe("Hero is a preloaded background image");
  });

  test("warns: preload without fetchpriority does not clear an unrelated img", async () => {
    const c = await run(
      makeCtx(grid, `<link rel="preload" as="image" href="/hero-bg.webp">`)
    );
    expect(c.status).toBe("warn");
  });

  test("warns: real hero img still checked when nothing is preloaded", async () => {
    const c = await run(makeCtx(`<img src="/hero.jpg">${grid}`));
    expect(c.status).toBe("warn");
    expect(c.items?.[0]?.id).toBe("/hero.jpg");
  });

  const hi = (h: string) =>
    `<link rel="preload" as="image" href="${h}" fetchpriority="high">`;

  test("warns: high preload of a header logo is not a background hero", async () => {
    const c = await run(
      makeCtx(
        `<header><img src="/logo.png" width="100" height="40"></header><img src="/hero.jpg" width="1600" height="900">${grid}`,
        hi("/logo.png")
      )
    );
    expect(c.status).toBe("warn");
  });

  test("warns: high preload of a lazy image is not a background hero", async () => {
    const c = await run(
      makeCtx(
        `<img src="/hero.jpg" width="1600" height="900"><img src="/below.jpg" loading="lazy" width="800" height="600">`,
        hi("/below.jpg")
      )
    );
    expect(c.status).toBe("warn");
  });

  test("warns: high preload of a 5th eager image is not a background hero", async () => {
    const imgs = [1, 2, 3, 4, 5]
      .map((n) => `<img src="/i${n}.jpg" width="900" height="600">`)
      .join("");
    const c = await run(makeCtx(imgs, hi("/i5.jpg")));
    expect(c.status).toBe("warn");
  });

  test("keeps the hero's own fetchpriority message over the background one", async () => {
    const c = await run(
      makeCtx(`<img src="/hero.jpg" fetchpriority="high">`, hi("/other.jpg"))
    );
    expect(c.message).toBe("Hero image has fetchpriority='high'");
  });
});
