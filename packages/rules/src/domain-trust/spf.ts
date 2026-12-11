// domain-trust/spf - the SPF record of the site's registrable domain
//
// One TXT lookup of the apex (plus its MX, to know whether the domain receives mail), and the `include:` /
// `redirect=` chain followed until the 10-lookup limit of RFC 7208 section 4.6.4 is passed. A lookup
// that fails is "not checked": the record may exist.

import type { CheckResult } from "../types";
import type { DnsClient } from "./dns";

import {
  getDocsUrl,
  type Rule,
  type RuleContext,
  type RuleResult,
} from "../types";
import { bare, lookupFailed, resolveTarget } from "./target";

const RULE_ID = "domain-trust/spf";

/** RFC 7208 4.6.4: at most 10 mechanisms and modifiers that cause a DNS lookup. */
export const SPF_LOOKUP_LIMIT = 10;
/** Nested records followed; past the limit the verdict is already decided. */
const MAX_NESTED_FETCHES = SPF_LOOKUP_LIMIT + 2;
const NULL_SPF = "v=spf1 -all";
const MAX_RECORD_CHARS = 500;

const SPF_VERSION = /^v=spf1(?:\s|$)/i;

export function isSpfRecord(txt: string): boolean {
  return SPF_VERSION.test(txt.trim());
}

/** The qualifier of the `all` term, or undefined when the record has none. */
export function allQualifier(
  record: string
): "+" | "-" | "~" | "?" | undefined {
  for (const term of record.trim().split(/\s+/).slice(1)) {
    const m = /^([+\-~?])?all$/i.exec(term);
    // A bare `all` is `+all`.
    if (m) return (m[1] as "+" | "-" | "~" | "?" | undefined) ?? "+";
  }
  return undefined;
}

type Term = { lookup: boolean; follow?: string };

/** Each term of a record: whether it costs a DNS lookup, and the domain a nested record is read from. */
export function spfTerms(record: string): Term[] {
  const out: Term[] = [];
  for (const raw of record.trim().split(/\s+/).slice(1)) {
    const term = raw.replace(/^[+\-~?]/, "");
    const lower = term.toLowerCase();
    const include = /^include:(.+)$/i.exec(term);
    const redirect = /^redirect=(.+)$/i.exec(term);
    if (include || redirect) {
      const target = (include?.[1] ?? redirect?.[1])!;
      // A macro expands per message, so there is no single record to follow.
      out.push({
        lookup: true,
        ...(target.includes("%") ? {} : { follow: bare(target) }),
      });
    } else if (
      /^(a|mx)([:/].*)?$/.test(lower) ||
      lower === "ptr" ||
      lower.startsWith("ptr:") ||
      lower.startsWith("exists:")
    ) {
      out.push({ lookup: true });
    }
  }
  return out;
}

interface LookupCount {
  /** Lookups counted so far; at least this many when `incomplete`. */
  count: number;
  /** A nested record could not be read, so the true count may be higher. */
  incomplete?: string;
}

async function countLookups(
  dns: DnsClient,
  record: string,
  seen: Set<string>,
  state: { fetches: number },
  acc: LookupCount
): Promise<void> {
  for (const term of spfTerms(record)) {
    if (acc.count > SPF_LOOKUP_LIMIT) return;
    if (term.lookup) acc.count++;
    if (!term.follow || acc.count > SPF_LOOKUP_LIMIT) continue;
    if (seen.has(term.follow) || state.fetches >= MAX_NESTED_FETCHES) continue;
    seen.add(term.follow);
    state.fetches++;
    const answer = await dns.txt(term.follow);
    if (answer.kind === "error") {
      acc.incomplete ??= term.follow;
      continue;
    }
    if (answer.kind === "none") continue;
    const nested = answer.records.filter(isSpfRecord);
    // No record or several is a permanent error for the evaluator; there is nothing to count inside.
    if (nested.length !== 1) continue;
    await countLookups(dns, nested[0]!, seen, state, acc);
  }
}

