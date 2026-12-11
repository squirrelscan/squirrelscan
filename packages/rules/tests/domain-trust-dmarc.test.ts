// domain-trust/dmarc: missing warns, a broken record fails, p=none and a missing rua are notices.

import { afterEach, describe, expect, test } from "bun:test";

import { checkDmarc, dmarcRule, parseDmarc } from "../src/domain-trust/dmarc";
import { setDomainTrustDnsClient } from "../src/domain-trust/dns";
import { fakeDns, siteCtx } from "./helpers/fake-dns";

const at = (...records: string[]) =>
  fakeDns({ txt: { "_dmarc.example.com": records } });

afterEach(() => setDomainTrustDnsClient(undefined));

describe("domain-trust/dmarc", () => {
  test("an enforcing policy with a report address passes", async () => {
    const { checks } = await checkDmarc(
      "example.com",
      at("v=DMARC1; p=reject; rua=mailto:dmarc@example.com")
    );
    expect(checks.map((c) => [c.name, c.status])).toEqual([["dmarc", "pass"]]);
  });

  test("no record warns", async () => {
    const { checks } = await checkDmarc("example.com", fakeDns());
    expect(checks).toHaveLength(1);
    expect(checks[0]).toMatchObject({ name: "dmarc-missing", status: "warn" });
    expect(checks[0]!.value).toBe("_dmarc.example.com");
  });

  test("a TXT record at _dmarc that is not DMARC counts as missing", async () => {
    const { checks } = await checkDmarc("example.com", at("hello"));
    expect(checks[0]!.name).toBe("dmarc-missing");
  });

  test("p=none is a notice that recommends quarantine or reject", async () => {
    const { checks } = await checkDmarc(
      "example.com",
      at("v=DMARC1; p=none; rua=mailto:d@example.com")
    );
    expect(checks).toHaveLength(1);
    expect(checks[0]).toMatchObject({
      name: "dmarc-policy-none",
      status: "warn",
    });
    expect(checks[0]!.details).toMatchObject({ level: "notice" });
    expect(checks[0]!.message).toContain("p=quarantine or p=reject");
  });

  test("no rua is a notice", async () => {
    const { checks } = await checkDmarc(
      "example.com",
      at("v=DMARC1; p=quarantine")
    );
    expect(checks.map((c) => [c.name, c.status])).toEqual([
      ["dmarc-no-rua", "warn"],
    ]);
  });

  test("p=none without rua reports both notices", async () => {
    const { checks } = await checkDmarc("example.com", at("v=DMARC1; p=none"));
    expect(checks.map((c) => c.name)).toEqual([
      "dmarc-policy-none",
      "dmarc-no-rua",
    ]);
  });

  test.each([
    ["v=DMARC1; rua=mailto:d@example.com", "p= policy tag is missing"],
    ["v=DMARC1; p=block", "not none, quarantine or reject"],
    ["v=DMARC1; p=reject; pct=150", "pct=150"],
    ["v=DMARC1; p=reject; rua=https://example.com/r", "not a mailto: address"],
    ["v=DMARC1; p=reject; adkim=x", "adkim=x"],
    ["v=DMARC1; p=reject; p=none", "appears twice"],
    ["v=DMARC1; p=reject; garbage", "not a tag=value pair"],
  ])("%s fails as invalid", async (record, reason) => {
    const { checks } = await checkDmarc("example.com", at(record));
    expect(checks).toHaveLength(1);
    expect(checks[0]).toMatchObject({ name: "dmarc-invalid", status: "fail" });
    expect(checks[0]!.message).toContain(reason);
  });

  test("two DMARC records fail", async () => {
    const { checks } = await checkDmarc(
      "example.com",
      at("v=DMARC1; p=none", "v=DMARC1; p=reject")
    );
    expect(checks[0]).toMatchObject({ name: "dmarc-invalid", status: "fail" });
  });

  test("tags are case-insensitive, rua accepts a size limit and several addresses", () => {
    const { problems, tags } = parseDmarc(
      "V=dmarc1; P=Reject; RUA=mailto:a@example.com!10m, mailto:b@example.net"
    );
    expect(problems).toEqual([]);
    expect(tags.get("p")).toBe("Reject");
  });

  test("a failed lookup is not checked, never a missing record", async () => {
    const { checks } = await checkDmarc("example.com", fakeDns({ down: true }));
    expect(checks).toHaveLength(1);
    expect(checks[0]).toMatchObject({
      name: "dmarc-not-checked",
      status: "skipped",
      skipReason: "dns-not-checked",
    });
  });

  test("run() reads the apex's _dmarc name, not the audited subdomain's", async () => {
    const dns = at("v=DMARC1; p=reject; rua=mailto:d@example.com");
    setDomainTrustDnsClient(dns);
    const result = await dmarcRule.run(siteCtx("blog.example.com"));
    expect(result.checks[0]!.name).toBe("dmarc");
    expect(dns.calls).toEqual(["txt _dmarc.example.com"]);
  });

  test("a long hostile value stays bounded", async () => {
    const { checks } = await checkDmarc(
      "example.com",
      at(`v=DMARC1; p=reject; rua=${"mailto:a@b,".repeat(5000)}`)
    );
    expect(checks[0]!.value!.toString().length).toBeLessThanOrEqual(501);
  });
});
