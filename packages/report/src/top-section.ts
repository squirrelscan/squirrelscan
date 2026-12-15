/**
 * The top of a report as data: what the HTML renderer and the dashboard both lay out (top issues and wins, the
 * overview, the per-category rows, the coverage footnote). Pure: no React, no I/O.
 */
import { CATEGORIES, ruleCategoryCode } from "./categories";
import { summarySections, type EditorSummaryView } from "./editor-summary";
import { count } from "./top-line";
import { deriveWins } from "./wins";

/** One row of the per-category scores: the score ring, the name and counts, and that category's fix text. */
export interface CategoryRowData {
  id: string;
  name: string;
  score: number;
  passed: number;
  warnings: number;
  failed: number;
  /** The fix text, or null when nothing is flagged. */
  text: string | null;
}

/** A category that does not apply to this site: unscored, out of the overall score, findings still listed. */
export interface NotApplicableRowData {
  id: string;
  name: string;
  reason: string;
  flagged: number;
}

/** One line of the top lists: a title (a link when it has somewhere to go) and a short why. */
export interface TopListItem {
  title: string;
  why: string;
  href?: string;
}

/** A sentence that states coverage: the page writes its own coverage line, so the overview leaves these out. */
export const COVERAGE_SENTENCE =
  /page limit|may not cover|not fetched|did not (?:check|run)|were not checked|not checked|raise the audit level|audit-levels|docs\.squirrelscan\.com/i;

/** The one-line coverage footnote the page writes itself, once: partial audit, what did not run, how to scan more. */
export function coverageFootnote(args: {
  scanned: number;
  discovered: string;
  partial: boolean;
  notChecked: string[];
  /** What lowered the page limit, when the report carries the credit clamp (#2476). */
  limitedBy?: "balance" | "cap";
  /** The audited host is local or private: transport and delivery rules were skipped (pub#629). */
  privateTarget?: boolean;
}): string | null {
  const kinds = [
    ...new Set(
      args.notChecked.map((id) =>
        id.startsWith("links/")
          ? "link checks"
          : id.startsWith("security/")
            ? "security probes"
            : id.startsWith("crawl/")
              ? "crawl checks"
              : "some checks"
      )
    ),
  ].slice(0, 3);
  const bits = [
    args.partial
      ? `Partial audit: ${args.scanned.toLocaleString("en-US")} of ${args.discovered} pages scanned${
          args.limitedBy === "balance"
            ? " (limited by your credit balance)"
            : args.limitedBy === "cap"
              ? " (limited by the website's per-audit credit cap)"
              : ""
        }`
      : "",
    kinds.length > 0 ? `${kinds.join(", ")} not run` : "",
    args.privateTarget
      ? "local or private address target, some network checks skipped"
      : "",
  ].filter(Boolean);
  if (bits.length === 0) return null;
  return `${bits.join("; ")}.${args.partial ? " Raise the audit level or page limit to scan more." : ""}`;
}

type Severity = "error" | "warning" | "info";

/** The fields of a flagged rule the top section reads (the renderer's FlatIssue has them; the dashboard maps its rows). */
export interface TopSectionIssue {
  id: string;
  name: string;
  categoryCode: string;
  severity: "error" | "warning" | "info";
  checks: ReadonlyArray<{ status: string; message?: string }>;
}

/** The fields of a report the top section reads: the scored categories (and N/A ones) and, for wins, rule results. */
export interface TopSectionReport {
  healthScore?: {
    categories?: Array<{
      category: string;
      name: string;
      score: number;
      passed?: number;
      warnings?: number;
      failed?: number;
    }>;
    notApplicable?: Array<{
      category: string;
      name: string;
      reason: string;
      failed: number;
      warnings: number;
    }>;
  } | null;
  ruleResults?: Record<
    string,
    { checks?: Array<{ status?: string }> } | undefined
  >;
}

export interface TopSectionInput<I extends TopSectionIssue = TopSectionIssue> {
  report: TopSectionReport;
  /** The editor's summary as the renderers read it, or null (a local or older report). */
  es: EditorSummaryView | null;
  /** The flagged rules, as the Findings section counts them. */
  issues: I[];
  /** The ranked issues (editor priorities merged with strategic fixes); empty without a summary. */
  top: ReadonlyArray<{ key: string; title: string; why?: string }>;
  totalPages: number;
  /** Pages a rule affects (the renderer's own `reach`), for ranking top issues without a summary. */
  reachCount: (rule: I) => number;
  /** Where a top-issue item links; the HTML page uses its own anchors. */
  hrefs?: { issue: (key: string) => string; rule: (id: string) => string };
}

export interface TopSection {
  scored: NonNullable<
    NonNullable<TopSectionReport["healthScore"]>["categories"]
  >;
  overview: string[];
  linkRules: Array<{ id: string; name: string }>;
  categoryRows: CategoryRowData[];
  notApplicableRows: NotApplicableRowData[];
  topIssueItems: TopListItem[];
  topWinItems: TopListItem[];
  plainOverview: string | null;
}

