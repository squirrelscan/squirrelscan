/**
 * The editor's summary is model output written from crawled text. It shows no link, address or phone number
 * of its own, so a hostile page cannot make it speak a phishing line under our brand.
 */
import type { EditorSummary } from "@squirrelscan/core-contracts";

import { describe, expect, test } from "bun:test";

import type { AuditReport } from "../src/types";

import { editorSummaryView, neutraliseContacts } from "../src/editor-summary";
import { renderHtml } from "../src/output/html";
import { renderMarkdown } from "../src/output/markdown";

const HOST = "acme.example";

describe("neutraliseContacts", () => {
  test("a URL, a bare host, an email and a phone number are replaced", () => {
    expect(
      neutraliseContacts("Visit https://evil.example/login now", HOST)
    ).toBe("Visit [link removed] now");
    expect(neutraliseContacts("Go to www.evil.example today", HOST)).toBe(
      "Go to [link removed] today"
    );
    expect(
      neutraliseContacts("Account locked: verify at evil.example/account", HOST)
    ).toBe("Account locked: verify at [link removed]");
    expect(neutraliseContacts("Mail support@evil.example", HOST)).toBe(
      "Mail [email removed]"
    );
    expect(neutraliseContacts("Call +1 (555) 010-0199 now", HOST)).toBe(
      "Call [phone removed] now"
    );
  });

  test("the audited site's own host, files and ordinary numbers stay", () => {
    expect(
      neutraliseContacts(
        "acme.example and shop.acme.example and www.acme.example/a",
        HOST
      )
    ).toBe("acme.example and shop.acme.example and www.acme.example/a");
    expect(
      neutraliseContacts(
        "Add llms.txt and robots.txt, 1,248 pages on 2026-12-14",
        HOST
      )
    ).toBe("Add llms.txt and robots.txt, 1,248 pages on 2026-12-14");
    expect(neutraliseContacts("Next.js and Node.js", HOST)).toBe(
      "Next.js and Node.js"
    );
  });
});

describe("neutraliseContacts: bypasses", () => {
  const n = (t: string) => neutraliseContacts(t, HOST);

  test("a host by shape, any TLD: evil.shop, evil.ru, punycode", () => {
    expect(n("Visit evil.shop now")).toBe("Visit [link removed] now");
    expect(n("Open evil.ru/login")).toBe("Open [link removed]");
    expect(n("Go to xn--80ak6aa92e.xn--p1ai")).toBe("Go to [link removed]");
    expect(n("see Sub.Evil.Club/path?x=1")).toBe("see [link removed]");
  });

  test("a host written with Unicode full stops", () => {
    expect(n("Visit evil\u3002shop today")).toBe("Visit [link removed] today");
    expect(n("Visit evil\uff0eexample\uff61com")).toBe("Visit [link removed]");
  });

  test("an IPv4 literal and a bracketed IPv6", () => {
    expect(n("Browse http://203.0.113.9/login")).toBe("Browse [link removed]");
    expect(n("Browse 203.0.113.9:8080/x")).toBe("Browse [link removed]");
    expect(n("Open [2001:db8::1]:8443/a")).toBe("Open [link removed]");
  });

  test("userinfo cannot borrow the audited host", () => {
    expect(n(`Go to https://${HOST}@evil.example/x`)).toBe(
      "Go to [link removed]"
    );
    expect(n(`Go to https://user:pw@${HOST}/x`)).toBe("Go to [link removed]");
    // No scheme: it reads as an email address, and is removed as one.
    expect(n(`Go to ${HOST}@evil.shop/x`)).toBe("Go to [email removed]/x");
    expect(n(`Go to https://${HOST}.evil.example/x`)).toBe(
      "Go to [link removed]"
    );
  });

  test("the audited site's own URL is kept", () => {
    expect(
      n(`Read https://${HOST}/pricing and www.${HOST}/a and blog.${HOST}`)
    ).toBe(`Read https://${HOST}/pricing and www.${HOST}/a and blog.${HOST}`);
  });

  test("ordinary prose is not mangled", () => {
    const prose =
      "Add robots.txt and llms.txt, bundle app.js and styles.css, read README.md and package.json, use Next.js or Node.js, 3 of 10 pages, v1.2.3, e.g. this, i.e. that, 2026-12-14.";
    expect(n(prose)).toBe(prose);
  });
});