export async function checkSpf(
  apex: string,
  dns: DnsClient
): Promise<RuleResult> {
  const [txt, mx] = await Promise.all([dns.txt(apex), dns.mx(apex)]);
  if (txt.kind === "error") return lookupFailed("spf", "TXT", txt);

  const records = txt.kind === "ok" ? txt.records.filter(isSpfRecord) : [];
  // Only a definite "no MX" counts; a failed MX lookup suggests nothing.
  const receivesNoMail = mx.kind === "none";
  const checks: CheckResult[] = [];

  if (records.length === 0) {
    checks.push({
      name: "spf-missing",
      status: "warn",
      message: receivesNoMail
        ? `${apex} publishes no SPF record and has no MX. If it sends no mail, publish "${NULL_SPF}" so nobody can send as it`
        : `${apex} publishes no SPF record, so receivers cannot tell which servers may send mail for it`,
      value: apex,
      expected: receivesNoMail
        ? `a TXT record on ${apex}: ${NULL_SPF}`
        : `a TXT record on ${apex} starting with v=spf1 that lists your sending services and ends in ~all or -all`,
    });
    return { checks };
  }

  if (records.length > 1) {
    checks.push({
      name: "spf-multiple",
      status: "fail",
      message: `${apex} publishes ${records.length} SPF records. Receivers treat more than one as a permanent error and ignore SPF entirely`,
      value: records.map((r) => r.slice(0, MAX_RECORD_CHARS)).join(" | "),
      expected:
        "exactly one TXT record starting with v=spf1: merge the others into it",
      details: { count: records.length },
    });
    return { checks };
  }

  const record = records[0]!;
  const shown =
    record.length > MAX_RECORD_CHARS
      ? `${record.slice(0, MAX_RECORD_CHARS)}…`
      : record;
  const qualifier = allQualifier(record);
  let problem = false;

  if (qualifier === "+" || qualifier === "?") {
    problem = true;
    checks.push({
      name: "spf-permissive",
      status: "fail",
      message:
        qualifier === "+"
          ? `The SPF record ends in +all (or a bare all), which authorises every server on the internet to send as ${apex}`
          : `The SPF record ends in ?all, which says nothing about unlisted servers, so it blocks no spoofed mail`,
      value: shown,
      expected: "end the record in ~all, or -all once every sender is listed",
      details: { qualifier },
    });
  }

  const lookups: LookupCount = { count: 0 };
  await countLookups(dns, record, new Set([apex]), { fetches: 0 }, lookups);
  if (lookups.count > SPF_LOOKUP_LIMIT) {
    problem = true;
    checks.push({
      name: "spf-too-many-lookups",
      status: "warn",
      message: `The SPF record needs more than ${SPF_LOOKUP_LIMIT} DNS lookups (include, a, mx, ptr, exists and redirect all count). Receivers stop at ${SPF_LOOKUP_LIMIT} and treat SPF as a permanent error, so mail from this domain can fail`,
      value: shown,
      expected: `at most ${SPF_LOOKUP_LIMIT} lookups: drop unused include: entries or replace them with ip4:/ip6: ranges`,
      details: { lookups: lookups.count, limit: SPF_LOOKUP_LIMIT },
    });
  }

  if (receivesNoMail && record.trim().toLowerCase() !== NULL_SPF) {
    checks.push({
      name: "spf-null-suggestion",
      status: "info",
      message: `${apex} has no MX. If it sends no mail either, replace the SPF record with "${NULL_SPF}"`,
      value: shown,
      expected: NULL_SPF,
    });
  }

  if (!problem) {
    const counted = lookups.incomplete
      ? `at least ${lookups.count} DNS lookups (${lookups.incomplete} could not be read)`
      : `${lookups.count} of ${SPF_LOOKUP_LIMIT} DNS lookups`;
    checks.push({
      name: "spf",
      status: "pass",
      message: `One SPF record, ending in ${qualifier ? `${qualifier}all` : "no all term"}, using ${counted}`,
      value: shown,
      details: { lookups: lookups.count },
    });
  }
  return { checks };
}

export const spfRule: Rule = {
  meta: {
    id: RULE_ID,
    name: "SPF Record",
    description:
      "Checks that the site's domain publishes one valid SPF record that does not allow every sender and stays within 10 DNS lookups",
    solution: `SPF lists the servers allowed to send mail as your domain. Publish one TXT record on the apex that starts with v=spf1, lists your mail services with include:, ip4: or ip6:, and ends in ~all or -all. Never end in +all or ?all. Keep it to one record (merge duplicates) and to at most 10 DNS lookups. A domain that sends no mail should publish "${NULL_SPF}". Docs: ${getDocsUrl(RULE_ID)}`,
    category: "security",
    scope: "site",
    findingScope: "page",
    severity: "warning",
    weight: 5,
    // A dev server or private-network host has no zone of its own to judge (pub#629).
    skipOnPrivateTarget: true,
    checks: [
      { name: "spf-missing", outcome: "problem" },
      { name: "spf-multiple", outcome: "problem" },
      { name: "spf-permissive", outcome: "problem" },
      { name: "spf-too-many-lookups", outcome: "problem" },
      { name: "spf-null-suggestion", outcome: "problem" },
      {
        name: "spf",
        outcome: "clean",
        clears: [
          "spf-missing",
          "spf-multiple",
          "spf-permissive",
          "spf-too-many-lookups",
        ],
      },
      { name: "spf-not-applicable", outcome: "skipped" },
      { name: "spf-not-checked", outcome: "skipped" },
    ],
  },

  async run(ctx: RuleContext): Promise<RuleResult> {
    const outcome = resolveTarget(ctx, "spf");
    if (!outcome.ok) return outcome.result;
    return checkSpf(outcome.target.apex, outcome.target.dns);
  },
};
