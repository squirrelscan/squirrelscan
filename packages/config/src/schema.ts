// Config schema — Zod schemas, types, and defaults for squirrelscan configuration.
// Shared across CLI, cloud runner, and any other consumer.
// TOML loading and file discovery are NOT here — those are CLI adapters.

import {
  AUDIT_LEVELS,
  parseAuditLevel,
} from "@squirrelscan/core-contracts/audit-levels";
import { SERVICE_LIMITS } from "@squirrelscan/core-contracts/limits";
import { APPROVABLE_PROBE_PATHS } from "@squirrelscan/core-contracts/storage";
import {
  isValidHeaderHost,
  isValidHeaderName,
  isValidHeaderValue,
} from "@squirrelscan/utils/headers";
import { z } from "zod";

import { parseByteSize } from "./byte-size";
import { IgnoreListSchema } from "./ignore";
import { PROBE_LEVELS, parseProbeBudget } from "./probe";

// ============================================
// SUB-SCHEMAS
// ============================================

// The audit levels, under the name the config key has always used. One
// definition: @squirrelscan/core-contracts/audit-levels.
export const COVERAGE_MODES = AUDIT_LEVELS;
export type CoverageMode = (typeof COVERAGE_MODES)[number];

// Authoritative crawl-concurrency defaults (the CLI + cloud runner both derive
// from this schema). Named so the loopback fast path (#1068) can tell "user
// left the default" from "user picked a value" — zod erases that provenance.
// packages/crawler DEFAULT_CRAWLER_CONFIG mirrors these; keep in sync.
export const DEFAULT_CRAWLER_CONCURRENCY = 5;
export const DEFAULT_CRAWLER_PER_HOST_CONCURRENCY = 5;
export const DEFAULT_CRAWLER_PER_HOST_DELAY_MS = 50;
// Cap on how long a crawl will wait out a rate-limiting host (#1829). Five
// minutes: long enough to ride out a Shopify storefront's throttle window,
// short enough that a host which never relents cannot hold an audit open.
export const DEFAULT_CRAWLER_MAX_BACKOFF_MS = 300_000;

