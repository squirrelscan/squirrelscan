// Rule categories v2: the DISPLAY taxonomy shown in reports, CLI, docs and scores.
//
// Rule ids never change. Each rule maps to exactly ONE display category through
// RULE_DISPLAY_CATEGORY (single source of truth, keyed by rule id). A rule's
// `meta.category` stays the LEGACY category: it is what old payloads, plugins
// and old CLIs carry, so every reader resolves the display category by rule id
// (`displayCategoryOf`) and never trusts a stored `category` for display.
//
// Dependency-free on purpose: packages/rules and packages/report both re-export
// from here, so the two can never drift.

/** Display category ids, in display order. */
export const DISPLAY_CATEGORY_IDS = [
  "a11y",
  "security",
  "perf",
  "ax",
  "onpage",
  "crawl",
  "schema",
  "links",
  "content",
  "trust",
  "media",
  "mobile",
  "reliability",
  "commerce",
  "domain-trust",
] as const;

export type DisplayCategory = (typeof DISPLAY_CATEGORY_IDS)[number];

/** Score group a category badges under (the four group scores stay in the data). */
export type DisplayGroup = "seo" | "performance" | "security" | "ai";

export interface DisplayCategoryInfo {
  code: DisplayCategory;
  name: string;
  description: string;
  /** Display order, ascending. */
  order: number;
  /**
   * Importance, 0-100 (higher first): how issue lists sort categories that tie on severity. Not the
   * display order: a security finding outranks an accessibility one in a fix list.
   */
  priority: number;
  /** Default group for the category header badge. A rule's own group wins (see `groupOverrideOf`). */
  group: DisplayGroup;
  /**
   * The category is scored only on these site types (Stage-0 site classifier).
   * On any other site it is "Not applicable": unscored, and excluded from the overall score.
   */
  appliesWhen?: { siteTypes: readonly string[] };
  /** Shown to the reader on a Not applicable row. */
  notApplicableReason?: string;
}

export const DISPLAY_CATEGORIES: Record<DisplayCategory, DisplayCategoryInfo> =
  {
    a11y: {
      code: "a11y",
      name: "Accessibility",
      description:
        "WCAG: ARIA, form labels, contrast, headings, landmarks, focus, captions",
      order: 1,
      priority: 60,
      group: "seo",
    },
    security: {
      code: "security",
      name: "Security",
      description:
        "HTTPS, headers, exposed files, leaked secrets, third-party scripts and trackers, outdated software",
      order: 2,
      priority: 90,
      group: "security",
    },
    perf: {
      code: "perf",
      name: "Performance",
      description:
        "Page speed, Core Web Vitals hints, payload size and caching",
      order: 3,
      priority: 70,
      group: "performance",
    },
    ax: {
      code: "ax",
      name: "Agent experience (AX)",
      description:
        "How ready a site is for AI agents to read, discover and operate on it",
      order: 4,
      priority: 20,
      group: "ai",
    },
    onpage: {
      code: "onpage",
      name: "On-page SEO",
      description:
        "Titles, meta tags, canonicals, URLs, social tags and local SEO",
      order: 5,
      priority: 95,
      group: "seo",
    },
    crawl: {
      code: "crawl",
      name: "Crawling and indexing",
      description:
        "Robots, sitemaps, indexability, redirects, language and region targeting",
      order: 6,
      priority: 100,
      group: "seo",
    },
    schema: {
      code: "schema",
      name: "Structured data",
      description: "JSON-LD validity, entities and rich-result eligibility",
      order: 7,
      priority: 75,
      group: "seo",
    },
    links: {
      code: "links",
      name: "Links",
      description: "Internal and external link health, anchors, depth, orphans",
      order: 8,
      priority: 85,
      group: "seo",
    },
    content: {
      code: "content",
      name: "Content",
      description:
        "Text quality, structure, freshness, duplication and placeholder leakage",
      order: 9,
      priority: 80,
      group: "seo",
    },
    trust: {
      code: "trust",
      name: "Trust",
      description:
        "Authorship, about and contact pages, policies and disclosures",
      order: 10,
      priority: 45,
      group: "seo",
    },
    media: {
      code: "media",
      name: "Images and media",
      description: "Image optimization, alt text and video markup",
      order: 11,
      priority: 70,
      group: "seo",
    },
    mobile: {
      code: "mobile",
      name: "Mobile",
      description: "Viewport, tap targets, input zoom and interstitials",
      order: 12,
      priority: 60,
      group: "seo",
    },
    reliability: {
      code: "reliability",
      name: "Reliability",
      description:
        "Does it work: script errors, broken resources and forms, compromise signals, content that breaks under blockers",
      order: 13,
      priority: 92,
      group: "performance",
    },
    commerce: {
      code: "commerce",
      name: "Commerce",
      description:
        "Can shoppers and shopping agents buy: product data, offers and commerce readiness",
      order: 14,
      priority: 74,
      group: "seo",
      appliesWhen: { siteTypes: ["ecommerce", "marketplace"] },
      notApplicableReason:
        "Commerce is scored for ecommerce and marketplace sites",
    },
    "domain-trust": {
      code: "domain-trust",
      name: "Domain and email trust",
      description:
        "SPF, DMARC, DKIM, MX, CAA, DNSSEC, TLS certificate expiry and HSTS preload",
      order: 15,
      priority: 89,
      group: "security",
    },
  };

