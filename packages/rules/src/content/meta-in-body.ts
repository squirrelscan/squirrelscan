// content/meta-in-body - Detects meta tags incorrectly placed in body

import { clampItemString } from "@squirrelscan/core-contracts/clamp";

import type { CheckResult, Rule, RuleContext, RuleResult } from "../types";

export const metaInBodyRule: Rule = {
  meta: {
    id: "content/meta-in-body",
    name: "Meta Tags in Body",
    description: "Detects meta tags incorrectly placed in document body",
    solution:
      "Move all meta tags from <body> to <head>. Meta tags in the body are ignored by browsers and search engines. Common offenders: meta description, viewport, robots, and Open Graph tags. This is often caused by incorrect HTML structure or dynamic rendering issues.",
    category: "content",
    scope: "page",
    findingScope: "page",
    verdictScope: "page",
    severity: "error",
    weight: 8,
    // Check names by outcome class (#1741, #2346).
    checks: [
      { name: "meta-in-body", outcome: "problem" },
      { name: "meta-in-body", outcome: "clean", clears: ["meta-in-body"] },
    ],
  },

  run(ctx: RuleContext): RuleResult {
    const { document } = ctx.parsed;
    const checks: CheckResult[] = [];
    if (!document) return { checks: [] };

    // Microdata `<meta itemprop>` is valid flow content in the body. Only an
    // itemprop meta without name/http-equiv/charset is exempt: the HTML spec
    // forbids combining itemprop with those. RDFa `<meta property>` stays flagged.
    const bodyMetas = Array.from(document.querySelectorAll("body meta")).filter(
      (meta) =>
        !(
          meta.hasAttribute("itemprop") &&
          !meta.hasAttribute("name") &&
          !meta.hasAttribute("http-equiv") &&
          !meta.hasAttribute("charset")
        )
    );

    if (bodyMetas.length === 0) {
      checks.push({
        name: "meta-in-body",
        status: "pass",
        message: "All meta tags correctly placed in <head>",
      });
      return { checks };
    }

    // Collect meta tag details
    const metaItems: {
      id: string;
      label: string;
      meta: Record<string, unknown>;
    }[] = [];
    for (const meta of bodyMetas) {
      const name =
        meta.getAttribute("name") || meta.getAttribute("property") || "unknown";
      const content = meta.getAttribute("content") || "";
      const truncated =
        content.length > 50 ? `${clampItemString(content, 50)}...` : content;
      metaItems.push({
        id: name,
        label: `${name}="${truncated}"`,
        meta: { content: truncated },
      });
    }

    checks.push({
      name: "meta-in-body",
      status: "fail",
      message: `Found ${bodyMetas.length} meta tag(s) in <body>`,
      items: metaItems,
      expected: "All meta tags in <head>",
    });

    return { checks };
  },
};
