// Checks that did not run for this audit (repo#2729). Shared across the CLI
// console and every report renderer.
//
// When external link checking is off (the Quick level, --offline,
// `[external_links] enabled = false`, a website setting), an audit found more
// external links than its limit, or the crawl did not follow links, the link
// rules emit a `skipped` check with a NOT_CHECKED skip reason. Skipped checks
// are neither passes nor findings, so the issue list leaves them out and the
// score never counts them. Left at that, a Quick audit reads as "no broken
// links" when nothing was checked. This turns each one into a visible "Not
// checked" line with the reason and what to run instead.

import type { LockedRuleReason } from "@squirrelscan/core-contracts";

import {
  CLOUD_PREFETCH_OUT_OF_TIME_SKIP_REASON,
  CRAWL_CAPPED_SKIP_REASON,
  DNS_NOT_CHECKED_SKIP_REASON,
  EXTERNAL_LINKS_NOT_CHECKED_SKIP_REASON,
  EXTERNAL_LINKS_OUT_OF_TIME_SKIP_REASON,
  EXCLUDED_BY_CONFIG_SKIP_REASON,
  CRAWL_STOPPED_SKIP_REASON,
  EXTERNAL_LINKS_OVER_CAP_SKIP_REASON,
  LINK_TARGETS_NOT_FETCHED_SKIP_REASON,
  isDiscoveryProbeSkipReason,
  isLockedRuleReason,
  NOT_CHECKED_SKIP_REASONS,
  RULE_TIMED_OUT_SKIP_REASON,
  RUNTIME_NOT_RECORDED_SKIP_REASON,
  STRICT_PROBE_UNANSWERED_SKIP_REASON,
  TLS_CERTIFICATE_NOT_CHECKED_SKIP_REASON,
} from "@squirrelscan/core-contracts";
import {
  classifyRuleOutcome,
  type RuleOutcome,
} from "@squirrelscan/core-contracts/rule-outcome";

import type { CheckResult, ReportRuleResult } from "./types";

import { ruleCategoryCode } from "./categories";

export interface NotCheckedRule {
  ruleId: string;
  /** Rule display name. */
  name: string;
  /** Check name within the rule, e.g. "broken-external-links". */
  check: string;
  /** Why it did not run, e.g. "external-links-not-checked". */
  reason: string;
  /** What became of the rule (#1661): `coverage_gap`, `timed_out` or `errored`. */
  outcome: RuleOutcome;
  /** The rule's own message: what was not checked, and why. */
  message: string;
  /** What to run to check it. */
  hint: string;
  /**
   * Why it did not run, from a closed set (#1734), when the publisher said: read from the skipped
   * check's `details.cause`. Absent from an older publisher, which keeps the skip-reason hint.
   */
  cause?: LockedRuleReason;
  /** Short free-text detail for `cause`, from `details.causeDetail`. */
  causeDetail?: string;
  /** For a rule that hit an internal error (#1291): the first pages it was not evaluated on (at most {@link MAX_NOT_CHECKED_PAGES}). */
  pages?: string[];
  observation?: CheckResult["observation"];
}

/** Pages listed on a not-checked entry. */
export const MAX_NOT_CHECKED_PAGES = 10;

/** The slice of a report this needs, so any report-shaped object works. */
export interface NotCheckedReportShape {
  ruleResults: Record<string, ReportRuleResult>;
}

