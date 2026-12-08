import { describe, expect, test } from "bun:test";

import {
  isBulkIndividualPii,
  piiSummary,
  scanJsonValue,
} from "../src/security/json-sensitive-fields";

const many = <T>(n: number, f: (i: number) => T): T[] =>
  Array.from({ length: n }, (_, i) => f(i));
const bulk = (v: unknown) => isBulkIndividualPii(scanJsonValue(v).pii);

describe("bulk individual PII gate (#2324)", () => {
  test("nested store addresses are not individuals", () => {
    expect(
      bulk(
        many(30, (i) => ({
          name: `Shop ${i}`,
          store: { address: { street: `${i} Main St`, city: "LA" } },
        }))
      )
    ).toBe(false);
    expect(
      bulk(
        many(30, (i) => ({
          slug: `s${i}`,
          venue: { street: `${i} Main St`, phone: "+1 555 123 4567" },
        }))
      )
    ).toBe(false);
  });

  test("device UUID pairs are not phones", () => {
    const uuid = (i: number) =>
      `12345678-1234-4123-8123-${String(100000000000 + i)}`;
    expect(
      bulk(many(30, (i) => ({ desktop: uuid(i), mobile: uuid(i + 99) })))
    ).toBe(false);
    expect(scanJsonValue({ mobile: uuid(1) }).pii.distinctPhones).toBe(0);
  });

  test("real mobile numbers still count", () => {
    expect(
      bulk(
        many(30, (i) => ({
          name: `P ${i}`,
          mobile: `+1 555 010 ${String(1000 + i)}`,
        }))
      )
    ).toBe(true);
  });

  test("birth-date records are individuals", () => {
    expect(
      bulk(
        many(30, (i) => ({
          name: `P ${i}`,
          dob: "1990-01-01",
          phone: `555010${1000 + i}`,
        }))
      )
    ).toBe(true);
    expect(
      bulk(
        many(30, (i) => ({
          name: `P ${i}`,
          email: `p${i}@example.com`,
          birthday: "1990-01-01",
        }))
      )
    ).toBe(true);
  });

  test("summary is never empty", () => {
    const pii = scanJsonValue(
      many(30, (i) => ({ name: `P${i}`, email: `p${i}@example.com` }))
    ).pii;
    expect(piiSummary(pii).length).toBeGreaterThan(0);
    expect(
      piiSummary(
        scanJsonValue(many(30, (i) => ({ name: `P${i}`, role: "x" }))).pii
      )
    ).not.toBe("");
  });
});
