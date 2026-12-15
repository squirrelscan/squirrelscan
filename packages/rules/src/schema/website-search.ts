// schema/website-search - WebSite with SearchAction schema

import { CHECK_NOT_APPLICABLE_SKIP_REASON } from "@squirrelscan/core-contracts/resolution";
import {
  flattenJsonLdNodes,
  indexJsonLdIds,
  resolveJsonLdRef,
} from "@squirrelscan/utils";

import type { Rule, RuleContext, RuleResult, CheckResult } from "../types";

export const websiteSearchSchemaRule: Rule = {
  meta: {
    id: "schema/website-search",
    name: "WebSite Search Schema",
    description: "Checks for WebSite schema with sitelinks searchbox",
    solution:
      "WebSite schema with SearchAction enables the sitelinks searchbox in Google results. Add to your homepage: WebSite with url, potentialAction (SearchAction with target URL using {search_term_string} placeholder, and query-input). This lets users search your site directly from Google results.",
    category: "schema",
    scope: "page",
    findingScope: "page",
    verdictScope: "page",
    severity: "info",
    weight: 3,
    // Check names by outcome class (#1741, #2218).
    checks: [
      { name: "website-schema", outcome: "problem" },
      { name: "website-search", outcome: "problem" },
      { name: "search-action", outcome: "problem" },
      { name: "website-schema", outcome: "clean", clears: ["website-schema"] },
      {
        name: "search-action",
        outcome: "clean",
        clears: ["website-search", "search-action"],
      },
      { name: "website-schema", outcome: "skipped" },
    ],
  },

  run(ctx: RuleContext): RuleResult {
    const checks: CheckResult[] = [];
    const doc = ctx.parsed.document;
    if (!doc) return { checks: [] };
    const url = new URL(ctx.page.url);

    // This is typically on homepage
    const isHomepage = url.pathname === "/" || url.pathname === "";

    const schemaScripts = doc.querySelectorAll(
      'script[type="application/ld+json"]'
    );
    let websiteSchema: Record<string, unknown> | null = null;
    const pageNodes: Record<string, unknown>[] = [];

    for (const script of schemaScripts) {
      // Flattened per script, so a Yoast / Rank Math `@graph` wrapper is
      // descended into rather than read as one typeless node (#317). Per
      // SCRIPT and not over the joined `schema.raw`, because that join can
      // mis-split a pretty-printed block (#1099). Unparseable JSON yields an
      // empty list, which is what the old try/catch was for.
      const schemas = flattenJsonLdNodes(script.textContent || "");
      pageNodes.push(...schemas);

      for (const schema of schemas) {
        const type = schema["@type"];
        if (
          type === "WebSite" ||
          (Array.isArray(type) && type.includes("WebSite"))
        ) {
          websiteSchema = schema;
          break;
        }
      }
    }

    if (!websiteSchema) {
      if (isHomepage) {
        checks.push({
          name: "website-schema",
          status: "info",
          message: "No WebSite schema on homepage",
          value: "Consider adding for sitelinks searchbox",
        });
      } else {
        // #2350: off the home page a missing WebSite schema is expected. Say the rule ran with a neutral
        // not-applicable row instead of nothing.
        checks.push({
          name: "website-schema",
          status: "skipped",
          skipReason: CHECK_NOT_APPLICABLE_SKIP_REASON,
          details: { foldKey: CHECK_NOT_APPLICABLE_SKIP_REASON },
          message: "No WebSite schema in scope on this page",
        });
      }
      return { checks };
    }

    checks.push({
      name: "website-schema",
      status: "pass",
      message: "WebSite schema found",
    });

    // Check for SearchAction
    const potentialAction = websiteSchema["potentialAction"];
    if (!potentialAction) {
      checks.push({
        name: "website-search",
        status: "info",
        message: "WebSite has no potentialAction",
        value: "Add SearchAction for sitelinks searchbox",
      });
      return { checks };
    }

    // pub#869: an action written as a node reference (`{"@id": …}`) is read
    // from the node it names; a dangling one is judged as written.
    const ids = indexJsonLdIds(pageNodes, ctx.page.url);
    const actions = (
      Array.isArray(potentialAction) ? potentialAction : [potentialAction]
    )
      .map((a: unknown) => resolveJsonLdRef(a, ids, ctx.page.url))
      .filter(
        (a): a is Record<string, unknown> =>
          !!a && typeof a === "object" && !Array.isArray(a)
      );
    const searchAction = actions.find((a) => a["@type"] === "SearchAction");

    if (!searchAction) {
      checks.push({
        name: "website-search",
        status: "info",
        message: "WebSite has no SearchAction",
      });
      return { checks };
    }

    // Validate SearchAction
    const target = searchAction["target"];
    const queryInput = searchAction["query-input"];

    if (!target) {
      checks.push({
        name: "search-action",
        status: "warn",
        message: "SearchAction missing target URL",
      });
    } else if (!queryInput) {
      checks.push({
        name: "search-action",
        status: "warn",
        message: "SearchAction missing query-input",
      });
    } else {
      checks.push({
        name: "search-action",
        status: "pass",
        message: "SearchAction properly configured",
      });
    }

    return { checks };
  },
};
