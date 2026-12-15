// domain-trust/spf: one SPF record, never +all or ?all, within 10 lookups; a failed lookup is not checked.

import { afterEach, describe, expect, test } from "bun:test";

import { setDomainTrustDnsClient } from "../src/domain-trust/dns";
import {
  allQualifier,
  checkSpf,
  isSpfRecord,
  spfRule,
  spfTerms,
} from "../src/domain-trust/spf";
import { fakeDns, siteCtx } from "./helpers/fake-dns";

const MX = [{ exchange: "mx.example.com", priority: 10 }];

afterEach(() => setDomainTrustDnsClient(undefined));

describe("domain-trust/spf", () => {
  test("a single ~all record within the limit passes", async () => {
    const dns = fakeDns({
      txt: {
        "example.com": [
          "v=spf1 include:_spf.mail.example.net ~all",
          "google-site-verification=x",
        ],
      },
      mx: { "example.com": MX },
    });
    const { checks } = await checkSpf("example.com", dns);
    expect(checks.map((c) => [c.name, c.status])).toEqual([["spf", "pass"]]);
    expect(checks[0]!.message).toContain("~all");
  });

  test("no SPF record warns", async () => {
    const dns = fakeDns({
      txt: { "example.com": ["something else"] },
      mx: { "example.com": MX },
    });
    const { checks } = await checkSpf("example.com", dns);
    expect(checks).toHaveLength(1);
    expect(checks[0]).toMatchObject({ name: "spf-missing", status: "warn" });
    expect(checks[0]!.message).not.toContain("v=spf1 -all");
  });

  test("no SPF and no MX suggests the null record", async () => {
    const { checks } = await checkSpf("example.com", fakeDns());
    expect(checks[0]).toMatchObject({ name: "spf-missing", status: "warn" });
    expect(checks[0]!.message).toContain('"v=spf1 -all"');
    expect(checks[0]!.expected).toContain("v=spf1 -all");
  });

  test.each(["v=spf1 +all", "v=spf1 all", "v=spf1 ?all", "v=spf1 mx ?all"])(
    "%s fails as permissive",
    async (record) => {
      const dns = fakeDns({
        txt: { "example.com": [record] },
        mx: { "example.com": MX },
      });
      const { checks } = await checkSpf("example.com", dns);
      expect(checks.map((c) => [c.name, c.status])).toEqual([
        ["spf-permissive", "fail"],
      ]);
    }
  );

  test("-all and ~all are not permissive", () => {
    expect(allQualifier("v=spf1 -all")).toBe("-");
    expect(allQualifier("v=spf1 ~all")).toBe("~");
    expect(allQualifier("v=spf1 a")).toBeUndefined();
  });

  test("two SPF records fail", async () => {
    const dns = fakeDns({
      txt: { "example.com": ["v=spf1 a -all", "v=spf1 mx -all"] },
      mx: { "example.com": MX },
    });
    const { checks } = await checkSpf("example.com", dns);
    expect(checks.map((c) => [c.name, c.status])).toEqual([
      ["spf-multiple", "fail"],
    ]);
  });

  test("more than 10 lookups warns, counted through include chains", async () => {
    const includes = Array.from(
      { length: 4 },
      (_, i) => `include:i${i}.example.net`
    ).join(" ");
    const txt: Record<string, string[]> = {
      "example.com": [`v=spf1 ${includes} a mx ~all`],
    };
    // Each include costs one lookup and carries three more: 4 + 2 + 4 * 3 = 18.
    for (let i = 0; i < 4; i++)
      txt[`i${i}.example.net`] = ["v=spf1 a mx exists:%{i}.x.example.net -all"];
    const dns = fakeDns({ txt, mx: { "example.com": MX } });
    const { checks } = await checkSpf("example.com", dns);
    expect(checks).toHaveLength(1);
    expect(checks[0]).toMatchObject({
      name: "spf-too-many-lookups",
      status: "warn",
    });
    expect((checks[0]!.details as { lookups: number }).lookups).toBeGreaterThan(
      10
    );
  });

  test("exactly 10 lookups passes", async () => {
    const terms = Array.from(
      { length: 10 },
      (_, i) => `a:h${i}.example.net`
    ).join(" ");
    const dns = fakeDns({
      txt: { "example.com": [`v=spf1 ${terms} -all`] },
      mx: { "example.com": MX },
    });
    const { checks } = await checkSpf("example.com", dns);
    expect(checks[0]).toMatchObject({ name: "spf", status: "pass" });
    expect(checks[0]!.message).toContain("10 of 10");
  });

  test("an include loop terminates", async () => {
    const dns = fakeDns({
      txt: {
        "example.com": ["v=spf1 include:a.example.net -all"],
        "a.example.net": ["v=spf1 include:example.com -all"],
      },
      mx: { "example.com": MX },
    });
    const { checks } = await checkSpf("example.com", dns);
    expect(checks[0]).toMatchObject({ name: "spf", status: "pass" });
  });

  test("an include that cannot be read does not fail the rule", async () => {
    const dns = fakeDns({
      txt: {
        "example.com": ["v=spf1 include:down.example.net -all"],
        "down.example.net": "error",
      },
      mx: { "example.com": MX },
    });
    const { checks } = await checkSpf("example.com", dns);
    expect(checks[0]).toMatchObject({ name: "spf", status: "pass" });
    expect(checks[0]!.message).toContain("at least");
  });

  test("a macro include is counted but not followed", () => {
    expect(spfTerms("v=spf1 include:%{d}._spf.example.net -all")).toEqual([
      { lookup: true },
    ]);
  });

  test("a domain with no MX and a real SPF record gets the null-record suggestion as info", async () => {
    const dns = fakeDns({
      txt: { "example.com": ["v=spf1 include:_spf.mail.example.net ~all"] },
    });
    const { checks } = await checkSpf("example.com", dns);
    expect(checks.map((c) => [c.name, c.status])).toEqual([
      ["spf-null-suggestion", "info"],
      ["spf", "pass"],
    ]);
  });

  test("v=spf1 -all with no MX needs no suggestion", async () => {
    const dns = fakeDns({ txt: { "example.com": ["v=spf1 -all"] } });
    const { checks } = await checkSpf("example.com", dns);
    expect(checks.map((c) => c.name)).toEqual(["spf"]);
  });

  test("a failed MX lookup suggests nothing", async () => {
    const dns = fakeDns({
      txt: { "example.com": ["v=spf1 a ~all"] },
      mx: { "example.com": "error" },
    });
    const { checks } = await checkSpf("example.com", dns);
    expect(checks.map((c) => c.name)).toEqual(["spf"]);
  });

  test("a failed TXT lookup is not checked, never a missing record", async () => {
    const { checks } = await checkSpf("example.com", fakeDns({ down: true }));
    expect(checks).toHaveLength(1);
    expect(checks[0]).toMatchObject({
      name: "spf-not-checked",
      status: "skipped",
      skipReason: "dns-not-checked",
    });
  });

  test("a record that merely starts with v=spf10 is not SPF", () => {
    expect(isSpfRecord("v=spf10 a")).toBe(false);
    expect(isSpfRecord("V=SPF1 a")).toBe(true);
    expect(isSpfRecord("v=spf1")).toBe(true);
  });

  test("run() judges the apex of the audited host", async () => {
    const dns = fakeDns({
      txt: { "example.com": ["v=spf1 a -all"] },
      mx: { "example.com": MX },
    });
    setDomainTrustDnsClient(dns);
    const result = await spfRule.run(siteCtx("www.example.com"));
    expect(result.checks[0]!.name).toBe("spf");
    expect(dns.calls).toContain("txt example.com");
    expect(dns.calls.some((c) => c.includes("www."))).toBe(false);
  });
});