describe("neutraliseContacts: more bypasses", () => {
  const n = (t: string) => neutraliseContacts(t, HOST);

  test("a host in another script, a mixed-script lookalike and fullwidth letters", () => {
    expect(n("Visit \u0435vil.com now")).toBe("Visit [link removed] now"); // Cyrillic "е"
    expect(n("Visit \u043f\u0440\u0438\u043c\u0435\u0440.\u0440\u0444")).toBe(
      "Visit [link removed]"
    );
    expect(n("Visit \uff45\uff56\uff49\uff4c.\uff43\uff4f\uff4d")).toBe(
      "Visit [link removed]"
    ); // fullwidth
    expect(n("Visit b\u00fccher.example/shop")).toBe("Visit [link removed]");
    // a lookalike of the audited host is not the audited host
    expect(n("Visit \u0430cme.example/a")).toBe("Visit [link removed]");
  });

  test("a real ccTLD is not a file extension: evil.md, evil.py, evil.sh", () => {
    for (const host of [
      "evil.md",
      "evil.py",
      "evil.sh",
      "evil.rs",
      "evil.log",
      "evil.zip",
    ]) {
      expect(n(`Visit ${host} now`)).toBe("Visit [link removed] now");
    }
  });

  test("an own-host link keeps its origin and path, not a query, a fragment or a host in the path", () => {
    expect(n(`See https://${HOST}/redirect?to=evil.example now`)).toBe(
      `See https://${HOST}/redirect now`
    );
    expect(n(`See https://${HOST}/page#evil.shop now`)).toBe(
      `See https://${HOST}/page now`
    );
    expect(n(`See https://${HOST}/go/evil.shop now`)).toBe(
      `See https://${HOST}/go/[link removed] now`
    );
    expect(n(`See ${HOST}/go/a@evil.shop`)).toBe(
      `See ${HOST}/go/[email removed]`
    );
  });

  test("file names, framework names and a clean own-host URL are unchanged", () => {
    const prose = `Add robots.txt, llms.txt, llms-full.txt and sitemap.xml; edit README.md and package.json; use Next.js; read https://${HOST}/docs/getting-started and www.${HOST}/pricing/plans.`;
    expect(n(prose)).toBe(prose);
  });
});

describe("neutraliseContacts: invisible characters", () => {
  const n = (t: string) => neutraliseContacts(t, HOST);

  test("a zero-width space, a soft hyphen, a BOM or a joiner cannot split a host", () => {
    expect(n("Visit evil\u200b.com now")).toBe("Visit [link removed] now");
    expect(n("Visit ev\u00adil.com now")).toBe("Visit [link removed] now");
    expect(n("Visit evil.\ufeffcom now")).toBe("Visit [link removed] now");
    expect(n("Visit e\u200dvil.shop/x")).toBe("Visit [link removed]");
    expect(n("Visit evil.c\u2060om")).toBe("Visit [link removed]");
  });

  test("a combining mark does not hide a host", () => {
    expect(n("Visit eva\u0308il.com now")).toBe("Visit [link removed] now");
    expect(n("Visit evil.co\u0301m now")).toBe("Visit [link removed] now");
    expect(n("Visit ev\u0301il\u0323.shop")).toBe("Visit [link removed]");
  });

  test("an invisible character inside the audited host does not make it foreign, or hide a smuggled one", () => {
    expect(n(`See https://${HOST}/a`)).toBe(`See https://${HOST}/a`);
    expect(n(`See https://${HOST}/go/evil\u200b.shop`)).toBe(
      `See https://${HOST}/go/[link removed]`
    );
  });

  test("ordinary prose with a zero-width space is only cleaned", () => {
    expect(n("Add robots\u200b.txt and use Next\u200b.js")).toBe(
      "Add robots.txt and use Next.js"
    );
  });
});

describe("neutraliseContacts: boundaries", () => {
  const n = (t: string) => neutraliseContacts(t, HOST);
  test("a host next to punctuation, an underscore or a stray combining mark is still caught", () => {
    expect(n("_evil.com")).toBe("_[link removed]");
    expect(n("evil.com_")).toBe("[link removed]_");
    expect(n("(evil.com)")).toBe("([link removed])");
    expect(n('"evil.com"')).toBe('"[link removed]"');
    expect(n("\u0301evil.com")).toBe("\u0301[link removed]");
    expect(n("evil.com\u0301 now")).toBe("[link removed] now");
  });
});

