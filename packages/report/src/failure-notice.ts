// Shared, framework-agnostic copy for a failed/blocked audit (#792, #935).
// Single source of truth for both the static report's `FailureNotice`
// (output/html.tsx) and the dashboard's report-detail notice: a blocked run
// reads the same everywhere — the SITE refused our crawler, not a
// squirrelscan outage. Plain strings only (no JSX) so it renders in any
// consumer; pure so it can be unit-tested without rendering a page.

import {
  isAuditFailed,
  summarizeRefusedFetches,
  wafBlockHeadline,
  type AuditFailureReasonCode,
  type AuditStatus,
  type AuditStatusReasonCode,
  type RefusedFetch,
  type WafBlockedPage,
} from "@squirrelscan/core-contracts";
import {
  auditFailureCause,
  auditFailureNextStep,
  classifyAuditFailureReasonText,
  isAuditFailureReasonCode,
} from "@squirrelscan/core-contracts/failure-reason";

import { wafBlockedSteps } from "./waf-blocked";

export interface AuditFailureNotice {
  /** Which failure shape — drives the destructive-vs-muted framing. */
  tone: "blocked" | "failed";
  heading: string;
  /** Lead paragraph(s) before any steps. */
  body: string[];
  /** Intro line above the steps list (blocked only). */
  stepsIntro?: string;
  /** Actionable steps (blocked only). */
  steps: string[];
  /** Line introducing the local-run fallback command. */
  cliIntro: string;
  /** The command to run the audit locally, e.g. `squirrel audit example.com`. */
  cliCommand: string;
}

/**
 * Build the failure notice for a report status, or `null` for a normal
 * (completed/partial) audit that needs no notice. `target` is the site the
 * local-run hint should reference (a bare domain or URL).
 *
 * `reasonCode` (#1822) swaps the failed-tone copy for the class the crawler
 * actually hit, so a dead DNS record and an expired certificate no longer read
 * the same. Omitted, or `unknown`, keeps the pre-#1822 wording verbatim: that
 * is the copy every stored report and every unattributable failure ships with,
 * and the HTML report's visible copy is pinned to it (#935).
 */
export function getAuditFailureNotice(
  status: AuditStatus | null | undefined,
  target: string,
  /**
   * Set when the crawl was throttled (#1829). A rate-limited block and a
   * bot-wall block look identical in `status`, but their remedies are
   * opposites — allowlisting a crawler does nothing about a throttle, and
   * slowing down does nothing about a WAF — so the notice has to say which.
   */
  rateLimited?: { pages: number; hosts: string[] },
  reasonCode?: AuditFailureReasonCode,
  /**
   * Set (already sanitised, see `safeWafBlocked`) when the audited page itself
   * was a WAF or bot-manager challenge or block page (#1253). The remedy is to
   * open the crawl to us, which neither the rate-limit nor the generic block
   * copy says.
   */
  wafSeed?: WafBlockedPage,
  /** The stored reason sentence; narrows a 402 to its pay-per-crawl or paused-account wording (#2474). */
  statusReason?: string
): AuditFailureNotice | null {
  if (!isAuditFailed(status)) return null;

  const cliCommand = `squirrel audit ${target}`;

  if (status === "blocked" && wafSeed) {
    return {
      tone: "blocked",
      heading: wafSeed.provider
        ? `${wafSeed.provider} blocked the audit`
        : "Your site's bot protection blocked the audit",
      body: [
        `${wafBlockHeadline(wafSeed)} Saw: ${wafSeed.signal}, HTTP ${wafSeed.status}. This is a block on your side, not a squirrelscan outage.`,
      ],
      stepsIntro: "To get a full audit, try one of these:",
      steps: wafBlockedSteps(),
      cliIntro: "Or run the audit from a network the site trusts:",
      cliCommand,
    };
  }

  if (status === "blocked" && rateLimited && rateLimited.pages > 0) {
    const hosts =
      rateLimited.hosts.length > 0 ? rateLimited.hosts.join(", ") : "the host";
    return {
      tone: "blocked",
      heading: "Your site rate limited the audit",
      body: [
        `${hosts} answered our crawler with rate limiting (429 or 430) before we could read any pages, so there was nothing to audit. This is throttling, not bot protection: allowlisting our crawler will not change it.`,
      ],
      stepsIntro: "To get a full audit, try one of these:",
      steps: [
        "Crawl the site more slowly: set `per_host_concurrency = 1` and `per_host_delay_ms = 500` under `[crawler]` in squirrel.toml.",
        "Raise `max_backoff_ms` so the crawl waits longer for the host to recover.",
        "Run the audit when the site is under less load.",
      ],
      cliIntro: "Or run it locally with those settings:",
      cliCommand,
    };
  }

  if (status === "blocked") {
    return {
      tone: "blocked",
      heading: "Your site blocked the audit",
      body: [
        "Your site refused our crawler before we could read any pages. Bot protection, a firewall rule, an auth wall, or rate limiting returned a 403 or 429, so there was nothing to audit. This is a block on your side, not a squirrelscan outage.",
      ],
      stepsIntro: "To get a full audit, try one of these:",
      steps: [
        "Allowlist the squirrelscan crawler in your WAF or bot protection.",
        "Turn off bot fight mode (or the blocking rule) for the audit.",
      ],
      cliIntro: "Or run the audit from a trusted network:",
      cliCommand,
    };
  }

  if (reasonCode && reasonCode !== "unknown") {
    return {
      tone: "failed",
      heading: "We couldn't audit your site",
      body: [
        auditFailureCause(reasonCode, statusReason),
        auditFailureNextStep(reasonCode, "second", statusReason),
      ],
      steps: [],
      cliIntro: "Or run it locally:",
      cliCommand,
    };
  }

  return {
    tone: "failed",
    heading: "We couldn't audit your site",
    body: [
      "We couldn't fetch any pages from your site, so there was nothing to audit. The site may have been down, unreachable, or timing out when we tried.",
      "Check that the site is reachable and try again.",
    ],
    steps: [],
    cliIntro: "Or run it locally:",
    cliCommand,
  };
}

/**
 * The failure class to render a report with (#1822): the stored
 * `statusReasonCode` when the report has one, otherwise recovered from the
 * reason text so reports published before #1822 still get class-specific copy.
 * Never returns undefined: an unattributable failure is `unknown`, which is
 * still a failure and never an absence of one.
 */
export function reportFailureReasonCode(report: {
  statusReason?: string;
  statusReasonCode?: AuditStatusReasonCode;
}): AuditFailureReasonCode {
  // `max_duration` marks a partial report, never a failure, so it is not a failure class.
  return isAuditFailureReasonCode(report.statusReasonCode)
    ? report.statusReasonCode
    : classifyAuditFailureReasonText(report.statusReason);
}

/**
 * One line per page whose body could not be decoded, e.g.
 * `https://example.com/a (content-encoding: br)`. Empty when none failed.
 */
export function undecodableFetchLines(report: {
  undecodableFetches?: readonly { url: string; contentEncoding: string }[];
}): string[] {
  return (report.undecodableFetches ?? []).map(
    (f) => `${f.url} (content-encoding: ${f.contentEncoding})`
  );
}

/**
 * One line per root fetch the site refused, e.g.
 * `/robots.txt: HTTP 403 (Cloudflare)`. Empty when nothing was refused. Shared
 * so every renderer names the same refusals the same way; the caller escapes
 * for its own format.
 */
export function refusedFetchLines(report: {
  refusedFetches?: readonly RefusedFetch[];
}): string[] {
  return summarizeRefusedFetches(report.refusedFetches ?? []);
}