export const CrawlerConfigSchema = z.object({
  max_pages: z.number().default(100),
  // Optional crawl-depth ceiling (#318); unset = unlimited (preserves default behavior).
  max_depth: z.number().int().min(1).optional(),
  // The audit level (quick, surface, full). Unset (optional, not defaulted) so
  // the CLI can distinguish "user picked a level" from "use the auth-aware
  // default": any signed-in account defaults to `surface`, anonymous to
  // `quick`. Resolved in the audit/crawl commands; a config file value here is
  // an explicit choice. `fast` is the old name for `quick` and still reads as
  // quick; anything else fails validation with the list of levels.
  coverage: z
    .preprocess(
      (value) =>
        typeof value === "string" ? (parseAuditLevel(value) ?? value) : value,
      z.enum(COVERAGE_MODES)
    )
    .optional(),
  delay_ms: z.number().default(100),
  timeout_ms: z.number().default(30000),
  user_agent: z.string().default(""),
  // The product token robots.txt groups are matched against (RFC 9309) when
  // `respect_robots` is on, apart from the user agent the requests send (by
  // default a browser one, whose own token is `Mozilla`). Empty: the user
  // agent's token. squirrelscan/repo#3271.
  robots_user_agent: z.string().default("SquirrelScan"),
  // Custom HTTP request headers attached to EVERY crawl request (pages, assets,
  // robots.txt, sitemap). Use for authorized-crawler schemes (Shopify/Cloudflare
  // Web Bot Auth) that require signed headers. Values are treated as secrets —
  // redacted in logs/output. TOML: `[crawler] headers = { "Name" = "Value" }`.
  // Reject control chars in names/values — replayed onto outbound requests (#532).
  headers: z
    .record(
      z
        .string()
        .max(255)
        .refine(isValidHeaderName, { message: "Invalid header name" }),
      z.string().max(8192).refine(isValidHeaderValue, {
        message: "Header value contains control characters (CR/LF/NUL)",
      })
    )
    .refine((h) => Object.keys(h).length <= 50, {
      message: "Too many custom headers (max 50)",
    })
    .default({}),
  // Hosts, besides the audited origin, that get the custom headers on page and
  // asset requests (a signed CDN, Cloudflare Access on assets.example.com).
  // Without it only the audited origin does; a subdomain is not trusted by
  // default (#732). A host matches on any port, over https only; write it with
  // an explicit `http://` prefix to allow plain http too. A port, path or
  // trailing slash is ignored; a wildcard, userinfo, empty label or trailing dot
  // is refused (#959).
  // TOML: `[crawler] header_hosts = ["assets.example.com"]`.
  header_hosts: z
    .array(
      z.string().min(1).max(255).refine(isValidHeaderHost, {
        message:
          "header_hosts entries are host names, optionally with an http:// or https:// prefix: no wildcard, userinfo, empty label or trailing dot",
      })
    )
    .max(50)
    .default([]),
  // Send `Cache-Control: no-cache` on page fetches so a CDN revalidates after a deploy (#2032).
  // TOML: `[crawler] no_cache = true`. Off by default.
  no_cache: z.boolean().default(false),
  follow_redirects: z.boolean().default(true),
  concurrency: z.number().default(DEFAULT_CRAWLER_CONCURRENCY),
  // Single-host bump (#265): per-host caps gate throughput; robots crawl-delay
  // overrides this only when respect_robots is true (#790), capped at 2s.
  per_host_concurrency: z
    .number()
    .default(DEFAULT_CRAWLER_PER_HOST_CONCURRENCY),
  per_host_delay_ms: z.number().default(DEFAULT_CRAWLER_PER_HOST_DELAY_MS),
  // Rate-limit backoff ceiling (#1829). Bounds BOTH a single wait and the
  // cumulative wait for one URL/host, so an origin that answers 429 forever
  // costs at most this much before the crawl records its remaining URLs as
  // rate-limited and moves on. Positive integer: 0 would disable backoff
  // entirely and re-create the cascade this setting exists to stop.
  max_backoff_ms: z
    .number()
    .int({ message: "max_backoff_ms must be a whole number of milliseconds" })
    .positive({ message: "max_backoff_ms must be greater than 0" })
    .default(DEFAULT_CRAWLER_MAX_BACKOFF_MS),
  include: z.array(z.string()).default([]),
  exclude: z.array(z.string()).default([]),
  allow_query_params: z.array(z.string()).default([]),
  drop_query_prefixes: z.array(z.string()).default(["utm_", "gclid", "fbclid"]),
  // Enforce robots.txt Disallow + Crawl-delay (capped at 2s). robots.txt is
  // always fetched regardless (sitemap discovery, crawl/robots-txt rule).
  // Default false (#790): audits are site-owner initiated, so directives
  // aimed at uninvited crawlers don't apply unless explicitly opted in.
  respect_robots: z.boolean().default(false),
  // Pre-crawl discovery probes (#409): llms.txt, markdown negotiation, the
  // well-known sweep (/.well-known/*, /openapi.json, /swagger.json, AGENTS.md,
  // …), the homepage as GPTBot/Claude-User, and RSL. true sends none of them,
  // for hosts whose firewall bans a client that asks for /swagger.json.
  // robots.txt, sitemaps and the seed page still run. Optional, and unset means
  // probes on: a config without the key (every cloud run) behaves exactly as
  // before, and code that builds a Config by hand does not have to learn it.
  disable_discovery_probes: z.boolean().optional(),
  // Per-path allowlist over the path-shaped discovery probes (#1655), on top of rule selection:
  // only a listed path is requested (`/llms.txt` and `/llms-full.txt` each count as their own), a
  // path left out reports "not checked (path not approved)", and a redirect from a listed path may
  // not change the path. Unset: every selected probe goes out. `--discovery-probe-path` replaces it
  // for one run. The markdown, agent-access and RSL probes are not path-shaped and are not gated.
  // TOML: `[crawler] discovery_probe_paths = ["/llms.txt", "/AGENTS.md"]`.
  discovery_probe_paths: z
    .array(
      z.string().refine((path) => APPROVABLE_PROBE_PATHS.includes(path), {
        message: `discovery_probe_paths entries must each be a probe path, exactly as written: ${APPROVABLE_PROBE_PATHS.join(", ")}`,
      })
    )
    .max(APPROVABLE_PROBE_PATHS.length)
    .optional(),
  // ax/agent-blocking (#3788): opt-in, default off. true probes the homepage as
  // every AI bot that sends its own User-Agent (about 15 extra homepage requests,
  // per-host throttled) and records each one's status and X-Robots-Tag. The
  // results are UA probes, not the real bots. Off: browser, GPTBot and
  // Claude-User only. Optional so a Config built by hand need not know it.
  agent_access_all_tokens: z.boolean().optional(),
  // security/tls-certificate behind an HTTP(S)_PROXY (#1317): true lets the proxy resolve the audited
  // host and its www/apex counterpart (the CONNECT names the host), for a proxy that owns DNS and allows
  // by name. Default off: squirrel resolves, vets and pins the address itself. The trade-off is that
  // where those names go is then the proxy's decision. Optional so a Config built by hand need not know it.
  tls_proxy_resolves_names: z.boolean().optional(),
  // Follow a start URL that redirects to another registrable domain (a link
  // shortener, a launch domain forwarding to the product) and audit the
  // destination (#1281). Unset or false: a TTY asks, anything else exits with
  // status `redirected`. Same-site redirects (http to https, apex to www) are
  // always followed. Optional like disable_discovery_probes.
  follow_redirect: z.boolean().optional(),
  // Wall-clock budget for the whole audit, in seconds (#1271). At the budget the
  // crawl stops launching work and the report is `partial` with reason code
  // `max_duration`. `--max-duration` overrides it; unset means no budget.
  max_duration: z.number().positive().max(604_800).optional(),
  // Crawl-phase wall-clock backstop in seconds (#1639). Unset derives it from the
  // page budget and the effective per-host rate. Bounded at 6 h; per-request
  // watchdogs are unaffected. `--crawl-timeout` overrides it.
  crawl_timeout: z.number().positive().max(21_600).optional(),
  // Incremental re-scan: send conditional GETs (ETag/Last-Modified) so unchanged pages return 304; --refresh forces a full fetch. (#125)
  incremental: z.boolean().default(true),
  breadth_first: z.boolean().default(true),
  max_prefix_budget: z.number().min(0.1).max(1.0).default(0.25),
  /**
   * Browser-like caching: honor origin Cache-Control max-age / Expires to skip
   * re-requesting fresh pages across audits (only when incremental). Disable
   * with --refresh or by setting this false. (#106)
   */
  use_cache_control: z.boolean().default(true),
  /**
   * Hard cap (seconds) on how stale a "fresh" cached entry may be regardless of
   * the origin's declared max-age. Bounds trust in absurd max-age values within
   * a single audit. Default 24h. (#106)
   */
  max_staleness_seconds: z.number().int().min(0).default(86400),
});

