// domain-trust/mx - the MX records of the site's registrable domain
//
// A domain with no MX is not an error (many websites receive no mail), so that is info with the way to say
// so out loud: a null MX (RFC 7505) and an SPF record of `v=spf1 -all`. An MX target that has no A or AAAA
// record cannot accept mail and warns. A failed lookup is "not checked".

import type { DnsClient, MxRecord } from "./dns";

import {
  getDocsUrl,
  type Rule,
  type RuleContext,
  type RuleResult,
} from "../types";
import { bare, lookupFailed, notChecked, resolveTarget } from "./target";

const RULE_ID = "domain-trust/mx";
/** Targets resolved per audit; a domain with more MX records than this is judged on its first by priority. */
const MAX_TARGETS = 10;

/** RFC 7505: a single MX of preference 0 whose target is the root. */
export function isNullMx(records: readonly MxRecord[]): boolean {
  return records.length === 1 && bare(records[0]!.exchange) === "";
}

type TargetState = "resolves" | "missing" | "unknown";

async function targetState(dns: DnsClient, host: string): Promise<TargetState> {
  const [a, aaaa] = await Promise.all([dns.a(host), dns.aaaa(host)]);
  if (a.kind === "ok" || aaaa.kind === "ok") return "resolves";
  if (a.kind === "none" && aaaa.kind === "none") return "missing";
  return "unknown";
}

export async function checkMx(
  apex: string,
  dns: DnsClient
): Promise<RuleResult> {
  const mx = await dns.mx(apex);
  if (mx.kind === "error") return lookupFailed("mx", "MX", mx);

  if (mx.kind === "none") {
    return {
      checks: [
        {
          name: "mx-none",
          status: "info",
          message: `${apex} has no MX record, so it does not receive mail. If that is intended, say so with a null MX (RFC 7505) and an SPF record of "v=spf1 -all" so senders stop retrying and nobody can spoof it`,
          value: apex,
          expected: `MX 0 .  and  TXT "v=spf1 -all"  on ${apex}`,
        },
      ],
    };
  }

  const records = mx.records;
  if (isNullMx(records)) {
    return {
      checks: [
        {
          name: "mx",
          status: "pass",
          message: `${apex} declares a null MX (RFC 7505): it receives no mail`,
          value: "0 .",
          details: { nullMx: true },
        },
      ],
    };
  }

  const targets = [
    ...new Map(
      [...records]
        .sort((x, y) => x.priority - y.priority)
        .map((r) => [bare(r.exchange), r] as const)
    ).values(),
  ].slice(0, MAX_TARGETS);
  const states = await Promise.all(
    targets.map(async (r) => ({
      host: bare(r.exchange),
      state: await targetState(dns, bare(r.exchange)),
    }))
  );
  const missing = states
    .filter((s) => s.state === "missing")
    .map((s) => s.host);
  const resolved = states
    .filter((s) => s.state === "resolves")
    .map((s) => s.host);
  const list = targets
    .map((r) => `${r.priority} ${bare(r.exchange)}`)
    .join(", ");

  if (missing.length > 0) {
    return {
      checks: [
        {
          name: "mx-target-unresolved",
          status: "warn",
          message: `${missing.length === 1 ? "The MX target" : "These MX targets"} ${missing.join(", ")} ${missing.length === 1 ? "has" : "have"} no A or AAAA record, so mail sent there bounces or is delayed`,
          value: list,
          expected:
            "an MX target with an address record, or remove the MX record",
          details: { unresolved: missing, targets: targets.length },
        },
      ],
    };
  }
  if (resolved.length === 0) {
    return {
      checks: [
        notChecked(
          "mx-not-checked",
          "Not checked: the address lookups of the MX targets failed, so they may resolve",
          { targets: targets.length }
        ),
      ],
    };
  }
  return {
    checks: [
      {
        name: "mx",
        status: "pass",
        message: `${apex} has ${records.length} MX ${records.length === 1 ? "record" : "records"} and ${resolved.length === targets.length ? "every target resolves" : `${resolved.length} of ${targets.length} targets resolve (the rest could not be looked up)`}: ${list}`,
        value: list,
        details: { targets: targets.length },
      },
    ],
  };
}

export const mxRule: Rule = {
  meta: {
    id: RULE_ID,
    name: "MX Records",
    description:
      "Checks the MX records of the site's domain: that each target resolves, and that a domain without mail says so",
    solution: `If the domain receives mail, point every MX record at a host that has an A or AAAA record, and remove stale records. If it does not receive mail (a plain website domain), publish a null MX (RFC 7505: MX 0 .) and an SPF record of "v=spf1 -all" so senders stop retrying and nobody can spoof the domain. Docs: ${getDocsUrl(RULE_ID)}`,
    category: "security",
    scope: "site",
    findingScope: "page",
    severity: "warning",
    weight: 3,
    // A dev server or private-network host has no zone of its own to judge (pub#629).
    skipOnPrivateTarget: true,
    checks: [
      { name: "mx-none", outcome: "problem" },
      { name: "mx-target-unresolved", outcome: "problem" },
      {
        name: "mx",
        outcome: "clean",
        clears: ["mx-none", "mx-target-unresolved"],
      },
      { name: "mx-not-applicable", outcome: "skipped" },
      { name: "mx-not-checked", outcome: "skipped" },
    ],
  },

  async run(ctx: RuleContext): Promise<RuleResult> {
    const outcome = resolveTarget(ctx, "mx");
    if (!outcome.ok) return outcome.result;
    return checkMx(outcome.target.apex, outcome.target.dns);
  },
};
