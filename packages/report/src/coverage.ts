// Smart audits (#110) — coverage line + carried-finding provenance helpers.
// Shared across CLI console + report renderers. No-op when `smart_audits` is
// off (the report carries no `coverage` and no carried checks).

import type { CheckTally } from "@squirrelscan/core-contracts";

import {
  AUDIT_LEVEL_COPY,
  AUDIT_SETTING_COPY,
} from "@squirrelscan/core-contracts/audit-levels";
import {
  offSiteRedirectFollowUp,
  type OffSiteRedirectFollowUp,
} from "@squirrelscan/core-contracts/offsite-redirect";
import {
  redactUrl,
  type SeedRedirectHop,
} from "@squirrelscan/core-contracts/seed-redirect";
import { seedVerificationLine } from "@squirrelscan/core-contracts/seed-verification";
import { isWcagLevel } from "@squirrelscan/core-contracts/wcag";

import type { GroupedCheck } from "./grouping";
import type { AuditReport, CheckItem } from "./types";

import { checkAffectedPages } from "./affected-pages";
import { reportFailureReasonCode } from "./failure-notice";

const OFFLINE_NOTE =
  " Offline: cloud checks, rendering and external link checks did not run.";
const TARGETED_NOTE = " Targeted: only the listed URLs were audited.";

/**
 * One-line audit level summary, e.g.
 *   "Audit level: Surface."
 *   "Audit level: Custom, based on Surface (changed: Pages, Rendering)."
 * Returns null for reports written before audit levels (no `auditLevel`).
 */
export function auditLevelLine(report: AuditReport): string | null {
  const a = report.auditLevel;
  if (!a) return null;
  // A stored or fetched report can carry anything: only known names print, and a
  // snapshot with an unknown level is left out rather than throwing or echoing it.
  const level = Object.hasOwn(AUDIT_LEVEL_COPY, a.level)
    ? AUDIT_LEVEL_COPY[a.level]
    : null;
  if (!level) return null;
  const offline = `${a.offline === true ? OFFLINE_NOTE : ""}${a.targeted === true ? TARGETED_NOTE : ""}`;
  if (a.level !== "custom") return `Audit level: ${level.label}.${offline}`;
  if (!Object.hasOwn(AUDIT_LEVEL_COPY, a.basedOn)) return null;
  const changed = a.changes
    .filter((key) => Object.hasOwn(AUDIT_SETTING_COPY, key))
    .map((key) => AUDIT_SETTING_COPY[key].label)
    .join(", ");
  const basedOn = AUDIT_LEVEL_COPY[a.basedOn].label;
  return `Audit level: ${AUDIT_LEVEL_COPY.custom.label}, based on ${basedOn}${changed ? ` (changed: ${changed})` : ""}.${offline}`;
}

/**
 * One-line coverage summary, e.g.
 *   "Coverage: audited 10 of 100 known pages (90 findings carried forward)."
 *   "Coverage: audited 100 of 100 known pages (4925 findings on pages not yet rendered)."
 * Returns null when smart audits did not run (no `coverage` on the report).
 *
 * (#1652) The two counts are disjoint and read differently on purpose: "carried
 * forward" asserts an earlier audit observed the finding, which is false for a
 * page nothing has ever rendered — and on a first run that would be false for
 * every one of them.
 */
export function coverageLine(report: AuditReport): string | null {
  const c = report.coverage;
  if (!c) return null;
  const notes: string[] = [];
  if (c.carriedFindings > 0) {
    notes.push(
      `${c.carriedFindings} finding${c.carriedFindings === 1 ? "" : "s"} carried forward`
    );
  }
  const unrendered = c.unrenderedFindings ?? 0;
  if (unrendered > 0) {
    notes.push(
      `${unrendered} finding${unrendered === 1 ? "" : "s"} on pages not yet rendered`
    );
  }
  const stale = c.pagesWithStaleCarry ?? 0;
  if (Number.isSafeInteger(stale) && stale > 0) {
    notes.push(
      `${stale} re-crawled page${stale === 1 ? "" : "s"} still carry${stale === 1 ? "s" : ""} earlier findings`
    );
  }
  const suffix = notes.length > 0 ? ` (${notes.join("; ")})` : "";
  const seeds = seedVerificationLine(c.seedVerification);
  return `Coverage: audited ${c.auditedPages} of ${c.knownPages} known page${c.knownPages === 1 ? "" : "s"}${suffix}.${seeds ? ` ${seeds}` : ""}`;
}

/**
 * Was the page limit this run used SMALLER than the one it was asked for?
 *
 * `requestedMaxPages` is present only when something reduced the request
 * (#1909): the CLI's own cap, or a hosted run whose crawl budget could not pay
 * for the pace the site asks for. Compared rather than trusted to presence
 * alone, so a producer that echoes the same number both ways does not render a
 * reduction that never happened.
 */
export function clampedPageLimit(
  scope: NonNullable<AuditReport["scanScope"]>
): { requested: number; effective: number } | null {
  const requested = scope.requestedMaxPages;
  const effective = scope.maxPages;
  if (requested === undefined || effective === undefined) return null;
  return requested > effective ? { requested, effective } : null;
}

/**
 * The credit clamp (#2476), when it is present and really lowered the limit.
 * Compared like {@link clampedPageLimit}, so a producer echoing equal numbers
 * renders nothing.
 */
export function creditClampOf(
  scope: NonNullable<AuditReport["scanScope"]> | undefined
): NonNullable<NonNullable<AuditReport["scanScope"]>["creditClamp"]> | null {
  const c = scope?.creditClamp;
  if (!c) return null;
  if (c.limitedBy !== "balance" && c.limitedBy !== "cap") return null;
  if (!Number.isFinite(c.requestedMaxPages)) return null;
  if (!Number.isFinite(c.effectiveMaxPages)) return null;
  return c.requestedMaxPages > c.effectiveMaxPages ? c : null;
}