export const ProjectConfigSchema = z.object({
  name: z.string().optional(),
  domains: z.array(z.string()).default([]),
});

export const RulesConfigSchema = z.object({
  enable: z.array(z.string()).default(["*"]),
  disable: z.array(z.string()).default([]),
  /**
   * Only run the accessibility rules mapped to a WCAG success criterion at or below this level: A, AA or AAA
   * (AA keeps Level A and AA). These automated checks cover part of WCAG; passing them does not mean a site
   * conforms (repo#3093). Rules with no WCAG criterion are not run under it, at any level including AAA.
   * Unset runs every a11y rule. Other categories are untouched.
   */
  wcag_level: z.enum(["A", "AA", "AAA"]).optional(),
  /**
   * Wall-clock budget (ms) for one rule on one page; a site rule gets this much
   * per page, capped at 60 s. A backstop against a pattern that matches slowly
   * on hostile content. Unset = the engine default (2000); 0 turns it off (#578).
   * Below 1000 is refused: a rule that ends just past its deadline can stop
   * the audit (#880), and a lower budget makes that common.
   */
  time_budget_ms: z
    .number()
    .int()
    .refine((ms) => ms === 0 || ms >= 1000, {
      message: "time_budget_ms must be 0 (off) or at least 1000",
    })
    .optional(),
});

export const PluginCapabilitySchema = z.enum(["rules", "listeners"]);

export const PluginManifestItemSchema = z.object({
  id: z.string().min(1),
  entry: z.string().min(1),
  allow: z.array(PluginCapabilitySchema).default([]),
});

