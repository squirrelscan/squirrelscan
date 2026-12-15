// A scripted DNS client for the domain-trust/* tests: no resolver, no network.

import type {
  CaaRecord,
  DnsAnswer,
  DnsClient,
  DnssecVerdict,
  MxRecord,
} from "../../src/domain-trust/dns";
import type { RuleContext } from "../../src/types";

type Entry<T> = T | "error" | undefined;

export interface FakeZone {
  txt?: Record<string, Entry<string[]>>;
  mx?: Record<string, Entry<MxRecord[]>>;
  caa?: Record<string, Entry<CaaRecord[]>>;
  a?: Record<string, Entry<string[]>>;
  aaaa?: Record<string, Entry<string[]>>;
  dnssec?: Entry<DnssecVerdict>;
  /** Every lookup fails, as with no network. */
  down?: boolean;
}

export interface FakeDns extends DnsClient {
  /** Every lookup made, as `type name`, in order. */
  calls: string[];
}

const ERROR: DnsAnswer<never> = {
  kind: "error",
  code: "ETIMEOUT",
  message: "timed out",
};

export function fakeDns(zone: FakeZone = {}): FakeDns {
  const calls: string[] = [];
  const answer = <T>(
    type: string,
    table: Record<string, Entry<T>> | undefined,
    name: string
  ): Promise<DnsAnswer<T>> => {
    calls.push(`${type} ${name}`);
    if (zone.down) return Promise.resolve(ERROR);
    const entry = table?.[name];
    if (entry === "error") return Promise.resolve(ERROR);
    if (entry === undefined) return Promise.resolve({ kind: "none" });
    return Promise.resolve({ kind: "ok", records: entry as T });
  };
  return {
    calls,
    txt: (n) => answer("txt", zone.txt, n),
    mx: (n) => answer("mx", zone.mx, n),
    caa: (n) => answer("caa", zone.caa, n),
    a: (n) => answer("a", zone.a, n),
    aaaa: (n) => answer("aaaa", zone.aaaa, n),
    dnssec: (n) => {
      calls.push(`dnssec ${n}`);
      if (zone.down || zone.dnssec === "error") return Promise.resolve(ERROR);
      if (zone.dnssec === undefined) return Promise.resolve({ kind: "none" });
      return Promise.resolve({ kind: "ok", records: zone.dnssec });
    },
  };
}

/** A site-rule context for `https://<host>/` that may contact other hosts. */
export function siteCtx(
  host = "www.example.com",
  extra: {
    site?: Record<string, unknown>;
    headers?: Record<string, string>;
  } = {}
): RuleContext {
  const url = `https://${host}/`;
  return {
    site: {
      baseUrl: url,
      mayRequestOtherHosts: true,
      pages: [{ url, statusCode: 200, headers: extra.headers ?? {} }],
      ...extra.site,
    },
    options: {},
    page: { url },
    ruleEnabled: () => true,
  } as unknown as RuleContext;
}
