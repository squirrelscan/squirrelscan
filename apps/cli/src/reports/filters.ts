// Category/severity filtering for reports

import type { AuditReport, CheckResult } from "@/types";

import {
  ACCEPTED_CATEGORY_CODES,
  getCategoryGroup,
  groupOverrideOf,
  GROUP_CODES,
  isValidGroup,
  ruleMatchesCategoryFilter,
  type RuleGroup,
} from "@squirrelscan/rules";

export type SeverityLevel = "error" | "warning" | "all";

/** Every category code a user may type: the display categories plus the old names, kept as aliases. */
export const VALID_CATEGORY_CODES: readonly string[] = [
  ...ACCEPTED_CATEGORY_CODES,
  "other",
];

export function isAcceptedCategory(code: string): boolean {
  return VALID_CATEGORY_CODES.includes(code);
}

/**
 * Filter report by categories.
 * Filters ruleResults (the authoritative source for grouped reports).
 * page.checks and siteChecks are not filtered since they lack ruleId context.
 *
 * A display-category name (`trust`, `onpage`, ...) matches by the rule's display category; a name that
 * exists only in the old taxonomy (`core`, `eeat`, `legal`, `adblock`, ...) matches the rule's old
 * category, so saved commands keep selecting what they always did.
 */
export function filterByCategory(
  report: AuditReport,
  categories: string[]
): AuditReport {
  // Filter ruleResults - this is what groupIssuesByCategory uses
  const filteredRuleResults = Object.fromEntries(
    Object.entries(report.ruleResults).filter(([ruleId, result]) =>
      categories.some((code) =>
        ruleMatchesCategoryFilter(code, ruleId, result.meta.category)
      )
    )
  );

  return {
    ...report,
    ruleResults: filteredRuleResults,
  };
}

/** Parse a comma-separated `--group` value; unknown ids come back in `invalid`. */
export function parseGroupArg(value: string): {
  groups: RuleGroup[];
  invalid: string[];
} {
  const ids = value
    .split(",")
    .map((g) => g.trim().toLowerCase())
    .filter((g) => g.length > 0);
  return {
    groups: ids.filter(isValidGroup),
    invalid: ids.filter((g) => !isValidGroup(g)),
  };
}

export const VALID_GROUPS_TEXT = GROUP_CODES.join(", ");

/** Keep only issues from categories in the given rule groups (#626). */
export function filterByGroup(
  report: AuditReport,
  groups: RuleGroup[]
): AuditReport {
  // A rule's group is its old category's group (so the four group scores are unchanged), unless overridden.
  const wanted = new Set<string>(groups);
  return {
    ...report,
    ruleResults: Object.fromEntries(
      Object.entries(report.ruleResults).filter(([ruleId, result]) =>
        wanted.has(
          groupOverrideOf(ruleId) ?? getCategoryGroup(result.meta.category)
        )
      )
    ),
  };
}

// Filter report by severity level
export function filterBySeverity(
  report: AuditReport,
  level: SeverityLevel
): AuditReport {
  if (level === "all") return report;

  const shouldInclude = (check: CheckResult): boolean => {
    if (level === "error") {
      return check.status === "fail";
    }
    return check.status === "fail" || check.status === "warn";
  };

  // Filter page checks
  const filteredPages = report.pages.map((page) => ({
    ...page,
    checks: page.checks.filter(shouldInclude),
  }));

  // Filter site checks
  const filteredSiteChecks = report.siteChecks.filter(shouldInclude);

  return {
    ...report,
    pages: filteredPages,
    siteChecks: filteredSiteChecks,
  };
}