export const PluginsConfigSchema = z.object({
  enabled: z.boolean().default(false),
  items: z.array(PluginManifestItemSchema).default([]),
});

export const ExternalLinksConfigSchema = z.object({
  enabled: z.boolean().default(true),
  cache_ttl_days: z.number().int().min(1).default(7),
  timeout_ms: z.number().int().min(1000).max(60000).default(10000),
  concurrency: z.number().int().min(1).max(20).default(5),
  // Most distinct external links one audit checks, most-linked first; the rest
  // are reported as not checked (repo#2729). Unset = the audit's page budget,
  // at least LINK_CHECK_LIMITS.externalPerAuditMin.
  max_links: z.number().int().min(1).max(100_000).optional(),
});

// Internal link checks (repo#2729): a status-only HEAD (GET only on 405/501)
// for each internal link target the crawl did not fetch, so a linked 404 is
// found even when the crawl did not follow links (Quick, sitemap scope) or ran
// out of page budget. Never an action link, never credentials (audit-engine
// link-target-probe.ts). No render, no rules, no page charge. On by default.
export const InternalLinksConfigSchema = z.object({
  enabled: z.boolean().default(true),
  // Most targets one audit status-checks, most-linked first; the rest are
  // reported as not checked (0 checks none: use enabled = false to switch it
  // off). Unset = LINK_CHECK_LIMITS.internalTargetProbes.
  max_targets: z.number().int().min(0).max(10_000).optional(),
});

// Page classifier (#2307): a small model bundled with squirrel that fills in which part of the
// page a link sits in (pagination, related content, ...) where the page's markup says nothing.
// Runs on this machine, no network call, no credit cost. Markup always wins; off means markup only.
export const ClassifierConfigSchema = z.object({
  enabled: z.boolean().default(true),
});

// Technology detection reads the first bytes of each first-party script bundle
// the crawl already fetched (#1254), so a stack that lives only in a bundle
// (a Vite or Next.js app with an empty HTML shell) is still found. Unset =
// the default (8 MB per bundle in the local scan, 64 KB in the payload to the cloud
// detection service); 0 turns bundle matching off.
export const TechDetectConfigSchema = z
  .object({
    bundle_bytes: z
      .number()
      .int()
      .min(0)
      .max(SERVICE_LIMITS.techDetectMaxBundleBytes)
      .optional(),
  })
  .strict();

export const OutputConfigSchema = z.object({
  format: z.enum(["json", "html", "console"]).default("console"),
  path: z.string().optional(),
});

// How many audits a project keeps (#1912). A re-audit writes a whole new crawl
// and, before this, retired nothing, so `project.db` grew by about one audit
// every time — 95 MB per audit of a 1,000-page site, unbounded.
//
// Three is the smallest window that still answers the questions the history is
// for: `report --diff` against the previous run, and one before that as a
// fallback when the most recent audit is the anomalous one.
export const DEFAULT_KEEP_AUDITS = 3;

/** A positive byte count written as a number or a size string such as "2MB". */
function byteSizeField(name: string) {
  return z.union([z.number(), z.string()]).transform((value, ctx) => {
    const bytes = parseByteSize(value);
    if (bytes === null) {
      ctx.addIssue({
        code: "custom",
        message: `${name} must be a positive size, such as 2097152 or "2MB"`,
      });
      return z.NEVER;
    }
    return bytes;
  });
}