/**
 * The sentence naming a credit clamp as the cause, without a trailing period.
 * Neutral on purpose: it states the cause and offers no next step, because the
 * renderer is shared by the CLI and the hosted report.
 */
export function creditClampSentence(
  c: NonNullable<ReturnType<typeof creditClampOf>>
): string {
  const cause =
    c.limitedBy === "balance"
      ? "the account's credits"
      : "the website's per-audit credit cap";
  return `This run was limited by ${cause} to ${c.effectiveMaxPages.toLocaleString("en-US")} of the ${c.requestedMaxPages.toLocaleString("en-US")} pages requested`;
}

/**
 * The credit-clamp line for a report, or null without a clamp. Shown beside
 * the coverage hint, which carries the same sentence when it fires.
 */
export function creditClampLine(report: AuditReport): string | null {
  const c = creditClampOf(report.scanScope);
  return c ? `${creditClampSentence(c)}.` : null;
}

/**
 * The credit-clamp line unless `hint` already contains it, so a surface that
 * prints the coverage hint and this line never says it twice.
 */
export function creditClampLineAfter(
  report: AuditReport,
  hint: string | null
): string | null {
  const line = creditClampLine(report);
  return line && !hint?.includes(line) ? line : null;
}

/**
 * One-line scan scope summary (#1180), e.g.
 *   "Scan: 100 pages crawled from the CLI v0.0.76 (page limit 100 reached)."
 * and, when the limit was reduced from the one requested (#1909),
 *   "Scan: 4320 pages crawled from squirrelscan cloud (page limit 4320 of 10000 requested, reached)."
 * Returns null for pre-#1180 reports (no `scanScope`).
 *
 * Both numbers, because one of them alone is misleading in opposite directions:
 * printing only the effective limit reads as the number the user chose, and
 * printing only the requested one describes a crawl that did not happen.
 */
/** `0.0.137`, `1.2.3-beta.1+build`: letters, digits, `.`, `_`, `+` and `-`, nothing else. */
export function isVersionLike(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$/.test(value)
  );
}

/**
 * " 4 query-string variants counted with their canonical." (#858), or "". Read off stored reports of
 * any origin: anything but a positive whole number counts as none.
 */
export function canonicalVariantCount(
  report: Pick<AuditReport, "canonicalVariants" | "scanScope">
): number {
  const raw = report.canonicalVariants ?? report.scanScope?.canonicalVariants;
  return typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0
    ? raw
    : 0;
}

export function canonicalVariantsNote(
  report: Pick<AuditReport, "canonicalVariants" | "scanScope">
): string {
  const n = canonicalVariantCount(report);
  return n > 0
    ? ` ${n} query-string variant${n === 1 ? "" : "s"} counted with ${n === 1 ? "its" : "their"} canonical.`
    : "";
}

/**
 * `scanScope.respectRobots` and `robotsBlockedPages` (#1782), read off a stored report of any origin: a
 * non-boolean flag means unknown (null), and a count that is not a whole number reads as zero.
 */
export function robotsScope(
  report: Pick<AuditReport, "scanScope">
): { respectRobots: boolean; robotsBlockedPages: number } | null {
  const scope = report.scanScope;
  if (!scope || typeof scope.respectRobots !== "boolean") return null;
  const n: unknown = scope.robotsBlockedPages;
  const blocked =
    typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : 0;
  return {
    respectRobots: scope.respectRobots,
    robotsBlockedPages: scope.respectRobots ? blocked : 0,
  };
}

/**
 * One plain sentence on whether the audit honoured robots.txt (#1782), or null when the report does not say.
 * When it was honoured and kept pages out, the sentence carries how many; when it was not, it says pages
 * robots.txt disallows were audited anyway.
 */
export function robotsHonouredNote(
  report: Pick<AuditReport, "scanScope">
): string | null {
  const r = robotsScope(report);
  if (!r) return null;
  if (!r.respectRobots) {
    return "robots.txt was not honoured (respect_robots is off), so pages it disallows were audited too.";
  }
  return r.robotsBlockedPages > 0
    ? `robots.txt was honoured: ${r.robotsBlockedPages} page${r.robotsBlockedPages === 1 ? "" : "s"} it disallows ${r.robotsBlockedPages === 1 ? "was" : "were"} left out of the audit.`
    : "robots.txt was honoured: it kept no pages out of the audit.";
}

/**
 * One plain line for a run narrowed with `--rule-include`/`--rule-exclude` (repo#1082) or a WCAG level
 * (repo#3093), or null for an unfiltered run. Shared by every renderer so the marker reads the same everywhere.
 */
export function partialAuditLine(
  report: Pick<AuditReport, "partialAudit">
): string | null {
  const p = report.partialAudit;
  if (!p) return null;
  const list = (v: unknown): string[] =>
    Array.isArray(v)
      ? v.filter((x): x is string => typeof x === "string" && x.length > 0)
      : [];
  const shorten = (x: string) => (x.endsWith("/*") ? x.slice(0, -2) : x);
  const include = list(p.include).map(shorten);
  const exclude = list(p.exclude).map(shorten);
  const categories = list(p.includedCategories);
  const wcagLevel = isWcagLevel(p.wcagLevel) ? p.wcagLevel : undefined;
  if (include.length === 0 && exclude.length === 0 && !wcagLevel) return null;
  const parts: string[] = [];
  if (include.length > 0) parts.push(`included ${include.join(", ")}`);
  if (exclude.length > 0) parts.push(`excluded ${exclude.join(", ")}`);
  if (wcagLevel)
    parts.push(`accessibility rules narrowed to WCAG Level ${wcagLevel}`);
  const scored =
    categories.length > 0
      ? ` Scored on ${categories.join(", ")} only, so this is not the site's full state.`
      : " This is not the site's full state.";
  return `Partial audit: ${parts.join("; ")}.${scored}`;
}

/** `scanScope.errorPages` (repo#2404) read off a stored report of any origin: a positive whole number, else 0. */
export function scanScopeErrorPages(
  report: Pick<AuditReport, "scanScope">
): number {
  const n: unknown = report.scanScope?.errorPages;
  return typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : 0;
}