const HINTS: ReadonlyMap<string, string> = new Map(
  Object.entries({
    // #1259: no handshake was made. The rule's message names why.
    [TLS_CERTIFICATE_NOT_CHECKED_SKIP_REASON]:
      "Run the audit again from a network that can open a direct TLS connection to the host (with --offline it contacts the audited host only, and behind an HTTP proxy it needs one that allows CONNECT to the address), or check the certificate with a TLS tool.",
    // domain-trust/*: the DNS or DNS-over-HTTPS lookup gave no answer, so the record may exist.
    [DNS_NOT_CHECKED_SKIP_REASON]:
      "Run the audit again from a network that can reach DNS and the DNS-over-HTTPS resolver (the lookups are skipped with --offline, with external link checking off, and by `squirrel analyze`), or look the records up with dig.",
    [EXTERNAL_LINKS_NOT_CHECKED_SKIP_REASON]:
      "Turn external link checks on to check them: in the CLI pass --external-links (or drop --no-external-links, --offline, or external_links.enabled = false); in the cloud they are a website setting.",
    [LINK_TARGETS_NOT_FETCHED_SKIP_REASON]:
      "Turn internal link checks back on (they are off with --no-internal-links or internal_links.enabled = false), raise internal_links.max_targets, or run a Surface or Full audit, which follows links, to check them.",
    [EXCLUDED_BY_CONFIG_SKIP_REASON]:
      "Remove the path from [crawler] exclude (or add it to include) to have it requested, or check the page by hand.",
    [CRAWL_STOPPED_SKIP_REASON]:
      "Run the audit again without stopping the crawl early (raise --max-duration) so the configured page is requested.",
    [EXTERNAL_LINKS_OVER_CAP_SKIP_REASON]:
      "Raise the limit with external_links.max_links, or audit more pages, to check them.",
    [EXTERNAL_LINKS_OUT_OF_TIME_SKIP_REASON]:
      "Run the audit again to check them.",
    [RULE_TIMED_OUT_SKIP_REASON]:
      "A timed-out rule did not check those pages, so no finding there is not a clean result. Run the audit again, or raise [rules] time_budget_ms if the machine was busy.",
    // #1269: `squirrel analyze` makes no live request.
    "headers-not-recorded":
      "The stored pages carry no response headers, so a missing header proves nothing. Run the audit again to record them.",
    // #704: reliability/js-errors on pages the cloud render recorded no runtime data for.
    [RUNTIME_NOT_RECORDED_SKIP_REASON]:
      "The cloud render recorded no runtime data (page errors, console errors or failed requests) for these pages, so a JavaScript error there would not be found. The check covers them once the renderer records it; run the audit again then.",
    // pub#2035: no verdict on the home page this audit (not fetched, or failed for an unknown reason).
    "entry-not-fetched":
      "This audit has no result for the home page: it was not fetched, or it failed for a reason squirrel could not classify. Run a full audit of the site to check it.",
    // repo#2036: crawl/server-errors when the crawl failed to fetch some pages.
    "pages-not-fetched":
      "The crawl could not fetch some pages (a timeout, a refused connection or a body it could not read), and any of them may still answer 5xx. Run the audit again to check them.",
    // repo#1322: ax/markdown-response's strict Accept: text/markdown request got no answer.
    [STRICT_PROBE_UNANSWERED_SKIP_REASON]:
      "The homepage did not answer the strict Accept: text/markdown request (refused, throttled, timed out or out of probe budget), so it may still return a server error to agents that ask for Markdown. Run the audit again later, or allow the audit through the site's bot protection.",
    "analyze-offline": "Run `squirrel audit` to probe the live site.",
    // #1932: a probing rule below its level, or one the site throttled or the budget cut short.
    "probe-level-too-low":
      "Run the audit with --probe aggressive (or --pentest) to send these probes, on a site you own or may test.",
    "probe-incomplete":
      "The site throttled the probes, answered with a bot challenge, or the probe budget ran out, so the paths not reached may be exposed. Run the audit again later, or raise --probe-budget.",
    // #1144: the inbound-link rules on a crawl that stopped at its page cap.
    [CRAWL_CAPPED_SKIP_REASON]:
      "Raise the page limit (--max-pages, or crawler.max_pages) so the crawl reaches every page, to check them.",
    // repo#2129: the cloud prefetch hit its time budget before this service answered.
    [CLOUD_PREFETCH_OUT_OF_TIME_SKIP_REASON]:
      "The cloud analysis ran out of its time budget on this audit before this result came back. Run the audit again, or audit fewer pages, to check it.",
    // #1794: a discovery probe that gave no verdict. The file may exist, so these never read as "checked, absent".
    "discovery-probe-not-approved":
      "Add the path to [crawler] discovery_probe_paths (or pass --discovery-probe-path) to check it.",
    "discovery-probe-not-sent":
      "Run the audit again with discovery probes on and enough time for the crawl preamble (the probe was not sent).",
    "discovery-probe-refused":
      "The site refused or throttled the request, so the file may exist. Allow the audit through the site's bot protection, or run the audit again later.",
    "discovery-probe-no-answer":
      "The request went out and nothing answered (a timeout or a refused connection). Run the audit again to check it.",
    "discovery-probe-redirect-not-followed":
      "The request was redirected off its approved path. Approve the destination path in [crawler] discovery_probe_paths to check it.",
  })
);

