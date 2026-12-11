// What every domain-trust/* rule settles before it looks anything up: which domain the audit is about,
// whether this audit may contact a resolver at all, and how a lookup that gave no answer is reported.

import { DNS_NOT_CHECKED_SKIP_REASON } from "@squirrelscan/core-contracts";
import { parse } from "tldts";

import type { CheckResult, RuleContext, RuleResult } from "../types";
import type { DnsAnswer, DnsClient } from "./dns";

import { hasRequestTool } from "../tools";
import { dnsFor, hasDnsClientOverride } from "./dns";

export interface DomainTarget {
  /** The audited host, as the audit URL names it (`www.example.com`). */
  host: string;
  /** The registrable domain, where mail records and the zone's trust records live (`example.com`). */
  apex: string;
  dns: DnsClient;
}

/** A rule's way out before any lookup: a skipped check, or nothing to report. */
export type TargetOutcome =
  | { ok: true; target: DomainTarget }
  | { ok: false; result: RuleResult };

/** `skipReason` of a check with nothing to look at: the same code every rule uses for "does not apply". */
const NOT_APPLICABLE = "not-applicable";

export function notApplicable(name: string, message: string): RuleResult {
  return {
    checks: [{ name, status: "skipped", message, skipReason: NOT_APPLICABLE }],
  };
}

export function notChecked(
  name: string,
  message: string,
  details?: Record<string, unknown>
): CheckResult {
  return {
    name,
    status: "skipped",
    message,
    value: "not-checked",
    skipReason: DNS_NOT_CHECKED_SKIP_REASON,
    ...(details ? { details } : {}),
  };
}

/** The registrable domain of `host`, or why it has none. A host under a shared suffix (`user.github.io`) is not the site owner's zone. */
export function registrableDomain(
  host: string
): { apex: string } | { reason: string } {
  const parsed = parse(host, { allowPrivateDomains: true });
  if (parsed.isIp) {
    return {
      reason: "the audited site is an IP address, which has no domain records",
    };
  }
  if (!parsed.domain) {
    return {
      reason: `${host} has no registrable domain (a single-label or local name, or a bare public suffix)`,
    };
  }
  if (parsed.isPrivate) {
    return {
      reason: `${host} sits under the shared suffix ${parsed.publicSuffix}, so its DNS records belong to the hosting provider, not the site owner`,
    };
  }
  return { apex: parsed.domain };
}

/**
 * Resolves the audit target and the DNS client, or the result that ends the rule early. `name` is the
 * rule's check-name stem (`spf` gives `spf-not-applicable` and `spf-not-checked`).
 */
export function resolveTarget(ctx: RuleContext, name: string): TargetOutcome {
  const siteUrl = ctx.site?.baseUrl ?? ctx.page.url;
  let host: string;
  try {
    host = new URL(siteUrl).hostname.replace(/^\[(.*)\]$/, "$1");
  } catch {
    return { ok: false, result: { checks: [] } };
  }
  const domain = registrableDomain(host);
  if ("reason" in domain) {
    return {
      ok: false,
      result: notApplicable(
        `${name}-not-applicable`,
        `Not applicable: ${domain.reason}`
      ),
    };
  }

  // The audit's own switch for contacting other hosts applies to a lookup whatever resolver answers it.
  if (ctx.site?.mayRequestOtherHosts !== true) {
    return {
      ok: false,
      result: {
        checks: [
          notChecked(
            `${name}-not-checked`,
            "Not checked: this audit does not contact other hosts (--offline, or external link checking is off), and a DNS lookup does",
            { reason: "external-requests-off" }
          ),
        ],
      },
    };
  }
  // An injected client is the embedder's own resolver, so it needs no request tool of ours.
  if (!hasDnsClientOverride() && !hasRequestTool()) {
    return {
      ok: false,
      result: {
        checks: [
          notChecked(
            `${name}-not-checked`,
            "Not checked: analyze re-reads stored data and makes no live request; run `squirrel audit` to look up the DNS records",
            { reason: "analyze-offline" }
          ),
        ],
      },
    };
  }

  // One memo per audit: the site pass builds `ruleEnabled` once and hands it to every site rule.
  const scope: object = ctx.ruleEnabled ?? ctx.site ?? ctx;
  return {
    ok: true,
    target: { host, apex: domain.apex, dns: dnsFor(scope) },
  };
}

/** The not-checked result for a lookup that failed, naming what was being looked up. */
export function lookupFailed(
  name: string,
  what: string,
  answer: Extract<DnsAnswer<unknown>, { kind: "error" }>
): RuleResult {
  return {
    checks: [
      notChecked(
        `${name}-not-checked`,
        `Not checked: the ${what} lookup failed (${answer.code}), so the record may exist`,
        { code: answer.code }
      ),
    ],
  };
}

/** `name` as a DNS label for display: lowercase, no trailing dot. */
export function bare(name: string): string {
  return name.toLowerCase().replace(/\.$/, "");
}