export function scanScopeLine(report: AuditReport): string | null {
  const raw = report.scanScope;
  if (!raw) return null;
  // Stored reports of any origin reach this line: a count that is not a whole
  // number (NaN, Infinity, a string) is left out rather than printed.
  const whole = (v: unknown) =>
    typeof v === "number" && Number.isFinite(v) && v >= 0
      ? Math.floor(v)
      : undefined;
  const s = {
    ...raw,
    pagesCrawled: whole(raw.pagesCrawled) ?? 0,
    maxPages: whole(raw.maxPages),
  };
  const origin =
    s.origin === "cloud"
      ? "squirrelscan cloud"
      : s.origin === "ci"
        ? "CI"
        : "the CLI";
  // A stored report's version is whatever its publisher wrote (#3522): only a
  // version-shaped value prints, on every surface that shows this line.
  const version = isVersionLike(report.generatorVersion)
    ? ` v${report.generatorVersion}`
    : "";
  // The UNCLAMPED wording is byte-for-byte what it has always been — a comma
  // only appears where the sentence now has two clauses to separate.
  const clamped = clampedPageLimit(s);
  // A time stop is its own clause: the page limit was NOT what ended the crawl,
  // so "reached" would be false and a bare "page limit N" would read as a
  // complete audit of fewer pages.
  const timeStop =
    s.stopReason === "time" && !s.capped ? ", stopped early on time" : "";
  // A credit stop is likewise its own clause: the budget, not the page limit,
  // ended the crawl. Never "partial".
  const creditStop =
    s.stopReason === "credits" && !s.capped ? ", capped by credits" : "";
  const limit = clamped
    ? `page limit ${clamped.effective} of ${clamped.requested} requested${s.capped ? ", reached" : ""}${timeStop}${creditStop}`
    : `page limit ${s.maxPages}${s.capped ? " reached" : ""}${timeStop}${creditStop}`;
  // What the crawl knew of beyond the pages it fetched: present only when some
  // URLs were left queued, so every other report's line is unchanged. A
  // rate-limited run's own line already counts them (`rateLimited.unfetched`
  // is the abandoned URLs plus these), so saying it twice would read as more.
  const unfetched =
    (report.rateLimited?.unfetched ?? 0) > 0 ? 0 : scanScopeUnfetched(report);
  const parts = [
    s.maxPages !== undefined ? limit : "",
    unfetched > 0 ? `${unfetched} more discovered but not fetched` : "",
  ].filter(Boolean);
  const cap = parts.length > 0 ? ` (${parts.join("; ")})` : "";
  const types = pageTypeCoverageLine(report);
  const targeted = targetedRunNote(report);
  const robots = robotsHonouredNote(report);
  // Crawled pages that returned an error status (repo#2404). Read off a stored report of any origin: only a
  // positive whole number up to the crawled count prints, so a clean crawl's line is unchanged.
  const errors = Math.min(scanScopeErrorPages(report), s.pagesCrawled);
  const errorNote =
    errors > 0
      ? ` (${errors} returned ${errors === 1 ? "an error" : "errors"})`
      : "";
  return `Scan: ${s.pagesCrawled} page${s.pagesCrawled === 1 ? "" : "s"} crawled${errorNote} from ${origin}${version}${cap}.${canonicalVariantsNote(report)}${types ? ` ${types}` : ""}${targeted ? ` ${targeted}` : ""}${robots ? ` ${robots}` : ""}`;
}

/**
 * `scanScope.targeted` as the JSON report's `meta.targeted` (#1777), read off a stored report of any origin:
 * counts that are not whole numbers read as absent (null), a row without a string URL is left out, a reason
 * that is not a short code reads as `other`, and the list is cut at 100 rows (`requested - audited` stays
 * the true count).
 */
export function scanScopeTargeted(report: Pick<AuditReport, "scanScope">): {
  requested: number;
  audited: number;
  overLimit?: number;
  unaudited: Array<{ url: string; reason: string; destination?: string }>;
} | null {
  const t = report.scanScope?.targeted;
  if (!t || typeof t !== "object") return null;
  const whole = (v: unknown): number | undefined =>
    typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : undefined;
  const requested = whole(t.requested);
  const audited = whole(t.audited);
  if (requested === undefined || audited === undefined) return null;
  const rows = Array.isArray(t.unaudited) ? t.unaudited : [];
  const unaudited: Array<{
    url: string;
    reason: string;
    destination?: string;
  }> = [];
  for (const r of rows) {
    if (unaudited.length >= 100) break;
    if (typeof r?.url !== "string") continue;
    const reason =
      typeof r.reason === "string" && /^[A-Za-z0-9_:. -]{1,60}$/.test(r.reason)
        ? r.reason
        : "other";
    unaudited.push({
      url: r.url.slice(0, 2048),
      reason,
      ...(typeof r.destination === "string"
        ? { destination: r.destination.slice(0, 2048) }
        : {}),
    });
  }
  const overLimit = whole(t.overLimit);
  return { requested, audited, ...(overLimit ? { overLimit } : {}), unaudited };
}

/**
 * "Targeted run: 3 of 4 URLs given were audited; rules that need the whole site were not run." (#1777), or null for an
 * ordinary audit. Read off a stored report of any origin: counts that are not whole numbers read as absent.
 */
export function targetedRunNote(
  report: Pick<AuditReport, "scanScope">
): string | null {
  const t = scanScopeTargeted(report);
  if (!t) return null;
  const { requested, audited } = t;
  return `Targeted run: ${audited} of ${requested} URL${requested === 1 ? "" : "s"} given ${audited === 1 ? "was" : "were"} audited; rules that need the whole site were not run.`;
}

/** How many page types the per-type line names before it folds the rest into "other". */
const PAGE_TYPE_LINE_ROWS = 6;

