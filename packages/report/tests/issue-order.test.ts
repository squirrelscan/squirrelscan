// Issues are listed in severity order (error, warning, info) whatever order the editor ranked them in, numbered
// 1..N in display order, and the "Top issues" block takes its three from the same list. The editor's order
// holds within one severity. Same list in the HTML report and the text and markdown output.

import type { EditorSummary } from "@squirrelscan/core-contracts";

import { describe, expect, test } from "bun:test";

import type { AuditReport } from "../src/types";

import { editorSummaryView } from "../src/editor-summary";
import { orderBySeverity, worstSeverity } from "../src/issue-order";
import { renderHtml } from "../src/output/html";
import { renderMarkdown } from "../src/output/markdown";
import { renderText } from "../src/output/text";

const priority = (title: string, ruleIds: string[]) => ({
  title,
  why: `${title} why.`,
  action: `${title} action.`,
  effort: "moderate" as const,
  ruleIds,
  technologies: [],
});

// The editor's order is info, error, warning, then a second error.
const SUMMARY: EditorSummary = {
  prose: "Work to do.",
  bigTicket: [],
  verdict: "Fix errors first.",
  model: "m",
  generatedAt: "2026-12-14T00:00:00.000Z",
  priorities: [
    priority("Info first", ["content/info-rule"]),
    priority("Error one", ["security/err-rule"]),
    priority("Warning one", ["perf/warn-rule"]),
    priority("Error two", ["links/err-rule-2"]),
  ],
};

const rule = (
  category: string,
  severity: "error" | "warning" | "info",
  status: "fail" | "warn"
) => ({
  meta: { name: `${category} rule`, category, severity, weight: 5 },
  checks: [{ name: "c", status, message: `${category} finding` }],
});

function report(): AuditReport {
  return {
    baseUrl: "https://acme.example",
    timestamp: "2026-12-14T00:00:00.000Z",
    totalPages: 3,
    passed: 0,
    warnings: 2,
    failed: 2,
    ruleResults: {
      "content/info-rule": rule("content", "info", "warn"),
      "security/err-rule": rule("security", "error", "fail"),
      "perf/warn-rule": rule("perf", "warning", "warn"),
      "links/err-rule-2": rule("links", "error", "fail"),
    } as unknown as AuditReport["ruleResults"],
    editorSummary: SUMMARY,
  } as AuditReport;
}

const ORDER = ["Error one", "Error two", "Warning one", "Info first"];
const positions = (text: string, titles: string[]) =>
  titles.map((t) => text.indexOf(t));
const ascending = (xs: number[]) =>
  xs.every((x, i) => x > -1 && (i === 0 || x > xs[i - 1]!));

describe("the shared ordering", () => {
  test("error, then warning, then info; stable within a severity", () => {
    const sev = { a: "info", b: "error", c: "warning", d: "error" } as const;
    const out = orderBySeverity(
      ["a", "b", "c", "d"],
      (id) => sev[id as keyof typeof sev]
    );
    expect(out).toEqual(["b", "d", "c", "a"]);
  });
  test("an issue is as severe as its worst rule; a rule nothing flagged is info", () => {
    const sev = (id: string) =>
      ({ w: "warning", e: "error" })[id] as "warning" | "error" | undefined;
    expect(worstSeverity(["w", "e"], sev)).toBe("error");
    expect(worstSeverity(["w"], sev)).toBe("warning");
    expect(worstSeverity(["none"], sev)).toBe("info");
  });
  test("the editor summary view hands out the priorities already ordered", () => {
    const view = editorSummaryView(SUMMARY, report());
    expect(view!.priorities.map((p) => p.title)).toEqual(ORDER);
  });
});

describe("every surface lists the same order", () => {
  test("html: the Issues list is error, error, warning, info, numbered in display order", () => {
    const html = renderHtml(report(), { preview: true });
    const issues = html.slice(html.indexOf('id="issues"'));
    expect(ascending(positions(issues, ORDER))).toBe(true);
    // Cards are numbered 1..4 in display order: card k (anchor issue-p<k-1>) is the k-th title.
    for (const [k, title] of ORDER.entries()) {
      const at = issues.indexOf(`id="issue-p${k}"`);
      expect(at).toBeGreaterThan(-1);
      expect(issues.slice(at, at + 1500)).toContain(title);
    }
  });
  test("html: the header's top issues are the first three of the same list", () => {
    const html = renderHtml(report(), { preview: true });
    const top = html.slice(
      html.indexOf("Top issues"),
      html.indexOf('id="summary"')
    );
    expect(
      ascending(positions(top, ["Error one", "Error two", "Warning one"]))
    ).toBe(true);
    expect(top).not.toContain("Info first");
  });
  test("text and markdown list the priorities in the same order", () => {
    const text = renderText(report());
    expect(text).toMatch(
      /1\. Error one[\s\S]*2\. Error two[\s\S]*3\. Warning one[\s\S]*4\. Info first/
    );
    const md = renderMarkdown(report());
    expect(md).toMatch(
      /1\. \*\*Error one\*\*[\s\S]*2\. \*\*Error two\*\*[\s\S]*3\. \*\*Warning one\*\*[\s\S]*4\. \*\*Info first\*\*/
    );
  });
});
