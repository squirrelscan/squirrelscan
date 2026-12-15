// #2428: a `tag-attr` detector may carry `requires`, a literal every match contains. A page whose HTML lacks it (compared
// without case) skips the pass over the page's tags. Synthetic fingerprints isolate the gate from real signatures.

import { describe, expect, test } from "bun:test";

import type { TechFingerprint } from "../src";

import { detectTechnologies } from "../src";

const fp = (requires?: string): TechFingerprint => ({
  id: "gate-probe",
  name: "Gate probe",
  category: "analytics",
  detectors: [
    {
      type: "tag-attr",
      tags: ["script", "img"],
      attrs: ["src", "srcset"],
      pattern: /^(?:https?:)?\/\/cdn\.example\.com\/probe/i,
      tokens: true,
      ...(requires ? { requires } : {}),
    },
  ],
});
const page = (body: string) =>
  `<!doctype html><html><head><title>t</title></head><body>${body}</body></html>`;
const found = (html: string, requires?: string): boolean =>
  detectTechnologies({ url: "https://example.com/", headers: {}, html }, [
    fp(requires),
  ]).some((t) => t.id === "gate-probe");

describe("tag-attr requires gate", () => {
  test("a page without the literal skips the detector even though the pattern matches", () => {
    const html = page(
      '<script src="https://cdn.example.com/probe.js"></script>'
    );
    // Control: the same page matches with no gate, so the gate alone causes the miss.
    expect(found(html)).toBe(true);
    expect(found(html, "zz-absent-literal")).toBe(false);
  });

  test("the literal in a different case still matches", () => {
    const html = page(
      '<script src="https://CDN.EXAMPLE.COM/PROBE.js"></script>'
    );
    expect(found(html, "cdn.example.com")).toBe(true);
    expect(found(html, "CdN.ExAmPlE.CoM")).toBe(true);
  });

  test("a srcset token and a protocol-relative src still match", () => {
    const srcset = page(
      '<img srcset="/small.png 1x, https://cdn.example.com/probe.png 2x">'
    );
    expect(found(srcset, "cdn.example.com")).toBe(true);
    const proto = page('<script src="//cdn.example.com/probe.js"></script>');
    expect(found(proto, "cdn.example.com")).toBe(true);
  });
});