/**
 * The per-type rows of `scanScope.pageTypes` (#1744), read off a stored report of any origin:
 * a row whose type is not a plain lowercase word, or whose counts are not whole numbers, is
 * left out, and `audited` is clamped to `discovered`. Most pages first.
 */
export function scanScopePageTypes(
  report: Pick<AuditReport, "scanScope">
): Array<{ type: string; discovered: number; audited: number }> {
  const raw: unknown = report.scanScope?.pageTypes;
  if (!Array.isArray(raw)) return [];
  const whole = (v: unknown): number | undefined =>
    typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : undefined;
  const rows: Array<{ type: string; discovered: number; audited: number }> = [];
  for (const r of raw) {
    const type: unknown = r?.type;
    const discovered = whole(r?.discovered);
    const audited = whole(r?.audited);
    if (typeof type !== "string" || !/^[a-z][a-z-]{0,31}$/.test(type)) continue;
    if (discovered === undefined || audited === undefined) continue;
    rows.push({ type, discovered: Math.max(discovered, audited), audited });
  }
  return rows.sort(
    (a, b) => b.discovered - a.discovered || a.type.localeCompare(b.type)
  );
}

/**
 * "Page types: 1 of 36 product pages audited, 12 of 12 article pages audited." (#1744), or
 * null when the report has no per-type counts. Types the crawler could not tell apart are
 * `unknown` and print as "other". Rows past the first {@link PAGE_TYPE_LINE_ROWS} fold into
 * "other", so nothing the crawl found is dropped from the totals.
 */
export function pageTypeCoverageLine(
  report: Pick<AuditReport, "scanScope">
): string | null {
  const rows = scanScopePageTypes(report);
  if (rows.length === 0) return null;
  const named = rows.filter((r) => r.type !== "unknown");
  const shown = named.slice(0, PAGE_TYPE_LINE_ROWS);
  const other = [
    ...named.slice(PAGE_TYPE_LINE_ROWS),
    ...rows.filter((r) => r.type === "unknown"),
  ];
  const parts = shown.map(
    (r) =>
      `${r.audited} of ${r.discovered} ${r.type} page${r.discovered === 1 ? "" : "s"}`
  );
  if (other.length > 0) {
    const discovered = other.reduce((n, r) => n + r.discovered, 0);
    const audited = other.reduce((n, r) => n + r.audited, 0);
    parts.push(
      `${audited} of ${discovered} other page${discovered === 1 ? "" : "s"}`
    );
  }
  return `Page types audited: ${parts.join(", ")}.`;
}

/**
 * `scanScope.discovered` (repo#3079) read off a stored report of any origin, or null when the report has
 * none or it is malformed (the caller then falls back to sitemap URLs plus crawled pages). `total` is
 * recomputed as `sitemap + links`, so a stored total that disagrees cannot be shown. Never read by scoring.
 */
export function scanScopeDiscovered(
  report: Pick<AuditReport, "scanScope">
): { total: number; sitemap: number; links: number } | null {
  const raw: unknown = report.scanScope?.discovered;
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const whole = (v: unknown): number | undefined =>
    typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : undefined;
  const sitemap = whole(r.sitemap);
  const links = whole(r.links);
  if (sitemap === undefined || links === undefined) return null;
  return { total: sitemap + links, sitemap, links };
}

/**
 * In-scope URLs the crawl queued but never fetched (`scanScope.unfetched`), as
 * a whole number, or 0. Read off stored reports of any origin, so a value that
 * is not a safe non-negative integer counts as none.
 */
export function scanScopeUnfetched(
  report: Pick<AuditReport, "scanScope">
): number {
  const unfetched = report.scanScope?.unfetched;
  return typeof unfetched === "number" &&
    Number.isSafeInteger(unfetched) &&
    unfetched >= 0
    ? unfetched
    : 0;
}

/**
 * A non-negative whole number off report JSON, or `fallback`. The stamp is read
 * from stored or fetched reports of any origin, so a field that is not a finite
 * number (a string, NaN, an object) must not reach the copy.
 */
function stampCount(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : fallback;
}

/**
 * A capped published report's note (squirrelscan/repo#2661): every list in it
 * is a sample beside the true counts, so say so once and say where the full
 * per-page list is. Null for a report that is not capped, which is every
 * report the CLI renders from its own project database and every report
 * published before capping, so their output is unchanged.
 *
 * The same sentence the cloud's own views print (the dashboard, MCP and the
 * API's markdown, in the private repo's `published-report-detail`). The cloud
 * findings store is not served, so a cloud audit is pointed at the CLI.
 */
export function publishedReportNote(
  report: Pick<AuditReport, "detail">
): string | null {
  const d = report.detail;
  if (d?.capped !== true) return null;
  const pages = stampCount(d.caps?.pagesPerClass, 10);
  const items = stampCount(d.caps?.itemsPerClass, 5);
  const where =
    d.fullDetail === "local"
      ? "The complete list is in the project on the machine that ran the audit: `squirrel report --format json` there prints every page."
      : "The complete list is not stored with this report: audit the site with the squirrel CLI and run `squirrel report --format json` for every page.";
  // Issues the byte budget left out entirely are counted in the score only.
  const dropped = stampCount(d.classesDropped, 0);
  const droppedText =
    dropped > 0
      ? ` ${dropped.toLocaleString("en-US")} more ${dropped === 1 ? "issue" : "issues"} did not fit and ${dropped === 1 ? "is" : "are"} counted in the score only.`
      : "";
  return (
    `This published report is a summary: each issue lists up to ${pages} example ` +
    `${pages === 1 ? "page" : "pages"} and ${items} ${items === 1 ? "item" : "items"} ` +
    `beside its true counts.${droppedText} ${where}`
  );
}

/**
 * Full-scan hint (#1180): shown when the score does not rest on a full fresh
 * crawl — the page limit stopped the crawl (`scanScope.capped`), the crawl time
 * budget ran out (`scanScope.stopReason === "time"`), or the smart-audit union
 * carried pages not re-checked this run. Returns null when the scan was
 * complete.
 */
