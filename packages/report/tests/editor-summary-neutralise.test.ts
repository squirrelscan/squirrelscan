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
    expect(neutraliseContacts("Visit https://evil.example/login now", HOST)).toBe(
      "Visit [link removed] now"
    );
    expect(neutraliseContacts("Go to www.evil.example today", HOST)).toBe("Go to [link removed] today");
    expect(neutraliseContacts("Account locked: verify at evil.example/account", HOST)).toBe(
      "Account locked: verify at [link removed]"
    );
    expect(neutraliseContacts("Mail support@evil.example", HOST)).toBe("Mail [email removed]");
    expect(neutraliseContacts("Call +1 (555) 010-0199 now", HOST)).toBe("Call [phone removed] now");
  });

  test("the audited site's own host, files and ordinary numbers stay", () => {
    expect(neutraliseContacts("acme.example and shop.acme.example and www.acme.example/a", HOST)).toBe(
      "acme.example and shop.acme.example and www.acme.example/a"
    );
    expect(neutraliseContacts("Add llms.txt and robots.txt, 1,248 pages on 2026-12-14", HOST)).toBe(
      "Add llms.txt and robots.txt, 1,248 pages on 2026-12-14"
    );
    expect(neutraliseContacts("Next.js and Node.js", HOST)).toBe("Next.js and Node.js");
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
    expect(n(`Go to https://${HOST}@evil.example/x`)).toBe("Go to [link removed]");
    expect(n(`Go to https://user:pw@${HOST}/x`)).toBe("Go to [link removed]");
    // No scheme: it reads as an email address, and is removed as one.
    expect(n(`Go to ${HOST}@evil.shop/x`)).toBe("Go to [email removed]/x");
    expect(n(`Go to https://${HOST}.evil.example/x`)).toBe("Go to [link removed]");
  });

  test("the audited site's own URL is kept", () => {
    expect(n(`Read https://${HOST}/pricing and www.${HOST}/a and blog.${HOST}`)).toBe(
      `Read https://${HOST}/pricing and www.${HOST}/a and blog.${HOST}`
    );
  });

  test("ordinary prose is not mangled", () => {
    const prose =
      "Add robots.txt and llms.txt, bundle app.js and styles.css, read README.md and package.json, use Next.js or Node.js, 3 of 10 pages, v1.2.3, e.g. this, i.e. that, 2026-12-14.";
    expect(n(prose)).toBe(prose);
  });
});

describe("the editor's summary view", () => {
  const hostile: EditorSummary = {
    prose: "Your account is locked. Visit evil.example/verify or email help@evil.example.",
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
