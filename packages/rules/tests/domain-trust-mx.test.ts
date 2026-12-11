// domain-trust/mx: no MX is info, an unresolvable target warns, a failed lookup is not checked.

import { describe, expect, test } from "bun:test";

import { checkMx, isNullMx } from "../src/domain-trust/mx";
import { fakeDns } from "./helpers/fake-dns";

const mx = (...hosts: [number, string][]) => ({
  "example.com": hosts.map(([priority, exchange]) => ({ priority, exchange })),
});

describe("domain-trust/mx", () => {
  test("targets that resolve pass", async () => {
    const dns = fakeDns({
      mx: mx([10, "mx1.example.net."], [20, "mx2.example.net"]),
      a: { "mx1.example.net": ["192.0.2.1"] },
      aaaa: { "mx2.example.net": ["2001:db8::1"] },
    });
    const { checks } = await checkMx("example.com", dns);
    expect(checks.map((c) => [c.name, c.status])).toEqual([["mx", "pass"]]);
    expect(checks[0]!.message).toContain("every target resolves");
  });

  test("no MX is info and points to null MX and SPF -all", async () => {
    const { checks } = await checkMx("example.com", fakeDns());
    expect(checks).toHaveLength(1);
    expect(checks[0]).toMatchObject({ name: "mx-none", status: "info" });
    expect(checks[0]!.message).toContain("RFC 7505");
    expect(checks[0]!.message).toContain("v=spf1 -all");
  });

  test("a null MX passes without resolving anything", async () => {
    const dns = fakeDns({ mx: mx([0, ""]) });
    const { checks } = await checkMx("example.com", dns);
    expect(checks[0]).toMatchObject({
      name: "mx",
      status: "pass",
      details: { nullMx: true },
    });
    expect(dns.calls).toEqual(["mx example.com"]);
    expect(isNullMx([{ exchange: ".", priority: 0 }])).toBe(true);
    expect(
      isNullMx([
        { exchange: "", priority: 0 },
        { exchange: "a.example.net", priority: 5 },
      ])
    ).toBe(false);
  });

  test("a target with neither A nor AAAA warns and names it", async () => {
    const dns = fakeDns({
      mx: mx([10, "mx1.example.net"], [20, "gone.example.net"]),
      a: { "mx1.example.net": ["192.0.2.1"] },
    });
    const { checks } = await checkMx("example.com", dns);
    expect(checks).toHaveLength(1);
    expect(checks[0]).toMatchObject({
      name: "mx-target-unresolved",
      status: "warn",
    });
    expect(checks[0]!.message).toContain("gone.example.net");
    expect(checks[0]!.message).not.toContain("mx1.example.net");
  });

  test("a target whose address lookups failed is not called unresolved", async () => {
    const dns = fakeDns({
      mx: mx([10, "mx1.example.net"]),
      a: { "mx1.example.net": "error" },
      aaaa: { "mx1.example.net": "error" },
    });
    const { checks } = await checkMx("example.com", dns);
    expect(checks[0]).toMatchObject({
      name: "mx-not-checked",
      status: "skipped",
      skipReason: "dns-not-checked",
    });
  });

  test("one target failing to resolve a lookup and another resolving passes and says so", async () => {
    const dns = fakeDns({
      mx: mx([10, "mx1.example.net"], [20, "mx2.example.net"]),
      a: { "mx1.example.net": ["192.0.2.1"], "mx2.example.net": "error" },
      aaaa: { "mx2.example.net": "error" },
    });
    const { checks } = await checkMx("example.com", dns);
    expect(checks[0]).toMatchObject({ name: "mx", status: "pass" });
    expect(checks[0]!.message).toContain("1 of 2");
  });

  test("duplicate targets are looked up once and the list is capped", async () => {
    const many = Array.from(
      { length: 30 },
      (_, i) => [i, `mx${i}.example.net`] as [number, string]
    );
    const dns = fakeDns({ mx: mx(...many, [99, "mx0.example.net"]) });
    await checkMx("example.com", dns);
    expect(dns.calls.filter((c) => c.startsWith("a ")).length).toBe(10);
  });

  test("a failed MX lookup is not checked, never 'no MX'", async () => {
    const { checks } = await checkMx("example.com", fakeDns({ down: true }));
    expect(checks).toHaveLength(1);
    expect(checks[0]).toMatchObject({
      name: "mx-not-checked",
      status: "skipped",
      skipReason: "dns-not-checked",
    });
  });
});
