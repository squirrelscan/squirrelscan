// eeat/physical-address - Physical address visibility

import type { Rule, RuleContext, RuleResult, CheckResult } from "../types";

import { sitePageViews } from "../shared/site-page-view";

export const physicalAddressRule: Rule = {
  meta: {
    id: "eeat/physical-address",
    name: "Physical Address",
    description: "Checks for visible physical address information",
    solution:
      "A physical address builds trust and is essential for local businesses. Include in: footer, contact page, about page. Use PostalAddress schema markup. For local SEO, ensure NAP (Name, Address, Phone) consistency across the site and external listings. Virtual businesses can use registered office addresses.",
    category: "eeat",
    scope: "site",
    findingScope: "page",
    severity: "info",
    weight: 3,
    // Check names by outcome class (#1741, #2218).
    checks: [
      { name: "physical-address", outcome: "problem" },
      {
        name: "physical-address",
        outcome: "clean",
        clears: ["physical-address"],
      },
      { name: "physical-address", outcome: "skipped" },
    ],
    // A visible physical address is a trust signal for real-world local
    // businesses; an online-only SaaS / blog has no storefront to surface. Gate to
    // local businesses. Offline / no-metadata runs as today.
    appliesWhen: { requiresLocalBusiness: true },
  },

  run(ctx: RuleContext): RuleResult {
    const checks: CheckResult[] = [];
    const pages = sitePageViews(ctx);

    if (!pages || pages.length === 0) {
      checks.push({
        name: "physical-address",
        status: "skipped",
        message: "No pages available for analysis",
      });
      return { checks };
    }

    // Check for address schema
    let hasAddressSchema = false;
    let hasLocalBusinessSchema = false;

    for (const page of pages) {
      if (page.schemaTypes.includes("PostalAddress")) {
        hasAddressSchema = true;
      }
      if (
        page.schemaTypes.some((t) =>
          ["LocalBusiness", "Organization", "Restaurant", "Store"].includes(t)
        )
      ) {
        hasLocalBusinessSchema = true;
      }
    }

    if (hasAddressSchema || hasLocalBusinessSchema) {
      checks.push({
        name: "physical-address",
        status: "pass",
        message: "Address schema markup found",
        value: hasLocalBusinessSchema
          ? "LocalBusiness/Organization"
          : "PostalAddress",
      });
    } else {
      checks.push({
        name: "physical-address",
        status: "info",
        message: "No address schema markup detected",
        value: "Add PostalAddress schema if applicable",
      });
    }

    return { checks };
  },
};