export function fullScanHint(report: AuditReport): string | null {
  const s = report.scanScope;
  const c = report.coverage;
  const capped = s?.capped ?? false;
  const timeStopped = s?.stopReason === "time";
  const creditsStopped = s?.stopReason === "credits";
  const partialUnion = c ? c.auditedPages < c.knownPages : false;
  if (!capped && !timeStopped && !creditsStopped && !partialUnion) return null;
  // Remediation copy branches by origin: --max-pages is a CLI flag; a cloud
  // audit's page budget lives in the website settings / audit trigger.
  const cloud = s?.origin === "cloud";
  // ...and it branches again on whether the limit was already REDUCED (#1909).
  // "Raise the limit" is the one thing that cannot work then: the request was
  // above what this run could use, so a bigger number is reduced the same way.
  // Deliberately neutral about what to do instead — the answer differs by
  // surface, and this renderer is shared by the CLI and the hosted report.
  const clamped = s ? clampedPageLimit(s) : null;
  // A credit clamp names its cause, so the "raising the limit" wording is not used.
  const creditClamp = creditClampOf(s);
  const clampSentence = creditClamp
    ? creditClampSentence(creditClamp)
    : clamped
      ? `This run was limited to ${clamped.effective} of the ${clamped.requested} pages requested, so raising the limit alone will not extend it`
      : null;
  if (creditsStopped && !capped) {
    const audited = s?.pagesCrawled;
    const known = c?.knownPages;
    const of =
      audited !== undefined && known !== undefined && known > audited
        ? ` (${audited} of ${known} known pages audited)`
        : "";
    return `Capped by credits: the audit stopped when its credit budget ran out${of}, so the site may have more pages than this score covers.`;
  }
  // A throttled run's gap is pages the host would not serve, and its
  // score carries nothing for them. The carried-forward sentence below would
  // tell a first-run reader the opposite, so it is not used here.
  if (partialUnion && c && (report.rateLimited?.unfetched ?? 0) > 0) {
    return `Partial scan: ${c.auditedPages} of ${c.knownPages} known pages were audited this run; the host rate limited the crawl, so the rest were never fetched. Re-run later, or crawl more slowly, for a full-site score.`;
  }
  if (partialUnion && c) {
    const target =
      c.knownPages > (s?.maxPages ?? 0) ? String(c.knownPages) : null;
    const remedy =
      clampSentence ??
      (cloud
        ? "Raise the audit page limit and re-run"
        : `Re-run with ${target ? `--max-pages ${target}` : "a higher --max-pages"}`);
    const tail = clampSentence ? "." : " for a fully fresh full-site score.";
    return `Partial scan: ${c.auditedPages} of ${c.knownPages} known pages were re-checked this run; the score carries earlier results for the rest. ${remedy}${tail}`;
  }
  // A page-limit stop keeps its own wording below: raising the limit is the fix
  // there, and it is not the fix for a crawl that ran out of time.
  if (timeStopped && !capped) {
    return "Partial scan: the crawl ran out of time before reaching every page, so the site may have more pages than this score covers.";
  }
  if (clampSentence) {
    return `Partial scan: the page limit stopped the crawl, so the site may have more pages than this score covers. ${clampSentence}.`;
  }
  const remedy = cloud ? "Raise the audit page limit" : "Raise --max-pages";
  return `Partial scan: the page limit stopped the crawl, so the site may have more pages than this score covers. ${remedy} for a full-site score.`;
}

/**
 * One-line render-block recovery note (#512), e.g.
 *   "3 pages recovered via direct fetch after a render block."
 * Returns null when nothing was recovered (no `fetchFallbacks` on the report).
 */
export function fetchFallbacksLine(report: AuditReport): string | null {
  const recovered = report.fetchFallbacks?.recovered ?? 0;
  if (recovered <= 0) return null;
  return `${recovered} page${recovered === 1 ? "" : "s"} recovered via direct fetch after a render block.`;
}

/**
 * One-line note that the crawl used the honest User-Agent because the site reset browser-like
 * clients (pub#2140). Null when the crawl used its own User-Agent.
 */
export function userAgentFallbackLine(report: AuditReport): string | null {
  const fallback = report.userAgentFallback;
  if (!fallback) return null;
  return `The site reset browser-like clients, so this audit crawled as ${fallback.userAgent}. Set [crawler] user_agent in squirrel.toml to choose another.`;
}

export interface SeedRedirect {
  /**
   * Where the refused redirect pointed, canonicalized — or `null` when the
   * stored value was not a parseable http(s) URL and was withheld instead of
   * printed (see {@link seedRedirect}). Site-controlled: display only, and
   * every caller must escape it for its own output format.
   */
  finalUrl: string | null;
  /** The URL this audit actually graded (the report's `baseUrl`). */
  baseUrl: string;
  /** The disclosure as one sentence, ready to render. */
  note: string;
}

/**
 * What the disclosure says in place of a redirect target that could not be
 * canonicalized. Fixed text: no byte of the stored value reaches any output.
 * Worded without punctuation any renderer escapes, so it reads the same in the
 * raw markdown source as it does everywhere else.
 */
const WITHHELD_TARGET =
  "The redirect target was not a valid URL and is withheld.";

/**
 * Stand-in `finalUrl` for rebuilding a report whose redirect target was
 * withheld — a slim-JSON round trip, where the target was never serialized and
 * so cannot be restored (#1418).
 *
 * Deliberately not a URL: {@link seedRedirect} re-refuses it and re-emits the
 * withheld disclosure, so a reloaded report says exactly what the original one
 * did instead of quietly losing the fact that a redirect happened. Self-naming
 * so it explains itself if some other consumer ever prints `finalUrl` raw.
 */
export const WITHHELD_SEED_REDIRECT_TARGET =
  "withheld:unparseable-redirect-target";

