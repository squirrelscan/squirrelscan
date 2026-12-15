// Shared helpers for the report-only "Editor's summary" section: building the
// pre-aggregated request digest the cloud editor-summary service consumes, and
// the presentation note rendered above the summary in every output format.
//
// The digest is intentionally slim (category scores + a ranked, capped set of
// the highest-impact issues), so the request stays small and the model gets a
// focused view of THIS audit (never the full report). Mirrors how the CLI builds
// other cloud-service payloads.

import type {
  AuditReport,
  EditorSummary,
  EditorSummaryCategoryInput,
  EditorSummaryCoverageInput,
  EditorSummaryIssueInput,
  EditorSummaryNotCheckedInput,
  EditorSummaryCategory,
  EditorSummaryWin,
  EditorSummaryPriority,
  EditorSummaryRequest,
  EditorSummarySiteProfile,
  EditorSummaryTechnologyInput,
  SiteMetadata,
} from "@squirrelscan/core-contracts";

import { clampItemString } from "@squirrelscan/core-contracts/clamp";
import {
  REPORT_LIMITS,
  SERVICE_LIMITS,
} from "@squirrelscan/core-contracts/limits";

import { ruleCategoryCode } from "./categories";
import { scanScopeUnfetched } from "./coverage";
import { groupIssuesByCategory } from "./grouping";
import {
  orderBySeverity,
  worstSeverity,
  type IssueSeverity,
} from "./issue-order";
import { notCheckedRules } from "./not-checked";
import { checkOccurrences } from "./occurrences";
import { guardSummaryText, stripOutOf100 } from "./summary-text";

/** Note rendered above the summary so it reads as informational, not scored. */
export const EDITOR_SUMMARY_NOTE =
  "Auto-generated editor's summary: informational, not scored.";

/** Map the resolved site-metadata profile to the slim summary-framing slice. */
function toSiteProfile(meta: SiteMetadata): EditorSummarySiteProfile {
  return {
    siteType: meta.siteType,
    businessCategory: meta.businessCategory ?? null,
    audienceScope: meta.audienceScope ?? null,
    primaryCountry: meta.primaryCountry ?? null,
    entityName: meta.entityName ?? null,
    isYMYL: meta.isYMYL,
    isLocalBusiness: meta.isLocalBusiness,
  };
}

/**
 * Severity rank for issue ordering (errors before warnings). Mirrors the
 * error(0)/info(1)/warning(2) ranking in grouping.ts's RULE_SEVERITY_RANK for
 * consistency, though `info` never appears here: buildTopIssues only ever
 * produces "error" or "warning" (see EditorSummaryIssueInput).
 */
const SEVERITY_RANK = { error: 0, info: 1, warning: 2 } as const;

/**
 * Build the slim, ranked top-issues list from the report's rule results. Each
 * failing/warning check becomes one entry; entries are ranked by severity, then
 * rule weight (score impact), then occurrence count, and capped.
 */
function buildTopIssues(
  report: AuditReport,
  max: number
): EditorSummaryIssueInput[] {
  const issues: EditorSummaryIssueInput[] = [];
  for (const [ruleId, rr] of Object.entries(report.ruleResults)) {
    let occurrences = 0;
    let hasFail = false;
    let hasWarn = false;
    for (const check of rr.checks) {
      // Folded aggregates (#910) stand in for details.occurrences checks.
      if (check.status === "fail") {
        hasFail = true;
        occurrences += checkOccurrences(check);
      } else if (check.status === "warn") {
        hasWarn = true;
        occurrences += checkOccurrences(check);
      }
    }
    // A capped published report (repo#2656) keeps at most `classesPerRule` issue
    // classes per rule, and counts only the rest: their checks are gone from
    // `ruleResults`, but the true counts survive in `checkTallies`. The digest
    // counts from them too, so it matches the one built from the full report. A
    // tally leaves out the warnings of an info-severity rule, so it can only raise
    // the count the kept classes give, never lower it.
    const tally =
      report.detail?.capped === true
        ? report.checkTallies?.[ruleId]
        : undefined;
    if (tally) {
      let tallied = 0;
      for (const t of Object.values(tally)) {
        const failed = t.failed ?? 0;
        const warned = t.warnings ?? 0;
        if (failed > 0) hasFail = true;
        if (warned > 0) hasWarn = true;
        tallied += failed + warned;
      }
      occurrences = Math.max(occurrences, tallied);
    }
    if (!hasFail && !hasWarn) continue;
    issues.push({
      ruleId,
      title: rr.meta.name,
      category: ruleCategoryCode(ruleId, rr.meta.category),
      severity: hasFail ? "error" : "warning",
      weight: rr.meta.weight,
      ...(occurrences > 0 ? { occurrences } : {}),
    });
  }

  issues.sort((a, b) => {
    const sev = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (sev !== 0) return sev;
    if (b.weight !== a.weight) return b.weight - a.weight;
    return (b.occurrences ?? 0) - (a.occurrences ?? 0);
  });

  return issues.slice(0, max);
}