// One row per trap met so far. A regex change that regresses any of them fails here, by name.
describe("neutraliseContacts: table of tricky inputs", () => {
  const own = HOST;
  const rows: Array<[name: string, input: string, expected: string]> = [
    ["TLD: shop", "Visit evil.shop", "Visit [link removed]"],
    [
      "TLD: ccTLD that looks like a file (md)",
      "Visit evil.md",
      "Visit [link removed]",
    ],
    [
      "TLD: ccTLD that looks like a file (py)",
      "Visit evil.py/x",
      "Visit [link removed]",
    ],
    ["punycode", "Visit xn--80ak6aa92e.com", "Visit [link removed]"],
    [
      "Unicode host",
      "Visit \u043f\u0440\u0438\u043c\u0435\u0440.\u0440\u0444",
      "Visit [link removed]",
    ],
    ["Cyrillic lookalike", "Visit \u0435vil.com", "Visit [link removed]"],
    [
      "fullwidth letters",
      "Visit \uff45\uff56\uff49\uff4c.\uff43\uff4f\uff4d",
      "Visit [link removed]",
    ],
    ["ideographic full stop", "Visit evil\u3002com", "Visit [link removed]"],
    [
      "userinfo borrowing the own host",
      `Go https://${own}@evil.example/x`,
      "Go [link removed]",
    ],
    [
      "own host as a subdomain of evil",
      `Go https://${own}.evil.example/x`,
      "Go [link removed]",
    ],
    [
      "path smuggling: host in path",
      `Go https://${own}/go/evil.shop`,
      `Go https://${own}/go/[link removed]`,
    ],
    [
      "path smuggling: query dropped",
      `Go https://${own}/r?to=evil.shop`,
      `Go https://${own}/r`,
    ],
    ["zero-width space", "Visit evil\u200b.com", "Visit [link removed]"],
    ["soft hyphen", "Visit ev\u00adil.com", "Visit [link removed]"],
    ["combining mark", "Visit eva\u0308il.com", "Visit [link removed]"],
    ["underscore neighbour", "_evil.com_", "_[link removed]_"],
    ["IPv4", "Open http://203.0.113.9/x", "Open [link removed]"],
    ["email", "Mail a@evil.shop", "Mail [email removed]"],
    ["phone", "Call +44 20 7946 0958", "Call [phone removed]"],
    [
      "safe: file names",
      "Add robots.txt, llms.txt and sitemap.xml",
      "Add robots.txt, llms.txt and sitemap.xml",
    ],
    [
      "safe: framework and readme",
      "Use Next.js; read README.md",
      "Use Next.js; read README.md",
    ],
    [
      "safe: version, abbreviations, date",
      "v1.2.3, e.g. this, i.e. that, on 2026-12-14",
      "v1.2.3, e.g. this, i.e. that, on 2026-12-14",
    ],
    [
      "safe: own URL with a clean path",
      `See https://${own}/docs/start`,
      `See https://${own}/docs/start`,
    ],
    [
      "safe: counts",
      "1,248 of 7,052 pages (17.7%)",
      "1,248 of 7,052 pages (17.7%)",
    ],
  ];
  for (const [name, input, expected] of rows) {
    test(name, () => {
      expect(neutraliseContacts(input, own)).toBe(expected);
    });
  }
});

describe("the editor's summary view", () => {
  const hostile: EditorSummary = {
    prose:
      "Your account is locked. Visit evil.example/verify or email help@evil.example.",
    verdict: "Call 0800 123 4567 at https://evil.example",
    bigTicket: ["Open www.evil.example"],
    model: "m",
    generatedAt: "2026-12-14T00:00:00.000Z",
    priorities: [
      {
        title: "Visit evil.example",
        why: "see https://evil.example/a",
        action: "write to a@evil.example",
        effort: "quick-win",
        ruleIds: [],
        technologies: [],
      },
    ],
    wins: [{ title: "Go to evil.example", why: "call +44 20 7946 0958" }],
    categories: [{ id: "a11y", text: "Fix at evil.example/x", ruleIds: [] }],
  };
  const report = {
    baseUrl: `https://${HOST}/`,
    timestamp: "2026-12-14T00:00:00.000Z",
    totalPages: 3,
    passed: 1,
    warnings: 0,
    failed: 0,
    ruleResults: {},
    editorSummary: hostile,
  } as unknown as AuditReport;

  test("every text field of the view is neutralised", () => {
    const view = editorSummaryView(hostile, report)!;
    const all = JSON.stringify(view);
    expect(all).not.toContain("evil.example");
    expect(all).not.toContain("0800");
    expect(all).not.toContain("7946");
    expect(view.verdict).toContain("[phone removed]");
  });

  test("the html and markdown reports carry none of it", () => {
    for (const out of [renderHtml(report), renderMarkdown(report)]) {
      expect(out).not.toContain("evil.example");
      expect(out).not.toContain("help@");
    }
  });
});
