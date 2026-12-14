// The report redesign (2026-12-11): one neat default design for the CLI/cloud report and the public preview.
// Tech badges are inline-SVG logos with proper names, the ranked issues carry a severity on the left and no rule
// chips, and `preview` withholds every fix prompt (a sign-up action instead).

import type { EditorSummary } from "@squirrelscan/core-contracts";

import { describe, expect, test } from "bun:test";

import type { AuditReport } from "../src/types";

import { summarySections } from "../src/editor-summary";
import {
  renderHtml,
  stripQualifier,
  techDisplayName,
} from "../src/output/html";

const SUMMARY: EditorSummary = {
  prose: "The site needs work.",
  bigTicket: [],
  verdict: "Fix the headers.",
  model: "openai/gpt-6-luna",
  generatedAt: "2026-12-11T00:00:00.000Z",
  priorities: [
    {
      title: "Tighten the security headers",
      why: "The CSP is weak.",
      action: "Raise the CSP.",
      effort: "quick-win",
      ruleIds: ["security/csp"],
      technologies: [
        "shopify",
        "google-tag-manager",
        "some-new-vendor",
        "clarity",
      ],
    },
  ],
};

function report(extra: Partial<AuditReport> = {}): AuditReport {
  return {
    baseUrl: "https://acme.example",
    timestamp: "2026-12-11T00:00:00.000Z",
    totalPages: 3,
    passed: 1,
    warnings: 1,
    failed: 1,
    ruleResults: {
      "security/csp": {
        meta: {
          name: "Content Security Policy",
          category: "security",
          severity: "warning",
          weight: 5,
          description: "CSP is weak.",
          solution: "Tighten it.",
        },
        checks: [
          {
            name: "csp-weak",
            status: "warn",
            message: "CSP allows unsafe-inline",
          },
        ],
      },
    } as unknown as AuditReport["ruleResults"],
    editorSummary: SUMMARY,
    ...extra,
  } as AuditReport;
}

