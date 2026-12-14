// What the three skip-reason predicates answer for every coded skip reason (#1661).
//
// This file ran green on the code that wrote the predicates out by hand, and must stay green
// now that they derive from one table: the refactor changes where the answers come from, not
// the answers.

import { describe, expect, test } from "bun:test";

import { IGNORED_SKIP_REASON } from "../src/ignore";
import {
  CLOUD_PREFETCH_OUT_OF_TIME_SKIP_REASON,
  CRAWL_CAPPED_SKIP_REASON,
  DNS_NOT_CHECKED_SKIP_REASON,
  EXTERNAL_LINKS_NOT_CHECKED_SKIP_REASON,
  EXTERNAL_LINKS_OUT_OF_TIME_SKIP_REASON,
  EXTERNAL_LINKS_OVER_CAP_SKIP_REASON,
  HEADERS_NOT_RECORDED_SKIP_REASON,
  LINK_TARGETS_NOT_FETCHED_SKIP_REASON,
  NOT_CHECKED_SKIP_REASONS,
  PAGES_NOT_FETCHED_SKIP_REASON,
  PRIVATE_TARGET_SKIP_REASON,
  RUNTIME_NOT_RECORDED_SKIP_REASON,
  STRICT_PROBE_UNANSWERED_SKIP_REASON,
  TARGETED_RUN_SKIP_REASON,
  TLS_CERTIFICATE_NOT_CHECKED_SKIP_REASON,
} from "../src/index";
import {
  CHECK_NOT_APPLICABLE_SKIP_REASON,
  CLASSIFIER_OFF_SKIP_REASON,
  ENTRY_NOT_FETCHED_SKIP_REASON,
  isRuleNotApplicableReason,
  isRuleWideGapSkipReason,
  NOT_APPLICABLE_SKIP_REASON,
  PAGE_TYPE_SKIP_REASON,
  RULE_TIMED_OUT_SKIP_REASON,
  SCAN_TRUNCATED_SKIP_REASON,
  UNREAD_PAGE_SKIP_REASON,
} from "../src/resolution";

// reason -> [rule-wide not applicable, rule-wide gap, in NOT_CHECKED_SKIP_REASONS]
const TABLE: Array<[string, boolean, boolean, boolean]> = [
  [NOT_APPLICABLE_SKIP_REASON, true, false, false],
  [PAGE_TYPE_SKIP_REASON, true, false, false],
  [CHECK_NOT_APPLICABLE_SKIP_REASON, false, false, false],
  [RULE_TIMED_OUT_SKIP_REASON, false, true, true],
  [UNREAD_PAGE_SKIP_REASON, false, true, false],
  [SCAN_TRUNCATED_SKIP_REASON, false, false, false],
  [CLASSIFIER_OFF_SKIP_REASON, false, false, false],
  // The home page rule with no verdict on the entry page (pub#2035): a check-scoped gap, listed as not checked.
  [ENTRY_NOT_FETCHED_SKIP_REASON, false, false, true],
  [TLS_CERTIFICATE_NOT_CHECKED_SKIP_REASON, false, false, true],
  // A domain-trust rule whose DNS lookup gave no answer: a check-scoped gap, listed as not checked.
  [DNS_NOT_CHECKED_SKIP_REASON, false, false, true],
  [EXTERNAL_LINKS_NOT_CHECKED_SKIP_REASON, false, false, true],
  [LINK_TARGETS_NOT_FETCHED_SKIP_REASON, false, false, true],
  // A page record stored without its response headers (repo#4641): a check-scoped gap, listed as not checked.
  [HEADERS_NOT_RECORDED_SKIP_REASON, false, false, true],
  // reliability/js-errors with pages the cloud render recorded no runtime data for (#704): a check-scoped gap, listed as not checked.
  [RUNTIME_NOT_RECORDED_SKIP_REASON, false, false, true],
  [EXTERNAL_LINKS_OVER_CAP_SKIP_REASON, false, false, true],
  [EXTERNAL_LINKS_OUT_OF_TIME_SKIP_REASON, false, false, true],
  [CRAWL_CAPPED_SKIP_REASON, false, false, true],
  // crawl/server-errors with pages the crawl failed to fetch (repo#2036): a check-scoped gap, listed as not checked.
  [PAGES_NOT_FETCHED_SKIP_REASON, false, false, true],
  // ax/markdown-response with a strict Accept: text/markdown request that got no answer (repo#1322).
  [STRICT_PROBE_UNANSWERED_SKIP_REASON, false, false, true],
  // A cloud service the prefetch had not got back when its budget ran out (repo#2129).
  [CLOUD_PREFETCH_OUT_OF_TIME_SKIP_REASON, false, false, true],
  // A targeted run (#1777): a whole-site rule has nothing to judge, so the rule-wide gap is also not checked.
  [TARGETED_RUN_SKIP_REASON, false, true, true],
  // Discovery probes with no verdict (#1794): check-scoped coverage gaps that are listed as not checked.
  ["discovery-probe-not-approved", false, false, true],
  ["discovery-probe-not-sent", false, false, true],
  ["discovery-probe-refused", false, false, true],
  ["discovery-probe-no-answer", false, false, true],
  ["discovery-probe-redirect-not-followed", false, false, true],
  ["analyze-offline", false, false, true],
  ["probe-level-too-low", false, false, true],
  ["probe-incomplete", false, false, true],
  ["excluded-by-config", false, false, true],
  ["crawl-stopped", false, false, true],
  [IGNORED_SKIP_REASON, false, false, false],
  [PRIVATE_TARGET_SKIP_REASON, false, false, false],
];

describe("the predicates over every coded skip reason", () => {
  for (const [reason, notApplicable, gap, notChecked] of TABLE) {
    test(`${reason}`, () => {
      expect(isRuleNotApplicableReason(reason)).toBe(notApplicable);
      expect(isRuleWideGapSkipReason(reason)).toBe(gap);
      expect(NOT_CHECKED_SKIP_REASONS.has(reason)).toBe(notChecked);
    });
  }

  test("free text and undefined are none of them", () => {
    for (const reason of ["Parse error", "No pages crawled", "", undefined]) {
      expect(isRuleNotApplicableReason(reason)).toBe(false);
      expect(isRuleWideGapSkipReason(reason)).toBe(false);
      expect(NOT_CHECKED_SKIP_REASONS.has(reason as string)).toBe(false);
    }
  });

  test("the not-checked set is exactly the reasons the table marks", () => {
    expect([...NOT_CHECKED_SKIP_REASONS].sort()).toEqual(
      TABLE.filter((r) => r[3])
        .map((r) => r[0])
        .sort()
    );
  });
});