/** Display categories in display order. */
export function displayCategoriesInOrder(): DisplayCategoryInfo[] {
  return DISPLAY_CATEGORY_IDS.map((id) => DISPLAY_CATEGORIES[id]);
}

/**
 * Rule id to display category: every rule exactly once. Includes the private
 * cloud `third-party/*` pack. Grouped by category for review; inverted below.
 */
const RULES_BY_DISPLAY_CATEGORY: Record<DisplayCategory, readonly string[]> = {
  a11y: [
    "a11y/accesskeys",
    "a11y/aria-allowed-attr",
    "a11y/aria-command-name",
    "a11y/aria-deprecated-role",
    "a11y/aria-dialog-name",
    "a11y/aria-hidden-body",
    "a11y/aria-hidden-focus",
    "a11y/aria-input-field-name",
    "a11y/aria-labels",
    "a11y/aria-meter-name",
    "a11y/aria-progressbar-name",
    "a11y/aria-required-attr",
    "a11y/aria-required-children",
    "a11y/aria-required-parent",
    "a11y/aria-roles",
    "a11y/aria-text",
    "a11y/aria-toggle-field-name",
    "a11y/aria-tooltip-name",
    "a11y/aria-treeitem-name",
    "a11y/aria-valid-attr",
    "a11y/aria-valid-attr-value",
    "a11y/autocomplete-tokens",
    "a11y/button-name",
    "a11y/color-contrast",
    "a11y/definition-list",
    "a11y/dlitem",
    "a11y/duplicate-id-active",
    "a11y/duplicate-id-aria",
    "a11y/empty-heading",
    "a11y/focus-visible",
    "a11y/form-field-multiple-labels",
    "a11y/form-labels",
    "a11y/frame-title",
    "a11y/heading-order",
    "a11y/html-lang-valid",
    "a11y/html-xml-lang-mismatch",
    "a11y/identical-links-same-purpose",
    "a11y/image-redundant-alt",
    "a11y/input-image-alt",
    "a11y/input-types",
    "a11y/label-content-name-mismatch",
    "a11y/landmark-one-main",
    "a11y/landmark-regions",
    "a11y/link-in-text-block",
    "a11y/link-text",
    "a11y/list-structure",
    "a11y/listitem",
    "a11y/meta-refresh",
    "a11y/object-alt",
    "a11y/paste-inputs",
    "a11y/reduced-motion",
    "a11y/rendered-layout",
    "a11y/select-name",
    "a11y/skip-link",
    "a11y/svg-img-alt",
    "a11y/tabindex",
    "a11y/table-duplicate-name",
    "a11y/table-headers",
    "a11y/td-headers-attr",
    "a11y/th-has-data-cells",
    "a11y/touch-targets",
    "a11y/valid-lang",
    "a11y/video-captions",
    "a11y/zoom-disabled",
  ],
  security: [
    "security/debug-endpoints",
    "security/directory-listing",
    "security/exposed-backups",
    "security/firebase-open-rules",
    "security/html-comment-exposure",
    "security/http-methods",
    "security/info-disclosure",
    "security/next-data-exposure",
    "security/query-error-fuzz",
    "security/sequential-resource-ids",
    "security/serialized-account-data",
    "security/sitemap-sensitive-urls",
    "security/unpaginated-api",
    "security/url-sensitive-params",
    "security/wordpress-exposure",
    "perf/js-libraries",
    "security/auth-endpoint-disclosure",
    "security/card-fields-third-party",
    "security/client-side-authz",
    "security/cookie-flags",
    "security/csp",
    "security/csp-blocks-own-resources",
    "security/csp-violations",
    "security/exposed-actuator",
    "security/exposed-files",
    "security/graphql-get-mutations",
    "security/graphql-introspection",
    "security/hsts",
    "security/http-to-https",
    "security/https",
    "security/json-sensitive-fields",
    "security/leaked-secrets",
    "security/mixed-content",
    "security/new-tab",
    "security/open-redirect",
    "security/permissions-policy",
    "security/referrer-policy",
    "security/security-txt",
    "security/sri",
    "security/supabase-rls",
    "security/third-party-cookies",
    "security/token-storage",
    "security/unauthenticated-api",
    "security/version-disclosure",
    "security/x-content-type",
    "security/x-frame-options",
    "third-party/compromised-script",
    "third-party/low-trust-script",
    "third-party/missing-sri-versioned",
    "third-party/proxied-script",
    "third-party/rum-in-production",
    "third-party/script-on-sensitive-page",
    "third-party/session-replay-on-sensitive-page",
    "third-party/tag-manager-on-sensitive-page",
    "third-party/unattributed-origin",
    "third-party/unidentified-tracker",
    "third-party/vendor-count",
  ],
  perf: [
    "perf/animated-content",
    "perf/asset-compression",
    "perf/bad-caching",
    "perf/browser-required",
    "perf/cache-headers",
    "perf/carousel-hidden-eager",
    "perf/cls-hints",
    "perf/compression",
    "perf/content-in-js-bundle",
    "perf/critical-request-chains",
    "perf/css-file-size",
    "perf/dom-size",
    "perf/duplicate-js",
    "perf/font-delivery",
    "perf/font-loading",
    "perf/framework-data-payload",
    "perf/http2",
    "perf/inp-hints",
    "perf/js-file-size",
    "perf/js-redirects",
    "perf/lazy-above-fold",
    "perf/lcp-fetchpriority",
    "perf/lcp-hints",
    "perf/legacy-js",
    "perf/long-tasks",
    "perf/preconnect",
    "perf/render-blocking",
    "perf/source-maps",
    "perf/total-byte-weight",
    "perf/ttfb",
    "perf/unminified-css",
    "perf/unminified-js",
    "perf/unused-javascript",
  ],
  ax: [
    "ai/ai-content",
    "ai/llm-parsability",
    "ai/page-type-match",
    "ai/site-metadata",
    "ax/agent-blocking",
    "ax/agent-tasks",
    "ax/agents-md",
    "ax/ai-crawlers",
    "ax/answer-blocks",
    "ax/api-discovery",
    "ax/archive-indexing",
    "ax/content-signals",
    "ax/content-without-js",
    "ax/llms-txt",
    "ax/markdown-response",
    "ax/noai-signals",
    "ax/pay-per-crawl",
    "ax/rsl-license",
    "ax/token-weight",
    "ax/webmcp",
    "ax/well-known-agent",
  ],
  onpage: [
    "core/canonical",
    "core/canonical-form-drift",
    "core/canonical-header",
    "core/charset",
    "core/doctype",
    "core/favicon",
    "core/h1",
    "core/meta-description",
    "core/meta-title",
    "core/nosnippet",
    "core/og-tags",
    "core/robots-meta",
    "core/title-unique",
    "core/twitter-cards",
    "local/geo-meta",
    "local/nap-consistency",
    "local/service-area",
    "social/asset-divergence",
    "social/og-image-size",
    "social/og-url-match",
    "social/share-buttons",
    "social/social-profiles",
    "url/hyphens",
    "url/length",
    "url/lowercase",
    "url/parameters",
    "url/session-ids",
    "url/slug-convention",
    "url/slug-keywords",
    "url/special-chars",
    "url/stop-words",
    "url/trailing-slash",
  ],
  crawl: [
    "crawl/all-noindex-pages",
    "crawl/canonical-chain",
    "crawl/conflicting-index-signals",
    "crawl/custom-404",
    "crawl/home-page-unreachable",
    "crawl/html-size",
    "crawl/indexability",
    "crawl/indexability-conflicts",
    "crawl/indexable-search-results",
    "crawl/noindex-in-sitemap",
    "crawl/pagination",
    "crawl/pdf-size",
    "crawl/redirect-chain",
    "crawl/rendered-signal-mismatch",
    "crawl/robots-meta-conflict",
    "crawl/robots-txt",
    "crawl/schema-noindex-conflict",
    "crawl/server-errors",
    "crawl/single-page-site",
    "crawl/sitemap-4xx",
    "crawl/sitemap-coverage",
    "crawl/sitemap-domain",
    "crawl/sitemap-exists",
    "crawl/sitemap-lastmod-churn",
    "crawl/sitemap-lastmod-drift",
    "crawl/sitemap-valid",
    "crawl/soft-404",
    "i18n/hreflang",
    "i18n/hreflang-targets",
    "i18n/lang-attribute",
    "i18n/locale-mixing",
  ],
  schema: [
    "schema/article",
    "schema/breadcrumb",
    "schema/coverage-outlier",
    "schema/entity-authors",
    "schema/entity-conflicts",
    "schema/entity-dangling",
    "schema/entity-id-format",
    "schema/entity-identity",
    "schema/entity-local-business-per-page",
    "schema/entity-organization-missing",
    "schema/entity-orphan",
    "schema/entity-publisher-mismatch",
    "schema/entity-sameas-missing",
    "schema/entity-split-identity",
    "schema/entity-type-drift",
    "schema/entity-website-missing",
    "schema/expected-type",
    "schema/faq",
    "schema/json-ld-valid",
    "schema/local-business",
    "schema/organization",
    "schema/rating-scope",
    "schema/review",
    "schema/video",
    "schema/website-search",
  ],
  links: [
    "links/anchor-mismatch",
    "links/anchor-target-conflict",
    "links/anchor-text",
    "links/broken-anchors",
    "links/broken-external-links",
    "links/broken-links",
    "links/click-depth",
    "links/dead-end-pages",
    "links/dead-links",
    "links/external-links",
    "links/generic-anchor-density",
    "links/https-downgrade",
    "links/internal-links",
    "links/invalid-links",
    "links/nav-set-divergence",
    "links/no-contextual-inbound",
    "links/nofollow-internal",
    "links/orphan-pages",
    "links/redirect-chains",
    "links/tel-mailto",
    "links/weak-internal-links",
  ],
  content: [
    "content/article-links",
    "content/author-info",
    "content/broken-html",
    "content/color-sprawl",
    "content/common-misspellings",
    "content/conversion-path",
    "content/cross-page-contradictions",
    "content/date-agreement",
    "content/dev-leakage",
    "content/duplicate-content",
    "content/duplicate-description",
    "content/duplicate-title",
    "content/font-consistency",
    "content/freshness",
    "content/h1-title-alignment",
    "content/heading-hierarchy",
    "content/hidden-text",
    "content/keyword-stuffing",
    "content/meta-in-body",
    "content/mime-type",
    "content/mojibake",
    "content/near-duplicate",
    "content/placeholder-contact",
    "content/placeholder-media",
    "content/placeholder-text",
    "content/quality",
    "content/reading-level",
    "content/stale-copyright",
    "content/stale-dated-copy",
    "content/terminology-consistency",
    "content/thin-vs-site-norm",
    "content/title-pattern-outlier",
    "content/truncation-artifacts",
    "content/typography",
    "content/unrendered-markup",
    "content/voice-consistency",
    "content/word-count",
    "gaps/content",
    "gaps/keywords",
  ],
  trust: [
    "eeat/about-page",
    "eeat/affiliate-disclosure",
    "eeat/author-byline",
    "eeat/author-expertise",
    "eeat/authority-signals",
    "eeat/byline-consistency",
    "eeat/citations",
    "eeat/contact-page",
    "eeat/content-dates",
    "eeat/disclaimers",
    "eeat/editorial-policy",
    "eeat/physical-address",
    "eeat/privacy-policy",
    "eeat/terms-of-service",
    "eeat/trust-signals",
    "eeat/ymyl-detection",
    "legal/cookie-consent",
    "legal/privacy-policy",
    "legal/subprocessor-disclosure",
    "legal/terms-of-service",
  ],
  media: [
    "images/alt-text",
    "images/aspect-mismatch",
    "images/broken-images",
    "images/dimensions",
    "images/figure-figcaption",
    "images/filename-quality",
    "images/hotlinked",
    "images/image-file-size",
    "images/lazy-loading",
    "images/modern-format",
    "images/offscreen-lazy",
    "images/optimized",
    "images/picture-element",
    "images/responsive-size",
    "images/sitemap-missing",
    "images/srcset",
    "images/svg-inline",
    "video/video-accessible",
    "video/video-schema",
    "video/video-thumbnail",
  ],
  mobile: [
    "mobile/font-size",
    "mobile/horizontal-scroll",
    "mobile/input-zoom",
    "mobile/interstitials",
    "mobile/tap-targets",
    "mobile/viewport",
    "mobile/viewport-zoom",
    "mobile/web-app-manifest",
  ],
  reliability: [
    "security/get-state-change",
    "adblock/blocked-links",
    "adblock/element-hiding",
    "adblock/privacy-blocked",
    "analytics/consent-mode",
    "analytics/duplicate-tags",
    "analytics/gtm-present",
    "integrity/brand-impersonation",
    "integrity/chrome-outlier",
    "integrity/cloaking",
    "integrity/fake-auth-overlay",
    "integrity/kit-signature",
    "integrity/known-malicious-url",
    "integrity/obfuscated-script",
    "integrity/orphan-page",
    "integrity/seo-doorway",
    "integrity/template-discontinuity",
    "reliability/broken-forms",
    "reliability/broken-resources",
    "reliability/js-errors",
    "security/form-captcha",
    "security/form-https",
    "security/password-form-get",
  ],
  commerce: ["ax/commerce-readiness", "schema/product"],
  "domain-trust": [
    "domain-trust/caa",
    "domain-trust/dkim",
    "domain-trust/dmarc",
    "domain-trust/dnssec",
    "domain-trust/hsts-preload",
    "domain-trust/mx",
    "domain-trust/spf",
    "security/tls-certificate",
  ],
};

