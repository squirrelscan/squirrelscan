import { describe, expect, test } from "bun:test";

import {
  DISPLAY_CATEGORIES,
  DISPLAY_CATEGORY_IDS,
  RULE_DISPLAY_CATEGORY,
  displayCategoryOf,
  ruleMatchesCategoryFilter,
} from "../src/categories";
import { loadKnownRules } from "../src/loader";

describe("rule display categories (v2)", () => {
  const rules = loadKnownRules();

  test("every loaded rule maps to exactly one display category, explicitly", () => {
    // `domain-trust/*` rules resolve by their prefix, so a new rule file there needs no map edit.
    const missing = [...rules.keys()].filter(
      (id) => !RULE_DISPLAY_CATEGORY.has(id) && !id.startsWith("domain-trust/")
    );
    expect(missing).toEqual([]);
    for (const id of rules.keys())
      if (id.startsWith("domain-trust/"))
        expect(displayCategoryOf(id, "domain-trust")).toBe("domain-trust");
  });

  test("the map holds no retired or misspelt rule ids", () => {
    const known = new Set(rules.keys());
    // Cloud rules of the private third-party pack are not in the public loader.
    const stale = [...RULE_DISPLAY_CATEGORY.keys()].filter(
      (id) => !known.has(id) && !id.startsWith("third-party/")
    );
    expect(stale).toEqual([]);
  });

  test("every category id has info and a unique order", () => {
    const orders = DISPLAY_CATEGORY_IDS.map(
      (id) => DISPLAY_CATEGORIES[id].order
    );
    expect(new Set(orders).size).toBe(orders.length);
    expect([...orders].sort((a, b) => a - b)).toEqual(orders);
  });

  test("commerce is gated on site type; domain-trust is not", () => {
    expect(DISPLAY_CATEGORIES.commerce.appliesWhen?.siteTypes).toEqual([
      "ecommerce",
      "marketplace",
    ]);
    expect(DISPLAY_CATEGORIES["domain-trust"].appliesWhen).toBeUndefined();
  });

  test("decided moves", () => {
    const at = (id: string) => displayCategoryOf(id);
    expect(at("security/tls-certificate")).toBe("domain-trust");
    expect(at("security/form-https")).toBe("reliability");
    expect(at("security/form-captcha")).toBe("reliability");
    expect(at("security/password-form-get")).toBe("reliability");
    expect(at("perf/js-libraries")).toBe("security");
    expect(at("links/broken-links")).toBe("links");
    expect(at("schema/product")).toBe("commerce");
    expect(at("schema/review")).toBe("schema");
    expect(at("schema/rating-scope")).toBe("schema");
    expect(at("ax/commerce-readiness")).toBe("commerce");
    expect(at("third-party/vendor-count")).toBe("security");
    expect(at("adblock/blocked-links")).toBe("reliability");
    expect(at("legal/privacy-policy")).toBe("trust");
    expect(at("analytics/gtm-present")).toBe("reliability");
  });

  test("an unknown rule falls back on its legacy category, then its prefix", () => {
    expect(displayCategoryOf("plugin/x", "eeat")).toBe("trust");
    expect(displayCategoryOf("core/future-rule")).toBe("onpage");
    expect(displayCategoryOf("zzz/none")).toBe("content");
  });

  test("old category names keep matching their legacy rules", () => {
    expect(
      ruleMatchesCategoryFilter("legal", "legal/privacy-policy", "legal")
    ).toBe(true);
    expect(ruleMatchesCategoryFilter("legal", "eeat/about-page", "eeat")).toBe(
      false
    );
    expect(ruleMatchesCategoryFilter("core", "core/h1", "core")).toBe(true);
    expect(
      ruleMatchesCategoryFilter("trust", "legal/privacy-policy", "legal")
    ).toBe(true);
    expect(ruleMatchesCategoryFilter("onpage", "url/length", "url")).toBe(true);
    expect(
      ruleMatchesCategoryFilter("adblock", "adblock/blocked-links", "blocking")
    ).toBe(true);
  });
});