/**
 * A refused off-site seed redirect (#1418), or null when there is nothing to
 * disclose: no `finalUrl` (older reports, and every seed that did not redirect
 * off-site), or a `finalUrl` that does not differ from `baseUrl`.
 *
 * The crawler pins the crawl to the seed when a seed redirect leaves the seed's
 * registrable domain, so `baseUrl` stays the site the user asked for and
 * `finalUrl` records where the redirect pointed. Unreported, the report reads
 * as a clean audit of a URL nobody requested.
 *
 * The returned `finalUrl` is the canonical one `note` quotes, so a consumer
 * reading the field and a human reading the sentence can never see two
 * different URLs. It is `null` when the stored value did not survive
 * {@link canonicalizeReportUrl}: the redirect is still disclosed, with the
 * target withheld, so a report can never carry a target nobody vetted. Only
 * `finalUrl` is canonicalized: `baseUrl` is the crawl's own base and is shown
 * the way the rest of the report shows it. Escaping for markdown/HTML/XML
 * stays each renderer's job.
 */
export function seedRedirect(report: AuditReport): SeedRedirect | null {
  // A non-string is out of contract rather than hostile content: treat it as
  // absent instead of throwing on it. The one place untrusted data enters (slim
  // JSON reconstruction) maps a malformed field to a stand-in of its own, so
  // the disclosure still survives there.
  const stored = typeof report.finalUrl === "string" ? report.finalUrl : "";
  // Absent or whitespace-only ⇒ no value was stored, so there is no redirect to
  // disclose. Deliberately NOT "nothing printable": a value made only of
  // invisible characters is a stored value, and hostile input must not be able
  // to buy silence by being unprintable. Everything past here either
  // canonicalizes or is withheld, but it is always disclosed.
  if (isBlankUrlField(stored)) return null;
  const baseUrl = dropNonUrlChars(report.baseUrl);
  if (!baseUrl) return null;
  const finalUrl = canonicalizeReportUrl(stored);
  if (finalUrl === null) {
    return {
      finalUrl: null,
      baseUrl,
      note: `Seed redirected off-site and was not followed. ${WITHHELD_TARGET} This audit graded ${baseUrl}.`,
    };
  }
  // Compared canonically so an equivalent pair ("https://example.com" vs
  // ".../") never prints a line saying the seed redirected to itself.
  if (finalUrl === baseUrl || finalUrl === canonicalizeReportUrl(baseUrl))
    return null;
  return {
    finalUrl,
    baseUrl,
    note: `Seed redirected off-site to ${finalUrl}, not followed. This audit graded ${baseUrl}.`,
  };
}

/**
 * {@link seedRedirect}'s sentence alone, e.g.
 *   "Seed redirected off-site to https://other.example/, not followed. This audit graded https://example.com."
 * Returns null on the same terms.
 */
export function seedRedirectLine(report: AuditReport): string | null {
  return seedRedirect(report)?.note ?? null;
}

/**
 * What to do about an audit that FAILED because its seed redirected off-site
 * (squirrelscan/repo#3480): audit the destination's origin instead, with the
 * exact command, or, for a sign-in page, that the site needs authentication.
 * Null for any other report, and for a target that did not survive
 * {@link seedRedirect}'s canonicalization: nothing unvetted becomes a command.
 */
export function seedRedirectFollowUp(
  report: AuditReport
): OffSiteRedirectFollowUp | null {
  if (
    report.status !== "failed" ||
    reportFailureReasonCode(report) !== "redirect"
  )
    return null;
  const target = seedRedirect(report)?.finalUrl;
  return target ? offSiteRedirectFollowUp(target) : null;
}

// Start URL redirects (#1281)
const MAX_LISTED_HOPS = 10;
const UNPRINTABLE = "(unprintable URL)";

export interface FollowedStartRedirect {
  /** The URL the user gave, canonicalised. */
  originalUrl: string;
  /** The destination (the chain's last URL), canonicalised. */
  finalUrl: string;
  chain: SeedRedirectHop[];
  /** The disclosure as one sentence. */
  note: string;
}

/**
 * A site-chosen URL for display: no userinfo, query or fragment (a token or a
 * credential must not reach a published report), and the characters markdown
 * and HTML read as syntax percent-encoded, so the URL is plain text wherever it
 * lands.
 */
export function printableReportUrl(value: unknown): string {
  const canonical =
    typeof value === "string" ? canonicalizeReportUrl(value) : null;
  if (canonical === null) return UNPRINTABLE;
  const redacted = redactUrl(canonical);
  return redacted.replace(
    /[`[\]()<>"'\\{}|^$]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

export function safeChain(chain: unknown): SeedRedirectHop[] {
  if (!Array.isArray(chain)) return [];
  return chain
    .slice(0, MAX_LISTED_HOPS)
    .map((hop: Partial<SeedRedirectHop> | null) => ({
      url: printableReportUrl(hop?.url),
      status: Number.isInteger(hop?.status) ? (hop?.status as number) : 0,
    }));
}

/** `301 https://a/ -> 200 https://b/`, the chain as one line. */
export function chainText(chain: SeedRedirectHop[]): string {
  return chain.map((hop) => `${hop.status || "?"} ${hop.url}`).join(" -> ");
}

/**
 * The followed start redirect a report records, or null when the start URL did
 * not redirect (or only within the one site: no `originalUrl` is stored then).
 */
export function followedStartRedirect(
  report: AuditReport
): FollowedStartRedirect | null {
  if (
    typeof report.originalUrl !== "string" ||
    report.originalUrl.trim() === ""
  )
    return null;
  const chain = safeChain(report.redirectChain);
  const originalUrl = printableReportUrl(report.originalUrl);
  const finalUrl =
    chain.length > 0
      ? chain[chain.length - 1]!.url
      : printableReportUrl(report.baseUrl);
  const hops = Math.max(chain.length - 1, 1);
  return {
    originalUrl,
    finalUrl,
    chain,
    note: `Start URL ${originalUrl} redirected to ${finalUrl} (${hops} ${hops === 1 ? "hop" : "hops"}), which is the site this audit graded.${chain.length > 1 ? ` Chain: ${chainText(chain)}.` : ""}`,
  };
}

/** {@link followedStartRedirect}'s sentence alone, or null on the same terms. */
export function startRedirectLine(report: AuditReport): string | null {
  return followedStartRedirect(report)?.note ?? null;
}

/**
 * Canonicalize a site-controlled URL for display, or `null` for a value we are
 * not willing to print at all.
 *
 * A redirect target is whatever `Location` the audited site sent, and it
 * reaches a report as a stored string, so it keeps whatever bytes it was sent
 * with. Re-serializing through the WHATWG parser is what makes it safe to
 * print: the parser drops tab/CR/LF, IDNA-encodes a Unicode hostname (so a
 * homograph host shows as `xn--…`), and percent-encodes every non-ASCII code
 * point and every C0 control in the path/query/fragment, which is what turns
 * an invisible bidi override or zero-width joiner into visible `%E2%80%AE`.
 * Left raw, a newline would break out of the line that renders the URL and a
 * bidi override would rewrite how the rest of it reads.
 *
 * Anything the parser does not hand back as http(s) is REFUSED rather than
 * sanitized. The only producer of this field resolves a `Location` header
 * against an absolute http(s) seed, so a value that does not parse is already
 * off the legitimate path: there is no shape worth preserving, and the
 * alternative — printing it minus a denylist of unsafe ranges — is a list that
 * has to stay current with Unicode forever, and was already missing the C1
 * controls (0x9b is an 8-bit CSI a terminal acts on) and the bidi overrides.
 * Refusing keeps the allowlist the WHATWG parser already implements: callers
 * disclose the redirect with a fixed placeholder instead.
 */
export function canonicalizeReportUrl(
  value: string | undefined
): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol === "http:" || url.protocol === "https:") return url.href;
  } catch {}
  return null;
}