export const RULE_DISPLAY_CATEGORY: ReadonlyMap<string, DisplayCategory> =
  new Map(
    (
      Object.entries(RULES_BY_DISPLAY_CATEGORY) as [
        DisplayCategory,
        readonly string[],
      ][]
    ).flatMap(([category, ids]) => ids.map((id) => [id, category] as const))
  );

/**
 * Legacy `meta.category` (and old category names) to the display category a rule
 * of that category gets when its id is not in the map: plugin rules, retired
 * rules in old reports, rules added before the map is updated.
 */
const LEGACY_TO_DISPLAY: ReadonlyMap<string, DisplayCategory> = new Map([
  ["a11y", "a11y"],
  ["security", "security"],
  ["perf", "perf"],
  ["ax", "ax"],
  ["ai", "ax"],
  ["core", "onpage"],
  ["url", "onpage"],
  ["social", "onpage"],
  ["local", "onpage"],
  ["crawl", "crawl"],
  ["i18n", "crawl"],
  ["schema", "schema"],
  ["links", "links"],
  ["content", "content"],
  ["gaps", "content"],
  ["eeat", "trust"],
  ["legal", "trust"],
  ["images", "media"],
  ["video", "media"],
  ["mobile", "mobile"],
  ["integrity", "reliability"],
  ["reliability", "reliability"],
  ["blocking", "reliability"],
  ["adblock", "reliability"],
  ["analytics", "reliability"],
  ["domain-trust", "domain-trust"],
]);

