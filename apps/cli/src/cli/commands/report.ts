// squirrelscan report [audit-id] - CLI wrapper

import { isAuditFailed } from "@squirrelscan/core-contracts";
import {
  buildWcagChecklist,
  scanScopeTargeted,
  wcagChecklistCsv,
  wcagChecklistMarkdown,
} from "@squirrelscan/report";
import { defineCommand } from "citty";

import type { AuditReport } from "@/types";

import {
  generateConsoleReport,
  generateTextReport,
  generateJsonReport,
  generateHtmlReport,
  generateMarkdownReport,
  generateXmlReport,
  generateLlmReport,
} from "@/audit/report";
import { OUTPUT_FORMATS_HELP } from "@/constants";
import {
  type AuditSource,
  loadReport,
  validateFormat,
  listStoredAudits,
  getStoredAudit,
  getStoredAuditByPrefix,
  getLatestAudit,
} from "@/controllers/report";
import { savePublishedReportInfo } from "@/controllers/report/publish";
import {
  publishReport,
  type ReportVisibility,
} from "@/controllers/report/publish";
import { domainToProjectName, resolveProjectDbPath } from "@/crawler/storage";
import {
  LOCAL_HOST_NOT_PUBLISHED_LINE,
  nonPublicHostLabel,
} from "@/lib/non-public-host";
import { scheduleSummaryLine } from "@/lib/schedule-notice";
import { diffReports, isSameBaseUrl } from "@/reports/diff";
import {
  generateDiffConsole,
  generateDiffJson,
  generateDiffLlm,
  generateDiffMarkdown,
  generateDiffText,
} from "@/reports/diff/output";
import {
  filterByCategory,
  isAcceptedCategory,
  filterByGroup,
  parseGroupArg,
  VALID_GROUPS_TEXT,
} from "@/reports/filters";
import { wcagChecklistRules } from "@/reports/output/markdown";
import { writeReportFile } from "@/reports/utils";
import { DISPLAY_CATEGORY_IDS } from "@squirrelscan/rules";
import { warnIfSessionUnreadable } from "@/self/credentials";
import { safeExit } from "@/self/updater";
import { isUUID, isShortId } from "@/utils";

import { printFooter } from "../banner";
import { printDatabaseLockWarningIfNeeded } from "../db-lock-warning";
import { resolvePublishDecision } from "./audit";

/**
 * Whether `squirrel report --publish` uploads this report: the same guard the
 * audit's own publish runs (`resolvePublishDecision`), so the two paths cannot
 * drift (repo#1082). The flag is always explicit here, and an explicit
 * `--publish` of a rule-filtered (`partialAudit`) or targeted run publishes on
 * the audit path too, so a marked report publishes, carrying its
 * `partialAudit` marker in the payload. A local or private-network host never
 * does (#1841). Signed-in is assumed: `publishReport` refuses a signed-out run
 * with its own error.
 */
export function reportPublishDecision(
  report: Pick<AuditReport, "baseUrl" | "partialAudit" | "scanScope">
): boolean {
  return resolvePublishDecision({
    signedIn: true,
    offline: false,
    explicitPublish: true,
    noPublish: false,
    configPublish: true,
    ruleFilterActive: report.partialAudit !== undefined,
    targeted: scanScopeTargeted(report) !== null,
    nonPublicHost: nonPublicHostLabel(report.baseUrl) !== null,
  });
}

/**
 * Filter report by severity
 */
function filterBySeverity(
  report: AuditReport,
  severity: "error" | "warning" | "all"
): AuditReport {
  if (severity === "all") return report;

  const filteredPages = report.pages.map((page) => ({
    ...page,
    checks: page.checks.filter((c) => {
      if (severity === "error") return c.status === "fail";
      if (severity === "warning") return c.status === "warn";
      return true;
    }),
  }));

  return {
    ...report,
    pages: filteredPages,
  };
}

export function formatAuditListDate(startedAt: number): string {
  return new Date(startedAt).toLocaleString();
}

/** Width of the date column: the longest rendered date (and the header) plus a 2-space gutter. */
export function auditListDateWidth(dates: string[]): number {
  return Math.max("Date".length, ...dates.map((d) => d.length)) + 2;
}

/**
 * Print audit list table
 */
