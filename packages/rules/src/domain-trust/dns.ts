// The one DNS helper behind the domain-trust/* rules: TXT, MX, CAA, A and AAAA lookups through
// node:dns/promises, and the DNSSEC verdict through DNS-over-HTTPS (the AD flag needs a validating
// resolver, which the system resolver does not report).
//
// Every lookup answers one of three things, and the rules depend on the difference:
//  - `ok`: records came back.
//  - `none`: the name or the record type definitively does not exist (NXDOMAIN, NODATA). A real absence.
//  - `error`: the resolver timed out or failed (SERVFAIL, refused, no network). Says nothing about the
//    record, so a rule reports "not checked" and never a missing record.
//
// The client is injectable (`DnsClient`) so rule tests need no network, lookups are cached per audit
// (`cachedDns`), and every lookup has a short deadline.

import type { Resolver } from "node:dns/promises";

import { requestAsync } from "../tools";

export type DnsAnswer<T> =
  | { kind: "ok"; records: T }
  | { kind: "none" }
  | { kind: "error"; code: string; message: string };

export interface MxRecord {
  exchange: string;
  priority: number;
}

export interface CaaRecord {
  critical: number;
  /** The tag: `issue`, `issuewild`, `iodef` or anything else the zone publishes. */
  tag: string;
  value: string;
}

export interface DnssecVerdict {
  /** The resolver validated the answer chain (DoH `AD`). False: the zone is unsigned or the chain is not validated. */
  authenticated: boolean;
}

export interface DnsClient {
  /** TXT records, each with its character-strings joined. */
  txt(name: string): Promise<DnsAnswer<string[]>>;
  mx(name: string): Promise<DnsAnswer<MxRecord[]>>;
  caa(name: string): Promise<DnsAnswer<CaaRecord[]>>;
  a(name: string): Promise<DnsAnswer<string[]>>;
  aaaa(name: string): Promise<DnsAnswer<string[]>>;
  /** DNSSEC validation of `name`, asked of a validating resolver over DNS-over-HTTPS. */
  dnssec(name: string): Promise<DnsAnswer<DnssecVerdict>>;
}

/** A short deadline: the rules run inside the site rule budget and must not wait on a dead resolver. */
export const DNS_TIMEOUT_MS = 2000;

/** DoH endpoint of the DNSSEC check. The only host besides DNS that the domain-trust rules contact. */
export const DOH_ENDPOINT = "https://cloudflare-dns.com/dns-query";

/** Resolver errors that mean the name or the record type is not there, rather than "the lookup failed". */
const ABSENT_CODES: ReadonlySet<string> = new Set([
  "ENODATA",
  "ENOTFOUND",
  "NXDOMAIN",
]);

function codeOf(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === "string" && code ? code : "EFAILED";
}

function failure(err: unknown): DnsAnswer<never> {
  const code = codeOf(err);
  if (ABSENT_CODES.has(code)) return { kind: "none" };
  return {
    kind: "error",
    code,
    message: err instanceof Error ? err.message.slice(0, 200) : code,
  };
}

function ok<T>(records: T[]): DnsAnswer<T[]> {
  return records.length > 0 ? { kind: "ok", records } : { kind: "none" };
}

/** Rejects after `ms` so a resolver that never answers cannot stall a rule. */
function withDeadline<T>(
  work: Promise<T>,
  ms: number,
  onTimeout: () => void
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      onTimeout();
      reject(
        Object.assign(new Error("DNS lookup timed out"), { code: "ETIMEOUT" })
      );
    }, ms);
  });
  return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
}

/** The DoH JSON answer, the part the DNSSEC check reads. */
interface DohAnswer {
  Status?: unknown;
  AD?: unknown;
}

/** Fetches a DoH JSON answer. Injectable so the DNSSEC path can be tested without the network. */
export type DohFetch = (url: string, init: RequestInit) => Promise<Response>;

export interface SystemDnsOptions {
  timeoutMs?: number;
  /** Resolver addresses (`127.0.0.1:5353`), for a test against a local DNS server. Default: the system's. */
  servers?: string[];
  /** The HTTP tool for DoH. Defaults to the audit's own request tool. */
  doh?: DohFetch;
}

/** A TXT character-string is at most 255 bytes, so a longer record (an SPF list, a 2048-bit DKIM key) arrives in pieces. */
const TXT_CHUNK_BYTES = 255;

/**
 * One string per TXT record, its character-strings joined. Node returns a record as one array of its
 * strings. Bun (1.4) returns every string as a record of its own, so a record over 255 bytes would reach
 * the rules cut off after its first string and an SPF record would lose its `all` term. Under Bun a
 * string of exactly 255 bytes is therefore taken to continue into the string after it. The only record
 * this joins wrongly is a separate one that follows a record of exactly 255 bytes.
 */
export function joinTxtRecords(
  records: readonly (readonly string[])[],
  stringsArriveSeparately = typeof Bun !== "undefined"
): string[] {
  if (!stringsArriveSeparately) return records.map((parts) => parts.join(""));
  const out: string[] = [];
  let open = false;
  for (const string of records.flat()) {
    if (open) out[out.length - 1] += string;
    else out.push(string);
    open = Buffer.byteLength(string) >= TXT_CHUNK_BYTES;
  }
  return out;
}