/**
 * Checks this audit did not run (repo#2729), so the summary can say a Quick or
 * offline audit did not check links instead of calling the site clean.
 */
function buildNotChecked(report: AuditReport): EditorSummaryNotCheckedInput[] {
  return notCheckedRules(report).map((r) => ({
    ruleId: r.ruleId,
    title: r.name,
    reason: r.reason,
  }));
}

/** Build the per-category score lines (worst first), capped. */
function buildCategories(
  report: AuditReport,
  max: number
): EditorSummaryCategoryInput[] {
  const cats = report.healthScore?.categories ?? [];
  return cats
    .map((c) => ({
      category: c.category,
      name: c.name,
      score: c.score,
      failed: c.failed,
      warnings: c.warnings,
    }))
    .sort((a, b) => a.score - b.score)
    .slice(0, max);
}

/** Per-field bound on technology and rule id strings sent to the summary. */
const EDITOR_SUMMARY_FIELD_MAX = 128;

/**
 * The detected stack, so action points can name the platform, plugin or setting.
 * Only the fields the summary needs; capped.
 */
function buildTechnologies(
  report: AuditReport,
  max: number
): EditorSummaryTechnologyInput[] {
  // Site-derived values (a version string, a detector label): clamped so one
  // long value cannot push the request past the server's field bounds.
  const short = (value: string) =>
    clampItemString(value, EDITOR_SUMMARY_FIELD_MAX);
  return (report.technologies?.items ?? []).slice(0, max).map((t) => ({
    id: short(t.id),
    name: short(t.name),
    category: short(t.category),
    version: t.version ? short(t.version) : null,
    ...(t.detectedBy ? { detectedBy: short(t.detectedBy) } : {}),
  }));
}

/** Every rule that failed or warned, not just the ranked top issues; capped. */
function buildFailingRuleIds(report: AuditReport, max: number): string[] {
  const ids: string[] = [];
  for (const [ruleId, rr] of Object.entries(report.ruleResults)) {
    if (rr.checks.some((c) => c.status === "fail" || c.status === "warn")) {
      ids.push(clampItemString(ruleId, EDITOR_SUMMARY_FIELD_MAX));
    }
    if (ids.length >= max) break;
  }
  return ids;
}

/** Rule families whose clean checks are sent as "confirmed in place" (#3944). */
const CONFIRMABLE_RULE_PREFIXES = ["security/", "ax/"];

/**
 * `info` values that say the thing is THERE. An `info` check is also how a rule
 * says it did not look ("not-checked", "refused"), or that the check does not
 * apply (HSTS on a site not served over HTTPS), so `info` alone proves nothing:
 * only a positive value does. Enumerated from the security and ax rule sources.
 */
const POSITIVE_INFO_VALUES = new Set(["present", "available", "valid"]);

/** Families first, so a cap on the lists drops the least useful keys, never a security header. */
const CHECK_KEY_PRIORITY = ["security/", "ax/", "perf/", "images/"];
const priorityOf = (ruleId: string): number => {
  const i = CHECK_KEY_PRIORITY.findIndex((p) => ruleId.startsWith(p));
  return i === -1 ? CHECK_KEY_PRIORITY.length : i;
};

/**
 * Check-level evidence (#3944): every check that failed or warned, and the
 * security and agent-experience checks that ran and POSITIVELY found the thing
 * (a pass, or an info with a positive value), as `ruleId|checkName`. The summary
 * uses the second list to avoid recommending what the site already has, so a
 * check that did not run is never in it. A key is never in both lists. Rules are
 * visited security, ax, perf, images first, so the per-list cap is not decided
 * by report order.
 */