export function printAuditList(
  audits: Array<{
    id: string;
    baseUrl: string;
    startedAt: number;
    status: string;
    stats: { pagesTotal: number };
    published?: {
      url: string;
      visibility: string;
    };
    /** Set once `self disk --prune` reclaimed this audit's data (#1912). */
    retiredAt?: number;
  }>
): void {
  if (audits.length === 0) {
    console.log("No stored audits found.");
    console.log('Run "squirrel audit <url>" to create your first audit.');
    return;
  }

  // Size the date column from the rendered values: locale dates vary in width
  // (e.g. "11/17/2026, 10:32:20 AM"), so a fixed width ran into the next column (#2095).
  const dates = audits.map((a) => formatAuditListDate(a.startedAt));
  const dateWidth = auditListDateWidth(dates);

  console.log("Recent Audits:");
  console.log("=".repeat(90));
  console.log(
    "ID".padEnd(11) +
      "Date".padEnd(dateWidth) +
      "Pages".padEnd(8) +
      "Status".padEnd(12) +
      "Published"
  );
  console.log("-".repeat(90));

  for (const [index, audit] of audits.entries()) {
    const date = dates[index] ?? "";
    const pages = audit.stats.pagesTotal.toString();
    const id = audit.id.slice(0, 8);
    const published = audit.published?.visibility ?? "-";
    // A reclaimed audit is still listed — that is the point of keeping the crawl
    // row — but it cannot be opened, so the status column says so rather than
    // leaving the user to find out by trying.
    const status = audit.retiredAt === undefined ? audit.status : "retired";

    console.log(
      id.padEnd(11) +
        date.padEnd(dateWidth) +
        pages.padEnd(8) +
        status.padEnd(12) +
        published
    );
    console.log(`  ${audit.baseUrl}`);
    if (audit.retiredAt !== undefined) {
      console.log(
        `  data reclaimed on ${new Date(audit.retiredAt).toISOString().slice(0, 10)}; this audit can no longer be opened`
      );
    }
    if (audit.published) {
      console.log(`  → ${audit.published.url}`);
    }
  }

  console.log("");
  console.log(`Total: ${audits.length} audits`);
  console.log('Use "squirrel report <audit-id>" to view a specific audit.');
}

/**
 * The site's default project database, for a report read from a JSON file.
 * Undefined when the url names no usable project (a hostless `file:` url
 * resolves to ""): the report is already published by then, and the local mark
 * is the part that may be skipped, never the run that may crash (#625).
 */
function defaultProjectDbPath(baseUrl: string): string | undefined {
  try {
    return resolveProjectDbPath(domainToProjectName(baseUrl));
  } catch {
    return undefined;
  }
}

/**
 * Said on stderr when the accessibility checklist (repo#3094) is built from a report read with --input,
 * by `--wcag-checklist` or inside a markdown report.
 */
export const WCAG_CHECKLIST_INPUT_NOTE =
  "Accessibility checklist with --input: passing checks are not read back from a JSON file, so a rule with no finding reads as not run";

/** repo#3094: a failed or blocked audit ran no rules, so it gets no checklist. */
export const WCAG_CHECKLIST_FAILED_AUDIT =
  "No accessibility checklist for a failed or blocked audit: no rules ran";

/**
 * The `--wcag-checklist` output kind: a bare flag (citty passes `true`, or an empty string) means
 * markdown. Null for anything but markdown or csv.
 */
export function wcagChecklistKind(value: unknown): "markdown" | "csv" | null {
  if (value === true || value === "") return "markdown";
  if (typeof value !== "string") return null;
  const kind = value.toLowerCase();
  return kind === "markdown" || kind === "csv" ? kind : null;
}