/** The real client: node:dns for the records, DNS-over-HTTPS for the DNSSEC verdict. */
export function createSystemDnsClient(
  options: SystemDnsOptions = {}
): DnsClient {
  const timeoutMs = options.timeoutMs ?? DNS_TIMEOUT_MS;
  const doh: DohFetch = options.doh ?? ((url, init) => requestAsync(url, init));

  async function lookup<T>(
    run: (resolver: Resolver) => Promise<T[]>
  ): Promise<DnsAnswer<T[]>> {
    let resolver: Resolver;
    try {
      // Loaded on first use: a runtime without node:dns (an edge worker) can still load every rule,
      // and the lookup fails there as "not checked".
      const { Resolver: NodeResolver } = await import("node:dns/promises");
      resolver = new NodeResolver({ timeout: timeoutMs, tries: 1 });
      if (options.servers) resolver.setServers(options.servers);
    } catch (err) {
      return {
        kind: "error",
        code: "EUNAVAILABLE",
        message:
          err instanceof Error
            ? err.message.slice(0, 200)
            : "node:dns is unavailable",
      };
    }
    try {
      return ok(
        await withDeadline(run(resolver), timeoutMs, () => resolver.cancel())
      );
    } catch (err) {
      return failure(err);
    }
  }

  return {
    txt: (name) =>
      lookup(async (r) => joinTxtRecords(await r.resolveTxt(name))),
    mx: (name) =>
      lookup(async (r) =>
        (await r.resolveMx(name)).map((m) => ({
          exchange: m.exchange,
          priority: m.priority,
        }))
      ),
    caa: (name) =>
      lookup(async (r) =>
        (await r.resolveCaa(name)).flatMap((record) => {
          // node returns one object per record, keyed by its tag: { critical, issue: "letsencrypt.org" }.
          const { critical, ...tags } = record as unknown as Record<
            string,
            unknown
          >;
          return Object.entries(tags).flatMap(([tag, value]) =>
            typeof value === "string"
              ? [{ critical: Number(critical) || 0, tag, value }]
              : []
          );
        })
      ),
    a: (name) => lookup((r) => r.resolve4(name)),
    aaaa: (name) => lookup((r) => r.resolve6(name)),
    async dnssec(name) {
      const url = `${DOH_ENDPOINT}?name=${encodeURIComponent(name)}&type=A`;
      const controller = new AbortController();
      try {
        const res = await withDeadline(
          doh(url, {
            headers: { accept: "application/dns-json" },
            signal: controller.signal,
          }),
          timeoutMs,
          () => controller.abort()
        );
        if (!res.ok) {
          return {
            kind: "error",
            code: `HTTP_${res.status}`,
            message: `DoH answered HTTP ${res.status}`,
          };
        }
        const body = (await withDeadline(res.json(), timeoutMs, () =>
          controller.abort()
        )) as DohAnswer | null;
        // Status 0 is NOERROR. Anything else (SERVFAIL on a broken chain, NXDOMAIN) is not a verdict on
        // whether the zone is signed, so it is a gap, not a notice.
        if (!body || typeof body !== "object" || body.Status !== 0) {
          return {
            kind: "error",
            code: `RCODE_${String((body as DohAnswer | null)?.Status)}`,
            message: "the DoH resolver gave no usable answer",
          };
        }
        return { kind: "ok", records: { authenticated: body.AD === true } };
      } catch (err) {
        return {
          kind: "error",
          code: codeOf(err),
          message:
            err instanceof Error ? err.message.slice(0, 200) : "DoH failed",
        };
      }
    },
  };
}

// A test (or an embedder with its own resolver) swaps the client for the whole process.
let override: DnsClient | undefined;

/** Replaces the DNS client the rules use. Pass `undefined` to restore the system client. */
export function setDomainTrustDnsClient(client: DnsClient | undefined): void {
  override = client;
}

export function hasDnsClientOverride(): boolean {
  return override !== undefined;
}

const caches = new WeakMap<object, WeakMap<DnsClient, DnsClient>>();

/**
 * `client` with every lookup memoised for one audit. `scope` is any object that lives exactly as long as
 * the audit (the site pass's `ruleEnabled` function), so six rules asking for the same MX record send one
 * query, and a second audit in the same process asks again. In-flight lookups are shared too.
 */
export function cachedDns(client: DnsClient, scope: object): DnsClient {
  let perClient = caches.get(scope);
  if (!perClient) {
    perClient = new WeakMap();
    caches.set(scope, perClient);
  }
  const existing = perClient.get(client);
  if (existing) return existing;

  const memo = new Map<string, Promise<unknown>>();
  const remember = <T>(key: string, run: () => Promise<T>): Promise<T> => {
    let hit = memo.get(key) as Promise<T> | undefined;
    if (!hit) {
      hit = run();
      memo.set(key, hit);
    }
    return hit;
  };
  const wrapped: DnsClient = {
    txt: (name) => remember(`txt ${name}`, () => client.txt(name)),
    mx: (name) => remember(`mx ${name}`, () => client.mx(name)),
    caa: (name) => remember(`caa ${name}`, () => client.caa(name)),
    a: (name) => remember(`a ${name}`, () => client.a(name)),
    aaaa: (name) => remember(`aaaa ${name}`, () => client.aaaa(name)),
    dnssec: (name) => remember(`dnssec ${name}`, () => client.dnssec(name)),
  };
  perClient.set(client, wrapped);
  return wrapped;
}

/** The client a rule should use for this audit: the override or the system client, cached per audit. */
export function dnsFor(scope: object): DnsClient {
  return cachedDns(override ?? systemClient(), scope);
}

let system: DnsClient | undefined;
function systemClient(): DnsClient {
  system ??= createSystemDnsClient();
  return system;
}