function buildChecks(
  report: AuditReport,
  max: number
): { failing: string[]; confirmed: string[] } | undefined {
  const failing = new Set<string>();
  const confirmed = new Set<string>();
  const key = (ruleId: string, name: string) =>
    clampItemString(`${ruleId}|${name}`, EDITOR_SUMMARY_FIELD_MAX);
  const entries = Object.entries(report.ruleResults)
    .map((entry, order) => ({ entry, order }))
    .sort(
      (a, b) =>
        priorityOf(a.entry[0]) - priorityOf(b.entry[0]) || a.order - b.order
    );
  for (const {
    entry: [ruleId, rr],
  } of entries) {
    const family = CONFIRMABLE_RULE_PREFIXES.some((p) => ruleId.startsWith(p));
    for (const c of rr.checks) {
      if (c.status === "fail" || c.status === "warn") {
        failing.add(key(ruleId, c.name));
      } else if (family) {
        const positive =
          c.status === "pass" ||
          (c.status === "info" &&
            c.details?.inconclusive !== true &&
            POSITIVE_INFO_VALUES.has(String(c.value)));
        if (positive) confirmed.add(key(ruleId, c.name));
      }
    }
  }
  for (const k of failing) confirmed.delete(k);
  const capped = (set: Set<string>) => [...set].slice(0, max);
  return failing.size === 0 && confirmed.size === 0
    ? undefined
    : { failing: capped(failing), confirmed: capped(confirmed) };
}

/** A count the engine wrote, or undefined when absent or not a whole non-negative number. */
const count = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : undefined;

/**
 * The audit's coverage facts, copied from the report (never estimated), or
 * undefined when the report has no scan scope to read them from.
 */
function buildCoverage(
  report: AuditReport
): EditorSummaryCoverageInput | undefined {
  const scope = report.scanScope;
  const scannedPages = count(scope?.pagesCrawled);
  if (!scope || scannedPages === undefined) return undefined;
  const maxPages = count(scope.maxPages);
  const knownPages = count(report.coverage?.knownPages);
  // A rate-limited run's count already includes the URLs still queued; any
  // other run that stopped short has only those (`scanScope.unfetched`).
  const unfetchedPages =
    count(report.rateLimited?.unfetched) ?? count(scope.unfetched);
  const capped = scope.capped === true;
  const timeStopped = scope.stopReason === "time";
  const creditsStopped = scope.stopReason === "credits";
  const sections = singlePageSiteSections(report);
  return {
    scannedPages,
    ...(maxPages !== undefined ? { maxPages } : {}),
    capped,
    timeStopped,
    ...(creditsStopped ? { creditsStopped } : {}),
    ...(knownPages !== undefined ? { knownPages } : {}),
    ...(unfetchedPages !== undefined ? { unfetchedPages } : {}),
    // Only when crawl/single-page-site fired AND the crawl stopped for no other
    // reason: a capped, time-stopped or unfetched crawl may just be short.
    ...(sections !== undefined &&
    !capped &&
    !timeStopped &&
    !creditsStopped &&
    !unfetchedPages
      ? { singlePageSite: true, sectionCount: sections }
      : {}),
  };
}

/** The section count crawl/single-page-site found, or undefined when it did not fire. */
function singlePageSiteSections(report: AuditReport): number | undefined {
  const check = report.ruleResults["crawl/single-page-site"]?.checks.find(
    (c) => c.name === "single-page-site" && c.status === "info"
  );
  return count(check?.details?.sections);
}

export interface BuildEditorSummaryRequestOptions {
  auditId?: string;
  websiteId?: string;
  /** Deltas vs the previous audit, when the caller has a prior run. */
  delta?: EditorSummaryRequest["delta"];
}

/**
 * Build the editor-summary cloud-service request from a completed audit report.
 * Pure + deterministic: no I/O. The site profile is included only when the
 * report carries resolved site-metadata.
 */