// #3922: a hosted audit's user cannot change where it runs, so no advice about
// networks, proxies or --offline.
const TLS_CLOUD_HINT =
  "The audit needs to open a TLS connection to the site and could not. Run the audit again, make sure the site accepts TLS connections on its port from public addresses, or check the certificate with a TLS tool.";

const DEFAULT_HINT = "Run a Surface or Full audit to check them.";

/**
 * The internal link hint for a check that says why its targets were not
 * fetched (`details.notFetched`, pub#726): turning the checks back on only
 * when they were off, raising `internal_links.max_targets` only when the
 * limit left targets out. A check from an older engine has no breakdown and
 * keeps the full hint.
 */
function linkTargetsHint(details: Record<string, unknown> | undefined): string {
  const notFetched = details?.notFetched;
  if (typeof notFetched !== "object" || notFetched === null) {
    return HINTS.get(LINK_TARGETS_NOT_FETCHED_SKIP_REASON)!;
  }
  const causes = notFetched as Record<string, unknown>;
  const present = Object.keys(causes).filter((key) => causes[key]);
  // The check skipped them on purpose, and a crawl stays inside the same scope
  // and robots.txt, so only the action and token links can still be reached.
  const byDesign = ["skipped", "excluded", "action"];
  if (present.length > 0 && present.every((key) => byDesign.includes(key))) {
    if (present.length === 1 && present[0] === "action") {
      return "These are action or token links, which squirrel never requests, so a Surface or Full audit will not reach them either.";
    }
    return "A Surface or Full audit, which follows links, can reach the ones inside the crawl scope and allowed by robots.txt.";
  }
  const steps: string[] = [];
  if (causes.off) {
    steps.push(
      "turn internal link checks back on (they are off with --no-internal-links or internal_links.enabled = false)"
    );
  }
  if (causes.overLimit) steps.push("raise internal_links.max_targets");
  steps.push("run a Surface or Full audit, which follows links,");
  const text =
    steps.length === 1
      ? steps[0]!
      : `${steps.slice(0, -1).join(", ")}, or ${steps.at(-1)}`;
  return `${text.charAt(0).toUpperCase()}${text.slice(1)} to check them.`;
}

/** What to do about a check that did not run, by cause (#1734). */
const CAUSE_HINTS: Record<LockedRuleReason, string> = {
  plan: "This check is not included in your plan, so running the audit again will not include it.",
  credits:
    "The audit ran out of credits before this check ran. Add credits, then run the audit again to include it.",
  provider_error:
    "A service this check depends on failed during the audit. Run the audit again; a re-run may include it.",
  unsupported_environment:
    "This check can't run in the environment the audit ran in. Run it in a cloud audit, or from the squirrel CLI on a machine with direct network access.",
};

const MAX_CAUSE_DETAIL = 200;

function causeOf(check: { details?: Record<string, unknown> }): {
  cause?: LockedRuleReason;
  causeDetail?: string;
} {
  const cause = check.details?.cause;
  if (!isLockedRuleReason(cause)) return {};
  const raw = check.details?.causeDetail;
  // Publisher-supplied: control characters (an ANSI escape, a NUL) become spaces. Markup is
  // escaped by each renderer, which already escapes the not-checked lines.
  // eslint-disable-next-line no-control-regex
  const detail =
    typeof raw === "string"
      ? raw
          .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ")
          .replace(/\s+/g, " ")
          .trim()
      : "";
  return {
    cause,
    ...(detail
      ? {
          causeDetail:
            detail.length > MAX_CAUSE_DETAIL
              ? `${detail.slice(0, MAX_CAUSE_DETAIL - 1)}…`
              : detail,
        }
      : {}),
  };
}

