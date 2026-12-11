// domain-trust/dnssec: AD set passes, unset is a notice, an unreachable resolver is not checked.

import { afterEach, describe, expect, test } from "bun:test";

import {
  DOH_ENDPOINT,
  createSystemDnsClient,
  setDomainTrustDnsClient,
} from "../src/domain-trust/dns";
import { checkDnssec, dnssecRule } from "../src/domain-trust/dnssec";
import { fakeDns, siteCtx } from "./helpers/fake-dns";

afterEach(() => setDomainTrustDnsClient(undefined));

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/dns-json" },
  });

describe("domain-trust/dnssec", () => {
  test("AD set passes", async () => {
    const { checks } = await checkDnssec(
      "example.com",
      fakeDns({ dnssec: { authenticated: true } })
    );
    expect(checks.map((c) => [c.name, c.status])).toEqual([["dnssec", "pass"]]);
  });

  test("AD unset is a notice", async () => {
    const { checks } = await checkDnssec(
      "example.com",
      fakeDns({ dnssec: { authenticated: false } })
    );
    expect(checks).toHaveLength(1);
    expect(checks[0]).toMatchObject({
      name: "dnssec-unsigned",
      status: "warn",
    });
    expect(checks[0]!.details).toMatchObject({ level: "notice" });
  });

  test("an unreachable resolver is not checked: never a pass or a finding", async () => {
    const { checks } = await checkDnssec(
      "example.com",
      fakeDns({ dnssec: "error" })
    );
    expect(checks).toHaveLength(1);
    expect(checks[0]).toMatchObject({
      name: "dnssec-not-checked",
      status: "skipped",
      skipReason: "dns-not-checked",
    });
  });

  describe("the DoH client", () => {
    test("asks the Cloudflare resolver for the apex A record as dns-json", async () => {
      let seen: { url: string; accept: string | null } | undefined;
      const client = createSystemDnsClient({
        doh: async (url, init) => {
          seen = { url, accept: new Headers(init.headers).get("accept") };
          return json({ Status: 0, AD: true, Answer: [] });
        },
      });
      const answer = await client.dnssec("example.com");
      expect(answer).toEqual({ kind: "ok", records: { authenticated: true } });
      expect(seen).toEqual({
        url: `${DOH_ENDPOINT}?name=example.com&type=A`,
        accept: "application/dns-json",
      });
      expect(DOH_ENDPOINT).toBe("https://cloudflare-dns.com/dns-query");
    });

    test("AD false reads as unauthenticated", async () => {
      const client = createSystemDnsClient({
        doh: async () => json({ Status: 0, AD: false }),
      });
      expect(await client.dnssec("example.com")).toEqual({
        kind: "ok",
        records: { authenticated: false },
      });
    });

    test.each([
      [
        "a network error",
        async () => {
          throw Object.assign(new Error("boom"), { code: "ECONNREFUSED" });
        },
      ],
      ["an HTTP 503", async () => json({}, 503)],
      ["SERVFAIL", async () => json({ Status: 2 })],
      [
        "a body that is not JSON",
        async () => new Response("<html>", { status: 200 }),
      ],
      ["a null body", async () => json(null)],
    ])("%s is an error, not a verdict", async (_label, doh) => {
      const client = createSystemDnsClient({ doh });
      expect((await client.dnssec("example.com")).kind).toBe("error");
    });

    test("a resolver that never answers times out", async () => {
      const client = createSystemDnsClient({
        timeoutMs: 20,
        doh: (_url, init) =>
          new Promise((_, reject) =>
            init.signal?.addEventListener("abort", () =>
              reject(new Error("aborted"))
            )
          ),
      });
      const started = Date.now();
      const answer = await client.dnssec("example.com");
      expect(answer.kind).toBe("error");
      expect(Date.now() - started).toBeLessThan(1000);
    });
  });

  test("run() queries the apex of the audited host", async () => {
    const dns = fakeDns({ dnssec: { authenticated: true } });
    setDomainTrustDnsClient(dns);
    const result = await dnssecRule.run(siteCtx("www.example.co.uk"));
    expect(result.checks[0]!.name).toBe("dnssec");
    expect(dns.calls).toEqual(["dnssec example.co.uk"]);
  });
});
