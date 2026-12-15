// domain-trust/caa - Certification Authority Authorization records
//
// A CAA set limits which certificate authorities may issue for the name. It is read where a CA reads it:
// at the audited host first, then at the registrable domain. Without one, any CA may issue, which is a
// notice, not a fault. A failed lookup, with nothing found elsewhere, is "not checked".

import type { CaaRecord, DnsClient } from "./dns";

import {
  getDocsUrl,
  type Rule,
  type RuleContext,
  type RuleResult,
} from "../types";
import { lookupFailed, resolveTarget } from "./target";

const RULE_ID = "domain-trust/caa";

/** The CA named by an `issue`/`issuewild` value: `letsencrypt.org; accounts=1` gives `letsencrypt.org`, `;` gives none. */
export function issuerOf(value: string): string | undefined {
  const name = value.split(";")[0]!.trim();
  return name ? name.toLowerCase() : undefined;
}

function summarise(records: readonly CaaRecord[]) {
  const issuers = new Set<string>();
  const wildcardIssuers = new Set<string>();
  let forbids = false;
  for (const r of records) {
    const tag = r.tag.toLowerCase();
    if (tag !== "issue" && tag !== "issuewild") continue;
    const issuer = issuerOf(r.value);
    if (!issuer) forbids = true;
    else (tag === "issue" ? issuers : wildcardIssuers).add(issuer);
  }
  return {
    issuers: [...issuers],
    wildcardIssuers: [...wildcardIssuers],
    forbids,
  };
}

export async function checkCaa(
  host: string,
  apex: string,
  dns: DnsClient
): Promise<RuleResult> {
  const names = host === apex ? [apex] : [host, apex];
  const answers = await Promise.all(
    names.map(async (name) => ({ name, answer: await dns.caa(name) }))
  );

  const present = answers.find(({ answer }) => answer.kind === "ok");
  if (present && present.answer.kind === "ok") {
    const { issuers, wildcardIssuers, forbids } = summarise(
      present.answer.records
    );
    const allowed =
      issuers.length > 0
        ? `Allowed issuers: ${issuers.join(", ")}`
        : forbids
          ? "Issuance is forbidden by an empty issue value"
          : "No issue property, so the set does not restrict which CAs may issue";
    const wild =
      wildcardIssuers.length > 0
        ? `. Wildcard issuers: ${wildcardIssuers.join(", ")}`
        : "";
    return {
      checks: [
        {
          name: "caa",
          status: "pass",
          message: `CAA is published at ${present.name}. ${allowed}${wild}`,
          value: present.answer.records
            .map((r) => `${r.tag} ${r.value}`)
            .join("; ")
            .slice(0, 500),
          details: { name: present.name, issuers, wildcardIssuers },
        },
      ],
    };
  }

  const failed = answers.find(({ answer }) => answer.kind === "error");
  if (failed && failed.answer.kind === "error")
    return lookupFailed("caa", "CAA", failed.answer);

  return {
    checks: [
      {
        name: "caa-missing",
        status: "warn",
        message: `${names.join(" or ")} publishes no CAA record, so any certificate authority may issue a certificate for it`,
        value: names.join(", "),
        expected: `a CAA record on ${apex}, for example: 0 issue "letsencrypt.org"  (name the CA you use)`,
        details: { level: "notice", names },
      },
    ],
  };
}

export const caaRule: Rule = {
  meta: {
    id: RULE_ID,
    name: "CAA Records",
    description:
      "Checks that the site's domain publishes CAA records limiting which certificate authorities may issue for it",
    solution: `Publish a CAA record on your domain that names the certificate authorities you use, for example: 0 issue "letsencrypt.org". Add an iodef record to be told about refused requests. Without CAA any CA may issue a certificate for your domain. Docs: ${getDocsUrl(RULE_ID)}`,
    category: "security",
    scope: "site",
    findingScope: "page",
    severity: "info",
    weight: 2,
    // A dev server or private-network host has no zone of its own to judge (pub#629).
    skipOnPrivateTarget: true,
    checks: [
      { name: "caa-missing", outcome: "problem" },
      { name: "caa", outcome: "clean", clears: ["caa-missing"] },
      { name: "caa-not-applicable", outcome: "skipped" },
      { name: "caa-not-checked", outcome: "skipped" },
    ],
  },

  async run(ctx: RuleContext): Promise<RuleResult> {
    const outcome = resolveTarget(ctx, "caa");
    if (!outcome.ok) return outcome.result;
    return checkCaa(
      outcome.target.host,
      outcome.target.apex,
      outcome.target.dns
    );
  },
};