/** The advice line for a not-checked check (exported for the own-property test, #3368). */
export function hintFor(check: {
  skipReason?: string;
  details?: Record<string, unknown>;
}): string {
  const { cause, causeDetail } = causeOf(check);
  if (cause)
    return causeDetail
      ? `${CAUSE_HINTS[cause]} ${causeDetail}`
      : CAUSE_HINTS[cause];
  if (classifyRuleOutcome({ status: "skipped", ...check }) === "errored")
    return "This is a defect in squirrelscan, not a problem with your pages, and no finding there is not a clean result. Update squirrel and run the audit again, or report it at https://github.com/squirrelscan/squirrelscan/issues.";
  if (check.skipReason === LINK_TARGETS_NOT_FETCHED_SKIP_REASON)
    return linkTargetsHint(check.details);
  if (
    check.skipReason === TLS_CERTIFICATE_NOT_CHECKED_SKIP_REASON &&
    check.details?.environment === "cloud"
  )
    return TLS_CLOUD_HINT;
  return (check.skipReason && HINTS.get(check.skipReason)) || DEFAULT_HINT;
}

/**
 * Rules with a check that did not run this audit, sorted by name (then id).
 * One entry per rule, from its first not-checked check. Info-severity rules
 * (other than a rule whose discovery probe gave no verdict) are left out: they summarize what another rule reports (links/dead-links
 * restates links/broken-external-links), so listing them would say the same
 * thing twice. Empty for reports written before repo#2729.
 */
/** A rule abandoned for its time budget, or that threw (#1291), on at least one page (pub#970). */
export interface TimedOutRule {
  ruleId: string;
  name: string;
  category: string;
  /** Pages it did not check. */
  pages: number;
  budgetMs?: number;
  /** The rule threw rather than ran out of time (#1291): squirrel's defect, not the page's. */
  errored?: boolean;
  /** The first error message, for an errored rule. */
  error?: string;
  /** The errored rule is a site rule: it was not evaluated for the site, not for pages. */
  site?: boolean;
}

/**
 * Rules that ran past their time budget in this audit, from their skipped
 * `rule-timed-out` checks. The page count is the `<rule>-timeouts` row's
 * `pagesNotChecked` (the final count) when the report has it, else the most the
 * skipped rows themselves say, else the rows counted.
 */
export function timedOutRules(report: NotCheckedReportShape): TimedOutRule[] {
  const out: TimedOutRule[] = [];
  for (const ruleId of Object.keys(report.ruleResults)) {
    const result = report.ruleResults[ruleId];
    if (!result) continue;
    const skipped = result.checks.filter(
      (c) =>
        c.status === "skipped" && c.skipReason === RULE_TIMED_OUT_SKIP_REASON
    );
    if (skipped.length === 0) continue;
    const num = (value: unknown): number | undefined =>
      typeof value === "number" && Number.isFinite(value) ? value : undefined;
    const errored = skipped.some((c) => classifyRuleOutcome(c) === "errored");
    const summary = result.checks.find(
      (c) => c.name === `${ruleId}-${errored ? "errors" : "timeouts"}`
    );
    // The summary's count is final. Without it (a published report may have cut the
    // row) the most any skipped row says: a fold keeps the pages it covered in
    // `occurrences` / `pagesTruncated`, a live row its running `pages`, else the
    // rows themselves.
    const pages =
      num(summary?.details?.pagesNotChecked) ??
      Math.max(
        skipped.length,
        ...skipped.map((c) =>
          Math.max(
            num(c.details?.pages) ?? 0,
            num(c.details?.occurrences) ?? 0,
            num(c.details?.pagesTruncated) ?? 0,
            c.pages?.length ?? 0
          )
        )
      );
    out.push({
      ruleId,
      name: result.meta.name,
      category: ruleCategoryCode(ruleId, result.meta.category),
      pages,
      budgetMs: num(skipped[0]!.details?.budgetMs),
      ...(errored
        ? {
            errored: true,
            ...(summary?.details?.site === true ? { site: true } : {}),
            ...(typeof skipped[0]!.details?.error === "string"
              ? { error: skipped[0]!.details.error }
              : {}),
          }
        : {}),
    });
  }
  return out;
}

/** "Leaked Secrets timed out on 2 pages (exceeded its 1000 ms time budget)". */
export function timedOutMessage(rule: TimedOutRule): string {
  if (rule.errored) {
    const first = rule.error ? ` (first error: ${rule.error})` : "";
    if (rule.site)
      return `${rule.name} hit an internal squirrelscan error and was not evaluated for the site${first}`;
    return `${rule.name} hit an internal squirrelscan error on ${rule.pages} page${rule.pages === 1 ? "" : "s"} and was not evaluated${first}`;
  }
  const budget =
    rule.budgetMs !== undefined
      ? ` (exceeded its ${rule.budgetMs} ms time budget)`
      : "";
  return `${rule.name} timed out on ${rule.pages} page${rule.pages === 1 ? "" : "s"}${budget}`;
}

