// domain-trust/caa: no CAA is a notice, a CAA set passes and lists its issuers.

import { describe, expect, test } from "bun:test";

import { caaRule, checkCaa, issuerOf } from "../src/domain-trust/caa";
import { fakeDns } from "./helpers/fake-dns";

const caa = (tag: string, value: string) => ({ critical: 0, tag, value });

describe("domain-trust/caa", () => {
  test("a record on the apex passes and lists issuers", async () => {
    const dns = fakeDns({
      caa: {
        "example.com": [
          caa("issue", "letsencrypt.org; accounts=1"),
          caa("issue", "pki.goog"),
          caa("issuewild", "digicert.com"),
          caa("iodef", "mailto:sec@example.com"),
        ],
      },
    });
    const { checks } = await checkCaa("www.example.com", "example.com", dns);
    expect(checks.map((c) => [c.name, c.status])).toEqual([["caa", "pass"]]);
    expect(checks[0]!.message).toContain(
      "Allowed issuers: letsencrypt.org, pki.goog"
    );
    expect(checks[0]!.message).toContain("Wildcard issuers: digicert.com");
    expect(dns.calls.sort()).toEqual([
      "caa example.com",
      "caa www.example.com",
    ]);
  });

  test("a record on the audited host wins over the apex", async () => {
    const dns = fakeDns({
      caa: {
        "www.example.com": [caa("issue", "sectigo.com")],
        "example.com": [caa("issue", "letsencrypt.org")],
      },
    });
    const { checks } = await checkCaa("www.example.com", "example.com", dns);
    expect(checks[0]!.message).toContain("www.example.com");
    expect(checks[0]!.message).toContain("sectigo.com");
  });

  test("no CAA anywhere is a notice", async () => {
    const { checks } = await checkCaa(
      "www.example.com",
      "example.com",
      fakeDns()
    );
    expect(checks).toHaveLength(1);
    expect(checks[0]).toMatchObject({ name: "caa-missing", status: "warn" });
    expect(checks[0]!.details).toMatchObject({ level: "notice" });
    expect(checks[0]!.message).toContain("any certificate authority");
  });

  test("an audited apex is looked up once", async () => {
    const dns = fakeDns();
    await checkCaa("example.com", "example.com", dns);
    expect(dns.calls).toEqual(["caa example.com"]);
  });

  test("an empty issue value says issuance is forbidden", async () => {
    const dns = fakeDns({ caa: { "example.com": [caa("issue", ";")] } });
    const { checks } = await checkCaa("example.com", "example.com", dns);
    expect(checks[0]).toMatchObject({ name: "caa", status: "pass" });
    expect(checks[0]!.message).toContain("forbidden");
    expect(issuerOf(";")).toBeUndefined();
  });

  test("a set with only iodef passes but says it restricts nothing", async () => {
    const dns = fakeDns({
      caa: { "example.com": [caa("iodef", "mailto:a@example.com")] },
    });
    const { checks } = await checkCaa("example.com", "example.com", dns);
    expect(checks[0]!.message).toContain("does not restrict");
  });

  test("a failed lookup with nothing found is not checked", async () => {
    const dns = fakeDns({ caa: { "www.example.com": "error" } });
    const { checks } = await checkCaa("www.example.com", "example.com", dns);
    expect(checks[0]).toMatchObject({
      name: "caa-not-checked",
      status: "skipped",
      skipReason: "dns-not-checked",
    });
  });

  test("a record found beats a failed lookup of the other name", async () => {
    const dns = fakeDns({
      caa: {
        "www.example.com": "error",
        "example.com": [caa("issue", "letsencrypt.org")],
      },
    });
    const { checks } = await checkCaa("www.example.com", "example.com", dns);
    expect(checks[0]).toMatchObject({ name: "caa", status: "pass" });
  });

  test("it is a notice-level rule", () => {
    expect(caaRule.meta.severity).toBe("info");
  });
});
