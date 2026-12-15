// domain-trust/dkim - DKIM public keys at the common selectors
//
// DKIM selectors are chosen by the sender and cannot be listed from outside, so the rule probes the ones
// the large mail services use. A key found is a pass. None found says nothing about the domain: the result
// is info, never a warning or a failure. When every probe failed to resolve, the rule is "not checked".

import type { DnsClient } from "./dns";

import {
  getDocsUrl,
  type Rule,
  type RuleContext,
  type RuleResult,
} from "../types";
import { notChecked, resolveTarget } from "./target";

const RULE_ID = "domain-trust/dkim";

/** Selectors of Google Workspace, Microsoft 365, Mailchimp/Mandrill, and the usual defaults. */
export const DKIM_SELECTORS = [
  "google",
  "selector1",
  "selector2",
  "k1",
  "k2",
  "default",
  "s1",
  "s2",
  "dkim",
  "mail",
] as const;

/** A DKIM key record carries a non-empty `p=` tag (an empty one is a revoked key). */
export function hasDkimKey(txt: string): boolean {
  return /(?:^|;)\s*p\s*=\s*[A-Za-z0-9+/=\s]{8,}/i.test(txt);
}

export async function checkDkim(
  apex: string,
  dns: DnsClient
): Promise<RuleResult> {
  const answers = await Promise.all(
    DKIM_SELECTORS.map(async (selector) => ({
      selector,
      answer: await dns.txt(`${selector}._domainkey.${apex}`),
    }))
  );

  const found = answers
    .filter(
      ({ answer }) => answer.kind === "ok" && answer.records.some(hasDkimKey)
    )
    .map(({ selector }) => selector);
  if (found.length > 0) {
    return {
      checks: [
        {
          name: "dkim",
          status: "pass",
          message: `DKIM public key found at ${found.length === 1 ? "selector" : "selectors"} ${found.join(", ")}`,
          value: found.map((s) => `${s}._domainkey.${apex}`).join(", "),
          details: { selectors: found },
        },
      ],
    };
  }

  const failed = answers.filter(({ answer }) => answer.kind === "error");
  if (failed.length === answers.length) {
    const first = failed[0]!.answer;
    return {
      checks: [
        notChecked(
          "dkim-not-checked",
          `Not checked: every DKIM selector lookup failed (${first.kind === "error" ? first.code : "error"}), so a key may exist`,
          { selectors: DKIM_SELECTORS.length }
        ),
      ],
    };
  }

  return {
    checks: [
      {
        name: "dkim-no-selector-found",
        status: "info",
        message: `No DKIM key at the ${DKIM_SELECTORS.length} common selectors (${DKIM_SELECTORS.join(", ")}). Selectors cannot be listed from outside, so this does not mean ${apex} has no DKIM: check the selector your mail provider gave you`,
        value: apex,
        details: {
          selectorsTried: [...DKIM_SELECTORS],
          lookupsFailed: failed.length,
        },
      },
    ],
  };
}

export const dkimRule: Rule = {
  meta: {
    id: RULE_ID,
    name: "DKIM Key",
    description:
      "Probes the common DKIM selectors of the site's domain for a published public key (informational: selectors cannot be enumerated)",
    solution: `DKIM signs outgoing mail with a key whose public half is published at <selector>._domainkey.<your domain>. Turn DKIM on in every service that sends mail for your domain (Google Workspace, Microsoft 365, your newsletter and transactional providers) and publish the TXT or CNAME record each one gives you. This rule only probes common selector names, so a result of "not found" is informational. Docs: ${getDocsUrl(RULE_ID)}`,
    category: "security",
    scope: "site",
    findingScope: "page",
    severity: "warning",
    weight: 2,
    // A dev server or private-network host has no zone of its own to judge (pub#629).
    skipOnPrivateTarget: true,
    checks: [
      { name: "dkim-no-selector-found", outcome: "problem" },
      {
        name: "dkim",
        outcome: "clean",
        clears: ["dkim-no-selector-found"],
      },
      { name: "dkim-not-applicable", outcome: "skipped" },
      { name: "dkim-not-checked", outcome: "skipped" },
    ],
  },

  async run(ctx: RuleContext): Promise<RuleResult> {
    const outcome = resolveTarget(ctx, "dkim");
    if (!outcome.ok) return outcome.result;
    return checkDkim(outcome.target.apex, outcome.target.dns);
  },
};