export const StorageConfigSchema = z.object({
  /**
   * Audits kept fully renderable per project; older ones are retired after a
   * successful audit. `0` or `false` turns automatic retention off entirely and
   * restores the old unbounded growth, which is a legitimate choice for anyone
   * keeping a months-old audit as a reference.
   *
   * Accepts a boolean so `false` reads naturally in TOML; `true` means "the
   * default window" rather than "keep everything", because a switch that turns
   * a feature ON should not also change its size.
   */
  keep_audits: z
    .union([
      z.boolean(),
      z
        .number()
        .int({ message: "keep_audits must be a whole number of audits" })
        .min(0, { message: "keep_audits must be 0 or more" }),
    ])
    .transform((value) =>
      typeof value === "boolean" ? (value ? DEFAULT_KEEP_AUDITS : 0) : value
    )
    .default(DEFAULT_KEEP_AUDITS),
  /**
   * Directory holding verified evidence bundles (`squirrel evidence export -o
   * <dir>/<audit id>`). When set, retention never retires an audit whose bundle
   * is missing or fails verification there, so cleanup cannot destroy the only
   * copy of its evidence (repo#2301). Unset = no gate (the default).
   */
  evidence_archive_dir: z.string().min(1).optional(),
  /**
   * Size cap for the local content store (`~/.squirrel/content-store.db`, the
   * gzipped page bodies every audit reads back), in bytes or as a size string
   * such as `"4GB"` (#2342). Unset = the CLI's default, 1 GB.
   * `SQUIRREL_CONTENT_STORE_MAX_BYTES` overrides it for one run.
   *
   * The store is shared by every project on the machine, so this is the cap in
   * force while THIS project audits; set it in `~/squirrel.toml` or the env var
   * to apply it everywhere.
   */
  content_store_max_bytes: z
    .union([z.number(), z.string()])
    .transform((value, ctx) => {
      const bytes = parseByteSize(value);
      if (bytes === null) {
        ctx.addIssue({
          code: "custom",
          message:
            'content_store_max_bytes must be a positive size, such as 4294967296 or "4GB"',
        });
        return z.NEVER;
      }
      return bytes;
    })
    .optional(),
  /**
   * Keep every first-party script the crawl fetched in the content store, for
   * corpus and research runs that re-analyse a crawl later (#1255). Off unless
   * set: bundles are large. Deduplicated by content hash, linked from the audit
   * (script URL to hash) and kept under the same size cap and retention as the
   * stored HTML. `--store-scripts` turns it on for one run.
   */
  store_scripts: z.boolean().optional(),
  /**
   * Largest single script stored, in bytes or as a size string such as `"2MB"`.
   * A bigger one is recorded as skipped, with its size. Unset = 2 MB.
   */
  store_scripts_max_bytes: byteSizeField("store_scripts_max_bytes").optional(),
  /**
   * Most distinct script bytes one audit stores (a bundle shared by many pages
   * counts once). Past it scripts are recorded as skipped. Unset = a quarter of
   * the content store cap (`content_store_max_bytes`).
   */
  store_scripts_total_bytes: byteSizeField(
    "store_scripts_total_bytes"
  ).optional(),
  /**
   * Most first-party scripts one audit fetches when `store_scripts` is on, 1 to
   * 500. The audit's own checks fetch at least 10, a tenth of the pages, at
   * most 50; storing bundles raises that to this. Unset = 200. The extra
   * requests are made only while `store_scripts` is on.
   */
  store_scripts_max_scripts: z.number().int().min(1).max(500).optional(),
});

/** `[render]`: where pages are rendered when it is not the squirrelscan cloud (#2306). */
export const RenderConfigSchema = z.object({
  /**
   * Chrome DevTools Protocol endpoint of a browser you run (`ws://host:port/...` or
   * `http://host:port`). When set, pages render in that browser, signed out, with no credits and
   * nothing sent to the squirrelscan cloud. `--render-cdp` overrides it for one run.
   */
  cdp_url: z
    .string()
    .url()
    .refine((u) => /^(wss?|https?):\/\//i.test(u), {
      message: "must be a ws://, wss://, http:// or https:// URL",
    })
    .optional(),
  /**
   * Allow a `cdp_url` that is not a loopback address. Off by default: a remote browser sees every
   * page the audit opens, and its DevTools port gives full control of it.
   */
  cdp_allow_remote: z.boolean().optional(),
});

