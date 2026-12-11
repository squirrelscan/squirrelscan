// domain-trust/dnssec - whether a validating resolver authenticates the site's domain
//
// One DNS-over-HTTPS query for the apex's A record to a validating resolver. The AD (authenticated data)
// flag says the resolver verified the DNSSEC chain. AD unset is a notice: the zone is unsigned, or the
// chain is not complete. A resolver that cannot be reached, or answers with an error, is "not checked":
// never a pass and never a finding.

import type { DnsClient } from "./dns";

import {
  getDocsUrl,
  type Rule,
  type RuleContext,
  type RuleResult,
} from "../types";
import { lookupFailed, resolveTarget } from "./target";

const RULE_ID = "domain-trust/dnssec";

export async function checkDnssec(
  apex: string,
  dns: DnsClient
): Promise<RuleResult> {
  const answer = await dns.dnssec(apex);
  if (answer.kind === "error")
    return lookupFailed("dnssec", "DNS-over-HTTPS", answer);
  if (answer.kind === "none") {
    return lookupFailed("dnssec", "DNS-over-HTTPS", {
      kind: "error",
      code: "NODATA",
      message: "no answer",
    });
  }

  if (answer.records.authenticated) {
    return {
      checks: [
        {
          name: "dnssec",
          status: "pass",
          message: `A validating resolver authenticates ${apex} (DNSSEC AD flag set)`,
          value: apex,
        },
      ],
    };
  }
  return {
    checks: [
      {
        name: "dnssec-unsigned",
        status: "warn",
        message: `A validating resolver did not authenticate ${apex} (DNSSEC AD flag not set): the zone is not signed, or its DS record is missing at the registrar, so DNS answers for it can be forged`,
        value: apex,
        expected: "a signed zone with the DS record published at the registrar",
        details: { level: "notice" },
      },
    ],
  };
}

export const dnssecRule: Rule = {
  meta: {
    id: RULE_ID,
    name: "DNSSEC",
    description:
      "Checks that a validating resolver authenticates the site's domain with DNSSEC (queried over DNS-over-HTTPS)",
    solution: `Enable DNSSEC signing at your DNS host, then publish the DS record it gives you at your domain registrar. Until both are done, validating resolvers cannot tell a forged answer from a real one. Most registrars and managed DNS hosts offer it as one switch. Docs: ${getDocsUrl(RULE_ID)}`,
    category: "security",
    scope: "site",
    findingScope: "page",
    severity: "info",
    weight: 2,
    // A dev server or private-network host has no zone of its own to judge (pub#629).
    skipOnPrivateTarget: true,
    checks: [
      { name: "dnssec-unsigned", outcome: "problem" },
      { name: "dnssec", outcome: "clean", clears: ["dnssec-unsigned"] },
      { name: "dnssec-not-applicable", outcome: "skipped" },
      { name: "dnssec-not-checked", outcome: "skipped" },
    ],
  },

  async run(ctx: RuleContext): Promise<RuleResult> {
    const outcome = resolveTarget(ctx, "dnssec");
    if (!outcome.ok) return outcome.result;
    return checkDnssec(outcome.target.apex, outcome.target.dns);
  },
};
