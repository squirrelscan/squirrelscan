// #2532: JSON reports must never contain lone UTF-16 surrogate escapes
// (\ud800-\udfff) so strict UTF-8/JSON parsers (e.g. Rust serde_json) can
// round-trip the entire report reliably.

import { describe, expect, test } from "bun:test";

import type { AuditReport } from "../src/types";

import { renderJson } from "../src/output/json";

const LONE_SURROGATE_ESCAPE =
  /\\u[dD][89abAB][0-9a-fA-F]{2}(?!\\u[dD][c-fC-F][0-9a-fA-F]{2})|(?<!\\u[dD][89abAB][0-9a-fA-F]{2})\\u[dD][c-fC-F][0-9a-fA-F]{2}/;

function assertAllStringsWellFormed(value: unknown): void {
  if (typeof value === "string") {
    expect(value.isWellFormed()).toBe(true);
    return;
  }
  if (Array.isArray(value)) {
    for (const el of value) assertAllStringsWellFormed(el);
    return;
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      expect(k.isWellFormed()).toBe(true);
      assertAllStringsWellFormed(v);
    }
  }
}

function baseReport(overrides: Partial<AuditReport> = {}): AuditReport {
  return {
    baseUrl: "https://example.com",
    timestamp: "2026-06-16T14:30:00.000Z",
    totalPages: 2,
    passed: 0,
    warnings: 1,
    failed: 0,
    ruleResults: {},
    ...overrides,
  };
}

describe("renderJson well-formed Unicode output (#2532)", () => {
  test("sanitizes any lone surrogates in report fields so strict JSON parsers accept the output", () => {
    const loneHigh = `${"a".repeat(59)}\ud83d`;
    const loneLow = `prefix\udca1suffix`;
    const json = renderJson(
      baseReport({
        ruleResults: {
          "core/title-unique": {
            meta: {
              id: "core/title-unique",
              name: "Title Uniqueness",
              description: "Checks that page titles are unique",
              category: "core",
              scope: "site",
              severity: "warning",
              weight: 5,
            },
            checks: [
              {
                name: "title-unique",
                status: "warn",
                message: `1 duplicate title(s): ${loneHigh}`,
                value: loneLow,
                items: [
                  {
                    id: loneHigh,
                    label: `"${loneHigh}..." (2 pages)`,
                    sourcePages: [
                      "https://example.com/a",
                      "https://example.com/b",
                    ],
                  },
                ],
                details: { raw: loneHigh },
              },
            ],
          },
        },
      })
    );

    expect(LONE_SURROGATE_ESCAPE.test(json)).toBe(false);
    expect(json.toLowerCase()).not.toContain("\\ud83d");
    expect(json.toLowerCase()).not.toContain("\\udca1");

    const parsed = JSON.parse(json) as unknown;
    assertAllStringsWellFormed(parsed);
    // Strict UTF-8 encode/decode round-trip (fatal: true rejects invalid sequences)
    const encoded = new TextEncoder().encode(json);
    const decoded = new TextDecoder("utf-8", { fatal: true }).decode(encoded);
    expect(JSON.parse(decoded)).toEqual(parsed);
  });

  test("preserves valid astral emoji intact during JSON round-trip", () => {
    const title = `${"a".repeat(10)}💡 shop`;
    const json = renderJson(
      baseReport({
        ruleResults: {
          "core/title-unique": {
            meta: {
              id: "core/title-unique",
              name: "Title Uniqueness",
              description: "Checks that page titles are unique",
              category: "core",
              scope: "site",
              severity: "warning",
              weight: 5,
            },
            checks: [
              {
                name: "title-unique",
                status: "warn",
                message: "1 duplicate title(s) affecting 2 pages",
                items: [
                  {
                    id: title,
                    label: `"${title}..." (2 pages)`,
                  },
                ],
              },
            ],
          },
        },
      })
    );

    expect(LONE_SURROGATE_ESCAPE.test(json)).toBe(false);
    const parsed = JSON.parse(json) as {
      issues: Array<{
        checks: Array<{ items?: Array<{ id: string; label?: string }> }>;
      }>;
    };
    assertAllStringsWellFormed(parsed);
    expect(parsed.issues[0]?.checks[0]?.items?.[0]?.id).toBe(title);
  });
});