/**
 * Drop whitespace, control characters and invisible formatting from a URL that
 * is not being canonicalized: the crawl's own `baseUrl`, shown the way the rest
 * of the report shows it (no added trailing slash).
 *
 * Checked per code point rather than as one character class: a class spanning
 * the C0 range trips oxlint's no-control-regex.
 */
function dropNonUrlChars(value: string | undefined): string {
  if (!value) return "";
  let out = "";
  // for..of iterates whole code points, so an astral character cannot be split.
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    // C0 controls and space (<= 0x20), then DEL and the C1 controls
    // (0x7f-0x9f). C1 matters on its own terms: 0x9b is an 8-bit CSI, which a
    // terminal acts on exactly as it does ESC-[, and this string reaches text
    // and console output live.
    if (code <= 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    // The rest of Unicode whitespace (NBSP, ideographic space and friends).
    if (UNICODE_WHITESPACE.test(char)) continue;
    // Invisible formatting: bidi controls rewrite how everything after them
    // reads, and the zero-width family hides a boundary inside a hostname.
    // None of them carry meaning in a URL.
    if (isInvisibleFormatChar(code)) continue;
    // Code points XML 1.0 forbids: unpaired surrogates (for..of yields a lone
    // one as its own character) and the noncharacters. They would make the llm
    // renderer's document unparseable.
    if (code >= 0xd800 && code <= 0xdfff) continue;
    if (code >= 0xfdd0 && code <= 0xfdef) continue;
    if ((code & 0xfffe) === 0xfffe) continue;
    out += char;
  }
  return out;
}

/**
 * True when the value holds nothing but ordinary whitespace, i.e. no value was
 * really stored.
 *
 * Deliberately not `String.prototype.trim`, whose whitespace set includes
 * U+FEFF for historical reasons: a BOM is invisible formatting, not an empty
 * field, and reading it as blank would hand an unprintable value exactly the
 * silence this disclosure exists to prevent. A no-break space, which really is
 * a space, still counts as blank.
 */
function isBlankUrlField(value: string): boolean {
  for (const char of value) {
    if (char.codePointAt(0) === 0xfeff) return false;
    if (!UNICODE_WHITESPACE.test(char)) return false;
  }
  return true;
}

/** Zero-width, joiner and bidi-control code points — invisible by design. */
function isInvisibleFormatChar(code: number): boolean {
  return (
    code === 0x00ad || // soft hyphen
    code === 0x061c || // Arabic letter mark
    (code >= 0x200b && code <= 0x200f) || // zero-width space/joiners, LRM, RLM
    (code >= 0x202a && code <= 0x202e) || // bidi embeddings and overrides
    (code >= 0x2060 && code <= 0x206f) || // word joiner, invisible operators,
    // bidi isolates, and the deprecated format controls above them
    code === 0xfeff // BOM / zero-width no-break space
  );
}

const UNICODE_WHITESPACE = /\s/;

/** Approximate "N days/hours ago" from an epoch-ms timestamp. */
export function timeAgo(epochMs: number, now: number = Date.now()): string {
  const deltaMs = Math.max(0, now - epochMs);
  const days = Math.floor(deltaMs / 86_400_000);
  if (days >= 1) return `${days} day${days === 1 ? "" : "s"} ago`;
  const hours = Math.floor(deltaMs / 3_600_000);
  if (hours >= 1) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  return "recently";
}

/**
 * Provenance tag for a grouped check, e.g. "(carried — last seen 3 days ago)"
 * or, for a page nothing has ever rendered, "(not yet rendered)" (#1652).
 * Returns "" when the check is fresh. Only FULLY carried / fully unrendered
 * checks (every merged instance) are tagged.
 *
 * The unrendered branch comes first and never shows a "last seen" date: no run
 * has observed the finding, so any date would be fabricated — and on a first
 * audit "carried" itself would be.
 */
export function carriedTag(
  check: GroupedCheck,
  now: number = Date.now()
): string {
  if (check.unrenderedCount && check.unrenderedCount >= check.count) {
    return " (not yet rendered)";
  }
  if (!check.carriedCount || check.carriedCount < check.count) return "";
  const seen =
    check.lastSeenAt !== undefined
      ? `, last seen ${timeAgo(check.lastSeenAt, now)}`
      : "";
  return ` (carried${seen})`;
}

