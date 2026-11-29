import { describe, expect, test } from "bun:test";

import { failedTestsByFile, issueBody } from "./failed-test-files.ts";

const xml = `<?xml version="1.0"?>
<testsuites>
  <testsuite name="a/x.test.ts" file="a/x.test.ts" tests="2">
    <testcase name="passes" classname="x" file="a/x.test.ts" line="1" />
    <testcase name="breaks &amp; burns" classname="x" file="a/x.test.ts" line="5"><failure type="AssertionError" /></testcase>
  </testsuite>
  <testsuite name="b/y.test.ts" file="b/y.test.ts" tests="1">
    <testcase name="throws" classname="y" file="b/y.test.ts" line="2"><error type="Error" /></testcase>
  </testsuite>
</testsuites>`;

describe("failedTestsByFile", () => {
  test("names each file with a failing or erroring test, and only those", () => {
    expect([...failedTestsByFile(xml)]).toEqual([
      ["a/x.test.ts", ["breaks & burns"]],
      ["b/y.test.ts", ["throws"]],
    ]);
  });

  test("a clean report has no failures", () => {
    expect(
      failedTestsByFile('<testcase name="ok" file="a.test.ts" />').size
    ).toBe(0);
  });
});

describe("issueBody", () => {
  test("lists the failing files and links the run", () => {
    const body = issueBody(xml, "https://example.com/runs/1");
    expect(body).toContain("2 test files failed");
    expect(body).toContain("- `a/x.test.ts`");
    expect(body).toContain("  - breaks & burns");
    expect(body).toContain("https://example.com/runs/1");
  });

  test("a missing report still produces a body that says why", () => {
    expect(issueBody(undefined, undefined)).toContain(
      "No junit report was written"
    );
  });

  test("a report with no failing case points at the log", () => {
    expect(issueBody("<testsuites />", undefined)).toContain(
      "lists no failing test case"
    );
  });
});