/** Display category codes added by v2 (no legacy meaning). */
const NEW_DISPLAY_ONLY = new Set([
  "onpage",
  "trust",
  "media",
  "commerce",
  "domain-trust",
]);

/**
 * The display category of a rule, by rule id, or undefined when nothing knows it: not the map, not
 * its legacy category, not its id prefix.
 */
export function knownDisplayCategoryOf(
  ruleId: string,
  legacyCategory?: string
): DisplayCategory | undefined {
  const mapped = RULE_DISPLAY_CATEGORY.get(ruleId);
  if (mapped) return mapped;
  if (legacyCategory) {
    const viaLegacy = LEGACY_TO_DISPLAY.get(legacyCategory);
    if (viaLegacy) return viaLegacy;
  }
  const slash = ruleId.indexOf("/");
  const prefix = slash === -1 ? "" : ruleId.slice(0, slash);
  return LEGACY_TO_DISPLAY.get(prefix);
}

/**
 * The display category of a rule. Resolved by rule id; a rule the map does not know falls back on
 * its legacy category, then its id prefix, then `content` (scoring needs a bucket; reports show
 * such a rule under "Other" via `knownDisplayCategoryOf`).
 */
export function displayCategoryOf(
  ruleId: string,
  legacyCategory?: string
): DisplayCategory {
  return knownDisplayCategoryOf(ruleId, legacyCategory) ?? "content";
}

