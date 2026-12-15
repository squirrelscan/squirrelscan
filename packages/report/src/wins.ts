/**
 * "Top wins": what is going well, from the report's own data. Categories scoring 85 or more (with enough checks to mean
 * something) and notable passes the report can detect (HTTPS, HSTS, no broken links...). The editor's summary words
 * them when it has wins of its own; this is the deterministic version for local and older reports.
 */
export interface Win {
  title: string;
  why: string;
}

interface WinReport {
  healthScore?: {
    categories?: Array<{
      category: string;
      name: string;
      score: number;
      passed?: number;
      warnings?: number;
      failed?: number;
    }>;
  } | null;
  ruleResults?: Record<
    string,
    { checks?: Array<{ status?: string }> } | undefined
  >;
}

/** Passes worth saying, in the order they are offered: [rule id, title, why]. */
const NOTABLE_PASSES: ReadonlyArray<readonly [string, string, string]> = [
  [
    "security/http-to-https",
    "HTTP redirects to HTTPS",
    "Visitors never land on an insecure page.",
  ],
  ["security/hsts", "HSTS is on", "Browsers connect over HTTPS only."],
  [
    "security/csp",
    "A Content-Security-Policy is set",
    "Browsers block scripts you did not approve.",
  ],
  [
    "security/x-frame-options",
    "Clickjacking protection is set",
    "Other sites cannot frame yours.",
  ],
  [
    "security/tls-certificate",
    "The TLS certificate is valid",
    "Connections are encrypted and trusted.",
  ],
  [
    "links/broken-links",
    "No broken links",
    "Every link on the scanned pages works.",
  ],
  [
    "perf/asset-compression",
    "Assets are compressed",
    "Pages ship fewer bytes.",
  ],
  [
    "core/title-unique",
    "Every page has its own title",
    "Search results tell pages apart.",
  ],
  [
    "crawl/robots-txt",
    "robots.txt is in place",
    "Crawlers know where they may go.",
  ],
];

const WIN_CATEGORY_SCORE = 85;
/** A category needs this many checks behind it before its score is a win. */
const WIN_CATEGORY_MIN_CHECKS = 10;

/** True when the rule ran and everything it checked passed. */
function passedClean(report: WinReport, ruleId: string): boolean {
  const checks = report.ruleResults?.[ruleId]?.checks ?? [];
  return checks.length > 0 && checks.every((c) => c.status === "pass");
}

/** Up to `max` wins: the best categories and the notable passes, mixed so the list is not all one kind. */
export function deriveWins(report: WinReport, max = 3): Win[] {
  const cats = (report.healthScore?.categories ?? [])
    .filter(
      (c) =>
        c.score >= WIN_CATEGORY_SCORE &&
        (c.passed ?? 0) + (c.warnings ?? 0) + (c.failed ?? 0) >=
          WIN_CATEGORY_MIN_CHECKS
    )
    .sort((a, b) => b.score - a.score)
    .map<Win>((c) => ({
      title: `${c.name} scores ${c.score}`,
      why:
        (c.warnings ?? 0) + (c.failed ?? 0) === 0
          ? `All ${(c.passed ?? 0).toLocaleString("en-US")} checks pass.`
          : `${(c.passed ?? 0).toLocaleString("en-US")} checks pass, ${(c.warnings ?? 0) + (c.failed ?? 0)} flagged.`,
    }));
  const notable = NOTABLE_PASSES.filter(([id]) =>
    passedClean(report, id)
  ).map<Win>(([, title, why]) => ({ title, why }));
  const out: Win[] = [];
  let ci = 0;
  let ni = 0;
  // Category, pass, pass: the list says how the site scores and what it concretely gets right.
  while (out.length < max && (ci < cats.length || ni < notable.length)) {
    if (ci < 1 && ci < cats.length) out.push(cats[ci++]!);
    else if (ni < notable.length) out.push(notable[ni++]!);
    else if (ci < cats.length) out.push(cats[ci++]!);
  }
  return out;
}
