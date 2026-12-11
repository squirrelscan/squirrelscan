// domain-trust/dkim: a key at a common selector passes; none found is info only, never a failure.

import { describe, expect, test } from "bun:test";

import {
  DKIM_SELECTORS,
  checkDkim,
  dkimRule,
  hasDkimKey,
} from "../src/domain-trust/dkim";
import { fakeDns } from "./helpers/fake-dns";

const KEY =
  "v=DKIM1; k=rsa; p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQC3QEKyU1fSma0axspqYK5iAj+54lsAg4qRRCnpKK68hawSd8zpsDz77ntGCR0X2mHVvkf0evfzMp3LdKJ";

describe("domain-trust/dkim", () => {
  test("probes the ten common selectors under _domainkey", async () => {
    const dns = fakeDns();
    await checkDkim("example.com", dns);
    expect(dns.calls.sort()).toEqual(
      DKIM_SELECTORS.map((s) => `txt ${s}._domainkey.example.com`).sort()
    );
    expect(DKIM_SELECTORS).toHaveLength(10);
  });

  test("a key at one selector passes and names it", async () => {
    const dns = fakeDns({ txt: { "google._domainkey.example.com": [KEY] } });
    const { checks } = await checkDkim("example.com", dns);
    expect(checks.map((c) => [c.name, c.status])).toEqual([["dkim", "pass"]]);
    expect(checks[0]!.message).toContain("google");
  });

  test("keys at several selectors are all listed", async () => {
    const dns = fakeDns({
      txt: {
        "selector1._domainkey.example.com": [KEY],
        "selector2._domainkey.example.com": [KEY],
      },
    });
    const { checks } = await checkDkim("example.com", dns);
    expect(checks[0]!.details).toMatchObject({
      selectors: ["selector1", "selector2"],
    });
  });

  test("none found is info, says selectors cannot be enumerated, and never warns or fails", async () => {
    const { checks } = await checkDkim("example.com", fakeDns());
    expect(checks).toHaveLength(1);
    expect(checks[0]).toMatchObject({
      name: "dkim-no-selector-found",
      status: "info",
    });
    expect(checks[0]!.message).toContain("cannot be listed");
    expect(checks[0]!.message).toContain("does not mean");
  });

  test("a revoked key (empty p=) does not count", async () => {
    const dns = fakeDns({
      txt: { "default._domainkey.example.com": ["v=DKIM1; p="] },
    });
    const { checks } = await checkDkim("example.com", dns);
    expect(checks[0]!.status).toBe("info");
    expect(hasDkimKey("v=DKIM1; p=")).toBe(false);
    expect(hasDkimKey(KEY)).toBe(true);
  });

  test("an unrelated TXT record at a selector name does not count", async () => {
    const dns = fakeDns({
      txt: { "mail._domainkey.example.com": ["hello world"] },
    });
    expect((await checkDkim("example.com", dns)).checks[0]!.status).toBe(
      "info"
    );
  });

  test("a key found wins over probes that failed", async () => {
    const dns = fakeDns({
      txt: {
        "k1._domainkey.example.com": [KEY],
        "k2._domainkey.example.com": "error",
      },
    });
    expect((await checkDkim("example.com", dns)).checks[0]).toMatchObject({
      name: "dkim",
      status: "pass",
    });
  });

  test("some probes failing and none found is still info", async () => {
    const dns = fakeDns({ txt: { "k2._domainkey.example.com": "error" } });
    const { checks } = await checkDkim("example.com", dns);
    expect(checks[0]).toMatchObject({
      name: "dkim-no-selector-found",
      status: "info",
    });
    expect(checks[0]!.details).toMatchObject({ lookupsFailed: 1 });
  });

  test("every probe failing is not checked", async () => {
    const { checks } = await checkDkim("example.com", fakeDns({ down: true }));
    expect(checks[0]).toMatchObject({
      name: "dkim-not-checked",
      status: "skipped",
      skipReason: "dns-not-checked",
    });
  });

  test("the rule never emits a warn or fail on any input", async () => {
    for (const zone of [
      {},
      { down: true },
      { txt: { "s1._domainkey.example.com": ["junk"] } },
    ]) {
      const { checks } = await checkDkim("example.com", fakeDns(zone));
      for (const c of checks) expect(["warn", "fail"]).not.toContain(c.status);
    }
    expect(dkimRule.meta.id).toBe("domain-trust/dkim");
  });
});
