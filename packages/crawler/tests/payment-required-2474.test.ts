// #2474 - a 402 records what it carried, and the crawler never offers to pay.

import { Glob } from "bun";
import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { paymentSignalOf } from "../src/fetcher";

const X402 = '{"x402Version":1,"accepts":[{"scheme":"exact"}]}';

describe("paymentSignalOf (#2474)", () => {
  test("a plain 402 is http-402", () => {
    expect(paymentSignalOf(402, new Headers(), "Payment Required")).toEqual({
      paymentSignal: "http-402",
    });
  });

  test("a 402 with crawler-price or crawler-error is pay per crawl", () => {
    expect(
      paymentSignalOf(402, new Headers({ "crawler-price": "USD 0.01" }), "")
    ).toEqual({ paymentSignal: "crawler-price" });
    expect(
      paymentSignalOf(402, new Headers({ "crawler-error": "no-payment" }), "")
    ).toEqual({ paymentSignal: "crawler-error" });
  });

  test("a 402 with an x402 body is x402-body", () => {
    expect(paymentSignalOf(402, new Headers(), X402)).toEqual({
      paymentSignal: "x402-body",
    });
  });

  test("other statuses carry no signal", () => {
    expect(paymentSignalOf(200, new Headers(), "")).toEqual({});
    expect(paymentSignalOf(403, new Headers(), "")).toEqual({});
  });
});

describe("the crawler never pays (#2474)", () => {
  test("no source file in the crawler or fetchers sends a crawler price header", async () => {
    const roots = [
      join(import.meta.dir, "../src"),
      join(import.meta.dir, "../../fetchers/src"),
    ];
    const offenders: string[] = [];
    for (const root of roots) {
      for await (const file of new Glob("**/*.ts").scan(root)) {
        const text = await Bun.file(join(root, file)).text();
        if (/crawler-(exact|max)-price/i.test(text)) offenders.push(file);
      }
    }
    expect(offenders).toEqual([]);
  });
});