export function buildEditorSummaryRequest(
  report: AuditReport,
  opts: BuildEditorSummaryRequestOptions = {}
): EditorSummaryRequest {
  const notChecked = buildNotChecked(report);
  const technologies = buildTechnologies(
    report,
    SERVICE_LIMITS.editorSummaryMaxTechnologies
  );
  const failingRuleIds = buildFailingRuleIds(
    report,
    SERVICE_LIMITS.editorSummaryMaxFailingRuleIds
  );
  const coverage = buildCoverage(report);
  const checks = buildChecks(report, SERVICE_LIMITS.editorSummaryMaxCheckKeys);
  return {
    ...(opts.auditId ? { auditId: opts.auditId } : {}),
    ...(opts.websiteId ? { websiteId: opts.websiteId } : {}),
    url: report.baseUrl,
    healthScore: report.healthScore?.overall ?? null,
    totalPages: report.totalPages,
    passed: report.passed,
    warnings: report.warnings,
    failed: report.failed,
    categories: buildCategories(
      report,
      SERVICE_LIMITS.editorSummaryMaxCategories
    ),
    topIssues: buildTopIssues(report, SERVICE_LIMITS.editorSummaryMaxIssues),
    ...(opts.delta ? { delta: opts.delta } : {}),
    ...(report.siteMetadata
      ? { siteProfile: toSiteProfile(report.siteMetadata) }
      : {}),
    ...(notChecked.length > 0 ? { notChecked } : {}),
    ...(technologies.length > 0 ? { technologies } : {}),
    ...(failingRuleIds.length > 0 ? { failingRuleIds } : {}),
    ...(checks ? { checks } : {}),
    ...(coverage ? { coverage } : {}),
  };
}

/**
 * Coerce a cloud editor-summary response body into the report-stored shape, or
 * null when the body is unusable.
 *
 * The cloud client CASTS its JSON to the declared response type without
 * validating it. That is additive-safe (an unknown extra field is harmless) but
 * not subtractive-safe: a 2xx body missing `prose` still types as `string` while
 * being `undefined` at runtime, and the failure then lands far from the fetch,
 * inside a renderer, after the crawl has already been paid for. Callers treat
 * null exactly like a 5xx: no editor-summary section, never a throw.
 *
 * `prose` IS the section, so a missing or blank one rejects the whole body; the
 * remaining fields are decorative and are defaulted rather than rejected.
 */
export function toEditorSummary(res: unknown): EditorSummary | null {
  if (!res || typeof res !== "object") return null;
  const r = res as Partial<Record<keyof EditorSummary, unknown>>;
  if (typeof r.prose !== "string" || r.prose.trim() === "") return null;
  const priorities = toPriorities(r.priorities);
  const categories = toCategoryTexts(
    (r as { categories?: unknown }).categories
  );
  const wins = toWins((r as { wins?: unknown }).wins);
  return {
    prose: r.prose,
    bigTicket: Array.isArray(r.bigTicket)
      ? r.bigTicket.filter((item): item is string => typeof item === "string")
      : [],
    verdict: typeof r.verdict === "string" ? r.verdict : "",
    model: typeof r.model === "string" ? r.model : "",
    generatedAt: typeof r.generatedAt === "string" ? r.generatedAt : "",
    ...(priorities.length > 0 ? { priorities } : {}),
    ...(categories.length > 0 ? { categories } : {}),
    ...(wins.length > 0 ? { wins } : {}),
  };
}

const EFFORTS = new Set<EditorSummaryPriority["effort"]>([
  "quick-win",
  "moderate",
  "significant",
]);
/** Most ids kept per priority list (rule ids, technology ids). */
const MAX_PRIORITY_IDS = 20;

const stringIds = (value: unknown): string[] =>
  Array.isArray(value)
    ? value
        .filter((id): id is string => typeof id === "string" && id.length > 0)
        .slice(0, MAX_PRIORITY_IDS)
        .map((id) => clampItemString(id, REPORT_LIMITS.maxShortString))
    : [];

/** The fix text per category from a response or a stored report, or [] when absent (older summaries). */
function toCategoryTexts(value: unknown): EditorSummaryCategory[] {
  if (!Array.isArray(value)) return [];
  const out: EditorSummaryCategory[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const c = item as Partial<Record<keyof EditorSummaryCategory, unknown>>;
    if (typeof c.id !== "string" || c.id.trim() === "" || seen.has(c.id))
      continue;
    if (typeof c.text !== "string" || c.text.trim() === "") continue;
    seen.add(c.id);
    out.push({
      id: clampItemString(c.id.trim(), REPORT_LIMITS.maxShortString),
      text: clampItemString(c.text.trim(), REPORT_LIMITS.maxMediumString),
      ruleIds: stringIds(c.ruleIds),
    });
    if (out.length >= 40) break;
  }
  return out;
}

