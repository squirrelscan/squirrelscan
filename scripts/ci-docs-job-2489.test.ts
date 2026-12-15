// A docs-only change skips CLI tests and Package tests, so the "Docs check and build" job in ci.yml is the
// only CI that runs the code tests reading docs/ pages and README.md. #2379 merged a stale "(44 rules)" into
// docs/rules/security/index.mdx because docs-index-rule-counts.test.ts was not in that job's list (#2489).
// Every test file named for the docs must be listed there.

import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const repoRoot = join(import.meta.dir, "..");

/** The test files the docs job runs, read from its `bun test ./...` step. */
function docsJobTests(): string[] {
  const workflow = readFileSync(
    join(repoRoot, ".github/workflows/ci.yml"),
    "utf8"
  );
  const job =
    workflow.match(
      /^ {2}docs:\n([\s\S]*?)(?=^ {2}[\w-]+:\n|(?![\s\S]))/m
    )?.[1] ?? "";
  return [...job.matchAll(/\.\/(\S+\.test\.ts)/g)].map((m) => m[1]);
}

test("the docs job runs every test named for the docs", () => {
  const named = [
    ...new Bun.Glob("{apps,packages}/**/*docs*.test.ts").scanSync({
      cwd: repoRoot,
    }),
  ].filter((f) => !f.includes("node_modules/"));
  expect(named).toContain(
    "packages/rules/tests/docs-index-rule-counts.test.ts"
  );
  expect(named).toContain("packages/rules/tests/rule-count-docs-2139.test.ts");
  const listed = docsJobTests();
  expect(named.filter((f) => !listed.includes(f)).sort()).toEqual([]);
});

test("every test the docs job names exists", () => {
  const listed = docsJobTests();
  expect(listed.length).toBeGreaterThan(0);
  expect(listed.filter((f) => !existsSync(join(repoRoot, f)))).toEqual([]);
});
