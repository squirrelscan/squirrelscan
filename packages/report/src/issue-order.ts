/**
 * The order issues are listed in, everywhere: severity first (error, then warning, then info), and within one
 * severity the editor's own priority order. Pure, so the HTML report, the CLI text, markdown and console output and
 * the dashboard all order, number and take their "top issues" from the same list.
 */
export type IssueSeverity = "error" | "warning" | "info";

const RANK: Record<IssueSeverity, number> = { error: 0, warning: 1, info: 2 };

/**
 * An issue's severity is the worst severity among the rules it covers. A rule nothing flagged (a "rerun the checks
 * that did not run" issue) counts as info, so it never outranks a real finding.
 */
export function worstSeverity(
  ruleIds: readonly string[],
  severityOf: (ruleId: string) => IssueSeverity | undefined
): IssueSeverity {
  let worst: IssueSeverity = "info";
  for (const id of ruleIds) {
    const s = severityOf(id);
    if (s && RANK[s] < RANK[worst]) worst = s;
  }
  return worst;
}

/** A stable sort by severity: the incoming (priority) order holds within a severity. */
export function orderBySeverity<T>(
  items: readonly T[],
  severityOf: (item: T) => IssueSeverity
): T[] {
  return items
    .map((item, index) => ({ item, index, rank: RANK[severityOf(item)] }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((x) => x.item);
}
