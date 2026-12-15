// #2476: a report without a credit clamp renders byte-for-byte as it did before
// the clamp existed. The pinned hashes were taken from `main` before the change.
// After an intended output change elsewhere, regenerate with
// UPDATE_GOLDEN=1 bun test ./packages/report/tests/credit-clamp-golden-2476.test.ts

import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";

import type { AuditReport } from "../src/types";

import { renderHtml } from "../src/output/html";
import { renderJson } from "../src/output/json";
import { renderLlm } from "../src/output/llm";
import { renderMarkdown } from "../src/output/markdown";
import { renderText } from "../src/output/text";
import { renderXml } from "../src/output/xml";
import pinned from "./fixtures/credit-clamp-golden-2476.json";

const FIXTURE = new URL(
  "./fixtures/credit-clamp-golden-2476.json",
  import.meta.url
);

function plainReport(): AuditReport {
  return {
    baseUrl: "https://example.com",
    timestamp: "2026-06-16T14:30:00.000Z",
    totalPages: 40,
    passed: 0,
    warnings: 0,
    failed: 0,
    ruleResults: {},
    scanScope: {
      origin: "cloud",
      maxPages: 40,
      requestedMaxPages: 100,
      pagesCrawled: 40,
      capped: true,
    },
  };
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

function hashes(): Record<string, string> {
  const r = plainReport();
  return {
    html: sha(renderHtml(r)),
    markdown: sha(renderMarkdown(r)),
    text: sha(renderText(r)),
    json: sha(renderJson(r)),
    llm: sha(renderLlm(r)),
    xml: sha(renderXml(r)),
  };
}

describe("no-clamp output is byte-identical to main (#2476)", () => {
  if (process.env.UPDATE_GOLDEN) {
    test("regenerate", () => {
      writeFileSync(FIXTURE, `${JSON.stringify(hashes(), null, 2)}\n`);
    });
    return;
  }
  for (const format of ["html", "markdown", "text", "json", "llm", "xml"]) {
    test(format, () => {
      expect(hashes()[format]).toBe((pinned as Record<string, string>)[format]);
    });
  }
});