/** The model's top wins from a response or a stored report, or [] when absent. */
function toWins(value: unknown): EditorSummaryWin[] {
  if (!Array.isArray(value)) return [];
  const out: EditorSummaryWin[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const w = item as Partial<Record<keyof EditorSummaryWin, unknown>>;
    if (typeof w.title !== "string" || w.title.trim() === "") continue;
    out.push({
      title: clampItemString(
        w.title.replace(/\s+/g, " ").trim(),
        REPORT_LIMITS.maxShortString
      ),
      why:
        typeof w.why === "string"
          ? clampItemString(
              w.why.replace(/\s+/g, " ").trim(),
              REPORT_LIMITS.maxShortString
            )
          : "",
    });
    if (out.length >= 3) break;
  }
  return out;
}

/**
 * Ranked priorities from a response or a stored report, or [] when absent.
 * Same posture as the rest of the summary: model-authored and only cast, so an
 * entry without a title or action is dropped, text is clamped, and the list is
 * capped. An unknown effort reads as "moderate".
 */
function toPriorities(value: unknown): EditorSummaryPriority[] {
  if (!Array.isArray(value)) return [];
  const out: EditorSummaryPriority[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const p = item as Partial<Record<keyof EditorSummaryPriority, unknown>>;
    if (typeof p.title !== "string" || p.title.trim() === "") continue;
    if (typeof p.action !== "string" || p.action.trim() === "") continue;
    out.push({
      title: clampItemString(
        p.title.replace(/\s+/g, " ").trim(),
        REPORT_LIMITS.maxShortString
      ),
      why:
        typeof p.why === "string"
          ? clampItemString(p.why, REPORT_LIMITS.maxMediumString)
          : "",
      action: clampItemString(p.action, REPORT_LIMITS.maxMediumString),
      effort: EFFORTS.has(p.effort as EditorSummaryPriority["effort"])
        ? (p.effort as EditorSummaryPriority["effort"])
        : "moderate",
      ruleIds: stringIds(p.ruleIds),
      technologies: stringIds(p.technologies),
    });
    if (out.length >= SERVICE_LIMITS.editorSummaryMaxPriorities) break;
  }
  return out;
}

