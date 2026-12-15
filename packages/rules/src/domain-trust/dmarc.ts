// domain-trust/dmarc - the DMARC policy record at _dmarc.<registrable domain>
//
// One TXT lookup. A record that does not parse fails (receivers ignore a broken record, so the domain is
// unprotected), a missing one warns, and a monitoring-only policy or a missing report address are notices.
// A failed lookup is "not checked".

import type { CheckResult } from "../types";
import type { DnsClient } from "./dns";

import {
  getDocsUrl,
  type Rule,
  type RuleContext,
  type RuleResult,
} from "../types";
import { lookupFailed, resolveTarget } from "./target";

const RULE_ID = "domain-trust/dmarc";
const POLICIES = new Set(["none", "quarantine", "reject"]);
const MAX_RECORD_CHARS = 500;

const DMARC_VERSION = /^\s*v\s*=\s*DMARC1\s*(?:;|$)/i;

export function isDmarcRecord(txt: string): boolean {
  return DMARC_VERSION.test(txt);
}

export interface DmarcTags {
  tags: Map<string, string>;
  /** What is wrong with the record, one sentence each; empty when it parses. */
  problems: string[];
}

/** Splits a record into tags and validates the ones whose syntax RFC 7489 section 6.3 fixes. */
export function parseDmarc(record: string): DmarcTags {
  const tags = new Map<string, string>();
  const problems: string[] = [];
  const parts = record
    .split(";")
    .map((p) => p.trim())
    .filter(Boolean);
  for (const [i, part] of parts.entries()) {
    const eq = part.indexOf("=");
    if (eq <= 0) {
      problems.push(`"${part.slice(0, 40)}" is not a tag=value pair`);
      continue;
    }
    const key = part.slice(0, eq).trim().toLowerCase();
    const value = part.slice(eq + 1).trim();
    if (i === 0 && key !== "v")
      problems.push("the record must start with v=DMARC1");
    if (tags.has(key)) problems.push(`the ${key} tag appears twice`);
    else tags.set(key, value);
  }

  const p = tags.get("p")?.toLowerCase();
  if (p === undefined) problems.push("the p= policy tag is missing");
  else if (!POLICIES.has(p))
    problems.push(
      `p=${tags.get("p")!.slice(0, 40)} is not none, quarantine or reject`
    );

  const sp = tags.get("sp")?.toLowerCase();
  if (sp !== undefined && !POLICIES.has(sp))
    problems.push(
      `sp=${tags.get("sp")!.slice(0, 40)} is not none, quarantine or reject`
    );

  const pct = tags.get("pct");
  if (pct !== undefined && !(/^\d{1,3}$/.test(pct) && Number(pct) <= 100)) {
    problems.push(
      `pct=${pct.slice(0, 20)} is not a whole number from 0 to 100`
    );
  }
  for (const key of ["adkim", "aspf"]) {
    const v = tags.get(key)?.toLowerCase();
    if (v !== undefined && v !== "r" && v !== "s")
      problems.push(`${key}=${tags.get(key)!.slice(0, 20)} is not r or s`);
  }
  for (const key of ["rua", "ruf"]) {
    const v = tags.get(key);
    if (v === undefined) continue;
    for (const uri of v
      .split(",")
      .map((u) => u.trim())
      .filter(Boolean)) {
      // `mailto:` is the scheme RFC 7489 defines; an optional `!size` limit may follow the address.
      if (
        !/^mailto:[^@\s,;]{1,128}@[^@\s,;!]{1,255}(?:![0-9]+[kmgt]?)?$/i.test(
          uri
        )
      ) {
        problems.push(`${key}=${uri.slice(0, 60)} is not a mailto: address`);
      }
    }
  }
  return { tags, problems };
}

