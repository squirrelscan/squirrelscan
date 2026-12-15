// domain-trust/hsts-preload: header-based eligibility only; no HSTS at all is left to security/hsts.

import { describe, expect, test } from "bun:test";

import {
  hstsPreload,
  hstsPreloadRule,
  parseHsts,
} from "../src/domain-trust/hsts-preload";
import { siteCtx } from "./helpers/fake-dns";

const run = (
  header: string | undefined,
  extra: Parameters<typeof siteCtx>[1] = {}
) =>
  hstsPreload(
    siteCtx("www.example.com", {
      ...extra,
      headers:
        header === undefined ? {} : { "strict-transport-security": header },
    })
  ).checks;

describe("domain-trust/hsts-preload", () => {
  test("max-age >= 1 year with includeSubDomains and preload passes", () => {
    const checks = run("max-age=63072000; includeSubDomains; preload");
    expect(checks.map((c) => [c.name, c.status])).toEqual([
      ["hsts-preload", "pass"],
    ]);
  });

  test("exactly one year passes, directives are case-insensitive", () => {
    expect(run("Max-Age=31536000; IncludeSubDomains; Preload")[0]!.status).toBe(
      "pass"
    );
  });

  test("a short max-age is a notice with the exact header to set", () => {
    const [check] = run("max-age=15768000; includeSubDomains; preload");
    expect(check).toMatchObject({
      name: "hsts-preload-ineligible",
      status: "warn",
    });
    expect(check!.message).toContain("under the 31536000");
    expect(check!.expected).toBe(
      "Strict-Transport-Security: max-age=63072000; includeSubDomains; preload"
    );
    expect(check!.details).toMatchObject({ level: "notice" });
  });

  test("a missing preload names only what is missing", () => {
    const [check] = run("max-age=31536000; includeSubDomains");
    expect(check!.message).toContain("preload is missing");
    expect(check!.message).not.toContain("includeSubDomains is missing");
    expect(check!.message).not.toContain("max-age is");
  });

  test("a missing includeSubDomains is reported", () => {
    const [check] = run("max-age=63072000; preload");
    expect(check!.message).toContain("includeSubDomains is missing");
  });

  test("a longer max-age is kept in the suggested header", () => {
    const [check] = run("max-age=94608000");
    expect(check!.expected).toBe(
      "Strict-Transport-Security: max-age=94608000; includeSubDomains; preload"
    );
  });

  test("no HSTS header at all is not applicable, left to security/hsts", () => {
    const [check] = run(undefined);
    expect(check).toMatchObject({
      name: "hsts-preload-not-applicable",
      status: "skipped",
      skipReason: "not-applicable",
    });
    expect(check!.message).toContain("security/hsts");
  });

  test.each([
    "max-age=0",
    "includeSubDomains; preload",
    "max-age=abc; preload",
  ])("an unusable header (%s) is left to security/hsts too", (header) => {
    expect(run(header)[0]).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
    });
  });

  test("a plain HTTP homepage is not applicable", () => {
    const ctx = siteCtx("www.example.com");
    (ctx.site!.pages[0] as { url: string }).url = "http://www.example.com/";
    expect(hstsPreload(ctx).checks[0]).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
    });
  });

  test("stored pages without recorded headers are not checked, not 'no HSTS'", () => {
    const ctx = siteCtx("www.example.com");
    (ctx.site!.pages[0] as { headersRecorded?: boolean }).headersRecorded =
      false;
    expect(hstsPreload(ctx).checks[0]).toMatchObject({
      name: "hsts-preload-not-checked",
      status: "skipped",
      skipReason: "headers-not-recorded",
    });
  });

  test("no crawled page is not applicable", () => {
    const ctx = siteCtx("www.example.com", { site: { pages: [] } });
    expect(hstsPreload(ctx).checks[0]).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
    });
  });

  test("it reads the homepage only, whatever other pages send", () => {
    const ctx = siteCtx("www.example.com", {
      headers: {
        "strict-transport-security":
          "max-age=63072000; includeSubDomains; preload",
      },
    });
    ctx.site!.pages.push({
      url: "https://www.example.com/b",
      statusCode: 200,
      headers: {},
    } as never);
    expect(hstsPreload(ctx).checks[0]!.status).toBe("pass");
  });

  test("it makes no request: run() is synchronous and needs no DNS or network", () => {
    const result = hstsPreloadRule.run(siteCtx("www.example.com"));
    expect(result instanceof Promise).toBe(false);
  });

  test("parseHsts bounds the max-age digits", () => {
    expect(parseHsts(`max-age=${"9".repeat(5000)}`).maxAge).toBeUndefined();
    expect(parseHsts('max-age="31536000"').maxAge).toBe(31536000);
  });
});