/** Full stops that browsers treat as a dot in a hostname (U+3002, U+FF0E, U+FF61). */
const DOT_LOOKALIKES = /[。．｡]/g;
const URL_RE = /(?:https?:\/\/|www\.)[^\s<>"')\]]+/giu;
const EMAIL_RE = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.\p{L}{2,}/giu;
const IPV4_RE = /\b(?:\d{1,3}\.){3}\d{1,3}\b(?::\d{1,5})?(?:\/[^\s<>"')\]]*)?/g;
const IPV6_RE = /\[[0-9a-f:.]{2,45}\](?::\d{1,5})?(?:\/[^\s<>"')\]]*)?/gi;
// A host by shape, in any script: dotted labels ending in a letters-only or punycode label of 2+ characters.
const BARE_HOST_RE =
  /(?<![\p{L}\p{N}-])(?:[\p{L}\p{N}](?:[\p{L}\p{N}\p{M}\p{Pc}-]*[\p{L}\p{N}\p{M}])?\.)+(?:xn--[a-z0-9-]+|[\p{L}\p{M}]{2,})(?![\p{L}\p{N}-])(?::\d{1,5})?(?:\/[^\s<>"')\]]*)?/giu;
/** Characters that render as nothing (zero-width, soft hyphen, BOM, format and default-ignorable): they split a host the regex would catch. */
const INVISIBLE = /[\p{Cf}\p{Default_Ignorable_Code_Point}­​-‍⁠﻿]/gu;
/**
 * Extensions that are not top-level domains, so `app.js` or `styles.css` read as file names. Every real TLD is
 * left out on purpose (md, py, sh, log, zip, mov, ...): `evil.md` is a host.
 */
const FILE_EXTENSIONS = new Set([
  "js",
  "jsx",
  "mjs",
  "cjs",
  "ts",
  "tsx",
  "css",
  "scss",
  "txt",
  "json",
  "jsonl",
  "html",
  "htm",
  "xml",
  "yml",
  "yaml",
  "toml",
  "php",
  "png",
  "jpg",
  "jpeg",
  "gif",
  "svg",
  "webp",
  "avif",
  "ico",
  "pdf",
  "csv",
  "woff",
  "woff2",
  "ttf",
  "otf",
  "mp4",
  "webm",
  "map",
  "lock",
  "env",
  "conf",
  "cfg",
  "ini",
]);
/** Whole file names that summaries use and that end in a real TLD (md) or a bare name. */
const KNOWN_FILES = new Set([
  "robots.txt",
  "llms.txt",
  "llms-full.txt",
  "ads.txt",
  "security.txt",
  "humans.txt",
  "sitemap.xml",
  "package.json",
  "tsconfig.json",
  "composer.json",
  "manifest.json",
  "favicon.ico",
  "index.html",
  "readme.md",
  "agents.md",
  "claude.md",
  "changelog.md",
  "license.md",
  "contributing.md",
  "wp-config.php",
]);
const NOT_A_HOST_NAME = new Set([
  "next.js",
  "node.js",
  "vue.js",
  "nuxt.js",
  "nest.js",
  "express.js",
  "d3.js",
]);
const PHONE_RE =
  // A phone number is written with a leading + or with separators; a bare run of digits (an id, a count) is not one.
  /\+\d[\d ().-]{7,}\d|\(?\b\d{2,4}\)?[ .-]\d{3,4}[ .-]\d{3,4}\b/g;

/** A hostname in its canonical (punycode, lowercase, no trailing dot) form, or null when it does not parse. */
function canonicalHost(host: string): string | null {
  try {
    return new URL(`http://${host}`).hostname
      .replace(/\.$/, "")
      .replace(/^www\./, "");
  } catch {
    return null;
  }
}

/** True when `host` is the audited site or one of its subdomains, compared in punycode. */
function isOwnHost(host: string, own: string | undefined): boolean {
  const o = own ? canonicalHost(own) : null;
  const h = canonicalHost(host);
  return !!o && !!h && (h === o || h.endsWith(`.${o}`));
}

const LINK = "[link removed]";

/**
 * A kept own-host link: the audited site's origin and path only. It must parse as a plain URL with no
 * credentials and no `@` before the path. The query and fragment are dropped (a redirect target hides there),
 * and the path goes through the same neutralisation, so `/go/evil.shop` cannot carry a host out.
 */
function ownLink(raw: string, auditedHost: string | undefined): string | null {
  if (!auditedHost) return null;
  const bare = raw.replace(/^[a-z]+:\/\//i, "");
  const cut = bare.search(/[/?#]/);
  const hostPart = cut === -1 ? bare : bare.slice(0, cut);
  if (hostPart.includes("@")) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : `http://${raw}`);
    if (url.username || url.password || !isOwnHost(url.hostname, auditedHost))
      return null;
  } catch {
    return null;
  }
  const scheme = /^https?:\/\//i.exec(raw)?.[0] ?? "";
  const rest = cut === -1 ? "" : bare.slice(cut);
  const path = rest.split(/[?#]/)[0] ?? "";
  return (
    scheme + hostPart + (path ? neutraliseContacts(path, auditedHost) : "")
  );
}

/**
 * The model writes from crawled text, and a hostile page can steer it into a sentence like "your account is
 * locked, visit evil.example, call +1 555 0100". It renders as plain text, but under our brand. So a summary shows
 * no link, address or phone number of its own: a URL, a hostname (any TLD, any script, punycode, dot look-alikes),
 * an IP literal, an email address and a phone number are each replaced by a short marker. The audited site's own
 * origin and path stay (no query, no fragment, nothing smuggled in the path); file names and framework names read
 * as text.
 */
export function neutraliseContacts(text: string, auditedHost?: string): string {
  return text
    .normalize("NFKC")
    .replace(INVISIBLE, "")
    .replace(DOT_LOOKALIKES, ".")
    .replace(URL_RE, (m) => ownLink(m, auditedHost) ?? LINK)
    .replace(EMAIL_RE, "[email removed]")
    .replace(IPV6_RE, LINK)
    .replace(IPV4_RE, LINK)
    .replace(BARE_HOST_RE, (m) => {
      const bare = m.replace(/[:/].*$/u, "");
      const lower = bare.toLowerCase();
      if (m === bare) {
        if (KNOWN_FILES.has(lower) || NOT_A_HOST_NAME.has(lower)) return m;
        if (FILE_EXTENSIONS.has(lower.slice(lower.lastIndexOf(".") + 1)))
          return m;
      } else if (NOT_A_HOST_NAME.has(lower)) {
        return m;
      }
      return ownLink(m, auditedHost) ?? LINK;
    })
    .replace(PHONE_RE, (m) =>
      m.replace(/\D/g, "").length >= 9 ? "[phone removed]" : m
    );
}

function guardedSummary(
  summary: EditorSummary,
  report: AuditReport
): EditorSummary {
  const safe = guardedSummaryText(summary, report);
  const host = (() => {
    try {
      return new URL(report.baseUrl).host;
    } catch {
      return undefined;
    }
  })();
  const n = (t: string) => neutraliseContacts(t, host);
  return {
    ...safe,
    prose: n(safe.prose),
    verdict: n(safe.verdict),
    bigTicket: safe.bigTicket.map(n),
    ...(safe.categories
      ? { categories: safe.categories.map((c) => ({ ...c, text: n(c.text) })) }
      : {}),
    ...(safe.priorities
      ? {
          priorities: safe.priorities.map((p) => ({
            ...p,
            title: n(p.title),
            why: n(p.why),
            action: n(p.action),
          })),
        }
      : {}),
    ...(safe.wins
      ? {
          wins: safe.wins.map((w) => ({
            ...w,
            title: n(w.title),
            why: n(w.why),
          })),
        }
      : {}),
  };
}

function guardedSummaryText(
  summary: EditorSummary,
  report: AuditReport
): EditorSummary {
  const text = guardSummaryText(
    { prose: summary.prose, verdict: summary.verdict },
    {
      allowedPageCounts: summaryPageCounts(report),
      fallbackProse: fallbackProse(report),
    }
  );
  return {
    ...summary,
    prose: text.prose,
    verdict: text.verdict,
    bigTicket: summary.bigTicket.map(stripOutOf100),
    ...(summary.categories
      ? {
          categories: summary.categories.map((c) => ({
            ...c,
            text: stripOutOf100(c.text),
          })),
        }
      : {}),
    ...(summary.priorities
      ? {
          priorities: summary.priorities.map((p) => ({
            ...p,
            why: stripOutOf100(p.why),
            action: stripOutOf100(p.action),
          })),
        }
      : {}),
  };
}

/** Display label for a priority's effort. */
export function priorityEffortLabel(
  effort: EditorSummaryPriority["effort"]
): string {
  return effort === "quick-win"
    ? "Quick win"
    : effort === "significant"
      ? "Significant"
      : "Moderate";
}

/**
 * The validated summary every output format renders, plus the paragraph split
 * they all used to do for themselves. The raw fields ride along so the formats
 * that persist the summary verbatim (json) go through this same guard instead
 * of a second one.
 */
export interface EditorSummaryView extends EditorSummary {
  /** Prose split on blank lines, trimmed, empties dropped; never empty. */
  paragraphs: string[];
  /**
   * Validated ranked priorities; [] when the summary has none. A format shows
   * these as its own "Priorities" section and drops the big-ticket list (the
   * server derives `bigTicket` from them), or shows `bigTicket` when empty.
   */
  priorities: EditorSummaryPriority[];
}

/** One per-category row of the summary: the category, its score, and the fix text. */
export interface SummaryCategoryRow {
  name: string;
  score: number;
  text: string;
}

/** The summary's prose, told apart: an overview, one row per category, and what follows the rows (a footnote). */
export interface SummarySections {
  overview: string[];
  categories: SummaryCategoryRow[];
  footnote: string[];
}

const normName = (s: string) =>
  s
    .toLowerCase()
    .replace(/\(ax\)/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** "Accessibility, 36: text" and "Agent experience (AX) (37): text" (the model's form and the fallback's). */
const CATEGORY_PARAGRAPH =
  /^([A-Z][^:\n]{1,60}?)(?:,\s*|\s*\()(\d{1,3})\)?:\s+([\s\S]+)$/;

/**
 * Tells the category paragraphs from the overview and the footnote. A paragraph is a category row only when it
 * opens with a category the report scores, under its own name, with a score: nothing else is guessed, so a summary
 * written before this layout (no such paragraphs) gets `categories: []` and renders as before.
 */
export function summarySections(
  paragraphs: string[],
  categories: ReadonlyArray<{ name: string; score: number }>
): SummarySections {
  const known = new Map(categories.map((c) => [normName(c.name), c]));
  const rows: Array<{ at: number; row: SummaryCategoryRow }> = [];
  paragraphs.forEach((p, at) => {
    const m = CATEGORY_PARAGRAPH.exec(p);
    if (!m) return;
    const cat = known.get(normName(m[1]!));
    if (!cat) return;
    rows.push({
      at,
      row: { name: m[1]!.trim(), score: Number(m[2]), text: m[3]!.trim() },
    });
  });
  if (rows.length === 0) {
    return { overview: paragraphs, categories: [], footnote: [] };
  }
  const first = rows[0]!.at;
  const last = rows[rows.length - 1]!.at;
  return {
    overview: paragraphs.slice(0, first),
    categories: rows.map((r) => r.row),
    footnote: paragraphs.slice(last + 1),
  };
}

/**
 * Renderer-side guard: normalize a report's stored editor summary into what the
 * output formats need, or null when there is nothing safe to render.
 *
 * Every format goes through here so that none of them dereferences `prose` (or
 * `bigTicket`) directly. Reports are persisted and re-rendered later, so a
 * report stored before the fetch-side guard existed can still carry a malformed
 * summary: the guard has to live at render time too, not only at fetch time.
 */
/**
 * Page counts this report states: the totals, the scan scope and coverage
 * counts, and each failing rule's occurrence count (what the summary's digest
 * was built from). A page count in the summary that is none of these was
 * invented by the model.
 */
export function summaryPageCounts(report: AuditReport): number[] {
  const unfetched = scanScopeUnfetched(report);
  const counts: Array<number | undefined> = [
    report.totalPages,
    report.scanScope?.pagesCrawled,
    report.scanScope?.maxPages,
    report.coverage?.knownPages,
    report.coverage?.auditedPages,
    report.rateLimited?.pages,
    report.rateLimited?.unfetched,
    // The URLs a capped crawl left queued (the digest's "found but not
    // fetched"), and the discovered total the report shows beside them.
    ...(unfetched > 0
      ? [unfetched, (report.scanScope?.pagesCrawled ?? 0) + unfetched]
      : []),
    ...buildTopIssues(report, Number.POSITIVE_INFINITY).map(
      (i) => i.occurrences
    ),
  ];
  return counts.filter(
    (n): n is number =>
      typeof n === "number" && Number.isSafeInteger(n) && n > 0
  );
}

/** The summary prose when no model sentence survives the text rules. */
function fallbackProse(report: AuditReport): string {
  const n = (count: number, one: string, many: string) =>
    `${count} ${count === 1 ? one : many}`;
  return `This audit found ${n(report.failed, "failing check", "failing checks")} and ${n(report.warnings, "warning", "warnings")} across ${n(report.totalPages, "page", "pages")}.`;
}

/**
 * The summary as every format shows it. With the report, the text rules apply
 * (`guardSummaryText`): at most one numeric score and no "/100", and no page
 * count the report does not state, so older stored summaries read the same as
 * new ones. Without it (a caller with only the summary), the text is as stored.
 */
export function editorSummaryView(
  es: EditorSummary | undefined | null,
  report?: AuditReport,
  severityOf?: (ruleId: string) => IssueSeverity | undefined
): EditorSummaryView | null {
  const stored = toEditorSummary(es);
  if (!stored) return null;
  const summary = report ? guardedSummary(stored, report) : stored;
  const sev = severityOf ?? (report ? reportRuleSeverity(report) : undefined);
  const priorities = summary.priorities ?? [];
  return {
    ...summary,
    paragraphs: summary.prose
      .split(/\n{2,}/)
      .map((para) => para.trim())
      .filter(Boolean),
    // Severity order, then the editor's own order: the one list every surface numbers and takes its top issues from.
    priorities: sev
      ? orderBySeverity(priorities, (p) => worstSeverity(p.ruleIds, sev))
      : priorities,
  };
}

/** Each rule's effective severity in a report (what actually fired, not the rule's declared level). */
export function reportRuleSeverity(
  report: AuditReport
): (ruleId: string) => IssueSeverity | undefined {
  const bySeverity = new Map<string, IssueSeverity>();
  for (const category of groupIssuesByCategory(
    report.ruleResults,
    report.checkTallies,
    undefined,
    report.totalPages
  )) {
    for (const rule of category.rules) bySeverity.set(rule.id, rule.severity);
  }
  return (id) => bySeverity.get(id);
}