describe("technology badges", () => {
  const html = renderHtml(report());

  test("a known vendor shows its logo as inline SVG and its proper name, with no remote image", () => {
    expect(html).toContain('data-tech-badge="shopify"');
    expect(html).toMatch(/data-tech-icon="shopify"[^>]*><path d="M15\.337/);
    expect(html).toContain("Google Tag Manager");
    expect(html).toContain("Microsoft Clarity");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("tech-icons");
  });

  test("a known logo is filled in its brand colour; the generic cube stays neutral", () => {
    expect(html).toMatch(
      /<svg[^>]*fill="#[0-9A-F]{6}"[^>]*data-tech-icon="shopify"/
    );
    expect(html).toMatch(
      /<svg[^>]*fill="currentColor"[^>]*data-tech-icon="some-new-vendor"/
    );
  });

  test("a detector qualifier is not part of the badge name", () => {
    expect(stripQualifier("Shopify Payments (enabled in shop config)")).toBe(
      "Shopify Payments"
    );
    expect(stripQualifier("Foo (a) (b)")).toBe("Foo");
    expect(stripQualifier("Plain")).toBe("Plain");
    expect(
      techDisplayName(
        "shopify-payments",
        "Shopify Payments (enabled in shop config)"
      )
    ).toBe("Shopify Payments");
  });

  test("an unknown vendor gets the generic icon and a readable name", () => {
    expect(html).toContain('data-tech-icon="some-new-vendor"');
    expect(html).toContain("Some New Vendor");
    expect(techDisplayName("some-new-vendor")).toBe("Some New Vendor");
    expect(techDisplayName("clarity")).toBe("Microsoft Clarity");
    expect(techDisplayName("shopify", "Shopify Plus")).toBe("Shopify Plus");
  });

  test("the badges sit after the issue's text, not beside its title", () => {
    const title = html.indexOf("Tighten the security headers");
    const badges = html.indexOf('data-tech-badge="shopify"');
    const action = html.indexOf("Raise the CSP.");
    expect(title).toBeGreaterThan(-1);
    expect(badges).toBeGreaterThan(action);
  });
});

describe("the ranked issues list", () => {
  // The preview carries no copy-prompt blocks (which name the rule ids), so any rule id left is a chip.
  const html = renderHtml(report(), { preview: true });

  test("has no rule chips", () => {
    const issues = html.slice(
      html.indexOf('id="issues"'),
      html.indexOf('id="findings"')
    );
    expect(issues).not.toContain("security/csp");
    expect(issues).not.toContain('href="#rule-security/csp"');
  });

  test("shows the severity of the worst rule it covers, left of the title, apart from the tags", () => {
    const issues = html.slice(
      html.indexOf('id="issues"'),
      html.indexOf('id="findings"')
    );
    const sev = issues.indexOf("data-issue-severity");
    expect(sev).toBeGreaterThan(-1);
    expect(sev).toBeLessThan(issues.indexOf("Tighten the security headers"));
    expect(issues.slice(sev, sev + 400)).toMatch(/>warning</i);
  });
});

describe("an issue whose rules flagged nothing", () => {
  test("shows a neutral Info severity", () => {
    const r = report({
      editorSummary: {
        ...SUMMARY,
        priorities: [
          {
            ...SUMMARY.priorities![0]!,
            ruleIds: ["links/not-run"],
            technologies: [],
          },
        ],
      },
    });
    const html = renderHtml(r, { preview: true });
    expect(html).toMatch(/data-issue-severity[^>]*>Info</);
  });
});

describe("issues and findings are counted apart", () => {
  const html = renderHtml(report({ baseUrl: "https://www.acme.example/" }), {
    preview: true,
  });
  test("main carries the audited host, the number of issues listed and the number of findings flagged", () => {
    expect(html).toContain('data-report-host="www.acme.example"');
    expect(html).toContain('data-issue-count="1"');
    expect(html).toContain('data-finding-count="1"');
  });
  test("the headers say issues and findings, not rules", () => {
    expect(html).toContain("1 issue");
    expect(html).toContain("1 finding, ranked by severity then impact");
    expect(html).not.toContain("rule flagged");
  });
});

describe("an issue's category chips", () => {
  test("are the display categories of its rules by name, never the parent group", () => {
    const html = renderHtml(report(), { preview: true });
    const chips = [
      ...html.matchAll(/data-category="([a-z0-9-]+)"[^>]*>([^<]+)</g),
    ];
    expect(chips.length).toBeGreaterThan(0);
    for (const [, id, name] of chips) {
      expect(name).not.toBe("SEO");
      expect(name).not.toBe("Agent Experience");
      expect(id).not.toBe("core");
    }
  });
});

describe("the effort chip", () => {
  const html = renderHtml(report(), { preview: true });
  test("reads as effort: its own labels, neutral styling, a tooltip", () => {
    expect(html).toContain("Quick win");
    expect(html).not.toMatch(/>(Moderate|Significant)</);
    const at = html.indexOf('data-effort="quick-win"');
    const chip = html.slice(
      html.lastIndexOf("<span", at),
      html.indexOf("</span>", at)
    );
    expect(chip).toContain('title="Estimated effort to fix"');
    expect(chip).toContain("bg-muted");
    expect(chip).not.toMatch(/oklch\(0\.\d+_0\.1[0-9]/);
  });
  test("the three labels", () => {
    for (const [effort, label] of [
      ["moderate", "Medium effort"],
      ["significant", "Big fix"],
    ] as const) {
      const r = report({
        editorSummary: {
          ...SUMMARY,
          priorities: [{ ...SUMMARY.priorities![0]!, effort }],
        },
      });
      expect(renderHtml(r, { preview: true })).toContain(label);
    }
  });
});

describe("the default design", () => {
  const html = renderHtml(report());
  test("no pixel grid, no nav, no sticky header, no notes, no agent explainer", () => {
    expect(html).not.toContain("pixel-grid");
    expect(html).not.toContain("animate-drift");
    expect(html).not.toContain("<nav");
    expect(html).not.toContain("sticky");
    expect(html).not.toContain('role="note"');
    expect(html).not.toContain("data-agent-signals");
  });
  test("the summary has no auto-generated line", () => {
    expect(html).toContain("Summary");
    expect(html).not.toContain("Auto-generated from this audit");
    expect(html).not.toContain("Informational, not scored");
  });
});

describe("preview mode withholds the fix prompts", () => {
  const full = renderHtml(report());
  const preview = renderHtml(report(), { preview: true });

  test("the full report keeps the real copy buttons and the prompt data", () => {
    expect(full).toContain("Copy fix prompt");
    expect(full).toContain("Copy fix plan");
    expect(full).toContain('id="fix-prompts"');
    expect(full).not.toContain("data-sq-signin");
  });

  test("the preview asks to sign up instead and carries no prompt text at all", () => {
    expect(preview).toContain("data-sq-signin");
    expect(preview).toContain("Sign up to copy the fix");
    expect(preview).not.toContain("Copy fix prompt");
    expect(preview).not.toContain("Copy fix plan");
    expect(preview).not.toContain('id="fix-prompts"');
    // Text only the fix prompts carry (the shared head and an issue's prompt body).
    const head = /"head":"([^"]{20,60})/.exec(full)?.[1];
    expect(head).toBeTruthy();
    expect(preview).not.toContain(head!);
    // The triage itself (action and reasons) is still shown.
    expect(preview).toContain("Raise the CSP.");
  });
});