export function buildTopSection<I extends TopSectionIssue>(
  input: TopSectionInput<I>
): TopSection {
  const { report, es, issues, top, totalPages } = input;
  const reach = (rule: I, _pages: number) => ({
    count: input.reachCount(rule),
  });
  const issueHref = input.hrefs?.issue ?? ((key: string) => `#issue-${key}`);
  const ruleHref = input.hrefs?.rule ?? ((id: string) => `#rule-${id}`);
  const scored = report.healthScore?.categories ?? [];
  // Structured category texts are preferred; a summary written before them has its category paragraphs read out of
  // the prose by name (the fallback); with neither, the prose shows as it always did.
  const sections = summarySections(
    es?.paragraphs ?? [],
    scored.map((c) => ({ name: c.name, score: c.score }))
  );
  const structured = (es?.categories?.length ?? 0) > 0;
  const overview = structured
    ? (es?.paragraphs ?? [])
        .map((p) =>
          p
            .split(/(?<=[.!?])\s+/)
            .filter((sentence) => !COVERAGE_SENTENCE.test(sentence))
            .join(" ")
        )
        .filter(Boolean)
    : sections.overview;
  const linkRules = issues.map((i) => ({ id: i.id, name: i.name }));
  const categoryRows: CategoryRowData[] = [...scored]
    .sort((a, b) => a.score - b.score)
    .map((c) => {
      const own = issues
        .filter((i) => i.categoryCode === c.category)
        .sort(
          (a, b) =>
            Number(b.severity === "error") - Number(a.severity === "error")
        );
      const model =
        es?.categories?.find((t) => t.id === c.category)?.text ??
        sections.categories.find(
          (r) =>
            r.name.toLowerCase().replace(/\s*\(ax\)/, "") ===
            c.name.toLowerCase()
        )?.text;
      const names = own.slice(0, 3).map((i) => i.name);
      const more = own.length - names.length;
      const line =
        names.length === 0
          ? null
          : `Fix ${
              names.length === 1
                ? names[0]
                : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`
            }${more > 0 ? `, and ${more} more flagged` : ""}.`;
      return {
        id: c.category,
        name: c.name,
        score: c.score,
        passed: count(c.passed),
        warnings: count(c.warnings),
        failed: count(c.failed),
        text: own.length === 0 ? null : (model ?? line),
      };
    });
  const notApplicableRows: NotApplicableRowData[] = (
    report.healthScore?.notApplicable ?? []
  ).map((c) => ({
    id: c.category,
    name: c.name,
    reason: c.reason,
    flagged: c.failed + c.warnings,
  }));
  const sevRank: Record<Severity, number> = { error: 0, warning: 1, info: 2 };
  // Top issues: the editor's first three priorities, each linking to its card; without them (a local report or an
  // older one) the three highest-impact flagged rules: severity first, then pages affected.
  const topIssueItems: TopListItem[] =
    top.length > 0
      ? top.slice(0, 3).map((t) => ({
          title: t.title,
          why: t.why ?? "",
          href: issueHref(t.key),
        }))
      : [...issues]
          .sort(
            (a, b) =>
              sevRank[a.severity] - sevRank[b.severity] ||
              reach(b, totalPages).count - reach(a, totalPages).count
          )
          .slice(0, 3)
          .map((r) => ({
            title: r.name,
            why:
              r.checks.find((c) => c.status === "fail" || c.status === "warn")
                ?.message ?? "",
            href: ruleHref(r.id),
          }));
  // Top wins: the model's wording when the summary has it, else from the report's own data.
  const topWinItems: TopListItem[] = (
    (es?.wins?.length ?? 0) > 0 ? (es?.wins ?? []) : deriveWins(report)
  ).map((w) => ({ title: w.title, why: w.why }));
  const bestCategory = [...scored].sort((a, b) => b.score - a.score)[0];
  const worstCategory = [...scored].sort((a, b) => a.score - b.score)[0];
  const plainOverview =
    !es && worstCategory && bestCategory && worstCategory !== bestCategory
      ? `${worstCategory.name} is the weakest area (${worstCategory.score}) and ${bestCategory.name} the strongest (${bestCategory.score}).`
      : null;
  return {
    scored,
    overview,
    linkRules,
    categoryRows,
    notApplicableRows,
    topIssueItems,
    topWinItems,
    plainOverview,
  };
}

/** The page's own effort wording (the other formats keep `priorityEffortLabel`): it must not read as a severity. */
export const EFFORT_LABEL: Record<
  "quick-win" | "moderate" | "significant",
  string
> = {
  "quick-win": "Quick win",
  moderate: "Medium effort",
  significant: "Big fix",
};

/**
 * A text split at the rule names it mentions: a segment with a `ruleId` is a name that has a finding to link to
 * (longest names first, whole words only); the rest is plain text. The HTML page and the dashboard both link with it.
 */
export function linkRuleSegments(
  text: string,
  rules: ReadonlyArray<{ id: string; name: string }>
): Array<{ text: string; ruleId?: string }> {
  const names = rules
    .filter((r) => r.name.length >= 4)
    .sort((a, b) => b.name.length - a.name.length);
  if (names.length === 0) return [{ text }];
  const escaped = names.map((r) =>
    r.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  );
  const re = new RegExp(`(?<![\\w-])(${escaped.join("|")})(?![\\w-])`, "g");
  const byName = new Map(names.map((r) => [r.name, r.id]));
  return text.split(re).map((part, i) => {
    const ruleId = i % 2 === 1 ? byName.get(part) : undefined;
    return ruleId ? { text: part, ruleId } : { text: part };
  });
}

/**
 * The distinct display categories a list of rule ids touches, most-cited first (ties in category order). Always the
 * rule's display category, never a stored legacy one, so an issue's chips read the same on every surface.
 * `legacyOf` supplies a stored category for a rule the map does not know.
 */
export function categoriesOfRules(
  ids: readonly string[],
  legacyOf?: (id: string) => string | undefined
): string[] {
  const count = new Map<string, number>();
  for (const id of new Set(ids)) {
    const c = ruleCategoryCode(id, legacyOf?.(id));
    count.set(c, (count.get(c) ?? 0) + 1);
  }
  const order = Object.keys(CATEGORIES);
  return [...count.keys()].sort(
    (a, b) =>
      count.get(b)! - count.get(a)! || order.indexOf(a) - order.indexOf(b)
  );
}
