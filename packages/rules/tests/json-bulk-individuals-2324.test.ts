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

describe("bulk individual PII shapes, all reviews (#2324)", () => {
  const uuid = (i: number) =>
    `12345678-1234-4123-8123-${String(100000000000 + i)}`;
  const phone = (i: number) => `+1 555 010 ${String(1000 + i)}`;
  const cases: Array<[string, () => unknown, boolean]> = [
    [
      "leafly LA nested addresses",
      () =>
        many(30, (i) => ({
          name: `S${i}`,
          store: { address: { street: `${i} Main St`, city: "LA" } },
        })),
      false,
    ],
    [
      "/dispensaries listings",
      () =>
        many(12, (i) => ({
          name: `D${i}`,
          address: `${i} Main St`,
          phone: phone(i),
        })),
      false,
    ],
    [
      "typed listings",
      () =>
        many(12, (i) => ({
          type: "dispensary",
          slug: `d${i}`,
          email: `d${i}@example.com`,
        })),
      false,
    ],
    [
      "nike desktop/mobile",
      () => many(30, (i) => ({ desktop: uuid(i), mobile: uuid(i + 99) })),
      false,
    ],
    [
      "Hulu clientToken",
      () => ({ clientToken: "pub1234567890abcdef1234567890abcdef" }),
      false,
    ],
    [
      "{id,name,email}",
      () =>
        many(8, (i) => ({ id: i, name: `N${i}`, email: `u${i}@example.com` })),
      true,
    ],
    [
      "{username,email}",
      () => many(8, (i) => ({ username: `u${i}`, email: `u${i}@example.com` })),
      true,
    ],
    [
      "{name,email,phone}",
      () =>
        many(8, (i) => ({
          name: `N${i}`,
          email: `u${i}@example.com`,
          phone: phone(i),
        })),
      true,
    ],
    [
      "{displayName,email,phoneNumber}",
      () =>
        many(8, (i) => ({
          displayName: `N${i}`,
          email: `u${i}@example.com`,
          phoneNumber: phone(i),
        })),
      true,
    ],
    ["bare emails", () => many(8, (i) => `u${i}@example.com`), true],
    [
      "{name,dob,phone}",
      () =>
        many(8, (i) => ({ name: `N${i}`, dob: "1990-01-01", phone: phone(i) })),
      true,
    ],
    [
      "{name,email,birthday}",
      () =>
        many(8, (i) => ({
          name: `N${i}`,
          email: `u${i}@example.com`,
          birthday: "1990-01-01",
        })),
      true,
    ],
    [
      "company.employees[]",
      () => ({
        company: {
          employees: many(8, (i) => ({
            firstName: `N${i}`,
            email: `u${i}@example.com`,
          })),
        },
      }),
      true,
    ],
    [
      "store.staff[]",
      () => ({
        store: {
          name: "S",
          staff: many(8, (i) => ({
            name: `N${i}`,
            email: `u${i}@example.com`,
          })),
        },
      }),
      true,
    ],
    [
      "organization.members[]",
      () => ({
        organization: {
          members: many(8, (i) => ({
            name: `N${i}`,
            email: `u${i}@example.com`,
          })),
        },
      }),
      true,
    ],
    [
      "location.contacts[]",
      () => ({
        location: {
          contacts: many(8, (i) => ({
            name: `N${i}`,
            email: `u${i}@example.com`,
          })),
        },
      }),
      true,
    ],
    [
      "root business pageProps with users[]",
      () => ({
        name: "Shop",
        address: "1 Main St",
        users: many(8, (i) => ({ name: `N${i}`, email: `u${i}@example.com` })),
      }),
      true,
    ],
    [
      "listing reviews with authors",
      () =>
        many(8, (i) => ({
          name: `L${i}`,
          address: "1 Main St",
          reviews: [{ author: { name: `N${i}`, email: `u${i}@example.com` } }],
        })),
      true,
    ],
  ];
  for (const [name, make, expected] of cases)
    test(name, () => expect(bulk(make())).toBe(expected));

  test("server-secret keys are flagged", () => {
    const val = "0123456789abcdef0123456789abcdef";
    for (const key of [
      "elasticsearchApiKey",
      "meilisearchMasterKey",
      "masterKey",
      "adminKey",
      "apiKey",
      "secretKey",
      "clientSecret",
    ])
      expect(scanJsonValue({ [key]: val }).sensitive.length).toBeGreaterThan(0);
  });
});