/**
 * Docs page slugs that differ from the rule's name: two rules share a name across old categories
 * (`eeat/privacy-policy` and `legal/privacy-policy` are both Trust), so the second one is prefixed.
 */
const DOC_SLUG_OVERRIDES: ReadonlyMap<string, string> = new Map([
  ["legal/privacy-policy", "legal-privacy-policy"],
  ["legal/terms-of-service", "legal-terms-of-service"],
]);

/**
 * A rule's docs page, under `https://docs.squirrelscan.com/rules/`: `<display category>/<slug>`. The
 * rule id never changes; the page lives in its category. Cloud third-party rules keep their own path.
 * The old `<id>` path redirects here (docs/scripts/redirects.ts).
 */
export function ruleDocsPath(ruleId: string): string {
  if (ruleId.startsWith("third-party/")) return ruleId;
  const name = ruleId.slice(ruleId.indexOf("/") + 1);
  return `${displayCategoryOf(ruleId)}/${DOC_SLUG_OVERRIDES.get(ruleId) ?? name}`;
}

export function isDisplayCategory(code: string): code is DisplayCategory {
  return Object.hasOwn(DISPLAY_CATEGORIES, code);
}

/**
 * Score-group override for rules whose group differs from their legacy
 * category's group. Everything else keeps the legacy group, so the four group
 * scores and every LLM input stay unchanged by the taxonomy change.
 */
