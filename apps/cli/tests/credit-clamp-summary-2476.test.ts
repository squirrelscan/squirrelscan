// #2476: the CLI's audit summary names a credit clamp as the cause.

import type { AuditReport } from "@squirrelscan/report";

import {
  creditClampLineAfter,
  fullScanHint,
  renderJson,
  renderLlm,
} from "@squirrelscan/report";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { convertSlimReport } from "@/controllers/report";
import { stampCreditClamp } from "@/lib/credit-clamp";
import { registerRun } from "@/lib/run-tracker";

function report(limitedBy?: "balance" | "cap"): AuditReport {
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
      ...(limitedBy
        ? {
            creditClamp: {
              requestedMaxPages: 100,
              effectiveMaxPages: 40,
              limitedBy,
            },
          }
        : {}),
    },
  };
}

describe("CLI summary credit clamp line (#2476)", () => {
  test("balance clamp", () => {
    const r = report("balance");
    expect(fullScanHint(r)).toContain(
      "limited by the account's credits to 40 of the 100 pages requested"
    );
    expect(creditClampLineAfter(r, null)).toBe(
      "This run was limited by the account's credits to 40 of the 100 pages requested."
    );
  });

  test("cap clamp", () => {
    expect(creditClampLineAfter(report("cap"), null)).toBe(
      "This run was limited by the website's per-audit credit cap to 40 of the 100 pages requested."
    );
  });

  test("no clamp prints nothing extra", () => {
    const r = report();
    expect(creditClampLineAfter(r, fullScanHint(r))).toBeNull();
  });
});

describe("cloud response to printed summary line (#2476)", () => {
  const originalFetch = globalThis.fetch;
  const originalToken = process.env.SQUIRREL_API_TOKEN;

  beforeEach(() => {
    process.env.SQUIRREL_API_TOKEN = "sqcli_test_token";
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalToken === undefined) delete process.env.SQUIRREL_API_TOKEN;
    else process.env.SQUIRREL_API_TOKEN = originalToken;
  });

  async function registered(creditClamp?: unknown) {
    globalThis.fetch = (async () =>
      Response.json(
        { runId: "R", auditId: "A", websiteId: "W", creditClamp },
        { status: 201 }
      )) as unknown as typeof fetch;
    return registerRun({ url: "https://example.com", mode: "audit" });
  }

  function localReport(): AuditReport {
    const r = report();
    delete r.scanScope?.creditClamp;
    return r;
  }

  test("the clamp in the register response prints the summary line", async () => {
    const run = await registered({
      requestedMaxPages: 100,
      effectiveMaxPages: 40,
      limitedBy: "balance",
    });
    const r = localReport();
    stampCreditClamp(r, run?.creditClamp, undefined);
    expect(creditClampLineAfter(r, null)).toBe(
      "This run was limited by the account's credits to 40 of the 100 pages requested."
    );
  });

  test("the preflight clamp covers a server that echoes none", async () => {
    const run = await registered();
    expect(run?.creditClamp).toBeUndefined();
    const r = localReport();
    stampCreditClamp(r, run?.creditClamp, {
      requestedMaxPages: 100,
      effectiveMaxPages: 40,
      limitedBy: "cap",
    });
    expect(creditClampLineAfter(r, null)).toContain("per-audit credit cap");
  });

  test("a malformed clamp is ignored and no clamp prints nothing", async () => {
    const run = await registered({ limitedBy: "bogus", requestedMaxPages: 1 });
    const r = localReport();
    stampCreditClamp(r, run?.creditClamp, undefined);
    expect(r.scanScope?.creditClamp).toBeUndefined();
    expect(creditClampLineAfter(r, null)).toBeNull();
  });
});

describe("report round trip keeps the clamp (#2476)", () => {
  test("renderJson then convertSlimReport", () => {
    const loaded = convertSlimReport(
      JSON.parse(renderJson(report("balance"))) as Parameters<
        typeof convertSlimReport
      >[0]
    );
    expect(loaded.scanScope?.creditClamp).toEqual({
      requestedMaxPages: 100,
      effectiveMaxPages: 40,
      limitedBy: "balance",
    });
    expect(renderLlm(loaded)).toContain('credit-limited-by="balance"');
  });
});