export async function checkDmarc(
  apex: string,
  dns: DnsClient
): Promise<RuleResult> {
  const name = `_dmarc.${apex}`;
  const txt = await dns.txt(name);
  if (txt.kind === "error") return lookupFailed("dmarc", "TXT", txt);

  const records = txt.kind === "ok" ? txt.records.filter(isDmarcRecord) : [];
  if (records.length === 0) {
    return {
      checks: [
        {
          name: "dmarc-missing",
          status: "warn",
          message: `${apex} publishes no DMARC record at ${name}, so receivers have no policy for mail that fails SPF and DKIM`,
          value: name,
          expected: `a TXT record on ${name}: v=DMARC1; p=none; rua=mailto:dmarc-reports@${apex}  (then move to p=quarantine or p=reject)`,
        },
      ],
    };
  }

  if (records.length > 1) {
    return {
      checks: [
        {
          name: "dmarc-invalid",
          status: "fail",
          message: `${name} holds ${records.length} DMARC records. Receivers ignore DMARC when there is more than one`,
          value: records.map((r) => r.slice(0, MAX_RECORD_CHARS)).join(" | "),
          expected: "exactly one DMARC record",
          details: { count: records.length },
        },
      ],
    };
  }

  const record = records[0]!;
  const shown =
    record.length > MAX_RECORD_CHARS
      ? `${record.slice(0, MAX_RECORD_CHARS)}…`
      : record;
  const { tags, problems } = parseDmarc(record);
  if (problems.length > 0) {
    return {
      checks: [
        {
          name: "dmarc-invalid",
          status: "fail",
          message: `The DMARC record does not parse, so receivers ignore it: ${problems.slice(0, 3).join("; ")}`,
          value: shown,
          expected:
            "v=DMARC1; p=quarantine; rua=mailto:dmarc-reports@your-domain",
          details: { problems: problems.slice(0, 10) },
        },
      ],
    };
  }

  const checks: CheckResult[] = [];
  const policy = tags.get("p")!.toLowerCase();
  if (policy === "none") {
    checks.push({
      name: "dmarc-policy-none",
      status: "warn",
      message: `DMARC is in monitoring mode (p=none): failing mail is still delivered. Read the aggregate reports, then move to p=quarantine or p=reject`,
      value: shown,
      expected:
        "p=quarantine, then p=reject, once the reports show all legitimate mail passing",
      details: { level: "notice", policy },
    });
  }
  if (!tags.get("rua")) {
    checks.push({
      name: "dmarc-no-rua",
      status: "warn",
      message: `The DMARC record has no rua= address, so no aggregate reports reach you and you cannot see who sends as ${apex}`,
      value: shown,
      expected: `rua=mailto:dmarc-reports@${apex}`,
      details: { level: "notice" },
    });
  }
  if (checks.length === 0) {
    checks.push({
      name: "dmarc",
      status: "pass",
      message: `DMARC policy p=${policy} with aggregate reports to ${tags.get("rua")!.slice(0, 120)}`,
      value: shown,
      details: { policy },
    });
  }
  return { checks };
}

export const dmarcRule: Rule = {
  meta: {
    id: RULE_ID,
    name: "DMARC Record",
    description:
      "Checks that the site's domain publishes a valid DMARC record with an enforcing policy and a report address",
    solution: `DMARC tells receivers what to do with mail that fails SPF and DKIM, and where to send reports. Publish a TXT record at _dmarc.<your domain>, for example v=DMARC1; p=none; rua=mailto:dmarc-reports@example.com. Read the reports for a few weeks, fix legitimate senders that fail, then raise the policy to p=quarantine and finally p=reject. Docs: ${getDocsUrl(RULE_ID)}`,
    category: "security",
    scope: "site",
    findingScope: "page",
    severity: "warning",
    weight: 5,
    // A dev server or private-network host has no zone of its own to judge (pub#629).
    skipOnPrivateTarget: true,
    checks: [
      { name: "dmarc-missing", outcome: "problem" },
      { name: "dmarc-invalid", outcome: "problem" },
      { name: "dmarc-policy-none", outcome: "problem" },
      { name: "dmarc-no-rua", outcome: "problem" },
      {
        name: "dmarc",
        outcome: "clean",
        clears: [
          "dmarc-missing",
          "dmarc-invalid",
          "dmarc-policy-none",
          "dmarc-no-rua",
        ],
      },
      { name: "dmarc-not-applicable", outcome: "skipped" },
      { name: "dmarc-not-checked", outcome: "skipped" },
    ],
  },

  async run(ctx: RuleContext): Promise<RuleResult> {
    const outcome = resolveTarget(ctx, "dmarc");
    if (!outcome.ok) return outcome.result;
    return checkDmarc(outcome.target.apex, outcome.target.dns);
  },
};