/** The first pages a thrown rule's skipped rows name (rows, or the pages of a folded row), deduped. */
function erroredPages(result: ReportRuleResult): string[] {
  const out = new Set<string>();
  for (const c of result.checks) {
    if (classifyRuleOutcome(c) !== "errored") continue;
    if (c.pageUrl) out.add(c.pageUrl);
    for (const p of c.pages ?? []) out.add(p);
    if (out.size >= MAX_NOT_CHECKED_PAGES) break;
  }
  return [...out].slice(0, MAX_NOT_CHECKED_PAGES);
}

export function notCheckedRules(
  report: NotCheckedReportShape
): NotCheckedRule[] {
  const out: NotCheckedRule[] = [];
  for (const ruleId of Object.keys(report.ruleResults)) {
    const result = report.ruleResults[ruleId];
    if (!result) continue;
    const info = result.meta.severity === "info";
    const check = result.checks.find(
      (c) =>
        c.status === "skipped" &&
        c.skipReason !== undefined &&
        NOT_CHECKED_SKIP_REASONS.has(c.skipReason) &&
        // An info rule restates what another rule reports, except a discovery probe rule (#1794) and
        // ax/markdown-response's unanswered strict probe (repo#1322): its own finding is the one a
        // consumer would resolve by absence. The same holds for a domain-trust rule whose DNS lookup gave no answer.
        (!info ||
          isDiscoveryProbeSkipReason(c.skipReason) ||
          c.skipReason === DNS_NOT_CHECKED_SKIP_REASON ||
          c.skipReason === STRICT_PROBE_UNANSWERED_SKIP_REASON)
    );
    if (!check || check.skipReason === undefined) continue;
    const timedOut =
      check.skipReason === RULE_TIMED_OUT_SKIP_REASON
        ? timedOutRules({ ruleResults: { [ruleId]: result } })[0]
        : undefined;
    out.push({
      ruleId,
      name: result.meta.name,
      check: check.name,
      reason: check.skipReason,
      outcome: classifyRuleOutcome(check),
      ...(check.observation ? { observation: check.observation } : {}),
      // A timeout names the rule and the pages it did not check.
      message: timedOut ? timedOutMessage(timedOut) : check.message,
      hint: hintFor(check),
      ...causeOf(check),
      ...(timedOut?.errored && !timedOut.site
        ? { pages: erroredPages(result) }
        : {}),
    });
  }
  return out.sort(
    (a, b) => a.name.localeCompare(b.name) || a.ruleId.localeCompare(b.ruleId)
  );
}

/** Ensure a sentence ends with a period, without doubling one. */
function sentence(text: string): string {
  const trimmed = text.trim();
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/**
 * A not-checked rule as one list item under a "Not checked" heading, e.g.
 *   "Broken External Links. External link checking was off for this audit, so 12 external link(s)
 *   on the audited pages were not checked. Turn external link checks on to check them: ..."
 * The same sentence as {@link notCheckedLine} without its "Not checked: " lead-in.
 */
export function notCheckedDetailLine(rule: NotCheckedRule): string {
  return `${rule.name}. ${sentence(rule.message)} ${rule.hint}`;
}

/** {@link notCheckedDetailLine} for every not-checked rule; empty when none. */
export function notCheckedDetailLines(report: NotCheckedReportShape): string[] {
  return notCheckedRules(report).map(notCheckedDetailLine);
}

/**
 * One line per not-checked rule, e.g.
 *   "Not checked: Broken External Links. External link checking was off for
 *   this audit, so 12 external link(s) on the audited pages were not checked.
 *   Run a Surface or Full audit with external link checks on to check them."
 */
export function notCheckedLine(rule: NotCheckedRule): string {
  return `Not checked: ${notCheckedDetailLine(rule)}`;
}

/** {@link notCheckedLine} for every not-checked rule; empty when none. */
export function notCheckedLines(report: NotCheckedReportShape): string[] {
  return notCheckedRules(report).map(notCheckedLine);
}
