// eeat/about-page and eeat/privacy-policy: a candidate path the audit never requested is not checked, not
// missing (#2445).

import {
  CRAWL_STOPPED_SKIP_REASON,
  EXCLUDED_BY_CONFIG_SKIP_REASON,
} from "@squirrelscan/core-contracts";
import { parsePage } from "@squirrelscan/parser";
import { EEAT_PAGE_PATTERNS } from "@squirrelscan/utils/constants";
import { describe, expect, test } from "bun:test";

import type { CheckResult, ParsedPage, Rule, RuleContext } from "../src/types";

import { eeatCandidatePaths } from "../src/discovery-probes";
import { aboutPageRule } from "../src/eeat/about-page";
import { privacyPolicyRule } from "../src/eeat/privacy-policy";

const ORIGIN = "https://shop.example";
const home = parsePage("<html><body><h1>Home</h1></body></html>", `${ORIGIN}/`);

const probe = (path: string, extra: Record<string, unknown>) => ({
  path,
  url: `${ORIGIN}${path}`,
  status: 0,
  contentType: null,
  bodySize: 0,
  looksHtml: false,
  jsonValid: false,
  jsonKeys: [],
  markdownLike: false,
  excerpt: "",
  oauthRegistrationEndpoint: null,
  oauthClientIdMetadataDocumentSupported: null,
  error: null,
  configuredPage: true as const,
  ...extra,
});

function check(
  rule: Rule,
  probes: ReturnType<typeof probe>[],
  options: Record<string, unknown> = {}
): CheckResult {
  const ctx = {
    page: {
      url: `${ORIGIN}/`,
      html: "",
      statusCode: 200,
      loadTime: 0,
      headers: {},
    },
    parsed: home as ParsedPage,
    site: {
      baseUrl: ORIGIN,
      pages: [
        { url: `${ORIGIN}/`, statusCode: 200, parsed: home },
        { url: `${ORIGIN}/blog`, statusCode: 200, parsed: home },
      ],
      robotsTxt: null,
      sitemaps: null,
      wellKnown: { probes },
    },
    options,
  } as unknown as RuleContext;
  const result = rule.run(ctx);
  if (result instanceof Promise) throw new Error("async rule");
  return result.checks[0]!;
}

describe("a candidate path the audit never requested (#2445)", () => {
  for (const [rule, name, configured, builtin] of [
    [aboutPageRule, "eeat/about-page", "/agentur", "/about-us"],
    [
      privacyPolicyRule,
      "eeat/privacy-policy",
      "/policies/privacy-policy",
      "/privacy-policy",
    ],
  ] as const) {
    test(`${name}: an excluded configured path is not checked`, () => {
      const c = check(
        rule,
        [probe(configured, { notRequested: "excluded-by-config" })],
        { paths: [configured] }
      );
      expect(c.status).toBe("skipped");
      expect(c.skipReason).toBe(EXCLUDED_BY_CONFIG_SKIP_REASON);
      expect(c.details).toEqual({
        path: configured,
        reason: "excluded-by-config",
      });
    });

    test(`${name}: an excluded built-in slug is not checked`, () => {
      const c = check(rule, [
        probe(builtin, { notRequested: "excluded-by-config" }),
      ]);
      expect(c.skipReason).toBe(EXCLUDED_BY_CONFIG_SKIP_REASON);
    });

    test(`${name}: a stopped crawl is not checked, with its own reason`, () => {
      const c = check(
        rule,
        [probe(configured, { notRequested: "crawl-stopped" })],
        {
          paths: [configured],
        }
      );
      expect(c.status).toBe("skipped");
      expect(c.skipReason).toBe(CRAWL_STOPPED_SKIP_REASON);
    });

    test(`${name}: a candidate of another rule does not make this one not checked`, () => {
      const c = check(rule, [
        probe("/unrelated", { notRequested: "excluded-by-config" }),
      ]);
      expect(c.status).toBe("warn");
    });
  }
});

describe("eeatCandidatePaths", () => {
  test("names the concrete path of every built-in about and privacy slug", () => {
    const paths = eeatCandidatePaths();
    expect(paths).toContain("/about-us");
    expect(paths).toContain("/privacy_policy");
    const slugs = [...EEAT_PAGE_PATTERNS.about, ...EEAT_PAGE_PATTERNS.privacy];
    expect(new Set(paths).size).toBe(slugs.length);
  });
});