export const CloudConfigSchema = z.object({
  /** Master switch — no-op when not logged in. */
  enabled: z.boolean().default(true),
  /**
   * Per-audit credit cap; prefetch truncates deterministically at the cap.
   * 0 = unlimited. Default 1000 (was 200). Every audited page costs 2 credits
   * on top of the 50-credit base (pricing v11, #2290), so a signed-in audit's
   * page cap is clamped to what this cap covers: (cap − 50) / 2 pages, 475 at
   * the default. TTY runs above `confirm_threshold` still prompt; `--yes`/
   * non-TTY runs proceed unattended up to this cap.
   */
  max_credits_per_audit: z.number().int().min(0).default(1000),
  /** Estimated spend above this prompts for TTY confirmation. 0 = always confirm. */
  confirm_threshold: z.number().int().min(0).default(50),
  /** Pages per service request batch. */
  batch_size: z.number().int().min(1).max(20).default(20),
  /**
   * Technology fingerprinting (report-only, flat `tech_detect` credit charge).
   * Auto-runs for logged-in users; set false to skip. Cheap (5 credits) so it
   * normally runs silently below `confirm_threshold`.
   */
  technologies: z.boolean().default(true),
  /**
   * Editor's audit summary (report-only, flat `editor_summary` credit charge).
   * Credit-only since #684: any signed-in plan can run it (402 when out of credits).
   * Auto-runs for logged-in users; set false to skip. Cheap (8 credits) so
   * it normally runs silently below `confirm_threshold`.
   */
  editor_summary: z.boolean().default(true),
  /**
   * Domain-level SEO stats (#111, report-only, folded into the audit base).
   * Credit-only since #684: any signed-in plan can run it. 30-day cached per
   * domain.
   *
   * PAUSED, default false: the hosted service is switched off, so the step is
   * skipped rather than run against a route that answers 404. Setting this true
   * is harmless while the service is off - the CLI degrades silently and the
   * report simply carries no domain stats section.
   */
  domain_stats: z.boolean().default(false),
  /**
   * Crawl fetch mode. Explicit 'browser' renders every page via the cloud
   * browser (credit-priced); explicit 'http' forces plain HTTP. Left UNSET
   * (the default), the mode is resolved at runtime: authed users default to
   * cloud rendering (after a one-time consent prompt), everyone else gets
   * plain HTTP. Keep this optional — `undefined` means "auto", which is how
   * the CLI distinguishes an explicit `http` opt-out from no preference.
   */
  rendering: z.enum(["http", "browser"]).optional(),
  /**
   * Render strategy (#294) — the canonical knob; supersedes `rendering`:
   *   off  — plain HTTP only, never browser-render.
   *   auto — HTTP-first; render ONLY pages detected as client-side-rendered.
   *   all  — browser-render every HTML page.
   * robots.txt, XML sitemaps, and non-HTML assets are never rendered at any
   * level (always plain HTTP) — `all` means "every crawled HTML page". Left
   * UNSET, the strategy is coverage-driven (quick → auto, surface/full → all)
   * for authed users after the one-time consent prompt; everyone else gets
   * plain HTTP. Legacy `rendering` maps in when `render` is unset: http→off,
   * browser→all.
   */
  render: z.enum(["off", "auto", "all"]).optional(),
  /**
   * Concurrent in-flight cloud render jobs during a browser-rendered crawl.
   * Render jobs queue in our cloud, so CLI-side per-host throttling only
   * delays submission — but the render workers DO hit the target host, so
   * this stays capped (max 10, the Team plan ceiling).
   */
  render_concurrency: z.number().int().min(1).max(10).default(6),
  /**
   * Auto-publish the audit report to the user's dashboard when signed in +
   * online; set false to never auto-publish. Independent of cloud rendering.
   */
  publish: z.boolean().default(true),
  /**
   * Use cloud features for each run only: don't add the site to the dashboard,
   * don't schedule it and don't publish the report (#3649). Credits are charged
   * as usual. `--ephemeral` / `--no-ephemeral` override it per run.
   */
  ephemeral: z.boolean().default(false),
  /** Default visibility for published reports. */
  visibility: z.enum(["public", "unlisted", "private"]).default("unlisted"),
});

// Per-provider threat-intel config (#117). Every provider is optional and behind
// its own key: `enabled` turns on a keyless feed, `api_key` activates a provider
// that needs one (and implies enabled). Mirrors @squirrelscan/threat-intel's
// ProviderConfig.
export const IntelProviderConfigSchema = z.object({
  enabled: z.boolean().optional(),
  api_key: z.string().optional(),
});

// Threat-intel feature (#117) — opt-in, API-keyed. OFF by default: enabling it
// (and configuring providers) makes audit-engine resolve feeds + lookups + kit
// signatures into `ctx.intel`, lighting up the integrity intel rules.
export const IntelConfigSchema = z.object({
  /** Master switch. Default false — the whole feature is opt-in. */
  enabled: z.boolean().default(false),
  /** Daily-pull feed cache TTL in hours. Default 24 (once per day). */
  feed_ttl_hours: z.number().int().min(1).default(24),
  /** Per-provider config keyed by provider id (safe-browsing, urlhaus, …). */
  providers: z.record(z.string(), IntelProviderConfigSchema).default({}),
});

