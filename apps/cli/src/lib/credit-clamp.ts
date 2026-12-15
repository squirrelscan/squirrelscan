// #2476: where the CLI learns that credits lowered the page limit.
import type { AuditReport } from "@squirrelscan/report";

export type CreditClamp = NonNullable<
  NonNullable<AuditReport["scanScope"]>["creditClamp"]
>;

/**
 * Validates a clamp read off a cloud run response. The body is another
 * process's output, so anything malformed reads as "no clamp".
 */
export function readCreditClamp(raw: unknown): CreditClamp | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const c = raw as Record<string, unknown>;
  const { requestedMaxPages, effectiveMaxPages, limitedBy } = c;
  if (limitedBy !== "balance" && limitedBy !== "cap") return undefined;
  if (typeof requestedMaxPages !== "number") return undefined;
  if (typeof effectiveMaxPages !== "number") return undefined;
  if (!Number.isFinite(requestedMaxPages)) return undefined;
  if (!Number.isFinite(effectiveMaxPages)) return undefined;
  return { requestedMaxPages, effectiveMaxPages, limitedBy };
}

/**
 * Stamps the clamp into the report's scan scope before it renders. The cloud's
 * own record wins; the clamp this CLI computed at preflight covers a server
 * that does not echo one.
 */
export function stampCreditClamp(
  report: Pick<AuditReport, "scanScope">,
  fromCloud: CreditClamp | undefined,
  local: CreditClamp | undefined
): void {
  const clamp = fromCloud ?? local;
  if (clamp && report.scanScope) report.scanScope.creditClamp = clamp;
}