/**
 * Full-sentence label for a check row (#1135), e.g.
 *   "Not re-checked this run — last verified 3 days ago."
 * Returns null unless every merged instance of the check was carried
 * (partial-carry checks get {@link ruleCarriedRollupLine} instead, at the
 * rule level, since a check-level "N of M" would repeat the rule rollup).
 */
export function checkCarriedLabel(
  check: GroupedCheck,
  now: number = Date.now()
): string | null {
  if (!check.carriedCount || check.carriedCount < check.count) return null;
  const seen =
    check.lastSeenAt !== undefined
      ? `, last verified ${timeAgo(check.lastSeenAt, now)}`
      : "";
  return `Not re-checked this run${seen}.`;
}

/**
 * Full-sentence label for a check whose every instance sits on a page NO audit
 * has ever rendered (#1652), e.g. "Not yet rendered in this scan."
 *
 * Deliberately says nothing about re-checking or last verification: there is no
 * earlier run to have verified anything. Returns null unless every merged
 * instance is unrendered, mirroring {@link checkCarriedLabel}.
 */
export function checkUnrenderedLabel(check: GroupedCheck): string | null {
  if (!check.unrenderedCount || check.unrenderedCount < check.count)
    return null;
  return "Not yet rendered in this scan.";
}

/**
 * Per-rule carried-pages rollup (#1135), e.g.
 *   "28 of 103 pages carried from previous crawls."
 * Returns null when nothing is carried, or when EVERY affected page is
 * carried (the rule-level "carried" state is obvious without a fraction).
 */
export function ruleCarriedRollupLine(
  carriedPages: number,
  totalPages: number
): string | null {
  if (carriedPages <= 0 || totalPages <= 0 || carriedPages >= totalPages)
    return null;
  return `${carriedPages} of ${totalPages} page${totalPages === 1 ? "" : "s"} carried from previous crawls.`;
}

/** The 5 fields {@link ruleMixedProvenanceNote} reads off a raw check. */
export interface MixedProvenanceCheck {
  status: string;
  pageUrl?: string;
  pages?: string[];
  items?: CheckItem[];
  provenance?: string;
}

/**
 * Per-rule "fixed on all pages checked this run; N pages pending re-check"
 * note (#1135). Fires when a rule has a FRESH pass on at least one page AND a
 * CARRIED warn/fail on at least one page, with no FRESH warn/fail anywhere —
 * i.e. every page re-checked this run came back clean, but the rule still
 * shows red only because of pages the crawl didn't revisit. Must read every
 * status (pass included), not just fail/warn.
 *
 * Single shared implementation used by the public renderers and hosted report
 * summaries so the two surfaces cannot silently drift.
 *
 * A page can be BOTH a fresh pass (one check under the rule) and a carried
 * issue (a different check under the same rule) — e.g. one check-name passes
 * on page X fresh while another check-name has a carried warn on the same
 * page. Such a page isn't actually clean, so it's excluded from the "checked
 * clean" count (only counted toward "pending re-check"); the two counts in
 * the rendered message are always disjoint.
 *
 * A capped published report (squirrelscan/repo#2657) lists no pass rows, so its
 * fresh passes are only in the rule's `checkTallies`, passed here as
 * `freshTally`. They are counts per check name, not pages, so the note still
 * fires from them but without a clean-page count: "Fixed on all pages checked
 * this run; N pages pending re-check."
 */
export function ruleMixedProvenanceNote(
  checks: ReadonlyArray<MixedProvenanceCheck>,
  freshTally?: Readonly<Record<string, CheckTally>>
): string | undefined {
  const freshPassPages = new Set<string>();
  const carriedIssuePages = new Set<string>();
  const freshIssuePages = new Set<string>();
  for (const check of checks) {
    const pages = checkAffectedPages({
      pages: check.pages,
      items: check.items,
    });
    if (check.pageUrl) pages.add(check.pageUrl);
    if (pages.size === 0) continue;
    // (#1652) An "unrendered" check belongs to NEITHER bucket: its page was
    // never rendered, so it is not a fresh result (which would suppress the
    // note) and not carry-over from an earlier run (which would inflate
    // "pending re-check" with pages nothing has ever checked).
    if (check.provenance === "unrendered") continue;
    const isCarried = check.provenance === "carried";
    if (check.status === "pass") {
      if (!isCarried) for (const p of pages) freshPassPages.add(p);
    } else if (check.status === "warn" || check.status === "fail") {
      if (isCarried) for (const p of pages) carriedIssuePages.add(p);
      else for (const p of pages) freshIssuePages.add(p);
    }
  }
  const pending = carriedIssuePages.size;
  const pendingText = `${pending} page${pending === 1 ? "" : "s"} pending re-check.`;
  if (freshPassPages.size === 0 && freshTally) {
    let passed = 0;
    let issues = 0;
    for (const tally of Object.values(freshTally)) {
      passed += tally.passed ?? 0;
      issues += (tally.warnings ?? 0) + (tally.failed ?? 0);
    }
    if (passed === 0 || pending === 0 || issues > 0 || freshIssuePages.size > 0)
      return undefined;
    return `Fixed on all pages checked this run; ${pendingText}`;
  }
  // Disjoint the two buckets: a page counted as a carried issue can't also
  // count toward "checked clean", even if some other check passed it fresh.
  const trulyClean = [...freshPassPages].filter(
    (p) => !carriedIssuePages.has(p)
  ).length;
  if (trulyClean === 0 || pending === 0 || freshIssuePages.size > 0) {
    return undefined;
  }
  return `Fixed on all ${trulyClean} page${trulyClean === 1 ? "" : "s"} checked this run; ${pendingText}`;
}

/** Trailing note for the rate-limit line; empty when nothing is unfetched. */
export function unfetchedNote(unfetched: number | undefined): string {
  return unfetched && unfetched > 0
    ? `; ${unfetched} more discovered but not fetched`
    : "";
}