// Differential cloaking probe (integrity Phase 3, #118) — opt-in, bounded. When
// enabled the crawler re-fetches a capped set of SUSPICIOUS paths (orphan or
// recently-modified) with a Googlebot UA (and optionally an appended query token)
// and records both responses for the `integrity/cloaking` rule to compare. OFF by
// default — it does extra network requests, so it never runs unless asked.
export const CloakingProbeConfigSchema = z.object({
  /** Master switch. Default false — the probe is opt-in. */
  enabled: z.boolean().default(false),
  /**
   * Hard cap on how many suspicious paths get the differential re-fetch. Keeps
   * the probe from multiplying crawl cost on large/compromised sites.
   */
  max_pages: z.number().int().min(1).max(50).default(10),
  /** A sitemap/Last-Modified date within this many days counts as "recent". */
  recent_days: z.number().int().min(1).default(14),
  /** Also probe an appended query token to detect token-gated responses. */
  query_variation: z.boolean().default(true),
  /** UA string sent for the cloaking comparison fetch. */
  googlebot_user_agent: z
    .string()
    .default(
      "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"
    ),
});

// Soft-404 confirmation re-fetch (#1177). Before crawl/soft-404 warns, each
// flagged 2xx page is re-fetched once and re-detected so a transient/intermittent
// error shell isn't reported as a confident soft-404. ON by default (it prevents
// false findings); opt out on rate-limited/staging hosts, where flagged pages are
// then annotated "unconfirmed" instead of re-fetched.
export const Soft404ConfirmConfigSchema = z.object({
  /** Master switch. Default TRUE — the confirmation pass runs unless disabled. */
  enabled: z.boolean().default(true),
  /** Hard cap on confirmation fetches; extra candidates degrade to "unconfirmed". */
  max_confirmations: z.number().int().min(1).max(100).default(25),
  /** Overall wall-clock budget for the pass in ms; exhausted → "unconfirmed". */
  budget_ms: z.number().int().min(1000).default(60_000),
});

// Site-integrity feature config (#115). Holds the opt-in cloaking probe (#118)
// and the soft-404 confirmation pass (#1177); threat-intel lives under [intel].
export const IntegrityConfigSchema = z.object({
  cloaking_probe: CloakingProbeConfigSchema.default(
    CloakingProbeConfigSchema.parse({})
  ),
  soft404_confirm: Soft404ConfirmConfigSchema.default(
    Soft404ConfirmConfigSchema.parse({})
  ),
});

// Probing intensity (see probe.ts): how hard each page is poked beyond what
// the crawl fetched. Both keys are optional: unset `probe` means the context
// default (signed-in local runs are active, anonymous ones passive), and unset
// `budget` means the level's default. `--probe`, `--passive`/`--aggressive`
// and `--probe-budget` override them for one run.
export const SecurityConfigSchema = z.object({
  probe: z.enum(PROBE_LEVELS).optional(),
  /**
   * Wall-clock cap for ALL probing in a run: "30s", "2m", or a number of
   * seconds. Validated here but kept as written (parse with parseProbeBudget),
   * so re-parsing an already-parsed config cannot reread milliseconds as
   * seconds.
   */
  budget: z
    .union([z.number(), z.string()])
    .refine((value) => parseProbeBudget(value) !== null, {
      message:
        'budget must be a positive duration of at most 1h, such as "30s", "500ms" or "2m"',
    })
    .optional(),
});

// Pre-compute defaults once at module load
const defaultProject = ProjectConfigSchema.parse({});
const defaultCrawler = CrawlerConfigSchema.parse({});
const defaultRules = RulesConfigSchema.parse({});
const defaultPlugins = PluginsConfigSchema.parse({});
const defaultExternalLinks = ExternalLinksConfigSchema.parse({});
const defaultOutput = OutputConfigSchema.parse({});
const defaultStorage = StorageConfigSchema.parse({});
const defaultCloud = CloudConfigSchema.parse({});
const defaultIntel = IntelConfigSchema.parse({});
const defaultIntegrity = IntegrityConfigSchema.parse({});