const GROUP_OVERRIDE: ReadonlyMap<string, DisplayGroup> = new Map([
  ["perf/js-libraries", "security"], // outdated software
]);

export function groupOverrideOf(ruleId: string): DisplayGroup | undefined {
  return GROUP_OVERRIDE.get(ruleId);
}

/**
 * Is a rule a member of the category a user typed (CLI `--category`, config,
 * API filter)? New names match the display category. Names that exist only in
 * the old taxonomy (`core`, `eeat`, `legal`, `adblock`, `ai`, ...) match the
 * rule's LEGACY category exactly, so old flags and saved filters keep returning
 * the rules they always did. Names in both taxonomies take the new meaning.
 */
export function ruleMatchesCategoryFilter(
  code: string,
  ruleId: string,
  legacyCategory?: string
): boolean {
  if (isDisplayCategory(code)) {
    return displayCategoryOf(ruleId, legacyCategory) === code;
  }
  const legacy =
    legacyCategory ?? ruleId.slice(0, Math.max(0, ruleId.indexOf("/")));
  const canonical = LEGACY_ALIAS.get(code) ?? code;
  const canonicalLegacy = LEGACY_ALIAS.get(legacy) ?? legacy;
  return canonical === canonicalLegacy;
}

const LEGACY_ALIAS: ReadonlyMap<string, string> = new Map([
  ["adblock", "blocking"],
  ["ai", "ax"],
]);

