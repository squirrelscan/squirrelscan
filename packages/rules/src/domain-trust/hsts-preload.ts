// domain-trust/hsts-preload - whether the homepage's HSTS header meets the preload list's requirements
//
// Header-based eligibility only, read from the homepage response the crawl already holds: no request to
// hstspreload.org or any other service. A site with no usable HSTS header is left to security/hsts, which
// already reports it, so this rule says "not applicable" there instead of reporting the same gap twice.

import { HEADERS_NOT_RECORDED_SKIP_REASON } from "@squirrelscan/core-contracts";

import { headerPages } from "../security/header-pages";
import {
  getDocsUrl,
  type Rule,
  type RuleContext,
  type RuleResult,
} from "../types";
import { notApplicable } from "./target";

const RULE_ID = "domain-trust/hsts-preload";

/** hstspreload.org: max-age of at least one year. */
export const PRELOAD_MIN_MAX_AGE = 31_536_000;
/** What hstspreload.org recommends serving: two years. */
const RECOMMENDED_MAX_AGE = 63_072_000;

export interface HstsDirectives {
  maxAge: number | undefined;
  includeSubDomains: boolean;
  preload: boolean;
}

export function parseHsts(header: string): HstsDirectives {
  let maxAge: number | undefined;
  let includeSubDomains = false;
  let preload = false;
  for (const raw of header.split(";")) {
    const directive = raw.trim();
    const lower = directive.toLowerCase();
    if (lower === "includesubdomains") includeSubDomains = true;
    else if (lower === "preload") preload = true;
    else if (/^max-age\s*=/.test(lower) && maxAge === undefined) {
      const value = /^max-age\s*=\s*"?(\d{1,12})"?$/.exec(lower)?.[1];
      if (value !== undefined) maxAge = Number(value);
    }
  }
  return { maxAge, includeSubDomains, preload };
}

export function hstsPreload(ctx: RuleContext): RuleResult {
  const page = headerPages(ctx)[0];
  if (!page) {
    return notApplicable(
      "hsts-preload-not-applicable",
      "Not applicable: no page was crawled"
    );
  }
  if (!page.url.startsWith("https://")) {
    return notApplicable(
      "hsts-preload-not-applicable",
      "Not applicable: the site is not served over HTTPS (security/https covers it)"
    );
  }
  if (page.headersRecorded === false) {
    return {
      checks: [
        {
          name: "hsts-preload-not-checked",
          status: "skipped",
          message:
            "Not checked: the stored homepage carries no response headers",
          value: "not-checked",
          skipReason: HEADERS_NOT_RECORDED_SKIP_REASON,
        },
      ],
    };
  }

  const header = (page.headers ?? {})["strict-transport-security"];
  const hsts = header ? parseHsts(header) : undefined;
  if (!header || !hsts || hsts.maxAge === undefined || hsts.maxAge === 0) {
    return notApplicable(
      "hsts-preload-not-applicable",
      "Not applicable: the homepage sends no usable Strict-Transport-Security header, which security/hsts reports"
    );
  }

  const missing: string[] = [];
  if (hsts.maxAge < PRELOAD_MIN_MAX_AGE) {
    missing.push(
      `max-age is ${hsts.maxAge} seconds, under the ${PRELOAD_MIN_MAX_AGE} (one year) the list requires`
    );
  }
  if (!hsts.includeSubDomains) missing.push("includeSubDomains is missing");
  if (!hsts.preload) missing.push("preload is missing");

  if (missing.length === 0) {
    return {
      checks: [
        {
          name: "hsts-preload",
          status: "pass",
          message:
            "The HSTS header meets the preload list's requirements: max-age of at least one year, includeSubDomains and preload",
          value: header,
          details: { maxAge: hsts.maxAge },
        },
      ],
    };
  }

  const wanted = `Strict-Transport-Security: max-age=${Math.max(hsts.maxAge, RECOMMENDED_MAX_AGE)}; includeSubDomains; preload`;
  return {
    checks: [
      {
        name: "hsts-preload-ineligible",
        status: "warn",
        message: `The HSTS header is not eligible for the browser preload list: ${missing.join("; ")}. Set it only once every subdomain is served over HTTPS, because preloading is slow to undo`,
        value: header,
        expected: wanted,
        details: {
          level: "notice",
          maxAge: hsts.maxAge,
          includeSubDomains: hsts.includeSubDomains,
          preload: hsts.preload,
        },
      },
    ],
  };
}

export const hstsPreloadRule: Rule = {
  meta: {
    id: RULE_ID,
    name: "HSTS Preload Eligibility",
    description:
      "Checks that the homepage's Strict-Transport-Security header meets the browser preload list's requirements (max-age of one year, includeSubDomains, preload)",
    solution: `To join the browser HSTS preload list, serve Strict-Transport-Security: max-age=63072000; includeSubDomains; preload on the homepage over HTTPS, make sure every subdomain works over HTTPS, then submit the domain at hstspreload.org. Preloading is slow to undo, so add preload only when you are sure. A site with no HSTS header at all is reported by security/hsts. Docs: ${getDocsUrl(RULE_ID)}`,
    category: "security",
    scope: "site",
    findingScope: "page",
    severity: "info",
    weight: 1,
    // A dev server or private-network host is not the delivery edge (pub#629).
    skipOnPrivateTarget: true,
    checks: [
      { name: "hsts-preload-ineligible", outcome: "problem" },
      {
        name: "hsts-preload",
        outcome: "clean",
        clears: ["hsts-preload-ineligible"],
      },
      { name: "hsts-preload-not-applicable", outcome: "skipped" },
      { name: "hsts-preload-not-checked", outcome: "skipped" },
    ],
  },

  run: hstsPreload,
};
