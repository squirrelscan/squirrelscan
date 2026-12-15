// The shared pieces of domain-trust/*: which domain is judged, when no lookup is made, the per-audit cache,
// and the real node:dns client against a local DNS server (no external network).

import { afterEach, describe, expect, test } from "bun:test";

import { rules } from "../src/domain-trust";
import {
  cachedDns,
  createSystemDnsClient,
  joinTxtRecords,
  setDomainTrustDnsClient,
} from "../src/domain-trust/dns";
import { registrableDomain } from "../src/domain-trust/target";
import { clearRequestAsync } from "../src/tools";
import { fakeDns, siteCtx } from "./helpers/fake-dns";

afterEach(() => {
  setDomainTrustDnsClient(undefined);
  clearRequestAsync();
});

const dnsRules = rules.filter((r) => r.meta.id !== "domain-trust/hsts-preload");

describe("which domain is judged", () => {
  test.each([
    ["www.example.com", "example.com"],
    ["example.com", "example.com"],
    ["a.b.example.co.uk", "example.co.uk"],
    ["shop.example.com.au", "example.com.au"],
  ])("%s -> %s", (host, apex) => {
    expect(registrableDomain(host)).toEqual({ apex });
  });

  test.each([
    "localhost",
    "192.0.2.10",
    "intranet",
    "co.uk",
    "someone.github.io",
  ])("%s has no zone of the site owner", (host) => {
    expect("reason" in registrableDomain(host)).toBe(true);
  });

  test("every DNS rule is not applicable for an IP or a hosting subdomain, with no lookup made", async () => {
    const dns = fakeDns();
    setDomainTrustDnsClient(dns);
    for (const rule of dnsRules) {
      for (const host of ["192.0.2.10", "someone.github.io"]) {
        const { checks } = await rule.run(siteCtx(host));
        expect(checks, rule.meta.id).toHaveLength(1);
        expect(checks[0], rule.meta.id).toMatchObject({
          status: "skipped",
          skipReason: "not-applicable",
        });
      }
    }
    expect(dns.calls).toEqual([]);
  });
});

describe("when no lookup is made", () => {
  test("an audit that may not contact other hosts is not checked", async () => {
    for (const rule of dnsRules) {
      const ctx = siteCtx("www.example.com", {
        site: { mayRequestOtherHosts: false },
      });
      const { checks } = await rule.run(ctx);
      expect(checks[0], rule.meta.id).toMatchObject({
        status: "skipped",
        skipReason: "dns-not-checked",
      });
      expect(checks[0]!.details).toMatchObject({
        reason: "external-requests-off",
      });
    }
  });

  test("analyze (no request tool) is not checked", async () => {
    for (const rule of dnsRules) {
      const { checks } = await rule.run(siteCtx("www.example.com"));
      expect(checks[0], rule.meta.id).toMatchObject({
        status: "skipped",
        skipReason: "dns-not-checked",
      });
      expect(checks[0]!.details).toMatchObject({ reason: "analyze-offline" });
    }
  });

  test("a failed lookup is never a finding, for every DNS rule", async () => {
    setDomainTrustDnsClient(fakeDns({ down: true }));
    for (const rule of dnsRules) {
      const { checks } = await rule.run(siteCtx("www.example.com"));
      for (const c of checks) {
        expect(c.status, `${rule.meta.id} ${c.name}`).toBe("skipped");
        expect(c.skipReason).toBe("dns-not-checked");
      }
    }
  });
});

describe("the per-audit cache", () => {
  test("one query per name and type however many rules ask", async () => {
    const dns = fakeDns({ txt: { "example.com": ["v=spf1 -all"] } });
    setDomainTrustDnsClient(dns);
    const ctx = siteCtx("www.example.com");
    for (const rule of rules) await rule.run(ctx);
    const counts = new Map<string, number>();
    for (const c of dns.calls) counts.set(c, (counts.get(c) ?? 0) + 1);
    expect([...counts.entries()].filter(([, n]) => n > 1)).toEqual([]);
    expect(counts.get("mx example.com")).toBe(1);
  });

  test("concurrent lookups share one in-flight query", async () => {
    const dns = fakeDns();
    const cached = cachedDns(dns, {});
    await Promise.all([
      cached.txt("example.com"),
      cached.txt("example.com"),
      cached.txt("example.com"),
    ]);
    expect(dns.calls).toEqual(["txt example.com"]);
  });

  test("a second audit asks again", async () => {
    const dns = fakeDns();
    await cachedDns(dns, {}).txt("example.com");
    await cachedDns(dns, {}).txt("example.com");
    expect(dns.calls).toHaveLength(2);
  });
});