/**
 * Every code a user may type as a category: the 15 display ids plus the
 * old-only names kept as accepted aliases.
 */
export const LEGACY_ONLY_CATEGORY_CODES: readonly string[] = [
  "core",
  "url",
  "social",
  "local",
  "i18n",
  "images",
  "video",
  "eeat",
  "legal",
  "analytics",
  "integrity",
  "adblock",
  "blocking",
  "ai",
  "gaps",
];

export const ACCEPTED_CATEGORY_CODES: readonly string[] = [
  ...DISPLAY_CATEGORY_IDS,
  ...LEGACY_ONLY_CATEGORY_CODES.filter((c) => !NEW_DISPLAY_ONLY.has(c)),
];

/** The display category an old-only name now lives in (for hints and docs redirects). */
export function legacyNameToDisplay(code: string): DisplayCategory | undefined {
  if (isDisplayCategory(code)) return code;
  return LEGACY_TO_DISPLAY.get(LEGACY_ALIAS.get(code) ?? code);
}

/**
 * Does the site profile alone make a display category apply? Same contract as rule applicability
 * (packages/rules/src/applicability.ts): this function never makes a category not applicable
 * without a usable profile, so it answers `applies: true` for no profile or a low-confidence one.
 * Scoring does not stop there: `categoryVerdict` (audit-engine `scoring.ts`) falls back to the
 * deterministic commerce signals (ecommerce platform, Product data, cart URLs) in that case, and
 * marks a gated category Not applicable when it finds none. Call that, not this, to decide what a
 * score includes.
 */
export function displayCategoryApplies(
  code: DisplayCategory,
  meta: { siteType: string; confidence: "low" | "medium" | "high" } | undefined
): { applies: true } | { applies: false; reason: string } {
  const gate = DISPLAY_CATEGORIES[code].appliesWhen;
  if (!gate || !meta) return { applies: true };
  if (meta.confidence === "low") return { applies: true };
  if (gate.siteTypes.includes(meta.siteType)) return { applies: true };
  return {
    applies: false,
    reason:
      DISPLAY_CATEGORIES[code].notApplicableReason ??
      `${DISPLAY_CATEGORIES[code].name} does not apply to this site`,
  };
}

/** Technology ids of ecommerce platforms and shopping-cart add-ons (tech-detect fingerprint ids). */
export const ECOMMERCE_TECH_IDS: ReadonlySet<string> = new Set([
  "shopify",
  "woocommerce",
  "bigcommerce",
  "magento",
  "prestashop",
  "opencart",
  "shopware",
  "salesforce-commerce-cloud",
  "snipcart",
  "ecwid",
]);

const CART_PATH = /(?:^|\/)(?:cart|basket|checkout)(?:\/|$)/i;

/** Whether a URL is a cart, basket or checkout page (a path segment, not a substring). */
export function isCommerceUrl(url: string): boolean {
  try {
    return CART_PATH.test(new URL(url, "https://example.invalid").pathname);
  } catch {
    return false;
  }
}

/** What the engine can see of a site when no site profile classified it. */
export interface CommerceSignalInput {
  /** Technologies the scan detected: an ecommerce platform is a strong signal. */
  technologies?: Iterable<{ id: string }>;
  /** Crawled page URLs: a cart, basket or checkout path is a strong signal. */
  urls?: Iterable<string>;
  /** Product structured data was found on at least one page. */
  productData?: boolean;
}

/**
 * The deterministic stand-in for the site profile, used only when there is none (or only a
 * low-confidence one): a detected ecommerce platform, Product data, or cart and checkout URLs.
 * A usable profile always wins over this.
 */
export function hasCommerceSignals(
  input: CommerceSignalInput | undefined
): boolean {
  if (!input) return false;
  if (input.productData) return true;
  for (const t of input.technologies ?? [])
    if (ECOMMERCE_TECH_IDS.has(t.id)) return true;
  for (const u of input.urls ?? []) if (isCommerceUrl(u)) return true;
  return false;
}