export const report = defineCommand({
  meta: {
    name: "report",
    description:
      "Query and view stored audit reports (findings; issues are available in squirrelscan cloud: https://docs.squirrelscan.com/cli/report)",
  },
  args: {
    id: {
      type: "positional",
      description:
        "Audit ID (UUID or 8-char prefix) or domain name (defaults to latest)",
      required: false,
    },
    list: {
      type: "boolean",
      alias: "l",
      description: "List recent audits",
    },
    severity: {
      type: "string",
      description: "Filter by severity: error, warning, all (default: all)",
    },
    category: {
      type: "string",
      description:
        "Filter by categories: security,onpage,content,links,... (comma-separated; old names such as core and eeat still work)",
    },
    group: {
      type: "string",
      description:
        "Filter by rule groups: seo,performance,security,ai (comma-separated; combines with --category)",
    },
    format: {
      type: "string",
      alias: "f",
      description: `Output format: ${OUTPUT_FORMATS_HELP} (default: console)`,
    },
    diff: {
      type: "string",
      description:
        "Compare current report against baseline (audit ID or domain)",
    },
    regressionSince: {
      type: "string",
      description:
        "Compare latest (or current) report against baseline (audit ID or domain)",
    },
    allowCrossSite: {
      type: "boolean",
      description: "Allow diff across different base URLs",
    },
    output: {
      type: "string",
      alias: "o",
      description: "Output file path",
    },
    input: {
      type: "string",
      alias: "i",
      description: "Load from JSON file (fallback mode)",
    },
    publish: {
      type: "boolean",
      alias: "p",
      description: "Publish report to a shareable report link",
    },
    visibility: {
      type: "string",
      description:
        "Visibility when publishing: public, unlisted, private (default: unlisted)",
    },
    summary: {
      type: "boolean",
      description:
        "Print only the score, category breakdown, and issue counts, with no per-issue detail (console format only)",
    },
    includePassed: {
      type: "boolean",
      description:
        "Also list the rules that passed, with how many pages each passed on",
    },
    wcagChecklist: {
      type: "string",
      description:
        "Print only the accessibility checklist (what the rules found per WCAG 2.2 A/AA criterion) instead of the report: markdown (the default for a bare flag) or csv. Not a conformance claim",
    },
    includeInfo: {
      type: "boolean",
      description:
        "Also list info checks (notes that are not findings) in the llm format. The JSON report always has them",
    },
    fullReport: {
      type: "boolean",
      description:
        "Build the whole report body for a very large crawl instead of a sampled one (more memory)",
    },
    includePages: {
      type: "boolean",
      description:
        "JSON only: list every crawled page with its HTTP status and how many rules reported on it (capped at 2000 entries, marked with pagesTruncated)",
    },
  },
  async run({ args }) {
    // Loud warning for an unreadable/corrupt session (EACCES, corrupt JSON,
    // ...) — was audit-only (#805), extended to every command entry (#1062).
    warnIfSessionUnreadable();

    // --summary is console-only (#1067), same as `squirrel audit`.
    if (args.summary && args.format && args.format !== "console") {
      console.error(
        `--summary only applies to console output, got --format ${args.format}`
      );
      return safeExit(1);
    }
    // --publish returns before any report is rendered, so --summary would
    // silently do nothing rather than error like the --format case above.
    if (args.summary && args.publish) {
      console.error("--summary has no effect when combined with --publish");
      return safeExit(1);
    }
    // Diff/regression/list console output uses its own renderers that never
    // read --summary, so error instead of silently printing full output.
    if (args.summary && (args.diff || args.regressionSince || args.list)) {
      console.error(
        "--summary is not supported with --diff, --regression-since, or --list"
      );
      return safeExit(1);
    }

    // Same reasoning as --summary above: neither path renders a report.
    if (args.includePassed && args.publish) {
      console.error(
        "--include-passed has no effect when combined with --publish"
      );
      return safeExit(1);
    }
    if (
      args.includePassed &&
      (args.diff || args.regressionSince || args.list)
    ) {
      console.error(
        "--include-passed is not supported with --diff, --regression-since, or --list"
      );
      return safeExit(1);
    }

    if (args.diff && args.regressionSince) {
      console.error("Use either --diff or --regression-since, not both.");
      return safeExit(1);
    }

    // List mode
    if (args.list) {
      const listResult = await listStoredAudits(10);
      if (!listResult.ok) {
        console.error(listResult.error.message);
        printDatabaseLockWarningIfNeeded(listResult.error.message);
        return safeExit(1);
      }
      printAuditList(listResult.data);
      printFooter();
      return;
    }

    // #1260: the per-page rule count is only worth computing for the JSON pages list.
    const reconstruct = {
      ...(args.fullReport ? { fullBody: true } : {}),
      includePageRuleCounts: Boolean(
        args.includePages && (args.format ?? "console") === "json"
      ),
    };

    const resolveAuditRef = async (ref: string, source?: AuditSource) => {
      if (isUUID(ref)) {
        return await getStoredAudit(ref, undefined, source, reconstruct);
      }
      if (isShortId(ref)) {
        return await getStoredAuditByPrefix(
          ref,
          undefined,
          source,
          reconstruct
        );
      }

      let domain = ref;
      if (!domain.startsWith("http://") && !domain.startsWith("https://")) {
        domain = `https://${domain}`;
      }
      return await getLatestAudit(domain, undefined, source, reconstruct);
    };

    const isDiffMode = Boolean(args.diff || args.regressionSince);

    // Load report from source
    let loadResult;
    // The database a stored audit came from; `--publish` marks it there (#625).
    const source: AuditSource = {};

    if (args.input) {
      // Load from JSON file (sync)
      loadResult = loadReport(args.input);
    } else if (args.id) {
      loadResult = await resolveAuditRef(args.id, source);

      if (!loadResult.ok) {
        console.error(loadResult.error.message);
        printDatabaseLockWarningIfNeeded(loadResult.error.message);
        return safeExit(1);
      }
    } else {
      // Load latest audit globally (async)
      loadResult = await getLatestAudit(
        undefined,
        undefined,
        source,
        reconstruct
      );

      if (!loadResult.ok) {
        console.error("No audits found. Run 'squirrel audit <url>' first");
        return safeExit(1);
      }
    }

    if (!loadResult.ok) {
      console.error(loadResult.error.message);
      printDatabaseLockWarningIfNeeded(loadResult.error.message);
      return safeExit(1);
    }

    let reportData = loadResult.data;

    // Diff mode
    if (isDiffMode) {
      if (args.publish) {
        console.error("Diff reports cannot be published.");
        return safeExit(1);
      }

      const baselineRef = (args.diff ?? args.regressionSince) as string;
      const baselineResult = await resolveAuditRef(baselineRef);
      if (!baselineResult.ok) {
        console.error(baselineResult.error.message);
        printDatabaseLockWarningIfNeeded(baselineResult.error.message);
        return safeExit(1);
      }

      let currentReport = reportData;
      let baselineReport = baselineResult.data;

      if (!args.id && !args.input && args.regressionSince) {
        const latestForBase = await getLatestAudit(baselineReport.baseUrl);
        if (latestForBase.ok) {
          currentReport = latestForBase.data;
        }
      }

      if (
        !args.allowCrossSite &&
        !isSameBaseUrl(baselineReport, currentReport)
      ) {
        console.error(
          "Base URL mismatch between baseline and current reports. Use --allow-cross-site to override."
        );
        return safeExit(1);
      }

      // Apply category filter before diff
      if (args.category) {
        const categories = args.category
          .split(",")
          .map((c) => c.trim().toLowerCase());
        const invalidCategories = categories.filter(
          (c) => !isAcceptedCategory(c)
        );
        if (invalidCategories.length > 0) {
          console.error(`Invalid category: ${invalidCategories.join(", ")}`);
          console.error(`Valid categories: ${DISPLAY_CATEGORY_IDS.join(", ")} (old names such as core, eeat and legal also work)`);
          return safeExit(1);
        }
        currentReport = filterByCategory(
          currentReport,
          categories
        );
        baselineReport = filterByCategory(
          baselineReport,
          categories
        );
      }

      if (args.group) {
        const { groups, invalid } = parseGroupArg(args.group);
        if (invalid.length > 0 || groups.length === 0) {
          console.error(`Invalid group: ${invalid.join(", ") || args.group}`);
          console.error(`Valid groups: ${VALID_GROUPS_TEXT}`);
          return safeExit(1);
        }
        currentReport = filterByGroup(currentReport, groups);
        baselineReport = filterByGroup(baselineReport, groups);
      }

      if (args.severity) {
        const severity = args.severity as "error" | "warning" | "all";
        if (!["error", "warning", "all"].includes(severity)) {
          console.error(
            "Invalid severity. Use: error, warning, or all (default: all)"
          );
          return safeExit(1);
        }
      }

      // Validate and generate diff output
      const format = args.format ?? "console";
      const formatResult = validateFormat(format);
      if (!formatResult.ok) {
        console.error(formatResult.error.message);
        printDatabaseLockWarningIfNeeded(formatResult.error.message);
        return safeExit(1);
      }

      if (["html", "xml"].includes(formatResult.data)) {
        console.error("Diff mode does not support html or xml output.");
        return safeExit(1);
      }

      const diffReport = diffReports(baselineReport, currentReport, {
        severity: args.severity as "error" | "warning" | "all" | undefined,
      });

      if (formatResult.data === "console") {
        generateDiffConsole(diffReport);
      } else if (formatResult.data === "text") {
        generateDiffText(diffReport, args.output);
      } else if (formatResult.data === "json") {
        generateDiffJson(diffReport, args.output);
      } else if (formatResult.data === "markdown") {
        generateDiffMarkdown(diffReport, args.output);
      } else if (formatResult.data === "llm") {
        generateDiffLlm(diffReport, args.output);
      }

      printFooter();
      return;
    }

    // Apply filters
    if (args.severity) {
      const severity = args.severity as "error" | "warning" | "all";
      if (!["error", "warning", "all"].includes(severity)) {
        console.error(
          "Invalid severity. Use: error, warning, or all (default: all)"
        );
        return safeExit(1);
      }
      reportData = filterBySeverity(reportData, severity);
    }

    if (args.category) {
      const categories = args.category
        .split(",")
        .map((c) => c.trim().toLowerCase());
      const invalidCategories = categories.filter((c) => !isAcceptedCategory(c));
      if (invalidCategories.length > 0) {
        console.error(`Invalid category: ${invalidCategories.join(", ")}`);
        console.error(`Valid categories: ${DISPLAY_CATEGORY_IDS.join(", ")} (old names such as core, eeat and legal also work)`);
        return safeExit(1);
      }
      reportData = filterByCategory(reportData, categories);
    }

    if (args.group) {
      const { groups, invalid } = parseGroupArg(args.group);
      if (invalid.length > 0 || groups.length === 0) {
        console.error(`Invalid group: ${invalid.join(", ") || args.group}`);
        console.error(`Valid groups: ${VALID_GROUPS_TEXT}`);
        return safeExit(1);
      }
      reportData = filterByGroup(reportData, groups);
    }

    // #1841: a report of a local or private-network target is never published.
    // The audit's own publish path refuses these, and `squirrel report
    // --publish` is the same handoff by another route: a hosted report for
    // http://localhost:3000 is a dashboard card nothing in the cloud can
    // screenshot, re-audit or schedule. Checked on the report's AUDITED url,
    // which is the thing the cloud would have to reach.
    //
    // Falls THROUGH to the normal output below rather than exiting: the report
    // exists and the user asked to see it, so the only thing withheld is the
    // upload. On stderr so a `-f json` pipeline stays clean.
    const publishNonPublicHost = args.publish
      ? nonPublicHostLabel(reportData.baseUrl)
      : null;
    if (publishNonPublicHost) {
      console.error(LOCAL_HOST_NOT_PUBLISHED_LINE);
    }

    // Handle publish flag - skip report output when publishing. The audit's
    // publish guard decides, as it does for `squirrel audit --publish` (repo#1082).
    if (args.publish && reportPublishDecision(reportData)) {
      // Validate visibility if provided
      const validVisibilities: ReportVisibility[] = [
        "public",
        "unlisted",
        "private",
      ];
      const visibility = (args.visibility as ReportVisibility) ?? "unlisted";

      if (!validVisibilities.includes(visibility)) {
        console.error(
          `Invalid visibility: ${visibility}. Use: public, unlisted, or private`
        );
        return safeExit(1);
      }

      const publishResult = await publishReport(reportData, {
        visibility,
        // repo#4172: a stored audit publishes its page rows too. A report read
        // from a file has no store to read them from.
        ...(source.dbPath && reportData.crawlId
          ? {
              pageMapSource: {
                dbPath: source.dbPath,
                crawlId: reportData.crawlId,
              },
            }
          : {}),
      });

      if (!publishResult.ok) {
        console.error(`Failed to publish: ${publishResult.error.message}`);
        printDatabaseLockWarningIfNeeded(publishResult.error.message);
        return safeExit(1);
      }

      // Just output the URL
      console.log(publishResult.data.url);

      // #2184, #2225: the same recurring-audit disclosure the audit command
      // prints, from the same renderer, but on STDERR. This path's contract is
      // a bare URL on stdout, the one people pipe into other commands, so the
      // notice goes where the errors already go and the pipe keeps working.
      const scheduleLine = scheduleSummaryLine(publishResult.data.schedule);
      if (scheduleLine) console.error(scheduleLine);

      // Save published report info for tracking in report --list, in the
      // database the audit was loaded from. A report read from a JSON file has
      // none, so it is marked in its site's default project when that holds it.
      const dbPath = source.dbPath ?? defaultProjectDbPath(reportData.baseUrl);
      if (reportData.crawlId && dbPath) {
        await savePublishedReportInfo(
          dbPath,
          reportData.crawlId,
          publishResult.data.id,
          publishResult.data.url,
          publishResult.data.visibility
        );
      }
      return;
    }

    // repo#3094: the accessibility checklist on its own, for a manual review pass.
    if (args.wcagChecklist !== undefined) {
      const kind = wcagChecklistKind(args.wcagChecklist);
      if (!kind) {
        console.error(
          `--wcag-checklist takes markdown or csv, got "${String(args.wcagChecklist)}"`
        );
        return safeExit(1);
      }
      // A failed or blocked audit ran no rules, so every criterion would read
      // as not run. The markdown report prints no checklist for it either.
      if (isAuditFailed(reportData.status)) {
        console.error(WCAG_CHECKLIST_FAILED_AUDIT);
        return safeExit(1);
      }
      if (args.input) console.error(WCAG_CHECKLIST_INPUT_NOTE);
      const rows = buildWcagChecklist(reportData, wcagChecklistRules());
      const text =
        kind === "csv" ? wcagChecklistCsv(rows) : wcagChecklistMarkdown(rows);
      if (args.output) {
        writeReportFile(args.output, text);
        console.log(`Accessibility checklist saved to: ${args.output}`);
      } else {
        process.stdout.write(text);
      }
      return;
    }

    // Validate and generate output
    const format = args.format ?? "console";
    const formatResult = validateFormat(format);
    if (!formatResult.ok) {
      console.error(formatResult.error.message);
      printDatabaseLockWarningIfNeeded(formatResult.error.message);
      return safeExit(1);
    }

    // Generate output
    // console, text, json, markdown, llm: stdout by default (pipeable)
    // html: file by default (needs browser)
    // Passing checks are not read back from a JSON file (#1037): the slim JSON
    // keeps only its issues, and a full report's pass rows are ignored too. Said
    // on stderr so a `-f json` pipe stays clean.
    if (args.includePassed && args.input) {
      console.error(
        "--include-passed lists no rules for a report read with --input: passing checks are not read back from a JSON file"
      );
    }
    const includePassed = (args.includePassed ?? false) && !args.input;
    // Same for --include-info: the slim JSON a report is read from does not carry
    // the checks `infoChecks` was built from, so there is nothing to list.
    if (args.includeInfo && args.input) {
      console.error(
        "--include-info lists no checks for a report read with --input: info checks are not read back from a JSON file"
      );
    }
    const includeInfo = (args.includeInfo ?? false) && !args.input;
    // #1260: the pages list is JSON-only and is not read back from a JSON file.
    if (args.includePages && formatResult.data !== "json") {
      console.error(
        `--include-pages only applies to --format json; the ${formatResult.data} report has no pages list`
      );
    }
    if (args.includePages && args.input) {
      console.error(
        "--include-pages lists no pages for a report read with --input: the page list is not read back from a JSON file"
      );
    }
    const includePages = (args.includePages ?? false) && !args.input;
    if (formatResult.data === "console") {
      generateConsoleReport(reportData, {
        summaryOnly: args.summary,
        includePassed,
      });
    } else if (formatResult.data === "text") {
      generateTextReport(reportData, args.output, undefined, includePassed);
    } else if (formatResult.data === "json") {
      // stdout by default, file if -o provided
      generateJsonReport(reportData, args.output, includePassed, includePages);
    } else if (formatResult.data === "markdown") {
      // repo#3094: the markdown report's accessibility checklist reads passing checks a JSON file lacks.
      if (args.input && !isAuditFailed(reportData.status)) {
        console.error(WCAG_CHECKLIST_INPUT_NOTE);
      }
      // stdout by default, file if -o provided
      generateMarkdownReport(reportData, args.output, undefined, includePassed);
    } else if (formatResult.data === "xml") {
      // stdout by default, file if -o provided
      generateXmlReport(reportData, args.output, undefined, includePassed);
    } else if (formatResult.data === "llm") {
      // stdout by default, file if -o provided
      generateLlmReport(reportData, args.output, includePassed, includeInfo);
    } else if (formatResult.data === "html") {
      // file by default - HTML needs a browser
      const hostname = new URL(reportData.baseUrl).hostname;
      const outputPath = args.output ?? `${hostname}-report.html`;
      generateHtmlReport(reportData, outputPath, undefined, includePassed);
    } else if (formatResult.data === "pdf") {
      console.error("PDF format not yet implemented");
      return safeExit(1);
    } else if (formatResult.data === "sarif") {
      console.error("SARIF format not yet implemented");
      return safeExit(1);
    }

    // Print footer
    printFooter();
  },
});