/** A one-answer UDP DNS server: `answers` maps `type name` to TXT strings; anything else is NXDOMAIN. */
async function dnsServer(answers: Record<string, string[]>) {
  const socket = await Bun.udpSocket({
    hostname: "127.0.0.1",
    socket: {
      data(sock, data, port, addr) {
        const buf = Buffer.from(data);
        let i = 12;
        const labels: string[] = [];
        while (buf[i]) {
          labels.push(buf.subarray(i + 1, i + 1 + buf[i]!).toString());
          i += buf[i]! + 1;
        }
        const qEnd = i + 5;
        const type = buf.readUInt16BE(i + 1);
        const name = labels.join(".");
        const txt = type === 16 ? answers[name] : undefined;
        const question = buf.subarray(12, qEnd);
        const records = (txt ?? []).map((t) => {
          const rdata = Buffer.concat([
            Buffer.from([t.length]),
            Buffer.from(t),
          ]);
          const head = Buffer.alloc(12);
          head.writeUInt16BE(0xc00c, 0);
          head.writeUInt16BE(16, 2);
          head.writeUInt16BE(1, 4);
          head.writeUInt32BE(60, 6);
          head.writeUInt16BE(rdata.length, 10);
          return Buffer.concat([head, rdata]);
        });
        const header = Buffer.alloc(12);
        header.writeUInt16BE(buf.readUInt16BE(0), 0);
        // QR, RD, RA; rcode 3 (NXDOMAIN) when the name is unknown, 0 otherwise (NODATA for another type).
        header.writeUInt16BE(0x8180 | (name in answers ? 0 : 3), 2);
        header.writeUInt16BE(1, 4);
        header.writeUInt16BE(records.length, 6);
        sock.send(Buffer.concat([header, question, ...records]), port, addr);
      },
    },
  });
  return { socket, server: `127.0.0.1:${socket.port}` };
}

describe("the system client against a local DNS server", () => {
  test("TXT answers, NXDOMAIN and a dead resolver map to ok, none and error", async () => {
    const { socket, server } = await dnsServer({
      "example.com": ["v=spf1 -all"],
    });
    try {
      const client = createSystemDnsClient({
        servers: [server],
        timeoutMs: 1500,
      });
      expect(await client.txt("example.com")).toEqual({
        kind: "ok",
        records: ["v=spf1 -all"],
      });
      expect(await client.txt("missing.example.com")).toEqual({ kind: "none" });
      // The name exists but holds no MX: NODATA is an absence too.
      expect(await client.mx("example.com")).toEqual({ kind: "none" });
    } finally {
      socket.close();
    }
    const dead = createSystemDnsClient({
      servers: ["127.0.0.1:9"],
      timeoutMs: 300,
    });
    const answer = await dead.txt("example.com");
    expect(answer.kind).toBe("error");
  });
});

describe("TXT records arrive whole", () => {
  const long = "x".repeat(255);

  test("node's shape: the strings of one record are joined", () => {
    expect(joinTxtRecords([[long, "tail"], ["other"]], false)).toEqual([
      `${long}tail`,
      "other",
    ]);
  });

  test("bun's shape: a full 255-byte string continues into the next, a short one ends the record", () => {
    expect(
      joinTxtRecords([["first"], [long], ["tail ~all"], ["other"]], true)
    ).toEqual(["first", `${long}tail ~all`, "other"]);
  });

  test("three strings, and a full string at the very end, do not throw", () => {
    expect(joinTxtRecords([[long], [long], ["end"], [long]], true)).toEqual([
      `${long}${long}end`,
      long,
    ]);
  });
});

describe("an injected resolver does not lift the audit's own limits", () => {
  test("--offline still makes no lookup", async () => {
    const dns = fakeDns({ txt: { "example.com": ["v=spf1 -all"] } });
    setDomainTrustDnsClient(dns);
    for (const rule of dnsRules) {
      const ctx = siteCtx("www.example.com", {
        site: { mayRequestOtherHosts: false },
      });
      const { checks } = await rule.run(ctx);
      expect(checks[0], rule.meta.id).toMatchObject({
        skipReason: "dns-not-checked",
      });
    }
    expect(dns.calls).toEqual([]);
  });
});