// ============================================
// MAIN CONFIG SCHEMA
// ============================================

export const ConfigSchema = z.object({
  project: ProjectConfigSchema.default(defaultProject),
  crawler: CrawlerConfigSchema.default(defaultCrawler),
  rules: RulesConfigSchema.default(defaultRules),
  plugins: PluginsConfigSchema.default(defaultPlugins),
  external_links: ExternalLinksConfigSchema.default(defaultExternalLinks),
  // Optional, unlike its siblings, so a Config built by hand (tests, the cloud
  // container) needs no change: absent reads as every default (on).
  internal_links: InternalLinksConfigSchema.optional(),
  // Optional for the same reason: absent reads as the default (on).
  classifier: ClassifierConfigSchema.optional(),
  // Optional for the same reason: absent reads as the default bundle cap.
  tech_detect: TechDetectConfigSchema.optional(),
  output: OutputConfigSchema.default(defaultOutput),
  // Local disk retention (#1912) — how many audits a project keeps.
  storage: StorageConfigSchema.default(defaultStorage),
  cloud: CloudConfigSchema.default(defaultCloud),
  // Optional like `classifier`: absent reads as no local browser, and a Config built by hand needs no change.
  render: RenderConfigSchema.optional(),
  // Threat-intel feature (#117) — opt-in, default disabled.
  intel: IntelConfigSchema.default(defaultIntel),
  // Site-integrity feature (#115) — holds the opt-in cloaking probe (#118).
  integrity: IntegrityConfigSchema.default(defaultIntegrity),
  // Probing intensity: [security] probe and budget. Optional, like
  // disable_discovery_probes: unset means the context default, and code that
  // builds a Config by hand does not have to learn it.
  security: SecurityConfigSchema.optional(),
  rule_options: z
    .record(z.string(), z.record(z.string(), z.unknown()))
    .default({}),
  /**
   * `[[ignore]]` waivers (#1262): findings a rule reports that are right in
   * general but not actionable here, dropped by the engine without disabling the
   * rule. Optional: absent reads as no waivers and changes nothing.
   */
  ignore: IgnoreListSchema.optional(),
  /**
   * Smart audits (#110): persist per-page finding state across audits and score
   * over the UNION of all known non-removed pages, so a partial re-audit carries
   * forward issues on un-crawled pages instead of inflating the score. Local
   * SQLite store, gated. Optional (no schema default): UNSET lets the caller
   * resolve it — the CLI defaults it ON for signed-in users, OFF for anonymous
   * (#684). An explicit true/false in config always wins.
   */
  smart_audits: z.boolean().optional(),
});

// ============================================
// TYPE INFERENCE
// ============================================

export type Config = Omit<z.infer<typeof ConfigSchema>, "plugins"> & {
  plugins?: z.infer<typeof PluginsConfigSchema>;
};
export type ProjectConfig = z.infer<typeof ProjectConfigSchema>;
export type CrawlerConfig = z.infer<typeof CrawlerConfigSchema>;
export type RulesConfig = z.infer<typeof RulesConfigSchema>;
export type PluginCapability = z.infer<typeof PluginCapabilitySchema>;
export type PluginManifestItem = z.infer<typeof PluginManifestItemSchema>;
export type PluginsConfig = z.infer<typeof PluginsConfigSchema>;
export type ExternalLinksConfig = z.infer<typeof ExternalLinksConfigSchema>;
export type InternalLinksConfig = z.infer<typeof InternalLinksConfigSchema>;
export type ClassifierConfig = z.infer<typeof ClassifierConfigSchema>;
export type TechDetectConfig = z.infer<typeof TechDetectConfigSchema>;
export type OutputConfig = z.infer<typeof OutputConfigSchema>;
export type StorageConfig = z.infer<typeof StorageConfigSchema>;
export type CloudConfig = z.infer<typeof CloudConfigSchema>;
export type CloakingProbeConfig = z.infer<typeof CloakingProbeConfigSchema>;
export type IntegrityConfig = z.infer<typeof IntegrityConfigSchema>;
export type SecurityConfig = z.infer<typeof SecurityConfigSchema>;

// ============================================
// DEFAULTS
// ============================================

export function getDefaultConfig(): Config {
  return ConfigSchema.parse({});
}