describe("the summary as rows", () => {
  const cats = [
    { name: "Agent Experience", score: 37 },
    { name: "Accessibility", score: 36 },
  ];
  const paragraphs = [
    "Overview sentence one. Two.",
    "Accessibility, 36: Fix Content Security Policy first.",
    "Agent experience (AX), 37: publish llms.txt.",
    "Partial audit again. The page limit again.",
  ];

  test("summarySections tells overview, category rows and footnote apart, by the report's own category names", () => {
    const s = summarySections(paragraphs, cats);
    expect(s.overview).toEqual(["Overview sentence one. Two."]);
    expect(s.categories.map((c) => [c.name, c.score])).toEqual([
      ["Accessibility", 36],
      ["Agent experience (AX)", 37],
    ]);
    expect(s.footnote).toEqual(["Partial audit again. The page limit again."]);
  });

  test("a paragraph that only looks like a category (unknown name) is not a row; old prose has no rows", () => {
    expect(
      summarySections(["Overview.", "Banana, 50: text"], cats).categories
    ).toEqual([]);
    expect(summarySections(["One.", "Two."], cats).categories).toEqual([]);
    expect(
      summarySections(["Agent experience (AX) (37): fallback line."], cats)
        .categories[0]?.score
    ).toBe(37);
  });

  const withRows = report({
    healthScore: {
      overall: 40,
      groups: [],
      categories: [
        {
          category: "ax",
          name: "Agent Experience",
          score: 37,
          failed: 0,
          warnings: 1,
        },
        {
          category: "security",
          name: "Security",
          score: 46,
          failed: 0,
          warnings: 1,
        },
      ],
    } as never,
    scanScope: { capped: true, origin: "cloud", pagesCrawled: 10 } as never,
    totalPages: 10,
    editorSummary: {
      ...SUMMARY,
      prose:
        "Overview here.\n\nThis audit reached its page limit, footnote two.",
      categories: [
        {
          id: "ax",
          text: "Publish llms.txt and fix Content Security Policy notes.",
          ruleIds: [],
        },
        {
          id: "security",
          text: "Tighten Content Security Policy.",
          ruleIds: ["security/csp"],
        },
      ],
    },
  });

  test("the page shows every scored category worst first as a ring row, the model's text with rule links, one footnote", () => {
    const html = renderHtml(withRows, { preview: true });
    const sum = html.slice(
      html.indexOf('id="summary"'),
      html.indexOf('id="issues"')
    );
    // Structured category texts win; the prose is the overview only.
    expect(sum.match(/data-summary-category="/g)).toHaveLength(2);
    // Only the flagged category gets a full row; the clean one is a compact chip under it.
    expect(sum.indexOf("data-clean-categories")).toBeGreaterThan(
      sum.indexOf('data-summary-category="security"')
    );
    expect(sum).toContain("Also checked, no issues:");
    expect(sum).toContain("37");
    expect(sum).toContain('href="#rule-security/csp"');
    expect(sum).not.toContain("Footnote two");
    expect(sum.match(/data-summary-footnote/g)).toHaveLength(1);
    expect(sum).toContain("Partial audit: 10 of");
    expect(sum).not.toContain("md:grid-cols-2");
  });

  test("the top group cards and the adjustment line are gone; the overall score circle and stats stay", () => {
    const html = renderHtml(withRows, { preview: true });
    expect(html).not.toContain("data-group-score");
    expect(html).not.toContain("data-score-adjustment");
    expect(html).toContain("Scanned");
  });

  test("a category with nothing flagged goes into the compact line; one with no model text gets a line from its flagged rules", () => {
    const html = renderHtml(withRows, { preview: true });
    const sec = html.slice(html.indexOf('data-summary-category="security"'));
    expect(sec).toContain("Content Security Policy");
    const clean = report({
      healthScore: {
        overall: 90,
        groups: [],
        categories: [
          {
            category: "legal",
            name: "Legal Compliance",
            score: 100,
            passed: 5,
            warnings: 0,
            failed: 0,
            total: 5,
          },
        ],
      } as never,
      editorSummary: { ...SUMMARY, categories: [] },
    });
    expect(renderHtml(clean, { preview: true })).toContain(
      "Also checked, no issues:"
    );
  });
});

describe("the top of the report: verdict, top issues and wins, summary, category rows", () => {
  const cats = [
    {
      category: "ax",
      name: "Agent Experience",
      score: 37,
      passed: 4,
      warnings: 6,
      failed: 0,
      total: 10,
    },
    {
      category: "security",
      name: "Security",
      score: 92,
      passed: 30,
      warnings: 2,
      failed: 0,
      total: 32,
    },
  ];
  const base = {
    healthScore: { overall: 60, groups: [], categories: cats } as never,
    ruleResults: {
      "security/csp": {
        meta: {
          name: "Content Security Policy",
          category: "security",
          severity: "warning",
          weight: 5,
          description: "d",
          solution: "s",
        },
        checks: [
          { name: "csp", status: "warn", message: "CSP allows unsafe-inline" },
        ],
      },
      "security/hsts": {
        meta: {
          name: "HSTS",
          category: "security",
          severity: "error",
          weight: 5,
          description: "d",
          solution: "s",
        },
        checks: [{ name: "hsts", status: "pass", message: "ok" }],
      },
    } as never,
  };

  test("with an editor summary: the verdict, then top issues (linked to their cards) and wins, then the summary, rows, issues", () => {
    const html = renderHtml(
      report({
        ...base,
        editorSummary: {
          ...SUMMARY,
          wins: [{ title: "HSTS is on", why: "Browsers use HTTPS only." }],
        },
      }),
      { preview: true }
    );
    const at = (needle: string) => html.indexOf(needle);
    expect(at("data-verdict")).toBeGreaterThan(at("Scanned"));
    expect(at('data-top-list="issues"')).toBeGreaterThan(at("data-verdict"));
    expect(at('id="summary"')).toBeGreaterThan(at('data-top-list="wins"'));
    expect(at("data-category-rows")).toBeGreaterThan(at('id="summary"'));
    expect(at('id="issues"')).toBeGreaterThan(at("data-category-rows"));
    expect(html).toContain('href="#issue-p0"');
    expect(html).toContain('id="issue-p0"');
    expect(html).toContain("Top issues");
    expect(html).toContain("Top wins");
    // The model's wording wins over the derived one.
    expect(html).toContain("Browsers use HTTPS only.");
  });

  test("without an editor summary: top issues are the highest-impact flagged rules, wins come from the data, rows are deterministic", () => {
    const html = renderHtml(report({ ...base, editorSummary: undefined }));
    expect(html).not.toContain("data-verdict");
    expect(html).toContain('href="#rule-security/csp"');
    expect(html).toContain("HSTS is on");
    expect(html).toContain("Security scores 92");
    expect(html).toContain("is the weakest area (37)");
    expect(html).toContain("data-summary-category");
    // Offline stays offline: nothing remote.
    expect(html).not.toContain("<img");
  });
});
