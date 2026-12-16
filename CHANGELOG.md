# Changelog

Release notes for the `squirrel` CLI, written and managed here (no generation in CI).

How it works:

- The release workflow extracts the section whose heading matches the version being
  released (e.g. `## v0.0.57`) and uses it as the GitHub release body.
- `make release` adds the new `## vX.Y.Z` section in its version bump PR.
- Beta releases (`vX.Y.Z-beta.N`) need their own `## vX.Y.Z-beta.N` section — the
  extractor matches the exact version, so a beta won't reuse a plain `## vX.Y.Z`.
  A stable `## vX.Y.Z` matches any `## vX.Y.Z-<suffix>` heading (e.g. `-beta.N`,
  `-rc.1`), so a stable cut can reuse a pre-release section when no plain one exists.
- Use `###` (or deeper) for sub-sections within an entry — a `## ` heading marks a new version.
- Changes that have not been released yet live in `changelog.d/`, one file per change
  (see `changelog.d/README.md`). Pull requests add a file there and never edit this one.
  `bun run changelog` prints them as the next release's section, and the release bump PR
  assembles them into a new `## vX.Y.Z` section and deletes them.

## v0.0.199 (2026-12-16)

This release adds seven rules, one of them opt-in: rendered reflow, text spacing and text resize checks (`a11y/rendered-layout`), images missing from the sitemap (`images/sitemap-missing`), scripted agent task checks (`ax/agent-tasks`), card fields next to third-party scripts (`security/card-fields-third-party`), two cloud runtime rules (`perf/long-tasks`, `perf/unused-javascript`) and the opt-in `content/cross-page-contradictions`. The CLI now prints a crash reference and sends a scrubbed crash report (opt-outs honoured), and rules can read the language a page is written in. The CLI and the cloud now score the same crawl the same way, and a display category pattern such as `crawl/*` selects the whole category.

### Added

- New opt-in rule `content/cross-page-contradictions` finds claims the site states two ways on different pages: a price, phone number, opening hours or policy. A model only extracts structured claims from a bounded page sample; plain code decides the conflict (same type, subject and context, different normalised value, different pages), and the finding quotes both claims and both URLs verbatim. Cloud only, opt-in per website, 2 credits per page the LLM rules evaluate (`llm_rules_page`). It adds the `page-claims` cloud service contract and stays unwired until the hosted extraction endpoint ships (#1379).
- New rule `security/card-fields-third-party` warns when a page takes card numbers in its own fields while loading third-party scripts, any of which can read what is typed, and names the fields and the script hosts. Card fields inside a payment provider's hosted iframe, gift card, voucher, loyalty card and search fields are not flagged (#2088)
- squirrel parses image sitemap entries and the new `images/sitemap-missing` info rule flags an indexable page whose og:image or Product image is not in its sitemap image entries; sites with no image entries are skipped (#2093)
- Rules can read the language a page is actually written in. `ctx.contentLanguage` gives `{ lang, confidence }` for the main content and for each block, from the MIT-licensed franc trigram detector behind a `LanguageDetector` interface. It abstains (null) on short or low-confidence text, and runs only when a rule asks. No rule reads it yet, and the abstention floor is a placeholder until the corpus benchmark (`benchmarks/harness/content-language.ts`) has run. (#2262)
- `a11y/rendered-layout`, a cloud rule for rendered reflow, text spacing and text resize (WCAG 1.4.10, 1.4.12, 1.4.4). It reads layout measurements the `render` service takes in the page's own browser render (no second render): horizontal scrolling at 320px wide, text clipped under the text-spacing overrides, and content clipped at 200% text size, each naming the element selector and the measured width or clipped pixels. Offline, or when the render carries no measurements, it reports a skip with the reason. `RenderResultItem` gains an optional `layout` field. See [a11y/rendered-layout](https://docs.squirrelscan.com/rules/a11y/rendered-layout) (squirrelscan/repo#3091).
- New rule `ax/agent-tasks`: scripted, deterministic agent task checks (`find-contact`, `reach-form`, `find-price`) that report pass, fail with the failing step, or blocked. No LLM, nothing is submitted, and tasks can be forced on or off per site through `[rule_options."ax/agent-tasks"]`. (#3880)
- New cloud-only rules `perf/unused-javascript` and `perf/long-tasks` (squirrelscan/repo#4681). They read a runtime measurement the hosted cloud runner takes in a browser on sampled pages: first-party unused JavaScript bytes (third-party bytes are listed in the details and kept out of the verdict), and the longest main-thread task and total blocking time. A local CLI audit shows both as skipped, not failed, and credits per run are unchanged. (#2028)
- Crash reports for the CLI and the local MCP server (#705). An uncaught exception, an unhandled rejection or an unexpected error from a command now prints a short message with a reference such as `cli_3f9a1c0b7d2e` and exits with code 1; `SQUIRREL_LOG_LEVEL=debug` prints the stack. An MCP tool that fails unexpectedly returns a tool error with the same kind of reference instead of a bare message. With telemetry on, the crash goes to the squirrelscan API as an `error` event with the reference, the error class, the subcommand name, OS and architecture, and the crash's code locations (function, file name and line, no directories; token-like function names are replaced). The error message is never sent, the binary carries no third-party error-tracking key, and `--offline` and every telemetry opt-out send nothing. The telemetry notice gains one sentence about crash code locations, so it is shown once more, and stack frames are only sent after it has been seen. See [crash reports](https://docs.squirrelscan.com/cli/self#crash-reports).

### Changed

- A rule pattern that is a display category code (`crawl/*`, `perf/*`, any code `GET /v1/rules` lists) now also selects every rule in that display category whatever its id prefix, so `crawl/*` matches `i18n/hreflang`. It adds to the id-prefix meaning and never selects opt-in rules (`gaps/*`), which still need their own prefix or exact id (#2515)

### Fixed

- `perf/lazy-above-fold` no longer flags lazy images inside `<header>`/`<nav>` (per-breakpoint logos, menu icons). They still take a slot in the first-three-images window, so the rule never judges more images than before. (#2479)
- Fix the CLI and the cloud scoring the same crawl differently: the CLI now scores with the detected technologies, crawled URLs and site profile, so Commerce is applicable by the same rule in both, for example on a Shopify site with no product data or cart URLs. (#2512)

### Docs

- The rule pages for 29 more accessibility rules (frame-title to zoom-disabled) list the check names each rule emits and which clean check clears which problem check (#2218).
- The rule pages for the 31 performance rules list the check names each rule emits and which clean check clears which problem check (#2349).

## v0.0.198 (2026-12-15)

v0.0.196 and v0.0.197 were tagged but never published, because of problems in the release pipeline. v0.0.198 is the first published release with their changes, listed again here in full.

This release sorts every rule into 15 categories, gives every report a new top (a verdict, the top issues and wins, a short summary and one score circle per category), adds seven domain and email trust rules, and fixes two rules.

### Added

- Seven `domain-trust/*` rules check the domain and email trust of the audited site's registrable domain: `domain-trust/spf`, `domain-trust/dmarc`, `domain-trust/dkim`, `domain-trust/mx`, `domain-trust/caa`, `domain-trust/dnssec` and `domain-trust/hsts-preload`. They are reported in the new Domain and email trust category. A lookup that fails or times out is listed under Not checked with the new `dns-not-checked` reason, never a finding, and nothing is looked up on `--offline` audits or in `squirrel analyze`.

### Changed

- Rules are now grouped into 15 categories: Accessibility, Security, Performance, Agent experience (AX), On-page SEO, Crawling and indexing, Structured data, Links, Content, Trust, Images and media, Mobile, Reliability, Commerce, and Domain and email trust. The same 15 appear in reports, the CLI and the docs. Older audits show the new categories with no migration.
- Every report now opens with a verdict, the top issues and top wins, a short summary and one score circle per category. Issues are listed in severity order (error, warning, info) in the HTML, text, Markdown, LLM and console reports.
- The console audit output and `squirrel report` list issues under the 15 rule categories instead of the four score groups.
- The HTML report has one default design: no pixel grid and no tab bar, technology badges with inline SVG logos and proper names, a severity on the left of each ranked issue and no rule chips.

### Fixed

- `links/anchor-target-conflict` no longer reports Japanese, Chinese and Thai variants of one label as unrelated anchor texts: words in scripts written without spaces are now found with a word segmenter (#2481)
- `security/sequential-resource-ids` no longer flags counter, size and date segments (`/top/10`, `/resize/300`, `/posts/2024/05`) or config ids (`store_id`, `country_id`, `lang_id`), and it templates every nested id (`/users/{id}/orders/{id}`) so those endpoints group into one finding (#2488)

### Docs

- Rule pages in the docs moved to the new category slugs (for example `/rules/eeat/author-byline` is now `/rules/trust/author-byline`). The old addresses redirect with a 301, so existing links and bookmarks keep working.

## v0.0.197 (2026-12-15)

A small follow-up to v0.0.196 with two rule fixes: unspaced Japanese, Chinese and Thai anchors, and fewer false alarms from `security/sequential-resource-ids`. Both came from a contributor.

### Fixed

- `links/anchor-target-conflict` no longer reports Japanese, Chinese and Thai variants of one label (`初心者向けガイド`, `初心者のためのランニングガイド`) as unrelated anchor texts: words in scripts written without spaces are now found with a word segmenter (#2481)
- `security/sequential-resource-ids` no longer flags counter, size and date segments (`/top/10`, `/resize/300`, `/posts/2024/05`) or config ids (`store_id`, `country_id`, `lang_id`), and it templates every nested id (`/users/{id}/orders/{id}`) so those endpoints group into one finding; the docs now say which script sources the rule reads (#2488)

## v0.0.196 (2026-12-15)

This release sorts every rule into 15 categories and gives every report a new top: a verdict, the top issues and wins, a short summary and one score circle per category. The console output follows the same 15 categories, seven new domain and email trust rules check SPF, DMARC and friends, and the rule docs moved to match (old addresses redirect with a 301).

### Added

- Seven `domain-trust/*` rules check the domain and email trust of the audited site's registrable domain: `domain-trust/spf` (missing, duplicate, `+all` or `?all`, over 10 DNS lookups), `domain-trust/dmarc` (missing, invalid, `p=none`, no `rua`), `domain-trust/dkim` (common selectors, informational only), `domain-trust/mx` (unresolvable targets, null MX), `domain-trust/caa`, `domain-trust/dnssec` (the AD flag from Cloudflare's DNS-over-HTTPS resolver) and `domain-trust/hsts-preload` (homepage header eligibility, no request). They are reported in the new Domain and email trust category. A lookup that fails or times out is listed under Not checked with the new `dns-not-checked` reason, never a finding, and nothing is looked up on `--offline` audits or in `squirrel analyze`.

### Changed

- The console audit output and `squirrel report` list issues under the 15 rule categories (for example "Agent experience (AX)" and "Domain and email trust") instead of the four score groups, and the group breakdown block no longer appears in the console, text and Markdown output.
- The HTML report has one default design: no pixel grid and no tab bar, no notice lines (the coverage and not-checked notes stay in the console, text, Markdown, LLM, XML and JSON reports), technology badges with inline SVG logos and proper names, a severity on the left of each ranked issue and no rule chips; the summary no longer shows an auto-generated line.
- Every report now opens with a verdict, the top issues and top wins, a short summary and one score circle per category. Issues are listed in severity order (error, warning, info) in the HTML, text, Markdown, LLM and console reports, and the top issues use the same order.
- Rules are now grouped into 15 categories: Accessibility, Security, Performance, Agent experience (AX), On-page SEO, Crawling and indexing, Structured data, Links, Content, Trust, Images and media, Mobile, Reliability, Commerce, and Domain and email trust. The same 15 appear in reports, the CLI and the docs. Category scores are re-bucketed from the stored rule results when a report is read, so older audits show the new categories with no migration. The four score groups (SEO, Performance, Security and Agents) stay in the data as a coarser roll-up.

### Fixed

- The published entity map no longer loses most of its graph under the publish byte cap: a fifth of the cap is only reserved for the graph and the page index gets the space the graph leaves, so a small map publishes with all its nodes and edges. (#2433)
- `eeat/about-page` and `eeat/privacy-policy` now report a candidate path that `[crawler] exclude` or `include` refuses, or that a stopped crawl never requested, as not checked with the typed reasons `excluded-by-config` and `crawl-stopped`, instead of a missing page. (#2445)
- `content/terminology-consistency` now compares each page only with pages of the same `<html lang>` language, so "E-mail" on German pages is no longer reported against "Email" on English ones. (#2459)
- `content/duplicate-title`, `content/duplicate-description` and `schema/entity-conflicts` no longer report pages of one language that are linked by hreflang in only one direction; the missing return link stays with `i18n/hreflang-targets`. `schema/entity-conflicts` also compares `url`, `name`, `description` and `inLanguage` only between pages of the same `<html lang>` language. (#2460)
- `perf/lcp-fetchpriority` and `perf/lcp-hints` no longer flag an eager image further down the page (such as a services grid) when the real hero is a CSS background preloaded with `fetchpriority="high"` (#2478).
- `content/truncation-artifacts` no longer flags a title, meta description or excerpt that ends in an ellipsis after a whole word that the page text also shows as a whole word (#2480)
- `i18n/locale-mixing` no longer counts a spelling variant inside a multi-word proper noun, inside quotation marks, or in a sentence that names both variants as spellings (#2482)
- `links/anchor-target-conflict` no longer reports an anchor text shared by pages of two languages (for example Danish and Norwegian "Bowlingsko") as pointing at different pages; anchors are compared within one locale path language. (#2483)

### Docs

- Documented that `links/anchor-mismatch` still warns on a loanword spelling variant such as the Danish "klubben" against "Brand Club", and covered a trailing-count anchor against a German compound title with a regression test (#2454).
- Rule pages in the docs moved to the new category slugs (for example `/rules/eeat/author-byline` is now `/rules/trust/author-byline`, and `/rules/ai/ai-content` is now `/rules/ax/ai-content`). The old addresses redirect with a 301, so existing links and bookmarks keep working. The rule index, README and glossary tables show the 15 categories with their rule counts.

## v0.0.195 (2026-12-10)

v0.0.192, v0.0.193 and v0.0.194 were tagged but never published, because of problems in the release pipeline. v0.0.195 is the first release with their changes, listed again here in full.

This release adds sixteen new security rules, many of them probes that send requests only with probing set to `active` or `aggressive`, a `squirrel skills` catalog of the squirrelscan agent skills, wider technology detection and more leaked-secret patterns, plus fixes for rate-limited crawls, duplicate title and description grouping and oversized published reports.

### Added

- `security/serialized-account-data` is a new rule that finds account records serialised into framework data (`__NEXT_DATA__` and plain-JSON state globals such as `window.__INITIAL_STATE__`): password hashes, plaintext passwords, API keys, one-time codes and session references. Each finding names the JSON field path and the kind of value, and never prints the value. The fix it gives is to serialise an explicit list of public fields and purge cached copies of the page, not only to rotate keys (#2320)
- New advisory rule `security/sequential-resource-ids` flags API endpoints keyed by small sequential integer ids (such as `/api/orders/42`) as IDOR-prone. It reads discovered URLs only, sends no request, and does not flag UUIDs or other opaque ids. (#2322)
- New rule `security/debug-endpoints`: on an `active` or `aggressive` probe run, sends one anonymous `GET` each (skipping robots.txt-disallowed paths unless aggressive) to a short list of debug, config, env, metrics and health paths (`/api/debug`, `/api/config`, `/api/env`, `/metrics`, `/healthz` and others) plus up to five matching same-origin endpoints found in your pages and scripts, and flags each distinct answer that discloses environment variables, configuration secrets, internal hosts, Prometheus metrics or Go expvar state. A bare `{"status":"ok"}` health check is not a finding, and the finding names the endpoint, the class of data and a few field names, never a value (#2323)
- New rule `security/next-data-exposure` requests the `/_next/data` JSON file of up to 10 crawled server-rendered Next.js pages per run (skipping files robots.txt disallows unless probing is `aggressive`), without cookies, and flags tokens, secrets, password hashes and bulk personal data in `pageProps`. It runs only when probing is `active` or `aggressive` (`--probe`, or the default of the `surface` and `full` audit levels) (#2324)
- `security/firebase-open-rules` is a new loud probe (`--probe aggressive`, and the audit must be allowed to request other hosts): it finds the Firebase Realtime Database URL in the site's scripts, plus a Firestore project when the same script holds a Firebase web API key, and makes one anonymous REST read per database and per collection the code queries (at most 2 databases, 2 Firestore projects, 10 collections per project and 25 requests per run). A database or collection that answers data without sign-in is flagged; only top-level key and collection names are read (bounded, and id-like names are counted, not named), never values (#2325)
- New rule `security/unpaginated-api` flags collection API endpoints that return a whole table in one response: a list of full records over a row or size threshold that shows no pagination and ignores limit and page parameters. It probes only when `--probe` is active or aggressive, same origin and GET only, within the shared probe budget, and reports the row count and response size, never a record value (#2326)
- New rule `security/wordpress-exposure`: on a website detected as WordPress, reports usernames exposed by `/wp-json/wp/v2/users` and the `?author=` redirect (aggressive probing only), a served `readme.html` (with the version when it names one), and an enabled `xmlrpc.php`, and explains the brute-force and pingback risk. Requests are read-only `GET`s to the audited origin, capped at four and inside the shared probe budget (#2327)
- New rule `security/http-methods` sends `OPTIONS` to the site root and up to two crawled pages from other top-level sections when probing is active, and flags TRACE, TRACK, PUT, DELETE, PATCH and CONNECT in the Allow header. When TRACE is advertised, one TRACE request confirms whether the server reflects it. No state-changing method is ever sent (#2329)
- New rule `security/exposed-backups`: on an aggressive run (`--probe aggressive` or `--pentest`) it requests backup and temporary copies of crawled server-side files (`page.php.bak`, `page.php~`, `.page.php.swp`, `page.php.old`, `page.bak`, `page.php.zip`) and reports each copy the site serves with its URL and inferred content type (PHP, ASP, JSP or ColdFusion source, a script, an archive, a Vim swap file, an SQL dump and others). Candidates come only from crawled paths on the audited origin, and a catch-all `200` is dropped against a random-name check. It tries 6 sibling names per file for at most 15 files, and sends at most 120 requests per audit (catch-all checks included), inside the shared probe budget (#2330)
- New rule `security/sitemap-sensitive-urls` flags admin, staging, draft, preview, backup, internal, private, uat and debug looking URLs a sitemap lists when they answer (a whole path segment, so `/admin-tools` does not count). On an `active` or `aggressive` probe run it sends one credential-free `GET` to each of up to 10 same-origin ones (skipping robots.txt-disallowed paths unless aggressive), plus one request to a random path to spot a catch-all page, and reports only those that answer 2xx with something other than that catch-all page, so a redirect, 401, 403 or 404 is dropped. A passive run only notes the URLs it did not check (#2331)
- New rule `security/html-comment-exposure` flags HTML comments that hold internal hosts or IPs, exposure notes (TODO, FIXME, password, debug), secrets (redacted in the report) or commented-out script, form and admin markup (#2332)
- New rule `security/info-disclosure` flags stack traces, framework debug pages and database errors shown in crawled 2xx page bodies, quoting a bounded snippet. Error responses are not read yet (#2334)
- Added `security/query-error-fuzz`, an aggressive-probing rule that changes one query value at a time to a fixed list of harmless tokens (a quote, a double quote, `%00`, `[]`, a very large number, a negative number) with GET only, and reports PHP, database or framework error pages the unmodified request did not show (#2335)
- New `security/directory-listing` rule: on an aggressive probe run, requests the parent folders of the scripts, stylesheets, images and fonts the crawl found (up to 20 folders, same origin only) and flags folders where an Apache, nginx, IIS or Tomcat file index is open. A hit needs the server's own index markup and at least two file rows, so a themed 404 or an SPA catch-all page is not reported (#2336)
- `security/get-state-change` flags forms that submit by GET but look state-changing (a delete, pay or logout action path or button text) and one-time code, PIN or card fields sent by GET. Search forms (`role="search"`) are skipped, other search and filter forms are judged by their action path only, and password forms stay with `security/password-form-get` (#2337)
- New rule `security/url-sensitive-params` flags tokens, API keys, passwords, session ids and email addresses in URL query parameters of the page URL, links, form actions and canonical URLs, by parameter name and by secret-shaped value (reusing the leaked-secrets detectors). Credentials fail and personal data warns. Values are never printed. (#2338)
- White-label reports with a valid brand colour now carry it in the markdown and text formats as a `Brand colour` line (bold in markdown), matching the HTML accent and the XML `brand-color` attribute (#2374)
- `squirrel skills list` shows every skill in the squirrelscan/skills catalog (installed skills only, when the catalog can't be reached), and `squirrel skills install <name>` and `squirrel skills install --all` can now install any of them. `squirrel skills update` and `squirrel skills status` cover installed task skills too, and `squirrel skills update --all` also installs the catalog skills you don't have yet. `squirrel skills install` with no names still installs only `squirrelscan` and `audit-website` (#2409)
- Technology detection recognizes 73 more technologies, ported from the MIT-licensed Wappalyzer snapshot: Contentsquare, Clicky, Lucky Orange, Inspectlet, Rewardful, Ezoic, Mediavine, AdThrive, Branch, Qualtrics, Tabby, ManyChat, Ketch, Highcharts, amCharts, Socket.io and others. Each is found by a vendor script host or library file name (in a `<script src>` or an inline loader snippet), and a few also by a stylesheet link or a marker in the page markup (a snippet comment, an SVG description or a meta tag), never by a bare brand word (#2422)
- Attribute more third-party script hosts to their technologies (Ahrefs Web Analytics, DataFast, OpenPanel, StatCounter, Metricool, Apollo.io, impact.com, FirstPromoter, Tolt, HighLevel, Trustindex, Hostinger Reach, Emergent, Google Maps, Google Identity Services, Google Funding Choices, GoDaddy), and widen the HubSpot, Sentry, Webflow, Squarespace, WordPress, PostHog, jQuery, Lemon Squeezy and Shop Pay fingerprints to the hosts they were missing (#2423)
- `security/leaked-secrets` adds 34 patterns for browser-exposed services (136 in all) and names Calendly API token JWTs: Contentful management tokens, Airtable and Typeform personal access tokens, Notion integration tokens, Cloudinary URLs, OneSignal REST keys, PubNub keys, Zapier webhook URLs, Google Cloud service-account key files, Azure SAS tokens and function keys, Sentry organization and user tokens, Intercom access tokens, LaunchDarkly SDK and mobile keys, and Storyblok, Webflow, Squarespace, Mux, Unsplash, Pusher, Uploadcare and Cloudflare Global API keys. Keys built to ship to the browser report under `leaked-secrets-public`, never as a leak: Stripe `pk_test_` keys, PubNub subscribe keys, New Relic browser keys, LaunchDarkly client-side IDs, Pusher app keys and Uploadcare public keys (when the variable name says key or pub and nothing privileged), and Algolia search-only keys (a 32-hex key near `algolia` whose variable name says search and nothing privileged such as admin, secret or write). An Azure SAS URL is graded by what it grants: an expired one, or a read or list only grant on a single blob or file, is informational; any permission beyond read, list and find (write, delete, create and so on) is high; and the rest is medium (#359)

### Changed

- Fix-once lines in the text, markdown, LLM and HTML reports now end with a page-share label (site-wide, template, some pages), and the JSON report (schema 1.32) carries it as `pageShare` (`share`, `label`, `crawledPages`) on fix-once units, where `label` can also be `single page`. A rule declared `findingScope: "page"` no longer gets fix-once lines. The health score is unchanged. (#2405)
- `core/og-tags` now compares `og:type` with the detected page type. `article` on a pricing, contact, legal, listing or home page warns when schema or the URL pattern says so, and reports at info when only the page classifier does. `website` on a blog post reports at info, and so do `og:type` values the Open Graph protocol does not define (#2318)
- `perf/source-maps` confirms each referenced same-origin source map (up to 50 distinct maps per run) with one bounded request when probing is `active` or `aggressive`, and no longer reports a map that answers 404 or 410, or answers 200 with something that does not open like JSON; any other answer, or no probe budget, reports as before (#2333)
- `schema/product` raises an info `product-reviews` check when a JSON-LD Product or ProductGroup has no review or aggregateRating (#2348)
- Five rules that had nothing in scope on a page now say so with a skipped "not applicable" check instead of emitting nothing: `a11y/svg-img-alt` (no visible `svg role="img"` left to judge), `mobile/input-zoom` (no focusable text field), `security/password-form-get` (no form with a password field), `a11y/aria-labels` (no button and no unnamed interactive svg) and `schema/website-search` (no WebSite schema on a page other than the home page). The skipped check is neutral: it does not count toward the score and is not an issue (#2350)
- `ax/archive-indexing` now reports the Wayback Machine result when the Common Crawl lookup fails, and says Common Crawl could not be checked instead of reporting the site as not indexed (and the same the other way round). The archive lookup contract gains an optional `unknown` flag (#2429)
- A site that answers `402 Payment Required` now fails with its own wording: pay per crawl (a `crawler-price`, `crawler-charged` or `crawler-error` header, or an x402 body) says the site charges crawlers and squirrelscan does not pay, and a bare 402 says the plan or account looks paused or unpaid instead of telling you to allowlist the crawler. (#2474)
- A cloud audit whose page limit was lowered by credits now says so in the report, the markdown, text, LLM and XML outputs, the JSON report (`meta.creditClamp`) and the CLI summary: limited by the account's credits or the website's per-audit credit cap, N of M pages. (#2476)
- The skills the MCP server serves are updated to squirrelscan 2.5.1 and audit-website 3.4.1 (#2406)

### Fixed

- Page classification no longer reads `/?p=123`, `/?s=shoes` and other WordPress-style content queries (`page_id`, `cat`, `tag`, `author` and a few more) as the home page in the classifier features. The rules fallback already did (#2314)
- A custom `User-Agent` header (`-H "user-agent: ..."` or `[crawler] headers`) is now also sent by the probe that resolves the start URL's redirects, in the CLI and the MCP `audit_website` tool, and it wins over `[crawler] user_agent`. A firewall that allows only that agent no longer refuses the probe and shrinks the audit to one page. The MCP tool's probe now also honours `[crawler] user_agent`, and the incremental cache keys a page on the agent its request actually sent (#2316)
- `a11y/focus-visible` no longer passes `focus-modern` on a page that sets an element-level `outline: none` and uses `:focus-within` without `:focus-visible`, so the page reports the `focus-outline` warning instead of a contradicting pass (#2344)
- A sitemap URL the host rate limits (429, 430, or a 503 with `Retry-After`) is now listed under the informational `sitemap-unverified` check instead of `sitemap-orphans`, even when the throttled fetch left no stored page. `links/orphan-pages` is skipped rather than warning when any URL was rate limited during the audit, because an unread page may have held the missing inbound link (#2419)
- A published report of a website with many flagged links no longer gets squeezed down to a lower detail tier by link evidence: when the full report is over its size budget, a class whose per-element or per-resource evidence is over 16 KiB has that evidence replaced by an `omitted` marker, so a 25-page report that then fits keeps its issue classes, entity map and page map. A report that fits publishes its evidence whole (#2430)
- `content/duplicate-title` and `content/duplicate-description` no longer count a page whose `rel=canonical` points to a different crawled page, since the canonical already consolidates the two. The target page is still counted, and a canonical that points to a page the crawl never reached hides nothing (#2452)
- An audit whose seed host serves a bot challenge now re-seeds from its `www` or apex twin when the twin answers normally (not on targeted runs). The terminal report prints a `Note:` line and the JSON report carries `seedTwin`, naming the host that was audited and why. When both hosts are challenged the audit is still blocked. The JSON report schema is now 1.31 (#2257)
- The installer on Alpine/musl can now install its missing runtime packages (`libstdc++`, and `openssl` for signed releases) as a non-root user with passwordless sudo, by running `sudo -n apk add`, so signed releases install without a manual step. Root already worked (#2279)
- A default CLI audit now stops requesting scripts and other assets from a host after three slow or failing answers in a row, as `--max-duration` runs already did; `--max-duration` still adds its wall-clock bound on top (#2340)
- Threat-intel feeds that fail to download (a non-2xx status, an unexpected body or a missing key) no longer count as consulted: the provider is skipped, or its last cached list is used when one exists. URLhaus now uses the keyed abuse.ch CSV export and PhishTank requires a key (#2366)
- `content/keyword-stuffing` now takes two kinds of non-copy text out of keyword density, within limits. Product card microcopy (text repeated verbatim across sibling items, such as "Subscription prices plus delivery", when at least three different texts each repeat five or more times) is deducted up to 20% of the page's words and never below half the density threshold. Navigation and menu link text (blocks of at least six links with four or more different, mostly distinct labels, where 85% or more of the text is link text, with or without a menu landmark) is left out of the measured copy, and so is a menu inside the main content. A block that repeats a few anchors still counts, and stuffing in body copy next to a menu still warns (#2444)

### Security

- With the site's own hostnames checked (the CLI default, off when `SQUIRREL_NO_HOST_PINNING` is set or an HTTP proxy is in the environment), the `security/http-to-https` redirect probe and the GraphQL probes (`security/graphql-introspection`, `security/graphql-get-mutations`) now connect to the address the site's name was checked on, and send nothing to a name that resolves to a link-local or cloud metadata address. They used to connect by name without that check (#2315)

### Docs

- The MCP docs now describe both branches of the `run_audit` `confirmation_required` response: `sufficient: true` (show the estimate, call again with `confirm: true`) and `sufficient: false` (relay the cost, balance, reset date and `upgrade_url`, do not retry with `confirm: true`) (#2321)
- The rule pages for 31 more accessibility rules (accesskeys to form-labels) list the check names each rule emits and which clean check clears which problem check (#2344)
- The rule pages for 26 more rules (content) list the check names each rule emits and which clean check clears which problem check (#2346).
- The rule pages for 33 more rules (images and links) list the check names each rule emits and which clean check clears which problem check (#2347)
- The rule pages for the 15 eeat and 25 schema rules list the check names each rule emits and which clean check clears which problem check (#2348)
- REST docs now say a one-off (`ephemeral`) run is hidden from `GET /v1/agent-runs` unless `includeOneOff=true`, and sends no email, creates no notification bell row, opens no tracker issue and fires no webhook (#2353)
- Linked the GEO checker guide from the answer blocks, commerce readiness and WebMCP rule pages (#2373)
- Docs page titles and descriptions now fit search-result limits (titles 30-60 characters and unique, descriptions 70-155), and `make validate` checks them (#2378).
- Eight agent setup pages (Claude Code, Codex, Cursor, ChatGPT, Gemini CLI, GitHub Copilot, Windsurf and opencode) now use `Website audits in <Agent>` titles, descriptions that name the install path and an answer-first opening, with a link to the matching squirrelscan.com guide (#2400)
- New "Skills" section in the developer docs: an overview and one page for each of the 13 squirrelscan agent skills, with install steps, example prompts and links to related rules and guides (#2407)
- Setup guides for Google Antigravity, Hermes Agent, OpenClaw, Grok and Muse Code, and a rewritten GitHub Copilot guide covering VS Code, Visual Studio, GitHub Copilot CLI, the cloud agent, Copilot Studio, Microsoft 365 Copilot and enterprise allowlisting (#2410)

## v0.0.194 (2026-12-09)

v0.0.192 and v0.0.193 were tagged but never published, because of problems in the release pipeline. v0.0.194 is the first release with their changes, listed again here in full.

This release adds sixteen new security rules, many of them probes that send requests only with probing set to `active` or `aggressive`, a `squirrel skills` catalog of the squirrelscan agent skills, wider technology detection and more leaked-secret patterns, plus fixes for rate-limited crawls, duplicate title and description grouping and oversized published reports.

### Added

- `security/serialized-account-data` is a new rule that finds account records serialised into framework data (`__NEXT_DATA__` and plain-JSON state globals such as `window.__INITIAL_STATE__`): password hashes, plaintext passwords, API keys, one-time codes and session references. Each finding names the JSON field path and the kind of value, and never prints the value. The fix it gives is to serialise an explicit list of public fields and purge cached copies of the page, not only to rotate keys (#2320)
- New advisory rule `security/sequential-resource-ids` flags API endpoints keyed by small sequential integer ids (such as `/api/orders/42`) as IDOR-prone. It reads discovered URLs only, sends no request, and does not flag UUIDs or other opaque ids. (#2322)
- New rule `security/debug-endpoints`: on an `active` or `aggressive` probe run, sends one anonymous `GET` each (skipping robots.txt-disallowed paths unless aggressive) to a short list of debug, config, env, metrics and health paths (`/api/debug`, `/api/config`, `/api/env`, `/metrics`, `/healthz` and others) plus up to five matching same-origin endpoints found in your pages and scripts, and flags each distinct answer that discloses environment variables, configuration secrets, internal hosts, Prometheus metrics or Go expvar state. A bare `{"status":"ok"}` health check is not a finding, and the finding names the endpoint, the class of data and a few field names, never a value (#2323)
- New rule `security/next-data-exposure` requests the `/_next/data` JSON file of up to 10 crawled server-rendered Next.js pages per run (skipping files robots.txt disallows unless probing is `aggressive`), without cookies, and flags tokens, secrets, password hashes and bulk personal data in `pageProps`. It runs only when probing is `active` or `aggressive` (`--probe`, or the default of the `surface` and `full` audit levels) (#2324)
- `security/firebase-open-rules` is a new loud probe (`--probe aggressive`, and the audit must be allowed to request other hosts): it finds the Firebase Realtime Database URL in the site's scripts, plus a Firestore project when the same script holds a Firebase web API key, and makes one anonymous REST read per database and per collection the code queries (at most 2 databases, 2 Firestore projects, 10 collections per project and 25 requests per run). A database or collection that answers data without sign-in is flagged; only top-level key and collection names are read (bounded, and id-like names are counted, not named), never values (#2325)
- New rule `security/unpaginated-api` flags collection API endpoints that return a whole table in one response: a list of full records over a row or size threshold that shows no pagination and ignores limit and page parameters. It probes only when `--probe` is active or aggressive, same origin and GET only, within the shared probe budget, and reports the row count and response size, never a record value (#2326)
- New rule `security/wordpress-exposure`: on a website detected as WordPress, reports usernames exposed by `/wp-json/wp/v2/users` and the `?author=` redirect (aggressive probing only), a served `readme.html` (with the version when it names one), and an enabled `xmlrpc.php`, and explains the brute-force and pingback risk. Requests are read-only `GET`s to the audited origin, capped at four and inside the shared probe budget (#2327)
- New rule `security/http-methods` sends `OPTIONS` to the site root and up to two crawled pages from other top-level sections when probing is active, and flags TRACE, TRACK, PUT, DELETE, PATCH and CONNECT in the Allow header. When TRACE is advertised, one TRACE request confirms whether the server reflects it. No state-changing method is ever sent (#2329)
- New rule `security/exposed-backups`: on an aggressive run (`--probe aggressive` or `--pentest`) it requests backup and temporary copies of crawled server-side files (`page.php.bak`, `page.php~`, `.page.php.swp`, `page.php.old`, `page.bak`, `page.php.zip`) and reports each copy the site serves with its URL and inferred content type (PHP, ASP, JSP or ColdFusion source, a script, an archive, a Vim swap file, an SQL dump and others). Candidates come only from crawled paths on the audited origin, and a catch-all `200` is dropped against a random-name check. It tries 6 sibling names per file for at most 15 files, and sends at most 120 requests per audit (catch-all checks included), inside the shared probe budget (#2330)
- New rule `security/sitemap-sensitive-urls` flags admin, staging, draft, preview, backup, internal, private, uat and debug looking URLs a sitemap lists when they answer (a whole path segment, so `/admin-tools` does not count). On an `active` or `aggressive` probe run it sends one credential-free `GET` to each of up to 10 same-origin ones (skipping robots.txt-disallowed paths unless aggressive), plus one request to a random path to spot a catch-all page, and reports only those that answer 2xx with something other than that catch-all page, so a redirect, 401, 403 or 404 is dropped. A passive run only notes the URLs it did not check (#2331)
- New rule `security/html-comment-exposure` flags HTML comments that hold internal hosts or IPs, exposure notes (TODO, FIXME, password, debug), secrets (redacted in the report) or commented-out script, form and admin markup (#2332)
- New rule `security/info-disclosure` flags stack traces, framework debug pages and database errors shown in crawled 2xx page bodies, quoting a bounded snippet. Error responses are not read yet (#2334)
- Added `security/query-error-fuzz`, an aggressive-probing rule that changes one query value at a time to a fixed list of harmless tokens (a quote, a double quote, `%00`, `[]`, a very large number, a negative number) with GET only, and reports PHP, database or framework error pages the unmodified request did not show (#2335)
- New `security/directory-listing` rule: on an aggressive probe run, requests the parent folders of the scripts, stylesheets, images and fonts the crawl found (up to 20 folders, same origin only) and flags folders where an Apache, nginx, IIS or Tomcat file index is open. A hit needs the server's own index markup and at least two file rows, so a themed 404 or an SPA catch-all page is not reported (#2336)
- `security/get-state-change` flags forms that submit by GET but look state-changing (a delete, pay or logout action path or button text) and one-time code, PIN or card fields sent by GET. Search forms (`role="search"`) are skipped, other search and filter forms are judged by their action path only, and password forms stay with `security/password-form-get` (#2337)
- New rule `security/url-sensitive-params` flags tokens, API keys, passwords, session ids and email addresses in URL query parameters of the page URL, links, form actions and canonical URLs, by parameter name and by secret-shaped value (reusing the leaked-secrets detectors). Credentials fail and personal data warns. Values are never printed. (#2338)
- White-label reports with a valid brand colour now carry it in the markdown and text formats as a `Brand colour` line (bold in markdown), matching the HTML accent and the XML `brand-color` attribute (#2374)
- `squirrel skills list` shows every skill in the squirrelscan/skills catalog (installed skills only, when the catalog can't be reached), and `squirrel skills install <name>` and `squirrel skills install --all` can now install any of them. `squirrel skills update` and `squirrel skills status` cover installed task skills too, and `squirrel skills update --all` also installs the catalog skills you don't have yet. `squirrel skills install` with no names still installs only `squirrelscan` and `audit-website` (#2409)
- Technology detection recognizes 73 more technologies, ported from the MIT-licensed Wappalyzer snapshot: Contentsquare, Clicky, Lucky Orange, Inspectlet, Rewardful, Ezoic, Mediavine, AdThrive, Branch, Qualtrics, Tabby, ManyChat, Ketch, Highcharts, amCharts, Socket.io and others. Each is found by a vendor script host or library file name (in a `<script src>` or an inline loader snippet), and a few also by a stylesheet link or a marker in the page markup (a snippet comment, an SVG description or a meta tag), never by a bare brand word (#2422)
- Attribute more third-party script hosts to their technologies (Ahrefs Web Analytics, DataFast, OpenPanel, StatCounter, Metricool, Apollo.io, impact.com, FirstPromoter, Tolt, HighLevel, Trustindex, Hostinger Reach, Emergent, Google Maps, Google Identity Services, Google Funding Choices, GoDaddy), and widen the HubSpot, Sentry, Webflow, Squarespace, WordPress, PostHog, jQuery, Lemon Squeezy and Shop Pay fingerprints to the hosts they were missing (#2423)
- `security/leaked-secrets` adds 34 patterns for browser-exposed services (136 in all) and names Calendly API token JWTs: Contentful management tokens, Airtable and Typeform personal access tokens, Notion integration tokens, Cloudinary URLs, OneSignal REST keys, PubNub keys, Zapier webhook URLs, Google Cloud service-account key files, Azure SAS tokens and function keys, Sentry organization and user tokens, Intercom access tokens, LaunchDarkly SDK and mobile keys, and Storyblok, Webflow, Squarespace, Mux, Unsplash, Pusher, Uploadcare and Cloudflare Global API keys. Keys built to ship to the browser report under `leaked-secrets-public`, never as a leak: Stripe `pk_test_` keys, PubNub subscribe keys, New Relic browser keys, LaunchDarkly client-side IDs, Pusher app keys and Uploadcare public keys (when the variable name says key or pub and nothing privileged), and Algolia search-only keys (a 32-hex key near `algolia` whose variable name says search and nothing privileged such as admin, secret or write). An Azure SAS URL is graded by what it grants: an expired one, or a read or list only grant on a single blob or file, is informational; any permission beyond read, list and find (write, delete, create and so on) is high; and the rest is medium (#359)

### Changed

- Fix-once lines in the text, markdown, LLM and HTML reports now end with a page-share label (site-wide, template, some pages), and the JSON report (schema 1.32) carries it as `pageShare` (`share`, `label`, `crawledPages`) on fix-once units, where `label` can also be `single page`. A rule declared `findingScope: "page"` no longer gets fix-once lines. The health score is unchanged. (#2405)
- `core/og-tags` now compares `og:type` with the detected page type. `article` on a pricing, contact, legal, listing or home page warns when schema or the URL pattern says so, and reports at info when only the page classifier does. `website` on a blog post reports at info, and so do `og:type` values the Open Graph protocol does not define (#2318)
- `perf/source-maps` confirms each referenced same-origin source map (up to 50 distinct maps per run) with one bounded request when probing is `active` or `aggressive`, and no longer reports a map that answers 404 or 410, or answers 200 with something that does not open like JSON; any other answer, or no probe budget, reports as before (#2333)
- `schema/product` raises an info `product-reviews` check when a JSON-LD Product or ProductGroup has no review or aggregateRating (#2348)
- Five rules that had nothing in scope on a page now say so with a skipped "not applicable" check instead of emitting nothing: `a11y/svg-img-alt` (no visible `svg role="img"` left to judge), `mobile/input-zoom` (no focusable text field), `security/password-form-get` (no form with a password field), `a11y/aria-labels` (no button and no unnamed interactive svg) and `schema/website-search` (no WebSite schema on a page other than the home page). The skipped check is neutral: it does not count toward the score and is not an issue (#2350)
- `ax/archive-indexing` now reports the Wayback Machine result when the Common Crawl lookup fails, and says Common Crawl could not be checked instead of reporting the site as not indexed (and the same the other way round). The archive lookup contract gains an optional `unknown` flag (#2429)
- A site that answers `402 Payment Required` now fails with its own wording: pay per crawl (a `crawler-price`, `crawler-charged` or `crawler-error` header, or an x402 body) says the site charges crawlers and squirrelscan does not pay, and a bare 402 says the plan or account looks paused or unpaid instead of telling you to allowlist the crawler. (#2474)
- A cloud audit whose page limit was lowered by credits now says so in the report, the markdown, text, LLM and XML outputs, the JSON report (`meta.creditClamp`) and the CLI summary: limited by the account's credits or the website's per-audit credit cap, N of M pages. (#2476)
- The skills the MCP server serves are updated to squirrelscan 2.5.1 and audit-website 3.4.1 (#2406)

### Fixed

- Page classification no longer reads `/?p=123`, `/?s=shoes` and other WordPress-style content queries (`page_id`, `cat`, `tag`, `author` and a few more) as the home page in the classifier features. The rules fallback already did (#2314)
- A custom `User-Agent` header (`-H "user-agent: ..."` or `[crawler] headers`) is now also sent by the probe that resolves the start URL's redirects, in the CLI and the MCP `audit_website` tool, and it wins over `[crawler] user_agent`. A firewall that allows only that agent no longer refuses the probe and shrinks the audit to one page. The MCP tool's probe now also honours `[crawler] user_agent`, and the incremental cache keys a page on the agent its request actually sent (#2316)
- `a11y/focus-visible` no longer passes `focus-modern` on a page that sets an element-level `outline: none` and uses `:focus-within` without `:focus-visible`, so the page reports the `focus-outline` warning instead of a contradicting pass (#2344)
- A sitemap URL the host rate limits (429, 430, or a 503 with `Retry-After`) is now listed under the informational `sitemap-unverified` check instead of `sitemap-orphans`, even when the throttled fetch left no stored page. `links/orphan-pages` is skipped rather than warning when any URL was rate limited during the audit, because an unread page may have held the missing inbound link (#2419)
- A published report of a website with many flagged links no longer gets squeezed down to a lower detail tier by link evidence: when the full report is over its size budget, a class whose per-element or per-resource evidence is over 16 KiB has that evidence replaced by an `omitted` marker, so a 25-page report that then fits keeps its issue classes, entity map and page map. A report that fits publishes its evidence whole (#2430)
- `content/duplicate-title` and `content/duplicate-description` no longer count a page whose `rel=canonical` points to a different crawled page, since the canonical already consolidates the two. The target page is still counted, and a canonical that points to a page the crawl never reached hides nothing (#2452)
- An audit whose seed host serves a bot challenge now re-seeds from its `www` or apex twin when the twin answers normally (not on targeted runs). The terminal report prints a `Note:` line and the JSON report carries `seedTwin`, naming the host that was audited and why. When both hosts are challenged the audit is still blocked. The JSON report schema is now 1.31 (#2257)
- The installer on Alpine/musl can now install its missing runtime packages (`libstdc++`, and `openssl` for signed releases) as a non-root user with passwordless sudo, by running `sudo -n apk add`, so signed releases install without a manual step. Root already worked (#2279)
- A default CLI audit now stops requesting scripts and other assets from a host after three slow or failing answers in a row, as `--max-duration` runs already did; `--max-duration` still adds its wall-clock bound on top (#2340)
- Threat-intel feeds that fail to download (a non-2xx status, an unexpected body or a missing key) no longer count as consulted: the provider is skipped, or its last cached list is used when one exists. URLhaus now uses the keyed abuse.ch CSV export and PhishTank requires a key (#2366)
- `content/keyword-stuffing` now takes two kinds of non-copy text out of keyword density, within limits. Product card microcopy (text repeated verbatim across sibling items, such as "Subscription prices plus delivery", when at least three different texts each repeat five or more times) is deducted up to 20% of the page's words and never below half the density threshold. Navigation and menu link text (blocks of at least six links with four or more different, mostly distinct labels, where 85% or more of the text is link text, with or without a menu landmark) is left out of the measured copy, and so is a menu inside the main content. A block that repeats a few anchors still counts, and stuffing in body copy next to a menu still warns (#2444)

### Security

- With the site's own hostnames checked (the CLI default, off when `SQUIRREL_NO_HOST_PINNING` is set or an HTTP proxy is in the environment), the `security/http-to-https` redirect probe and the GraphQL probes (`security/graphql-introspection`, `security/graphql-get-mutations`) now connect to the address the site's name was checked on, and send nothing to a name that resolves to a link-local or cloud metadata address. They used to connect by name without that check (#2315)

### Docs

- The MCP docs now describe both branches of the `run_audit` `confirmation_required` response: `sufficient: true` (show the estimate, call again with `confirm: true`) and `sufficient: false` (relay the cost, balance, reset date and `upgrade_url`, do not retry with `confirm: true`) (#2321)
- The rule pages for 31 more accessibility rules (accesskeys to form-labels) list the check names each rule emits and which clean check clears which problem check (#2344)
- The rule pages for 26 more rules (content) list the check names each rule emits and which clean check clears which problem check (#2346).
- The rule pages for 33 more rules (images and links) list the check names each rule emits and which clean check clears which problem check (#2347)
- The rule pages for the 15 eeat and 25 schema rules list the check names each rule emits and which clean check clears which problem check (#2348)
- REST docs now say a one-off (`ephemeral`) run is hidden from `GET /v1/agent-runs` unless `includeOneOff=true`, and sends no email, creates no notification bell row, opens no tracker issue and fires no webhook (#2353)
- Linked the GEO checker guide from the answer blocks, commerce readiness and WebMCP rule pages (#2373)
- Docs page titles and descriptions now fit search-result limits (titles 30-60 characters and unique, descriptions 70-155), and `make validate` checks them (#2378).
- Eight agent setup pages (Claude Code, Codex, Cursor, ChatGPT, Gemini CLI, GitHub Copilot, Windsurf and opencode) now use `Website audits in <Agent>` titles, descriptions that name the install path and an answer-first opening, with a link to the matching squirrelscan.com guide (#2400)
- New "Skills" section in the developer docs: an overview and one page for each of the 13 squirrelscan agent skills, with install steps, example prompts and links to related rules and guides (#2407)
- Setup guides for Google Antigravity, Hermes Agent, OpenClaw, Grok and Muse Code, and a rewritten GitHub Copilot guide covering VS Code, Visual Studio, GitHub Copilot CLI, the cloud agent, Copilot Studio, Microsoft 365 Copilot and enterprise allowlisting (#2410)

## v0.0.193 (2026-12-09)

v0.0.192 was tagged but never published, because of a problem in the release pipeline. v0.0.193 is the first release with its changes, listed again here in full.

This release adds sixteen new security rules, many of them probes that send requests only with probing set to `active` or `aggressive`, a `squirrel skills` catalog of the squirrelscan agent skills, wider technology detection and more leaked-secret patterns, plus fixes for rate-limited crawls, duplicate title and description grouping and oversized published reports.

### Added

- `security/serialized-account-data` is a new rule that finds account records serialised into framework data (`__NEXT_DATA__` and plain-JSON state globals such as `window.__INITIAL_STATE__`): password hashes, plaintext passwords, API keys, one-time codes and session references. Each finding names the JSON field path and the kind of value, and never prints the value. The fix it gives is to serialise an explicit list of public fields and purge cached copies of the page, not only to rotate keys (#2320)
- New advisory rule `security/sequential-resource-ids` flags API endpoints keyed by small sequential integer ids (such as `/api/orders/42`) as IDOR-prone. It reads discovered URLs only, sends no request, and does not flag UUIDs or other opaque ids. (#2322)
- New rule `security/debug-endpoints`: on an `active` or `aggressive` probe run, sends one anonymous `GET` each (skipping robots.txt-disallowed paths unless aggressive) to a short list of debug, config, env, metrics and health paths (`/api/debug`, `/api/config`, `/api/env`, `/metrics`, `/healthz` and others) plus up to five matching same-origin endpoints found in your pages and scripts, and flags each distinct answer that discloses environment variables, configuration secrets, internal hosts, Prometheus metrics or Go expvar state. A bare `{"status":"ok"}` health check is not a finding, and the finding names the endpoint, the class of data and a few field names, never a value (#2323)
- New rule `security/next-data-exposure` requests the `/_next/data` JSON file of up to 10 crawled server-rendered Next.js pages per run (skipping files robots.txt disallows unless probing is `aggressive`), without cookies, and flags tokens, secrets, password hashes and bulk personal data in `pageProps`. It runs only when probing is `active` or `aggressive` (`--probe`, or the default of the `surface` and `full` audit levels) (#2324)
- `security/firebase-open-rules` is a new loud probe (`--probe aggressive`, and the audit must be allowed to request other hosts): it finds the Firebase Realtime Database URL in the site's scripts, plus a Firestore project when the same script holds a Firebase web API key, and makes one anonymous REST read per database and per collection the code queries (at most 2 databases, 2 Firestore projects, 10 collections per project and 25 requests per run). A database or collection that answers data without sign-in is flagged; only top-level key and collection names are read (bounded, and id-like names are counted, not named), never values (#2325)
- New rule `security/unpaginated-api` flags collection API endpoints that return a whole table in one response: a list of full records over a row or size threshold that shows no pagination and ignores limit and page parameters. It probes only when `--probe` is active or aggressive, same origin and GET only, within the shared probe budget, and reports the row count and response size, never a record value (#2326)
- New rule `security/wordpress-exposure`: on a website detected as WordPress, reports usernames exposed by `/wp-json/wp/v2/users` and the `?author=` redirect (aggressive probing only), a served `readme.html` (with the version when it names one), and an enabled `xmlrpc.php`, and explains the brute-force and pingback risk. Requests are read-only `GET`s to the audited origin, capped at four and inside the shared probe budget (#2327)
- New rule `security/http-methods` sends `OPTIONS` to the site root and up to two crawled pages from other top-level sections when probing is active, and flags TRACE, TRACK, PUT, DELETE, PATCH and CONNECT in the Allow header. When TRACE is advertised, one TRACE request confirms whether the server reflects it. No state-changing method is ever sent (#2329)
- New rule `security/exposed-backups`: on an aggressive run (`--probe aggressive` or `--pentest`) it requests backup and temporary copies of crawled server-side files (`page.php.bak`, `page.php~`, `.page.php.swp`, `page.php.old`, `page.bak`, `page.php.zip`) and reports each copy the site serves with its URL and inferred content type (PHP, ASP, JSP or ColdFusion source, a script, an archive, a Vim swap file, an SQL dump and others). Candidates come only from crawled paths on the audited origin, and a catch-all `200` is dropped against a random-name check. It tries 6 sibling names per file for at most 15 files, and sends at most 120 requests per audit (catch-all checks included), inside the shared probe budget (#2330)
- New rule `security/sitemap-sensitive-urls` flags admin, staging, draft, preview, backup, internal, private, uat and debug looking URLs a sitemap lists when they answer (a whole path segment, so `/admin-tools` does not count). On an `active` or `aggressive` probe run it sends one credential-free `GET` to each of up to 10 same-origin ones (skipping robots.txt-disallowed paths unless aggressive), plus one request to a random path to spot a catch-all page, and reports only those that answer 2xx with something other than that catch-all page, so a redirect, 401, 403 or 404 is dropped. A passive run only notes the URLs it did not check (#2331)
- New rule `security/html-comment-exposure` flags HTML comments that hold internal hosts or IPs, exposure notes (TODO, FIXME, password, debug), secrets (redacted in the report) or commented-out script, form and admin markup (#2332)
- New rule `security/info-disclosure` flags stack traces, framework debug pages and database errors shown in crawled 2xx page bodies, quoting a bounded snippet. Error responses are not read yet (#2334)
- Added `security/query-error-fuzz`, an aggressive-probing rule that changes one query value at a time to a fixed list of harmless tokens (a quote, a double quote, `%00`, `[]`, a very large number, a negative number) with GET only, and reports PHP, database or framework error pages the unmodified request did not show (#2335)
- New `security/directory-listing` rule: on an aggressive probe run, requests the parent folders of the scripts, stylesheets, images and fonts the crawl found (up to 20 folders, same origin only) and flags folders where an Apache, nginx, IIS or Tomcat file index is open. A hit needs the server's own index markup and at least two file rows, so a themed 404 or an SPA catch-all page is not reported (#2336)
- `security/get-state-change` flags forms that submit by GET but look state-changing (a delete, pay or logout action path or button text) and one-time code, PIN or card fields sent by GET. Search forms (`role="search"`) are skipped, other search and filter forms are judged by their action path only, and password forms stay with `security/password-form-get` (#2337)
- New rule `security/url-sensitive-params` flags tokens, API keys, passwords, session ids and email addresses in URL query parameters of the page URL, links, form actions and canonical URLs, by parameter name and by secret-shaped value (reusing the leaked-secrets detectors). Credentials fail and personal data warns. Values are never printed. (#2338)
- White-label reports with a valid brand colour now carry it in the markdown and text formats as a `Brand colour` line (bold in markdown), matching the HTML accent and the XML `brand-color` attribute (#2374)
- `squirrel skills list` shows every skill in the squirrelscan/skills catalog (installed skills only, when the catalog can't be reached), and `squirrel skills install <name>` and `squirrel skills install --all` can now install any of them. `squirrel skills update` and `squirrel skills status` cover installed task skills too, and `squirrel skills update --all` also installs the catalog skills you don't have yet. `squirrel skills install` with no names still installs only `squirrelscan` and `audit-website` (#2409)
- Technology detection recognizes 73 more technologies, ported from the MIT-licensed Wappalyzer snapshot: Contentsquare, Clicky, Lucky Orange, Inspectlet, Rewardful, Ezoic, Mediavine, AdThrive, Branch, Qualtrics, Tabby, ManyChat, Ketch, Highcharts, amCharts, Socket.io and others. Each is found by a vendor script host or library file name (in a `<script src>` or an inline loader snippet), and a few also by a stylesheet link or a marker in the page markup (a snippet comment, an SVG description or a meta tag), never by a bare brand word (#2422)
- Attribute more third-party script hosts to their technologies (Ahrefs Web Analytics, DataFast, OpenPanel, StatCounter, Metricool, Apollo.io, impact.com, FirstPromoter, Tolt, HighLevel, Trustindex, Hostinger Reach, Emergent, Google Maps, Google Identity Services, Google Funding Choices, GoDaddy), and widen the HubSpot, Sentry, Webflow, Squarespace, WordPress, PostHog, jQuery, Lemon Squeezy and Shop Pay fingerprints to the hosts they were missing (#2423)
- `security/leaked-secrets` adds 34 patterns for browser-exposed services (136 in all) and names Calendly API token JWTs: Contentful management tokens, Airtable and Typeform personal access tokens, Notion integration tokens, Cloudinary URLs, OneSignal REST keys, PubNub keys, Zapier webhook URLs, Google Cloud service-account key files, Azure SAS tokens and function keys, Sentry organization and user tokens, Intercom access tokens, LaunchDarkly SDK and mobile keys, and Storyblok, Webflow, Squarespace, Mux, Unsplash, Pusher, Uploadcare and Cloudflare Global API keys. Keys built to ship to the browser report under `leaked-secrets-public`, never as a leak: Stripe `pk_test_` keys, PubNub subscribe keys, New Relic browser keys, LaunchDarkly client-side IDs, Pusher app keys and Uploadcare public keys (when the variable name says key or pub and nothing privileged), and Algolia search-only keys (a 32-hex key near `algolia` whose variable name says search and nothing privileged such as admin, secret or write). An Azure SAS URL is graded by what it grants: an expired one, or a read or list only grant on a single blob or file, is informational; any permission beyond read, list and find (write, delete, create and so on) is high; and the rest is medium (#359)

### Changed

- Fix-once lines in the text, markdown, LLM and HTML reports now end with a page-share label (site-wide, template, some pages), and the JSON report (schema 1.32) carries it as `pageShare` (`share`, `label`, `crawledPages`) on fix-once units, where `label` can also be `single page`. A rule declared `findingScope: "page"` no longer gets fix-once lines. The health score is unchanged. (#2405)
- `core/og-tags` now compares `og:type` with the detected page type. `article` on a pricing, contact, legal, listing or home page warns when schema or the URL pattern says so, and reports at info when only the page classifier does. `website` on a blog post reports at info, and so do `og:type` values the Open Graph protocol does not define (#2318)
- `perf/source-maps` confirms each referenced same-origin source map (up to 50 distinct maps per run) with one bounded request when probing is `active` or `aggressive`, and no longer reports a map that answers 404 or 410, or answers 200 with something that does not open like JSON; any other answer, or no probe budget, reports as before (#2333)
- `schema/product` raises an info `product-reviews` check when a JSON-LD Product or ProductGroup has no review or aggregateRating (#2348)
- Five rules that had nothing in scope on a page now say so with a skipped "not applicable" check instead of emitting nothing: `a11y/svg-img-alt` (no visible `svg role="img"` left to judge), `mobile/input-zoom` (no focusable text field), `security/password-form-get` (no form with a password field), `a11y/aria-labels` (no button and no unnamed interactive svg) and `schema/website-search` (no WebSite schema on a page other than the home page). The skipped check is neutral: it does not count toward the score and is not an issue (#2350)
- `ax/archive-indexing` now reports the Wayback Machine result when the Common Crawl lookup fails, and says Common Crawl could not be checked instead of reporting the site as not indexed (and the same the other way round). The archive lookup contract gains an optional `unknown` flag (#2429)
- A site that answers `402 Payment Required` now fails with its own wording: pay per crawl (a `crawler-price`, `crawler-charged` or `crawler-error` header, or an x402 body) says the site charges crawlers and squirrelscan does not pay, and a bare 402 says the plan or account looks paused or unpaid instead of telling you to allowlist the crawler. (#2474)
- A cloud audit whose page limit was lowered by credits now says so in the report, the markdown, text, LLM and XML outputs, the JSON report (`meta.creditClamp`) and the CLI summary: limited by the account's credits or the website's per-audit credit cap, N of M pages. (#2476)
- The skills the MCP server serves are updated to squirrelscan 2.5.1 and audit-website 3.4.1 (#2406)

### Fixed

- Page classification no longer reads `/?p=123`, `/?s=shoes` and other WordPress-style content queries (`page_id`, `cat`, `tag`, `author` and a few more) as the home page in the classifier features. The rules fallback already did (#2314)
- A custom `User-Agent` header (`-H "user-agent: ..."` or `[crawler] headers`) is now also sent by the probe that resolves the start URL's redirects, in the CLI and the MCP `audit_website` tool, and it wins over `[crawler] user_agent`. A firewall that allows only that agent no longer refuses the probe and shrinks the audit to one page. The MCP tool's probe now also honours `[crawler] user_agent`, and the incremental cache keys a page on the agent its request actually sent (#2316)
- `a11y/focus-visible` no longer passes `focus-modern` on a page that sets an element-level `outline: none` and uses `:focus-within` without `:focus-visible`, so the page reports the `focus-outline` warning instead of a contradicting pass (#2344)
- A sitemap URL the host rate limits (429, 430, or a 503 with `Retry-After`) is now listed under the informational `sitemap-unverified` check instead of `sitemap-orphans`, even when the throttled fetch left no stored page. `links/orphan-pages` is skipped rather than warning when any URL was rate limited during the audit, because an unread page may have held the missing inbound link (#2419)
- A published report of a website with many flagged links no longer gets squeezed down to a lower detail tier by link evidence: when the full report is over its size budget, a class whose per-element or per-resource evidence is over 16 KiB has that evidence replaced by an `omitted` marker, so a 25-page report that then fits keeps its issue classes, entity map and page map. A report that fits publishes its evidence whole (#2430)
- `content/duplicate-title` and `content/duplicate-description` no longer count a page whose `rel=canonical` points to a different crawled page, since the canonical already consolidates the two. The target page is still counted, and a canonical that points to a page the crawl never reached hides nothing (#2452)
- An audit whose seed host serves a bot challenge now re-seeds from its `www` or apex twin when the twin answers normally (not on targeted runs). The terminal report prints a `Note:` line and the JSON report carries `seedTwin`, naming the host that was audited and why. When both hosts are challenged the audit is still blocked. The JSON report schema is now 1.31 (#2257)
- The installer on Alpine/musl can now install its missing runtime packages (`libstdc++`, and `openssl` for signed releases) as a non-root user with passwordless sudo, by running `sudo -n apk add`, so signed releases install without a manual step. Root already worked (#2279)
- A default CLI audit now stops requesting scripts and other assets from a host after three slow or failing answers in a row, as `--max-duration` runs already did; `--max-duration` still adds its wall-clock bound on top (#2340)
- Threat-intel feeds that fail to download (a non-2xx status, an unexpected body or a missing key) no longer count as consulted: the provider is skipped, or its last cached list is used when one exists. URLhaus now uses the keyed abuse.ch CSV export and PhishTank requires a key (#2366)
- `content/keyword-stuffing` now takes two kinds of non-copy text out of keyword density, within limits. Product card microcopy (text repeated verbatim across sibling items, such as "Subscription prices plus delivery", when at least three different texts each repeat five or more times) is deducted up to 20% of the page's words and never below half the density threshold. Navigation and menu link text (blocks of at least six links with four or more different, mostly distinct labels, where 85% or more of the text is link text, with or without a menu landmark) is left out of the measured copy, and so is a menu inside the main content. A block that repeats a few anchors still counts, and stuffing in body copy next to a menu still warns (#2444)

### Security

- With the site's own hostnames checked (the CLI default, off when `SQUIRREL_NO_HOST_PINNING` is set or an HTTP proxy is in the environment), the `security/http-to-https` redirect probe and the GraphQL probes (`security/graphql-introspection`, `security/graphql-get-mutations`) now connect to the address the site's name was checked on, and send nothing to a name that resolves to a link-local or cloud metadata address. They used to connect by name without that check (#2315)

### Docs

- The MCP docs now describe both branches of the `run_audit` `confirmation_required` response: `sufficient: true` (show the estimate, call again with `confirm: true`) and `sufficient: false` (relay the cost, balance, reset date and `upgrade_url`, do not retry with `confirm: true`) (#2321)
- The rule pages for 31 more accessibility rules (accesskeys to form-labels) list the check names each rule emits and which clean check clears which problem check (#2344)
- The rule pages for 26 more rules (content) list the check names each rule emits and which clean check clears which problem check (#2346).
- The rule pages for 33 more rules (images and links) list the check names each rule emits and which clean check clears which problem check (#2347)
- The rule pages for the 15 eeat and 25 schema rules list the check names each rule emits and which clean check clears which problem check (#2348)
- REST docs now say a one-off (`ephemeral`) run is hidden from `GET /v1/agent-runs` unless `includeOneOff=true`, and sends no email, creates no notification bell row, opens no tracker issue and fires no webhook (#2353)
- Linked the GEO checker guide from the answer blocks, commerce readiness and WebMCP rule pages (#2373)
- Docs page titles and descriptions now fit search-result limits (titles 30-60 characters and unique, descriptions 70-155), and `make validate` checks them (#2378).
- Eight agent setup pages (Claude Code, Codex, Cursor, ChatGPT, Gemini CLI, GitHub Copilot, Windsurf and opencode) now use `Website audits in <Agent>` titles, descriptions that name the install path and an answer-first opening, with a link to the matching squirrelscan.com guide (#2400)
- New "Skills" section in the developer docs: an overview and one page for each of the 13 squirrelscan agent skills, with install steps, example prompts and links to related rules and guides (#2407)
- Setup guides for Google Antigravity, Hermes Agent, OpenClaw, Grok and Muse Code, and a rewritten GitHub Copilot guide covering VS Code, Visual Studio, GitHub Copilot CLI, the cloud agent, Copilot Studio, Microsoft 365 Copilot and enterprise allowlisting (#2410)

## v0.0.192 (2026-12-08)

This release adds sixteen new security rules, many of them probes that send requests only with probing set to `active` or `aggressive`, a `squirrel skills` catalog of the squirrelscan agent skills, wider technology detection and more leaked-secret patterns, plus fixes for rate-limited crawls, duplicate title and description grouping and oversized published reports.

### Added

- `security/serialized-account-data` is a new rule that finds account records serialised into framework data (`__NEXT_DATA__` and plain-JSON state globals such as `window.__INITIAL_STATE__`): password hashes, plaintext passwords, API keys, one-time codes and session references. Each finding names the JSON field path and the kind of value, and never prints the value. The fix it gives is to serialise an explicit list of public fields and purge cached copies of the page, not only to rotate keys (#2320)
- New advisory rule `security/sequential-resource-ids` flags API endpoints keyed by small sequential integer ids (such as `/api/orders/42`) as IDOR-prone. It reads discovered URLs only, sends no request, and does not flag UUIDs or other opaque ids. (#2322)
- New rule `security/debug-endpoints`: on an `active` or `aggressive` probe run, sends one anonymous `GET` each (skipping robots.txt-disallowed paths unless aggressive) to a short list of debug, config, env, metrics and health paths (`/api/debug`, `/api/config`, `/api/env`, `/metrics`, `/healthz` and others) plus up to five matching same-origin endpoints found in your pages and scripts, and flags each distinct answer that discloses environment variables, configuration secrets, internal hosts, Prometheus metrics or Go expvar state. A bare `{"status":"ok"}` health check is not a finding, and the finding names the endpoint, the class of data and a few field names, never a value (#2323)
- New rule `security/next-data-exposure` requests the `/_next/data` JSON file of up to 10 crawled server-rendered Next.js pages per run (skipping files robots.txt disallows unless probing is `aggressive`), without cookies, and flags tokens, secrets, password hashes and bulk personal data in `pageProps`. It runs only when probing is `active` or `aggressive` (`--probe`, or the default of the `surface` and `full` audit levels) (#2324)
- `security/firebase-open-rules` is a new loud probe (`--probe aggressive`, and the audit must be allowed to request other hosts): it finds the Firebase Realtime Database URL in the site's scripts, plus a Firestore project when the same script holds a Firebase web API key, and makes one anonymous REST read per database and per collection the code queries (at most 2 databases, 2 Firestore projects, 10 collections per project and 25 requests per run). A database or collection that answers data without sign-in is flagged; only top-level key and collection names are read (bounded, and id-like names are counted, not named), never values (#2325)
- New rule `security/unpaginated-api` flags collection API endpoints that return a whole table in one response: a list of full records over a row or size threshold that shows no pagination and ignores limit and page parameters. It probes only when `--probe` is active or aggressive, same origin and GET only, within the shared probe budget, and reports the row count and response size, never a record value (#2326)
- New rule `security/wordpress-exposure`: on a website detected as WordPress, reports usernames exposed by `/wp-json/wp/v2/users` and the `?author=` redirect (aggressive probing only), a served `readme.html` (with the version when it names one), and an enabled `xmlrpc.php`, and explains the brute-force and pingback risk. Requests are read-only `GET`s to the audited origin, capped at four and inside the shared probe budget (#2327)
- New rule `security/http-methods` sends `OPTIONS` to the site root and up to two crawled pages from other top-level sections when probing is active, and flags TRACE, TRACK, PUT, DELETE, PATCH and CONNECT in the Allow header. When TRACE is advertised, one TRACE request confirms whether the server reflects it. No state-changing method is ever sent (#2329)
- New rule `security/exposed-backups`: on an aggressive run (`--probe aggressive` or `--pentest`) it requests backup and temporary copies of crawled server-side files (`page.php.bak`, `page.php~`, `.page.php.swp`, `page.php.old`, `page.bak`, `page.php.zip`) and reports each copy the site serves with its URL and inferred content type (PHP, ASP, JSP or ColdFusion source, a script, an archive, a Vim swap file, an SQL dump and others). Candidates come only from crawled paths on the audited origin, and a catch-all `200` is dropped against a random-name check. It tries 6 sibling names per file for at most 15 files, and sends at most 120 requests per audit (catch-all checks included), inside the shared probe budget (#2330)
- New rule `security/sitemap-sensitive-urls` flags admin, staging, draft, preview, backup, internal, private, uat and debug looking URLs a sitemap lists when they answer (a whole path segment, so `/admin-tools` does not count). On an `active` or `aggressive` probe run it sends one credential-free `GET` to each of up to 10 same-origin ones (skipping robots.txt-disallowed paths unless aggressive), plus one request to a random path to spot a catch-all page, and reports only those that answer 2xx with something other than that catch-all page, so a redirect, 401, 403 or 404 is dropped. A passive run only notes the URLs it did not check (#2331)
- New rule `security/html-comment-exposure` flags HTML comments that hold internal hosts or IPs, exposure notes (TODO, FIXME, password, debug), secrets (redacted in the report) or commented-out script, form and admin markup (#2332)
- New rule `security/info-disclosure` flags stack traces, framework debug pages and database errors shown in crawled 2xx page bodies, quoting a bounded snippet. Error responses are not read yet (#2334)
- Added `security/query-error-fuzz`, an aggressive-probing rule that changes one query value at a time to a fixed list of harmless tokens (a quote, a double quote, `%00`, `[]`, a very large number, a negative number) with GET only, and reports PHP, database or framework error pages the unmodified request did not show (#2335)
- New `security/directory-listing` rule: on an aggressive probe run, requests the parent folders of the scripts, stylesheets, images and fonts the crawl found (up to 20 folders, same origin only) and flags folders where an Apache, nginx, IIS or Tomcat file index is open. A hit needs the server's own index markup and at least two file rows, so a themed 404 or an SPA catch-all page is not reported (#2336)
- `security/get-state-change` flags forms that submit by GET but look state-changing (a delete, pay or logout action path or button text) and one-time code, PIN or card fields sent by GET. Search forms (`role="search"`) are skipped, other search and filter forms are judged by their action path only, and password forms stay with `security/password-form-get` (#2337)
- New rule `security/url-sensitive-params` flags tokens, API keys, passwords, session ids and email addresses in URL query parameters of the page URL, links, form actions and canonical URLs, by parameter name and by secret-shaped value (reusing the leaked-secrets detectors). Credentials fail and personal data warns. Values are never printed. (#2338)
- White-label reports with a valid brand colour now carry it in the markdown and text formats as a `Brand colour` line (bold in markdown), matching the HTML accent and the XML `brand-color` attribute (#2374)
- `squirrel skills list` shows every skill in the squirrelscan/skills catalog (installed skills only, when the catalog can't be reached), and `squirrel skills install <name>` and `squirrel skills install --all` can now install any of them. `squirrel skills update` and `squirrel skills status` cover installed task skills too, and `squirrel skills update --all` also installs the catalog skills you don't have yet. `squirrel skills install` with no names still installs only `squirrelscan` and `audit-website` (#2409)
- Technology detection recognizes 73 more technologies, ported from the MIT-licensed Wappalyzer snapshot: Contentsquare, Clicky, Lucky Orange, Inspectlet, Rewardful, Ezoic, Mediavine, AdThrive, Branch, Qualtrics, Tabby, ManyChat, Ketch, Highcharts, amCharts, Socket.io and others. Each is found by a vendor script host or library file name (in a `<script src>` or an inline loader snippet), and a few also by a stylesheet link or a marker in the page markup (a snippet comment, an SVG description or a meta tag), never by a bare brand word (#2422)
- Attribute more third-party script hosts to their technologies (Ahrefs Web Analytics, DataFast, OpenPanel, StatCounter, Metricool, Apollo.io, impact.com, FirstPromoter, Tolt, HighLevel, Trustindex, Hostinger Reach, Emergent, Google Maps, Google Identity Services, Google Funding Choices, GoDaddy), and widen the HubSpot, Sentry, Webflow, Squarespace, WordPress, PostHog, jQuery, Lemon Squeezy and Shop Pay fingerprints to the hosts they were missing (#2423)
- `security/leaked-secrets` adds 34 patterns for browser-exposed services (136 in all) and names Calendly API token JWTs: Contentful management tokens, Airtable and Typeform personal access tokens, Notion integration tokens, Cloudinary URLs, OneSignal REST keys, PubNub keys, Zapier webhook URLs, Google Cloud service-account key files, Azure SAS tokens and function keys, Sentry organization and user tokens, Intercom access tokens, LaunchDarkly SDK and mobile keys, and Storyblok, Webflow, Squarespace, Mux, Unsplash, Pusher, Uploadcare and Cloudflare Global API keys. Keys built to ship to the browser report under `leaked-secrets-public`, never as a leak: Stripe `pk_test_` keys, PubNub subscribe keys, New Relic browser keys, LaunchDarkly client-side IDs, Pusher app keys and Uploadcare public keys (when the variable name says key or pub and nothing privileged), and Algolia search-only keys (a 32-hex key near `algolia` whose variable name says search and nothing privileged such as admin, secret or write). An Azure SAS URL is graded by what it grants: an expired one, or a read or list only grant on a single blob or file, is informational; any permission beyond read, list and find (write, delete, create and so on) is high; and the rest is medium (#359)

### Changed

- Fix-once lines in the text, markdown, LLM and HTML reports now end with a page-share label (site-wide, template, some pages), and the JSON report (schema 1.32) carries it as `pageShare` (`share`, `label`, `crawledPages`) on fix-once units, where `label` can also be `single page`. A rule declared `findingScope: "page"` no longer gets fix-once lines. The health score is unchanged. (#2405)
- `core/og-tags` now compares `og:type` with the detected page type. `article` on a pricing, contact, legal, listing or home page warns when schema or the URL pattern says so, and reports at info when only the page classifier does. `website` on a blog post reports at info, and so do `og:type` values the Open Graph protocol does not define (#2318)
- `perf/source-maps` confirms each referenced same-origin source map (up to 50 distinct maps per run) with one bounded request when probing is `active` or `aggressive`, and no longer reports a map that answers 404 or 410, or answers 200 with something that does not open like JSON; any other answer, or no probe budget, reports as before (#2333)
- `schema/product` raises an info `product-reviews` check when a JSON-LD Product or ProductGroup has no review or aggregateRating (#2348)
- Five rules that had nothing in scope on a page now say so with a skipped "not applicable" check instead of emitting nothing: `a11y/svg-img-alt` (no visible `svg role="img"` left to judge), `mobile/input-zoom` (no focusable text field), `security/password-form-get` (no form with a password field), `a11y/aria-labels` (no button and no unnamed interactive svg) and `schema/website-search` (no WebSite schema on a page other than the home page). The skipped check is neutral: it does not count toward the score and is not an issue (#2350)
- `ax/archive-indexing` now reports the Wayback Machine result when the Common Crawl lookup fails, and says Common Crawl could not be checked instead of reporting the site as not indexed (and the same the other way round). The archive lookup contract gains an optional `unknown` flag (#2429)
- A site that answers `402 Payment Required` now fails with its own wording: pay per crawl (a `crawler-price`, `crawler-charged` or `crawler-error` header, or an x402 body) says the site charges crawlers and squirrelscan does not pay, and a bare 402 says the plan or account looks paused or unpaid instead of telling you to allowlist the crawler. (#2474)
- A cloud audit whose page limit was lowered by credits now says so in the report, the markdown, text, LLM and XML outputs, the JSON report (`meta.creditClamp`) and the CLI summary: limited by the account's credits or the website's per-audit credit cap, N of M pages. (#2476)
- The skills the MCP server serves are updated to squirrelscan 2.5.1 and audit-website 3.4.1 (#2406)

### Fixed

- Page classification no longer reads `/?p=123`, `/?s=shoes` and other WordPress-style content queries (`page_id`, `cat`, `tag`, `author` and a few more) as the home page in the classifier features. The rules fallback already did (#2314)
- A custom `User-Agent` header (`-H "user-agent: ..."` or `[crawler] headers`) is now also sent by the probe that resolves the start URL's redirects, in the CLI and the MCP `audit_website` tool, and it wins over `[crawler] user_agent`. A firewall that allows only that agent no longer refuses the probe and shrinks the audit to one page. The MCP tool's probe now also honours `[crawler] user_agent`, and the incremental cache keys a page on the agent its request actually sent (#2316)
- `a11y/focus-visible` no longer passes `focus-modern` on a page that sets an element-level `outline: none` and uses `:focus-within` without `:focus-visible`, so the page reports the `focus-outline` warning instead of a contradicting pass (#2344)
- A sitemap URL the host rate limits (429, 430, or a 503 with `Retry-After`) is now listed under the informational `sitemap-unverified` check instead of `sitemap-orphans`, even when the throttled fetch left no stored page. `links/orphan-pages` is skipped rather than warning when any URL was rate limited during the audit, because an unread page may have held the missing inbound link (#2419)
- A published report of a website with many flagged links no longer gets squeezed down to a lower detail tier by link evidence: when the full report is over its size budget, a class whose per-element or per-resource evidence is over 16 KiB has that evidence replaced by an `omitted` marker, so a 25-page report that then fits keeps its issue classes, entity map and page map. A report that fits publishes its evidence whole (#2430)
- `content/duplicate-title` and `content/duplicate-description` no longer count a page whose `rel=canonical` points to a different crawled page, since the canonical already consolidates the two. The target page is still counted, and a canonical that points to a page the crawl never reached hides nothing (#2452)
- An audit whose seed host serves a bot challenge now re-seeds from its `www` or apex twin when the twin answers normally (not on targeted runs). The terminal report prints a `Note:` line and the JSON report carries `seedTwin`, naming the host that was audited and why. When both hosts are challenged the audit is still blocked. The JSON report schema is now 1.31 (#2257)
- The installer on Alpine/musl can now install its missing runtime packages (`libstdc++`, and `openssl` for signed releases) as a non-root user with passwordless sudo, by running `sudo -n apk add`, so signed releases install without a manual step. Root already worked (#2279)
- A default CLI audit now stops requesting scripts and other assets from a host after three slow or failing answers in a row, as `--max-duration` runs already did; `--max-duration` still adds its wall-clock bound on top (#2340)
- Threat-intel feeds that fail to download (a non-2xx status, an unexpected body or a missing key) no longer count as consulted: the provider is skipped, or its last cached list is used when one exists. URLhaus now uses the keyed abuse.ch CSV export and PhishTank requires a key (#2366)
- `content/keyword-stuffing` now takes two kinds of non-copy text out of keyword density, within limits. Product card microcopy (text repeated verbatim across sibling items, such as "Subscription prices plus delivery", when at least three different texts each repeat five or more times) is deducted up to 20% of the page's words and never below half the density threshold. Navigation and menu link text (blocks of at least six links with four or more different, mostly distinct labels, where 85% or more of the text is link text, with or without a menu landmark) is left out of the measured copy, and so is a menu inside the main content. A block that repeats a few anchors still counts, and stuffing in body copy next to a menu still warns (#2444)

### Security

- With the site's own hostnames checked (the CLI default, off when `SQUIRREL_NO_HOST_PINNING` is set or an HTTP proxy is in the environment), the `security/http-to-https` redirect probe and the GraphQL probes (`security/graphql-introspection`, `security/graphql-get-mutations`) now connect to the address the site's name was checked on, and send nothing to a name that resolves to a link-local or cloud metadata address. They used to connect by name without that check (#2315)

### Docs

- The MCP docs now describe both branches of the `run_audit` `confirmation_required` response: `sufficient: true` (show the estimate, call again with `confirm: true`) and `sufficient: false` (relay the cost, balance, reset date and `upgrade_url`, do not retry with `confirm: true`) (#2321)
- The rule pages for 31 more accessibility rules (accesskeys to form-labels) list the check names each rule emits and which clean check clears which problem check (#2344)
- The rule pages for 26 more rules (content) list the check names each rule emits and which clean check clears which problem check (#2346).
- The rule pages for 33 more rules (images and links) list the check names each rule emits and which clean check clears which problem check (#2347)
- The rule pages for the 15 eeat and 25 schema rules list the check names each rule emits and which clean check clears which problem check (#2348)
- REST docs now say a one-off (`ephemeral`) run is hidden from `GET /v1/agent-runs` unless `includeOneOff=true`, and sends no email, creates no notification bell row, opens no tracker issue and fires no webhook (#2353)
- Linked the GEO checker guide from the answer blocks, commerce readiness and WebMCP rule pages (#2373)
- Docs page titles and descriptions now fit search-result limits (titles 30-60 characters and unique, descriptions 70-155), and `make validate` checks them (#2378).
- Eight agent setup pages (Claude Code, Codex, Cursor, ChatGPT, Gemini CLI, GitHub Copilot, Windsurf and opencode) now use `Website audits in <Agent>` titles, descriptions that name the install path and an answer-first opening, with a link to the matching squirrelscan.com guide (#2400)
- New "Skills" section in the developer docs: an overview and one page for each of the 13 squirrelscan agent skills, with install steps, example prompts and links to related rules and guides (#2407)
- Setup guides for Google Antigravity, Hermes Agent, OpenClaw, Grok and Muse Code, and a rewritten GitHub Copilot guide covering VS Code, Visual Studio, GitHub Copilot CLI, the cloud agent, Copilot Studio, Microsoft 365 Copilot and enterprise allowlisting (#2410)

## v0.0.191 (2026-11-26)

This release is signed with the squirrelscan release key, key id 3d10cf3775665622. If `squirrel self update` from 0.0.189 or earlier fails with ATTESTATION_FAILED (only when the GitHub CLI is logged in), re-run the install one-liner once (`curl -fsSL https://install.squirrelscan.com | bash`). It rolls up v0.0.191-beta.1 and v0.0.191-beta.2, with the new `security/csp-violations` rule, wider `security/leaked-secrets` coverage and shared components no longer sinking scores as the headline changes.

### Added

- `security/leaked-secrets` reads the places a repository scanner cannot see: HTML comments (location `html-comment`), framework server-side data payloads such as Next.js `__NEXT_DATA__`, Nuxt `__NUXT__`, Remix `__remixContext` and SvelteKit `__sveltekit_*` (location `framework-payload`, with the framework and its loader named in the finding), the original sources inside same-origin source maps (`source-map`), and same-origin config endpoints a bundle fetches by literal URL (`config-endpoint`). Source maps and config endpoints cost at most 10 extra requests per audit, one per URL, on the audit's fetch budget, and a cross-origin URL is never requested (#362)
- `security/csp` now says whether the policy would contain a compromised third-party script on a page that loads one: `csp-connect-unrestricted` warns when script can send data to any host (no restricting `connect-src` or `default-src`, or one with `*` or a scheme such as `https:`), `csp-strict-dynamic-third-party` notes that `'strict-dynamic'` trusts scripts vendors insert, `csp-no-reporting` notes an enforced policy with no `report-to` or `report-uri`, and `csp-unsafe-scripts` names the vendor scripts `'unsafe-eval'` exposes (#2087)
- A failed `squirrel self update`, or a failed update accepted at the startup prompt, now reports one bounded error code to telemetry (`self_update:<CODE>`, fixed message, no URLs or paths). Telemetry opt-outs apply as before. (#2243)
- New rule `security/csp-violations` reports what the browser actually blocked under a page's Content-Security-Policy during a rendered crawl, grouped by blocked host and directive, with the host to add. A blocked analytics, ads, payments, captcha, form or booking vendor is an error. Plain HTTP pages are skipped with a reason, and rendered pages whose renderer did not record violations are listed as not checked, never passed. (#425)

### Changed

- Scores: the issue-density penalty now pools the findings that component evidence marks as one shared element (such as a header logo link repeated on every page) and caps the pool, per score, at the weight of one failing element, however many pages or shared findings it holds, so shared components can no longer sink the overall score. Scores move for audits with repeated chrome findings, and the report's adjustment line says how much of the density penalty came from shared components (#2256)
- `squirrel auth login` and `squirrel setup` (when signed in) now end with a plain-text pointer to the dashboard at https://app.squirrelscan.com to finish onboarding (#4976)
- Rendered cloud audits now start checking a page as soon as its cloud data is ready, instead of waiting for the cloud step to finish across the whole crawl, so rules run earlier on pages that are already prefetched. (#2121)

### Fixed

- `a11y/identical-links-same-purpose` no longer reports links whose visible text is missing from their aria-label, which `a11y/label-content-name-mismatch` already flags, so one defect gives one finding (#2226)
- A link written without a scheme (`example.org/a`) is now shown masked in reports as `example.org/a` instead of a bare `…` (#2281)
- `squirrel self update` no longer says a binary "was not built by the release workflow" when an attestation check fails, and every attestation or signature failure now names the recovery step (re-run the install one-liner) and links the docs (#2284)
- `security/cookie-flags`: there is one `cookie-httponly` check again. A session-like cookie without `HttpOnly` on a page that loads third-party scripts is `cookie-httponly` at fail, any other cookie without `HttpOnly` is `cookie-httponly` at warn, so a cookie that moves from warn to fail is one finding getting worse and keeps its first-seen date. 0.0.191-beta.1 shipped a separate `cookie-httponly-third-party-scripts` check name, so a beta user's local store will see that check disappear and `cookie-httponly` return at fail on the next audit (#2298)
- A merged `cookie-httponly` finding no longer states fewer cookies than the items it lists when pages each list different cookies; the count reads as a range up to the merged items. (#2300)
- Partial re-audits now score the same as full audits for findings that repeat as shared components on carried pages, including findings with several items (#2301, #2304).
- `security/supabase-rls` and `reliability/broken-forms` now read an explicit "this audit may request other hosts" flag instead of inferring it from the external link results, so `security/supabase-rls` runs in the normal pass and is no longer capped by the late link-check deadline on aggressive runs with a time limit (#2109)
- A crawl whose only page is a 2xx bot-challenge or empty-shell document (no doctype or `<html>`, or generic "checking your browser" wording) is now reported as `blocked` with no score, the same as a hard block, instead of a normal-looking health score (#2250).
- `squirrel crawl` no longer shows the project-name prompt when stdin or stdout is not a TTY, so piped and scripted runs no longer hang (#2263)

### Security

- `security/leaked-secrets` now masks a secret that sits in the URL a finding names, such as a key in a script's query string or a token in a path segment, so the report no longer prints it in plain text. Labels, affected pages, occurrences and the lists of unread scripts all show it as a short prefix and suffix around an ellipsis, in every report format (#2270)
- `security/cookie-flags` and `security/token-storage` now rate a finding one step higher, from warning to failure, when the page loads scripts from another domain, and name up to five of those script hosts, since any script on the page can read a cookie without `HttpOnly` or a token in web storage. `security/cookie-flags` raises only session-like cookies, as `cookie-httponly` at fail. Pages with no third-party script report as before (#2089)

### Docs

- The rule pages for 42 more rules (crawl and security) list the check names each rule emits and which clean check clears which problem check (#2218).
- The rule pages for 38 more rules (ax, core and url) list the check names each rule emits and which clean check clears which problem check (#2218).
- The telemetry FAQ and `self` docs now say a failed `squirrel self update` also sends the error category's fixed one-line description, never the raw error text. (#2243)
## v0.0.191-beta.2 (2026-11-25)

### Added

- `security/leaked-secrets` reads the places a repository scanner cannot see: HTML comments (location `html-comment`), framework server-side data payloads such as Next.js `__NEXT_DATA__`, Nuxt `__NUXT__`, Remix `__remixContext` and SvelteKit `__sveltekit_*` (location `framework-payload`, with the framework and its loader named in the finding), the original sources inside same-origin source maps (`source-map`), and same-origin config endpoints a bundle fetches by literal URL (`config-endpoint`). Source maps and config endpoints cost at most 10 extra requests per audit, one per URL, on the audit's fetch budget, and a cross-origin URL is never requested (#362)

### Changed

- Scores: the issue-density penalty now pools the findings that component evidence marks as one shared element (such as a header logo link repeated on every page) and caps the pool, per score, at the weight of one failing element, however many pages or shared findings it holds, so shared components can no longer sink the overall score. Scores move for audits with repeated chrome findings, and the report's adjustment line says how much of the density penalty came from shared components (#2256)
- `squirrel auth login` and `squirrel setup` (when signed in) now end with a plain-text pointer to the dashboard at https://app.squirrelscan.com to finish onboarding (#4976)

### Fixed

- `a11y/identical-links-same-purpose` no longer reports links whose visible text is missing from their aria-label, which `a11y/label-content-name-mismatch` already flags, so one defect gives one finding (#2226)
- A link written without a scheme (`example.org/a`) is now shown masked in reports as `example.org/a` instead of a bare `…` (#2281)
- `squirrel self update` no longer says a binary "was not built by the release workflow" when an attestation check fails, and every attestation or signature failure now names the recovery step (re-run the install one-liner) and links the docs (#2284)
- `security/cookie-flags`: there is one `cookie-httponly` check again. A session-like cookie without `HttpOnly` on a page that loads third-party scripts is `cookie-httponly` at fail, any other cookie without `HttpOnly` is `cookie-httponly` at warn, so a cookie that moves from warn to fail is one finding getting worse and keeps its first-seen date. 0.0.191-beta.1 shipped a separate `cookie-httponly-third-party-scripts` check name, so a beta user's local store will see that check disappear and `cookie-httponly` return at fail on the next audit (#2298)
- A merged `cookie-httponly` finding no longer states fewer cookies than the items it lists when pages each list different cookies; the count reads as a range up to the merged items. (#2300)
- Partial re-audits now score the same as full audits for findings that repeat as shared components on carried pages, including findings with several items (#2301, #2304).

### Security

- `security/leaked-secrets` now masks a secret that sits in the URL a finding names, such as a key in a script's query string or a token in a path segment, so the report no longer prints it in plain text. Labels, affected pages, occurrences and the lists of unread scripts all show it as a short prefix and suffix around an ellipsis, in every report format (#2270)

### Docs

- The rule pages for 42 more rules (crawl and security) list the check names each rule emits and which clean check clears which problem check (#2218).

## v0.0.191-beta.1 (2026-11-23)

### Added

- `security/csp` now says whether the policy would contain a compromised third-party script on a page that loads one: `csp-connect-unrestricted` warns when script can send data to any host (no restricting `connect-src` or `default-src`, or one with `*` or a scheme such as `https:`), `csp-strict-dynamic-third-party` notes that `'strict-dynamic'` trusts scripts vendors insert, `csp-no-reporting` notes an enforced policy with no `report-to` or `report-uri`, and `csp-unsafe-scripts` names the vendor scripts `'unsafe-eval'` exposes (#2087)
- A failed `squirrel self update`, or a failed update accepted at the startup prompt, now reports one bounded error code to telemetry (`self_update:<CODE>`, fixed message, no URLs or paths). Telemetry opt-outs apply as before. (#2243)
- New rule `security/csp-violations` reports what the browser actually blocked under a page's Content-Security-Policy during a rendered crawl, grouped by blocked host and directive, with the host to add. A blocked analytics, ads, payments, captcha, form or booking vendor is an error. Plain HTTP pages are skipped with a reason, and rendered pages whose renderer did not record violations are listed as not checked, never passed. (#425)

### Changed

- Rendered cloud audits now start checking a page as soon as its cloud data is ready, instead of waiting for the cloud step to finish across the whole crawl, so rules run earlier on pages that are already prefetched. (#2121)

### Fixed

- `security/supabase-rls` and `reliability/broken-forms` now read an explicit "this audit may request other hosts" flag instead of inferring it from the external link results, so `security/supabase-rls` runs in the normal pass and is no longer capped by the late link-check deadline on aggressive runs with a time limit (#2109)
- A crawl whose only page is a 2xx bot-challenge or empty-shell document (no doctype or `<html>`, or generic "checking your browser" wording) is now reported as `blocked` with no score, the same as a hard block, instead of a normal-looking health score (#2250).
- `squirrel crawl` no longer shows the project-name prompt when stdin or stdout is not a TTY, so piped and scripted runs no longer hang (#2263)

### Security

- `security/cookie-flags` and `security/token-storage` now rate a finding one step higher, from warning to failure, when the page loads scripts from another domain, and name up to five of those script hosts, since any script on the page can read a cookie without `HttpOnly` or a token in web storage. `security/cookie-flags` raises only session-like cookies, in a new `cookie-httponly-third-party-scripts` check. Pages with no third-party script report as before (#2089)

### Docs

- The rule pages for 38 more rules (ax, core and url) list the check names each rule emits and which clean check clears which problem check (#2218).
- The telemetry FAQ and `self` docs now say a failed `squirrel self update` also sends the error category's fixed one-line description, never the raw error text. (#2243)

## v0.0.190 (2026-11-22)

This release is signed with the squirrelscan release key, key id 3d10cf3775665622. If `squirrel self update` from 0.0.189 or earlier fails with ATTESTATION_FAILED (only when the GitHub CLI is logged in), re-run the install one-liner once (`curl -fsSL https://install.squirrelscan.com | bash`). It rolls up v0.0.190-beta.1 and v0.0.190-beta.2, with key-signed releases, the stale-HTML re-audit fix and em-dash-free output as the headline changes.

### Added

- Smart-audit reports state, per rule check, how many pages held an open finding going in, how many this run re-checked and how many stayed carried (`meta.coverage.findings`), and the requested page set when one is given (`meta.coverage.requested`), so a consumer can decide whether an issue may resolve after a partial re-audit. JSON schema 1.30. (#2079)
- `squirrel audit --target-url` accepts `--compare-url` (repeatable): a comparison set fetched once next to the targets, so `content/duplicate-description` and `crawl/schema-noindex-conflict` run over those pages instead of skipping with `targeted-run`. Every other site rule is reported as not checked. (#2096)

### Changed

- CLI output and rule messages no longer contain em dashes; they use a colon, comma or parentheses instead, and a guard test keeps them out. (#2211)
- The console report labels its counts: section headers count findings ("3 warning findings") and the Group and Category Breakdown count checks ("Category Breakdown (checks):"), so the numbers no longer read as a contradiction. (#2212)
- `schema/entity-publisher-mismatch` now says "two entities share the name X" and names both `@id`s when the publisher and the primary organization have the same name, instead of calling the publisher "not the primary organization" (#2227).
- `security/form-captcha` recognises honeypot fields: a public form whose only protection is a hidden decoy input with `tabindex="-1"` and `autocomplete="off"` now reports as info naming the honeypot instead of a warning. (#2228)
- A targeted audit (`squirrel audit --target-url`) now runs the site rules that can be judged from the listed pages alone: `links/broken-links`, `links/broken-anchors` and `links/broken-external-links` report broken links on the listed pages, `security/leaked-secrets` scans those pages and the scripts they load, and `security/csp`, `security/hsts` and `security/x-frame-options` judge each listed page's own response headers, each finding naming the pages it was read from. The links on the listed pages are status-checked again, each target once and nothing else: the internal link check sends its HEAD control to a listed page instead of the start URL, and external link checks follow the run's level and `--external-links` / `--no-external-links` (the note that `--external-links` is ignored is gone, and `meta.auditLevel.settings.externalLinks` is the run's real setting). Rules that need the whole site (orphan pages, sitemap coverage, duplicates across pages) still skip with `targeted-run`. `squirrel report --diff` lists a site finding that names no page as not compared, with the new reason `targeted-run`, instead of counting it fixed after a targeted run. The scan line now reads "rules that need the whole site were not run". (#1778)
- Correction to an earlier release note: the rule cache adds under 3% of CPU time on a cold run for typical sites (measured at +2.2% on squirrelscan.com and +0.6% on docs.squirrelscan.com), rather than the earlier cost being gone entirely. Very large pages are still being measured in #2206. (#1971)
- `security/supabase-rls` waives an intentionally public table by its bare name: `[[ignore]]` with `items = ["posts"]` waives the `posts` table in every project. Each finding item is now labelled with the table name alone, with the row count beside it, and the fail message no longer lists table names, so a waived table no longer appears in it (#2103)
- `security/supabase-rls` now probes up to 30 tables per Supabase project and 40 per audit (was 8 and 10), picks them in a fixed name order so the same site probes the same tables on every run, and says how many tables were checked and how many were left unchecked in a not-checked result and in a fail that did not reach every table (#2104)
- `a11y/paste-inputs` now reports paste blocking on password and one-time-code fields only (`type="password"`, or `autocomplete` of `current-password`, `new-password` or `one-time-code`) and maps to WCAG 2.2 success criterion 3.3.8 Accessible Authentication (Minimum), so `--wcag-level AA` keeps it. Paste, copy or cut blocking on other fields, and copy or cut blocking on password fields, is no longer reported. (#2106)
- `crawl/server-errors` now reports each 5xx page as its own finding, so findings store, compare and resolve per page: a page that recovers resolves while other pages still fail, and a page the crawl did not fetch keeps its open finding (#2130).
- Team is now a flat plan: $89 a month or $890 a year for 15,000 pooled credits, with unlimited members and no seat charge. Per-seat Team subscriptions keep their price, seats and credits (#2148).

### Fixed

- `a11y/duplicate-id-aria` no longer errors on a missing `aria-controls` or `aria-owns` target of a collapsed disclosure (`aria-expanded="false"`) or `aria-haspopup` trigger. Missing ids now read "ARIA reference to a missing id", separate from duplicated ids; a missing `aria-labelledby` or `aria-describedby` target stays an error and other missing targets are a warning. (#2224)
- `crawl/sitemap-domain` no longer flags URLs from a sitemap declared in robots.txt on another host (or its child sitemaps), and its messages say whether the sitemap was robots-declared. (#2225)
- `squirrel analyze` no longer counts warnings from advisory rules in its warning total, so its totals match the audit report, and it prints a line saying why the totals can still differ slightly (#2213).
- `a11y/aria-command-name` no longer flags a link or button named by a child `svg role="img"` with `aria-label` or `aria-labelledby` (#2223).
- Re-audits no longer reuse a stored page for up to a day when a site sends CDN cache headers (`s-maxage`, `stale-while-revalidate`): the crawler ignores `s-maxage` and revalidates stale pages with a conditional request (#2229).
- A leaking current-user endpoint such as `/api/me` is now always reported exactly once. `security/unauthenticated-api` reports every endpoint it finds, and squirrel keeps one finding per endpoint after the site rules finish: the `security/auth-endpoint-disclosure` finding when that rule reported the endpoint, otherwise the `security/unauthenticated-api` one. Before, an endpoint handed to `security/auth-endpoint-disclosure` lost its finding when that rule threw an error or ran past its time budget. (#2082) For JSON consumers: the `deferredToAuth` detail on the `security/unauthenticated-api` clean row is replaced by `reportedBy` and `reportedElsewhere`.
- A password, password hash or secret field that both `security/json-sensitive-fields` and `security/auth-endpoint-disclosure` find on a current-user or session endpoint such as `/api/account` is now reported once, by `security/auth-endpoint-disclosure`, and the endpoint is requested once per audit. Each rule reports on its own, and after the site rules finish squirrel drops only the overlapping field from `security/json-sensitive-fields`, which keeps its other fields, such as card numbers and access tokens. (#2083)
- Console output: correct singular counts ("1 error", "1 warning"), the `analyze` Config line printed above the spinner instead of onto it, `squirrel entities` listing every entity the "no @id" count includes with unnamed entities printed once, and the `--probe aggressive` hint shown once in the exposed files note (#2086).
- links/anchor-mismatch no longer flags links on translated stores: inflected anchor words ("Sadler" for "cykelsadel"), trailing counts ("Shoes (15)") and locale prefixes in the target path ("/da-dk/") are matched correctly (#2092).
- Fixed the date column in the `squirrel report` list running into the Pages column. (#2095)
- Re-audits that crawl only part of a site no longer count a check that was skipped on a carried-over page (for example `perf/ttfb` with no timing data) as a pass: the page row records what its last crawl could not evaluate, in the cloud and in the CLI's local store, so the carried page scores as it did in the full audit (#2099).
- `squirrel report --input` now keeps `meta.partialAudit` from the saved report and publishes with it, so a partial audit is no longer republished as complete. (#2102)
- `a11y/color-contrast` now holds large text (18pt, or 14pt bold) to the WCAG 3:1 ratio instead of 4.5:1, so large headings and buttons are no longer flagged when they pass (#2105).
- a11y/reduced-motion counts a reduced-motion rule as handling only for the selectors it covers, or for the whole page when it is a global reset (`*`, `html`, `body`, `:root`), so a library stylesheet such as Font Awesome 6 no longer hides a page's own motion; a motion library's own reduce rule (`[data-aos]`, `.animate__animated`, `.animated`) still handles that library. Matching is by element, not selector text, so Tailwind's `motion-reduce:animate-none` on an `animate-spin` element and animate.css infinite animations covered by the library's reduce rule no longer warn, and a reduce rule for `.Spin` no longer clears `.spin` (#2111)
- The `a11y/zoom-disabled` rule page and solution now say WCAG 1.4.4 requires 200% text resize and that the `maximum-scale` cutoff of 5 is the Lighthouse threshold. Rules with no WCAG criterion can now list related criteria as links on their rule page. (#2115)
- Quick crawls now fetch the start URL when the sitemap lists it past maxPages, so home-page-unreachable no longer fires falsely. (#2127)
- Rules near-duplicate, conversion-path and commerce-readiness report a coded gap (or keep a stored finding open) for input they did not fully check (#2134)
- `squirrel entities` no longer fails or bloats on sites with very large entity maps: stored references per page and edges per source are capped at 1000, and a corrupt references row is skipped with a warning instead of aborting the command (#2135).
- An audit whose config `[rules]` selection plus the WCAG level leaves zero rules to run is now refused before the crawl starts, instead of crawling the site and reporting an empty audit (#2110).
- Local incremental re-audit totals and score now count carried findings in the full audit's check units. (#2159)
- **A sourced `install.sh` no longer sends failure reports, and a report with no message names what failed.** Test harnesses and wrappers that source the script were reporting made-up failures as real install failures. A failure with no message now says which command failed, on which line, how the script was run and which bash ran it, and a curl exit code is only blamed on curl when a request was made (repo#5020).
- `install.sh` now provides `openssl` on Alpine/musl (as root, with `apk`, next to `libstdc++`), so signed releases install on a bare Alpine image. On other Linux systems without `openssl` or a logged-in `gh`, the signed-release error names the fix (`apt-get install -y openssl`, `dnf install openssl` or `apk add openssl`, the line for your distro first). It never runs a package manager for you outside Alpine.

### Security

- `install.sh`, `install.ps1` and `squirrel self update` accept a release signed by a pinned squirrelscan release key (ECDSA P-256, checked with `openssl`, .NET and WebCrypto) as well as one with a GitHub build attestation. A signature from an unpinned or revoked key, or one that does not verify, stops the install even if an attestation would pass. From `first_signed_version` up, sha256 alone is never accepted: a missing `.sig` with no verifiable attestation is a hard failure, with or without `gh`. The current key, id 3d10cf3775665622, is pinned, and this release is the first one signed with it ([docs](https://docs.squirrelscan.com/install#verifying-a-release)) (squirrelscan/repo#5032)

### Docs

- The agent skills served over MCP (the `io.modelcontextprotocol/skills` extension of `squirrel mcp` and the hosted server) now carry audit-website 3.3 and squirrelscan 2.4: hosted `run_audit` accepts `refresh: true` to re-audit after a deploy.
- The rule pages for 39 more rules (adblock, ai, analytics, i18n, integrity, legal, local, mobile, reliability, social and video) list the check names each rule emits and which clean check clears which problem check (#2218).
- The `squirrel report` help says issues are available in squirrelscan cloud, and the MCP docs state that the old issue fields `rule_id`, `occurrences` and `affected_pages` are kept with no removal planned, with `covered_findings` as their replacement (#2031)
- The agent skills served over MCP (the `io.modelcontextprotocol/skills` extension of `squirrel mcp` and the hosted server) now point firewall and connection reset troubleshooting at the new firewall guide, and carry squirrelscan 2.3 (#2141).
- A new guide, Firewalls, bot protection and custom headers, shows each firewall, WAF, access gateway and bot protection exception for cloud, CLI and MCP audits side by side, with header scoping and the fix for sites that reset browser-like clients (#2141).
- Docs prices no longer render as LaTeX math on the cloud team, credits, CLI credits and FAQ pages, and `make validate` now fails on unescaped currency amounts (#2204)

## v0.0.190-beta.2 (2026-11-22)

This release is signed with the squirrelscan release key, key id 3d10cf3775665622. If you are logged in to `gh` and on 0.0.189 or older, run the install one-liner once (`curl -fsSL https://install.squirrelscan.com | bash`), or run `env -u GH_TOKEN -u GITHUB_TOKEN GH_CONFIG_DIR=$(mktemp -d) squirrel self update`, because older CLIs only accept GitHub attestations. Re-audits no longer reuse a stored copy of a page for up to a day when the site sends CDN cache headers (#2229).

### Added

- Smart-audit reports state, per rule check, how many pages held an open finding going in, how many this run re-checked and how many stayed carried (`meta.coverage.findings`), and the requested page set when one is given (`meta.coverage.requested`), so a consumer can decide whether an issue may resolve after a partial re-audit. JSON schema 1.30. (#2079)

### Changed

- CLI output and rule messages no longer contain em dashes; they use a colon, comma or parentheses instead, and a guard test keeps them out. (#2211)
- The console report labels its counts: section headers count findings ("3 warning findings") and the Group and Category Breakdown count checks ("Category Breakdown (checks):"), so the numbers no longer read as a contradiction. (#2212)
- `schema/entity-publisher-mismatch` now says "two entities share the name X" and names both `@id`s when the publisher and the primary organization have the same name, instead of calling the publisher "not the primary organization" (#2227).
- `security/form-captcha` recognises honeypot fields: a public form whose only protection is a hidden decoy input with `tabindex="-1"` and `autocomplete="off"` now reports as info naming the honeypot instead of a warning. (#2228)

### Fixed

- `squirrel analyze` no longer counts warnings from advisory rules in its warning total, so its totals match the audit report, and it prints a line saying why the totals can still differ slightly (#2213).
- `a11y/aria-command-name` no longer flags a link or button named by a child `svg role="img"` with `aria-label` or `aria-labelledby` (#2223).
- Re-audits no longer reuse a stored page for up to a day when a site sends CDN cache headers (`s-maxage`, `stale-while-revalidate`): the crawler ignores `s-maxage` and revalidates stale pages with a conditional request (#2229).

### Docs

- The rule pages for 39 more rules (adblock, ai, analytics, i18n, integrity, legal, local, mobile, reliability, social and video) list the check names each rule emits and which clean check clears which problem check (#2218).

## v0.0.190-beta.1 (2026-11-21)

This release is signed with the squirrelscan release key, key id 3d10cf3775665622, instead of a GitHub attestation. If you are logged in to `gh` and on 0.0.189 or older, run the install one-liner once (`curl -fsSL https://install.squirrelscan.com | bash`), or run `env -u GH_TOKEN -u GITHUB_TOKEN GH_CONFIG_DIR=$(mktemp -d) squirrel self update`, because older CLIs only accept GitHub attestations. The token variables are unset because either one would still authenticate `gh`. Everyone else is unaffected. Signed installs on Linux need `openssl` or a logged-in `gh`; the installer adds openssl itself on Alpine when run as root. npm has no provenance attestation on this release.

### Added

- `squirrel audit --target-url` accepts `--compare-url` (repeatable): a comparison set fetched once next to the targets, so `content/duplicate-description` and `crawl/schema-noindex-conflict` run over those pages instead of skipping with `targeted-run`. Every other site rule is reported as not checked. (#2096)

### Changed

- A targeted audit (`squirrel audit --target-url`) now runs the site rules that can be judged from the listed pages alone: `links/broken-links`, `links/broken-anchors` and `links/broken-external-links` report broken links on the listed pages, `security/leaked-secrets` scans those pages and the scripts they load, and `security/csp`, `security/hsts` and `security/x-frame-options` judge each listed page's own response headers, each finding naming the pages it was read from. The links on the listed pages are status-checked again, each target once and nothing else: the internal link check sends its HEAD control to a listed page instead of the start URL, and external link checks follow the run's level and `--external-links` / `--no-external-links` (the note that `--external-links` is ignored is gone, and `meta.auditLevel.settings.externalLinks` is the run's real setting). Rules that need the whole site (orphan pages, sitemap coverage, duplicates across pages) still skip with `targeted-run`. `squirrel report --diff` lists a site finding that names no page as not compared, with the new reason `targeted-run`, instead of counting it fixed after a targeted run. The scan line now reads "rules that need the whole site were not run". (#1778)
- Correction to an earlier release note: the rule cache adds under 3% of CPU time on a cold run for typical sites (measured at +2.2% on squirrelscan.com and +0.6% on docs.squirrelscan.com), rather than the earlier cost being gone entirely. Very large pages are still being measured in #2206. (#1971)
- `security/supabase-rls` waives an intentionally public table by its bare name: `[[ignore]]` with `items = ["posts"]` waives the `posts` table in every project. Each finding item is now labelled with the table name alone, with the row count beside it, and the fail message no longer lists table names, so a waived table no longer appears in it (#2103)
- `security/supabase-rls` now probes up to 30 tables per Supabase project and 40 per audit (was 8 and 10), picks them in a fixed name order so the same site probes the same tables on every run, and says how many tables were checked and how many were left unchecked in a not-checked result and in a fail that did not reach every table (#2104)
- `a11y/paste-inputs` now reports paste blocking on password and one-time-code fields only (`type="password"`, or `autocomplete` of `current-password`, `new-password` or `one-time-code`) and maps to WCAG 2.2 success criterion 3.3.8 Accessible Authentication (Minimum), so `--wcag-level AA` keeps it. Paste, copy or cut blocking on other fields, and copy or cut blocking on password fields, is no longer reported. (#2106)
- `crawl/server-errors` now reports each 5xx page as its own finding, so findings store, compare and resolve per page: a page that recovers resolves while other pages still fail, and a page the crawl did not fetch keeps its open finding (#2130).
- Team is now a flat plan: $89 a month or $890 a year for 15,000 pooled credits, with unlimited members and no seat charge. Per-seat Team subscriptions keep their price, seats and credits (#2148).

### Fixed

- A leaking current-user endpoint such as `/api/me` is now always reported exactly once. `security/unauthenticated-api` reports every endpoint it finds, and squirrel keeps one finding per endpoint after the site rules finish: the `security/auth-endpoint-disclosure` finding when that rule reported the endpoint, otherwise the `security/unauthenticated-api` one. Before, an endpoint handed to `security/auth-endpoint-disclosure` lost its finding when that rule threw an error or ran past its time budget. (#2082) For JSON consumers: the `deferredToAuth` detail on the `security/unauthenticated-api` clean row is replaced by `reportedBy` and `reportedElsewhere`.
- A password, password hash or secret field that both `security/json-sensitive-fields` and `security/auth-endpoint-disclosure` find on a current-user or session endpoint such as `/api/account` is now reported once, by `security/auth-endpoint-disclosure`, and the endpoint is requested once per audit. Each rule reports on its own, and after the site rules finish squirrel drops only the overlapping field from `security/json-sensitive-fields`, which keeps its other fields, such as card numbers and access tokens. (#2083)
- Console output: correct singular counts ("1 error", "1 warning"), the `analyze` Config line printed above the spinner instead of onto it, `squirrel entities` listing every entity the "no @id" count includes with unnamed entities printed once, and the `--probe aggressive` hint shown once in the exposed files note (#2086).
- links/anchor-mismatch no longer flags links on translated stores: inflected anchor words ("Sadler" for "cykelsadel"), trailing counts ("Shoes (15)") and locale prefixes in the target path ("/da-dk/") are matched correctly (#2092).
- Fixed the date column in the `squirrel report` list running into the Pages column. (#2095)
- Re-audits that crawl only part of a site no longer count a check that was skipped on a carried-over page (for example `perf/ttfb` with no timing data) as a pass: the page row records what its last crawl could not evaluate, in the cloud and in the CLI's local store, so the carried page scores as it did in the full audit (#2099).
- `squirrel report --input` now keeps `meta.partialAudit` from the saved report and publishes with it, so a partial audit is no longer republished as complete. (#2102)
- `a11y/color-contrast` now holds large text (18pt, or 14pt bold) to the WCAG 3:1 ratio instead of 4.5:1, so large headings and buttons are no longer flagged when they pass (#2105).
- a11y/reduced-motion counts a reduced-motion rule as handling only for the selectors it covers, or for the whole page when it is a global reset (`*`, `html`, `body`, `:root`), so a library stylesheet such as Font Awesome 6 no longer hides a page's own motion; a motion library's own reduce rule (`[data-aos]`, `.animate__animated`, `.animated`) still handles that library. Matching is by element, not selector text, so Tailwind's `motion-reduce:animate-none` on an `animate-spin` element and animate.css infinite animations covered by the library's reduce rule no longer warn, and a reduce rule for `.Spin` no longer clears `.spin` (#2111)
- The `a11y/zoom-disabled` rule page and solution now say WCAG 1.4.4 requires 200% text resize and that the `maximum-scale` cutoff of 5 is the Lighthouse threshold. Rules with no WCAG criterion can now list related criteria as links on their rule page. (#2115)
- Quick crawls now fetch the start URL when the sitemap lists it past maxPages, so home-page-unreachable no longer fires falsely. (#2127)
- Rules near-duplicate, conversion-path and commerce-readiness report a coded gap (or keep a stored finding open) for input they did not fully check (#2134)
- `squirrel entities` no longer fails or bloats on sites with very large entity maps: stored references per page and edges per source are capped at 1000, and a corrupt references row is skipped with a warning instead of aborting the command (#2135).
- An audit whose config `[rules]` selection plus the WCAG level leaves zero rules to run is now refused before the crawl starts, instead of crawling the site and reporting an empty audit (#2110).
- Local incremental re-audit totals and score now count carried findings in the full audit's check units. (#2159)
- **A sourced `install.sh` no longer sends failure reports, and a report with no message names what failed.** Test harnesses and wrappers that source the script were reporting made-up failures as real install failures. A failure with no message now says which command failed, on which line, how the script was run and which bash ran it, and a curl exit code is only blamed on curl when a request was made (repo#5020).
- `install.sh` now provides `openssl` on Alpine/musl (as root, with `apk`, next to `libstdc++`), so signed releases install on a bare Alpine image. On other Linux systems without `openssl` or a logged-in `gh`, the signed-release error names the fix (`apt-get install -y openssl`, `dnf install openssl` or `apk add openssl`, the line for your distro first). It never runs a package manager for you outside Alpine.

### Security

- `install.sh`, `install.ps1` and `squirrel self update` accept a release signed by a pinned squirrelscan release key (ECDSA P-256, checked with `openssl`, .NET and WebCrypto) as well as one with a GitHub build attestation. A signature from an unpinned or revoked key, or one that does not verify, stops the install even if an attestation would pass. From `first_signed_version` up, sha256 alone is never accepted: a missing `.sig` with no verifiable attestation is a hard failure, with or without `gh`. The current key, id 3d10cf3775665622, is pinned, and this release is the first one signed with it ([docs](https://docs.squirrelscan.com/install#verifying-a-release)) (squirrelscan/repo#5032)

### Docs

- The `squirrel report` help says issues are available in squirrelscan cloud, and the MCP docs state that the old issue fields `rule_id`, `occurrences` and `affected_pages` are kept with no removal planned, with `covered_findings` as their replacement (#2031)
- The agent skills served over MCP (the `io.modelcontextprotocol/skills` extension of `squirrel mcp` and the hosted server) now point firewall and connection reset troubleshooting at the new firewall guide, and carry squirrelscan 2.3 (#2141).
- A new guide, Firewalls, bot protection and custom headers, shows each firewall, WAF, access gateway and bot protection exception for cloud, CLI and MCP audits side by side, with header scoping and the fix for sites that reset browser-like clients (#2141).
- Docs prices no longer render as LaTeX math on the cloud team, credits, CLI credits and FAQ pages, and `make validate` now fails on unescaped currency amounts (#2204)

## v0.0.189 (2026-11-19)

A new rule, `reliability/js-errors`, reports JavaScript errors and failed runtime requests on rendered pages, and says plainly when a page has no runtime data instead of counting it as a pass. The CLI now checks a site with the same user agent its crawl uses, and when a site resets connections from browser-like clients it falls back to squirrelscan's own user agent and tells you. `squirrel feedback --json` returns a receipt, and the agent setup prompt keeps the first audit free and asks before anything that spends credits or publishes.

### Added

- `squirrel feedback --json` (and the MCP `send_feedback` tool) now returns a `receipt` id once the API accepts the feedback, and stores it with the entry so the team can find it. The agent setup prompt also gets a failure-report step (#4951).
- New cloud-only rule `reliability/js-errors`: reports uncaught JavaScript exceptions, framework hydration mismatches, first-party `console.error` messages and runtime requests that fail after load (5xx or 404), as seen by the cloud render. Findings are grouped across the site by message and source file with the page count. 401 and 403 from the site's own API, requests the renderer blocks or aborts, `ResizeObserver loop` messages, CSP violations and WAF challenge pages are not reported. A local or `--http` audit lists it among the cloud checks that did not run. It reads a new optional `runtime` block on a render result, which the cloud renderer does not record yet. A page with no runtime data is a coded gap, `runtime-not-recorded`, listed under Not checked: until the renderer records it the rule is skipped, and once it does, a pass needs runtime data from every page judged. (#704)

### Fixed

- The audit no longer dies on sites that reset browser-like clients. The reachability probe now sends `[crawler] user_agent` (and drops Chrome client hints for non-Chrome agents), and when a connection reset hits the default browser agent it retries once as the honest `SquirrelScan/...` agent and crawls as that agent, saying so in one line and in the report (`userAgentFallback`, JSON schema 1.29). A site that resets every client now reports "connection reset by the site: it may block browser-like clients" with the fix. (#2140)

### Docs

- The agent setup prompt now runs the first audit with `--offline --level quick` whatever the sign-in state, checks `squirrel auth status` first, asks for consent before credit spend, publishing or recurring audits, never passes `--yes`, preserves an existing setup, and ends with a sanitized failure report and the exact next step (#4949, #4950, #4951).

## v0.0.188 (2026-11-19)

Leaked secret findings now show where the key sits: a redacted snippet of the code around it, with nearby passwords, tokens and quoted values starred out, so you can find it in your source without the report repeating anything sensitive. `ax/markdown-response` now catches a site that errors on a strict `Accept: text/markdown` request, and reports an unanswered probe as not checked instead of fixed. Every rule declares whether its findings are about a page or something shared, and the agent skills served over MCP cover report groups and rule-group filters.

### Added

- `security/leaked-secrets` findings carry `meta.context`: a redacted snippet of up to 120 characters either side of the match, so you can find the key in the source without refetching it. The key is masked as in the item id. Nearby quoted literals keep none of their characters, whatever their length. A stray apostrophe (as in a `// don't` comment) or a quote in a regex does not unmask a literal after it when that literal is an assigned value, an argument, a list item, a `||` or `&&` operand, or has no whitespace in it (`echo 'a;b'`, `-p'S3cr;t'`). Unquoted values after `=`, `:` or `=>` are replaced by asterisks up to the next whitespace or quote, whatever their length, so `n=482` and `cvv=91` show none of their characters, and when the key names a secret (`password`, `DB_PASS`, `dbPassword`, `api_key`, `PASSWORD2`, `"password"`, `passwordless`, `pin`, but not `password_hint`, `token_url` or `spinner`) up to the end of the line and onto every following line indented deeper than the key, so `password: correct horse battery staple`, a YAML `password: |` or `>` block, `PASSWORD=correct horse battery STRIPE=` on the match's own line and `DB_PASS=Tr0ub;4dor&x` show none of their words. Such a key is read from up to 1,024 characters before the snippet, so its value is starred even when the key itself is cut off, and the direct text of an XML element named by a label (`<password>hunterabc</password>`) is starred too. A run of 12 or more characters after a secret's label such as `password`, `passcode`, `pin`, `API key` or `X-Api-Key` is starred out, and so are auth-scheme tokens, long token-shaped runs, letter-and-digit runs and URL credentials. Known limits: after a stray quote, a literal that holds whitespace and code punctuation in a place that is not an operand (`echo 'a b;c'`) can show, so can a word of under 12 letters only after a label with no `=` or `:` (`password hunter`), and so can text inside a CDATA section or a nested child element of a labelled XML element (`<password><![CDATA[correct horse battery]]></password>`). Code punctuation between two literals can be starred out with them. See [security/leaked-secrets](https://docs.squirrelscan.com/rules/security/leaked-secrets). (squirrelscan/repo#2215)

### Fixed

- `ax/markdown-response` now tells a server error apart from absent Markdown. The probe also requests the homepage with a strict `Accept: text/markdown`, the header a Markdown-only agent sends, because the lenient probe ends in `*/*` and a server can answer it with HTML while it errors on the strict one. A 5xx on the strict request, while the lenient request was answered, is reported as a new `markdown-negotiation-error` failure that counts against the score. When the strict request gets no answer (refused, throttled, timed out or out of probe budget), the check is skipped as not checked with the coded reason `strict-probe-unanswered`, so an earlier finding stays open instead of reading as fixed. A site that simply does not serve Markdown still gets the score-neutral recommendation, and an `/index.md` that never answered is reported as not checked, not absent. (squirrelscan/repo#1322)

### Docs

- Plugin rules can declare `findingScope` ("page" or "resource") to say whether a finding is about one page or something shared across pages, and every built-in rule now declares it. Nothing in audit output, scores or the JSON report changes. (squirrelscan/repo#1885)
- The agent skills served over MCP (the `io.modelcontextprotocol/skills` extension of `squirrel mcp` and the hosted server) now cover `report --group`, `group:<id>` in rule filters, the 24 hour script cache and the `ISSUE_REPLACED` error with duplicate issue handling, and carry the new skill versions: squirrelscan 2.2, audit-website 3.2 (squirrelscan/repo#4912).

## v0.0.187 (2026-11-19)

Three more rules, again landed as one batch: pages that are near copies of each other with a city or a date swapped, product pages whose offer is missing what a shopping agent needs (price, availability, shipping, returns), and pricing or product pages whose only calls to action leave the site. `squirrel entities` now reads exact per-page figures from the local store, Microsoft Clarity is detected in first-party bundles, and the agent skills served over MCP say 350+ rules.

### Added

- **New rule `content/near-duplicate`.** Groups indexable pages whose main text is nearly identical: the same page with a city name, a date or a sentence swapped, a small edit (location pages, programmatic landing pages), which `content/duplicate-content` cannot see because it only matches exact copies. Each page's main text (navigation, header, footer, sidebars and forms dropped) is reduced to a 64-bit simhash over distinct word triples (a repeated phrase counts once), and pages within 5 bits of each other form a cluster that lists every member URL. A paragraph rewritten out of several is beyond the limit and is not reported. A cluster of 10 or more distinct texts fails (doorway scale), a smaller one warns. Exact copies inside a cluster are counted and left to `content/duplicate-content`, a group made only of exact copies is not reported twice, and pages that share one canonical or are hreflang versions of each other are left out. Skips a crawl under 10 pages. The hash is stored per page (`page_features.content_simhash`, schema version 46) so the streaming and legacy paths give the same answer. (squirrelscan/repo#1369)
- `squirrel entities` now reads exact per-page figures from the local store. The store records each page's declaration count and references, and whether an audit wrote a map at all, so a page that declares the same entity twice keeps its `entityCount`, and an audit that found no JSON-LD is shown as a completed empty map instead of being passed over for an older audit. Audits stored before this release still read as before. The local store schema is version 47 (two new tables, nothing existing changed). (squirrelscan/repo#2105)
- New rule `content/conversion-path`: warns when a pricing, service or product page has prominent call-to-action buttons that all leave the site for a social profile and the page has no form, `mailto:` or `tel:` link, or link to a contact, booking or checkout page. When the only way to convert is an off-site booking or checkout tool such as Calendly or Stripe Checkout, it reports info. Money pages are found from the URL path and `Product`, `Offer` or `Service` schema; blog posts and documentation are never judged. A page that was not read completely and showed no call to action is not judged, so a finding from an earlier audit stays open. See [content/conversion-path](https://docs.squirrelscan.com/rules/content/conversion-path). (squirrelscan/repo#3004)
- New rule `ax/commerce-readiness`: on sites detected as ecommerce or marketplace, checks each product page's offer for price, currency, availability, shipping details, a return policy and a product identifier, and notes linked product feeds and agent checkout manifests (detected only, never scored). Other site types get one skipped check. Force it on or off with `[rule_options."ax/commerce-readiness"] applies = "on" | "off"`, or the `commerce` argument of the `audit_website` MCP tool. A page that was not read completely is not judged, so a finding from an earlier audit stays open. See [ax/commerce-readiness](https://docs.squirrelscan.com/rules/ax/commerce-readiness). (squirrelscan/repo#3881)

### Docs

- The agent skills served over MCP (the `io.modelcontextprotocol/skills` extension of `squirrel mcp` and the hosted server) now state 350+ rules, matching the rule registry, and carry the new skill versions: squirrelscan 2.1, audit-website 3.1 (squirrelscan/repo#4859).

## v0.0.186 (2026-11-18)

Five more rules, landed together in one batch: a page that still answers 5xx is now a finding, typography slips such as mixed quotes and double spaces get flagged, pages whose navigation drifted from the rest of the site stand out, generic "click here" anchors are measured as a share of the whole site, and an advisory check spots question headings that never get to the point. The new server errors rule judges a site only on a complete crawl, so quick and surface audits show it as not checked. That takes squirrelscan to 350+ rules.

### Added

- New rule `content/typography`: flags typographic inconsistencies in body copy: repeated spaces between words, straight and curly quotes or apostrophes mixed on one page, a space before `, . ; : ! ?`, and `--` used where a dash was meant. Text inside `<pre>`, `<code>`, `<samp>` and `<kbd>` is never read. The space-before-punctuation check is not run for French and related locales, nor for a page with no `lang`. It is an info rule with weight 1 and a warning at most (a fail only at 20 or more occurrences), so it cannot move the score more than any other info-class rule. See [content/typography](https://docs.squirrelscan.com/rules/content/typography). (squirrelscan/repo#1358)
- New rule `links/nav-set-divergence`: flags pages whose navigation is missing links the rest of the site has: a landing page built outside the shared layout, an older template, a header or footer include that failed to render. The norm is every internal header, navigation and footer link carried by at least 70% of the pages, and it must be shared by at least 70% of them to count. A page missing norm links is reported with the exact hrefs (a warning, or a failure when it is missing at least half the norm). A section with its own navigation, such as a docs sidebar, is compared within its page type and is not flagged against the marketing nav, and a localized section (`/fr/`, `/de/`) is compared within its own locale. The rule skips a crawl under 10 pages, under 10 pages with navigation links, or with no clear norm. It is a normal local rule: no model, no account, no surcharge. The per-page set is stored in `page_features.nav_link_set` (schema version 45) so the streaming and legacy paths give the same answer. See [links/nav-set-divergence](https://docs.squirrelscan.com/rules/links/nav-set-divergence). (squirrelscan/repo#1370)
- New rule `links/generic-anchor-density`: measures generic anchor text ("click here", "read more", "learn more", "here", "this page") as a site-wide share of internal content anchors, not a per-page note. It warns at 20% and fails at 40% by default (`warnRatio`, `failRatio`), lists the ten pages with the most generic anchors, and skips a crawl with fewer than 30 anchors (`minAnchors`). Nav, header, footer and aside links are not counted. The generic phrase list is now shared with `links/anchor-text` and `a11y/link-text`, which both gain `this page`. See [links/generic-anchor-density](https://docs.squirrelscan.com/rules/links/generic-anchor-density). (squirrelscan/repo#1387)
- New rule `crawl/server-errors` fails once per crawled page whose final response is 5xx, listing the URL and status code. A page that errors and then answers on a retry is stored as the healthy page it became and is not reported. A page still 5xx after the retries is now stored as an error page so the rule can see it. Throttled responses (429, or a 503 with `Retry-After`) are not server errors. A crawl that stopped at its page cap or left URLs queued reports the 5xx pages it did fetch but is not counted as clean, since a page it never reached may still be failing. The same holds for a crawl that gave up on some pages (a timeout, a refused connection, a body it could not read): it is listed as not checked with the reason `pages-not-fetched` (squirrelscan/repo#2036).
- New rule `ax/answer-blocks`, an advisory rule for content pages. It lists question headings (`h2` to `h4` ending in a question mark) with no short, self-contained answer in the first two sentences, and data tables or charts with no source next to them. It is `info` severity, so it never changes the score. The Agents section of the console, text, markdown and HTML reports now carries one line that links to the existing date, author and citation rules (`eeat/content-dates`, `content/freshness`, `content/date-agreement`, `eeat/author-byline`, `eeat/author-expertise`, `eeat/citations`) with their status, without repeating their findings. See [ax/answer-blocks](https://docs.squirrelscan.com/rules/ax/answer-blocks). (squirrelscan/repo#3882)

### Docs

- **Rule totals say 350+.** With `crawl/server-errors` the live total reaches 350 enabled rules, so the README, the docs and the npm and plugin descriptions now state 350+ (squirrelscan/repo#2036).

## v0.0.185 (2026-11-18)

Seven new rules this time, with a soft spot for the things that quietly go wrong as a site grows: titles chopped mid-word by a character limit, pages left behind on an old template, a palette that sprawled into a dozen almost identical blues, one anchor text pointing three different ways, a 404 page that answers 200, a home page that does not load at all, and the WebMCP tools a browsing agent can call. Every report now says how much JavaScript a site ships and who sent it, `squirrel report --group` filters by rule group, and script-heavy pages audit faster.

### Added

- When your balance makes `squirrel audit` run a smaller audit, the CLI prints your balance, what the next audit needs, and a top-up or upgrade link, at most once a day per account (squirrelscan/repo#1118).
- New rule `content/truncation-artifacts` (squirrelscan/repo#1360): flags a `<title>`, meta description or body excerpt that was cut mid-word by a character limit. A text counts as cut when it is the start of a longer text on the page (the H1, `og:title`, `og:description` or the body) and the longer text carries on inside a word, when an ellipsis is glued to a partial word at a round CMS limit (60, 70, 155, 160 and so on), or when a title or description of exactly that length ends on a dangling word such as `the` or `and`. A title or description cut fails; body copy ending in an orphaned ellipsis with no read more link only warns. An ellipsis after a whole word, a quotation and noindex pages are left alone.
- New rule `integrity/chrome-outlier` flags pages left on an outdated or broken site template: pages in small template clusters and singletons on a site where one template covers at least 70% of pages (10 pages minimum) that lack that template's navigation, its footer, all of its stylesheets or all of its CSS and script hosts. A page that only adds a route-level stylesheet or a body class, or keeps the site stylesheet while lacking a post stylesheet, an image CDN or a preconnect host, is not reported. It reads the stored template fingerprint, skips pages that `integrity/template-discontinuity` already reports, and warns on a few stragglers or fails when they reach 10% of the crawl. See [integrity/chrome-outlier](https://docs.squirrelscan.com/rules/integrity/chrome-outlier). (squirrelscan/repo#1367)
- New rule `links/anchor-target-conflict` (squirrelscan/repo#1372): reports one anchor text that points at several different pages across the site (the pages that deviate from the leading destination are listed), and one page linked with four or more unrelated anchor texts. Generic anchors such as `read more`, navigation links and the homepage are left out, it needs at least 10 pages, and an anchor is only reported when one destination takes at least 70% of the pages using it. See [links/anchor-target-conflict](https://docs.squirrelscan.com/rules/links/anchor-target-conflict).
- New rule `content/color-sprawl`: converts every color literal (hex, `rgb()`, `hsl()`, `oklch()`, named) in `<style>` blocks and `style=` attributes to OKLab and clusters by perceptual distance. It warns when more colors are visually indistinguishable from another than `max_redundant` (default 6), failing at three times that, and warns for a color that only one page uses inline and no linked stylesheet the audit read uses or defines. Literals in `--custom-property` definitions are not counted, so a token-driven design system stays clean. Near-duplicates are counted from inline styles only. Up to 20 same-site linked stylesheets are read (`ctx.site.stylesheets`) to define the palette, so a brand color a stylesheet uses site-wide is not an outlier; every finding says how many stylesheets were read, or that none were. A site with no inline color data is skipped, not passed. A crawl under 10 pages is skipped. Local rule, no account, no credits. The per-page signal joins the site-dom-signals record, so each site's first audit after the upgrade runs fresh once. See [content/color-sprawl](https://docs.squirrelscan.com/rules/content/color-sprawl). (squirrelscan/repo#1377)
- New probing rule `crawl/custom-404` (squirrelscan/repo#1386): on an `active` or `aggressive` run it sends one `GET` to a random path that cannot exist and judges the answer. A 2xx is a soft 404 (fail), a redirect is a warning, and a real 404 or 410 is checked for a stock server page, a route back into the site and `noindex`. Below `active`, offline, or when no 404 response was observed it reports skipped, never pass. It extends `crawl/soft-404`, which still judges the pages the crawl fetched.
- New rule `crawl/home-page-unreachable`: when the audited URL does not load because its DNS did not resolve, the TLS handshake failed, the connection was refused or dropped, the server timed out or it answered 5xx, the audit now reports an error finding with the cause, so a down site shows up in findings and alerts instead of only as a failed run. A 4xx answer, a robots.txt refusal and a bot wall are not reported by this rule. When the audit has no result for the home page (it was not fetched, or failed for a reason squirrel could not classify), the check is listed as not checked and an earlier finding stays open. See [crawl/home-page-unreachable](https://docs.squirrelscan.com/rules/crawl/home-page-unreachable). (squirrelscan/repo#2035)
- A JavaScript shipped line in every report format. It gives the script bytes the audit measured, the framework runtime's share when one is recognised by its chunk path (Next.js, Nuxt, Astro or SvelteKit), the third-party share, the scripts not measured, and the three pages that load the most script. The JSON report has a top-level `javascript` object (schema 1.28), and the LLM and XML reports a `<javascript>` element. The line is left out when no script was measured, never affects the score, and survives a later `squirrel report`. See [JavaScript shipped](https://docs.squirrelscan.com/reports#javascript-shipped) (squirrelscan/repo#3397).
- New rule `ax/webmcp` (squirrelscan/repo#396): reports declarative WebMCP tools, the `<form toolname tooldescription>` declarations a browsing agent can call, and flags invalid ones (an empty or malformed `toolname`, a missing `tooldescription`, duplicate names, `toolname` on a non-form, named-parameter problems). It also lists forms that are not tools, notes inline `navigator.modelContext` registration (detected, not validated) and notes a visible CAPTCHA widget on a tool form, recommending an invisible or agent-tolerant check while keeping the protection `security/form-captcha` asks for. It is informational and never lowers the score; the accessibility and layout-shift checks stay in the existing `a11y/*` and `perf/cls-hints` rules, which it links to. See [ax/webmcp](https://docs.squirrelscan.com/rules/ax/webmcp). That makes 343 rules.
- On rendered pages, the XHR and fetch requests a page makes now feed endpoint discovery as `render` candidates, under the same same-origin filter and caps. Cross-origin requests are recorded but never probed (squirrelscan/repo#4188).
- Filter by rule group (`seo`, `performance`, `security`, `ai`). `squirrel report --group security` shows only that group's issues; it takes a comma-separated list and combines with `--category`, so an issue must match both. `rules.enable` and `rules.disable` in config, and `--rule-include` and `--rule-exclude`, accept `group:<id>`, which expands to every category in the group (`group:performance` covers `perf/*`). An unknown group is an error that lists the valid ones. See [squirrel report](https://docs.squirrelscan.com/cli/report) and [config](https://docs.squirrelscan.com/cli/config) (squirrelscan/repo#639).

### Changed

- A re-audit within 24 hours reads the site's scripts from the local cache instead of requesting them again, keeping each script's content type, compression, caching headers and response time; `--refresh` or `--no-incremental` turns the cache off, and a script that redirects or sends a `SourceMap` header is never cached, so its redirect and source map findings stay accurate on every run (squirrelscan/repo#1415).
- Script-heavy pages audit faster (squirrelscan/repo#1864): each inline script's text is read once per rule. `security/leaked-secrets` no longer scans every inline script a second time inside the page's HTML, which takes its per-page cost on a 1 MB storefront page from about 32 to 17 ms. A value in an inline script is reported only at `inline-script` (a public Shopify token on a Shopify page used to show as `html`), and `meta.occurrences` no longer lists a duplicate `html` entry for it. `a11y/skip-link` and `perf/js-libraries` no longer serialise or search the whole page for what they already read; their results are unchanged.
- `schema/breadcrumb` no longer fails a page because of one link: only a breadcrumb trail named in the markup (an `aria-label`, `class` or `id` containing breadcrumb, outside the site header and footer, and not a page-state class such as `has-breadcrumbs` or a page wrapper) counts, a link the page classifier's model alone placed in the breadcrumbs section never does, and the trail needs at least two links. Because the trail is read from the markup, the check now also runs with `--no-classifier`, and a link in a markup-named trail now carries the `breadcrumbs` section (squirrelscan/repo#3365).
- With the page classifier on, `content/keyword-stuffing` leaves words in the header, navigation, footer, sidebar and other site chrome out of its density count, and checks footer link blocks on their own (`keyword-stuffing-footer`). With the classifier off nothing changes (squirrelscan/repo#3544).

### Fixed

- `crawl/sitemap-coverage` and `integrity/orphan-page` treat a sitemap whose read state was not recorded as unknown, not complete. Coverage skips its missing-page check and says why, and orphan-page no longer escalates a page to likely injected on that sitemap's word (#1869).
- The CLI's bot protection warning now appears only when the crawl was actually refused, and it says how many URLs were refused. A site whose protection let the crawl through no longer gets the warning (squirrelscan/repo#2237).
- A link the cloud link checker answers with a bare 401, 406 or 999 is listed as unverifiable in `waf-blocked-external-links`, with `meta.unverifiedReason` `blocked`, instead of warning as possibly broken. The answer is no longer written to the link cache, and late-bound link verdicts carry the same answer. A bare 403 or 405 from the cloud checker's final browser check is kept as sent (squirrelscan/repo#2730).
- `schema/expected-type` no longer adds an info finding to every page when no page classifier ran (in the CLI, `--no-classifier` or `classifier.enabled = false`). Each page now shows a skipped `Not checked: no page classifier ran on this page` line instead, and an earlier `expected-type` finding on the page stays open rather than resolving, because the page was not checked (squirrelscan/repo#3364).
- A report rebuilt with `squirrel report` now carries the `render` block (pages rendered and fetched as plain HTML) in its JSON and `llm` output, and it is the block the audit wrote, fallback reason included. It was missing, so a rendered audit read as one that rendered nothing. Audits stored before this release get an approximate block rebuilt from the stored pages, without the fallback reason (squirrelscan/repo#4853).

### Docs

- **Rule totals say 340+.** The README, the docs and the npm and plugin descriptions state the rule count rounded down to the nearest 10 (342 enabled rules today) instead of 300+. (squirrelscan/repo#4856)

## v0.0.184 (2026-11-18)

Six new rules, including four probing security checks that knock on the doors a vibe-coded app forgets to lock: open redirects, Supabase tables readable with the public anon key, exposed Spring Boot Actuator endpoints, and admin APIs that trust the frontend to hide them. Batch audits from a URL list, `squirrel support` in the terminal, accessibility rules that name the WCAG criteria they test, and findings ranked by how common they are across sites.

### Added

- `squirrel support` (squirrelscan/repo#1090): open and follow threaded support tickets from the terminal. `new`, `list`, `view <ref>` and `reply <ref>`, each with `--json`; `new` takes `--type`, `--subject`, `--message`, `--run-id`, `--rule-id`, `--report-id` and `--attach-doctor` (the `squirrel self doctor` output rides in metadata, never the message, and is asked about first at a terminal). It needs `squirrel auth login`. When support has replied, `audit`, `crawl` and `analyze` print `Support replied on <REF>: squirrel support view <REF>` on stderr, read from a value cached in settings and refreshed in the background at most hourly. The local MCP server gains `create_support_ticket`, `list_support_tickets`, `get_support_ticket` and `reply_to_support_ticket`. See [squirrel support](https://docs.squirrelscan.com/cli/support).
- `squirrel audit --urls-file <file> --out-dir <dir>` audits a list of URLs in one batch (squirrelscan/repo#1231): one report per URL in `--out-dir`, named by a hash of the URL, plus `results.jsonl` with one line per URL (status, reason, score, pages, exit code, timings). Re-running the same command resumes and skips URLs already done; `--retry-failed` runs the failed ones again and `--restart` starts over. `--concurrency` sets how many audits run at once, `--url-timeout` is a hard time limit per URL in seconds, `--max-urls` caps the list (100000 by default), and `--allow-private-hosts` allows loopback and private hosts, which are refused by default. The batch exits `6` when at least one URL failed, was blocked, unreachable, redirected, timed out, crashed, was rejected or was skipped. Batch mode is local only for now: signed-in batches are refused unless you pass `--offline`. See [Batch audits](https://docs.squirrelscan.com/cli/audit#batch-audits).
- New rule `content/font-consistency` (squirrelscan/repo#1376): flags font sprawl (more distinct primary font families site-wide than `max_families`, default 4), a family used on one page only, and `@font-face` families no `font-family` names. It reads `<style>` blocks and `style=` attributes only, because linked stylesheet bodies are not fetched yet, and every finding says so; a site with no inline font data is skipped, not passed. Icon fonts, generic keywords and system stacks are not counted, and a crawl under 10 pages is skipped. Local rule, no account, no credits. The per-page signal joins the site-dom-signals record, so each site's first audit after the upgrade runs fresh once.
- `squirrel audit --content-store <path>` uses that file as the page-body store for the run, the same as `SQUIRREL_CONTENT_STORE_PATH`. The default store is shared by every project, so point it at a new path for a cold run. When bodies were already in the store, the console output says how many (the report formats do not carry the counts). See [squirrel audit](https://docs.squirrelscan.com/cli/audit). (squirrelscan/repo#1914)
- **New rule `security/open-redirect`.** A probing rule (runs at `--probe active` or above) that finds same-origin URLs whose query carries a redirect-shaped parameter (`next`, `url`, `redirect`, `returnTo`, `continue` and the like) in crawled page URLs, internal links and discovered `GET` endpoints, and requests each with that parameter set to an off-site value on a host that cannot resolve (`squirrelscan-redirect-probe.invalid`), first as an absolute URL and then protocol-relative. It warns when the `3xx` `Location` points to that host, and never follows the redirect or reads the body. State-changing paths and non-`GET` call sites are never requested, `robots.txt` is respected below `aggressive`, and at most ten parameters are probed inside the shared probe budget. Findings name the page and the parameter, not the query string. That makes 337 rules, 29 of them in Security. (squirrelscan/repo#1936)
- `security/supabase-rls`, a loud probing rule for Supabase tables anyone can read with the public anon key. It finds the Supabase project and anon key a site ships, then sends one `HEAD /rest/v1/<table>` with `Prefer: count=exact` to each table the site's own code queries, and judges only the status, the content type and the row total in `Content-Range`: a total above zero fails. It never sends a `GET`, never reads a response body and never guesses table names, so no row, value or column name is fetched or stored. It runs only with `--probe aggressive`, not with `--offline`, at most ten requests per audit, and never with a service-role or secret key. A `429`, a bot challenge, an HTML `401`, `403` or `404` page, a network error or a table left out by the caps makes the run not checked (`probe-incomplete`), never a pass, and a table meant to be public can be waived with `[[ignore]]`. See [security/supabase-rls](https://docs.squirrelscan.com/rules/security/supabase-rls). That makes 341 rules, 32 of them in Security (squirrelscan/repo#1959).
- New rule `security/exposed-actuator` finds Spring Boot Actuator endpoints that answer anyone (squirrelscan/repo#1961). When probing is `active` it sends read-only `GET` requests to `/actuator`, `/actuator/env`, `/actuator/configprops` and `/actuator/mappings` under `/actuator` and any same-origin actuator base the crawl found, and on an `aggressive` run one `GET /actuator/heapdump` that reads at most 64 bytes. An exposed server writes a heap dump when asked, so a run asks for at most one: none after any heapdump answer other than `401`, `403` or `404` (a confirmed dump, another 2xx, a 5xx, a redirect, an error or a timeout), and `aggressive` is for sites you run. An endpoint counts only when its answer has that endpoint's shape, never on status alone, so a single-page app's catch-all page is not a finding. Spring Boot 1.x's gzipped heap dump counts when it opens with the gzip magic and is sent as a `.hprof` or `.hprof.gz` attachment (evidence `hprof-gzip`). An open `env`, `configprops` or `heapdump` is critical, the index and `mappings` are warnings, and so is a `heapdump` only listed by an open index. Each request has a 10 second timeout, a timeout ends that base, and the rule stops after 30 seconds; a `429`, a bot challenge, a 5xx, a path `robots.txt` disallowed, or a run that did not reach every path is reported as not checked, never as a pass. The heapdump has its own checks (`exposed-actuator-heapdump`, `-heapdump-closed`, `-heapdump-not-checked`): only an `aggressive` run that gets a `401`, `403` or `404` for it under every base clears it, so an `active` run never clears a heap dump an earlier `aggressive` run found. Findings name the endpoint and the kind of evidence, never a value from the response. A path that names a state-changing action, or a `POST`, `PUT`, `PATCH` or `DELETE` call site, is never probed, and on a passive run the rule reports not checked. See [security/exposed-actuator](https://docs.squirrelscan.com/rules/security/exposed-actuator).
- `security/client-side-authz`, a probing rule for the classic vibe-coded authorization bug: the frontend hides the admin screens behind a role check, but the admin API checks nothing (squirrelscan/repo#1966). It finds admin and other privileged API endpoints your own pages and scripts reference (a path word such as `admin`, `staff` or `internal`), sends each one `GET` with no cookies, no credentials and no query string, and fails an endpoint whose 2xx answer is JSON that carries data, naming the field names and record count, never a value. A `401` or `403`, a redirect, an HTML page, an empty or health-shaped answer, or a `200` that says unauthorized is not flagged. It runs only when probing is `active` or `aggressive`, probes only the audited origin, at most eight endpoints, and never a path that names an action or a URL only called with a write method. An unauthenticated probe cannot show cross-tenant access, and the finding says so. See [security/client-side-authz](https://docs.squirrelscan.com/rules/security/client-side-authz). That makes 331 rules, 27 of them in Security.
- `squirrel audit --bypass-cache` (or `[crawler] no_cache = true`) sends `Cache-Control: no-cache` and `Pragma: no-cache` on page fetches (squirrelscan/squirrelscan#2032), so an audit started right after a deploy makes a CDN revalidate, and revalidates pages cached by an earlier audit with a conditional request instead of reusing them on `max-age` or `stale-while-revalidate`. It is off by default. When it is on, the report lists pages whose response still looks cached (a positive `Age`, or a HIT or STALE `X-Cache`, `CF-Cache-Status` or `X-Vercel-Cache`) as `cacheFreshness` in JSON, and a line in the text and markdown reports. A caller that rendered pages without the render cache can have the report say so with the `freshRender` reconstruct option.
- `@squirrelscan/core-contracts` `RUN_PHASES` now includes `publishing`, the single phase a hosted run shows while its report is assembled and published (squirrelscan/squirrelscan#2077). `visiblePhaseOf` maps the raw publish stage names (`complete`, `editor_summary`, `publish-init`, `publish-chunk`, `publish-finalize`, `publish-finalizing`) to it.
- `squirrel evidence export|verify|replay`: a versioned, replayable audit evidence bundle (raw and redacted shareable) and `[storage] evidence_archive_dir`, which stops retention retiring an audit that has no verified bundle (repo#2301).
- A local report of a very large crawl (over 250,000 stored checks) is now a sampled body: exact score and totals, per-rule check lists folded to a cap, no per-page check lists, and a top-level `reportBody` field in the JSON report saying what was left out (JSON schema version 1.23). `--full-report` builds the whole body (repo#2352).
- Developers: a shared main-text extractor (squirrelscan/repo#2359). `extractMainText(doc, { place })` in `@squirrelscan/parser` turns a parsed page into `{ text, markdown, proseText, blocks[] }`: headings, paragraphs, lists, tables, quotes and code as markdown, each block labelled with the region and section it sat in and the classifier node that said so. With a placer (`extractPageMainText` in `@squirrelscan/page-classifier` wires in the page classifier) it keeps `main_content` and `content_block` regions and drops headers, navigation, footers, sidebars, dialogs, search, forms and article chrome, plus ad, cookie consent, chat widget, newsletter signup, social share and promo banner sections; where the classifier abstains, landmarks and conservative class and id tokens decide. Code blocks are marked and left out of `proseText`. It is not a rule and nothing calls it yet, so no rule output changes (`getMainContent` is untouched). `bun apps/cli/scripts/bench-main-text.ts` scores it against a gold set (`--gold <dir>` for your own) and reports the time it adds.
- Reports rank findings by cross-site prevalence (squirrelscan/repo#2491): within a severity, a rule that fires on more than 70% of audited sites sorts below distinctive ones and carries a "Ranked lower" line in the markdown, LLM and HTML reports. The figures come from `packages/report/src/rule-prevalence.json`, refreshed from a corpus of JSON reports by `apps/cli/scripts/rule-prevalence.ts`; the file ships empty, so ordering is unchanged until a corpus run lands. No rule, severity or score changes.
- `links/broken-links` `details.notFetched` now counts action and token links (`action`) apart from targets outside the crawl scope or disallowed by robots.txt (`excluded`), replacing the single `skipped` count (squirrelscan/repo#3017). The counts still add up to `unfetchedTargets`, and the Not checked hint says an action-only gap is out of reach of any audit.
- The JSON report now has `meta.discovered`: how many distinct URLs the crawl knew of, fetched or not, as `total`, `sitemap` (queued from the sitemap) and `links` (everything else: followed links, the start URL, or carried from an earlier audit). Read it with `squirrel report --format json` or an audit run with `--format json` (JSON schema version 1.24). (squirrelscan/repo#3079)
- Accessibility rules now declare the WCAG success criteria they map to, each with its level and WCAG version; the ten whose checks test no success criterion (such as `a11y/heading-order` and `a11y/landmark-one-main`) say why instead, and `a11y/duplicate-id-aria` maps to 4.1.2 Name, Role, Value. JSON issues carry `wcag` and `wcagLevel`, the report has a top-level `wcagByLevel`, and the HTML, Markdown and text reports show the criterion and level. `squirrel audit --wcag-level A|AA|AAA` (or `[rules] wcag_level`) only runs the accessibility rules mapped to a criterion at or below that level (`AA` keeps Level A and AA). Rules with no WCAG criterion are not run under it, at any level including `AAA`. Such a run is marked as a partial audit that names the level (`meta.partialAudit.wcagLevel` in JSON, and a partial-audit line in every format including HTML), is not auto-published (like a `--rule-include` run, only an explicit `--publish` sends it), and an `--rule-include` that selects only rules the level leaves out is refused before the crawl. These automated checks cover part of WCAG; passing them does not mean a site conforms. `a11y/touch-targets` is now tagged 2.5.5 Target Size (Enhanced), Level AAA, and its advice says so. JSON schema version is 1.27. Each accessibility rule page lists its criteria, or why it has none, generated from the rule metadata (squirrelscan/repo#3093).
- White-label report branding takes an optional `brandColor` (`#rrggbb`) (squirrelscan/repo#3130). It applies only to white-label reports. The HTML report accents its header and `.md`/`.json` links with it, using black or white text, whichever contrasts more. It applies only when that text reaches 4.5:1 on the colour and the colour reaches 3:1 against white; otherwise the default theme is unchanged. The XML root gets a `brand-color` attribute; Markdown and text are unchanged. `@squirrelscan/core-contracts` exports `validateBrandColor`, `pickTextOn` and `contrastRatio`.
- `perf/bad-caching` now judges the caching headers of same-site CSS, JavaScript, font and image responses as their own `bad-caching-subresources` finding (a sample of up to 50, set by `max_subresources`), separate from the document checks (repo#4492).
- New rule `a11y/reduced-motion`: warns when a page has motion with no `prefers-reduced-motion` handling (WCAG 2.3.3 Animation from Interactions, Level AAA; 2.2.2 Pause, Stop, Hide is not declared because the rule does not look for a pause control). Motion is a looping CSS animation (`animation` or `-webkit-animation` set to `infinite`) in an inline `style` attribute or in a rule whose selector matches an element on the page, `scroll-behavior: smooth` in a rule whose selector matches (`html`, `:root`, `body` and `*` always do), a `<video>` with both `autoplay` and `loop`, `<marquee>`, an auto-advancing carousel, or a motion library (AOS, GSAP ScrollTrigger, Lottie, animate.css or WOW.js, parallax, Locomotive Scroll, Lenis) named in a script, stylesheet or preload URL path. Handling is an `@media (prefers-reduced-motion …)` rule in CSS, a script that calls `matchMedia` with the query, or a reduced-motion `media` attribute on a stylesheet; the words in body text or a comment do not count. Inline styles, same-site stylesheets and same-site scripts are read; when a linked stylesheet could not be read the page gets a skipped `reduced-motion-unverified` check, never a pass. Third-party stylesheets are not read, except that a sheet from a font-only host (Google Fonts, Bunny Fonts, Adobe Fonts, Fontshare) holds only `@font-face` rules and is ignored. Pages with no detected motion and no unread stylesheet gain a `reduced-motion` pass. Findings never show a stylesheet's credentials, query string or fragment. The first audit after the upgrade runs page rules fresh (rule cache `prc-9`). (#711)
- Every Markdown report of an audit that ran has an accessibility checklist, before the report detail section: one row per WCAG 2.2 Level A and AA success criterion (55, without the obsolete 4.1.1) with what the rules found for it on this audit (rules found an issue, rules found no issue, rules did not run, or no rule covers it) and which rules ran, did not run and found something, read from the criteria each rule declares. A rule that ran and found nothing to check counts as run. Every row still needs a manual check, and the checklist says that automated checks cover only part of WCAG and passing them is not conformance. `squirrel report --wcag-checklist [markdown|csv]` prints only the checklist, as Markdown (the default) or as CSV with empty reviewer columns. A report read with `--input` does not carry passing checks, so the checklist says on stderr that a rule with no finding reads as not run. A failed or blocked audit ran no rules, so it gets no checklist: `--wcag-checklist` on one says so on stderr and exits 1. `images/alt-text` now cites 1.1.1 Non-text Content (Level A), so the checklist counts it on that row, its JSON issue carries `wcag` and `wcagLevel` and `wcagByLevel` lists it (the JSON schema stays 1.27), and its rule page lists the criterion. `--wcag-level` still filters accessibility rules only, so `images/alt-text` runs at every level. The WCAG criteria table in `@squirrelscan/core-contracts/wcag` now lists every Level A and AA criterion. See [accessibility coverage](https://docs.squirrelscan.com/guides/accessibility-coverage#accessibility-checklist) (squirrelscan/repo#3094).

### Changed

- A run narrowed by `--rule-include` or `--rule-exclude` is marked partial in every format and in its publish payload: `meta.partialAudit` in json (schema 1.25, with the included categories) and the same marker in text, markdown, xml and llm. The marker is saved with the audit, so `squirrel report` and `squirrel report --publish` carry it too, and a Pro rule you excluded is no longer listed as a locked rule. A filtered run is still auto-published only with an explicit `--publish` (squirrelscan/repo#1082).
- `content/dev-leakage` now finds a tier label at any position left of the audited domain (`app.dev.example.com`, `www.staging.example.com`), not only the leftmost, and the vocabulary adds `qa`, `uat`, `preprod`, `local`, `int`, `demo` and `sandbox` to `staging`, `dev` and `test`. Labels match whole (`notdev.example.com` stays clean). `demo` and `sandbox` only ever warn, since they are often real production surfaces. Auditing a host with any of these labels skips the rule as a non-production origin (squirrelscan/repo#1858).
- The scan line says how many crawled pages returned errors: `Scan: 4 pages crawled (2 returned errors) ...`. The LLM and XML `<scan-scope>` gain an `error-pages` attribute (squirrelscan/repo#2404).
- Local external-link requests use browser-like headers. Bot blocks, timeouts and Cloudflare or Akamai edge errors are informational and do not affect the score; a TLS failure is confirmed broken. The console and LLM reports explain possible false positives and point to Perch. See [how external links are checked](https://docs.squirrelscan.com/guides/external-link-checking) (squirrelscan/repo#2747).
- Toggling the page classifier on, off or to a different model no longer re-fetches pages reused from the crawl cache (squirrelscan/repo#3369). A reused page that is stale only because of the classifier is re-read from its stored HTML (with the new classifier, or none), so unchanged pages cost no request. A page with no stored body is still fetched. `packages/crawler/scripts/reclassify-bench.ts` measures it.
- The published entity map now summarizes structurally identical entities into counted groups (`groups`) instead of sampling them, so a large catalogue states the true size of each shape. Rule verdicts still read the full map (#407).
- `perf/bad-caching` reads response header names in any case (`ETag`, `Cache-Control`, `Last-Modified`), and a page whose stored record has `headers.recorded: false` is no longer counted as missing a header. It shows as not checked with the reason `headers-not-recorded` (squirrelscan/repo#4641).

### Fixed

- `core/meta-description` no longer reports a too-short description on a page written mostly in Han, kana, Hangul or Thai. The length floor is calibrated for Latin text, so that check is skipped there, and the skip message says why. Too-long and missing descriptions are still reported (#1866).
- Partial re-audits score carried findings in the same check units as a full audit, so a re-audit's score no longer drifts from a full audit of the same site (squirrelscan/repo#3360).
- The GraphQL probes (`security/graphql-introspection` and `security/graphql-get-mutations`) now read robots.txt as the crawl does (squirrelscan/repo#3390). With `respect_robots` on, a path that the crawl's own group (`robots_user_agent`, default `SquirrelScan`) disallows is no longer probed below `aggressive`, and a site with no such group gets its `User-agent: *` rules, as before. Previously the probes read only the `*` group, so a `User-agent: SquirrelScan` group that disallowed `/graphql` was not honoured.
- An incremental audit that refetches an unchanged page now reports the headers that response carried, not the ones stored with the page (squirrelscan/repo#4765). A site that dropped an `X-Robots-Tag: noindex`, or added HSTS, without changing its HTML kept the old header in every later audit, and `core/robots-meta` reported a noindex the site no longer sent. A 200 whose body matched and a reused render (the conditional-render gate's probe) now replace the stored headers; an origin's own 304 updates the headers it resends and keeps the ones it omits, as HTTP caches do.
- The installer now says why it could not fetch the release manifest (squirrelscan/repo#1595). A failure names each endpoint tried with its HTTP status or curl exit code, tells "cannot reach the network" apart from "the endpoint returned something unusable", and points at the releases page for a manual download. A 200 response with no version in it no longer ends the script silently.

## v0.0.183 (2026-11-17)

Four new probing security rules check what a site hands to anyone who asks: open JSON APIs, sensitive JSON fields, exposed files such as `.env` and `.git`, and auth endpoints that leak the user record. Four more catch mixed locale conventions, inconsistent terminology, copy whose own date has passed and broken byline conventions. Large audits peak at about half the memory, and a probe that never got an answer is now reported as not checked instead of clean. This release adds 8 rules: 336 rules on by default, 28 of them in Security, 29 in Content, 16 in E-E-A-T and 4 in Internationalization.

### Added

- **New rule `i18n/locale-mixing`: one page that follows two locale conventions.** It flags US and UK spellings of the same word (color/colour, center/centre, license/licence, organize/organise and more), day-first and month-first dates on one page (a failing check, since 3/4/2026 cannot be resolved), a bare `$` next to USD, CAD, AUD or NZD amounts, and spellings that contradict the page's `lang` (UK spellings under `lang="en-US"`). Pages whose `lang` is not English are skipped, so translations on a multilingual site are not judged. (squirrelscan/repo#1359)
- `squirrel audit -f json` now carries `cacheStats` (squirrelscan/repo#1981) when the audit reused any page or sub-resource, so a fully cached re-audit is distinguishable from a fresh one. The field is absent on a cold audit. Added in JSON schema 1.21; this release ships 1.22.
- `squirrel audit -f json` checks in `issues`, `infoChecks` and `notChecked` now carry optional `observation` metadata (squirrelscan/repo#2302): `mode` (static, crawl, browser or field), `applicability` (applicable, not-applicable or unknown) and an optional `uncertainty` that qualifies the result. JSON schema version is 1.22.
- `ax/agent-blocking` can probe every AI token (squirrelscan/repo#3788). Set `[crawler] agent_access_all_tokens = true` to fetch the homepage as 17 AI bots that send their own User-Agent (GPTBot, OAI-SearchBot, ChatGPT-User, ClaudeBot, Claude-User, Perplexity-User, CCBot and more), about 15 extra homepage requests. Each probe records its status and `X-Robots-Tag`, and one `agent-access-probes` info check lists them. It is off by default and the default request count and timing are unchanged. Verdicts now say `UA probe`, because a spoofed User-Agent is not the real bot, and a blocked `ChatGPT-User`, `Perplexity-User`, `Meta-ExternalFetcher` or `MistralAI-User` fails like `Claude-User` does.
- **New rule `content/terminology-consistency`** (squirrelscan/repo#1368). Flags pages that call the same thing by a different name than the rest of the site: sign in / log in / login / signin, email / e-mail, sign up / signup / register / create account, FAQ / FAQs / Faq, and the casing of the product name (from `og:site_name`). An agent asked to "log in" cannot reliably match a "Sign In" button when the site uses three labels. Spellings are counted per page and summed site-wide; a minority spelling is reported against the dominant one only when the dominant one has at least 70% of a concept's uses (at least 10 uses on 3 pages). The rule skips a crawl under 10 pages or with no clear norm, warns when one or two concepts are inconsistent and fails at three or more. It is a normal local rule: no model, no account, no surcharge. The per-page counts are stored in one bounded column (`page_features.terminology_variants`, schema version 43), so the streaming and legacy paths give the same answer.
- `security/unauthenticated-api`, a probing rule for API endpoints that hand out data with no login (squirrelscan/repo#1955). On an `active` or `aggressive` run it sends one `GET` with no cookies, no `Authorization` header and no query string to each same-origin API endpoint the audit found in your pages and scripts, at most ten, and never to a path that only takes `POST`, `PUT`, `PATCH` or `DELETE` or that names a session or state-changing action. A 2xx JSON answer that carries records is graded by its field names: credential, personal or internal fields fail, user-identity or unclassified fields warn, and published content such as titles, slugs and prices is informational. The finding names the endpoint, the record count and the field names, never a value. A `429`, a bot or WAF challenge, a `5xx` or no endpoint to probe is reported as not checked, never as a pass; a `401` or the app's own `403` counts as protected. On a `passive` run it sends nothing. See [security/unauthenticated-api](https://docs.squirrelscan.com/rules/security/unauthenticated-api).
- New probing rule `security/json-sensitive-fields` (squirrelscan/repo#1956): on an `active` or `aggressive` run it sends one cookie-less `GET` to each same-origin API endpoint the discovery pass found (GET or method-less call sites only, at most ten) and parses the JSON. Password hashes, server-side keys the leaked-secrets patterns recognise, and tokens, secrets, SSNs, card numbers or CVVs under fields named for them fail; email addresses, phone numbers, addresses or dates of birth for five or more records warn. Values are never reported: items carry the field path, the kind of value and its length.
- The entity map published to the cloud now carries a compact per-page `declares` index (squirrelscan/repo#2117), so a hosted comparison can prove a gained `@id` reached every page that declared the old entity. When the index is clipped to its byte budget the map sets `truncated.pagesTruncated` and comparisons report the change as unproven.
- `security/exposed-files` checks for well-known sensitive files a site should never serve: `.git` and other version control metadata, `.env` files, configuration backups such as `wp-config.php.bak`, `server-status` and `phpinfo()` pages, `.DS_Store`, backup archives, and database dumps (squirrelscan/repo#1932; Spring Boot Actuator paths are not probed). It is a loud probe, so it runs only with `--probe aggressive` or `--pentest`; below that it sends nothing and the report lists it as not checked, with how to turn it on. It requests a fixed list of 20 paths on the audited origin only (a `GET` each), never follows a redirect, reads at most 16 KB of each answer and stops at the first `429` or bot challenge, reporting the check as incomplete. A hit is confirmed by the file's content (a `ref:` line, a `[core]` section, `KEY=VALUE` lines, a magic number, a dump header), never by its status code, and a catch-all page is dropped against a random-path baseline. The finding names each exposed file and what kind of data it reveals, never a value from it. Two new coded skip reasons, `probe-level-too-low` and `probe-incomplete`, list probing rules that did not run in full under **Not checked**. See [security/exposed-files](https://docs.squirrelscan.com/rules/security/exposed-files).
- New rule `eeat/byline-consistency` (squirrelscan/repo#1364): reports pages that break the site's own byline convention. Pages are grouped by page type, and when a visible author byline or a visible date is present on at least 70% of a type's pages, the pages of that type without it are reported, with the convention they break (for example `2 of 24 article page(s) have no visible author byline, which 22 (92%) of article pages carry`). Only presence is a convention, so a site that never uses bylines is never flagged. It skips a crawl under 10 pages, page types with fewer than 8 pages, and sites where no type reaches 70%. A page it reports is no longer counted again by `eeat/author-byline` or `eeat/content-dates` (they record how many they left out in `details.deferredToBylineConsistency`), unless `eeat/byline-consistency` is disabled. See [eeat/byline-consistency](https://docs.squirrelscan.com/rules/eeat/byline-consistency).
- New rule `content/stale-dated-copy` (squirrelscan/repo#1357): flags visible copy whose own date has passed, such as `Coming in 2024`, `New for 2025`, a sale or event end date that is behind us, `register now` beside a past `<time datetime>`, and a countdown aimed at a past timestamp. Past-tense framing ("in 2019 we launched ...") reads as retrospective and does not fire, and noindex and archive pages are skipped. The date is judged by calendar month and can be set with the `now` option. The rule cache now also keys on the UTC month so a cached verdict is never replayed into a later month.
- New probing rule `security/auth-endpoint-disclosure` (squirrelscan/repo#1968): with `--probe active` or `aggressive`, it sends one GET with no cookies or credentials to each same-origin current-user and session endpoint (the ones the audit found, plus `/api/me`, `/api/session`, `/api/auth/session` and `/api/user`, at most six) and fails, at error severity, when the JSON answer carries a password, a password hash, a credential secret such as a reset token or OTP secret, or the internal user record. Findings name the JSON path of each field, never its value. Login, sign-up, password, token and callback paths are never probed, and nothing is sent on a passive run. It shares one anonymous GET per endpoint with `security/unauthenticated-api`, so an exposed `/api/me` is requested once and reported once, by this rule. A `429`, a bot or WAF challenge, a `5xx` or no endpoint to probe is reported as not checked (`probe-incomplete`, `no-endpoints`), never as a pass.

### Changed

- Large audits peak at about half the memory they did. The CLI now forces one garbage collection on each side of building the report, so the report and its JSON output no longer stack on top of garbage left by the crawl and the rules. A 10,000-page benchmark audit peaks at 3.4 GiB of resident memory instead of 6.2 GiB, with the same wall time and the same report (squirrelscan/repo#1991).
- `SQUIRREL_STREAM_PHASE_MEM=1` now also prints a line at the end of every audit phase, and on Linux each line shows the peak resident size since the previous one. New `SQUIRREL_HEAP_SNAPSHOT_DIR` writes a heap snapshot at those boundaries for diagnosing memory use. See [Debugging](https://docs.squirrelscan.com/cli/debug).
- When a report cannot be published because it is over the 1MB publish limit, the CLI no longer suggests auditing fewer pages (published reports are capped to fit, so that advice was wrong). It now says the report could not be capped to fit and that the full detail stays in your local project (`squirrel report`).
- Release binaries are built with `NODE_ENV` pinned to `"production"` (`bun build --production --define process.env.NODE_ENV='"production"'`), so test-only knobs gated on `NODE_ENV === "test"` are compiled out whatever the build environment exports (squirrelscan/squirrelscan#1854, #1855). Bundled React now uses its production build for the HTML report; report output is unchanged.

### Fixed

- Audit prompts only appear when both stdin and stdout are a terminal, so piped output never waits on a prompt (squirrelscan/repo#1171).
- `squirrel report --diff` no longer calls a capped item fixed (#1781), and no longer counts findings on pages the new crawl did not reach as removed (#1835).
- `squirrel analyze` sends no network requests; `security/http-to-https` reports not checked there (squirrelscan/repo#1269).
- The npm postinstall warns about memory when its self-install is killed by a signal (squirrelscan/repo#1675). The installer skips `sudo` when it is not present, and links the quickstart's musl note.
- Fewer false positives: `local/nap-consistency` ignores Event organiser and Person phones (#1877); `a11y/label-content-name-mismatch` joins block children (#1876); `a11y/identical-links-same-purpose` groups by accessible name (#1875); `a11y/link-in-text-block` skips icon-only and link-only blocks (#1874); `a11y/color-contrast` reads backgrounds from large utility stylesheets (squirrelscan/repo#4433); `a11y/th-has-data-cells` ends a row span at its row group; `a11y/link-text` resolves against the final URL (squirrelscan/repo#3366); `content/reading-level` skips code blocks (squirrelscan/repo#1639).
- `perf/bad-caching` parses `Expires`, treats a past or zero date as no lifetime, and judges it against the response `Date` or the fetch time, not the local clock (squirrelscan/repo#2243).
- A scheme-less `Sitemap:` line in robots.txt is read as a host only when it has a public-suffix TLD (squirrelscan/repo#2318), and a root path with a content query string is no longer classified as the homepage (squirrelscan/repo#3363).
- `crawl/sitemap-lastmod-drift` day thresholds must be non-negative integers (squirrelscan/repo#1680).
- A probe that never got an answer is now reported as not checked, never as absent (squirrelscan/repo#1760). A 5xx (or any non-404/410 error status) on `/llms.txt` or the Markdown probe no longer reads as "no llms.txt" or "no Markdown response". `crawl/sitemap-coverage` no longer lists pages as missing from a sitemap that was truncated or only partly read, and `integrity/orphan-page` no longer escalates a hidden page toward "likely injected" from such a sitemap (it is reported for review only).
- `security/http-to-https` now runs: the CLI never gave the rule an HTTP client, so every probe failed silently and it always reported "no redirects" (squirrelscan/repo#1269). It now sends one `HEAD` request per sampled `http://` URL through the CLI request layer (user agent, timeout, per-hop egress checks) and fails the URLs that answer over plain HTTP without redirecting to HTTPS; a site that redirects passes. The probe time budget is the new `probeBudgetMs` rule option (default 20000, next to `sampleLimit`), and a run that hits it says `partial coverage` instead of reporting a clean result. With `--offline` a redirect to another host is not followed. See [security/http-to-https](https://docs.squirrelscan.com/rules/security/http-to-https).
- A page of deeply nested links no longer holds an audit in the parser (#1844). Parsing 20,000 directly nested anchors took 45 s, and now takes about 0.2 s. A link's text now stops at a link nested inside it, as a browser reads the page (the browser closes an open link when the next one starts): the inner link's text belongs to the inner link alone and is no longer repeated in every link around it. Pages without nested links parse as before.
- `--max-duration` now also bounds the start-URL redirect check; a silent host no longer runs the audit past its budget (#1853).

### Security

- **A start URL that redirects to a cloud metadata or link-local address no longer makes the CLI request it.** The reachability check and the start URL redirect check, both run before the crawl, followed the start URL's redirects natively whenever the site's own hostnames were not checked (behind an HTTP proxy from the environment, or with `SQUIRREL_NO_HOST_PINNING` set), and the redirect check also followed a meta refresh or script redirect from the start page. Every hop now goes through the same check as the crawl, so a redirect to `169.254.169.254`, `fe80::/10` or a metadata hostname is never sent. The start URL is then reachable and audited itself, where before a refused redirect stopped the audit with "Cannot reach". Redirects within the site, and `localhost` or LAN start URLs, resolve as before, and a WAF challenge on the page an allowed redirect lands on is still detected (squirrelscan/repo#3336). See [follow_redirects](https://docs.squirrelscan.com/configuration/crawler#follow_redirects).

### Known limits

- Known issue: on a re-audit where every page comes from cache, `security/unauthenticated-api` and `security/json-sensitive-fields` find no API endpoints to probe and report not checked (`no-endpoints`), never a pass. Run with `--refresh` to probe them again. Tracked in squirrelscan/squirrelscan#2081.

## v0.0.182 (2026-11-14)

The JSON report now says, for every rule, whether it ran and what it covered (schema 1.20), and `squirrel report --diff` uses that to count a finding as fixed only when the rule actually looked again: a finding that is gone because its rule was skipped, timed out or never saw the page is listed as not compared instead. A broken link in a site's header, navigation or footer is now its own site-wide check, reported once with the number of pages it is on. Published reports carry a page map so the hosted service can list a report's pages, and cloud credit top-ups go up to $5,000 with bonus credits above $100.

### Added

- The JSON report says, for every rule that has a check, whether it ran and what it covered (#1747, #1741 part 2): a top-level `rules` list of `{ ruleId, status, scope, reason? }` (JSON schema 1.20). `status` is `ran` (a clean pass counts), `skipped` or `timed_out`. `scope` is `{ origin }` for a site rule and `{ pages }` for a page rule: the number of audited pages less the pages its skipped checks name, `0` when it did not run. `reason` is the skip reason of a rule that did not run: a code such as `targeted-run` when the rule gives one, otherwise its skip message. No existing field changed (`executedRules` stays as it was). A report re-rendered from a JSON file with `report --input` has no `rules` list. The rule docs pages of the rules that declare their check names (#1741) gain a generated **Check names by outcome** table, and the JSON format docs describe how to decide "fixed" from two reports.
- `squirrel report --diff` counts a finding as fixed only when the current report no longer has it and the rule looked again (#1748, #1741 part 3): both audits are of the same site, the rule ran in both, and the current audit crawled the finding's page and the rule did not skip it there. A finding that is gone for any other reason is listed in a separate **Not compared** group with its reason and is not counted in `removed`: its rule did not run, timed out or was skipped in the current audit (including by `--target-url`), or did not run in the baseline; its page was not crawled or was skipped; the audits cover different sites; or the current report is a JSON export read with `report --input` that has no `rules` list (any export from before schema 1.20) or a sampled list of the check's pages. For a rule that declares its check names, a run that answered only with a declared "not checked" check, and no clean check that clears the problem, is not compared either. The group appears in the console, text, markdown and llm diff, and in the JSON diff as `notCompared` with `summary.notCompared` (both left out when the group is empty). The text formats also list there the findings whose superseding check was not checked, which the JSON diff keeps in `notChecked`, so the two counts can differ. **Behaviour change:** a finding that used to read as removed because its rule had no result in the later report, or its page was not crawled, is now not compared. **Known limit:** a finding keyed by an item that names a page, such as a short title or meta description, can still read as removed when the current audit did not crawl that page (#1835).
- Published reports carry an optional `pageMap` section (the rows of `squirrel pages`, failed pages included), so the hosted API and MCP can list a stored report's pages (#701). Every publish from `squirrel audit` (with `--publish` or automatic) and `squirrel report --publish` of a stored audit sends it; a report published from a JSON file has none, and when the page rows cannot be read the CLI warns and publishes without it. It is capped at 1,000 pages (shallowest first) with `truncated`, `stored` and `total` counts. When a report is too large to publish, issue samples are reduced first, and the page map is dropped (`detail.pageMapDropped`) only when the issue counts alone still do not fit. Core contracts gain `PageMapSchema`, `PageMapRowSchema` and `PAGE_MAP_PUBLISH_LIMITS`. The public API docs gain `GET /v1/reports/{id}/pages`.
- Cloud credit top-ups go up to $5,000 (was $1,000) and earn bonus credits above $100, on a curve that reaches 20% at $1,000 and stays a flat 20% above it, so $5,000 buys 600,000 credits. Base and bonus credits are quoted separately, and the credits docs list the schedule. Core contracts gain `topupQuote`, `topupBonusSchedule`, `TOPUP_BONUS_CURVE` and `TOPUP_SCHEDULE_USD`, and `CREDIT_TOPUP.maxUsd` is 5,000.

### Changed

- A broken link in site-wide chrome (the header, navigation or footer of most pages) is reported once, as its own check: `broken-links-sitewide` for internal links and `broken-external-links-sitewide` for confirmed broken external links, with the section and page count in the message ("1 broken internal link in the footer of 71 pages (4xx/5xx)") (#1772). Broken links in page content stay in `broken-links` and `broken-external-links`, whose messages then say "in page content". Possibly broken external links are not split. A link is site-wide when at least 3 pages carry it in chrome and those pages are at least half of the crawled pages (HTML pages that answered with a 2xx status; a placement counts when the markup named it or the page classifier named it at 0.8 confidence or more), so a link on both pages of a 2 page site is not, and one footer link on 1 of 70 pages is not. **Score effect:** the score's issue density counts at most 20 items per check and page, so a site with more than 20 broken links split between content and chrome can score lower than before. **Tracking keys:** a finding tracked under `broken-links` or `broken-external-links` for a link that now reads as site-wide continues under the `-sitewide` name, and back: the rules declare the two names as superseding each other, so `report --diff` shows the move as a change, never as a fix. The published report's broken-link target sets (`linkTargetSets`) include both checks.

## v0.0.181 (2026-11-13)

Reports now tell you where a site actually lives: a new host section lists its IPv4 and IPv6 addresses, a connect time and the country (offline, from a bundled DB-IP Lite snapshot), and names the CDN or WAF in front of it separately from the origin. Every report also says whether robots.txt was honoured and how many pages it kept out. A site that blocks every AI crawler with one wildcard rule gets one row instead of one per crawler, installs and updates verify the release's GitHub build attestation when `gh` is available, and discovery probes you never approved show up as coverage gaps instead of false verdicts.

### Added

- Every report says whether the audit honoured robots.txt and how many pages it kept out of the audit (#1782): the console, text, markdown, HTML and LLM reports carry one plain sentence, and the JSON report (schema 1.19) carries `meta.respectRobots` and `meta.robotsBlockedPages`. A run with `respect_robots = false` says robots.txt was not honoured and pages it disallows were audited too. Reports the audit engine assembles (`buildV1Report`, `buildV2Report`) stamp the same two fields on `scanScope` when the caller passes a `scanScope` option, so a hosted run reports them too.
- Reports show a host section with the resolved IPv4 and IPv6 addresses, a TCP connect time and the GeoIP country of the first address, from a bundled offline DB-IP Lite snapshot (CC BY 4.0). When the site runs on Cloudflare, CloudFront, Vercel, Netlify, Fastly or Akamai, the country is labelled an edge location, not the origin's, in every output format (#10)
- The report's `host` section now names the edge (CDN, proxy or WAF) apart from the origin: `host.edge` carries the edge provider, the sources that matched it (response headers, published IP ranges, ASN) and the origin when it is known, and `host.cloudRange` marks an address inside a whole-cloud range as provider information, never an edge. Edge detection uses bundled published IP ranges and an offline ASN snapshot. The JSON report schema is now 1.18 (#1807).
- Installs and updates verify the release's GitHub build attestation (#169). When `gh` is installed and logged in, `install.sh`, `install.ps1` and `squirrel self update` run `gh attestation verify <file> --repo squirrelscan/squirrelscan` on the downloaded binary after the SHA-256 check and fail, installing nothing, on a mismatch. When `gh` is missing, too old or logged out, they print a warning and rely on the checksum alone. The trust root is GitHub's attestation service, not the download origin. The install docs gain a "Verifying a release" section with the manual command.

### Fixed

- Discovery probes that were not approved, not sent or refused now appear as coded coverage gaps in notChecked, keeping previous findings open; an approved AGENTS.md probe answered with 404 is reported as absent (#1794).
- `ax/ai-crawlers` reports one grouped row when only `User-agent: *` blocks the AI crawlers (#1780), instead of one row per crawler. The row (`ai-crawlers-wildcard-blocked`) names the wildcard rule and lists the affected crawlers, and stays info when `crawl/robots-txt` already fails on the same whole-site block. Crawlers the file blocks by name keep their own rows. When `User-agent: *` with `Disallow: /` is the only decision (no AI crawler or search engine named, no `Allow` exception), that row is the only check the rule emits, at info, pointing at `crawl/robots-txt`; a named group that decides differently (for example a `Googlebot` group allowing the site) keeps the `search-engine-access` check. Those crawlers no longer count toward ai-answer-access or archive-crawler-access, so some scores move.
- Pricing version 13 adds the `llm_rules_page` credit feature: 2 credits per page when an audit opts into LLM rules. Audits that do not opt in cost the same as before.

### Changed

- The TLS certificate handshake is shared by the CLI and the cloud worker (#3922). It moves from `apps/cli` to the `@squirrelscan/fetchers/tls-probe` subpath, which only the CLI and the worker import: the rules, the crawler and the audit engine still receive it as an injected `TlsProbeFn` and open no socket. A new `requireProxy` option makes a handshake that would go out directly `unavailable` instead, so a cloud worker without its egress proxy fails closed. CLI behaviour is unchanged.

## v0.0.180 (2026-11-13)

`squirrel ci` gates a deploy on the findings it adds, `--target-url` audits exactly the URLs you name, an audit that ran out of credits says so in every report, and `[[ignore]]` reasons now show up in all of them. The bundled agent skills move to squirrelscan 2.0 and audit-website 3.0.

### Added

- **New rule `content/voice-consistency`.** Flags pages whose reading level is far from the rest of the site: the page written by a different hand, text pasted in from elsewhere, or bulk-generated copy. The norm is the median Flesch Reading Ease score of the site's own pages; a page at least 25 points away (harder or easier) is reported with its score and the site norm. Legal, privacy and terms pages are never judged (counted in `excludedLegalPages`), and the rule skips a crawl under 10 pages, under 10 scorable pages, or with no clear norm. It is a normal local rule: no model, no account, no surcharge. The score is stored per page (`page_features.reading_level`, schema version 41) so the streaming and legacy paths give the same answer. (squirrelscan/repo#1384)
- `squirrel ci <url> --website <id> [--fail-on-new error|warning|info]` audits a deployed URL in the cloud as one of your websites (a real cloud run, in the website's audit history), waits for it, and exits `2` when the audit has findings new since the previous completed audit at or above the severity. It lists each new and resolved finding, how many older findings could not be compared, the report link and the credits used. `0` passes (the first audit of a website prints that there is no baseline), `3` blocked, `5` unreachable, `1` an operational error or a comparison that could not be evaluated. Needs an org API key with `audits:read` and `audits:write`. The public API docs gain `GET /v1/websites/{websiteId}/audits/compare` and its `AuditComparison` and `CompareGate` schemas, and the CI guide a "Fail the build on new findings" section (#1776)
- `squirrel audit --target-url <url>` (repeatable) audits exactly the URLs you name and nothing else (#1777): no sitemap, no discovery probes, no link following. Each URL goes through the normal scope, robots and length checks and `--max-pages` caps the list. Rules that judge the whole site skip with the reason `targeted-run` and report as not checked, never as a pass or a finding, so a targeted run cannot resolve a finding it did not check. A redirecting URL is recorded as a redirect and its destination is audited only when it is listed too. The report accounts for every URL given (requested, audited, and each one not audited with its reason): `scanScope.targeted`, and `meta.targeted` in the JSON report (schema 1.16). The engine option is `targetUrls`. A targeted run is not auto-published (it would replace the site's latest audit with a few pages; `--publish` publishes it, and `publish.reason` is `targeted`), checks no links, is cut at 1,000 URLs (the rest counted in `overLimit`), and is refused a `--resume` across a different list. See [Targeted audits](https://docs.squirrelscan.com/cli/audit#targeted-audits).
- Locked and not-checked rules can carry the reason `credits` (#1792): the audit ran out of credits before the check ran. Every report groups and words it on its own ("ran out of credits: add credits, then re-run the audit"), never as a plan or an environment limit, and the Free account keeps its add-credits link. A reader from before this release treats the new value as no reason and keeps the generic wording.
- A site page record can carry `canonical`, the page a query-string variant counts with. The cloud merge records a crawl's variants (`report.canonicalVariantPages`), counts them with their canonical page in `coverage.knownPages` (`auditedPages` stays as crawled), and returns the site's variant map so a server folds the merged report after scoring. `generateReportFromStorage` takes `exportCanonicalVariants` to list the variants without folding: the list is always sent when the page features could be read, an empty one included, and `canonicalVariantsComplete: false` marks a list clipped at 1000. A complete list is the whole truth for the crawled pages (a page it no longer names stops being recorded as a variant); a clipped one only adds. `coverage.carriedPagesOutsideCrawl` counts pages that carry a finding and are not in the run's crawl, only when the caller asks. A site with no variants reports exactly as before. #1350 #1031
- Reports explain an overall score that sits below its section scores (squirrelscan/repo#3915): when the engine recorded a site-wide adjustment in `healthScore.debug`, the HTML, Markdown, text and LLM reports say "Overall 72: 95 before a 24% site-wide adjustment for issue density across the whole audit. Section scores use only their own checks." Shown only when the report has section scores and the adjustment is at least 1%. No score changes. `scoreAdjustment` and `scoreAdjustmentNoteFor` in `@squirrelscan/report` give the same numbers and wording to other surfaces.
- A cloud report can say what became of the known pages that carry open findings (#1759): `coverage.seedVerification` counts the pages re-verified (gone with their 404 or 410 status, redirected with source, destination and status, or still live) and the pages left carried, split into skipped by the page budget, no longer linked and unverified. The console, text, Markdown, HTML and llm formats state it and the JSON report carries it, whenever a report has it; a local CLI audit does not seed pages, so its report is unchanged. `summarizeSeedVerification` is exported from `@squirrelscan/core-contracts/seed-verification` for the hosted merge, and `runSmartAudits` accepts the run's `seedVerification` (seeds and frontier) for a caller that seeds. What the merge resolves or carries is unchanged.

### Fixed

- **`core/h1` tells hidden H1s apart from visible ones.** A page with one shown H1 and two alternatives under `hidden` or an inline `display:none` no longer reads `Multiple H1 tags found (3)` like a page with three shown H1s: it reads `Multiple H1 tags found (1 exposed, 3 in the HTML; ...)` and still warns, since crawlers that do not render the page read every H1. The details keep the raw count as `rawCount` beside `exposedCount` and `hiddenCount`. Two or more shown H1s warn on the exposed count, and an H1 a style may hide but squirrel cannot settle is reported on `h1-unconfirmed`. The messages say that an HTTP-only audit cannot resolve visibility set by external stylesheets or scripts. A page whose H1s are all shown reads as before. (#1636)
- `crawl/robots-txt` no longer says every crawler is blocked when `User-agent: *` has `Disallow: /` but a `Googlebot` or `Bingbot` group allows the site. That file now gets a new warning, `robots-txt-disallow-wildcard`, which names the crawlers still allowed. `robots-txt-disallow` keeps its meaning: it fails only when every crawler is blocked. The two checks are never reported together. The rule now declares its checks (`meta.checks`).
- `squirrel ci` prints the report's own address (`https://<org>.squirrel.report/...`, read from the API) on its `Report:` line and in `--json`, as `squirrel audit` does, instead of the id on the older `reports.squirrelscan.com` host; it falls back to that host, which redirects, only when the address cannot be read (#1730).
- The rule cache and template fan-out now run together (#296). Before, a run with the cache did not fan out, which cost the cold rules phase about 7%. A cached page records its template cluster and the page whose template-shared verdicts it holds; when the first page of a cluster changes, the pages that inherited its verdict are checked again, so a fully replayed audit is byte-identical to a fresh one. Entries written by an earlier release replay only when fan-out is off (`SQUIRREL_TEMPLATE_FANOUT=0`), and are otherwise checked again once.
- A capped (published) report keeps coverage-gap skip rows instead of cutting them like a "does not apply" skip (#1775). Per rule, up to 5 skipped rows whose outcome is a coverage gap, a timeout or an error (`scan-truncated`, `unread-page`, `rule-timed-out`, ...) are kept per page with their `pageUrl`, the rest fold into one class per skip reason, and each check's tally gains `gaps` (a count by reason), so a reader sees a gap even when no row survives. `not-applicable`, `noindex`, `page-type` and free-text skips are never marked as a gap.
- `[[ignore]]` reasons and unmatched entries now reach every report (#1262): an entry with a `reason` that waived something prints its own line (`Ignore entry 1 (security/cookie-flags), Shopify sets these: 3 findings waived.`) in the console, text, Markdown and HTML reports, and the HTML report now lists the entries that matched nothing, as the other formats already did (an unmatched entry keeps its reason). The docs say which rules rewrite their message from the remaining items and which keep their text with an `(N ignored)` suffix.

### Changed

- Bundled agent skills updated: squirrelscan 2.0, audit-website 3.0 (served by both MCP servers).

## v0.0.179 (2026-11-12)

Audits that hit a slow or blocking site now end cleanly: the crawl phase has its own time budget (`--crawl-timeout`, `[crawler] crawl_timeout`), a crawl it stops reports a partial status with a `crawl_timeout` reason, sitemap URLs that answered with a rate limit or a bot wall are listed as unverified instead of as orphans, and the JSON report carries a `crawlPhase` block (schema 1.12). Rules now say what they checked: each rule can declare its check names by outcome class, rules that ran and found nothing record a clean pass instead of an empty list (scores can rise by about a point), and `security/leaked-secrets` reports the scripts it could not read so a secret is never read as removed. External link results are sharper (confirmed broken links fail, `awaiting-confirmation` has its own warning), `perf/render-blocking` flags slow blocking scripts, `a11y/color-contrast` measures inline colours, redirect chains name every hop, and `content/dev-leakage` stops flagging the site's own `http://` links. Reports count pages per page type (schema 1.14) and carry the machine-readable reason for locked and not-checked rules (schema 1.13), the llm format labels its scores, and the local MCP server gains `list_pages`. `a11y/color-contrast` also reads the page background from same-site linked stylesheets and leaves text inside containers they paint as not measured, `links/no-contextual-inbound` only reports URLs that resolved to a page, `perf/content-in-js-bundle` gives one count per site whatever the crawl order, and `security/leaked-secrets` counts the scripts a `store_scripts` run held back. `crawl/sitemap-coverage` says where a shop's product URLs were found, `[crawler] discovery_probe_paths` approves discovery probes one path at a time, the TLS probe is shared with a plain message when the certificate was not checked, and the publish help and shell completions no longer name reports.squirrelscan.com.

This release also carries the second bundle that was merged before the release was cut: a URL that redirects is recorded as a redirect and no longer audited as a page (the page count and the page charge drop for sites with redirecting links), `core/meta-title` and `core/meta-description` report too short and too long as separate checks, folded messages state a range and the number of pages, rendered audits read the scripts hydration removes, and the new rule `crawl/conflicting-index-signals` finds pages that say index and do not index at once.

### Added

- `crawl/sitemap-coverage` reports where a shop's product URLs were found (#1651). For a site with commerce evidence (a top-level `Product` or `ProductGroup` JSON-LD node or `og:type` product on at least three crawled pages, or on one product-path page plus a cart or checkout link; a nested `Product` in a review, list or offer does not count) it adds an info check `product-discovery`: how many product URLs came from the sitemap, from crawl links or from both, and whether the sitemaps were read `complete`, `partial` or `unreadable`. A crawl stopped at its page limit is reported as bounded coverage. It never claims a product is missing, because neither a sampled crawl nor a sitemap is a product inventory. Sites without commerce evidence see no change.
- `squirrel audit --crawl-timeout` and `[crawler] crawl_timeout` set the crawl-phase backstop, bounded at 6 hours. Unset, it is derived from the page budget and the effective per-host rate instead of a fixed 30 minutes, capped at 60 minutes (an explicit value can go to 6 hours, which weakens the wedge backstop). A crawl stopped by it reports `status: "partial"`, reason code `crawl_timeout` and a `crawlPhase` coverage object with `linkGraphComplete: false` (#1639).
- **Approve discovery probes one path at a time.** `[crawler] discovery_probe_paths` (and `--discovery-probe-path`, repeatable) lists the probe paths an audit may request, so `/llms.txt` can go out without `/llms-full.txt`, `/.well-known/llms.txt` or `/docs/llms.txt`, and `/AGENTS.md` without its variants. A probe left out is not sent and its rule reports not checked (path not approved), never missing; a redirect from a listed path may not change the path, and the per-host limits, `robots.txt` and sitemap discovery are unchanged. A 429 or a bot challenge from the audited host (or its `www` or apex twin) now also stops the optional probes still waiting, which report not checked; a 429 from another host, such as a third-party sitemap host, does not. Unset keeps today's behaviour. (#1655)
- `third-party-scan` is a known cloud service id and `third_party_scan` a known credit feature, both free (cost 0). Plumbing for the cloud third-party script scan: no CLI behaviour changes.
- Locked and not-checked rules can carry a machine-readable reason (`plan`, `provider_error` or `unsupported_environment`, with a short detail), and every report format says what it means: a plan exclusion names the plan, a provider failure says a re-run may help, an unsupported environment says where the check can run. The JSON report gains `lockedRules` and `cause`/`causeDetail` on `notChecked` entries (JSON schema 1.13). Reports with no reason keep today's wording (#1734)
- `content/keyword-stuffing` no longer counts a price or rating line that repeats unchanged across five or more cards ("Shipping costs from $4.90"): it is card microcopy like one whose number varies. The 20% deduction cap, the raw-density limit and the floor are unchanged, so a stuffed phrase dressed in a fixed price is still flagged; the cap on large card grids is a separate decision. The rule page states what is and is not counted, and the short contact page with a plain menu is pinned (#1441)
- The smart-audit coverage docs now say what `unrenderedFindings` counts (findings on pages no audit has rendered, including a page with no record in the store, which widens no page count) and state the invariant `carriedFindings > 0` implies `knownPages > auditedPages`, with a test over a capped run that rotates its pages. Pages outside the crawl that hold a finding but have no record are still not counted as pages: that count needs the hosted store (#1031)
- `crawl/schema-noindex-conflict` and `security/csp` now emit structured evidence: the conflict rule lists its pages (a capped sample with the true count in `details`) and each page's blocking source and schema types; the CSP rule names the page the header was read from, the header, and the directive carrying `'unsafe-inline'` with its value. Cloud issue views and `affectedPages()` show them instead of only prose (#1735)
- Rules can declare the check names they emit by outcome class (`meta.checks`: `problem`, `clean` or `skipped`, with the problem checks a clean check `clears`), and the declaration travels in the report's rule meta. `security/leaked-secrets`, `security/hsts`, `security/x-frame-options`, `security/csp` and `content/dev-leakage` declare theirs, so a consumer can tell that "the clean check ran" supersedes a problem check without guessing from names. Nine rules no longer return an empty checks list: `integrity/brand-impersonation`, `fake-auth-overlay`, `obfuscated-script`, `seo-doorway` and `kit-signature` emit a pass when they looked and found nothing; `integrity/cloaking` and `known-malicious-url` emit a skipped check when the probe or threat intelligence did not run, instead of saying nothing; `content/date-agreement` and `schema/rating-scope` emit a pass or a skipped check. No check is renamed. **Scores can rise by about a point:** those rules now record a clean pass where they used to record nothing, and a pass counts toward the score. A test pins the rules that have not adopted the declaration yet, so the list only shrinks and a new rule must declare its checks (#1741)
- `security/leaked-secrets` reports the scripts it could not read: a new info check `leaked-secrets-unfetched` lists each referenced script with no content and a status other than 404 or 410 (a timeout, a 5xx, a refused request, a WAF challenge, a throttled request, a fetch skipped for its budget) and counts scripts the asset fetch cap never requested. While any script is unread the rule no longer passes, so a secret in a script that could not be fetched is never read as removed; a script that is really gone (404 or 410) is not listed. The report's size cap never drops a row that says part of the site was not read (`unread-page`, `scan-truncated`, and `*-unscanned`, `*-omitted` and `*-unfetched` checks), whatever its status (#1749)
- The report counts, per URL-based page type, the pages the crawl knows of and the pages it audited (`scanScope.pageTypes`, JSON `meta.pageTypes` as schema 1.14, `<page-type>` in the llm and XML reports, and a `Page types audited:` line in the text, markdown and console reports), so a capped or Surface audit can say "1 of 36 product pages". A complete audit reports equal counts (#1744).
- The local MCP server has a `list_pages` tool: the page map of a stored audit (the rows of `squirrel pages -f json`) with the `missing`, `duplicate`, `too_long`, `orphan`, `section` and `page` filters and `limit`, `offset` and `hasMore` paging. It reads the project store, so it needs no login and uses no credits. #701
- New rule `crawl/conflicting-index-signals` finds pages that say "index me" and "do not index me" at once: a page listed in a sitemap that also carries at least two signals keeping it out of the index (noindex in the robots meta tag or the `X-Robots-Tag` header, a canonical to another URL, a robots.txt block). It lists each page once, with the signals found and the related rules, and asks whether the page should be indexed. A site that is closed as a whole (80% or more of at least three pages noindexed or blocked) gets a single `site-wide-noindex` info check instead. `crawl/noindex-in-sitemap` keeps reporting and now names this rule on the pages both find (#1771).

### Changed

- The TLS certificate handshake behind `security/tls-certificate` now lives in a shared package (`@squirrelscan/fetchers/tls-probe`) with the same egress checks and proxy handling, and accepts an explicit CONNECT proxy URL. CLI behaviour is unchanged. (#3922)
- When a hosted audit cannot check the TLS certificate, `security/tls-certificate` now says so in plain words, with no advice about networks, proxies or `--offline`. The local wording is unchanged. (#3922)
- The `--publish` help text and the shell completions no longer name `reports.squirrelscan.com`: published reports now live at your organization's address on `squirrel.report`, and links on the old host redirect there.
- The TLS certificate handshake (`security/tls-certificate`) moves back from `packages/fetchers` into the CLI (`apps/cli/src/audit/tls-probe.ts`), its only user, so the shared packages hold no raw socket code. CLI behaviour is unchanged.

### Fixed

- `perf/lcp-hints`: a grouped `lcp-preload` finding over several pages now lists each page's own candidate images in `details.pageEvidence` (capped at 25 pages, with `pageEvidenceOmittedPages` counting the rest) instead of keeping one page's candidates (#1656).
- `crawl/sitemap-coverage` no longer reports a sitemap URL that answered 429 or a bot-wall challenge as a `sitemap-orphans` warning. It is listed in an informational `sitemap-unverified` check with its status, and sitemap URLs a stopped crawl never reached are informational too (#1639).
- A link to a reserved suffix (`.invalid`, `.test`, `.example`) is reported as broken (`no such domain suffix`), not as "not requested": it can never resolve for a visitor. `refused-external-links` now covers only private, loopback, link-local and metadata addresses and its message no longer mentions DNS. A non-resolving name on a real TLD stays broken (`domain does not exist`), and a resolver that times out or fails never marks a host dead (a definitive NXDOMAIN is confirmed on a second lookup). The main check no longer says "All N external link(s) are working" when some links were unverified or never requested: it says how many were verified working out of how many were found. The rule's advice says a lapsed domain can be registered by someone else (#1740)
- **Behaviour change:** `links/broken-external-links` now has severity `error`. An external link confirmed broken (a 404, a 410, a domain that does not exist or a reserved suffix) fails; links that may be broken (a 5xx, a timeout, a TLS or connection error, another 4xx) warn under a new check `possibly-broken-external-links`; a link that failed a first check and awaits its confirming one has its own warning check, `awaiting-confirmation-external-links` ("likely broken, being confirmed"), and is no longer listed as blocked; links that cannot be verified (a bot wall, rate limiting, a refused address, over the limit) inform as before. Confirmed-broken external links now count as failures in the score (#1739)
- **Check rename:** `security/hsts` and `security/x-frame-options` now give each outcome its own check name, as `security/csp` does, so a consumer can tell a missing header from a present-but-weak one. HSTS: `hsts-no-pages`, `hsts-not-applicable`, `hsts-missing`, `hsts-malformed`, `hsts-disabled`, `hsts-max-age-short`, and `hsts` (adequate, unchanged). X-Frame-Options: `x-frame-options-no-pages`, `x-frame-options-missing`, `x-frame-options-allow-from`, `x-frame-options-invalid`, `x-frame-options-csp-frame-ancestors`, and `x-frame-options` (a valid header, unchanged). Findings that carried the old single name re-key once on the next audit (a missing, short or invalid header shows as a new finding and the old one resolves), and anything keyed on `security/hsts|hsts` or `security/x-frame-options|x-frame-options` for a failing outcome must use the new names (#1737)
- **The Quick level summary says what Quick does not check.** The line shown on the level picker now says Quick does not follow links (a linked page outside the sitemap gets a status check only and is not audited) and skips the cloud checks, so a Quick audit with no broken links reads as what it is. (#2729)
- **Behaviour change:** `squirrel report --publish` now publishes as `unlisted` by default; it was `public`. `squirrel audit`, the docs and the agent skill already said `unlisted`, and the help now matches. Pass `--visibility public` to publish publicly (#1730)
- `squirrel skills status` reads the version of a skill symlinked from a checkout, marks it `(linked)` and flags it behind the latest, instead of showing `-`; the checkout is never written (#1730)
- Docs: any command can trigger the CLI auto-update and `squirrel --version` may differ after one; offline and cloud scores are not comparable; the schema-noindex-conflict page says a `header:noindex` source lives outside the page source (#1730)
- `links/anchor-mismatch` no longer reports a "page -> target" pair as the affected page: each item names its source page alone, and the target and anchor text stay in the label, so the llm, markdown, JSON and cloud views agree (#1729).
- **Behaviour change:** the llm report format labels its two kinds of score (`scope="group"` on each `<group>`, `scope="category"` on each `<cat>`) and prints the version recorded in the report as the `<audit version>`, so a stored report no longer reads `0.0.0`. `core/canonical` is now declared severity `error`, matching the `fail` results it emits (relative or invalid canonical, canonical to the home page); its `warn` results stay warnings, and a failing canonical now reports as an error instead of a warning (#1746).
- `perf/render-blocking` now measures how long each script fetched during the audit took to answer and warns, in a new `slow-blocking-script` check, when a synchronous `<head>` script took more than 2000 ms, or more than 1000 ms when it was not the first script fetched from its host (that one pays for DNS and TLS), so a script near the limit does not open and close an issue between audits, with the measured time in the message and on the item. The rule now runs per page (it was copied across a template cluster) because the measurement is looked up by each page's resolved script URLs. Synchronous head scripts were already listed with the stylesheets (#1751).
- `a11y/color-contrast` now measures text with an inline `color` against the background the markup determines: the nearest inline ancestor background, a plain `html`/`body`/`:root` rule in a `<style>` block, or the browser's white when no stylesheet can set one. Low-contrast text such as `#b9b9b9` on white is reported with its colors and ratio. Where a stylesheet the audit does not read may set the background, the text is not reported but counted in a new info check, `color-contrast-unresolved`, which names why. A page with no inline text color now passes, with a note that there was nothing to measure, instead of returning the info message `Limited contrast analysis available` (#1752).
- `images/image-file-size` now names the pages that embed an oversized image in each item's `meta` (`pages`, up to 10, with `pageCount`) and its label (`<url> (1.1 MB, embedded on 2 pages)`), as well as in `sourcePages`, and says so when no crawled page is recorded. `perf/total-byte-weight` now names the largest resource on the heaviest page, with its size, in the message (`..., largest resource <url> <size>KB (...)`) and in the details (`heaviestResource`, `heaviestResourceKb`, `heaviestResourceKind`) (#1753).
- `links/redirect-chains` now labels a chain of two or more redirects with its hop count and every hop (`3 hops: r1 (301) → r2 (301) → r3 (301) → final (200)`) and reports it in its own `redirect-chain-multi-hop` warning, so it no longer reads like a single redirect (#1750).
- `perf/bad-caching` no longer blames Cloudflare for a missing ETag or Last-Modified on pages that send `Cache-Control: no-store`: the validators message names `no-store`, and the freshness check tells `no-store` apart from no caching policy (#1754).
- `security/leaked-secrets` findings now name the pages they sit on: a key in an external script lists the pages that load it in `sourcePages`, and an inline copy on a page is listed with that page in `meta.occurrences`, so `affectedPagesCount` is no longer 0. The rule is renamed from "Leaked Environment Variables" to "Leaked Secrets and API Keys", since a hard-coded key is not an environment variable (#1755).
- `content/dev-leakage` no longer reports an `http://` link to the audited site's own host (for example its logo) as a development host; that is mixed content, covered by `security/mixed-content` and `links/https-downgrade`. #1758
- `security/leaked-secrets` now lists the scripts a `store_scripts` run fetched but the script rule limit kept from the rule: they are counted in `leaked-secrets-unfetched` and up to 20 are named (`not scanned (script limit)`), and the rule withholds its pass while any exist. The check's message now says "the script limit or the asset fetch cap" where it said only the asset fetch cap (#1757)
- `a11y/color-contrast` now reads the page background from same-site linked stylesheets, so text whose background comes from `styles.css` is measured instead of listed as not measured: the asset phase fetches up to 20 same-site stylesheets (1 MB each, same egress rules and fetch budget as scripts) and keeps only the `html`, `body` and `:root` background color. A light background reports the measured ratio, a dark theme does not warn for light inline text, and a stylesheet that fails to load, is on another site, uses an `@import` or overrides the body background in an at-rule such as `prefers-color-scheme` keeps the pair unresolved, never assumed white. A background on any other selector (`.hero { background: #111 }`) is not read, and text inside an element that selector matches is counted as not measured instead of measured against the page background (#1756)
- `links/no-contextual-inbound` only reports URLs that resolved to a page in the crawl. A footer link to a URL that answers 4xx or 5xx is left to `links/broken-links`, a redirecting URL is judged at its destination, and chrome-only targets the crawl never fetched are counted in a skipped check with the not-fetched reason instead of being reported (#1760)
- `perf/content-in-js-bundle` gives the same count and verdict for the same site whatever order the crawl delivered pages, scripts and loading pages in: pages are sampled, chunks ranked and loaders listed in URL order, the single-page message states the measured page count like the sitewide one, and a count that is a floor (pages sampled out, search stopped early) now says "at least N pages (M checked)" (#1761)
- `crawl/soft-404` states one source of evidence: the server's HTML (and that a client-rendered page could differ) or the rendered page content, never both, and no longer says it cannot verify without rendering when it read a render (#1766).
- An image with no `width` and `height` is reported once: `images/dimensions` owns it, and `perf/cls-hints` `cls-images` is now an info row pointing there. Both key the image by its absolute URL, so the `cls-images` finding you were tracking (which keyed the image by its raw `src`) is resolved on your next audit, and the same image stays open under `images/dimensions`. The score is the same as with `images/dimensions` alone (#1768).
- A URL that redirects is recorded as a redirect and no longer audited as a page with the destination's content (#1762). Before, `/old` redirecting to `/new` was counted as a page and listed in the page list of content, metadata, accessibility, performance and legal rules, describing `/new`, which was audited as itself too. Now the crawler stores the redirect (URL, hops, destination) with no body and queues the destination, so it is audited once under its own URL, whether the redirect came from a link, the sitemap or a known URL. `crawl/canonical-chain`, `crawl/redirect-chain` and `links/redirect-chains` still report the redirecting URL and its hops, and the pages-audited count and the "on N pages" counts leave it out. Findings stored against a redirecting URL resolve on your next audit. A redirect that ends in an error or loops, and one to a destination the crawl will not visit (an excluded or not-included path), stay pages as before. A redirect row takes no `maxPages` slot, a slash redirect either way (`/a` to `/a/`) is a redirect while a redirect that only adds a tracking or stripped parameter is the same page, and `links/redirect-chains` reports a page whose canonical names a URL that redirected to it (`canonical-redirects`). **Billing:** pages audited and the page charge no longer include redirecting URLs, so they can be lower than before for a site with redirecting links.
- **Behaviour change:** with `--include-pages`, a URL that redirected is no longer a row of `pages` (it is a redirect, not a page: the destination is listed once under its own URL). Redirecting URLs moved from `pages` to a new `redirects` list, `{ url, finalUrl, status, hops }` each, with `redirectsTotal` (JSON schema 1.15), so a consumer that read `finalUrl` from a redirecting page row still finds it (#1762).
- Rendered audits read the scripts the server HTML sent even when client code removes them after hydration (#1769). The audited script set is the union of the server HTML's and the rendered DOM's (external `src` and inline bodies, deduped, at most 50 added per page), so `security/leaked-secrets` finds a key such as one in a head script a router drops once hydrated, and `perf/critical-request-chains`, `perf/unminified-js` and `perf/render-blocking` list the script as a server-sent resource. The result no longer depends on render timing. Applies when a plain-HTTP copy of the page is available beside the render (`--render-mode all` and `auto`).
- `core/meta-title`, `core/meta-description` and `links/internal-links` no longer report both directions under one check name, which made a 93-character title read "Title too short" once pages were aggregated (#1765). The checks are now `meta-title-too-short` / `meta-title-too-long`, `meta-description-too-short` / `meta-description-too-long` and `internal-links-too-few` / `internal-links-too-many`; each message carries the length and the limit and each item says "under" or "over". `meta-title` and `meta-description` remain the names of the missing-title and missing-description failures. Rules can declare `supersededChecks` (old check name to its replacements): a finding stored under the old name is resolved when every replacement passed, stays failing when one failed (continuing under the new name) and stays carried when one was not checked, in the cloud and CLI merge and in `squirrel report --diff`. Health scores can rise by about 2 points, because a page inside both limits now records two passes where it recorded one; pages that fail are unchanged.
- A check folded across many pages no longer states one page's problem for all of them (#1767). One image missing alt text on 16 pages reads `1 image missing alt attribute, shown on 16 pages` instead of `1 image(s) ... (+15 more pages)`, different items read `14 images ... across 9 pages`, differing counts become a range, and pages that disagree are listed with their page counts. The aggregate carries `details.distinctItems`, `pageMessage` and, when pages disagree, `messages`. The message merge moved to `@squirrelscan/core-contracts/message-merge` and the report re-exports it.
- `schema/coverage-outlier` no longer reports a noindex page (robots meta tag or `X-Robots-Tag` header) for missing the structured data its siblings have. Noindex pages are also left out of the group that sets the norm, and a site where every page is noindex is reported as not applicable instead of passing. (#1770)
- `local/nap-consistency` and `social/asset-divergence` leave noindex pages (robots meta tag or `X-Robots-Tag`) out of their cross-page comparison on an indexed site, on both engine paths, so a staging copy or thank-you page with different details no longer makes the site look inconsistent. A site whose compared pages are all noindex is reported as not applicable instead of a pass (#1773).
- A check folded across pages whose messages differ by a per-page measurement in parentheses states the range and the pages, for example "Slow server response (850 to 1200ms) on 2 pages", and a list of distinct problems reads "Multiple H1 tags found (2 to 5) on 3 pages; H1 tag is empty on 2 pages" instead of repeating the sentence per value (#1767).

## v0.0.178 (2026-11-11)

Structured data checks now say what they could and could not read. The schema product rule reports each of name, description, image, price and availability as present, absent or unknown, and two new informational checks report merchant identity for a confirmed shop and the contact channels an organization publishes. Products written as Microdata or RDFa, and a ProductGroup with its variants, are now read as products, a price of 0 counts as declared, and price or availability is found on any offer or variant. A truncated or failed read, or a JavaScript-only product shell, leaves the fields unknown with an info result where the missing-field checks used to warn, so some pages move between info and warn. The api-catalog check accepts only a non-empty linkset and reports a 403 or 429 as not checked, the Agents score line says it covers the scored agent experience rules, with llms.txt, Markdown response and AGENTS.md listed separately, and the editor summary request now carries check-level evidence so it stops recommending what a site already has.

### Added

- `schema/product` reports name, description, image, price and availability as present, absent or unknown in a new informational `product-field-evidence` check, with the representation each was read from (JSON-LD, Microdata or RDFa). Scoring and severity change on some pages: products written as Microdata or RDFa, and a `ProductGroup` with its variants, are now read as products, so a page that used to get the info result `No Product schema found` can now warn on `product-required` or `product-offer-details`. A price of 0 now counts as declared, and price or availability found on any offer, variant or `AggregateOffer` counts, not only the first offer. In the other direction, a truncated or failed read, and a JavaScript-only product shell, now leave the fields unknown with an info result where the missing-field checks used to warn, so some pages move from info to warn and others from warn to info. The CLI decides from the page markup alone: the ecommerce shop profile comes from cloud site metadata (#1652).
- `schema/organization` reports machine-readable merchant identity for a confirmed shop in a new informational `organization-merchant-identity` check: an actual name plus a declared address or a tax or company identifier is present, text-only (visible legal-notice text), absent or unknown. A generic `identifier` counts only as a PropertyValue whose `propertyID` names a company, tax or registration id. `@id`-linked entities count like nested ones, a failed or truncated read is unknown rather than absent, and it makes no legal-compliance claim (#1653).
- `schema/organization` reports contact channels separately in a new informational `organization-contact-channels` check: structured ContactPoint (or organization) telephone and email, `@id`-linked entities, visible `mailto:` and `tel:` links, and a contact form. A truncated or failed read leaves unobserved channels unknown rather than missing, and no requirement to publish contact details is implied (#1654).

### Changed

- Reports say what the Agents score covers: the scored agent experience rules, without `llms.txt`, Markdown response or `AGENTS.md`, which are listed as separate site-level signals that never move the score (#1386).

### Fixed

- The editor summary request now carries check-level evidence (`checks`: the checks that failed or warned, and the security and agent-experience checks that ran clean), so cloud summaries stop recommending headers or files the site already has (#3944).
- `ax/api-discovery` validates `/.well-known/api-catalog` as a non-empty JSON linkset instead of accepting any JSON 200. An empty linkset, a `linkset` that is not a list, JSON without a `linkset` member, an OpenAPI document at the catalog path, malformed JSON and a 200 HTML fallback each report their own state (`details.apiCatalogState`), and HTTP 401, 403, 408, 429 and 5xx on the API paths report not checked instead of missing. No new probes. (#1650)

## v0.0.177 (2026-11-11)

The installer's failure report now says where a failed request was going and which IP family it used, so a report from a machine that cannot reach us can be diagnosed from the report alone. After a failed request to squirrelscan or GitHub it makes one short, bounded request to that same host, outside any proxy, only to read the family, and sends nothing else. A host you set yourself is reported as custom and never probed, a request that failed and then succeeded on a retry is no longer blamed for a later unrelated error, and a failure before the first named step reports startup. The analytics duplicate-tags rule now reads every vendor loader as a URL: an uppercase ID parameter counts, and a lookalike host is no longer mistaken for Segment, Amplitude, Heap, Hotjar or Clarity. The fake-auth-overlay docs state every selector limit exactly, including that a style block is read as applying whatever its media or type attribute says, and the Security rules page shows the right rule count.

### Fixed

- **`analytics/duplicate-tags` reads every vendor loader as a URL.** A `?ID=` in capitals counts like `?id=`, and a lookalike (`evil.example/?x=cdn.segment.com/...`, `cdn.segment.io.evil.example`, a host hidden behind userinfo) is not mistaken for Segment, Amplitude, Heap, Hotjar or Clarity, as it was already not for Google Tag Manager. A port, userinfo or leading whitespace on the real host still counts, and so does a template-literal inline snippet. (#1691)
- The Security rules page states the right rule count (24), and the docs count guard now also checks every per-category count sentence in `docs/rules/*/index.mdx` and every "N+ rules" and "N categories" in the README and the docs index against the rule registry, so a prose count that falls behind fails in this repo's CI.
- `integrity/fake-auth-overlay` limits restated exactly (#1566, #1581, #1576): the v0.0.175 note that `:nth-child()` and `:lang()` arguments are not checked is out of date, they are (an invalid argument drops the whole selector list, at the top level, in `@media` and nested). What a decoy cannot do: a part that is valid in some engine (an unknown pseudo name such as `:bogus`, the `s` flag, a media-state pseudo-class Chrome lacks) keeps the rule as undecided instead of dropping it, so `.cover, :bogus{position:static}` does not hide a cover, but it is not dropped whole as Chrome does; a cover written that way is read as a lone signal. Remaining limits: undecided rules cannot disable a decided cover, `@layer` order is not modelled, a `<style>` with a `media` or `type` that keeps it from applying is read as applying, and a legacy quirks-mode doctype is read as standards mode. New tests pin the htmlparser2 `entityStart` field the class cut reads, so a dependency bump that drops it fails a test.
- **A failed `install.sh` network request says where it was going and over which IP family.** The failure report (report version 4) now carries `host` (`install.squirrelscan.com`, a GitHub host, or `custom` for an endpoint you set yourself, never a custom name) and `ip_family` (`v4`, `v6` or `unknown`), read from curl's own "Trying" line by a detached probe that never delays the install. A request made inside a command substitution used to lose its host, so a report said "an unknown host" for a request that had been made; the host is now kept in a small state file. A failure before the first named step reports `startup`, not `init`. After a failed request to our host or GitHub, the installer makes one short probe request to that same host (outside any proxy, a few seconds at most, in the background, and only after the failure) to learn the IP family, and sends nothing else; a custom endpoint is never probed. A host that failed and then succeeded on a retry is no longer reported for an unrelated later error, and a `#` in an endpoint URL no longer makes a foreign host read as ours. (#1681)

## v0.0.176 (2026-11-11)

Nine new audit rules: crawl/rendered-signal-mismatch (a canonical, noindex, title or H1 that JavaScript changes after load), crawl/indexable-search-results (internal search pages open to indexing), links/click-depth (indexable pages too many clicks from the homepage), content/duplicate-content (indexable pages with identical body text), i18n/hreflang-targets (hreflang links that point at the wrong place), analytics/duplicate-tags (the same analytics tag installed twice), url/session-ids (session IDs in URLs), security/password-form-get (password forms sent by GET) and a11y/svg-img-alt (SVG images with no accessible name). Two things change for existing audits: each site's first audit after the upgrade re-collects its page signals once, and health scores can shift by a point or so because the new rules add passes and findings.

### Added

- New rule `url/session-ids`: a page URL or an internal link carrying a session ID (`PHPSESSID`, `jsessionid` in the query or as a `;jsessionid=` path parameter, `sid`, `sessionid`, `session_id`, `ASPSESSIONID*`, `CFID` with `CFTOKEN`) is a warning, with the value masked. The value must look generated, by name class: `PHPSESSID`, `jsessionid`, `session_id` and `ASPSESSIONID*` flag any value of 8 or more characters that is not all digits or an all-lowercase hyphenated phrase, while `sid` and `sessionid` need 16 or more characters with a letter and a digit and no hyphenated word pair.
- **`content/duplicate-content` reports indexable pages that share identical body text.** Pages are grouped by a hash of their rendered body text (titles and markup are not part of it), and each group of two or more pages that do not resolve to one canonical is reported once, largest first, with every URL. Noindex pages, redirects, error responses, pagination pages, localised versions that list each other as hreflang alternates and pages under 100 words are left out and counted in the details. A group whose URLs differ only by tracking parameters, trailing slash or letter case is flagged as a URL form problem. Exact matches only. (#1690)
- **New rule `i18n/hreflang-targets`: hreflang links that point at the wrong place.** It judges each hreflang target the crawl already fetched, with no extra requests: a redirect (warning, with the final URL), a 4xx or 5xx (error, with the status), a `noindex` page or one whose canonical is another URL (warning, with the reason), and a target that has hreflang links but none back to the source page (error, each pair once). Targets the crawl did not fetch are counted as not checked, and a site with no hreflang links gets a skipped result. (#1686)
- New rule `analytics/duplicate-tags`: warns when one page installs the same Google Analytics 4 measurement ID, Google Tag Manager container or analytics site ID more than once, which counts every visit twice (#1691).
- New rule `links/click-depth` lists indexable pages more than 3 clicks from the homepage by shortest link path, deepest first with each depth. The threshold is the `maxDepth` rule option, a crawl stopped at its page cap says depths are a lower bound, and pages with no link path are left to `links/orphan-pages`. Advisory weight.
- **`crawl/indexable-search-results` reports internal search result pages that search engines can index.** A `/search` path with a query, a search parameter (`s`, `q`, `query`, `search`, `keyword`) on a page that shows results, or a URL matching the site's WebSite `SearchAction` target counts as a search result. Pages with `noindex`, a robots.txt `Disallow` or a canonical to a non-search page are not listed. The finding says how many were found and how many are indexable, and names both fixes. (#1696)
- New rule `security/password-form-get`: a form with a password field that submits by GET (an explicit `method="get"`, a form with an `action` and no method, or a GET `formmethod` on a submit button) is an error. A form with no method and no action, which is how a React, Vue or Svelte login form looks in the DOM, is a warning (it falls back to GET only if its script fails; `method="post"` removes the risk), and one submitted by an inline handler with no action is reported as not determined. The action a finding shows has its query, fragment and credentials removed.
- New rule `a11y/svg-img-alt`: an inline `<svg role="img">` with no accessible name (no direct `<title>`, `aria-label` or resolving `aria-labelledby`) is an error. Hidden svgs and clickable ones `a11y/aria-labels` already reports are left out.
- **`crawl/rendered-signal-mismatch` flags a canonical, noindex, title or H1 that JavaScript changes after load.** It compares the raw HTML with the cloud render of the same page and reports four checks: `canonical-mismatch` and `noindex-mismatch` fail, `title-modified` and `h1-modified` warn, each showing the raw and the rendered value. A canonical that differs only by trailing slash, host case, default port or fragment is the same canonical. `noindex` is read from every robots and googlebot meta tag, so a second tag a script appends counts, and a canonical the script adds that is the page's own URL is a warning rather than an error. It reads the render `ax/content-without-js` already reads, so it adds no credit charge beyond the page's audit, and it reports one skipped check, never a pass, on a browser-rendered crawl or when there is no render result. (#1684)

## v0.0.175 (2026-11-11)

Reports now say what happened to the local store and to cloud rendering: `meta.storeIntegrity` tells you when page bodies were evicted since an audit ran (JSON schema 1.10), and a `render` block records the render mode, the pages rendered and fetched plain, and why rendering fell back (schema 1.11), with a line on the console. `squirrel audit` and the MCP server share one run lifecycle, so the terminal status is sent once and a second Ctrl-C still lets it land, and a Ctrl-C'd crawl is recorded as stopped and resumes. `links/broken-links` counts the targets that answered a refusal or a throttle, `ax/ai-crawlers` warns when Googlebot is blocked for the audited URL, `core/canonical` flags a canonical that points at the home page, `a11y/meta-refresh` reads the Refresh response header, `ax/content-signals` tells absent, declared, invalid and not checked apart, and the cloud fetcher's waiter has one state instead of three booleans.

### Added

- `ax/content-signals` tells absent, declared, invalid and not checked apart (`details.state`). A robots.txt that was refused, failed or cut at the 512 KiB read cap is reported as not checked instead of as no Content-Signal declared; a plain 404 still counts as absent.
- `a11y/meta-refresh` also reports a `Refresh` response header: a redirect names the target and delay, a header with no URL is a reload, and a page with both the header and a meta refresh gets one finding naming both. The rule now runs per page, and its solution recommends a 301 or 308 redirect.
- **`core/canonical` flags a page whose canonical points at the home page.** A template that hard-codes the canonical to the site root tells search engines that every page it renders duplicates the home page, and the pages drop out of the index; the URL is well formed, so the rule passed it. A new `canonical-to-homepage` check fails when a page that is not the home page declares the site root as its canonical (the tag first, then the `Link` header), and warns for a locale home page such as `/en/`. The root with a trailing slash, `/index.html` or the `www` or bare host is one root, a root with a query string is not, a page that redirects to the home page is not flagged, and every other page gets the same result as before. (#1685)
- **`links/broken-links` counts the targets that answered a refusal or a throttle.** Every `broken-links` row now carries `refusedTargets` (a 401, a 403 or a bot-wall challenge) and `rateLimitedTargets` (a 429) in its coverage details, next to `linkTargets`, `probedTargets` and `unfetchedTargets`. Those targets are not broken and not unfetched, and nothing is known of the page behind them, so `linkTargets` less `unfetchedTargets` over-counts what was observed; subtract these two as well. No check message, item or status changes. (#1679)
- **A render that fell back to plain HTTP is visible in the report.** When cloud rendering stops partway (out of credits, the render service failing, a signed-out or unreachable cloud), the audit now prints one line with the reason and how many pages were rendered, and the JSON report gets a `render` block (`requested`, `mode`, `pagesRendered`, `pagesFetchedPlain` and a `fallbackReason`) with a matching `<render>` element in the LLM report, so an agent can tell rendered pages from plain-HTTP ones. (#1664)
- **`squirrel pages` and `squirrel entities` say when page bodies were evicted, and `report` puts the count in its JSON.** Content-store eviction is global by size cap, so an audit's page bodies can be gone later, and only `report`, `--resume` and re-audits said so. `pages` and `entities` now print the same notice on stderr (their rows are built from stored page data, so the output is complete), and with `--format json` all three carry `storeIntegrity` (`status: "evicted"`, `evicted`, `stored`): `meta.storeIntegrity` in the `report` JSON, a top-level field in `pages` and `entities`. It is absent when every body is still there. All readers share one census. (#1667)

### Changed

- **`ax/ai-crawlers` warns when Googlebot is blocked for the audited URL.** The `search-engine-access` check was info only. A robots.txt that blocks Googlebot from the site root or for the entry URL usually means the site is not indexed, often by a staging `Disallow: /` left in, so that check now warns and counts toward the score. An `Allow` override, an allowed Googlebot and a block of any other engine (`Bingbot`, `Applebot`) stay info, and `details.bots` still lists every bot. (#1680)

### Fixed

- **A second Ctrl-C no longer leaves the run waiting for the server to reap it.** `squirrel audit` handled the first interrupt with `process.once`, so a second Ctrl-C while the "cancelled" status was being sent killed the process under it, and the run sat pending until the server's reaper closed it as failed. The handler now stays installed: a later signal waits for the status already in flight, for at most 3 seconds, and then exits. The CLI and the MCP server also share one run lifecycle now, so the terminal status is sent at most once on every exit path and "running" can never be sent after it. (#1663)
- **A Ctrl-C'd crawl is recorded as `stopped`, not left `paused`.** The crawler's own `stop()` writes `paused` first, and the interrupt handler only marked crawls that were still `running`, so the stored status said paused where the audit was stopped. The handler now writes through the same guarded status write as every other change, which allows `stopped` from `running` or `paused` and never touches a crawl that already finished. `--resume` continues it as before. (#1672)
- **A report's "failed or blocked" and `--max-duration` partial status each have one definition.** `isAuditFailed` and `isScoreless` in `@squirrelscan/core-contracts` replace the check that was written out in about fifteen places, and one function, `withMaxDurationCut`, now makes a time-limited audit `partial` for both the live run and `squirrel report` rebuilding it from the store, so the two cannot disagree. Reports read as before. (#1662)

## v0.0.174 (2026-11-11)

Reports say why a rule did not give a verdict (JSON schema 1.9), `squirrel audit` has one exit code precedence with the outcome in the JSON and LLM reports, `--resume` says why it started a new crawl, an expired login is called out, settings writes no longer lose each other, and five rules stop flagging hidden, presentational and symbol-only content.

### Added

- **Reports carry a typed `outcome` for a rule that did not give a verdict.** `skippedChecks` and `notChecked` entries in the JSON report have `outcome`: `coverage_gap`, `timed_out` or `errored` (a rule that threw is told apart from one that ran out of time), beside the `reason` string, which is unchanged. One table in `@squirrelscan/core-contracts` now says what each coded skip reason means (`classifyRuleOutcome`, with `not_applicable`, `ran` and `disabled` as the other outcomes), and the checks that read skip reasons (`isRuleNotApplicableReason`, `isRuleWideGapSkipReason`, the not-checked set) derive from it, so a new reason without an entry fails a test instead of being misclassified. The JSON schema version is 1.9. (#1661)
- **`queued` is a run status, and a run's phase is a typed list.** `AgentRunStatus` in `@squirrelscan/core-contracts` now includes `queued` (a run waiting for a container slot, which starts by itself; not terminal), so a client no longer types it away, and the REST API docs and the `list_audits` tool say queued runs are listed. `RunPhase` (`crawling`, `external-links`, `cloud`, `rules`, `walk`, `complete`) and `RunNotice` (`memory_pressure`, `crawl_scope`) are exported, `RunSyncDelta.phase` is `RunPhase | null`, and `nextVisiblePhase` keeps a notice from overwriting the phase shown. (#1665)

### Fixed

- **A crawl's status can no longer go backwards.** `stop()` after a crawl completed used to write `paused` over `completed`, and a late worker could rewrite a URL the frontier had already finished or that a resume had re-queued. Crawl and frontier status writes now follow one transition table (documented under Crawl status in the storage docs), checked in the same statement as the write. A write the table does not allow is ignored: it never throws and never stops a crawl. `--resume`, re-crawls and `squirrel analyze` move through the same edges as before. (#1659)
- **`squirrel audit` computes its exit code in one place, and the JSON and LLM reports carry it.** The code came from 34 assignments that overwrote each other, and an explicit `--publish` that failed returned early and skipped the blocked code and the `--fail-on` gate. Now one precedence table decides it (documented under Exit codes): a blocked site with a failed explicit `--publish` exits `3` instead of `1`. A failed automatic publish still exits `0`, the documented choice, and is now visible: `--format json` has `outcome` (`exit_code`, `status`, `publish` with `status` and `reason`) and `--format llm` an `<outcome>` element. Both reports are written after publishing, so they can include its result. (#1657)
- **An expired or rejected login says so.** Both used to read as signed out with no message, so a run quietly lost its cloud features, and a login the server had revoked was sent again on every command. Now the credential has a state (`env`, `login`, `expired`, `rejected` or `none`): the commands that run the session check print one stderr line naming `squirrel auth login` when the stored login is expired or rejected, a 401 from the production API on an account route (`/v1/auth/*`) is remembered for 24 hours so later commands do not send the login again, and `squirrel auth status` (and `--json`, as `credentialState`) reports the state. A 401 from another route, or from a server set with `SQUIRREL_API_SERVER`, is not remembered, and a login with an unreadable expiry reads as expired. (#1666)
- **Settings writes no longer lose each other, and one update state drives the banner, the prompt and doctor.** Two commands saving different settings at the same moment (a background auto-update and a foreground `squirrel login`, for example) both persist: each writer changes only its own keys under a lock file beside `settings.json`, and a lock left by a dead process is taken over. Whether an update is pending, being attempted, failed (fallback), snoozed, dismissed or applied is now derived in one place, and `squirrel self doctor` shows it next to the pending version. (#1660)
- **`squirrel audit --resume` and `squirrel crawl --resume` say why they started a new crawl.** The resume decision is now one function shared by both commands. When a requested resume does not happen (no previous crawl, the previous crawl finished or failed, its data was reclaimed, the include, exclude or URL settings changed, `--refresh` was passed, or another live process owns the crawl) the reason is printed on stderr, and `--format json` carries `meta.resume` with `requested`, `resumed`, and the `reason` code and `message`. The old "previous crawl completed" message never printed, because a finished audit is `crawled` or `analyzed`, not `completed`. (#1658)
- **`images/offscreen-lazy` names every image it reports and says how below the fold was decided.** An `<img>` with an empty `src` (filled in later by script) no longer produces an item with an empty id: it is named by its `data-src` file, then its `srcset` or `data-srcset` file, then its selector path with a short snippet of its tag. The finding's details give the `above_fold_count` value and state that no viewport is measured in an HTTP-only audit. (#1644)
- **`a11y/label-content-name-mismatch` ignores symbol-only visible text and controls that are not rendered.** `<button aria-label="Schließen">✕</button>` passes: visible text with no letter or digit (`✕`, `×`, `☰`, `›`, emoji) is an icon, not a label a user would speak. A control under a `hidden` or `display:none` ancestor or in a closed `<dialog>` is skipped, and one a style may hide but squirrel cannot settle is reported as unconfirmed. Real visible text with an unrelated `aria-label` still fails. (#1645)
- **`a11y/aria-required-parent` no longer flags the items of a progressbar list.** A native `<li>`, `<option>`, `<tr>`, `<td>`, `<th>` or table section inside an ancestor whose children are presentational (an explicit `role` of progressbar, img, button, checkbox, slider, tab and the others WAI-ARIA lists, or a native `<progress>` or `<meter>`) is not in the accessibility tree, so `<ol role="progressbar"><li>` no longer reports four listitems missing a list. A focusable element (`tabindex`, `contenteditable`) is still checked, and a genuine orphan `<li>` still fails. (#1640)
- **`a11y/table-duplicate-name` counts only tables in the accessibility tree.** A table inside a closed `<dialog>`, or under a `hidden` (not `hidden="until-found"`), `inert`, `aria-hidden="true"` or `display:none` ancestor, is no longer compared with the exposed tables, so two "Size" tables in separate closed dialogs are not a duplicate. Excluded tables are counted as `hiddenTables` on the check's details, and a table a style may hide but squirrel cannot settle is reported on `table-duplicate-name-unconfirmed` instead of as a duplicate. Two exposed tables with the same name still warn. (#1637)

## v0.0.173 (2026-11-08)

A page the parser cannot read no longer reports missing titles and headings, `content/mojibake` and `links/anchor-mismatch` handle more real text correctly, `ax/ai-crawlers` reports search-engine bots, the macOS Intel binary runs on older CPUs, and the REST API docs cover rate limits and unknown request fields.

### Added

- The REST API docs and the OpenAPI file state that `POST /v1/agent-runs` from an API key answers an unknown top-level field with a `400` `VALIDATION_ERROR` naming it, so a typo such as `conifg` fails instead of running a default audit, and list the accepted top-level fields.
- **`ax/ai-crawlers` reports Googlebot, Bingbot and Applebot with a path-aware verdict.** A new info check, `search-engine-access`, evaluates each search-engine bot against the audited URL with the shared robots.txt matcher and says whether it is allowed, blocked from the site root, blocked for that path only, or blocked at the root but re-permitted for that path by an `Allow` rule. Applebot with no group of its own follows the Googlebot group, as Apple documents. The 24 AI tokens and their checks are unchanged.
- The REST API docs state the per-key request limit: 60 requests per minute on Free, 300 on Starter, Team and Enterprise, for `POST /v1/agent-runs` and `POST /v1/reports` (the read endpoints are not metered), with the `RateLimit-*` and `Retry-After` headers and the plain string `429` body. The OpenAPI file no longer lists the limiter's `429` on the read endpoints and shows the real body.

### Fixed

- A page whose markup could not be parsed at all (read as an empty document, with the `html-parse` warning on `crawl/html-size`) no longer reports what it was never seen to have. The page rules that read the markup (title, H1, meta description, `lang`, viewport, thin content, no `<main>` and the rest) are skipped as not evaluated with the reason `unread-page`: it is listed under `skippedChecks`, and a prior finding on that page carries instead of resolving. The rules that judge the URL, the response (headers, timing, size, MIME type), or the raw HTML still run: `a11y/focus-visible`, `analytics/consent-mode`, `content/mime-type`, `core/doctype`, `crawl/html-size`, `integrity/kit-signature`, `perf/browser-required`, `perf/cache-headers`, `perf/compression`, `perf/http2`, `perf/ttfb`, `security/cookie-flags`, `security/https` and the `url/*` rules. The cloud analysis rules (`ai/llm-parsability`, `eeat/authority-signals`) are skipped too, and the page is not sent to the cloud, so it costs no credits. The page is left out of the site-level data (no page_features row, no collectors), so the site rules that compare pages (word-count norm, asset divergence, NAP consistency, template discontinuity, duplicate titles) never count it, and it is not the template representative whose verdicts are copied to its cluster. Known gaps: the page's outgoing links are not read, so `links/orphan-pages` can flag a page only it linked to, and the site-metadata payload still includes the page. No input known today reaches this path (a class attribute is cut instead), so this is a safeguard (#1570)
- The macOS Intel (`darwin-x64`) binary is now built with Bun's baseline target, like the other x64 builds, so it no longer dies with an illegal instruction (exit 132) on Intel Macs whose CPU lacks AVX instructions #1562
- **`content/mojibake` reports the Portuguese and Spanish lowercase accents.** `Ã£`, `Ã¡`, `Ã³`, `Ãº`, `Ã` plus a soft hyphen, `Ã¢`, `Ãª` and `Ãµ` in place of ã, á, ó, ú, í, â, ê and õ are detected, while correctly encoded text and uppercase words such as `MANHÃ` stay clean. (#1623)
- **`links/anchor-mismatch` no longer warns on a German compound head noun or a generic listing label.** `Handschuhe` linking to a page titled `Fahrradhandschuhe` shares a word, and a label made only of listing words (`Alle Artikel`, `View all posts`) pointing at an article or blog listing is counted as not judged. An unrelated anchor still warns. (#1626)

## v0.0.172 (2026-11-07)

Three rule false positives are fixed (entity-conflicts, broken-anchors, mojibake), the entity map compares legal identifiers, and the REST API docs cover the rules catalogue, partial reports for rule-filtered runs and per-rule results.

### Added

- **`ax/content-without-js` says why it did not run when a hosted run has rendering switched off.** A run configured with `render: false` never asks the cloud render service, and the rule now skips with "render disabled by the run config" instead of "not applicable to this site type". No browser is paid for, as before; only the reason changed.
- The REST API docs describe `GET /v1/rules` (the rule catalogue with `requiresCloud` and `requiresRender`), the partial report of a rule-filtered run (`report.partial`, null scores), the typed `results[]` list with its status and skip reason values, and a null run-level `healthScore` with `partial: true` for such runs.

### Fixed

- **`schema/entity-conflicts` no longer reports a localized `url` alias of one entity (#1615).** A Service with one `@id`, the same name and provider, and a page-specific `url` on reciprocal hreflang alternates was reported as a conflicting URL. That is now excused when `url` is the entity's only disagreement, each `url` is the address of a declaring page, every pair of pages with different values lists each other as hreflang alternates (reciprocal, neither page canonicalised elsewhere, `x-default` never counts), at most 40 pages declare the entity, and the entity says the same thing about `provider`, `brand`, `publisher`, `creator`, `author`, `worksFor` and `member` on every page, whether as a reference, a nested object or a bare string. Other properties, such as `offers` or `areaServed`, may differ per locale. Without reciprocal alternates it still warns, and a differing telephone, provider or legal identifier is never excused. The entity map still lists the `url` conflict for an aliased entity; the rule is the verdict.
- **`links/broken-anchors` no longer calls an id that an inline script names definitely missing on an unrendered page (#1616).** A server-rendered page can add a target id from inline script at init (`el.id = "size"`). Fetched without a browser, the id is not in the HTML, so the link was reported as broken. When a quoted string of up to 64 characters in an inline script of the target page equals the missing fragment, the link is now listed under `unconfirmed-anchors` (info). This is a name match, not a creation test, so a generic fragment such as `#contact` can be unconfirmed by an unrelated mention. Reading is capped at 256 KB of script text and 1,024 distinct strings per page, and truncation demotes nothing: later strings are not read. A missing id no script names still warns, a static id still passes, and a rendered audit reads the initialized DOM as before. The `unconfirmed-anchors` message now reads "target a page that was not rendered and may add the id with JavaScript".
- **`content/mojibake` no longer flags valid uppercase Portuguese words (#1617).** `MANHÃ`, `IRMÃ` and `MAÇÃ` before a space were reported as `utf8-as-latin1` corruption because the sequence for `à` was written with a regular space. Decoding the UTF-8 bytes C3 A0 as latin1 gives `Ã` plus a no-break space (U+00A0), so the rule now matches that, and the same for `Â`. Genuine corruption such as `cafÃ` plus a no-break space still reports.
- **A hosted run with rendering switched off no longer lists `ax/content-without-js` as a locked rule.** The "render disabled by the run config" skip is the run's own choice, so it stays off the "check didn't run, re-run without `--http`" banner and the locked-rules list, as `not applicable` already did.

### Changed

- **The entity map compares six legal identifiers, which adds conflict rows (#1615).** `legalName`, `vatID`, `taxID`, `leiCode`, `duns` and `iso6523Code` are now compared per entity across pages, so two pages that declare one `@id` with different values produce a conflict that `schema/entity-conflicts` and `squirrel entities --problem conflict` list. Existing sites can see new rows. Values are compared without case, spaces, dots or hyphens, a page that omits one is not a disagreement, the conflict shows each page's own spelling, and a `legalName` translated per locale is a conflict on purpose. They are compared, not stored in `properties`. A node that also has a `url` conflict can carry an `@identity` entry in `conflicts`, a guard for the alias check that the rule does not report.

## v0.0.171 (2026-11-06)

Audit rules can come from an allowlisted plugin, the CSP rule names first-party proxy paths, leaked-secret values are capped, and the cloud REST API documents a rule filter.

### Added

- **`security/csp` reports a first-party proxy path that `'self'` trusts (#1604).** A policy that allows only `'self'` for scripts also allows a same-origin path that proxies third-party code. When a crawled script loads from a documented proxy prefix (`/_vercel/insights`, `/_vercel/speed-insights`, `/ingest`, `/stats`, `/plausible`, `/umami`), the rule adds an info check `csp-self-proxy-script` naming the path. The list is a fixed constant and the check reads only the header and the crawled script URLs, with no network. No rule meta text changed.
- **`squirrel audit` runs audit rules from a plugin (#1599).** A plugin file that registers page and site rules, named in `[plugins]` in `squirrel.toml`, runs in the same pass as the built-in rules, so `--rule-include`, `--rule-exclude`, `[[ignore]]`, scoring and the report treat its issues the same way. A plugin loads only when `plugin_allowlist` in `~/.squirrel/settings.json` pins it: the id, the absolute path of the file and the SHA-256 of its contents. A project config alone never loads or runs a plugin file and can only select among pinned files, a bare id approves nothing, and the audit prints why a named plugin was skipped and the line to add. The pinned bytes are hashed and imported from a private copy under `~/.squirrel/plugin-cache/` (mode 0700, deleted after the load, refused when a `node_modules` sits above it), so a swap after the check runs nothing different. An approved plugin runs fully trusted: `allow` limits what an honest plugin registers and is not a sandbox. `register` may be async, and a throw or rejection fails the load naming the plugin. A plugin rule id lives in a namespace of its own and cannot replace a built-in rule: a clash fails the load and names the id. Plugin rules are left out of the public rule counts. An embedding host can pass an in-process plugin snapshot to `runStreamingRules`. See [Plugins](https://docs.squirrelscan.com/configuration/plugins).
- The REST API docs describe `POST /v1/agent-runs` with a `config` object, an include-only `enabledRulePatterns` rule filter that uses the same matching as `--rule-include`, and `render` and `ephemeral` flags. The rule include and exclude matcher now lives in `@squirrelscan/rules`, so the CLI and the cloud API share one implementation; CLI behaviour is unchanged.

### Fixed

- **Leaked-secrets findings cap the stored value length (#1592).** The caps counted findings, not bytes, so one generic assignment with a 1 MB value was kept whole and 100 such pages held about 100 MB of value text. A stored value is now cut to 2,048 characters, which covers the longest ordinary structured secret (a 2048-bit PEM private key is about 1,675 characters); classification still sees the full value, a cut finding is still reported and marked with `truncated: true` in the check item, and `length` keeps the full length. Check items gain the `truncated` field, so consumers of the rule output that regenerate from check metadata should pick it up.

## v0.0.170 (2026-11-05)

A hyphenated word in an anchor now matches its closed form, the CSP rule reads `script-src-elem`, and technology detection knows seven more third-party scripts.

### Fixed

- The console report counts the affected pages of a check from its items as well as its page list, so a check whose pages sit on its items shows its page count like the other formats do (#1307).
- `links/anchor-mismatch` no longer warns when a hyphenated compound in the anchor, joined, exactly equals a word of the target (`Online-Shop` and `Onlineshop`, `E-Mail` and `Email`), or the reverse. Only the whole hyphenated run is joined; neighbouring parts are joined only in a URL slug. #1598
- `security/csp` reads `script-src-elem`, which overrides `script-src` for script elements, so a stricter or looser element directive is judged as the browser applies it, while inline event handlers stay judged on `script-src-attr` (falling back to `script-src`, then `default-src`); `script-src-elem` alone is not script control (#1600).
- Technology detection recognizes DebugBear, Partytown, AppsFlyer, WalletConnect / Reown, Magic and Vercel Web Analytics and Speed Insights, finds Microsoft Advertising UET loaded from `bat.bing.net`, and reports the Cloudflare beacon as one technology, Cloudflare Web Analytics, instead of two (#1600); script filenames must end at a URL boundary, so `script.json` or `partytown.js.map` is not a match.
- `analytics/gtm-present` reports Google Tag Manager as info, a code-injection surface to control, instead of a pass, and no longer reads a `gtag.js` URL as a Tag Manager container (#1600).

## v0.0.169 (2026-11-05)

Technology detection reads the script URLs of a bundler resource list again: v0.0.168 looked for `uri` and `url` fields, but the lists use `id`.

### Fixed

- **Technology detection reads a bundler's `__bundler/ext_resources` list through its `id` field again (#1550).** v0.0.168 read only the `uri` and `url` fields of the list, but the lists on real standalone-HTML bundles are arrays of `{"id": "<script URL>", "uuid": "<uuid>"}` objects, so none of the 20 loaders in them were detected. An `id` now counts as a script URL when it is an http or https URL or a path starting with `/`, `./` or `../` (same bounds, unsafe-character rules and skip counter as an import map); a bare token or UUID id, the `uuid` and every other text in the list (a description) stay inert.

## v0.0.168 (2026-11-05)

Technology detection reads real loaders again where #1550 had hidden them: scripts held back by a delay or consent plugin (WP Rocket, Perfmatters, NitroPack, SiteGround, Rocket Loader and others), and a preconnect to a Supabase project origin.

### Fixed

- **Technology detection reads a loader a delay or consent plugin parks in a wrapper script type again (#1550).** v0.0.165 treated every script type that is not JavaScript as data, so a Clarity, Tag Manager, Facebook Pixel or Google Analytics loader that WP Rocket (`rocketlazyloadscript`), Perfmatters (`pmdelayedscript`), NitroPack (`nitropack/inlinescript`), SiteGround Optimizer (`text/sg-delayed-inline`), a cookie-consent blocker (`javascript/blocked`) or Cloudflare Rocket Loader (`<hash>-module`) swaps to JavaScript later was no longer detected (about 100 pairs on 76 of 37,248 corpus sites, Clarity the hardest hit). `text/babel` is read too, and a bundler's `__bundler/ext_resources` list is read like an import map: only the `uri` and `url` fields of its entries count as script URLs (bounded like an import map), and every other text in the list, a description with a vendor URL for example, stays inert. The rule stays narrow and explicit: a type reads as code only when it is one of the known wrapper names, matched whole (23 exact names, WP Rocket `rocketlazyloadscript` and `text/rocketlazyloadscript`, Perfmatters `pmdelayedscript`, NitroPack `nitropack/inlinescript` and `nitropack/javascript`, SiteGround `text/sg-delayed-inline`, LiteSpeed `litespeed/javascript`, `bv_inline_delayed_js`, `pslazyscript`, `airfleetlazyloadscript`, `lazyjs`, `text/prosyo-later`, `o/js-lzl`, the consent blockers' `javascript/blocked`, `text/javascript-blocked`, `text/javascript_blocked`, `application/ecmascript-blocked` and `text/blocked`, `easyoptscript`, `application/x-imovisor-consent`, `text/plain`, `text/partytown`, `text/babel`, and Rocket Loader's hex-hash `<hash>-text/javascript`, `<hash>-application/javascript` and `<hash>-module`). No word in a type counts, so JSON, JSON-LD, import maps, templates, comments and every other type, a custom one that says `lazy` or `javascript` included (`text/x-lazy-cache`, `application/javascript-example`), are still cut, as is one with a MIME parameter; an unknown wrapper type is cut until corpus evidence adds it. A script type of more than 2,048 spaces followed by `application/json` was read as an empty (running) type: it is trimmed before it is bounded now. A framework's `scriptLoader` JSON that names `gtag/js` is still data.
- **Technology detection reads a Supabase project origin in a `preconnect` or `dns-prefetch` link again (#1539).** Counting only loading `<link>` rels stopped a `<link rel="alternate">` with a `/functions/v1/` path from detecting Supabase, but it also left a site whose only signal was `<link rel="preconnect" href="https://<ref>.supabase.co/">` and a `dns-prefetch` to the same origin with no detection, because the detector asked for a `/rest/v1`-style path. A bare project origin (20 lowercase letters or digits, optional trailing slash, no path, not a `your...` placeholder or one repeated character) that is the whole `href` of a link that loads or connects now detects it (a comma or space separated list that merely contains it does not); the same origin in an `alternate` or `canonical` link, or in an `<a href>`, still does not.

## v0.0.167 (2026-11-05)

Technology detection reads `shopify-payments` again: a corpus re-detect showed v0.0.165 had lost almost every detection of it, because its evidence sits in a JSON data script. Also the docs and tests behind the last two releases are tightened.

### Fixed

- Technology detection: `shopify-payments` reads the text of data scripts again. #1550 cut it from every html detector, which hid the `"shopifyPaymentsEnabled":true` flag a Shopify storefront embeds as JSON (for example in `shopify-features`): 75 of 76 corpus detections were lost. The signature opts in per detector (`dataScripts`); comments and `<template>` content stay cut for it, and a vendor URL in a data script is still not a detection.
- The Technologies docs table now says the local scan also runs beside the cloud scan on a signed-in audit and that the cloud payload carries each bundle cut to the caps; a test runs the controller's cloud-then-merge path with the cloud client stubbed and a fingerprint 400 KB into a bundle (#1406)
- The `integrity/fake-auth-overlay` docs now state the `<style media>` and `<style type>` limit exactly: every `<style>` block is read as applying, whatever its `media` or `type`, so a rule in a print-only or ignored-type block can hide a cover a browser still draws (#1566)

## v0.0.166 (2026-11-05)

A signed-in audit keeps what its local bundle scan finds, local-only technologies are marked in every report format, a `<link>` that only describes a page no longer counts as a vendor loaded, and the fake-auth overlay rule reads three more selector shapes a browser drops.

### Added

- The agent skills that `squirrel mcp` serves are updated to squirrelscan 1.23 and audit-website 2.9: a section on tailoring each audit to the site (`squirrel.toml` `[rules] disable`, `[[ignore]]`, the hosted per-website `disable_rules`), with the ids taken from the report and the rules re-run to confirm (squirrelscan/skills#34)

### Fixed

- **A signed-in audit's technologies section now includes what the local whole-bundle scan finds.** The cloud scan sees each bundle cut to 64 KB, so a framework or library deep in a large bundle was missing from the signed-in section while the free scan found it. The local scan now always runs beside the cloud one and its extra technologies are merged into the one section, marked `origin: "local"` in the JSON, xml and llm reports and `(local scan)` after the name in the text, markdown, console and HTML reports (no scan diff, never in `added`; `meta.schemaVersion` 1.6; any other `origin` value in a loaded report is ignored, never printed); the cloud history is kept, the local scan's bytes are never sent, and `truncated` no longer reports the payload cut once the local scan read those bundles. See [Technologies](https://docs.squirrelscan.com/cloud/technologies). (#1406)
- **Technology detection no longer reads a vendor URL from a `<link>` that only describes a page.** A `<link rel="canonical">`, `alternate`, `author`, `license`, `help`, `next`, `prev`, `me`, `icon`, `manifest` or `search` (or a link with no `rel`) whose `href` was a vendor script URL, for example `three.module.js`, was read as that library loaded. A link now counts only with a `rel` that loads or connects to what it names: `stylesheet`, `preload`, `modulepreload`, `prefetch`, `prerender`, `preconnect` or `dns-prefetch`. The CDN-host detectors that read the raw page (for example `jsdelivr`) are unchanged. (#1539)
- `integrity/fake-auth-overlay` also drops a selector list a browser drops for `::selection::before` (and the other highlight pseudo-elements: `::highlight()`, `::spelling-error`, `::grammar-error`, `::target-text`, `::search-text`), `::slotted(a b)` and `::slotted(a, b)` (the argument is one compound selector; a list there is a syntax error in Chrome, Safari and Firefox were not checked) and `:host(::before)` or `:host(a b)`, so a decoy rule using one no longer hides a cover; a list in `:host()` or `:host-context()` stays undecided, and so does any selector list containing `:host-context()` (Firefox and Safari do not support it), so a decoy using one cannot hide a cover (#1581)
- **`security/leaked-secrets` memory bound, written down (docs for #1552).** The rule page now gives an estimate of the memory the collector keeps for this rule's records: about 36 MB at the Free ceiling of 500 pages and about 52 MB at the paid ceiling of 2,000 pages, derived from the 10,000-finding site cap and the measured per-page overhead on fixtures with ordinary-length values, not measured on a cloud worker. The caps count findings, not bytes, and the stored value text is not length-capped today (one page with a 1 MB generic secret value keeps about 2 MB), so pages with very long values can exceed the estimate. Follow-up: cap the stored value length (tracked as a follow-up issue). No behavior change. (#1552)

## v0.0.165 (2026-11-04)

A new link rule, `links/anchor-mismatch`, and tech detection that ignores vendors named only in content the browser does not run. The anchor text parser now separates block children and link text is read the same way in stored and fresh crawls.

### Added

- `links/anchor-mismatch` compares the anchor text pointing at a page with that page's title, H1 and URL words, per source page and target page, and warns when no meaningful word is shared. Navigation, header, footer and sidebar links, utility pages (privacy, terms, contact), the homepage, fragment links and pagination are left out; only pages that answered 2xx with HTML are judged; plurals, accents and two-character brands match; text in any script other than Latin, Cyrillic and Greek (Chinese, Japanese, Thai, Arabic, Hebrew, Korean, Devanagari and the rest) is counted as not judged, and so is text glued from adjacent elements that CSS may have laid out as separate words when its stored pieces were cut. A WordPress `/?p=123` or `/?page_id=5` target is judged as a page, not skipped as the homepage. The message says when the mismatching text is the only contextual anchor text a page receives. See [links/anchor-mismatch](https://docs.squirrelscan.com/rules/links/anchor-mismatch).

### Fixed

- **Technology detection no longer counts a vendor that only sits in content the browser does not run or show.** A vendor URL or tag inside the text of a script the browser does not run (JSON, JSON-LD, an import map, or any `type` that is not empty, `module` or a JavaScript MIME type), inside `<template>` content, or inside an HTML comment (commented-out code) was detected by the `html` detectors, and a `<script src>` or iframe inside a `<template>` by the script-URL ones. The page is now read once, and those regions are left out of what the detectors read. Only the detector that matches a comment on purpose reads comments (WordPress plugin banners, Jekyll, Mailchimp, Klaviyo's app block marker, Font Awesome's banner), so a commented-out Klaviyo or Font Awesome loader no longer counts, and CSS in `<style>` still does. Script ends need `</script` plus a space, `/` or `>`, a self-closing `<template/>` opens a template, and only a `shadowrootmode` of `open` or `closed` makes a shadow root, as in a browser. A region is only left out when the pass saw both of its edges: a comment with no `-->`, a `<template>` with no `</template>`, and everything after a tag over 64 KB stay as written. The exception is an import map inside a `<template>` that never closes: a browser keeps it inert, so its URLs are not read. (#1550)
- The `security/leaked-secrets` docs now record which caps bounded its findings before the per-page cap: the report's 1,000 items per check and the 1 MiB published-report cap, both downstream of the rule (#1554)
- A link's text now has a space between block-level child nodes (headings, paragraphs, list items), so a card link wrapping a heading and a description is read as separate words instead of one glued word. Text inside `script`, `style`, `template` and `noscript` is no longer part of a link's text, and the stored parse now marks `rel="nofollow"`, `sponsored` and `ugc` links as nofollow. That is a behaviour change for the streaming link-graph rules: those links now leave the incoming-link counts `links/orphan-pages`, `links/weak-internal-links` and `links/no-contextual-inbound` read from stored parses, as they already did on the in-memory path. Crawls stored before this release keep their old glued link text and unmarked nofollow links until they are crawled again, so `a11y/link-text` section placement and `links/anchor-mismatch` can differ when an old crawl is re-analysed. Stored links now carry `rel` (and glued links `textGlued` and `textParts`), so a crawl's stored `parsed_data` grows slightly.

## v0.0.164 (2026-11-04)

A typo in `[rules] enable` or `disable` now says so instead of silently running the rule, and `squirrel init` writes a commented `[rules]` block.

### Added

- `squirrel audit` warns once on stderr when an entry in `[rules] enable` or `disable` matches no rule, naming each entry with the closest rule id. The audit is otherwise unchanged. A signed-in audit also prints a `Cloud` line with what cloud checks cost (#1587)

### Fixed

- `squirrel init` writes a blank line between `[crawler.headers]` and `[rules]` (and before every table), and comments `[project] domains` and `[rules]`: ids are `category/rule`, globs like `eeat/*` work, `[[ignore]]` waives per url or rule (#1587)

## v0.0.163 (2026-11-04)

Security-rule hardening from the v0.0.162 reviews: the fake-auth overlay rule reads namespaced selectors and no longer lets an invalid-looking selector hide a cover, `security/leaked-secrets` finds a real JWT behind decoy segments, and every class consumer splits on HTML whitespace only.

### Fixed

- `integrity/fake-auth-overlay` drops a selector list that a browser drops: an invalid argument of `:nth-child()`, `:nth-last-child()`, `:nth-of-type()`, `:nth-last-of-type()`, `:lang()` or `:dir()`, or any selector after a pseudo-element (`::before.x`, `::before:hover`, `.x::before .y`). A decoy rule using one no longer hides a cover. The media-state pseudo-classes Chrome does not support (`:playing`, `:muted`, `:seeking`, `:buffering`, `:stalled`, `:paused`, `:volume-locked`, `:current(.a)`) are read as doubtful, not valid (#1581)
- A test guards the selector validity check of `integrity/fake-auth-overlay` against quadratic time on hostile selectors (20k `:not(`, 100k `[`, 100k commas, 20k unknown parts, 5k nested `:is(`, a 1 MB part), restoring the one deleted in v0.0.162 (#1582)
- `integrity/fake-auth-overlay` reads a cover rule whose type or attribute carries a namespace separator (`*|iframe.cover`, `*|*.cover`, `*|iframe[id=google-auth]`, `[*|id=google-auth]`), which Chrome applies to an HTML iframe and which stayed silent before. `|iframe.cover` and a named namespace (`h|iframe.cover`) are read as of unknown applicability (#1583)
- `security/leaked-secrets` finds a real JWT behind decoy `eyJ…` segments. The pattern took the decoy with the real header and payload and lost the token (one decoy was classified from the tail, two or more were dropped); a match that does not decode, has no string `alg` in its header, has a header as its payload, or ends in a signature that starts with `eyJ` is now retried from the next segment, so the whole real token is reported with its own classification. Decoys that do not decode or carry no `alg` are looked through; a chain of fully valid-looking decoys is reported as the one `JSON Web Token` it resembles. The retry is capped at 1,000 steps per page, and a page that hits the cap is counted in the left-out findings (#1530)
- Every rule and detector that splits a `class` value (selector paths, the hidden-text and component labels, the integrity, captcha, cookie-consent, dialog, input-zoom, list, heading, button, main, tabindex and unrendered-markup rules, the byline reader, the comment classifier and the blocklist and cloud selector collectors) now splits on the HTML ASCII whitespace set only (space, tab, LF, CR, FF), as the parser does, so a class with an NBSP, U+2003, U+FEFF or VT inside a token is one token everywhere, as in a browser. One residual remains: a CSS selector run through the selector engine (`.x`, `[class~=x]`) still matches a class across an NBSP. (#1567)

## v0.0.162 (2026-11-04)

Follow-ups from the v0.0.161 reviews: the fake-auth overlay rule reads more of the CSS without letting a doubtful selector hide a cover, the integrity rules read past the 4,096th attribute, the collected signal no longer keeps its page alive, and the special-use IPv6 policy covers ISATAP, `5f00::/16` and `100:0:0:1::/64`.

### Fixed

- The collected `scriptSrcs`, `fingerprint` and `anchors` signal fields are copied out of the page, so a crawl no longer keeps each page's HTML alive through them (#1565)
- **`integrity/fake-auth-overlay` follows a browser on case, quirks mode and invalid selector lists (follow-ups of #1535).** Selectors and attribute values were lower-cased with JavaScript `toLowerCase`, which folds the Kelvin sign U+212A to `k`, so `[type="K"]` (Kelvin) hid a cover whose frame has `type=k` that a browser draws; the fold is now ASCII only. A page with no doctype is in quirks mode, where a class and an id compare without case, so `.cover{...} .COVER{position:static}` no longer reads as a decoy that does not apply there. A selector list with a certain, browser-independent syntax error (`.cover, !!`, an empty part, a doubled combinator, a bad identifier, a bad attribute flag or value such as `[x=y q]`) is dropped whole, as every browser does, at the top level, in `@media` and nested, for a decoy rule (it no longer hides a cover) and for a cover rule; a part that may be valid in some engine (an unknown or engine-prefixed pseudo name such as `:-moz-any-link` or `::-moz-selection`, a named namespace after `@namespace`, the `s` flag, an unterminated bracket) keeps the rule, read as undecided (it can report a cover as a lone signal, and cannot hide one); `:is()` and `:where()` forgive an invalid argument and are not checked. A selector that writes a class with a CSS escape and its optional space (`.\63 over`) was read as a descendant combinator and missed; it is read as one class. Limits that remain, stated exactly: a legacy doctype that triggers quirks mode is read as standards mode; a pseudo-class newer than the check's list is read as undecided, and `:nth-child()` and `:lang()` arguments are not checked; rules of unknown applicability (an `@media` that is not `all` or `screen`, `@supports`, `@container`, `@scope`, an ancestor part, a pseudo-class) cannot disable a decided cover, `@layer` order is not modelled, and a `<style>` with a `media` or `type` that keeps it from applying is read as applying. The rule's catalog text is unchanged. (#1566, refs #1535)
- **The integrity rules read a control's `href` and cues past the 4,096th attribute, and `integrity/obfuscated-script` says when a link was cut (follow-ups of #1538).** A link padded with about 20 KB of valueless attributes in front of its `href` or `aria-label` was counted in `controlsUnread` but its `href` and cue were not read. A second pass now reads the attributes past the 4,096th for `href` and the cue and label names, charged to the page's attribute budget; a control the budget cannot cover is still counted. An `aria-labelledby` with more than 16,000 leading spaces before its id was silently not read: the ids are now read from the first non-space character, and an id left past the 16,000-character slice is counted in `controlsUnread`. `integrity/obfuscated-script` at `info` ("single signal") now names the controls and templates the scan left unread and carries `details.scanTruncated`, as `integrity/brand-impersonation` does; its message text changes only on such a page. The documented visit limit is unchanged and exact: the `aria-labelledby` target reads stop after 300,000 visits plus at most 255, and the budget edge, a cached target re-read after it and the test hook's default are now pinned by tests. (#1559, refs #1538)
- The connect-time egress guard now refuses ISATAP literals that embed a private IPv4 address (`::5efe:10.0.0.1`), matching the policy classifier (#1577).
- The policy classifier now treats `100:0:0:1::/64` (the RFC 9780 dummy prefix) and `5f00::/16` (SRv6) as special-use, and no longer rejects the globally reachable anycast and AS112 exceptions inside `2001::/23` (`2001:1::1` to `2001:1::3`, `2001:3::/32`, `2001:4:112::/48`) or `192.0.0.9` and `192.0.0.10`. NAT64 and 6to4 addresses stay non-public for policy even when they embed a public IPv4 (they are translation space, and the connect-time guard judges the embedded address on purpose), and a malformed IPv6 string is now non-public (fail closed). The docs now say Teredo and the other IETF assignments are `2001::/23` (#1572).

## v0.0.161 (2026-11-04)

A reliability release: a page with a huge class attribute no longer fails the audit, `security/leaked-secrets` keeps its memory and its findings bounded on crafted pages and sites, and NAT64, 6to4 and other special-use IPv6 addresses are treated as non-public where policy is decided.

### Fixed

- **NAT64, 6to4, Teredo and the other special-use addresses are treated as non-public where policy is decided.** The shared host classifier named loopback, private, link-local, CGNAT and ULA ranges only, so a start URL such as `http://[64:ff9b::a00:1]/` (NAT64 for 10.0.0.1) or `http://[2002:a00:1::]/` (6to4) was handed to the cloud, billed for a render, published and given the production delivery rules as if it were public. Cloud handoff, the render charge, publish and register gating, the MCP billing note, the `skipOnPrivateTarget` rule gating, a smart audit's not-applicable list and the default scheme now use a wider test that also names NAT64, 6to4, Teredo, ISATAP, site-local, multicast and documentation IPv6 literals and the IPv4 documentation, benchmarking, multicast and reserved ranges, whatever IPv4 they embed. The egress guards and the private-network allowance of a start URL's redirects are unchanged. A fixture that wants a public literal must use a real public address: `203.0.113.x` and the other documentation ranges are no longer public here. (#1560)
- **One page with a huge `class` attribute no longer fails the whole audit, and the cut cannot be steered by crafted markup.** A class attribute of about 640,000 tokens (a little over a megabyte, far under the page cap; duplicates count) made the HTML parse throw `RangeError: Maximum call stack size exceeded` in linkedom's `className` setter, and the audit failed with no report. The parse is contained where pages are parsed: the page is read again with that attribute cut to its first 20,000 tokens (everything after it reaches the rules), a page that still cannot be read, or that fails with any other error, is audited empty, and either way `crawl/html-size` warns `html-parse` on it, on every audit path (the CLI's own page reader left the warning out). Where to cut comes from htmlparser2's tokenizer, the one the parse uses, run with the parse's options: a first version read the markup with its own scanner, so comments, bogus comments, CDATA, raw-text elements, whitespace written as entities, duplicate `class` attributes and the like made it cut the wrong attribute, lose elements or miss the huge one. A page that parses the first time is untouched; a class cut to 20,000 tokens loses class-based matches past the cut. (#1557, #1569, #1570, #1571)
- **A class value keeps NBSP, U+2003, U+FEFF and vertical tab inside a token.** The HTML parser's class list split on every JavaScript whitespace character and rejoined with a space, so `class="cover&nbsp;x"` read back as two classes where a browser keeps one. A class is now split on tab, line feed, form feed, carriage return and space only. This covers the class list of HTML elements only: an `<svg>` element's class is still split on every JavaScript whitespace character, CSS selectors (`.a`, `[class~=a]`) still match across NBSP, and rules that split a class value themselves on `\s+` are unchanged. (#1567)
- **`security/leaked-secrets` no longer fails, or balloons, on a page full of secret-shaped values.** A page kept every finding it made, and the rule merged them with a spread (`push(...findings)`), which throws `RangeError: Maximum call stack size exceeded` past a few hundred thousand: one generated page took the whole site's result with it. A 10 MB page of key shapes also kept 245 to 277 MB of findings, made a rule result of 107 MB and peaked at 1.25 to 1.41 GB. A page or external script now keeps at most 1,000 distinct values (the report's own per-check item cap; copies of one value are merged the way the rule merges them before they count), critical first, then high, medium and public or informational, each in scan order. A check lists at most 1,000 items and records the rest in `details.additional`. What was left out is counted: a `leaked-secrets-omitted` warning gives the number and lists the pages that lost findings. The merge is a loop. The same 10 MB page now keeps well under 1 MB and gives a result under 200 KB. A site with fewer findings than the caps is unchanged. (#1554)
- **`security/leaked-secrets` keeps the scan's own bookkeeping bounded on a crafted page.** A page repeating one value, flipping a value between tiers, or listing hundreds of thousands of distinct or public values left residue in the per-page sink (dead entries, sets of left-out values) that grew with the page instead of with the cap. The sink now compacts what it replaces and bounds what it remembers, and the findings of `scanPageForSecrets` hold copies of their strings again, as the collector's do. (#1554)
- **`security/leaked-secrets` keeps what it found when a page's scan runs past the rule's time budget.** A page whose scan overran the 2 s budget used to keep no findings at all, so a critical one found before the stop was lost and the page showed only "not scanned". The findings made before the stop are now kept, and the page is still listed in `leaked-secrets-unscanned` (now "not fully scanned") because the rest of it was not read. (#1556)
- **`security/leaked-secrets` keeps a bounded total across a whole site, across pages.** Many pages that each stayed under the per-page cap could still add up to an unbounded total. A site now keeps at most 10,000 distinct findings (public and informational ones can use 40% of that, medium 60%, high 80%, critical all of it, so low findings never take the room a critical one needs); a value already kept from another page costs no room, and the rest are counted in the `leaked-secrets-omitted` warning. (#1568, #1554) The cap is one cap for pages and external scripts, a later copy that is more serious than the one kept is never dropped, the omitted count is "at least" that many (a value left out on several pages counts on each), and `leaked-secrets-omitted` is info, not a warning, when only public or informational findings were left out.

## v0.0.160 (2026-11-02)

The integrity and secrets rules are harder to talk around and no longer break on hostile pages: `security/leaked-secrets` keeps a password in sample data or a value that ends in an ellipsis instead of dropping it, and its records no longer hold the page they came from; `integrity/brand-impersonation` and `integrity/fake-auth-overlay` read more look-alike spellings and more of the CSS that styles an overlay, stop sparing sign-in links that go to user content on a brand's domain, and are no longer abandoned on pages of tens of thousands of controls. Technology detection reads import maps, and its bundle samples no longer repeat text and fill their allowance (William's #1536, with our allowance fix on top). The `--max-duration` parse cap holds for cached pages, and the docs say that only rendering runs in the cloud.

### Fixed

- **The `--max-duration` parse cap now also holds when a cached page is reused.** A page over the cap is stored but never parsed when it is fetched; reusing it from cache used to parse its HTML for links, which brought back the parse cost the cap bounds (25 stored pages of about 6 MB took a reuse pass 192 s and 2.6 GB more memory before, 1.2 s and 0.2 GB after, measured on a synthetic store of 25 pages). A cached page over the cap is now reused without discovering its links. The size is the decoded body's, as at the fetch gate. The soft-404 confirmation re-fetch gets the same guard as defense in depth: a re-fetched body over the cap leaves the candidate `unconfirmed` (still reported, never dropped), though that re-fetch is already cut at 1 MB, under the 5 MiB production cap, which is why the guard is bounded there. (#1502, refs #1332)
- **Technology-detection bundle samples no longer repeat text, and still fill the bundle's allowance.** On a page with roughly 7 to 10 scripts near 40 KB plus a late bundle, the sampler could send each small script's whole head and then send part of that same text again as its tail, spending about a third of the 512 KB page budget on duplicates. A script's source text is now sent once: its head, sampled windows and tail are separate stretches, the rest of the bundle's allowance goes on the text between them (from the front, counted in UTF-8 bytes), and stretches that touch are joined with no separator. A bundle over its cap is read up to the cap, a vendor call at the end of the first 16 KB is kept whole, and a loader in a late bundle remains detectable. The page, audit and bundle caps still hold. (#1534)
- **Technology detection reads the URLs an import map maps to.** A library loaded as an ES module through `<script type="importmap">` (three.js through jsdelivr, unpkg, cdnjs or a self-hosted path) was not detected, because an import map is a data block and its URLs were never script URLs. The `imports` and `scopes` values of an import map (a map of up to 65,536 characters, 256 URLs a map, 512 a page; http, https and `/`, `./` or `../` paths without quotes, brackets, backticks, backslashes, whitespace or control characters) now count as script URLs (a map inside a `<template>` does not); a URL in a CSP `<meta>`, an anchor, JSON-LD, a JSON data script or prose still does not. (#1539)
- **`security/leaked-secrets` no longer drops a password in sample data or a value that ends in an ellipsis.** A generic secret in a seed table with reserved-domain emails, or beside puzzle or generator markers, was dropped on the structure alone; it is now kept, labelled `Possible Demo Login (seed data table)` at medium with a hint that says it looks like sample data. A short value that ends in `...` or `…` (the visible start of a real secret, or a placeholder) was dropped; it is now reported at the informational tier as `Partial Secret Value Visible (elided)` in a new `leaked-secrets-partial` check, masked like the other values. A bare mask (`••••`, `...`) is still dropped. (refs #1292, #1308)
- **`integrity/brand-impersonation` no longer spares a sign-in control that goes to user content under `google.com` or `microsoft.com`.** The brand's own hosts are now an explicit list: Google's `accounts.google.com`, `accounts.youtube.com` (its single sign-on host, reported before), `myaccount.google.com` and the `/accounts` path of `google.com`; Microsoft's `login.microsoftonline.com`, `.us`, `.de`, `login.partner.microsoftonline.cn`, `login.chinacloudapi.cn`, `login.windows.net`, `login.live.com`, `login.microsoft.com`, `account.live.com` and `account.microsoft.com`, and `<tenant>.b2clogin.com` and `<tenant>.ciamlogin.com` only for the audited site's own tenant, on their authorize paths. `sites.google.com`, `docs.google.com`, `script.google.com`, `forms.google.com`, `drive.google.com`, the `google.com/url` and `/amp/s/` redirectors, `translate.google.com`, `forms.microsoft.com`, `answers.microsoft.com` and the like are reported (a lone signal is an `info` check). (#1418, refs #784)
- **`integrity/brand-impersonation` is no longer abandoned on a page of tens of thousands of multi-attribute controls.** A page of 5 to 10 MB of tiny links or buttons with several attributes, or with `aria-labelledby` ids, or thousands of distinct `aria-labelledby` targets, could run the rule past its 2 s budget ("Not checked"). The attributes a control is read for are now read in one pass (a control with more than 4,096 is counted in `controlsUnread`), the page has a work budget for the attributes it looks at when listing controls (2,000,000 units), and the text of `aria-labelledby` targets is read for at most 300,000 visits in all plus at most 255 (the limit is checked before each read, and a read stops at 256 visits). A page past a budget reports the controls it did not read in `controlsUnread` and `scanTruncated` instead of timing out; the budgets bound the work, not the wall-clock time. (#1462)
- **`integrity/brand-impersonation` reads more look-alike and swapped-digit spellings of a sign-in cue.** The Greek lunate sigma (U+03F2), the Latin iota (U+0269) and Cyrillic `п` and `г` fold to the Latin letter, the braille blank (U+2800) is removed like the other invisible characters, and a `0`, `3` or `5` inside a word that mixes letters and digits reads as `o`, `e` or `s` and a `1` as `i` or `l` (`S1gn 1n w1th G00g1e`), in labels and in attributes, as well as as written (`Office365 login` still matches). The fold is bounded (16,000 characters a label; the first 300 characters of a control's attributes and of its text always fold, the rest come from a 2,000,000-character page pool) and a control not folded in full is counted in `controlsUnread`; the label as written is always read, and a cue past the first 300 characters can be hidden once the pool is spent. Measured: about 3.5 s for a 39 MB page of 60,000 controls. The capital lunate sigma (U+03F9) folds too. A number on its own (`1995`, `10`) is not a cue, and Russian, Spanish and German sign-in labels do not fire. The table is a hand list, not the full UTS #39 skeleton: see the rule page. (#1410, refs #784)
- **`integrity/fake-auth-overlay` reads more of the CSS that styles an overlay iframe.** Rules inside `@media`, `@supports`, `@layer`, `@container` and `@scope` blocks that can apply to a screen (a print-only or speech-only `@media` is skipped), rules nested in a style rule, descendant, child and sibling selectors (read for their last compound) and attribute selectors now count, and the cascade follows `!important`, then specificity, then source order: an id rule beats a class rule written later. Each of these let a fixed full-viewport cover through before. The hidden-text scan is unchanged. The cascade is worked out twice, with and without the rules whose applicability cannot be decided (an `@media` that is not `all` or `screen`, `@supports`, `@container`, `@scope`, `@layer`, an ancestor part or a pseudo-class), and an iframe is a cover when either says so, so a decoy rule a browser would never apply cannot hide a cover whose own rules are decided (the protection covers decided covers only; a cover that is itself written in an undecided rule can still be hidden by a later decoy). There a class, an id and an attribute value are compared case-sensitively, as a browser does (attributes HTML reads without case, such as `type` and `lang`, and `i` selectors are compared without it), in standards mode (quirks mode, where class and id compare without case, is not modelled); the `s` flag is handled for a lone rule only (a rule that uses it is left out), and a selector list with an invalid part is not modelled (the valid parts are read, where a browser drops the whole list). A `<style>` with a `media` or `type` that keeps it from applying is not modelled. A rule or at-rule left open at the end of the CSS ends there. The scan stays linear: 5 MB and 10 MiB of hostile CSS were measured at about 2 s at most, and nesting is bounded (depth 8, 64 parts per list, 2,048 characters per produced selector, 50,000 nested rules and 20,000 produced selectors per sheet, and nesting stops reading once that budget is spent); anything past a bound makes the CSS `cssTruncated`. (#1409, refs #784)
- **`security/leaked-secrets` records no longer hold the page they were found in.** A finding's value was a slice of the page's serialized HTML or of an inline script, and a slice holds its whole parent, so the page-time collector kept about the size of every page (13 MB per 4.4 MB page in the report that found it) although its findings were a few kilobytes. A finding now holds copies of its own strings; the findings and the report are unchanged, the scan time of the typical fixture is within 5%, and a page that holds one huge value can add up to about 27%. This covers the leaked-secrets records only: other fields of the page's collected signal (`scriptSrcs`, `fingerprint`, the anchors) can still hold a page on real pages. (#1552)

### Changed

- **The docs and the help of `--render` and `--render-mode` say that only rendering runs in the cloud.** Your machine still fetches the site: the pages (a plain request beside each render, and a plain fallback request for a page the cloud could not render or the site blocked), the start URL and TLS checks, `robots.txt`, sitemaps and the other discovery files, scripts and assets, internal and external link checks, and the soft-404 and cloaking probes. The new section [what still comes from your machine](https://docs.squirrelscan.com/cloud/rendering#what-still-comes-from-your-machine) lists them. No behaviour changes. (#1285)

## v0.0.159 (2026-11-02)

`security/leaked-secrets` is more precise and harder to talk around: an admin-named hosted-search key reports at high with a hint (William's #1523 for #1515, with an overlapping maintainer draft, #1524, folded in), a header-only `Bearer` JWT, a JWT-shaped string that does not decode and an AMD or RequireJS module path are no longer reported as credentials, and a real token with a missing `alg`, an oversized part or a decoy in front still reports. The integrity rules count an unread control once, read a style attribute and a CSS rule to larger bounds, say so when a rule is too large to read, and resolve a relative link by the page's first `<base href>` as a browser does.

### Fixed

- **`security/leaked-secrets` no longer reports an AMD / RequireJS module path whose words are all known as a credential.** A module path such as `Magento_Customer/js/change-email-password` under a credential-named key was reported as a generic secret. A value of segments joined by `/` is now a name when every word (at most three per segment, camelCase parts and plurals included) is in a list of module-path words, it has a `Vendor_Module` head or a `js` segment, and no segment has more than two digits or three capitals. A path with a word outside the list reports as before, so some real module paths still report; a drawn run of letters is not a word, so random values with a `/` still report. Trade-off: a passphrase made only of listed words in that shape can be suppressed. (#1292)
- **`security/leaked-secrets` no longer reports a header-only JWT after `Bearer`.** `Bearer eyJhbGciOiJIUzI1NiIs`, the header segment of a JWT with no dot, payload or signature, was reported as a medium bearer token. It is dropped only when the whole value decodes to a complete JOSE header (a JSON object with an `alg` and only JOSE header keys), or is a short truncated one (64 characters or fewer, cut mid-JSON, opening with `alg`, `typ`, `kid` or `cty`), and the text after it does not continue a token. An opaque JSON bearer value that merely opens with one of those keys, a JWT written with a `%2E`, space, comma or escaped separator, and a full `Bearer <JWT>` still report. (#1227)
- **`security/leaked-secrets` stops reporting strings that only look like a JWT.** A `JSON Web Token` match was kept as a generic JWT-shaped string at medium when it did not decode. It is now dropped only on proof: a header or payload within the 8,192-character read bound that is not a JSON object (garbage, truncated, trailing bytes, an array, a string, a number or `null`; a header within the bound that is not valid JSON counts as proof, one past the bound does not), or a header object with no string `alg` over a payload that is only a plain generic token. A part past 8,192 characters, nested too deeply to parse or empty still reports, and a header with no string `alg` keeps the classification its payload earns (`service_role`, an admin scope, Supabase, Hygraph, Shopify). Known limit (#1530): two decoy `eyJ…` segments in a row before a real token consume its payload, and the match is dropped; one decoy is handled. (#1283)
- **The integrity rules no longer pass three bounds in silence.** A hidden decoy after more than 8,192 characters of `style` attribute was read as visible and broke the label's phrase; a style attribute is now read to 1 MB (once per element), and a control with a longer one is counted in `controlsUnread`. A CSS rule with a body over 4,000 characters or a selector over 300 was skipped whole, hiding an overlay rule behind cheap padding; rules are now read up to 256 KB and a 2,048-character selector, and a larger rule that could match an iframe on the page makes the CSS `cssTruncated`. A link or form resolved against a `<base href>` on another host is now judged by that host (and a relative iframe `src` resolves against it), where it was judged as the page's own site; a selector list is read per part (a list over 2,048 characters of short parts no longer hides the matching one), an oversized part, prelude or hidden-class rule gives `cssTruncated` or `hiddenCssTruncated`, links are ranked as off-site under a moved base, a `<base>` inside svg, math, noscript or template is ignored (one inside `<foreignObject>` is honoured), an empty link `href` goes to the base, and the base is found once per document in one linear pass with no depth bound (a page of 30,000 iframes or 80,000 nested `<base>` elements stays linear, and nesting depth never decides which base wins). (#1423)
- **`integrity/brand-impersonation` counts a control once in `controlsUnread`.** A control that hit more than one bound (an attribute over 16,000 characters, more cue windows than the cap, a text read cut at its visit allowance) was counted once for its attributes and again for its text read, so `details.controlsUnread` could exceed the page's controls. Each control now counts at most once; controls cut by the prepared-controls cap or the logo-alt cap are still counted, and templates past the limit stay in `templatesUnread`. (#1491)
- **`security/leaked-secrets` distinguishes admin-named hosted-search keys from search-only keys.** A 32-character value (Algolia and Typesense shape) under `search_admin_api_key`, `adminApiKey` or `admin_api_key` reports at high, and a `master_api_key` name at any length; `search_api_key` stays medium with the search-only hint. Meilisearch `masterKey` reports at high and `searchKey` at medium with the hint, only when `meili` appears in the name or in the 120 characters before it. A placeholder such as `YOUR_MASTER_KEY_GOES_HERE` is not reported, and a one-word `search_apikey` name is read as before. See [leaked-secrets](https://docs.squirrelscan.com/rules/security/leaked-secrets#public-by-design-platform-tokens-and-beacons). (#1515)

## v0.0.158 (2026-11-01)

`security/leaked-secrets` is sharper in both directions: it stops reporting documentation samples, placeholders, catalogue values and sample data tables as credentials, names more providers (Cerebras, OpenRouter, NVIDIA, Fireworks, Shopify Admin, Stripe restricted keys, Google OAuth client secrets), and classifies Shopify, Netlify and signed-URL tokens and browser SDK keys instead of calling them generic leaks. A percent-encoded Twitter bearer token is found again, and the crawler throttle spacing test no longer fails under load. Thanks to William for the throttle test fix (#1516, #1519).

### Fixed

- **`security/leaked-secrets` no longer reports documentation samples, placeholders and binary payloads as credentials.** jwt.io's default sample token (when its signature verifies under a published sample secret), a `-----BEGIN ... PRIVATE KEY-----` header with no key body after it, a connection string with a documentation password on `localhost` or one whose password is a template placeholder (`${user}`, `{{ pass }}`, `%s`), Stripe's published sample key, a hashed asset name such as `neon_<hash>.png`, a Dominican Republic IBAN and a run of `A` inside a base64 image, font or wasm payload are not reported. A real-shaped key in the same place still is: a PEM block with a body, a random password on a local host, any other `sk_test_` key. `example-password` and similar are placeholders. Paystack's `sk_live_` keys (40 hex) are labelled Paystack instead of Stripe, and an `sk_live_` key with a hex tail that is not Stripe's, such as a chat widget's `data-deployment-key`, reports as an unknown-provider key with a widget hint. `changeme` stays reportable on purpose. See [leaked-secrets](https://docs.squirrelscan.com/rules/security/leaked-secrets). (#1283, #1227)
- **`security/leaked-secrets` treats Shopify wallet and Shop sessions tokens, the Netlify web vitals token and any `apiKey` or `api-key` assignment on `apps.shopify.com` (Shopify's own site, in markup or script) as public by design.** Each needs positive evidence: the token's own claims, the attribute it sits in, or the Shopify sessions URL beside it. An `apiKey` in a Shopify platform bundle (`cdn.shopify.com/shopifycloud/`, or `/cdn/shopifycloud/` on a `*.myshopify.com` host) is not reported; secrets, tokens and provider keys in the same bundle still are. A key named `search_api_key` still reports at medium, with a hint that the name suggests a search-only key, because an admin key under that name reads the same. A role, an extra claim, an unsigned token or an issuer host alone never makes a token public. See [leaked-secrets](https://docs.squirrelscan.com/rules/security/leaked-secrets). (#1287, #1229)
- **`security/leaked-secrets` names more providers and labels `sbp_` correctly.** Cerebras `csk-` keys, which were missed even beside reported Groq keys, now report. New named patterns: OpenRouter (`sk-or-v1-`), NVIDIA (`nvapi-`), Fireworks AI (`fw_`), Stripe restricted keys (`rk_live_`), Shopify Admin tokens (`shpat_`, `shpss_`, `shpca_`, `shppa_`) and Google OAuth client secrets (`GOCSPX-`). `sbp_` is a Supabase personal access token, no longer labelled "Service Role Key": it is account-wide, so revoke it in the account settings. A JWT issued by a Hygraph host is labelled as a Hygraph management or content token. Server-side classes are critical in a browser script (Shopify Admin, `sbp_`, Google OAuth secrets and Stripe restricted keys); OpenRouter, Cerebras and NVIDIA keys stay high and Fireworks medium. A `fw_` camelCase identifier and a Shopify token shape that is a file name or a CSS class (`/files/shpat_<hash>.png`, `.shpca_<hash>`) are not reported. See [leaked-secrets](https://docs.squirrelscan.com/rules/security/leaked-secrets#named-provider-formats). (#1309)
- **`security/leaked-secrets` stops reporting values that cannot be credentials and credentials that are sample data.** A generic `password:` or `secret:` assignment no longer reports credential names written as lower-case words joined by `_`, `:` or `.` (`app_secret_v6`, `authentication_secret_v6`); random words with none of a credential word (a whole word: `monkey` and `author` do not count), and the value of a `Bearer` or `Basic` header, still report, a css-loader class (the whole `<file>__<local>___<hash>` value), a URL or path with no credential in it, an environment-variable reference, a short elided or masked value, or a span of up to 64 characters that is code (a bare `&&` or `||`, a one-letter member call and a long password are not code). A password in a table of three or more same-shaped records with a reserved-domain email in every row that carries it, and a puzzle or generator object with two of its markers, are sample data and are not reported; the same table with real-domain emails stays, as `Possible Demo Login (seed data table)`. See [leaked-secrets](https://docs.squirrelscan.com/rules/security/leaked-secrets#the-plausibility-gate-on-generic-assignments). (#1292, #1308)
- **`security/leaked-secrets` classifies signed-URL tokens and browser SDK keys instead of calling them generic leaks.** A JWT in a `?token=`, `?jwt=`, `?sig=` or `X-Amz-*` URL parameter (57% of JWT flags in a 38k-site batch were Supabase storage signed URLs) that carries an `exp` and a `url` claim and no role or admin scope is labelled `Signed URL Token (JWT)` and reported at medium with its expiry (any other JWT there is an ordinary JWT). Keys in Bugsnag and Amplitude init calls, `data-*-api-key` attributes on a third-party widget script and RevenueCat public SDK keys beside the SDK's name are public client keys. A `NEXT_PUBLIC_`, `VITE_` or `PUBLIC_` name, or a `public*` or `client*Key` name, adds a hint but does not downgrade the finding. An AWS access key id with no 40-character secret-shaped value within 300 characters reports at medium instead of high (an id in one script and its secret in another is ranked below high: each script is read by itself). A `service_role` key, an admin-scope token and any `sk_`, `rk_` or `sb_secret_` value still report wherever they appear. See [leaked-secrets](https://docs.squirrelscan.com/rules/security/leaked-secrets#public-client-keys-and-signed-urls). (#1293, #1294)

## v0.0.157 (2026-11-01)

Technology detection finds a Microsoft Clarity snippet that a framework bundle carries as the text of an inline script, and a small script late on a crowded page is no longer left out of detection. Test coverage that missed v0.0.156 (leading-space sign-in forms, three Clarity negatives) is included.

### Fixed

- **Microsoft Clarity is detected when its snippet is the text of an inline script in a framework bundle.** The standard loader carried as the `__html` of a `dangerouslySetInnerHTML` prop, or as the `children` string, of a script element's props (a `"script"` tag, a `strategy` key or a script `type`) is now found, including in a bundle sampled past its head. The string must read as JavaScript (no markup) and hold the snippet's own signature or its script-creating loader, so a docs page, a markdown renderer or a test fixture that quotes the snippet is not a detection. An `id` key alone is not enough, so a `next/script` with no `strategy` prop (and no `"script"` tag or script `type`) is not read. (#1509, refs #1488)
- **A small script late on a crowded page is no longer left out of technology detection.** On a page with dozens of scripts the per-script floor spent the whole page budget on the earlier ones, so a vendor literal past the head of a later, smaller script was never shown to detection. The floor now leaves a share of the page budget for the windows around vendor literals, and a script the floor left no head gets its windows first. The reserve is held only when the floors would not fit the page budget, so a page whose scripts all get their head keeps it. It is shared by every script that needs windows, so a very crowded page can still miss one. (#1510, refs #1488)

## v0.0.156 (2026-11-01)

Site integrity is harder to talk around: `integrity/brand-impersonation` no longer spares a sign-in link to an identity broker's authorize URL because its query names a provider (the tenant must be the site's own), ranks controls by the destination as a browser reads it, and `integrity/fake-auth-overlay` reads the modern viewport units and tokenises a style the way a browser does, so a string, comment or escape no longer hides the geometry. The JSON report (schema 1.5) names the rules that ran, and `--include-pages` lists the URLs that never answered with a fixed reason code. Technology detection finds Microsoft Clarity's loader inside a first-party bundle and Railway behind `server: railway-edge`.

### Added

- **Microsoft Clarity is detected from its loader inside a first-party bundle.** The standard snippet's `t.src="https://www.clarity.ms/tag/"+i` (and its `setAttribute("src", ...)` and template-literal forms), bundled into a site's own script, now matches as code, with the window around it sent in a capped scan. A bundle that only names the URL in prose, a docs string or a comment does not. Before v0.0.150 a few such installs were found by accident through a whole-text read of the page. (#1488)
- **The JSON report names the rules that ran, and `--include-pages` lists the URLs that never answered.** `executedRules` is the sorted list of rule ids that produced at least one check that was not skipped on this audit, so `issues`, `passedRules` and `skippedChecks` can be checked against it without reading `squirrel.toml`; a fully skipped or disabled rule is not listed, and a finding a smart audit carried over from an earlier crawl does not make a rule executed. With `--include-pages`, a URL the crawl requested but stored no page for (a connection error, a rate-limited request with no stored response, an excluded or out-of-scope URL, one robots.txt blocks) is listed after the crawled pages with `outcome` `error` or `skipped` and a `reason`, inside the 2,000-entry cap. `meta.schemaVersion` is `1.5`; both additions are optional. (#1396)

### Fixed

- **`railway-app` is detected from `server: railway-edge` too.** The `Server` signature matched only `railway` and `railway-hikari`; Railway's v3 edge proxy sends `railway-edge` (per its changelog), so a custom-domain site served by it went undetected. (#1504)
- **`integrity/fake-auth-overlay` reads the modern viewport units.** A fixed full-screen frame sized with `dvh`, `svh`, `lvh`, `dvw`, `svw`, `lvw`, `vmax` or `vmin` (alone or inside `calc()`) was not seen as covering the viewport, while `100vh` was. They now count, and a length is read as its own number (`1100%` is a real, over-full width, not a `100%` lookalike). Other spellings fill too (`100.0%`, `+100vw`, `1e2vw`, over-full `150%`, `calc(50vw + 50vw)`, `100vi`/`100vb`, `100cqw`, `stretch`, `-webkit-fill-available`), as do the logical inset properties; CSS escapes (`1\30 0vw`) and comments in a style are undone before the length is read, padding a value past the scan cap counts as filling, never as hiding it, and the CSS is read three ways, a frame being a cover when any of them says so (as a browser tokenises it, with a `;`, `/*` or `}` in a string, `url()` or block not splitting, commenting or closing anything; with comments dropped and a split on every `;`; and a plain split on `;`), so a quote, comment, bracket, escape or newline that one parser reads differently from a browser does not by itself hide a declaration, in a style attribute or in a `<style>` rule (at-rule preludes, `@import "a;b";` and `[a="{"]` selectors are cut past strings too); the old plain split stays one of the readings, so nothing it caught is lost; the evasions left (`var(--w)`, `@media`/`@layer` wrappers, nested rules, descendant selectors, external stylesheets, near-full sizes, `min-width`, `transform: scale()`) are listed in the rule's docs. (#1496)
- **`integrity/brand-impersonation` ranks a control by the destination as a browser reads it.** A link written `/\other.example/x` or with a tab inside (`/<TAB>/other.example/x`) is the protocol-relative URL it resolves to, but the ranking read the raw text and treated it as local, so a long label past 256 nodes was neither read in full nor counted as unread. The ranking now uses the same normalised destination as the own-site test. (#1495) The sign-in path is looked for in the first 8,192 characters of the destination (it was 300, on the raw text), the text is computed once per control, and links to other hosts are not moved ahead of other links when the 60,000-control cap cuts (only the read order within the prepared ones).
- **`integrity/brand-impersonation` no longer spares a sign-in link to a broker's authorize URL on the strength of its path or a hint in it.** A "Continue with Google" or "Continue with Microsoft" control to an Auth0, Okta, Cognito, Supabase or Firebase authorize endpoint was treated as a real integration on the path alone, but those hosts let anyone register a tenant, a tenant controls its hosted login page, and the link is written by whoever wrote the page. For Auth0, Okta and Cognito the first host label (the tenant) must now be the audited site's name: exactly (no hint needed), or the name plus a fixed environment suffix (`-prod`, `-dev`, `-staging`, `-qa` and similar) with the query naming the provider the label does; a free-form suffix (`-login`, `-sso`), a deeper label, a look-alike or a name under three letters is not spared. Supabase and Firebase endpoints (no tenant login page) need the named provider. The query of a link is read only for a broker-shaped destination, so long queries on other links cost nothing. A foreign tenant, a bare authorize URL or another provider is reported like any off-brand host (an `info` check as a single signal). (#1494)

## v0.0.155 (2026-11-01)

Technology detection recognises fewer look-alikes and more real loaders: a Clerk key must decode to a Clerk host (a Stripe publishable key is no longer Clerk), a Next.js script component's bare loader is read, a config past many look-alike strings in a bundle is found, and surge, railway, amplify and ActiveCampaign Pages hosting is read from the page's own host. `[[ignore]]` entries take element `selectors`, and `--max-duration` judges a gzip page by its decoded size, so a small compressed page can no longer force a long parse. Thanks to William for the Clerk key validation (#1481, #1482).

### Added

- **`[[ignore]]` entries take `selectors`.** A waiver can now name an element by where it sits (`selectors = ["localization-form select"]`: tags, `#id`, `.class`, descendant and `>`), so a rule keeps reporting your own elements while it waives the one your platform renders. `a11y/label-content-name-mismatch`, `a11y/form-labels` and `a11y/select-name` report the element's place; `squirrel config validate` names a rule that does not, refuses an unsupported selector, and the waived items are counted and listed in `meta.ignored` like `items`. Reports never carry the recorded place. (#1440)

### Fixed

- **`integrity/brand-impersonation` bounds the logo `alt` text it reads per control.** A control wrapping many logos reads the `alt` of its first four in full and the next ones for 300 characters, at most 100 in all; a later alt longer than 300 characters, or more than 100 alts, counts the control as not read in full. The window arrays are freed before the reads. (#1424)
- **A Stripe publishable key is no longer mistaken for Clerk.** A `pk_live_` or `pk_test_` value written next to `publishableKey` now counts as Clerk only when its body decodes to a Clerk frontend host ending in `$`; opaque Stripe keys no longer trigger the Clerk signature. (#1478)
- **`--max-duration`'s parse cap judges the decoded page, not the compressed one.** The cap (5 MiB, because a parse cannot be interrupted) compared the recorded size, which is the Content-Length header, so a gzip response of a few KB that inflates to megabytes was parsed in full, in the crawl, the audit pass and the streaming pass that counts the pages left out. All three now compare the larger of the recorded size and the decoded body's bytes, so such a page is stored, counted in `pagesTooLarge` and listed like any other too-large page. A run without `--max-duration` is unchanged. (#1497)
- **A Next.js loader written as a bare script child is read when its component is `next/script` elsewhere on the page.** A page uses one component reference for every use, and a real layout passes a Clarity loader as `{ type: "text/javascript", children: "..." }` with no `id` and no `strategy` beside two uses of the same reference that carry them. Once any use of a reference has one of `next/script`'s four strategies, every use of it is read as a script; a reference never seen with a strategy is not, so a component that merely displays a code sample is still dropped. (#1487)
- **A real Firebase, Supabase or Clerk config deep in a whole bundle is found past any number of look-alike strings.** An `inCode` detector gave up after 64 pattern matches that started inside strings, and a whole bundle (the local scan reads one up to 8 MB) holds far more than a 256 KB head: docs text, error messages and vendor snippets that quote a config. The search now continues past the string a match was in, so many mentions in one string are one candidate, and the bound is 4,096. A config that only appears in strings and comments is still not detected, and one that comes after more than 4,095 such matches is still missed, with no truncation signal. (#1422)
- **`surge-sh`, `railway-app`, `aws-amplify-hosting` and ActiveCampaign Pages are read from the page's own host.** Their signatures matched `.surge.sh`, `.railway.app`, `.amplifyapp.com` and `.ac-page.com` anywhere in the page HTML, so a site that only loads a third-party script or links to one of those hosts read as hosted there (the same class as the `firebase-hosting` fix). Surge and Railway keep their `Server` response header signal. (#1449)

## v0.0.154 (2026-11-01)

Technology detection reads a long `next/script` snippet in a Next.js flight payload again, and a page of unclosed tags no longer makes it take tens of seconds. `url/slug-convention` and `perf/total-byte-weight` count the same pages on both engines when a crawl has bodiless 4xx or 5xx pages, and `integrity/brand-impersonation` keeps reading long attribute labels on a page padded to starve it.

### Fixed

- **Technology detection reads a long `next/script` snippet in a Next.js flight payload again.** The flight read added in v0.0.151 looked only at an element's own strings, but React writes a string of 1 KB or more as a separate text row that the element points at (`"children":"$7"`), so a Microsoft Clarity loader inside a long inline snippet was missed. The text rows are read where a script element or a `next/script` component points at them; prose, links, JSON-LD and other elements' text rows are still not read. (#1477)
- **`url/slug-convention` and `perf/total-byte-weight` count the same pages on both engines when a crawl has a 4xx or 5xx page with no HTML.** The resident engine counted such an error page in the messages ("All 31 page(s)", "across 31 pages", the average weight) and the streaming engine did not. Error pages with no document are now out of both counts, as the docs already said for the weight rule. (#1359)
- **A page of unclosed tags no longer makes technology detection take tens of seconds.** Every signature that matched a script `src`, a stylesheet `link`, or a `data-*` flag scanned up to 400 characters after each `<script`, `<link` or `<img` opener, so a 5 MB page of openers took about 20 to 30 s (about 1 s now). The page's tags are now parsed once and those signatures read that list. Behaviour changes: a script `src` written without quotes, in single quotes or after a long run of other attributes is now found; a commented-out tag is no longer read as a script; a tag that repeats an attribute uses the first, as browsers do; and matches that were only text are gone: `document.write('<script src=...>')` in inline JavaScript, a tag written inside a string literal, a `link` href inside a script string, and tag text inside an attribute value are no longer read as tags. Only the attributes a signature reads are kept per tag, and the parsed tags are freed after each page. (#1456)
- **`integrity/brand-impersonation` keeps reading long attribute labels when a page is padded to starve it.** An attribute full of repeated `sign in` text no longer spends the per-attribute window cap before the window that names the brand (brand windows come first), every control with long attributes keeps two cue windows (its first and its last) outside the page budget so thousands of cue-bearing decoys cannot leave a later control unread, and the shared half of the budget goes first to controls whose label has no cue word as written. The auth wording the label patterns and the window prefilter use is now one list, so a verb added to it reaches both. (#1458, #1459, #1460)

## v0.0.153 (2026-11-01)

Technology detection recognises the Klaviyo script loader forms browsers actually run (an unquoted or long-attribute `src`, a preload link, the inline `element.src =` loader and a proxied script URL) without the loader scan slowing a page that holds many empty scripts or a tag stuffed with openers. Thanks to William for the Klaviyo loader recall fix (#1457, #1463).

### Fixed

- **Klaviyo detection again recognises the script loader forms browsers actually execute.** It accepts an unquoted `src`, a `src` after long attributes, a lazy `data-src`, a preload link, the inline `element.src = "//static.klaviyo.com/..."` loader and a collected script URL passed through a proxy. The URL signatures remain anchored, and an anchor link, an escaped code sample or a commented-out script tag does not count as a loaded script. Only a `rel=preload` or `rel=modulepreload` link counts as a loader, and the inline-loader check stays inside its own script, so a page of many empty script tags is no slower to scan. Known limits of the loader recall: a page that quotes the markers in a raw `<pre>` or JSON block, an `element.src = "..."` assignment on a non-script element and an assignment inside a block comment still count. (#1457)

## v0.0.152 (2026-11-01)

Technology detection finds Klaviyo and Shopify Payments on a Shopify storefront from its static HTML, no longer reports `firebase-hosting` for a site that only loads a script from `*.web.app`, and keeps the loader windows of later bundles on a page with many large scripts. `integrity/brand-impersonation` reads sign-in cues throughout long control attributes, and `install.sh` is hardened at run time. Thanks to William for the long control label windows (#1424, #1454).

### Added

- **Technology detection finds Klaviyo and Shopify Payments on a Shopify storefront from its static HTML.** Klaviyo from the theme app block marker (`shopify://apps/klaviyo-email-marketing-sms/...`) or the inline `window._klOnsite` / `window.klaviyo` onsite loader, alongside the existing script and `_learnq` signals. Shopify Payments from `"shopifyPaymentsEnabled":true` in the inline shop config, reported as "Shopify Payments (enabled in shop config)" at medium confidence because it is a merchant setting, not a loaded script. A page that only links to or names the vendor is not detected. (#1447)

### Changed

- **`install.sh` is hardened at run time.** It tightens the umask to at least `022`, checks the downloaded binary's size against the manifest before the checksum, turns Ctrl-C, `SIGTERM` and `SIGHUP` into a clean exit that removes the temp directory and ends the download (no failure report: stopping is not a failure), refuses `SQUIRREL_BIN_DIR` set to `/` or to only whitespace, stops with a clear message when `HOME` is unset, and retries from `~/.squirrel/tmp` when the system temp directory is mounted `noexec` (or says that is the cause). (#168)

### Fixed

- **`integrity/brand-impersonation` reads sign-in cues throughout long control attributes.** The rule kept only the first 300 normalised characters of `aria-label`, `title`, an input `value` or a logo `alt`, so real-character padding could hide the cue. It now reads overlapping 300-character windows (stride 150) over the first 16,000 normalised characters. A window edge inside a word is marked so a seam cannot create a phrase, windows after an attribute's first are read only where a sign-in or brand phrase starts (derived from the rule's lexicon), at most 40 per attribute and within a page budget of 20,000 windows, half spent in order (controls with a cue word first, then document order) and half shared fairly. A control is counted as not read in full only when its attribute is past 16,000 characters or a cap or the budget cut windows from it, and the info note is emitted even with no hit. (#1424)
- **Technology detection on a page with many large scripts keeps the loader windows of later bundles.** With the page byte budget (512 KB in the cloud) full, a small early script's whole remainder took room that a later bundle's windows around its vendor literal (PostHog, React, Supabase, Sentry, Stripe) needed, so that bundle's copy lost the literal. Every bundle's windows are now chosen first, in rounds, and remainders and tails take what is left. (#1445)
- **`firebase-hosting` is no longer reported for a site that only loads a script from `*.web.app`.** The signature matched `.web.app` and `.firebaseapp.com` anywhere in the page HTML, so a Shopify store with a third-party app hosted on Firebase Hosting read as hosted there. It now matches the page's own host, or Firebase Hosting's own `Vary: x-fh-requested-host` header. (#1448)
- **A Next.js client component with script-like props is no longer read as a `next/script` loader.** A component with an `id` and prose children that contain a bracket and a semicolon, or one with a bare `src` prop, was read as an inline or external script, so a vendor it only mentioned or embedded could be detected from a flight payload. A string `children` now needs a call and a statement end or block AND a JavaScript token (`function`, `=>`, an assignment, `.createElement`, `window.`) and a `src` needs an `id` or a `strategy` beside it. (#1444)

## v0.0.151 (2026-11-01)

Technology detection finds Sentry, React, PostHog, Stripe and GA4 past the start of a large bundle, and a Next.js App Router page no longer detects a vendor it only mentions. A start URL at the site root that redirects to a deep page keeps the root-start crawl order. Thanks to William for the tests that pin the `[[ignore]]` timeout notice in a cut run (#1434).

### Fixed

- **A Next.js App Router page no longer detects a vendor it only mentions.** The flight script (`self.__next_f.push`) was read as one block of text so the layout's `next/script` loader was found, which also matched a vendor URL that the page renders as content: a JSON-LD `sameAs`, a meta description, a CSP `<meta>`, a link or prose. The chunks of all the page's flight scripts are now decoded together and only the `src`, inline `__html` and string `children` of a `script` element, or of a `next/script` component (recognised by its props, since a production build does not name the module), are read; the layout loader is still detected on Next 14 and 15 production builds (`afterInteractive`, `lazyOnload`, in the head or the body). A flight script with no decodable chunk is read as an ordinary script. (#1437)
- **A start URL at the site root that redirects to a deep page keeps the root-start crawl order.** The crawler put the redirect destination ahead of the sitemap whenever the typed URL or its destination had a path, so `https://example.com/` redirecting to `/en/` changed which entry owns the page and, in quick mode with a sitemap that listed only the destination, switched link discovery back on. The order now follows the URL you typed. A start URL that is also the only sitemap URL still counts as a pending sitemap URL. (#1405)
- **Technology detection finds Sentry, React, PostHog, Stripe and GA4 past the start of a large bundle.** A bundle bigger than its byte cap is read as its first 16 KB, windows of text around the literals the detectors look for, and the end of the file, in 24 KB. Only a detector with a hand-written literal got a window: the rest (`Sentry.init(`, the React devtools hook, `posthog.init`, `Stripe(`, GA4's `gtag(`) could only match in what the windows left of the budget, which was nothing in a bundle with many hits for the others. A detector without a literal now gets one derived from its pattern (the most selective text every match must contain; a few detectors, such as `adobe-analytics`, have none and still depend on the end of the file), the windows are shared out one round at a time with the hand-written literals first, and the end of the file keeps up to 6 KB (at most a quarter of the budget). A window counts for a detector that needs code only when its match starts in code, so mentions in strings and comments no longer use up the windows kept for the real call, a single dotted capital I (U+0130, in a Turkish locale table) no longer switches off the case-insensitive literals, and when the rest of a small script fits the room it is sent whole, with a loader the string tracker misread as part of a long string no longer dropped. (#1420)

## v0.0.150 (2026-10-31)

Technology detection reads inline loaders again that a cache, a CDN or Next.js moved out of reach in v0.0.149, so Clarity, Contentful and other loader-based tools are detected on those pages as before.

### Fixed

- **Technology detection reads inline loaders again that a cache, a CDN or Next.js moved out of reach in v0.0.149.** The markup read added for #1430 skipped inline scripts of an unusual `type` and any script over 16 KB, which lost real installs: Microsoft Clarity on 29 of 5,377 corpus sites (a Next.js App Router layout snippet inside a large `self.__next_f.push` script, LiteSpeed Cache's `litespeed/javascript` and Cloudflare Rocket Loader's `<hash>-text/javascript`) and the same loaders of other vendors. Every inline script that is not a data block is now read (JSON, import maps, templates stay out), and a flight script is read up to 2 MB; outside a flight script, a CSP `<meta>`, prose, links, JSON-LD and `__NEXT_DATA__` are still not detected as a script (inside one, content the page renders into its React tree can match, as it did before v0.0.149), and 22 real library bundles inlined into a page show no new matches. (#1435)

## v0.0.149 (2026-10-31)

`squirrel pages` lists the pages of a stored audit as a table, writes a standalone HTML table and compares two audits. `eeat/about-page` and `eeat/privacy-policy` probe a configured path the crawl did not reach, technology detection finds an inline loader URL on every page whatever the byte caps, and `integrity/brand-impersonation` says when `<template>` elements were past its limit. Thanks to William for keeping the `[[ignore]]` timeout notice when the rules phase is cut (#1426).

### Added

- **`eeat/about-page` and `eeat/privacy-policy` probe a configured path the crawl did not reach.** A `paths` entry that names one page (`/agentur`, `/policies/privacy-policy`) and that no crawled page links to is requested once after the crawl, so a page that exists but is not linked, common for Shopify `/pages/*` and `/policies/*`, is no longer reported missing. A path that answers 404 still reports the page missing and the message names the probed path. The request honours robots.txt and the per-host limits, runs with the other discovery probes (`disable_discovery_probes` turns it off), is never counted as a crawled page and costs no credits. (#1428)
- **`squirrel pages` lists the pages of a stored audit as a table.** One row per crawled page: URL, final URL, status, depth, canonical, noindex, title and description with their lengths, H1 text and count, heading count, word count, schema types and JSON-LD `@id`s, in-links, internal and external out-links with the external hosts, load time, last modified, and a `flags` column taken from the audit's own rule results so the table and the issue list agree. `-f json|csv|markdown`, and filters that combine: `--missing title|description|h1|schema`, `--duplicate title|description`, `--too-long`, `--orphan`, `--section /blog`, `--page <text>`. Everything is read from what the crawl stored, so it makes no request and costs no credits. (#701)
- **`squirrel pages` has an HTML table and compares two audits.** `-f html` writes one standalone page, sortable by any column and filterable by text and by flag, with no network requests. `--diff` compares the latest audit with the previous one of the same site (or two named with `--crawl`) and lists the pages added, removed and changed, with each changed field's before and after, as markdown, JSON or CSV, so a title rewrite or a fixed 404 can be checked. (#701)

### Changed

- **`integrity/brand-impersonation` says when `<template>` elements were past its limit.** The info note for a scan cut by the template limit now names templates (`details.templatesUnread`, "N <template> elements were past the template limit and not read") instead of counting them as sign-in controls (`details.controlsUnread`). (#784)

### Fixed

- **Technology detection finds an inline loader URL on every page, whatever the byte caps.** A `script-url` signature read the page HTML only when the page had no script bodies attached, so Microsoft Clarity's standard inline snippet (which builds the `www.clarity.ms/tag/` URL inside a `<script>`) was found on pages that ran out of the byte budget and missed on pages that had bodies: a re-run of a stored corpus lost 24 Clarity sites under the local scan's whole-bundle reading. Signatures now always read the page's markup (script, link, image and frame tags, and the text of JavaScript scripts up to 16 KB) in addition to the listed script URLs; text between tags, links, meta text, JSON data blocks and large inline bundles are not read, so a vendor named in a paragraph or linked is not detected as its script. The Contentful script-URL signature now needs a URL or package form (`cdn.contentful.com`, `contentful.js`, `contentful@`) rather than the word. (#1430)

## v0.0.148 (2026-10-31)

`[[ignore]]` in `squirrel.toml` waives findings by item or URL without disabling a rule, the technology scan reports the scripts it never read, and the JSON report schema is now 1.4. `integrity/brand-impersonation` and `integrity/fake-auth-overlay` no longer miss the common evasions, a keyword-stuffing plain-div menu shape is covered, and the audit ignore list drops nine entries whose advisories no longer match.

### Added

- **`[[ignore]]` in `squirrel.toml` waives findings without disabling a rule.** Some findings are right in general and not actionable on your site (the cookies Shopify sets itself, a country selector the platform renders, a path served by an app proxy). An `[[ignore]]` entry names a rule (or a glob such as `a11y/*`) and the `items` and `urls` to waive, with an optional `reason`: `items` match exactly by default (`glob:` and `regex:` by prefix), `urls` use the `excludePatterns` forms, fields in one entry combine with AND and entries with OR. The engine drops the waived items before a finding is counted, on every rule and every kind of result: a check with items left keeps its status and shows `(N ignored)`, a check whose items are all waived becomes a pass reading `N waived`, and a page waived by `urls` alone is skipped for the rule, so scores and counts stay stable. Nothing is dropped silently: every report says what was waived (`Ignored by squirrel.toml: ...`, `meta.ignored` in JSON, an `<ignored>` element in the LLM and XML reports), lists entries that matched nothing, and `squirrel audit --no-ignore` runs without the table. Compromise detection (`integrity/*`) cannot be ignored, `squirrel config validate` reports entries that name no rule, name a rule that cannot be ignored or use a regex the matcher refuses, and editing an entry re-evaluates only the rules it names. Cloud audits do not read `squirrel.toml`; selector ignores and website-level settings follow. Ignore regexes run on a linear-time engine (no back-references or lookaround), so no pattern can hang an audit; an entry that runs over its work budget stops waiving and the report says so instead of hiding findings, and an entry with neither `items` nor `urls` is refused rather than waiving everything the rule finds. See [Ignore](https://docs.squirrelscan.com/configuration/ignore). `meta.schemaVersion` is now `1.4` (the new `meta.ignored`). (#1262)

### Changed

- **Technology detection reports the scripts it never read.** A first-party script the crawl dropped for being over its 5 MB fetch cap, and the first-party scripts a page references that the audit's script limit left unfetched (10 to 50), are now counted in `technologies.truncated` (`script-too-large`, `script-limit`) beside the byte and time reasons, so a bundle that hid a technology no longer reads as a clean scan. When a scan detects nothing but was cut short, the technologies section is kept, empty, with `truncated`; it is not synced to the dashboard, so the stack an earlier scan found is not cleared. (#1408)

### Fixed

- **`integrity/brand-impersonation` and `integrity/fake-auth-overlay` no longer miss the common evasions.** A "Sign in with Google" or "Continue with Google" control is read when it is a `<button>`, an `<input type=submit>` or a link whose label is only in `aria-label`, `title` or a logo's `alt`; Cyrillic and Greek look-alikes and fullwidth letters are normalised; hidden text spliced into a label does not hide it; links inside `<template>` are read. Sign-in links to Auth0, Okta, Cognito, Supabase and Firebase are no longer reported as Google impersonation, and `login.windows.net`, `login.microsoftonline.us` and `b2clogin.com` count as Microsoft. Overlay geometry from `!important`, `inset: 0` or a class in a `<style>` block is detected. Reading is bounded by work, and the bounds that can cut a relevant read are reported: every control gets a fair share of a fixed reading budget and the relevant ones a longer read, and when a limit (controls, templates, attribute length, CSS rules for iframes) is passed the rules say so instead of staying silent; a page of thousands of unclosed anchors, templates nested in templates, a run of combining marks, thousands of `iframe {}` rules or frames with hundreds of classes is read within a fixed bound of work, and links to the page's own site (as a browser resolves the URL) are not read; and when a bound cuts a relevant read the rules emit an `info` check with `details.scanTruncated` instead of nothing. A broker spares only Google and Microsoft sign-in to its authorize endpoint, not the whole host. The overlay's reported source no longer carries credentials or a query. (#784)

## v0.0.147 (2026-10-31)

`security/tls-certificate` now judges every key type and reads the signature and protocol, and a start URL with a broken TLS certificate reports that check failing instead of ending without a finding. A deep start URL is named in the audit, recorded as `meta.requestedUrl` and guaranteed a slot, `--include-pages` says how each page answered, and the local technology scan reads whole bundles and says when it was cut short. `security/cookie-flags` no longer warns about CSRF token cookies, and `squirrel report --input` keeps a saved report's skipped checks. The JSON report schema is now 1.3. Thanks to William for the deep start URL work (#1369, #1385).

### Added

- **`security/tls-certificate` judges every key type and reads the signature and protocol.** New options under `[rule_options."security/tls-certificate"]`: `key_types` (default `rsa`, `ecdsa`, `ed25519`: a DSA key now warns), `rsa_min_bits` (2048), `ecdsa_min_bits` (256), `dsa_min_bits` (2048), `reject_weak_signature` (true: a SHA-1 or MD5 signed leaf warns), `min_tls_version` (`TLSv1.2`) and `check_counterpart` (true; `false` skips the www or apex handshake). The key check names the type and size (`RSA 1024 bits`, `ECDSA P-256`, `Ed25519`). The probe reads the key and signature from the leaf and the negotiated protocol. The runtime refuses below TLS 1.2 (such a server stays `not checked`) and cannot handshake with Ed25519, Ed448, DSA, RSA-PSS, P-521 or secp256k1 leaves, so live the protocol check can only warn for `min_tls_version = "TLSv1.3"` against a TLS 1.2 server, and the Ed25519 and DSA key checks apply only where a runtime can read such a certificate. See [the rule page](https://docs.squirrelscan.com/rules/security/tls-certificate). (#1259)
- **The `--include-pages` list says how each page answered.** Each `pages` entry in the JSON report now has `finalUrl` (where the page was served from after redirects) and `outcome` (`ok`, `http-error`, `rate-limited` or `error`) beside `url`, `status` and `ruleCount`, so a pipeline that tracks coverage can tell a rate-limited page from a missing one without re-deriving it. `meta.schemaVersion` is now `1.2`; without `--include-pages` that is the only change to a JSON report. (#1260)

### Changed

- **Technology detection reads whole bundles locally, and says when it was cut short.** The free local scan matched only the first 256 KB of a bundle at best (64 KB by default), so a framework or SDK deeper in a 1 to 2 MB Vite or Next.js build was missed (a batch re-run with the caps lifted found React on 15% more sites). It now reads each first-party bundle the crawl fetched whole up to 8 MB (`[tech_detect] bundle_bytes`, up to 16 MiB), 32 MB a page and 64 MB an audit, with a 30 second budget per page. The crawl fetches a script only up to 5 MB and only the first 10 to 50 of a page's scripts, so those limits, not this one, bound what is seen. When a byte cap or the time budget cuts it short, the report has `technologies.truncated` (JSON, `meta.schemaVersion` 1.3) or a note beside the list (other formats) with the reason; a signed-in audit's cloud section, built from the unchanged 64 KB, 512 KB and 1 MB payload caps, carries the byte reasons too. The cloud services that run the same package keep the 256 KB per script and 5 s per page they had. The comment scanner under it no longer goes quadratic on a body of many comments, including NUL-split ones. The `sentry` fingerprint no longer fires on supabase-js, whose bundle quotes `Sentry.init()` in prose. (#1387)

### Fixed

- **A start URL with a broken TLS certificate now reports `security/tls-certificate` failing.** An expired, wrong-host, self-signed or untrusted-chain certificate on the audited URL still ends the run as `unreachable` (exit 5, no score), but the report in the format you asked for now carries a `security/tls-certificate` failure with the cause (expired on a date, a name the certificate does not cover, self-signed, a chain that does not verify, a short RSA key), where it used to carry only `Cannot reach`. It follows `--rule-exclude` and `[rules] disable`, and a TLS failure that is not a certificate problem (a plain-HTTP port) has no finding. `ERR_TLS_CERT_ALTNAME_INVALID` and `unable to get local issuer certificate` are now classified as TLS failures (reason code `tls`) instead of `unknown`. (#1259)
- **`squirrel report --input` keeps a saved report's skipped checks.** A JSON report lists the checks a rule could not finish in `skippedChecks`, with `summary.skipped`, but loading the file dropped them, so re-rendering or re-exporting it read as a clean audit on those pages. They are now read back, validated (the file is untrusted), and kept out of `issues`. (#518)
- **`security/cookie-flags` no longer warns about CSRF token cookies.** `XSRF-TOKEN` (Angular, Laravel, Spring Security) and `csrftoken` (Django) are cookies a frontend such as Angular or Axios reads from script to send back in a header. `HttpOnly` is needed only when your frontend does not read the cookie, so a missing one is not a finding. They are now an info check, `cookie-httponly-csrf`, with the reason and docs links. The match is by exact name, a session cookie beside them still warns, and Secure and SameSite are still checked. (#1378)
- **A deep start URL is now explicit and guaranteed to be audited.** `squirrel audit https://example.com/blog/post` says that it will audit the whole origin, records the page as `meta.requestedUrl` beside `meta.baseUrl`, and seeds its resolved destination before sitemap URLs so a small page limit cannot omit it. Origin-only audits are unchanged. (#1369)

## v0.0.146 (2026-10-31)

Supabase is now detected in more real bundles, including a minified supabase-js build, and `security/cookie-flags` no longer warns about Lovable's `__dpl` routing cookie, a cookie the platform sets and a site cannot change.

### Fixed

- **`security/cookie-flags` no longer warns about Lovable's `__dpl` cookie.** 95% of Lovable sites in a 35k-audit batch got an HttpOnly warning for it alone, a cookie the site owner does not set and Lovable does not document. It is now an info check, `cookie-httponly-platform`, naming the platform. The exemption is by exact cookie name from a short evidence-based list; session-looking and every other cookie still warn, and the Secure and SameSite checks are unchanged. (#1378)
- **Supabase is detected in more real bundles.** A bundle that ships supabase-js (its Node.js deprecation notice or its `sb-<ref>-auth-token` storage key) and quotes a `<ref>.supabase.co` project URL anywhere is Supabase, wherever the key sits and whatever its format: the URL in a variable, a new-format `sb_secret_` key, or a URL far past the start of a large bundle, even after hundreds of earlier Supabase mentions. A mention that cannot lead to a detection (a placeholder URL, a non-key pair) no longer uses up the sample, and a repeated one counts once. A docs link, a placeholder URL, library strings with no project URL, and a Base44 app are still not reported. (#1379)

## v0.0.145 (2026-10-31)

Rules now read the page type, so contact and legal pages are no longer reported as thin, and a site's `/index.html` is read as its home page. `squirrel crawl --disable-discovery-probes` sends no discovery probe, an audit asks for `robots.txt` once, and sitemap requests obey the per-host limits. `--max-duration` holds on very large pages and on requests that hang before the page checks, smart audits resolve old findings when a re-crawled page's rule now answers `info`, and query-string variants are counted with their canonical page in the entity map and the hosted report. The `squirrel` binary no longer autoloads a `bunfig.toml` or `.env` from the directory it runs in, a crawler proxy that owns DNS can resolve the TLS check's hosts with `tls_proxy_resolves_names`, and space held by audits killed while building their report comes back.

### Added

- **`squirrel crawl --disable-discovery-probes`** sends no discovery probe and overrides `[crawler] disable_discovery_probes`, like `squirrel audit`. (#422)
- **`[crawler] tls_proxy_resolves_names` lets a proxy that owns DNS resolve the TLS check's hosts.** Behind `HTTPS_PROXY`, `security/tls-certificate` resolves the name itself and asks the proxy for a tunnel to the vetted address, which a proxy that only allows connections by name refuses. With `tls_proxy_resolves_names = true` the audited host and its `www` or apex counterpart are requested by name with no local lookup, the hostname stays the SNI and verification name, and a refusing, hanging or garbled proxy still gives `not checked`. Off by default, because where those two names resolve becomes the proxy's decision; every other host is still resolved, vetted and pinned by squirrel, and an IP literal, a metadata name or a name the guard refuses on sight never take this path. See [Behind an HTTP proxy](https://docs.squirrelscan.com/rules/security/tls-certificate#behind-an-http-proxy). (#1317)
- `SQUIRREL_SKILLS_TEST_SOURCE`, a loopback-only test hook that lets `squirrel skills install` read from a local fixture server. Any non-loopback value is ignored with a warning (#590)

### Changed

- **The `squirrel` binary no longer autoloads a `bunfig.toml` or `.env` from the directory it runs in.** Set `SQUIRRELSCAN_API_KEY` and any other variable in your shell or your CI secrets, as the docs describe; a `.env` file in the project directory is not read. (Settings and `squirrel.toml` are unaffected.)
- **Rules read the page type: contact and legal pages are no longer reported as thin or too short.** A contact page or a privacy policy is short on purpose, and nobody searches for it by its title. When the page classifier's model labels a page `contact` or `legal` with a confidence of at least 0.9 (the bar `schema/expected-type` already uses), `content/word-count` skips it, `core/meta-title` and `core/meta-description` skip their "too short" finding, and `content/keyword-stuffing` skips a `legal` page, whose text repeats its own terms by nature. Each skipped page gets one skipped check with `details.skippedByType` and `details.pageType`, which does not appear as an issue, does not count toward the score and resolves an earlier finding on the page. "Too long", a missing title or description, and every other rule are unchanged, and a rules-fallback label, a model label below 0.9 or a page the classifier did not run on is judged as before. The page's main content (not its header, navigation, footer or aside) has to bear the label out (policy vocabulary for `legal`; a `tel:` or `mailto:` link, an email address, a phone number or a message box for `contact`), and a page with no text is never skipped. A page reused from the crawl cache is fetched again when a different classifier parsed it, so a new model or `--no-classifier` takes effect on unchanged pages; the first crawl after this upgrade fetches every cached page once, and each future bump of the classifier's rules version does the same. On four small sites audited before and after, findings on contact and legal pages from these four rules dropped from 15 to 1 (a "too long" description) and the 133 findings on every other page did not change. `core/h1`, `content/reading-level` and the E-E-A-T rules are unchanged, with the reasons in the rules docs. See [pages short by nature](https://docs.squirrelscan.com/rules#pages-short-by-nature). (#841)
- **The crawler no longer sends a default `Accept-Language`.** It sent `en-US,en;q=0.9` on every request, so a site that redirects by language (Shopify Markets, for one) sent `/de-ch` and `/fr-ch` to `/en`, and the duplicate-description rule reported all three as one page. It now sends none, and `[crawler] headers = { "Accept-Language" = "..." }` still sets one. Pages cached by an earlier run are refetched only when the site varied on `Accept-Language`; use `--refresh` to refetch a cached language redirect. The crawl's browser User-Agent now arrives with no language, which a strict bot filter may notice. (#1355)
- **`perf/bad-caching` names Cloudflare JavaScript Detections when it finds it.** When at least half of the pages missing an ETag or Last-Modified validator are behind Cloudflare and carry the JavaScript Detections script (inline or from `/cdn-cgi/challenge-platform/`), the note says it was found and that Cloudflare removes the ETag where it injects it, instead of listing every feature that might. Pages behind Cloudflare without the marker keep the headers-only note. The marker is a new per-page signal, so the rule-result cache format changes: the first audit of each site after the upgrade runs every rule fresh, once. See [Weak caching](https://docs.squirrelscan.com/rules/perf/bad-caching). (#605)

### Fixed

- **The entity map and the hosted report builder count query-string variants with their canonical page.** `entities.summary.pagesTotal` could exceed `meta.totalPages` by the number of folded variants; the entity map in the report now lists a variant's entities under its canonical page. The report builder the hosted audits use can fold variants the same way (`foldCanonicalVariants`), without moving the score. A smart audit's carried pages are not folded yet. (#1350)
- **`--max-duration`: one very large page no longer blocks the run past its budget.** Parsing a multi-megabyte HTML file cannot be interrupted, so a 30 MB page held the process for 109 s against a 15 s budget. A budgeted run now stores a page over 5 MiB without parsing it, so it adds no links and its rules do not run, and counts it in `maxDuration.pagesTooLarge` and lists it in `tooLargePages`, with its own reason in the report. A run without the flag is unchanged. (#1332)
- **`--max-duration`: a request hanging before the page checks no longer costs the page checks.** The soft-404 re-fetch of suspect pages and the cloaking probe run before the page rules; one that never answered held the rules phase until the hard stop, which cut the whole phase, so the report had no page findings even though every page was fetched. These probes now stop at their own deadline inside the margin and are skipped, `maxDuration.probesSkipped` names them, the page checks run on the fetched pages, and `siteChecksCut` is `true` only when the site-wide checks really did not finish. See [Time limit](https://docs.squirrelscan.com/cli/audit#time-limit). (#1327)
- **Space held by audits killed while building their report comes back.** A crawl left marked `building` after Ctrl-C or a crash counted toward no `keep_audits` window and was never retired, so its rows stayed until a manual `squirrel self disk --prune`. A later audit of the project now retires it once its report has been building for more than six hours, no live process owns it, and at least `keep_audits` newer audits exist (when in doubt it is left alone). A crawl a later `squirrel analyze` rebuilt inside the window is never retired, and `self disk --prune` plans around a crawl that is still building. (#288)
- **Page rows superseded before automatic retention are collected once.** `self disk --prune` could keep a page row that a later audit then replaced, and nothing revisited it. The next audit or prune of a project removes those rows 500 at a time, a couple of seconds per run, and records that it is done; a url whose only copy is in a retired audit keeps it, so re-audits stay incremental. A removed row was the project database's only pointer to that page's stored HTML, so research corpora that keep retired audits should copy what they need first. (#289)
- **A site's `/index.html` is read as its home page.** The page classifier gave `homepage` only to the path `/`, so a site that serves its home page at `/index.html` had it labelled as the model's best other class when one fired, else `unknown`. On 628 live sites that serve an `/index.html` in place, the page there was the same page as `/` on 558 of them, 0.889 (lower 95% bound 0.862, under the 0.90 bar the issue asked for). Setting aside 38 answers that are blank or error pages rather than documents (5 error titles, 33 with fewer than 15 distinct words), it is 558 of 590, 0.946 (lower bound 0.924). This is a judgement call, recorded on #902. The set-aside is asymmetric: 73 near-empty home pages stay in the 558; treating both sides the same gives 485 of 517, 0.938 (lower bound 0.914). The page at `/index.html` now gets `homepage` from the URL rule at confidence 1, query string and fragment ignored. Nested documents (`/blog/index.html`) and every other document name stay as they were: `index.php`, `index.htm`, `default.*` and `home.*` did not clear the bar either (index.php 0.79, index.htm 0.52, the rest 0.0 to 0.5), and a bare locale root such as `/en/` was not measured. The model still never labels a non-root page `homepage` (#900, already in the shipped classifier). Pages cached before this release are fetched again once so their label is refreshed, so the first crawl after upgrading re-reads every cached page. (#902)
- **An audit asks for `robots.txt` once.** The RSL licensing probe fetched it a second time; it now reuses the crawl's own read, including its `Link: rel=license` header. One visible difference: when that read gets a 403 or a server error, `ax/rsl-license` now reports "not checked" (as it does for a refused request) where its own second read used to leave it at "none declared". (#422)
- **Sitemap requests obey `per_host_concurrency` and `per_host_delay_ms`.** The guessed sitemap locations used to go out five at a time whatever the setting said; they now queue behind the same per-host limits as the pages and the discovery probes. (#422)
- **`--disable-discovery-probes false` is refused.** With a space, `false` was read as a stray argument and the probes were turned off, the opposite of what was typed. It now exits with an error that names the `=false` form. (#422)
- **A page that redirected to another crawled page is no longer counted as a second page with that page's title and description.** `content/duplicate-title`, `content/duplicate-description` and `core/title-unique` counted the requested URL beside the URL it ended up on. They now count the content once, at the target; when the target was never crawled, the requested URL is still evaluated. (#1355)
- **`perf/content-in-js-bundle` no longer passes an audit where every page was browser-rendered.** A rendered page's copy is in the script that rendered it, so the rule had nothing to search for and reported "No page content found", which read as clean although nothing was judged. It is now skipped with a message saying every page was rendered and that `--http` checks it. Audits with some rendered and some plain pages still search the plain ones. See [Page content in a JavaScript bundle](https://docs.squirrelscan.com/rules/perf/content-in-js-bundle). (#1329)
- **Smart audits resolve old findings when a re-crawled page's rule now answers `info`.** A rule that used to fail a page (50 unlabeled form fields) and now reports `No form inputs found`, or reports only a different check of the same rule, left the old rows open as carried findings run after run, with the coverage line showing nothing carried. A plain `info` result now counts as the rule's verdict for the page (an `info` that says the rule could not judge, such as content too short or an unreadable page, is marked inconclusive and still carries), and a re-crawled page the rule evaluated is clean for the rule's other checks too, so their earlier findings resolve. A check explicitly skipped on the page still carries. Coverage gains `pagesWithStaleCarry` (re-crawled pages that still carry earlier findings), shown on the coverage line when above zero. See [Output](https://docs.squirrelscan.com/configuration/output). (#1031)
- **`content/keyword-stuffing` stops flagging German function words, menu chrome on short pages and product-card microcopy.** The German list now has the formal and informal address and common prepositions (`sie`, `für`, `dich`, `dir` and more), `out` is an English function word, blocks of mostly link text with several different labels and a real menu signal (`role="menu"`, `menubar` or `navigation`, or the `aria-haspopup`/`aria-expanded` of a dropdown; class names and plain lists do not count, and a block where one word is in 30% or more of the labels is a keyword cloud and still counts) are left out when a page has no main copy of its own, and rating and price text repeated once per card in a grid (an amount with a currency, a percentage, `4 of 5` or a star count that differs from card to card; bounded to 20% of the words, a 1.5% floor per word and never a word that is 10% of the page) no longer counts toward density. One anchor repeated many times and the same sentence repeated in one container still flag. See [Keyword stuffing](https://docs.squirrelscan.com/rules/content/keyword-stuffing). (#1315)

## v0.0.144 (2026-10-30)

`squirrel audit --max-duration` stops at a wall-clock budget and writes a partial report instead of running on, `--include-pages` adds every crawled page with its status and rule count to the JSON report, and info checks now appear in the JSON and LLM reports (`--include-info`). The local technology scan reads stylesheet URLs and knows 24 more stacks, query-string copies of a page are counted with their canonical page, rules see controls inside declarative shadow roots, and a successful but empty page is audited and scored. A rule that throws is reported once as not evaluated, a rule that runs past its time budget is listed as skipped, and the docs now keep `--offline` and `--passive` apart. Thanks to William for the empty-page fix (#1314, #1330).

### Added

- **`squirrel audit --max-duration <seconds>` puts a wall-clock budget on a whole audit.** A slow or throttling site used to keep an audit running for minutes, and a batch job that killed it at its own timeout got no report and lost every page already crawled. At the limit the audit stops launching new work, finishes the pages in flight, runs the rules on what it fetched and writes the report with `status: "partial"`, reason code `max_duration` and a `maxDuration` object that counts the pages discovered but never fetched, the fetched pages whose rules never ran, and whether the site-wide checks finished. It stops its own work within max(10% of the budget, 15 s) of the limit: link and resource checks are cut inside that margin and so is the rules phase. A partial report exits `0` like any finished audit (a `--fail-on` gate still decides pass or fail), `squirrel report` shows a stored one the same way, and a run the limit did not cut is a normal `completed` report. The budget counts from when the command starts, so the reachability check is inside it, and discovery (robots.txt, sitemaps, root files) may use at most 30% of it before the first page. `[crawler] max_duration` sets it in `squirrel.toml`, the flag overrides it, unset means no limit, 7 days is the ceiling, and a limit reached with no page fetched fails with exit `1`. The MCP `audit_website` tool takes `maxDuration`. The margin covers waiting, not computation: one multi-megabyte page that takes longer than the margin to parse runs to completion. The flag is in the bash, zsh and fish completions. See [Time limit](https://docs.squirrelscan.com/cli/audit#time-limit). (#1271)
- **`--include-pages` adds the crawled pages to the JSON report.** A pipeline that tracks which pages a run really covered had to stream-parse the entity map and guess. With `squirrel audit -f json --include-pages` (and `squirrel report -f json --include-pages` for a stored audit) the report gets `pages`: one `{ url, status, ruleCount }` entry per crawled page, the HTTP status it answered with and how many distinct rules reported on it. It is off by default, so existing reports and their size do not change. The list is cut at 2,000 pages, with `pagesTotal` for the real count and `pagesTruncated: true` when entries were dropped. Every JSON report now carries `meta.schemaVersion` (`1.1`, the version that added `pages`; a report without it is `1.0`). Pages that never produced a stored response (connection errors, server errors that survived retries, rate-limited requests) are not listed. See [Pages list](https://docs.squirrelscan.com/cli/audit#pages-list). (#1260)
- **Info checks are in the JSON and LLM reports.** Notes a rule records with status `info` (for example `redundant-noindex`, or "No dialog elements found") were in the local database but never in `-f json` or `-f llm`. The JSON report now has a top-level `infoChecks` list (rule, check, message, up to 10 pages and the true page count), and the LLM report an `<info-checks>` block with `--include-info` (off by default, to keep the output small). They are not findings and never change the score. (#669)
- **Technology detection finds more of a site's stack in a logged-out audit.** The free local scan now also reads stylesheet and preload `<link href>` URLs (up to 40 a page, platform paths such as `/wp-content/plugins/` first, listed after the scripts), so a signal that lives in a stylesheet path, such as WooCommerce's plugin CSS, is no longer missed when the page also has scripts; the cloud payload is built the same way. It adds 23 first-party fingerprints: consent tools (Borlabs Cookie, Complianz, Real Cookie Banner, Cookie Notice, consentmanager, Klaro, Axeptio, CookieFirst, Cookie Information, Cookie-Script), tag managers (Cloudflare Zaraz, Matomo Tag Manager, Piwik PRO Tag Manager, Commanders Act), CMS and shop systems (Lightspeed eCom, Contao, SilverStripe, Plone, Grav, Odoo, Liferay, Pimcore) and Azure Front Door. The Technologies section now says whether it came from the local scan or the cloud scan (`technologies.source` in JSON, and on the llm and xml tags), and a local one shows where the list came from instead of a "no changes since last scan" line, or first-scan and added or removed counts, it cannot know. The docs explain what each scan reads and why a result can show little more than headers. (#1263)
- **A rule that ran past its time budget is listed in `skippedChecks`** with reason `rule-timed-out`, so the report no longer reads that rule as clean on the pages it did not finish. (#518)

### Fixed

- **A successful HTML page with a zero-byte body is no longer omitted from rule results.** It is audited as an empty document, appears in the report, counts toward coverage and scoring, and receives findings such as missing title and H1. (#1314)
- **Query-string variants of a page are counted with their canonical page.** `/contact` and `/contact?subject=Billing` used to be two affected pages for the same template finding, and two pages in the page total. A crawled page whose `rel=canonical` is another crawled page of the same path is now counted with it: a finding on both lists one page, the page total, the scan line and the structure counts agree, and the report says how many variants were folded (`meta.canonicalVariants`, a note on the scan line, `canonical-variants` in the LLM output). Variants with their own canonical (pagination, search, filters) stay separate, every variant is still fetched and checked so scores do not change, and a site with no variants reports exactly as before. See [Query-string variants](https://docs.squirrelscan.com/cli/audit#query-string-variants). (#858)
- **The Markdown report lists every page that carries a broken link.** A broken link found on more than three pages showed the first three and "+N more pages", with no way to see the rest in the report. The Markdown report now lists all of them in the collapsed item block; the text, console and LLM reports keep the three-page preview. (#837)
- **Rules now see controls inside declarative shadow roots.** A page built with web components can put a button, link, image or heading inside `<template shadowrootmode="open">` (or `"closed"`). A browser renders it, but the parser kept it inside the template's inert content, so no rule saw it and `a11y/button-name` missed an unnamed button there. The content is now placed where the template was before the rules run; a plain `<template>` stays inert. See [Rules](https://docs.squirrelscan.com/rules). (#922)
- **A finding that carries pages from an earlier audit is no longer shown as a share of a page region.** A smart audit keeps findings for pages it did not fetch again, and a region line such as "In the site footer, on 49 of 53 pages" could count those pages against this audit's own region totals. Like the page-type line (#857), the region line now steps aside when any of a finding's pages are carried, in every output format, and the finding keeps its page rows. Findings on fresh pages read as before and no score changes. (#860)
- **A rule that throws is reported once as not evaluated, not as a failure on every page.** A rule that threw on every page of a 30-page site showed 30 failed checks and lowered the score for one defect in squirrel. It is now a skipped `<rule>-error` check (not evaluated, like a rule that ran out of time) on each page, plus one `<rule>-errors` summary with the first error and the page count, the score is unchanged, and the report prints a `Not checked:` line saying it is a squirrelscan defect. A rule that throws on every page still scores as if it passed, so `--fail-on` on `warnings` or `severity` counts it as one warning and the JSON `notChecked` lists its first pages. See [Rules](https://docs.squirrelscan.com/rules). (#1291)
- **The docs and `--offline` help now keep offline and passive apart.** `--offline` is the network scope (no cloud, no other site) and `--passive` turns the probe rules off; they are independent, so `-C surface --offline` still sends the GraphQL and form-action probe requests to the audited site. A new "Offline and passive are separate" section in the audit docs has the four combinations and says exactly what a passive offline run still sends (the 28 discovery probes unless `--disable-discovery-probes`, internal link checks, sitemap path guesses). The passive banner now reads `passive · no probe rules`. Behaviour is unchanged. (#1225)
- **Blocked-page detection follow-ups.** A seed that redirects to a WAF challenge is one blocked page: `wafBlocked.total` counts it once, and the URL you typed is no longer listed under `wafBlocked.pages` beside the destination when a sitemap or link names it again. A stored refusal that reads like a known provider's but carries none of its block markers (a bare "Access Denied" behind Cloudflare) is now noted instead of passing silently: the console, text, Markdown and LLM reports say its findings may describe the provider's page (a site's own short 403 behind a CDN reads the same, so it is a pointer, not a verdict), and the JSON report lists it under `wafSuspect` (`total`, up to 50 `pages` with `url`, `status`, `provider`, `providerId` and `signal`, and `providers`). The page is audited as before. Wordfence is attributed only when the page also carries the footer's generation timestamp or its inline `document.write(new Date().toUTCString())` script, so a 403 that copies the "Your access to this site has been limited" wording is no longer called a Wordfence block. Netlify and Fastly Next-Gen WAF stay unrecognised, now with the reason in the docs: Netlify answers a firewall block with its ordinary branded 404, and Fastly's default block is a `406` with no documented body. See [blocked by a WAF](https://docs.squirrelscan.com/guides/failed-audits#blocked-by-waf). (#1258)

## v0.0.143 (2026-10-30)

Two new performance rules, `perf/content-in-js-bundle` and `perf/framework-data-payload`, find page content shipped inside JavaScript. Page weight now measures the srcset candidate a browser downloads and leaves lazy images out, `squirrel auth login` opens a branded page, parallel audits no longer fail with a locked database, and `store_scripts` no longer changes what an audit finds. A start URL the audit cannot run on is refused before any request, `security/tls-certificate` shows as not checked when it cannot run, and the about, contact and privacy rules take a `paths` option.

### Added

- **New rule `perf/content-in-js-bundle` finds page content compiled into a JavaScript chunk.** A site that imports its MDX or Markdown bodies eagerly (or imports CMS JSON at build time) ships every page's text to every visitor as script, on top of the server-rendered HTML. squirrel keeps up to five distinctive sentences of each page's main content, then searches the site's same-origin chunks of 50 KB or more for them, through JavaScript string escapes, HTML entities and JSX quoting. A chunk holding one page's own content is information (a hard-coded route component looks the same: 4 of 36 real documentation sites), and one that also holds at least two other pages' content is a warning (its own sitewide check). Browser-rendered pages are not judged, and chunks the audit could not fetch are reported as not checked rather than clean. Each finding gives the chunk URL, its raw and gzip size, how many pages' content it holds and an estimated prose share. Navigation, footer and template text, inline hydration state and chunks under 50 KB are ignored, and the search is bounded (10 largest chunks, 2,000 pages, one linear pass per chunk, 2.5 seconds). See [the rule page](https://docs.squirrelscan.com/rules/perf/content-in-js-bundle). (#1200)
- **New info rule `perf/framework-data-payload` flags a mostly-text page that carries 100 KB or more of inline framework state.** `__NEXT_DATA__`, the Next.js app router's `self.__next_f` flight chunks, `window.__NUXT__` and `__NUXT_DATA__`, Remix, Qwik, SvelteKit and Astro island props are measured per page. It reports only when the payload is at least 20 times the page's visible text and the page has at most 5 form controls and embeds and 50 buttons, so interactive apps and data-heavy pages are left alone. The thresholds come from a run over 40 public pages and are options (`min_bytes`, `min_text_ratio`, `max_interactive`, `max_buttons`). See [the rule page](https://docs.squirrelscan.com/rules/perf/framework-data-payload). (#1143)
- **Technology detection knows Bolt and the WordPress plugin and managed host landscape.** `bolt-new` (Bolt, by StackBlitz) matches apps served from `*.bolt.host` and, on custom domains, the "Made in Bolt" badge link; it never matches Bolt's checkout product. Twenty-one WordPress fingerprints add caching plugins (WP Rocket, LiteSpeed Cache, W3 Total Cache, WP Super Cache, WP Fastest Cache, Autoptimize, Perfmatters), SEO plugins (Yoast SEO, Rank Math, All in One SEO, SEOPress), image plugins (ShortPixel, Imagify, EWWW Image Optimizer, Smush) and managed hosts (WP Engine, Kinsta, Pressable, WordPress VIP, SiteGround, Cloudways). A plugin is detected from its asset URL, its own HTML comment or its schema block, never from its name in text, and a host from its response header. Three new technology categories group them: Caching & Performance, SEO Plugins and Image Optimization. (#1278, #1033)

### Fixed

- **An unreachable start URL's error text no longer echoes credentials.** The reason and message in the `status: "unreachable"` report, the console line and the run record drop userinfo, query tokens and fragments from any URL the probe's error mentions.
- **`store_scripts` no longer changes what an audit finds.** With `[storage] store_scripts = true` (or `--store-scripts`) the audit fetched up to 200 scripts and gave all of them to the script rules, so `perf/js-file-size` failed on 36.5% of the same sites against 29.8% with it off, and scores moved. The rules now evaluate the same scripts they do with the option off (the first 10 to 50, in page order); the extra scripts are fetched and stored only. `meta.scriptsEvaluated` in the JSON report (and `<scripts-evaluated>` in the LLM output) says how many first-party scripts the script rules evaluated, so two runs can be compared. See [`store_scripts`](https://docs.squirrelscan.com/configuration/storage#store_scripts). (#1280)
- **`store_scripts` follow-ups.** The warning for scripts that were not stored now lists each reason with its count and the setting that applies (too large, total cap, memory cap, time budget) instead of blaming the size settings for all of them. `squirrel audit --no-store-scripts` turns `[storage] store_scripts = true` off for one run. `content-store.db` and project databases are created owner-only (`0600`), and existing ones are tightened when opened. The storage docs now state that the time and memory bounds are soft (about 20 seconds, up to 10 bodies in flight, roughly 3x memory for non-Latin1 bundles), that the preload pass has its own counters, and that the empty script tables exist when the option is off. (#1268)
- **Parallel `squirrel audit` runs no longer fail with `SQLite database is busy (locked)`.** Ten audits at once on one machine lost a few to a lock error and wrote no report. The lock timeout is now set before any other statement on every connection to the content store, the link cache and project databases, switching a new database to WAL waits for its lock, and write transactions take the write lock up front instead of failing when they upgrade. A lock that is still held after the timeout names the database file and the wait. See [Running several audits at once](https://docs.squirrelscan.com/configuration/storage#running-several-audits-at-once). (#1226)
- **The page `squirrel auth login` opens in your browser is squirrelscan branded.** It had been a plain white card with a green heading. It now has the squirrel mark and wordmark, the brand palette and type, a signed-in state with your email, the agent setup prompt and copy button restyled to match, and light and dark themes that work at phone width. The expired, already-used and waiting pages use the same layout. The page is self-contained (inline mark and styles, nothing fetched, a Content-Security-Policy that allows only its own copy script), and only the escaped email is interpolated. (#1286)
- **`security/tls-certificate` now shows up as "Not checked" and no longer disappears behind an HTTP proxy.** When no handshake was made the rule returned an info check the report dropped, so it was missing from `issues`, `passedRules` and `notChecked` in `-f json`. It is now a skipped check with a reason, listed under "Not checked" in every format. With `HTTPS_PROXY` or `HTTP_PROXY` set, the handshake goes through a CONNECT tunnel with SNI and verification intact (a host in `NO_PROXY` is probed directly), and a proxy that refuses or fails the tunnel, or one this check cannot tunnel through, gives a "Not checked" line with that reason instead of a pass. (#1259)
- **`security/tls-certificate` warns relative to the certificate's lifetime, not a fixed 30 days.** Automated CAs renew a 90-day certificate at about 30 days left, so the fixed 30-day warning fired on healthy, auto-renewing certificates before every routine renewal (about 73% of expiry findings in a 38k-site sample sat at 25 to 30 days left). The default warning now waits until a renewal is 14 days overdue: the last third of the certificate's lifetime less 14 days, 16 days for a 90-day certificate. 28 days left passes, 10 warns, 5 fails. Short-lived certificates get proportionate windows (a tenth of the lifetime for the error threshold when under 70 days, so a 6-day certificate does not fail on its third day and a 47-day one keeps a warning step). `warn_days` and `error_days` are unset by default and, when set, replace the derived value with a fixed number of days as before. (#1279)
- **`eeat/about-page`, `eeat/contact-page` and `eeat/privacy-policy` take a `paths` option.** `[rule_options."eeat/about-page"] paths = ["/pages/manufaktur"]` makes a crawled page at that path satisfy the rule when no slug convention fits and the page carries no `AboutPage` schema. Patterns use the same forms as `excludePatterns` (substring, `/exact-segment/`, `regex:`), are checked before the built-in slugs, and a configured path that pages link to but the crawl did not fetch is reported as linked but not crawled. `squirrel config validate` flags a `paths` value that is not an array of strings. `eeat/about-page` also recognises the German slugs `/wer-wir-sind` and `/unsere-geschichte`; `/team`, `/agentur` and `/agency` stay out of the built-in list because those pages are often not an About page. (#1261)
- **A start URL the audit cannot run on is refused before any request.** `squirrel audit` and the MCP `audit_website` tool accept only `http://` and `https://` URLs with a host. Anything else (another scheme such as `ftp://` or `file://`, a scheme without slashes such as `mailto:a@b.com` or `javascript:x@y.com`, no host, junk) is refused first: `squirrel audit` exits 1 before any cloud request, no run is registered or charged, and the MCP tool answers `invalid_url` without echoing the URL. A bare `host:port` such as `localhost:3000` still works. Credentials (`user:password@`) and the fragment in a start URL are dropped before anything is crawled, logged, registered or sent to the cloud, with a note on stderr; use `--header` for an authenticated crawl. A URL over 2048 characters is audited but not registered as a dashboard run. The check is shared, so `squirrel crawl` and the cloud runtime also stop sending Basic auth taken from URL credentials.
- **A start URL the audit cannot run on no longer registers a cloud run.** `squirrel audit` and the MCP `audit_website` tool now check the start URL first: only `http://` and `https://` URLs with a host are accepted. Anything else (another scheme, no host, junk) is refused before any cloud request, with nothing registered or charged, and the MCP tool answers `invalid_url` without echoing the URL. Credentials in a start URL are no longer sent in the run registration.
- **`perf/total-byte-weight` leaves lazy images below the initial viewport out of the page weight.** Every `loading="lazy"` image was added to the page total, so a page that loads 1.3 MB was reported at 5.4 MB. Lazy images past the first three content images are now reported separately as `lazyImages` in the details; eager images and lazy images in the initial viewport still count. (#1252)
- **`images/image-file-size` and `perf/total-byte-weight` measure the srcset candidate a browser downloads.** An `<img>` with `srcset` and `sizes` was measured by its `src` fallback, so a 960w fallback was reported although visitors get the 400w file. The audit now selects the candidate at a reference 1280 px viewport and 2x density (largest when none covers it) and measures it; the fallback is still fetched for `images/responsive-size` but is no longer reported or counted as page weight. (#1251)
- **`images/offscreen-lazy` counts the above-the-fold budget in content images.** A header of small icons used up the three-image budget and pushed the first real content image into the below-the-fold set, so top-of-page images were told to add `loading="lazy"`. Images declared with both `width` and `height` at icon or logo size (under 20,000 square pixels) no longer fill the budget or count as below the fold until it is full; undeclared images count as content as before. (#1250)

## v0.0.142 (2026-10-30)

`squirrel audit` follows a start URL that redirects, with your consent, and an unreachable start URL now writes a report and exits 5. Pages with no markup no longer fail every DOM rule, a relative sitemap loc no longer breaks the URL rules, labelled menu sections and label elements are counted correctly, and leaked-secret findings carry the matched value's length and offset.

### Added

- Leaked-secret items now include the matched value's character length and zero-based source offset in `meta`; inline-script items also identify the script's position in the page. Values remain masked in reports. See [Leaked API key in client-side code](https://docs.squirrelscan.com/rules/security/leaked-secrets). (#1230)
- **`squirrel audit` audits where a start URL redirects, not the redirector.** `squirrel audit bit.ly/abc` used to score bit.ly. The start URL's redirect chain is now resolved before anything is crawled, estimated or named, one request per hop through the same egress guard as the crawl, capped at 5 hops. A redirect within one site (`http` to `https`, apex to `www`, a path) is followed silently. A redirect to another registrable domain needs your consent: a terminal asks (`bit.ly/abc redirects to https://example.com/pricing. Audit example.com instead? [Y/n]`), and anything else needs `--follow-redirect` or `[crawler] follow_redirect = true`. Without it the run does not crawl or score the redirector: it exits `4` with a `redirected` report that names the destination, the chain and the command to run again, in every output format. `-y` does not imply the consent, because it approves credit spend and the redirect may land on a site that is not yours. A chain that detours through another domain and back counts as another site. Reports and prompts name each hop by scheme, host and path only, and the destination is audited at its origin and path: its query, fragment and userinfo are dropped, so a destination that needs them has to be audited by typing it directly. The hops are requested before the credit check and registration. A loop, a chain past 5 hops, or a hop into a private, link-local or metadata address also exits `4` and is never followed. A followed redirect is recorded in the report (`meta.originalUrl` and `meta.redirectChain` in JSON, a scan note in the text, markdown, LLM, XML and HTML reports), the project and the credit estimate are the destination's, and the MCP `audit_website` tool answers `confirmation_required` with the destination until called with `followRedirect: true`. See [Start URLs that redirect](https://docs.squirrelscan.com/cli/audit#start-urls-that-redirect). (#1281)

### Fixed

- **A relative sitemap `<loc>` no longer breaks every URL rule.** A sitemap that lists `<loc>/pricing</loc>`, as some sites do, put the path itself into the crawl as the page's URL, and `url/length`, `url/parameters`, `url/slug-keywords`, `url/trailing-slash`, `crawl/pagination` and `schema/website-search` failed `Invalid URL` on every page. Pages are now stored under their absolute URL, a relative `<loc>` is resolved against the sitemap's own URL, and `crawl/sitemap-valid` reports the entries that are not absolute URLs, as the sitemap protocol requires. (#1274)
- **`a11y/form-field-multiple-labels` counts label elements, not references.** A `<label for="a">` that also wraps the control `id="a"` was counted twice and reported as "2 labels", which fires on every Shopify Dawn variant picker. Labels are now collected as a set the way a browser's `input.labels` does: one wrapping-and-`for` label is one label, a wrapping label whose `for` names another control does not label this one, and a wrapping label labels only its first labelable control. Two real labels on one control still warn with an accurate count. (#1249)
- **`a11y/image-redundant-alt` no longer flags a readable alt that spells the filename.** `alt="Google Partner Logo"` on `google-partner-logo.svg` was reported only because both read the same once spaces and hyphens were removed. The filename test now needs the alt to look like a raw filename or slug (a single token, or the decoded filename spelled exactly), so `alt="arrow-downwards"` on `arrow-downwards.svg` still warns and the prefix, surrounding-text and figcaption checks are unchanged. (#1273)
- **A page with no markup no longer fails every DOM rule.** An empty, whitespace-only, comment-only, plain-text or JSON-as-`text/html` response left the parser with a document that has no root, and `document.head` / `document.body` threw, so each rule touching them reported a bogus `Rule error` fail and lowered the score. Such a page now parses like a browser reads it: an empty `<html><head></head><body></body></html>`, with any text in the body. (#1270)
- **A quote, backslash or bracket in an `id` or `for` no longer breaks the label rules.** `a11y/form-labels`, `form-field-multiple-labels`, `select-name`, `aria-input-field-name`, `aria-toggle-field-name`, `aria-meter-name`, `aria-progressbar-name`, `aria-command-name`, `aria-required-parent`, `aria-required-children` and `security/form-captcha` built CSS selectors from page values and threw `Attribute selector didn't terminate`. They now compare attribute values as plain strings, and a guard test fails if a rule interpolates a value into an attribute selector again. (#1276)
- **`meta.auditLevel.settings` says what an `--offline` run did.** It reported the level's cloud defaults (`cloudChecks`, `render: "all"`, `externalLinks`) on every offline report, although nothing was rendered or checked in the cloud. An offline run now records those three as off, with `offline: true` beside them, and `level` and `basedOn` still name the level you asked for. The LLM, markdown, text and HTML outputs say the audit ran offline too. (#1275)
- **An unreachable start URL writes a report and exits `5`.** DNS failure, connect timeout, connection reset or refused and TLS errors used to exit `1` with a line on stderr and no file. With `-f json` (or `xml`, `llm`) the run now writes `{ "status": "unreachable", "statusReasonCode", "statusReason", ... }` to `--output` or stdout, so a batch job can tell a down site from a crash. **Breaking for scripts:** a `blocked` report now always exits `3`, with or without an identified WAF vendor; a bare 403 or 429 used to exit `1`, so a CI step that treats only `1` as failure needs to accept `3` too. See [Unreachable start URLs](https://docs.squirrelscan.com/cli/audit#unreachable-start-urls). (#1269)

## v0.0.141 (2026-10-29)

`squirrel audit --ephemeral` uses cloud features for one run and leaves nothing behind: the site is not added to the dashboard, scheduled or published unless you pass `--publish`. `--store-scripts` keeps the first-party scripts an audit fetched in the content store. Keyword-stuffing checks use the measured copy's own script, leaked-secret checks no longer flag credential key-name constants, and CI now rejects edits to tagged CHANGELOG sections.

### Added

- **`squirrel audit --ephemeral` uses the cloud for one run and leaves nothing behind.** The site is not added to your dashboard, no recurring audits are turned on for it and the report is not published unless you add `--publish`, which publishes an unlisted report attached to no dashboard site. Credits are charged exactly as for the same audit without it, and the run shows in your credit history as an ephemeral CLI run with its domain. `[cloud] ephemeral = true` makes it the default for a project and `--no-ephemeral` overrides that for one run. `--ephemeral --offline` is accepted with a note that offline already saves nothing, the summary says the run was ephemeral, and the MCP `audit_website` tool takes an `ephemeral` argument. If the server does not confirm the run as ephemeral (an older server), the CLI warns that the site may have been added and scheduled and publishes nothing. The default is unchanged: a normal signed-in audit still adds the site and schedules it. See [Ephemeral runs](https://docs.squirrelscan.com/cli/audit#ephemeral-runs). (squirrelscan/repo#3649)
- **`[storage] store_scripts = true` (or `squirrel audit --store-scripts`) keeps the first-party scripts an audit fetched in the content store.** For corpus and research runs that analyse a crawl again later (new secret rules, new technology fingerprints, labelling) without fetching the site again. Each audit indexes its scripts by URL, with the content hash, size, final URL and the pages that load them; identical bundles are stored once; a script over `store_scripts_max_bytes` (default 2 MB) is recorded as skipped with its size, and an audit stores at most `store_scripts_total_bytes` of distinct bytes (default a quarter of `content_store_max_bytes`). The audit's own checks fetch only 10 to 50 of a site's scripts, so with this on it fetches up to `store_scripts_max_scripts` (default 200, at most 500, extra requests only while it is on, bounded to 256 MB of script text and 120 seconds) and warns with how many it left. Off by default: nothing changes unless you set it. Bodies are evicted by the content store's size cap like stored HTML, so raise `content_store_max_bytes` for a corpus. See [Storage configuration](https://docs.squirrelscan.com/configuration/storage#store_scripts). (#1255)

### Fixed

- CI now rejects edits to tagged CHANGELOG sections and directs new bullets to Unreleased (#1234).
- **Leaked-secret checks no longer flag credential key-name constants as values.** A bundle constant such as `DROPBOX_ACCESS_TOKEN: "dropbox-access-token"` is recognised as a storage or configuration identifier, while random credential-shaped assignments still report. (#1228)
- **Keyword-stuffing checks use the measured copy's script instead of trusting `lang`.** English, German, Spanish, French, Portuguese, Italian and Dutch copy is checked with its function-word list. Copy written mainly in another script is not judged against English words, while an unsupported `lang` alone cannot turn the check off. English price-note terms (`incl`, `VAT`) are ignored only on English pages, so they remain detectable elsewhere. (#1232)

## v0.0.140 (2026-10-29)

Technology detection now works offline and reads the first-party script bundles of single page apps, so Lovable, Base44, Replit, v0, Supabase, Clerk and Firebase apps are recognised, and its fingerprint patterns are bounded. `squirrel audit` fails with exit code 3 when a WAF or bot manager serves a challenge or block page, and lists the blocked pages. The installers put `squirrel` on your PATH, and the in-page About and Contact check, the offline seed redirect and the keyword-stuffing check are fixed.

### Added

- Technology detection reports Vercel BotID (Kasada's client served from a Vercel site) as its own technology instead of Kasada, reports F5 BIG-IP from its `BIGipServer` cookie or `Server: BigIP` header, and lists a WAF provider once instead of as both a fingerprint and a `waf-` twin. BotID and the other providers are technologies only: a normal 200 page behind them is never treated as blocked. (#1253)
- **`squirrel audit` fails when a WAF or bot manager serves the audited page a challenge or block page.** Cloudflare, Akamai, DataDome, Kasada, HUMAN, Imperva, Sucuri, AWS WAF, F5, Vercel, Wordfence and Radware are recognised from provider-specific headers and page markers, on the statuses they use (`200`, `202`, `403`, `405`, `429`, `503`). The audit is `blocked` with no score, exits with code `3`, and says the provider, the marker that matched, the status and what to do; the JSON report carries `wafBlocked.seed` with a `blocked_by_<provider>` code. A blocked page that is not the audited one is left out of every rule and the score, counted, and listed in the console, text, markdown, `llm`, `json` and HTML reports. A page that only mentions a vendor, loads its script, or shows a CAPTCHA widget is still audited, and a site with real content behind a WAF still gets the "uses protection" warning. See [blocked by a WAF or bot manager](https://docs.squirrelscan.com/guides/failed-audits#blocked-by-waf). (#1253)
- **The installers put `squirrel` on your PATH.** `install.sh` keeps its directory choice (`SQUIRREL_BIN_DIR`, then the first of `~/.local/bin`, `~/bin`, `/usr/local/bin`, `/opt/homebrew/bin` already on PATH and writable), else uses `~/.local/bin` and appends one marked line to the file your shell reads (`~/.zshrc`, `~/.bash_profile` on macOS bash, `~/.bashrc` on Linux bash, `~/.config/fish/conf.d/squirrel.fish`, `~/.profile`), once, never rewriting existing content. When your current shell cannot find `squirrel` yet, the closing message says so first and gives a command that works right now. `install.ps1` adds the bin directory to the user `Path` and the session. `SQUIRREL_NO_MODIFY_PATH=1` opts out; CI never edits a profile (and appends to `GITHUB_PATH` when set). The install registration reports the outcome as `path_setup`, and `squirrel self install` no longer prints its own "not in your PATH" block after an installer handled PATH. See the [quickstart](docs/quickstart.mdx).
- Technology detection recognises Lovable, Base44, Replit and v0 apps, and the Supabase, Clerk and Firebase client SDKs. Each reads only what a stored page holds: generator and author meta tags, platform script URLs, app hosts such as `*.base44.app` or `*.replit.app`, inline client config, and storage image URLs. A page that only mentions a product, links to one of its assets or shows its code in a sample does not match, and a Base44 app is not also reported as Supabase for the shared storage it loads images from. The existing Firebase Hosting signature is unchanged. See [Technology detection](https://docs.squirrelscan.com/cloud/technologies). (#1242)
- **Technology detection reads the script bundles of single page apps.** A Vite, Lovable, Bolt or Next.js app ships a near-empty HTML shell and keeps its libraries in `/assets/*.js` or `/_next/static/chunks/*`, so stacks such as Supabase, Firebase and Clerk were missed where they are most common. Detection now reads up to 64 KB of each first-party bundle (512 KB per page, 1 MB per audit): the first 16 KB of every script, then the text around vendor markers and the end of the file, where a bundled app's own code sits, then more of the start. It uses the bytes the crawl already fetched for the secret rules: no extra request. A bundle matches only on real code (a Supabase project URL passed with a key, a Firebase `authDomain` or `storageBucket`, a Clerk `publishableKey`), not on a comment, a string or a placeholder. Signed-out and `--offline` audits run the same detection locally, and the cloud call sends the same bundle bytes, so both report the same stack for the same crawl. A scan stops at a 5 second budget per page. `[tech_detect] bundle_bytes` changes the per-bundle cap (`0` turns bundle matching off). See [Technology detection](https://docs.squirrelscan.com/cloud/technologies#script-bundles). (#1254)

### Fixed

- A challenge a provider served with a `429` (Kasada's is one) is no longer retried and reported as rate limiting, and a challenge served as `200`, `202` or `405` is no longer stored and audited as the site. (#1253)
- **Keyword-stuffing checks measure substantial main copy instead of site chrome.** The largest main landmark is used when it has at least 100 words; otherwise the body is measured without site-wide header, navigation, footer and sidebar boilerplate, while article-local landmarks stay in the copy. Unicode words such as `gemäß` stay whole, unsegmented Han, Kana and Hangul runs are not scored, and repeated German and English price-note terms are ignored. (#1182)
- `perf/lcp-hints` no longer flags the eager images below a preloaded hero. A page has one LCP element, so one preloaded likely-LCP image satisfies the check; with no image preload it warns once, `Likely-LCP image loaded without preload`, naming the first candidate instead of counting each eager image. See [perf/lcp-hints](https://docs.squirrelscan.com/rules/perf/lcp-hints) (#1221).
- `core/charset` no longer warns about a charset meta past the first 1,024 bytes when the `Content-Type` header already names the same UTF-8 charset. The header decides the decoding, so the position is a conformance note: it is now info and does not affect the score, and its message says so. A page with no header charset still warns, a header that conflicts with the meta still gives the conflict warning, and a non-UTF-8 page still gets the non-UTF-8 warning. See [core/charset](https://docs.squirrelscan.com/rules/core/charset) (#1220).
- Technology detection no longer stalls on a page that repeats an unclosed tag. The RequireJS signature took about 70 s on a 1 MB page of `<script ` repeats, and 14 other signatures (Bulma, Foundation, Semantic UI, Materialize, Animate.css, Plausible, Fathom, Facebook Pixel, RudderStack, Dynatrace, Didomi, Ensighten, Yotpo, UserWay) took up to several seconds on the same kind of input. Their patterns now have bounded windows, and a test runs every signature against input built from its own leading text. (#1244)
- `squirrel audit --offline` now treats a non-localhost start URL that redirects off-site as reachable, so the crawl can record the redirect instead of stopping at the preflight probe with `refused: host outside the allowed set`. This also covers link-shortener and sibling-host redirects. (#1224)
- `eeat/about-page` and `eeat/contact-page` now recognise an in-page About or Contact section in a real audit. The v0.0.139 change (#1208) only worked where a page's DOM was still available, which the streaming engine, the one the CLI and the cloud run, does not provide to site rules, so a one-page site still read "No About page found". The section is now collected from each page while its DOM is live. An engine-level test runs the one-page fixture through the streaming engine (#1236).

## v0.0.139 (2026-10-28)

A TLS certificate rule, one-page site detection, in-page About and Contact recognition, report hosts that can serve published reports from their own domain, and free audits that render 2 pages at once.

### Added

- New rule `security/tls-certificate` reads the TLS certificate of the audited site's host and its www or apex counterpart, one handshake each, and reports its expiry (a warning inside 30 days, an error inside 7, set by `warn_days` and `error_days` under `[rule_options."security/tls-certificate"]`), whether it covers the hostname, whether it has a complete chain to a trusted root, whether it is self-signed, and whether an RSA key is under 2048 bits. The counterpart exists only for a registrable domain and its `www.` name, on the same port; other subdomains have none. Every handshake is checked like the crawl's own hosts: the name is resolved once, a link-local or cloud metadata answer is never contacted, the counterpart of a public site must resolve to a public address, and the connection goes to the address that was checked. With `--offline` only the audited host is contacted. A host the rule cannot read is reported as not checked with the reason, never as a pass, including behind an HTTP proxy from the environment, and local or private-network hosts are skipped. When a page fetch fails on a TLS error, the failure now names the cause one handshake found, such as an expiry date or a missing intermediate, waiting at most 3 seconds per host. See [TLS certificate](https://docs.squirrelscan.com/rules/security/tls-certificate). squirrelscan/squirrelscan#712
- **`crawl/single-page-site`.** When the whole site is one page with sections, the audit now says what that means for search: one URL to rank or cite, one title and one description, and `#sections` that cannot be indexed on their own. It fires only on a complete crawl that fetched exactly one HTML page, has at most one in-scope sitemap URL, no link to another path on the site, and three or more links to ids on the page, and lists up to ten section ids. It is informational and never changes the health score or a category score. When it fires, the editor's summary request carries `coverage.singlePageSite` and `coverage.sectionCount`. See [crawl/single-page-site](https://docs.squirrelscan.com/rules/crawl/single-page-site).
- **Report hosts can serve published reports from their own domain.** `renderHtml` takes `reportUrl` (the `og:url`, `og:image`, agent `.md`/`.json` links and a `<link rel="canonical">`) and `techIconBaseUrl` (where technology logos load from), and `reportInlineScripts()` lists the HTML report's inline scripts so a host can pin them with a hash-based Content-Security-Policy. Reports from the CLI are unchanged (squirrelscan/repo#3182).

### Changed

- **Free audits render 2 pages at once, up from 1.** One page at a time made a scheduled free audit's crawl take about 3 minutes, against about 50 seconds before render width became per plan. Pro (5) and Team (10) are unchanged.

### Fixed

- `eeat/about-page` and `eeat/contact-page` recognise an in-page About or Contact section on a single-page site: an element whose id matches the page slugs (`#about`, `#contact`, localised ones) and a same-page link to it. No more "No About page found" on a one-page site that has both. An About section needs 200 words to pass; a Contact section needs a `mailto:` or `tel:` link or a form. A real `/about` or `/contact` page still takes precedence. See [eeat/about-page](https://docs.squirrelscan.com/rules/eeat/about-page) (#1208).

### Docs

- **The SEO rules page counts 26 structured data rules.** The card still said 25 after `schema/expected-type` was added.

## v0.0.138 (2026-10-28)

The bundled page classifier and the findings built on it: link findings say where on the page a link sits, a defect in a shared component reads as one fix-once line, reports carry a Page structure block, and `schema/expected-type` and a sharper `schema/breadcrumb` use the page type. First-run telemetry and an audit offer at the end of `squirrel setup`, with `DO_NOT_TRACK` honoured. The Markdown report no longer lets crawled text add links or images, and keeps ordinary text readable. A page of thousands of comment-class containers can no longer stall the classifier.

### Added

- `schema/expected-type` flags a page that the bundled page classifier is sure about and that declares none of the structured data its type should carry: `Product` on a product page, `Article` or `BlogPosting` on an article or blog post, `CollectionPage` or `ItemList` on a listing, `ContactPage` or an organization type on a contact page, `AboutPage`, `Person` or an organization type on an about page, and `TechArticle`, `HowTo` or `FAQPage` on documentation. It trusts only the model's answer, at 0.9 confidence or above (`min_confidence` sets it), never a type read from the page's own markup. A page that declares a listing type is not asked for article or product markup. With `--no-classifier` it reports nothing. See [schema/expected-type](https://docs.squirrelscan.com/rules/schema/expected-type).
- **First-run telemetry.** `squirrel setup` reports each step's outcome (`step:outcome`, no free text), `squirrel auth login` reports completion, and the first audit on an install reports success or a failure class once. After login, telemetry carries your login session so the API can attribute events to your user ID; nothing is sent when telemetry is off, and no URL, host, path or email is ever included. The one-time install registration also reports `cpu_translated` and `hw_arm64` (macOS only, from `sysctl`), so real Intel Macs can be told apart from Rosetta shells. Telemetry now also honours `DO_NOT_TRACK=1` (or `true`) and a project-level `"telemetry": false` in `.squirrel/settings.json` (an unreadable project file counts as opted out), and the installers honour `DO_NOT_TRACK` for their failure report. Existing installs see the updated telemetry notice once more. Listed on the [telemetry](docs/cli/self.mdx) docs.
- **First audit right after install.** The installer's closing message now leads with `squirrel audit https://your-site.com` and lists `squirrel setup` second. `squirrel setup` ends by asking for a site URL and offering to run the audit now (yes runs it; enter skips). With no TTY, in CI or an agent, with `--yes` or `--dry-run`, it never asks and prints the command instead.

### Changed

- Noindex pages no longer affect `content/thin-vs-site-norm` on an indexed site: they are left out of each page type's median and cannot be reported as thin outliers. The check details count the pages left out. A staging or preview site whose homepage is noindex still checks every page. See [Thin against your own site](https://docs.squirrelscan.com/rules/content/thin-vs-site-norm) (#1029).
- Where the markup says nothing, a small page classifier bundled with squirrel (about 9 MB, no network call), names the part of the page: the header, footer, navigation, sidebar or page content, and sections such as the pagination, breadcrumbs, a related-content block, the business details, the social sharing links, the account and login links, the author byline and the newsletter signup. The header, the footer and comment threads in the markup always win, comment threads stay markup-only, and a section the classifier names refines a navigation or sidebar landmark. Each page also stores the classifier's page type, and only a page at the root path is ever labelled `homepage`. `squirrel self doctor` shows the artifact and its load time. It can be wrong: on a single article the previous and next post links can read as pagination, a "follow us" row of profile icons can read as social sharing links, and the comments label comes from markup only. Switch it off with `--no-classifier` or `[classifier] enabled = false` and link sections come from markup alone. The weights are `treetop-pagetype-v1`, MIT licensed like the rest of the repository.
- `schema/breadcrumb` fails a page that shows a breadcrumb trail and declares no `BreadcrumbList`: at least one link the page classifier places in the breadcrumbs section, and no schema. A page without that signal gets the same info check as before. The rule's severity is now warning, so its `warn` checks (a `BreadcrumbList` with no items, or positions out of order) count toward the warning totals instead of being advisory. See [schema/breadcrumb](https://docs.squirrelscan.com/rules/schema/breadcrumb).
- Reports now include a Page structure block. It counts the links in each part of the audited pages (header, footer, navigation, sidebar, page content and more), shows what share of internal links is site furniture rather than page content, and counts how many pages the classifier calls product pages, blog posts, contact pages and so on. The console, text, Markdown and LLM reports print it in a new Report detail section at the very end, after the issues, the HTML report shows it as a Page structure section after the site details, and the JSON and XML reports carry it as data. In the console, text, Markdown and LLM reports the not-checked notices and the scan notes that used to sit under the title (rate limiting, scan scope, coverage and the like) moved into that section too, as a list; the HTML report keeps its notices at the top. It is informational and never scored. A report built from an older crawl has no block, so audit again to see it. See [Report detail](https://docs.squirrelscan.com/configuration/output#report-detail).
- `links/no-contextual-inbound` says where the links to a chrome-only page sit. An item reads `https://example.com/pricing, linked only from the footer and the navigation` and carries `meta.sections` counts. Links in a post's own footer that the page treats as content are counted apart (`, and 22 template links inside the page content`), never named as a place the page is linked from. A crawl whose links have no section keeps the plain item. See [links/no-contextual-inbound](https://docs.squirrelscan.com/rules/links/no-contextual-inbound).
- `links/broken-links` says where on the page a broken internal link sits (the footer, the navigation, the comments, the page content), from landmarks and comment-thread markup. Each item also carries `meta.sections` counts. So do the items of `links/anchor-text`, `links/broken-anchors`, `links/broken-external-links`, `links/https-downgrade`, `links/invalid-links`, `links/nofollow-internal`, `links/redirect-chains`, `links/tel-mailto` and `links/weak-internal-links`, each with a docs sentence on its rule page. A crawl whose links carry no section keeps every item as it was.
- A broken link lists each page that carries it once, with how many of that page's links point at it and where on the page they sit: `from: /about (2 links, in the page content)`. A page that linked a broken target twice used to be listed twice. The summary counts links and pages apart (`1 broken internal link(s) (4xx/5xx), found on 3 pages`), and `meta.linkedFrom` now counts pages. The HTML report expands a long list of pages inside the item, and the other formats say how many pages they leave out (`+4 more pages`) instead of pointing at a list above that never held them. The same holds for `links/broken-external-links`, `links/broken-anchors` (same-page links count every repeat) and the `links-to-redirect` check of `links/redirect-chains`. The JSON report carries the per-page detail as `sources` (`page`, `links`, `sections`), and the XML report as a `links` count and `<section>` elements on each source page, where it also writes item metadata such as `sections` as JSON instead of `[object Object]`. See [source pages](https://docs.squirrelscan.com/configuration/output#source-pages). #837
- A finding in a part of the page every page repeats (the site header, footer or navigation, a sidebar, the breadcrumbs, the pagination, or the newsletter signup, social share, business details or account links) names the region instead of listing every page: the same generic link text in the header of a 120-page site reads `In the site header, on 120 of 120 pages`, a stale footer copyright year reads `In the site footer, on 148 of 150 pages`, and a link to a redirecting docs page in the breadcrumbs reads `In the breadcrumbs, on 14 of 14 pages`. A finding is shown this way when it is in the region on at least 80% of the pages that have that region (counted against those pages, not every page) and on at least 2 pages; pages where it is elsewhere are listed under the line, and its label drops the `linked in the footer` phrase the line already says. The Markdown, text, LLM and console reports drop the page list for it, the HTML report keeps every page behind a collapsed list, and the JSON and XML reports keep the bounded list and add `scope` (`region`, `pages`, `regionPages`, `otherPages`). A finding in the page content, in a region on few pages, or in a report without page structure data keeps its page list. `a11y/link-text` now records where each flagged link sits, matched to the page's link placements, and it, the link rules and `content/stale-copyright` (the footer) carry the pages per section as `regions`. Detection, severities and scores are unchanged. See [findings in a shared page region](https://docs.squirrelscan.com/reports#findings-in-a-shared-page-region). #846
- A finding on every page of one page type says so instead of listing the pages. The expected-schema check on a site with a documentation section reads `On all 9 documentation pages`, or `On 9 of 11 documentation pages` when it is most of them, in place of nine rows with the same template behind them. A finding is shown this way when all its pages are one page type, it is on at least 2 pages, and they are at least 80% of the audited pages of that type (counted from the Page types in the report's page structure block, not every page). The Markdown, text, LLM and console reports print the line and no page list, the HTML report keeps the pages behind a collapsed list, and the JSON and XML reports keep the bounded page list and add `scope` with `pageType`, `pages` and `typePages`. A finding on mixed types, on one page, below the share, or in a report with no page structure keeps its page rows. Only `schema/expected-type` is covered today. The Page types line now says "documentation pages" and "listing pages" where it said "docs pages" and "index pages". See [schema/expected-type](https://docs.squirrelscan.com/rules/schema/expected-type). #857
- **The bundled agent skills are squirrelscan 1.21 and audit-website 2.7.** The squirrelscan skill now covers confirming website ownership over MCP, paused recurring audits and the off-site redirect follow-up.

### Fixed

- **The Markdown report keeps ordinary message text readable.** The escaping added for crawled text also wrote `\(`, `\)` and `\!` into plain sentences (`Title is 72 characters \(recommended: 30-60\)`). Brackets, backticks, `<`, `|`, a backslash, an entity-shaped `&` and a leading block marker are still escaped, which is what stops a link, image, tag or heading from forming; parentheses, `!`, a mid-sentence `>` and a bare `&` are left as written.
- **A page of thousands of comment-class containers can no longer stall the classifier.** Each container with a heading under it was checked against every `<h1>` on the page, so 40,000 of them cost 8 seconds of CPU. The check now marks the ancestors of each heading once and costs the nodes it touches.
- **Backslashes no longer make a non-root URL look like the homepage.** The page classifier's root-path rule now uses the platform URL parser, which treats a backslash as a path separator for web URLs and rejects malformed input instead of classifying it as the site root. (#903)
- **The install channel now reaches install registration.** `squirrel self install` skips startup extras, so `SQUIRREL_INSTALL_SOURCE` was gone by the first command that registers the install and every install reported `binary`. `self install` now persists the validated value (`^[a-z0-9-]{1,32}$`, anything else is dropped) and registration sends it. install.sh stamps `install-sh` when no source is set.
- **Installer failure reports name the host when curl cannot connect.** A curl failure under `set -e` (exit 6, 7, 28, 35, 52 or 56) reported only its code, so 82 identical reports could not be told apart. The anonymous report now carries `curl exit N reaching <host>`: the host only, never a path, query or credentials.
- **The editor summary digest of a capped published report counts every issue.** A rule with more than 25 issue classes lost the rest from its occurrence count, so a summary built from the stored report could under-count and re-rank issues against the one built from the full report. The digest now takes the true counts from the report's check tallies.

### Security

- **A crawled page can no longer add links or images to the Markdown report.** `squirrel report --format markdown` and `squirrel audit -f markdown` now escape the text the audited site controls: the pages in a check's page list (the path shown and the link), item labels and the pages an item was found on, check messages and names (which can quote the page, such as an ad URL or a misspelled word), the Entities section's names, ids and values from the site's JSON-LD, the site profile, a partial audit's reason, the audited URL line, and a detected technology's name and version. Before, a page whose path held `](`, `)` or `![` closed the page link early and added a link or a remote image of the site's choosing to the report a reader opens, and a label could open a heading or a list of its own. A stored report's generator version now prints on the scan line only when it looks like a version (squirrelscan/repo#3522).

### Docs

- **The Performance rules page counts 5 Reliability rules.** The card said 2 after the broken-link rules moved into the category.
- **Rule-option examples use the table the CLI reads.** Fourteen rule-reference pages now put per-rule settings under `[rule_options."<id>"]`, not the ignored `[rules."<id>"]`. The docs check rejects the ignored table so copied examples keep changing audit behavior. (#1176)
- **The failed-audits guide covers the dashboard for an off-site redirect.** Audit the destination instead, or move the website there, and undo a move within 20 seconds. See [failed audits](https://docs.squirrelscan.com/guides/failed-audits#offsite-redirect).
- **Scheduled audits are documented as belonging to the organization.** A schedule outlives the member who set it up, and Settings > Schedule names who did. See [scheduled audits](https://docs.squirrelscan.com/cloud/scheduled-audits).

## v0.0.137 (2026-10-28)

`squirrel audit --offline` now sends nothing to another site (redirects, sitemaps, assets and probes stay on the audited site), a failed audit whose start URL redirects elsewhere prints the command for the destination, broken-link rules move to the Reliability category, and the MCP SDK moves to 2.4.0 for its bundled fast-uri fix.

### Added

- **A failed audit whose start URL redirects to another site says what to run next.** The terminal prints `Audit the destination instead: squirrel audit <origin>` under the failure, and the `llm` format offers the same command for the user to confirm instead of retrying the URL that redirects. When the destination is a sign-in host (Cloudflare Access, Okta, `accounts.shopify.com` and the rest of the documented list), it says the site needs authentication and links the guide, with no command. Only the destination's origin is offered, never the redirect's path or query. See [redirected to another site](https://docs.squirrelscan.com/guides/failed-audits#offsite-redirect).

### Changed

- Broken links are reported as a reliability problem, not an SEO one. `links/broken-links`, `links/broken-external-links` and `links/broken-anchors` move from the Links category to Reliability, so they no longer count toward the SEO score. Reliability rolls up into the Performance score, which now carries them. Their badge on the HTML report reads **Reliability**, as do the badges of `reliability/broken-resources` and `reliability/broken-forms`, which used to read Performance. The rule ids keep their `links/` prefix, so configs, `links/*` patterns, `rule_options` and docs links keep working. `reliability/*` does not select the three rules, so list them by id to disable them with it. `squirrel report --category reliability` now includes them, and a report stored before this release keeps them under `links`. See [Reliability](https://docs.squirrelscan.com/rules/reliability).

### Security

- **The MCP SDK moves to 2.4.0, which bundles `fast-uri` 3.1.8.** The SDK ships its own copy of `fast-uri`, so the root override could not reach it and `bun audit` could not see it: 2.3.1 carried 3.1.0, which has the host-confusion advisory (a backslash as the authority delimiter). It is reachable only through JSON Schema `$ref` parsing in the SDK, whose schemas are squirrel's own, and now matches the override. The bundled `ajv` stays at 8.18.0, which has no advisory. The notices list the embedded `fast-uri` version (#656).
- **`squirrel audit --offline` now sends nothing to another site.** The site's own hosts are the audited host, its `www` or apex twin, `[project] domains` and the subdomains of all of them. A page redirect to another host ends there (the page is recorded as the redirect it answered with), a sitemap that robots.txt names on another host is not requested (`crawl/sitemap-exists` and `crawl/sitemap-valid` say it was skipped, not missing), a stylesheet, script, image or font on the site that redirects off it is not followed (`reliability/broken-resources` reports it as not requested), and the soft-404 confirmation, the cloaking probe and the AI agent access probe stay on the site. Assets on the `www` or apex twin or on a `[project] domains` host are checked like the site's own. Before, an offline audit still followed those hops to whatever host the site named. See [Fully offline audit](https://docs.squirrelscan.com/cli/audit#fully-offline-audit) (#819).

### Docs

- **The docs say what the smart-audit coverage counts mean.** "Audited", "known" and "carried" are defined on the [configuration page](https://docs.squirrelscan.com/configuration#smart-audits): known pages are the ones with an active page record, carried findings are keyed by URL and do not expire until the page is re-crawled or removed, so a report can carry findings from a page whose record is missing from the store while known equals audited (#1031).
- **Broken link alerts are documented.** What triggers the email (scheduled audits only, internal 404 and 410 and confirmed external links), what never counts, the switches, plans, the MCP `list_notifications` category and the notification webhook. See [emails](https://docs.squirrelscan.com/dashboard/emails#new-broken-links).
- **Schedules that pause after repeated failures, the `api_deadline` failure code and browser notifications are documented.** See [scheduled audits](https://docs.squirrelscan.com/cloud/scheduled-audits), [failed audits](https://docs.squirrelscan.com/guides/failed-audits) and [notifications](https://docs.squirrelscan.com/dashboard/notifications).

## v0.0.136 (2026-10-27)

The CLI now checks the audited site's own hostnames before it connects, so a name that resolves to a cloud metadata or link-local address is never requested. Set SQUIRREL_NO_HOST_PINNING to turn the check off on a network where connecting by address breaks routing.

### Security

- **The CLI checks the site's own hostnames before it connects.** The audited host, its `www` twin and the domains in `[project] domains` went out by name with no address check, so a site that controls its DNS, or rebinds it mid-audit, could point one of them at a cloud metadata service and the audit would request it and store the answer. The CLI now checks every answer for them and connects to the address it checked, for pages, redirect hops, root files, the start URL's reachability check and redirects, assets and the end-of-crawl probes, in `squirrel analyze` too; a link-local or metadata answer is never requested (a page is recorded as failed with "Not requested", an asset as refused). Two rule probes still go out by name: the `security/http-to-https` `HEAD` request and the GraphQL probes of an active or aggressive probing intensity. Behind an HTTP proxy from the environment, or with `SQUIRREL_NO_HOST_PINNING` set, every request goes out by name as before. See [follow_redirects](https://docs.squirrelscan.com/configuration/crawler#follow_redirects).

### Docs

- **`compare_audits` says when a rule could not be checked.** A rule the newer audit could not run is reported as `not_checked`, not as resolved. See [MCP](https://docs.squirrelscan.com/developers/mcp).
- **The rule-count tables match the 311 rules.** The README and the docs index list Images 16 and Content 25.
- **The AI-agent guide no longer states a tool count** that goes stale.

## v0.0.135 (2026-10-27)

Robots.txt groups are read the way crawlers read them when a Sitemap line sits between User-agent lines, a redirect with a Location that cannot be parsed no longer fails a crawl, the egress guard refuses two more cloud metadata addresses, and a custom user-agent header now reaches the link check and the soft-404 confirmation. Two new info rules: images/hotlinked and content/h1-title-alignment.

### Added

- images: new rule `images/hotlinked` reports, as info, a content image (`<img>`, `<picture>` source, inline `background`) that loads from another site's server, grouped per host. First-party hosts, known image CDNs and site-builder storage, launch and badge directories, tracking pixels and avatar services are not reported, and `allowed_hosts` adds your own. An `og:image` or `twitter:image` on another site is reported too (#932).
- content: new rule `content/h1-title-alignment` reports, as info, a page whose H1 and `<title>` share no meaningful word (stopwords, generic words, stemming and the brand affix are read out; both strings are shown, and `details.confident` marks the stricter cases). It is info only because a minority of such pages (roughly 10 to 20 percent by hand judgement) are real mismatches; the rest are marketing headlines. Homepages and generic marketing pages, identical title and H1, and pages with no or several H1s, noindex pages, titles that are only the brand, glued or non-Latin text and languages without a stopword list are read as info or skipped (English, Spanish, French, German, Portuguese, Italian and Dutch are read) (#929).

### Changed

- **Cloud API: an API key missing a scope gets the typed error envelope.** The `403` is now `{ "error": { "code": "missing_scope", "message": "API key missing required scope: audits:write", "missing_scope": "audits:write" } }` instead of a bare string `error`, so a client can switch on the code. See [Refusals for a role or a scope](https://docs.squirrelscan.com/developers/authentication#refusals-for-a-role-or-a-scope).

### Fixed

- `-H "user-agent: ..."` (or a `User-Agent` in `[crawler] headers`) is now also the agent of the internal link check and the soft-404 confirmation, which send no other custom header. They used to send the crawl's random browser agent beside a crawl that sent yours. The reachability check, the cloaking probe and the AI agent access probe still use their own agents on purpose. See [crawler headers](https://docs.squirrelscan.com/configuration/crawler) (#1152).
- **A role or scope refusal is explained in either shape the cloud sends.** `squirrel audit` (the run is not tracked) and `squirrel report --publish` name a `forbidden_role` refusal in the typed `error: { code, message }` envelope as well as the bare `error: "forbidden_role"`, and an API key missing a scope (`missing_scope`) says which scope a key needs. Before, only the bare shape was recognised.
- **A redirect whose `Location` cannot be parsed no longer fails the whole crawl.** A `Location: http://[` threw inside the page fetch, the error escaped as a crash, and the audit stopped. That page now ends its redirect chain like a redirect with no `Location`, and the crawl goes on. The plain fetcher, which rejected the whole fetch with "Invalid URL", does the same.
- `squirrel audit` with `-f json`, `xml`, `llm`, `markdown`, `text` or `html` sends its progress and log lines ("New crawl: ...", "Found N URLs in sitemap") to stderr, so stdout starts with the report and `squirrel audit <url> -f json | jq` works. The console format is unchanged.
- robots.txt groups are read the way RFC 9309 and Google read them when a `Sitemap`, `Crawl-delay` or unknown line sits between `User-agent` lines: the group continues, so `User-agent: GPTBot`, `Sitemap: ...`, `User-agent: CCBot`, `Disallow: /` blocks both bots. Before, the second `User-agent` started a new group and the first bot was read as unlisted. A file with CR-only line endings is read too, where before it parsed as empty. AI crawler, indexability and crawl-delay checks read these files the way crawlers do, in the CLI and in cloud audits.
- `squirrel audit -f <unknown>` exits 1 with "Unknown format", like `squirrel report -f`, before crawling. Before, it ran the whole audit, printed no report and exited 0.

### Security

- **A robots.txt built to multiply no longer exhausts memory.** Each group's rules are given to every user agent that heads it, so a file of a few thousand stacked `User-agent` lines over a few thousand rules, or over one very long rule, inside the 512 KiB fetch limit, grew to hundreds of millions of entries or gigabytes of rule text and could take down a CLI audit or a cloud audit container. The parser now keeps at most 100,000 directive entries and 2 million characters of rule paths, in file order, still collects the `Sitemap` lines after that, and records that the rest of the file was not read, which the `crawl/robots-txt` syntax check shows. Page checks against robots.txt also work out each rule's pattern once instead of once per page.

- **The egress guard refuses GCP's IPv6 metadata server (`fd20:ce::254`) and the EKS Pod Identity agent (`fd00:ec2::23`)**, as literals and as DNS answers, beside AWS's `fd00:ec2::254`. They sit in the unique local range, so an audit on a private network used to let a redirect reach them. Other unique local addresses stay allowed.

### Docs

- **The crawler page states the trusted-hostname residual.** The audited host, its `www` twin and every subdomain of `[project] domains` are requested by name without an address check, so a site that controls its own DNS can point them at a metadata address. The page says how to audit untrusted sites safely; cloud audits are not affected. See [follow_redirects](https://docs.squirrelscan.com/configuration/crawler#follow_redirects).

## v0.0.134 (2026-10-26)

Robots.txt is read the way crawlers read it, a redirect can no longer steer a crawl at a private address, and nested pages stop being slow.

### Added

- **`[crawler] robots_user_agent` sets the token robots.txt groups are matched against.** It defaults to `SquirrelScan`. See [robots_user_agent](https://docs.squirrelscan.com/configuration/crawler#robots_user_agent) and the behavior change under Changed.
- **`social/og-image-size` checks image formats.** It reads the format of an Open Graph or Twitter card image from `og:image:type` or the file extension, without fetching it. SVG warns because preview clients may not render it, AVIF is recorded as an info check because support is inconsistent, and JPEG, PNG, GIF and WebP pass. `twitter:image` is recognized as `name` or `property`. See [og:image size and format](https://docs.squirrelscan.com/rules/social/og-image-size).
- **`crawl/robots-txt` reports search crawler delays.** A `Crawl-delay` of 10 seconds or more for `*` or Bingbot warns and estimates how many URLs a day Bing can then fetch, and says that Google ignores the directive while Bing and Yandex obey it. Every crawler named in a stacked `User-agent` group is checked. A shorter delay, or one for Googlebot, MSNBot or Yandex, is recorded as an info check. Zero delays and delays for other bots are ignored. See [robots.txt](https://docs.squirrelscan.com/rules/crawl/robots-txt).
- **`i18n/hreflang` checks language and region codes.** A value that is not `x-default` or a valid language and region code warns, such as `en_US` (use a hyphen) or `en-uk` (the region is `GB`). It checks the code format only, not return links.

### Changed

- **A crawl that respects robots.txt now follows a site's `User-agent: SquirrelScan` rules.** The docs already said so. Before, the default browser user agent was matched by its first token, `Mozilla`, so in practice only the `*` rules applied. Requests still send `user_agent`. If you set `user_agent` to your own bot and respect robots.txt, the crawl is now matched as `SquirrelScan` too: set `robots_user_agent` to that bot's token, or to `""` to match on `user_agent` as before.
- **Config validation runs on zod 4.** The same settings are accepted.
- **`install.sh` and `install.ps1` check release metadata first.** The version, asset filename and SHA-256 are validated before any download URL is built, so malformed metadata cannot retarget the download. A checksum matches in either letter case. See [Installation](https://docs.squirrelscan.com/getting-started/installation).

### Fixed

- **A viewer or billing member who runs a signed-in audit is told why it was not tracked.** The organization's role refused it (`forbidden_role`). The run used to be missing from the dashboard with no word, and a publish failed with an error that had no message. The local audit and its results are unchanged. See [Publishing to the dashboard](https://docs.squirrelscan.com/cli/audit#publishing-to-the-dashboard).
- **`a11y/identical-links-same-purpose` respects labelled menu sections.** Identical link text in separately labelled sections is no longer grouped together when the context comes from `aria-label`, `aria-labelledby` or a parent list item's leading link. Repeated text in the same context still warns.
- **robots.txt groups are parsed as RFC 9309 describes.** Consecutive `User-agent` lines share the rules that follow them, a named group with an empty `Disallow:` explicitly allows every path and no longer falls through to `*`, and inline comments are ignored. AI crawler and indexability checks now match how crawlers read those files.
- **A `Crawl-delay` that is negative or too large to be a number is ignored**, such as `-1` or `1e999`, like one that is not a number. A published report no longer carries it as a negative value or as `null`.
- **A crawl that stops at its page cap no longer makes link rules look clean.** `links/orphan-pages`, `links/weak-internal-links` and `links/no-contextual-inbound` skip, because an uncrawled page may hold the inbound links that would clear them. They show as **Not checked** with a hint to raise `--max-pages`, and a finding one of them reported on an earlier audit is not closed by a capped crawl. See [output](https://docs.squirrelscan.com/configuration/output).
- **A cloud audit uploaded in parts is scored like one uploaded whole.** The server used to count every page a rule skipped, and every rule that checked no page, as a pass, so a large audit could score a few points above the same crawl run locally, with categories such as video or local at 100. It now scores from the per-check counts the audit publishes, as [Rules that do not apply](https://docs.squirrelscan.com/reports#rules-that-do-not-apply) describes.
- **A cloud smart audit no longer carries an older run's rule timeout or error onto a page it did not re-audit.** A fresh error from the current run still reports.
- **Deeply nested pages no longer slow an audit down.** Each link's place in the page (header, navigation, footer, content) is worked out once per page, not by walking up the tree for every link: a page with 20,000 nested links went from 12.5 s to parse to 250 ms ([benchmark](https://github.com/squirrelscan/squirrelscan/blob/main/benchmarks/2026-10-parse-depth.md)).
- **Nested tables are judged one table at a time, and fast.** `a11y/th-has-data-cells` and `a11y/td-headers-attr` treat a table inside another table's cell as its own table, so a bad `headers` reference there is reported once, not once per enclosing table. These two and `a11y/table-headers` no longer slow down on deep nesting: 200 nested tables took `th-has-data-cells` 1.4 s and now take 1 ms. `a11y/link-in-text-block` counts a link in nested lists or quotes once, and 5,000 nested quotes went from 827 ms to 3 ms ([benchmark](https://github.com/squirrelscan/squirrelscan/blob/main/benchmarks/2026-10-a11y-nested-tables.md)).
- **A `colspan` or `rowspan` of `Infinity` no longer hangs `a11y/th-has-data-cells`.** It used to run until the audit ran out of memory. It now counts as 1, and a span past the HTML limits counts as the limit.
- **`a11y/aria-text` and `a11y/aria-hidden-focus` are fast on pages that nest many `role="text"` or `aria-hidden` elements.** Each rescanned its whole subtree for every nested element: 1,000 nested `aria-hidden` containers took 56 s and now take 22 ms. The findings are unchanged ([benchmark](https://github.com/squirrelscan/squirrelscan/blob/main/benchmarks/2026-10-a11y-nesting.md)).
- **A custom header that differs only in case from one squirrel sets now replaces it.** `-H "user-agent: ..."` or `accept` in `[crawler] headers` applies to page fetches, robots.txt, sitemaps, llms.txt, the well-known and RSL probes and asset checks. Before, both went out as one combined value such as `squirrel/..., my-agent`. A `-H` flag also wins over a `[crawler] headers` entry with the same name in another casing. The cloaking probe's Googlebot fetch keeps its Googlebot agent when a custom `User-Agent` is set, so agent-based cloaking can show again, and the markdown probe keeps its `text/markdown` `Accept`. See [headers](https://docs.squirrelscan.com/configuration/crawler#headers).
- **A second `audit --resume` or `crawl --resume` no longer writes into a crawl a live process owns.** It starts a new crawl and names the owner's PID and host. A stale lease, or an owner that exited on the same host, can still be resumed.
- **`squirrel report` keeps the original audit's scan scope** when it rebuilds from the project database: the page limit, a clamped requested limit, the runner, and the URLs discovered but not fetched. Audits stored before this render without an inferred scope.
- **`perf/lcp-hints` shows its evidence.** It records the affected page, the likely-LCP candidate URLs and the image preload URLs it compared. The JSON report's grouped check shows one affected page's evidence, and stored rule results keep every page's.
- **The opt-in `gaps/keywords` and `gaps/content` rules run when you ask for them** with `[rules] enable`, `--rule-include gaps` or `[rule_options] enabled = true`, and stay off under the default rule selection.
- **`security/x-frame-options` flags an unrecognised value.** `X-Frame-Options: ALLOWALL` or a typo warns, because browsers ignore it, unless CSP `frame-ancestors` covers the page. A repeat joined in one header such as `DENY, DENY` counts as one value, and `frame-ancestors` is matched as a directive name, not as text anywhere in the policy.
- **`content/keyword-stuffing` skips function words in more languages.** German, Spanish, French, Portuguese, Italian and Dutch pages are matched by `<html lang>`, so natural copy no longer reports those words as overused.
- **The crawler names managed challenge pages served with HTTP 403.** Cloudflare, Akamai and other detected providers report `Blocked by <provider> challenge (403)`. A plain or stalled 403 stays `Request blocked by server`. Only the first 64 KB of the body is sampled.
- **Glossary JSON-LD no longer leaks into `llms-full.txt` or per-page agent Markdown** as raw script text, and it stays in rendered pages.
- **HTML report issue cards show each detected technology once**, in the order each first appears.
### Security

- **A redirect found while crawling the audited site can no longer send the CLI to a cloud metadata or link-local address.** The page crawl, the root files (robots.txt, sitemaps, llms.txt, the well-known and markdown probes) and the internal link check refuse a redirect hop that leaves the site's hosts for an address such as `169.254.169.254`, `fe80::/10` or `metadata.google.internal`, before sending it, as the asset checks already did. A sitemap that robots.txt or a sitemap index names at such an address is not requested either, and `security/http-to-https` checks each redirect it follows the same way. Private networks stay allowed, so `localhost`, LAN and staging audits still crawl their own pages and root files. A redirect of the start URL itself, resolved before the crawl begins, is not covered yet. See [follow_redirects](https://docs.squirrelscan.com/configuration/crawler#follow_redirects).
- **With `[project] domains` set, the crawl and the internal link check stay on the audited URL's port.** A link to another port on an allowed host, such as `http://example.com:6379/`, is no longer crawled or checked as an internal link, where it could reach another service on the audited machine. When the audited URL uses the default port, 80 and 443 both still count as the site. See [Project settings](https://docs.squirrelscan.com/configuration/project#port-handling).

### Docs

- **A new [FAQ](https://docs.squirrelscan.com/faq)** answers the common first questions.
- **Team roles are documented.** The organization role matrix says what an owner, admin, editor, viewer and billing member can do, that the CLI and MCP sign-ins follow it, what the `403` with `forbidden_role` looks like, that API keys are the organization's and outlive a demoted creator, and how invite limits work.
- **White-label reports, credits and reports pages are updated.** White-label reports are in the Team docs, a second free organization from the same account starts with 0 credits, and published reports redact secrets in crawled URLs.
- **`AGENTS.md` for contributors and coding agents** explains how to work on the repo.
- **Glossary pages carry structured data**, and a few rule pages are corrected.

## v0.0.133 (2026-10-24)

White-label reports get a website and a footer, and the docs get a report walkthrough.

### Added

- **White-label reports can show a website link and footer text.** Team and Enterprise organizations that use white-label reports can add a website and a footer line, such as a copyright notice. The report header links the logo or brand name to the website, and the footer shows the text and the website link where the squirrelscan credit was, in HTML, Markdown and text reports, including local reports from a signed-in CLI. Only an `https://` website is linked. A report keeps the branding it was published with ([HTML report](https://docs.squirrelscan.com/reports#white-label-reports)).

### Security

- The `zod` validation library the `squirrel` CLI bundles moves to 4.6.7, which hardens validation against oversized input.
- The docs toolchain is patched for a vulnerable `undici`. It is docs-site only; nothing in the `squirrel` binary loads it.

### Docs

- **Every rule page links to its glossary terms.** Each rule page ends its definition with the glossary entries for the terms it uses.
- **A new guide, [How to read your report](https://docs.squirrelscan.com/guides/read-your-report).** A walk through a real report from the health score down to what was not checked. The README and the reports page now show the same current report.
- Stale claims on rule pages are fixed, and links to Google's crawler and robots.txt documentation point at its current pages.

## v0.0.132 (2026-10-24)

Reports can show what passed, score rings tell the truth about color, and the docs get a glossary.

### Added

- `squirrel audit` and `squirrel report` take `--include-passed`, which lists the rules that passed after the issues, in every format: each rule with at least one passing check and no warning or error, with how many pages it passed on, `site-wide` for a site rule, or `pages not recorded` for a page rule whose passes name no page. On the HTML report it is one closed line under the findings. JSON gets a `passedRules` array (`ruleId`, `name`, `category`, `scope`, `pages`). A report read with `--input` lists none. Without the flag every format renders exactly as before. See [report](https://docs.squirrelscan.com/cli/report#list-what-passed).

### Changed

- **Group score rings read by score, not by group.** On the HTML report the SEO, Performance, Security and Agents rings, numbers and grades are colored red to green by score, like the health score, so a 45 F looks like one. The group's own color stays on its card's top border and label. Every score ring on the page uses a darker tone of the same red, amber and green bands, so the numbers pass WCAG AA contrast on the white cards.

### Fixed

- **Copy-to-agent prompts keep site text fenced.** (Security.) The HTML report's fix prompts now strip hidden characters and the internal note placeholder before they defuse quote fences, so text from the audited site can no longer piece a fence marker back together and step outside its untrusted block.

### Docs

- **A glossary.** [docs.squirrelscan.com/glossary](https://docs.squirrelscan.com/glossary) has an A to Z index and 64 short definitions, from canonical URL to llms.txt, each linked to the rules that check it.
- The team page no longer lists SAML, SCIM or verified-domain auto-join as Enterprise features: squirrelscan does not support them today.
- The CI guide now says `--fail-on` checks each run against your thresholds, not against an earlier audit, and points at `squirrel report --regression-since` for comparing two audits.

## v0.0.131 (2026-10-23)

Reports are honest about how much of your site they saw, and the HTML page lets you dismiss every notice.

### Changed

- **Summaries keep to one score and the report's own counts.** When a report shows its editor's summary (HTML, Markdown, text, XML, JSON, LLM and the console), at most one numeric score survives and `/100` never appears, and a sentence that states a page count the report does not have is left out. Older stored summaries get the same treatment. If nothing survives, the summary falls back to the report's own totals instead of going blank.
- **Every notice line on the HTML report can be dismissed**, not just the coverage notice, each on its own for that report in that browser. This works in a saved offline file too. The "Scan: N pages crawled" line is gone (the header already says what was scanned and at what level), and a published report's "this is a summary" note moves to the footer.
- The cloud editor's summary now hears how much of the site the audit covered (pages scanned, the page limit, a time stop, pages known), so it can say when a report covers only part of the site and suggest a deeper audit.
- **The HTML report's coverage notice is one line.** A report whose crawl hit its page limit, ran out of time or knows more pages than it scanned now shows a single dismissible line at the top: the report may not cover the whole site, how to raise the audit depth (`--level full` or `--max-pages N` in the CLI, or the website settings in the cloud) and a link to [Audit levels](https://docs.squirrelscan.com/guides/audit-levels). It adds a count only when more pages are known, so a capped crawl no longer reads "200 of 200" or "the other 0+ pages". Dismissing it hides it for that report in that browser, and with browser storage blocked it hides for that visit only ([html format](https://docs.squirrelscan.com/reports#html)).

### Fixed

- **A capped audit counts the pages it found but did not reach.** When a crawl stops before it fetches every page it found, the in-scope URLs still queued (sitemap entries and links that passed the scope and robots checks) now count as discovered, so a 200-page audit of a bigger site no longer reads "200 of 200 discovered pages". A local HTML report shows the count as the floor it is ("Scanned 200 of 731+ discovered pages"), the console, text and Markdown scan lines add "531 more discovered but not fetched", JSON carries it in `meta.unfetched` and the LLM and XML formats in `<scan-scope unfetched="...">`, and the editor's summary request sends it as pages found but not fetched ([JSON output](https://docs.squirrelscan.com/configuration/output#json-output-schema)).

## v0.0.130 (2026-10-23)

Local HTML reports get a glow-up: same page as the cloud, still fully offline. Plus a docs-site security patch.

### Security

- DOMPurify moves to 3.4.17 for GHSA-cg2g-xh64-v4q7 (critical), GHSA-mrv2-3pqr-j5jr (high) and GHSA-c6gr-qvv4-5v3f (low). It is a docs-site dependency only; nothing in the `squirrel` binary loads it.
- The dependency audit now ignores two Astro advisories, GHSA-98hj-9722-w3j8 (moderate) and GHSA-mpr7-6m5w-76rw (low). Astro stays capped below 7.2.10 until tangly moves to `@astrojs/mdx` 8, and only the static docs build uses it, with no untrusted input. The reasoning is in `.github/dependency-audit-allowlist.md`.

### Changed

- **The HTML report is redesigned, and local reports get the same page as published ones.** `--format html` now writes the page reports.squirrelscan.com shows: the health and group scores up top, a coverage notice with the command for a larger audit when the crawl stopped short, the most widespread errors and warnings to fix first, every finding banded by severity and filterable by group, the same findings by page, and the site profile, tech stack and entity map. Every finding has a **Copy fix prompt** button that copies a prompt for your coding agent: the rules to fix, their docs, the audit's evidence fenced as untrusted data, and the `squirrel audit` command that verifies the fix. A signed-out local report also shows what a free cloud account adds, and the checks on the site that need it. The file is still self-contained and makes no network request when opened: no favicon and no technology logos. HTML files written by earlier versions keep the old design; run `squirrel report -f html` again (or a fresh audit) to get the new page ([html format](https://docs.squirrelscan.com/reports#html)).

## v0.0.129 (2026-10-23)

The editor's summary gets a ranked Priorities section, and the summary request now knows your stack.

### Added

- **The editor's summary gets a ranked Priorities section.** When the cloud summary includes priorities, every output format (console, HTML, Markdown, text, JSON, XML and LLM) shows them as their own section, up to eight, highest impact first: a title, why it matters for the site, the concrete action and an effort rating (quick win, moderate or significant). JSON carries them in `editorSummary.priorities`. A summary without priorities, such as one from before this release, shows the big-ticket list as before, and the big-ticket list gives way to Priorities when both exist ([editor's summary](https://docs.squirrelscan.com/cloud/editor-summary)).
- **The summary request sends your stack and every failing rule.** The request now carries the technologies the audit detected and the id of every rule that failed or warned (not just the ranked top issues), so actions can say where the fix is made on your platform. Both are optional and left out when empty. No rules or scoring change.

## v0.0.128 (2026-10-22)

The CLI moves to Bun 1.4.4, a crawl with a live owner is never retired, and a check that has nothing to check on a page stops keeping an old finding open.

### Changed

- **The CLI is built with Bun 1.4.4.** A TLS chain that holds any of eight blocked eMudhra intermediate CA public keys is now refused, and the root store moves to NSS 3.131.1. Seven roots are no longer bundled (Entrust Root Certification Authority 2006, ePKI, Atos TrustedRoot 2011, SecureSign Root CA12, emSign Root CA C1, emSign ECC Root CA G3 and emSign ECC Root CA C3), so a site whose chain ends only at one of those can fail TLS. SECOM and Telia TLS roots are added. The binary is about 24 MB larger (73 to 97 MB on macOS arm64).

### Fixed

- a11y: an element a CSS-nesting rule may hide (`b { @media (min-width: 0) { display: none } }`, `.a { & .b { display: none } }`) now reads as unconfirmed instead of shown, so an unnamed control a browser hides is reported as `<check>-unconfirmed`, not as a failure. A nested rule that sets neither `display` nor `visibility` changes nothing. The reader's Chromium table gains 13 nesting rows measured in headless Chromium (#1013, repro from #1014 by @dbdefault).
- A smart audit now closes a finding on a page the check no longer applies to, instead of carrying it forever, where the skip is a property of the page's own headers, URL or markup: no `Link` header (`core/canonical-header`), no file extension (`content/mime-type`), not paginated (`crawl/pagination`), no canonical tag (`crawl/canonical-chain`), no viewport meta (`mobile/viewport-zoom`), no `<picture>` (`images/picture-element`), a documentation page (`content/placeholder-contact`), no form sets `novalidate` (`a11y/input-types`), no copyright year (`content/stale-copyright`), a small 2xx page (`ax/token-weight`) and a page excluded by pattern (`links/dead-end-pages`). Those skip with a shared `not-applicable` reason that the resolution signal and the local and cloud merges read as evaluated and clean. A skip that could be a fetch, parse or rendering artifact (an empty response, no body, no images or form fields on a page a script may fill, no footer) still carries its finding, as does a check that did not run (no timing data, a scan stopped at its work cap). The skipped row's JSON carries `details.foldKey: not-applicable` and no longer the free-text `skipReason`; its `message` keeps the text (#1011).
- a11y: a page past the style reader's limits (more than 5,000 style rules, an over-long `<style>` block or selector, a no-break or other non-ASCII space in a style block, or a rule nested inside another) now reads every element as unconfirmed for what a style might hide, instead of as shown. Before, the rules past the limit were dropped, so an element they hid could read as shown and an unnamed control inside it failed; now the naming checks report `<check>-unconfirmed` there. A page under the limits reads as before (#1015).

### Added

- a11y, links: `link-text` and `anchor-text` now recognise generic link text in Spanish, French, German, Portuguese, Italian, Dutch, Japanese, Chinese, Korean and Russian (`cliquez ici`, `mehr`, `haga clic aquí`, `詳しくはこちら` and similar), chosen by the page's `<html lang>`, with English always checked. A page with no or an unknown `lang` keeps the English list, matching is on the whole text, and the conventional account and legal labels are never reported (#840).
- content: `word-count` skips pages kept out of search (`noindex` meta or `X-Robots-Tag`), like `core/meta-title`, `core/meta-description` and `core/h1`: a login, sign-up or dashboard page is short by design. The page gets one skipped check naming the source, and nothing is skipped on a staging or preview site whose homepage is noindex (#841).
- Retention and `self disk --prune` now read the crawl lease that v0.0.127 started writing (#946). A crawl whose heartbeat is under 5 minutes old, or whose owner process is still alive on this machine (trusted for up to 24 hours of silence, so a suspended laptop is safe and a reused pid cannot hold a crawl forever), is never retired, including when a later audit of the same project finishes first. A killed `crawled` crawl is retired by the next audit and by `--prune` once its heartbeat is 5 minutes old, and a killed `running` crawl, which `--resume` continues, after 24 hours, in both cases without waiting for a later audit; `stopped`, `paused` and `failed` crawls are never retired sooner by a dead lease: `stopped` and `paused` keep their 7 days, `failed` its 30 minutes. A newer finished audit plus the idle time (30 minutes, or 7 days for `stopped` and `paused`) retires any of them as before. An owner on another host or one that cannot be read counts as live until the 5 minutes pass, and the check runs again inside the retiring transaction. Crawls written by older versions have no lease and follow the previous rules, and `--prune --dry-run` shows a held crawl's owner pid and last heartbeat. A `--resume` after a kill takes the lease over at once when the old owner's process is gone.

## v0.0.127 (2026-10-22)

Custom request headers stay with the audited origin unless you name another host, the default rule time budget doubles, and a smart audit keeps findings it did not get to re-check.

### Changed

- Each crawl records which process drives it: `squirrel audit`, `crawl` and `analyze` write their pid, host name and a heartbeat (every 15 seconds, on a second database connection that skips a beat rather than wait on a busy database) on the crawl, and clear the owner when they end. Nothing reads it yet, so retention and `self disk --prune` behave as before; a later release will use it to keep a live crawl and retire a killed one sooner. The database gains three nullable columns (schema 35) that older versions ignore, and an audit of 1,000 pages is no slower (#946).
- a11y: an unnamed control inside an element that `display: none` hides only inside width-only media queries (a theme's mobile menu, `@media (min-width: 990px) { menu-drawer { display: none } }`) is still reported as `<check>-unconfirmed`, but with its own reason, `hidden-only-at-some-widths`, and the widths where it shows ("shown below 990px"), so it reads apart from a style squirrel cannot settle. Queries that together cover every width (`min-width: 990px` with `max-width: 989.98px`, in colon or range syntax, em or rem) leave the element hidden at every width and it is not reported. Any other media feature, `not`, `@container`, `@supports` or a `<style media>` keeps the generic reason. A control inside a rule whose queries can never both match (`(min-width: 990px) and (max-width: 989px)`) is shown, so one an earlier audit reported as unconfirmed can now fail, as it does in a browser (#988).
- The default per-rule time budget is now 2 seconds (was 1 second), so a rule that runs slowly on a busy machine is abandoned less often. A site rule gets 2 seconds per page of the site, still capped at 60 seconds. `[rules] time_budget_ms` still overrides it, and values below 1000 are still refused.
- `legal/cookie-consent` finds its consent signals in one pass over the page's elements instead of 28 selector sweeps, and `social/share-buttons` no longer lowercases a copy of the page. Both give the same answers as before; on a 1 MB script-heavy page `legal/cookie-consent` is about 3 to 6x faster (#270).

### Fixed

- Custom request headers (`-H`, `[crawler] headers`) are now sent only to the audited origin (scheme, host and port) on the crawl's page fetches, the sitemap and license fetches, and the soft-404 and cloaking re-fetches, as they already were for assets. A page on another scheme, port or host, including one `[project] domains` or an include pattern admits, is still crawled and reported but is requested without them, and an `https:` start URL that redirects to `http:` keeps its `https:` scope. Name a host in `[crawler] header_hosts` (or `--header-host`) to send them there; a named host now gets them over `https:` only (before, any scheme matched), so write an entry with an `http://` prefix to keep sending them over plain http. An entry may carry a scheme, port, path or trailing slash, which are ignored; a wildcard, userinfo, empty label or trailing dot is refused. A `www` host of an apex audit now needs to be named too (#959).
- A smart audit no longer marks a finding fixed when its check was skipped on the page in the re-crawl (for example `perf/ttfb` with no timing data, or a scan that stopped at its work cap) while the check ran on other pages. The finding stays open as carried. This now holds in the local audit and in a cloud publish whose resolution signal is over budget, not only when the signal lists the page (#508). A rule that timed out or threw on a page carries its findings there in the local audit too. A check skipped on every page, a rule disabled in config and a cloud audit that streams its findings to the store (which never sees skipped checks) still close the finding. A few rules also skip a page because the check does not apply to it, and those carry for now (#1011).
- links: Cloudflare email-protection links (`/cdn-cgi/l/email-protection#<hex>`) are read as the `mailto:` links they are. `tel-mailto` counts them and checks the decoded address (one that does not decode is never reported as invalid or mismatched), `nofollow-internal` and `https-downgrade` no longer judge them as page links, and the crawler never queues the path from a sitemap, a carried finding or a cached page's links. `/cdn-cgi/image/` URLs are still checked as images (#838).
- a11y: `link-text` no longer reports conventional account and site-utility labels (`Sign in`, `Sign up`, `Log out`, `Register`, `Terms`, `Privacy policy`, `Contact`, `FAQ` and similar, in 11 languages) as generic link text. `click here`, `read more` and the other generic phrases are still reported (#839).
- links: `no-contextual-inbound` no longer reports legal pages (privacy, terms, imprint, `/legal`, in any recognised language and under any path prefix) that are linked only from the footer, which is where they belong (#981).
- A smart audit no longer marks a finding fixed when its rule threw an error on every page of the re-crawl. The rule never finished, so nothing was checked, and the earlier finding now stays open until a run completes the rule, the same as for a rule that times out (#999). A rule that timed out on only some pages still carries only those pages' findings, and a page it finished still resolves (#1000).
- a11y: `frame-title`, `object-alt` and `empty-heading` now read which elements are out of the accessibility tree the same way as `button-name` and the other naming rules. A hidden element is skipped and counted, and one a style may hide (a `no-js` fallback on a page with an external stylesheet included) is reported as `<check>-unconfirmed` instead of a failure. A visible one still fails (#1002).

## v0.0.126 (2026-10-22)

Seven more accessibility checks stop failing on hidden elements, and a smart audit no longer calls a finding fixed when its rule never finished.

### Fixed

- a11y: `aria-meter-name`, `aria-progressbar-name`, `aria-toggle-field-name`, `aria-tooltip-name`, `aria-treeitem-name`, `input-image-alt` and `link-text` now read which elements are out of the accessibility tree the same way as `button-name` and `select-name`. An element hidden by `hidden`, `aria-hidden`, `display: none` or a closed dialog is no longer reported, and one a style may hide (a `no-js` fallback on a page with an external stylesheet included) is reported as `<check>-unconfirmed` instead of a failure. A visible one still fails. Reading hidden elements is also faster on large pages (#993).
- A smart audit no longer marks a finding fixed when its rule timed out on every page of the re-crawl. The rule never finished, so nothing was checked, and the earlier finding now stays open until a run completes the rule.

## v0.0.125 (2026-10-22)

Fixes for false accessibility failures: on themes that hide a no-JavaScript fallback once scripts run, and on hidden `<select>` elements.

### Fixed

- The accessibility checks that skip hidden controls (`a11y/form-labels`, `a11y/aria-input-field-name`, `a11y/select-name`, `a11y/aria-labels`, `a11y/aria-command-name`, `a11y/aria-dialog-name`, `a11y/button-name` and `a11y/aria-hidden-focus`) now report a control they would have decided was shown (an unnamed control, or a focusable one inside `aria-hidden`) as unconfirmed, not as a failure, when it or an ancestor other than `<html>` or `<body>` has a `no-js` class and squirrel could not read all of the page's styles (for example, an external stylesheet or an `@import`). Themes may hide such a fallback once JavaScript runs, with a rule like `.js .no-js { display: none }` in a stylesheet squirrel does not read. Items unconfirmed this way say so: `it or an ancestor carries a no-js class, and a stylesheet squirrel did not read may hide it when JavaScript runs`. A page whose styles were all read, a control with no such class, another class such as `no-js-fallback`, and a `no-js` class on `<html>` itself keep their verdict. See [a11y/form-labels](https://docs.squirrelscan.com/rules/a11y/form-labels).
- `a11y/select-name` now reads which selects are out of the accessibility tree the way the other naming checks do. An unnamed select that the `hidden` attribute, `aria-hidden="true"`, a closed dialog, or a `display: none` squirrel can settle (inline or in a page `<style>` rule) keeps hidden is no longer reported. One a style may hide, a `no-js` fallback on a page with unread styles included, is reported as `select-name-unconfirmed` (a warning) instead of a failure. An unnamed select squirrel reads as shown still fails, and one hidden only by an external stylesheet is still reported. See [a11y/select-name](https://docs.squirrelscan.com/rules/a11y/select-name).

## v0.0.124 (2026-10-21)

A small accessibility fix: a `<style>` rule that may hide elements and uses an operator attribute selector, such as `[id$="-drawer"]`, no longer turns the accessibility failures of unrelated controls into warnings.

### Fixed

- The accessibility checks that skip hidden controls now read attribute selectors with an operator (`[id$="-drawer"]`, `[href^="#modal"]`, `[data-state*="closed" i]`, `[class~="a"]`, `[lang|="en"]`) in a `<style>` rule. A bare operator selector used to lose its attribute test, so a rule like `[id$="-drawer"] { display: none }` that matched nothing still left every unnamed control on the page unconfirmed. It now reaches only elements that have that attribute with a value that could satisfy it, compared without regard to ASCII case, so `a11y/button-name`, `a11y/form-labels` and the other checks can fail the rest again. An element whose attribute could satisfy the operator can still be left unconfirmed, with the visible controls inside it, as `<html lang="en">` against `[lang|="en"] { display: none }` shows. A plain `[id="drawer"]` test inside a selector squirrel cannot settle, such as `.is-open [id="drawer"]`, now compares the value too, so it no longer leaves `<input id="q">` unconfirmed. Reading these rules is also faster on large pages. See [a11y/button-name](https://docs.squirrelscan.com/rules/a11y/button-name).

## v0.0.123 (2026-10-21)

A small accessibility fix: the old vendor-prefixed flexbox fallbacks in inline styles and a page's `<style>` blocks no longer turn accessibility failures into warnings.

### Fixed

- The accessibility checks that skip hidden controls now read vendor-prefixed `display` values (`-webkit-box`, `-webkit-flex`, `-ms-flexbox`, `-moz-box` and the like) as values that show the element. The old flexbox fallback chain (`display: -webkit-box; display: -webkit-flex; display: -ms-flexbox; display: flex`) used to make the whole declaration block unreadable, which could leave the unnamed controls under it unconfirmed, so `a11y/button-name` and the other naming checks can fail those controls again when nothing else hides them. A `-ms-` or `-moz-` value stays unconfirmed unless a later standard `display` overrides it (`!important` respected), because browsers differ on it. A `display: none` that wins after the prefixed values still hides the element where squirrel can settle the rule, and a `display` set from `var()` stays unconfirmed. See [a11y/button-name](https://docs.squirrelscan.com/rules/a11y/button-name).

## v0.0.122 (2026-10-21)

A release about saying what actually happened. A rule that runs out of time is now reported as not checked, with a `Not checked` line in every report, rather than as a failure, and a timed-out security rule trips warning gates instead of error gates (see below). `squirrel audit` without a terminal prints a progress line while it walks the crawled pages, and WordPress's image and lightbox styles no longer soften accessibility failures on controls nothing else hides.

### Added

- `squirrel audit` without a terminal now prints `Walking pages: N/M` to stderr, about every 15 seconds, while it walks the crawled pages before the rules run. That step could go minutes without output on a big site, so a supervisor with a no-output watchdog could not tell it from a hang. The line is written at the end of a batch of pages, other than the last, once the interval has passed since the walk started or the last line. Batch length varies with page size, so a walk that fits in one batch prints no line, and a batch that takes longer than the interval shows nothing until it ends. Set `SQUIRREL_WALK_HEARTBEAT_MS` to a positive number of milliseconds to change the interval. A terminal keeps its spinner, and stdout (`--format json`, pipes) is unchanged. See [audit](https://docs.squirrelscan.com/cli/audit#progress-without-a-terminal).

### Changed

- A rule abandoned for its time budget is now a skipped check, not a failed one. It is reported as `<rule>-error` with `skipReason: "rule-timed-out"` on every page it timed out on, the first included, with `elapsedMs`, the wall-clock time it ran before it was stopped. It adds nothing to the failed counts and no longer lowers the health score, so a site where a rule timed out may score higher than before.
  - Every report format, the CLI's own output included, prints a `Not checked` line for a timed-out rule above info severity, with the rule's name and how many pages it did not check, such as `Not checked: External Link Security. External Link Security timed out on 1 page (exceeded its 1000 ms time budget).`
  - `--fail-on`: a timed-out security rule counts as one warning-severity finding, so `warnings>0` and `severity>=warning` trip on it and the gate summary names the rule. It is counted only for the gate, not in the report's warning count or the score. The timeout itself adds nothing to the error count or the score, a security rule's included, so a CI job that gated on `errors>0` and failed only because a rule timed out now passes. Add a warning gate to keep catching a timed-out security rule, or raise `time_budget_ms`. Other rules that time out are not counted by any gate.
  - A page-time extractor that runs past the budget is handled the same way, when the site rule that reads it runs.
  - See [Rule time budget](https://docs.squirrelscan.com/rules#rule-time-budget).

### Fixed

- The accessibility checks that skip hidden controls no longer leave a control unconfirmed because of a `<style>` rule squirrel cannot fully decide whose declarations can only show an element (`display: inline-block`, `display: flex`, `visibility: visible`). WordPress core's `.wp-block-image>a` and `.wp-lightbox-container button` rules kept a page's links and buttons unconfirmed, so `a11y/button-name` and the other naming checks can fail them again. Such a rule can still leave a control unconfirmed where it could undo something else that hides it, such as the `hidden` attribute, a closed dialog, a popover, a `display: none` or an inherited `visibility: hidden`. `display: contents`, `inherit` and `unset` do not count as only showing. See [a11y/button-name](https://docs.squirrelscan.com/rules/a11y/button-name).
- The `<rule>-timeouts` info check, which counts the pages a timed-out rule did not check (`pagesNotChecked`, and `maxElapsedMs` when it was measured), now reaches the stored results and every report for a page rule too. It was dropped before, so a timed-out page rule left no such row in `project.db` or the report. See [Rule time budget](https://docs.squirrelscan.com/rules#rule-time-budget).

## v0.0.121 (2026-10-21)

A release about where your custom request headers go. Asset requests now send them to the audited origin only, with a new `header_hosts` setting for the site's other hosts that need them, and the soft-404 and cloaking probes no longer carry them across a redirect to another site. Also: `squirrel analyze` applies `keep_audits` retention, Tailwind v4's preflight no longer softens accessibility failures, and the link checks leave two more shapes of sign-out and credential link alone.

Thanks to @deniskern, whose report is behind the `squirrel analyze` retention fix below.

### Security

- Custom request headers (`-H`, `[crawler] headers`) now go only to the audited origin on asset requests such as stylesheets, scripts and images, not to every subdomain of the audited host. The audited origin is the scheme, host and port the audit runs on: the start URL, after a redirect within the site. A subdomain is not always run by the site's owner, and these headers usually carry credentials. To send them to one of the site's hosts that needs them, such as `assets.example.com` behind Cloudflare Access, name it with `[crawler] header_hosts = ["assets.example.com"]` or `--header-host assets.example.com` (repeatable or comma-separated). Assets on other sites never get them, as before. When an audit has custom headers set, a script or stylesheet on a host that was not sent them and answers 401 or 403 is now listed as unverified by `reliability/broken-resources`, naming its host, instead of being reported as broken, and `mobile/web-app-manifest` reports such a manifest or icon as not checked. See [Crawler configuration](https://docs.squirrelscan.com/configuration/crawler#header_hosts).
- The soft-404 confirmation and the cloaking probe follow redirects one hop at a time and drop your custom headers, other than standard browser headers such as `User-Agent` and `Accept`, on a hop to a different origin. They also refuse a hop to a link-local or cloud metadata address. Private networks still work for an audit of a site on your own network.

### Fixed

- The accessibility checks that skip hidden controls no longer make every unnamed control on a page unconfirmed when the page inlines Tailwind v4's preflight (`[hidden]:where(:not([hidden="until-found"]))`). A `:where()`, `:is()` or `:has()` beside a tag, class, id or attribute test now only narrows the rule, so the rule reaches elements that have that part, and `a11y/button-name` and the other naming checks can fail visible unnamed controls again. A `:where()` or `:is()` with nothing beside it can still reach any element. See [a11y/button-name](https://docs.squirrelscan.com/rules/a11y/button-name).
- `content/placeholder-text` no longer flags `NaN` listed beside `Infinity`, as in `Special values: NaN, Infinity` or a list of `NaN`, `Infinity` and `-Infinity` on adjacent lines. That is floating-point vocabulary, not a leaked value. `NaN` shown as a value (a line that is just `NaN`, `Rating: NaN`, `Price: $NaN`) still flags, unless an `Infinity` sits right next to it. See [content/placeholder-text](https://docs.squirrelscan.com/rules/content/placeholder-text).
- `squirrel analyze` now applies `[storage] keep_audits` retention, unless `keep_audits` is off, so a project audited with `squirrel crawl`, `squirrel analyze` and `squirrel report` no longer keeps every audit's results. It retires audits beyond the window, and crawls that killed audits left behind, the way `squirrel audit` does, and prints the same notice on stderr when it retires something. It skips retention for a blocked or failed crawl, for a crawl in another project than the one the directory's `squirrel.toml` names, and, when no project is named, for a crawl picked with `--id`. See [Storage](https://docs.squirrelscan.com/configuration/storage).
- The internal and external link checks no longer request two more shapes of action or credential link. A sign-out with a version number after it (`/LogOut2`, `/SignOut1.aspx`) now counts as a sign-out, while `/oauth2/docs` is still a page, and a credential in a matrix parameter (`/file;sig=…`, `/a.zip;X-Amz-Credential=…`) now counts as a credential. See [External links](https://docs.squirrelscan.com/configuration/external-links).

## v0.0.120 (2026-10-20)

A small release. A page and its locale variants sharing their own share image are no longer reported as a site template fallback, and squirrelscan's cloud now refuses the free link checks that CLIs older than v0.0.114 still ask for.

Thanks to @deniskern, whose report is behind the `social/asset-divergence` fix below.

### Pricing

- A `squirrel` CLI from before v0.0.114, signed in with `squirrel auth login`, no longer gets free cloud link checks. That was due to end on 2026-11-12 and has ended now. The cloud refuses those checks and charges nothing, and the CLI checks the links on your machine instead, as it already does for any link the cloud leaves unanswered. Run `squirrel self update` to send them to the cloud again, at 1 credit per distinct link the cloud verifies. See [Credits and pricing](https://docs.squirrelscan.com/cloud/credits).

### Fixed

- `social/asset-divergence` no longer reports a page's own `og:image` as a divergent fallback only because its hreflang alternates repeat it. Pages linked as hreflang alternates in both directions (directly or through each other, in any language) now cast one vote per image on the default OG image axis. So a collection page and 15 locale variants sharing an image the rest of the site does not use count as one page's image, which the rule leaves out, instead of a 16-page template fallback. A one-way hreflang link merges nothing, the favicon and theme-color axes still count each page, and a pocket of unrelated pages sharing a stale fallback image is still reported. See [social/asset-divergence](https://docs.squirrelscan.com/rules/social/asset-divergence).

## v0.0.119 (2026-10-20)

A release about tidying up after audits that never finished, and about how the accessibility checks read `<style>` blocks. Crawls that killed audits leave behind are now retired instead of piling up in `project.db`, `squirrel self disk --prune` carries on past a project it cannot open, Ctrl-C marks the crawl it interrupts as stopped, and a `:root` block of design tokens no longer turns a page's accessibility failures into warnings.

Thanks to @deniskern, whose report is behind the abandoned-crawl fix below.

### Fixed

- The accessibility checks that skip hidden controls no longer report every unnamed control on a page as unconfirmed because of a `:root` block of design tokens. Since 0.0.118, a custom property whose name or value mentions `display` (such as `--font-display: swap`, or the "Display" typography preset WordPress writes into its global styles) next to a `calc()` or `var()` made the whole page unreadable. So `a11y/button-name`, `a11y/aria-labels`, `a11y/aria-command-name` and the other naming checks, and `a11y/aria-hidden-focus`, warned where they should fail.
  - squirrel now reads a style block one declaration at a time. A declaration other than `display`, `visibility` or `all`, such as a custom property or `transition: all .2s` next to a `var()`, no longer makes a rule unreadable, though an escape, an unclosed string or an animation still can. A `:root` rule now applies to `<html>` only.
  - A control with the `hidden` attribute, in a closed `<dialog>` or in an unopened `popover`, that a `<style>` rule or a plain inline style shows again is now unconfirmed, not a failure, on a page that also loads an external stylesheet, since a rule there such as `[hidden] { display: none !important }` may keep it hidden. An inline `display` with `!important` still counts.
  - Still unconfirmed, possibly across the whole page: controls that a `<style>` rule squirrel cannot settle could reach, when its declarations can only show an element, such as WordPress's `.wp-block-image>a { display: inline-block }` ([#940](https://github.com/squirrelscan/squirrelscan/issues/940)), and controls on a page whose `<style>` inlines a hiding rule that uses `:where()` or `:is()`, such as Tailwind v4's `[hidden]:where(…)` preflight ([#951](https://github.com/squirrelscan/squirrelscan/issues/951)).
  - See [a11y/button-name](https://docs.squirrelscan.com/rules/a11y/button-name).
- Crawls left behind by audits that were killed before they finished (`kill -9`, a watchdog, an out-of-memory kill) are now retired: by `[storage] keep_audits` after an audit, unless `keep_audits` is off, and by `squirrel self disk --prune`. A crawl qualifies once a newer audit has finished and the crawl has fetched nothing for more than 30 minutes (7 days for a `stopped` or `paused` crawl, which `--resume` continues), and is retired at the next such pass. These crawls no longer take a slot of the `keep_audits` window, and a `failed` crawl follows the same rule. A crawl newer than the newest finished audit, or one that fetched a page in the last 30 minutes, may be live or waiting for `analyze`, and is never retired. A crawl that no longer qualifies when the pass re-checks it is skipped on its own instead of stopping the rest. Retiring a crawl drops its results and crawl data, and the crawl stays listed. See [Storage](https://docs.squirrelscan.com/configuration/storage).
- `squirrel self disk --prune` no longer stops at the first project it cannot open. Each project is handled on its own, and one that fails is reported with its reason. After pruning, the run prints how many projects were pruned, had their rebuild skipped and failed, and exits 1 when a project failed. The rebuild is skipped, with a stated reason, when the measured free space is below what it needs. `--dry-run` lists abandoned crawls apart from finished audits, with their status and age, and the unfinished crawls it leaves alone, with their last activity. See [self](https://docs.squirrelscan.com/cli/self).
- Ctrl-C during `squirrel audit` marks the crawl the audit was still fetching as `stopped`, the state `--resume` continues, so it no longer looks like a killed audit's crawl. Marking it is best effort: if another process holds the database locked for more than a second, the crawl stays `running`.

## v0.0.118 (2026-10-20)

A release about reading pages more the way a browser does. The accessibility checks that skip hidden controls now read the page's own `<style>` blocks, so a control a `<style>` rule hides, such as a closed modal, is skipped as a browser skips it, and accessibility scores move with it. A local audit detects technologies from more of its response headers, a charset sent only in the `Content-Type` header counts, a redirected page's canonical is judged at its target, four more schema rules follow `@id` references, a CAPTCHA widget rendered client-side is recognised, and the link checks never request a link whose fragment carries a sign-in token.

Thanks to @WilliamK112, whose pull requests are behind the `content/hidden-text` and npm install fixes below, and who also hardened the plan lookup, tidied the crawler's page events, kept the `squirrel analyze` tests away from a developer's real project databases and made CI check that the compiled CLI carries the rules version it was built from. Thanks also to @deniskern, whose reports are behind the hidden-control, `security/form-captcha` and `security/csp-blocks-own-resources` fixes.

### Pricing

- `squirrel keys create` now says how an audit signed in with the new key is billed: no audit or page charge, links checked on the runner, cloud renders 2 credits each (not printed with `--json`). That billing is not new; the [CI guide](https://docs.squirrelscan.com/guides/ci#what-an-api-key-audit-costs) now spells it out.
- A dead-link check called directly through the API, outside an audit (`POST /v1/services/dead-links` with no run), costs 1 credit for each distinct link it verifies, and nothing for a link it cannot verify or does not answer. Links that differ only in their query string or fragment count as one. It used to be free for any caller until 2026-11-12. That free period now applies only to a `squirrel` CLI from before v0.0.114 signed in with `squirrel auth login`; from 2026-11-12 those calls are refused and the CLI checks its links itself. See [Credits and pricing](https://docs.squirrelscan.com/cloud/credits).
- A completed cloud audit is refunded for the external links it was charged for that its report lists as not checked because the link check ran out of time.

### Changed

- A link whose fragment carries a credential, written as `key=value` pairs such as an OAuth sign-in redirect's `#access_token=…&token_type=bearer`, is now treated like any other token link. The external and internal link checks never request it, and a signed-in audit never sends it to the cloud's link check. The report lists it as not requested, with the fragment left off. On your own site, the crawl can still load the page such a link points to, since a fragment is never sent with a request. A plain anchor (`#pricing`), a hash route (`#/settings`) and ordinary state in the fragment (`#q=shoes`) are checked as before. See [What the internal link check never requests](https://docs.squirrelscan.com/configuration/external-links#what-the-internal-link-check-never-requests).
- The squirrelscan agent skill that ships with the CLI, which `squirrel skills`, `squirrel setup` and `squirrel mcp` hand out, is now version 1.15. Its access-gateway advice now says that cloud browser renders send a website's custom request headers, so a gated site can keep rendering on. A signed-in CLI audit's cloud renders still never carry `-H` headers.
- A published report now carries `linkTargetSets`: for `links/broken-links` and `links/broken-external-links`, hashes of the targets each one reported broken and of those it could not verify or did not request, taken before the report is sampled. Each set holds up to 2,000 hashes and says whether it is complete. A later comparison can then tell a link that broke since the previous audit from one that was already broken, even on a site with more broken links than the report lists. No format renders them, and scores do not change. See [Reports](https://docs.squirrelscan.com/reports).

### Fixed

- The accessibility checks that skip hidden controls (`a11y/aria-hidden-focus`, `a11y/button-name`, `a11y/form-labels`, `a11y/aria-labels`, `a11y/aria-command-name`, `a11y/aria-dialog-name` and `a11y/aria-input-field-name`) now read the page's `<style>` blocks, not only inline styles. A control or dialog that a `<style>` rule hides with `display: none` or `visibility: hidden`, such as a closed modal, is skipped as a browser skips it, instead of being reported.
  - squirrel settles a rule itself only when it sits outside any at-rule, in a `<style>` with no `media` (other than `all` or `screen`) and no `title`, its declarations are plainly written, and each of its selectors is one compound of a tag, an id, classes and plain attribute tests (`.modal`, `div#menu.closed`, `[data-state=closed]`). It applies those as a browser does: `!important` first, then an inline style over a rule, then specificity, then source order.
  - Any other `<style>` rule that sets `display` or `visibility`, whatever the value, can make the unnamed controls it could apply to, and those inside them, unconfirmed: a warning rather than a failure. That covers a selector with a combinator (`.nav .item`) or a pseudo-class (`:hover`), a rule inside `@media`, `@supports` or `@layer`, and a rule whose declarations squirrel cannot read. A rule using `:is()`, `:where()` or `:has()` can reach any element, so it can make any unnamed control on the page unconfirmed. Hiding that comes from a `<style>` block on a page that also loads an external stylesheet, which may undo it, is unconfirmed too.
  - On a page whose styles squirrel reads in full (for example, no external stylesheet or `@import`), a control inside a container whose inline style sets `visibility: hidden` now counts as hidden instead of unconfirmed.
  - Some controls that were skipped or unconfirmed are now checked, because a `<style>` rule shows them again, as a browser does: a `display` value on an element with the `hidden` attribute, a closed `<dialog>` or a `popover`, an `!important` rule that beats an inline `display: none`, or `visibility: visible` on a control inside a hidden container. A control hidden only by its inline style is unconfirmed where an undecided `!important` rule, or an animation that sets `visibility`, may show it.
  - Accessibility scores change in both directions. Unconfirmed rows now read `may be hidden by a style (unconfirmed)` instead of `may be hidden by an inline style (unconfirmed)`, and their items say `a style on it or an ancestor sets display or visibility in a way squirrel cannot settle`.
  - Known limits, tracked in [#938](https://github.com/squirrelscan/squirrelscan/issues/938): a `:root` block of custom properties whose names or values mention `display`, such as WordPress global styles with a "Display" typography preset, can make every unnamed control on the page unconfirmed. A `<style>` rule that shows a control is applied even when an external stylesheet may hide it again.
  - See [a11y/aria-hidden-focus](https://docs.squirrelscan.com/rules/a11y/aria-hidden-focus).
- An audit no longer keeps an earlier audit's accessibility failure open, as a carried finding, on a page where the same check now reports the control as unconfirmed. This affected the seven hidden-control checks above once they began reading `<style>` blocks: the page showed both the stale failure and the new unconfirmed warning. An unconfirmed row now counts as the check having run on that page, so the earlier failure is closed unless the page still fails that check, and an earlier unconfirmed warning is closed once the check passes there. A page a rule did not check at all keeps its earlier findings. The fix text of those seven rules now describes how `<style>` blocks are read.
- Technology detection in a local audit sees more of the response headers a signature reads. The crawler kept only a fixed set of headers, so a header-only signature such as `X-CDN: Imperva`, `X-Sucuri-ID` or `X-Varnish` never matched. The crawler now stores those headers with each page, each kept value cut to 512 characters, and the CLI passes them to the local scan. A signed-in audit also sends them to the cloud detection, together with `X-Powered-By`, `X-Generator`, `X-AspNet-Version` and the names of the cookies a page sets (up to 50). A header a signature only checks for presence, such as a request id or a bot protection token, is kept as a marker, not its value, and cookie values are never sent. A page an earlier version stored, and the crawl cache reuses, is read with only the headers it kept until it is fetched again. See [Technology Detection](https://docs.squirrelscan.com/cloud/technologies).
- `core/charset` now sees the charset of the `Content-Type` response header in a real audit. The crawler kept only the media type, so a page declared UTF-8 by its header alone failed with `No charset declaration found`, and a header that disagreed with the page's meta about UTF-8 was never reported. It now warns, for example `Conflicting charset declarations: header iso-8859-1, page utf-8`. A page an earlier version stored and the crawl cache reuses is read as before until it is fetched again. See [core/charset](https://docs.squirrelscan.com/rules/core/charset).
- `core/canonical` and `crawl/pagination` judge a URL that answers with an HTTP redirect by the URL it ended on, as `i18n/hreflang` already does. `/en/old-slug` redirecting to `/en/new-slug`, whose canonical is `https://example.com/en/new-slug`, no longer reads "Canonical points to different URL", and a paginated URL that redirects is tested, and its relative canonical resolved, at its target. See [core/canonical](https://docs.squirrelscan.com/rules/core/canonical).
- `schema/breadcrumb`, `schema/local-business`, `schema/website-search` and `schema/rating-scope` follow JSON-LD node references (`{"@id": …}`) to the node they name on the same page, as `schema/faq`, `schema/product` and `schema/review` already do. A breadcrumb whose items are references no longer reports items missing their position and name, a business whose address is a reference no longer reads as an incomplete address, a referenced `SearchAction` is found, and a referenced rating is read for the entity that carries it. A reference to a node the page does not have is judged as written. See [schema/breadcrumb](https://docs.squirrelscan.com/rules/schema/breadcrumb).
- `security/form-captcha` recognises a CAPTCHA widget rendered client-side. `@nuxtjs/turnstile` and React reCAPTCHA components mount the widget after hydration, so the static HTML holds only the site key, for example Nuxt's `turnstile:{siteKey:"…"}` runtime config. A Turnstile, reCAPTCHA, hCaptcha or Friendly Captcha site key, under the provider's name and in that provider's key format, in an inline or JSON data script now protects the page's single public form, like a provider script does, unless another form on the page has a CAPTCHA of its own. A script that only mentions a provider, or switches it off, still does not. See [security/form-captcha](https://docs.squirrelscan.com/rules/security/form-captcha).
- `security/csp-blocks-own-resources` no longer warns about, or fails on, a host that only the page's same-site scripts or preloaded chunks name as a script to load. SDKs ship fallback URLs that load only behind a feature flag, so the page may never request them. That includes a known vendor's host (analytics, ads, payments, CAPTCHA, forms or booking) that only a chunk names, which used to fail the check. Such hosts are now listed in an informational `csp-chunk-only-hosts` note. A host the page's HTML loads, or that a vendor it uses needs, is reported as before. See [security/csp-blocks-own-resources](https://docs.squirrelscan.com/rules/security/csp-blocks-own-resources).
- `content/hidden-text` reads CSS comments the way a browser does. A comment before a property or its colon (`.promo { /* hide */ display: none }`) used to stay in the property name, so the declaration was never recognised, in `<style>` rules and inline `style` attributes alike. A `<style>` rule with a comment before or inside its selector, such as a `/* Section */` comment between rules, was not applied either, here or in `mobile/input-zoom`. Text and links hidden either way now count, as other hidden text does. See [content/hidden-text](https://docs.squirrelscan.com/rules/content/hidden-text).
- WAF detection stops treating text as quoted at the end of the block an unclosed `<code>`, `<kbd>` or `<samp>` sits in. Since 0.0.117, an unclosed `<code>` could hide a block page's wording, such as an Imperva incident line, for the rest of the page, so the block page went unrecognised. A block nested inside a code block, as Expressive Code and Starlight write each line, still reads as quoted.
- The console, llm and XML reports say how many items a check left out, as the HTML, markdown and text reports do. The console's `... +N more` after the first 5 items now counts the items the audit left out too, and a check that lists none reads `1,500 items not listed`. The llm format no longer drops the count for a rule whose checks list no items (`Items (0/1500): none listed`), and the XML gives it as a `not-listed` attribute on the check's `<items>` element. Scores do not change. See [Reports](https://docs.squirrelscan.com/reports).
- A signed-in audit checks on your machine a link the cloud link checker refused to request because its name resolves to a private address, when the checker says so, instead of listing it as status unverifiable. An audit of a site on a private network gets the link's real status, and a public site's audit still never requests it and lists it as refused. The cloud's refusal is never itself reported as a broken link. See [External links](https://docs.squirrelscan.com/configuration/external-links).
- The npm package's postinstall download follows at most three redirects, refuses a download or redirect URL that is not HTTPS, and resolves a relative `Location` against the URL that sent it.

### Docs

- The [CI guide](https://docs.squirrelscan.com/guides/ci#what-an-api-key-audit-costs) says what an API-key audit costs, and [Credits and pricing](https://docs.squirrelscan.com/cloud/credits) gives the price of a dead-link check outside an audit.
- The README and the docs home count 8 Mobile rules.

## v0.0.117 (2026-10-17)

A release about reading pages the way browsers and search engines do. The new `mobile/input-zoom` rule finds the form fields that make iOS Safari zoom in, so squirrelscan now ships 309 rules. A strict CSP built on a nonce or `'strict-dynamic'` is no longer called weak, the rules that ask whether robots.txt blocks a page read it the way Google does, a sitemap with a mismatched tag or a raw `&` gets caught, and the FAQ, product and review checks follow JSON-LD `@id` references to the nodes they name. A site missing compression or caching headers is scored for each once instead of twice, `squirrel analyze` stops stacking a second copy of every result, and a signed-in audit no longer pays for a link the cloud could not verify.

Thanks to @deniskern, whose reports are behind the `schema/faq`, `crawl/pagination` and `i18n/hreflang` fixes below.

### Added

- New rule `mobile/input-zoom`: on an iPhone, focusing a text field, select or textarea under 16px makes Safari zoom the page in. The rule reads field sizes from inline styles and `<style>` blocks and lists up to 20 small fields, each with its size and where it came from, such as `14px (inline style)`. A field nothing on the page sizes, on a page with no external stylesheet, gets iOS's own `11px (iOS default)`. A field it cannot read plainly (its size may come from an external stylesheet, a media query, conflicting rules or a relative unit) is counted as not read rather than guessed at, so on many sites built with a CSS framework most fields are not read yet. A page that sets `maximum-scale=1` or `user-scalable=no` in its viewport tag to stop the zoom still gets the warning, with a note that the workaround blocks zoom for everyone. See [mobile/input-zoom](https://docs.squirrelscan.com/rules/mobile/input-zoom).
- `perf/total-byte-weight` also reports two site figures, for information only: the site total (every scored page's HTML plus each measured external resource once, however many pages share it) and the average page weight. They are at the end of the message (`Not scored: site total 80KB across 19 pages, shared files counted once; average page 4KB`) and in the details as `siteTotalKb` and `pageAverageKb`. They never change the pass, warn or fail result, which is still the heaviest page's, and an audit whose page weights are only estimated reports neither. See [perf/total-byte-weight](https://docs.squirrelscan.com/rules/perf/total-byte-weight#site-total-and-average-page-weight).
- `crawl/sitemap-valid` warns about the `<lastmod>` values of sitemap URLs that are outside the W3C Datetime format the sitemap protocol requires, such as `2024/09/10`, `2024-9` or `Tue, 10 Sep 2024 12:00:00 GMT` (`sitemap-lastmod-format`), with a sample of URLs and values. A datetime with no zone (`2024-09-10T12:00:00`) is named as missing its zone (`sitemap-lastmod-zone`). A search engine may ignore a lastmod it cannot read. See [crawl/sitemap-valid](https://docs.squirrelscan.com/rules/crawl/sitemap-valid).
- `[rules] time_budget_ms` in `squirrel.toml` sets the rule time budget for `squirrel audit`: how long one rule may spend on one page (its synchronous work) before it is abandoned for that page and the audit moves on (default 1000 ms). It is a backstop against a page built to make a pattern match slowly. Raise it if rules time out on ordinary pages on a slow or busy machine, such as a shared CI runner. `0` turns the budget off. A value below 1000 is refused for now, with `time_budget_ms must be 0 (off) or at least 1000`. Cloud audits keep the default. See [Rule time budget](https://docs.squirrelscan.com/rules#rule-time-budget).

### Pricing

- A signed-in audit, cloud or CLI, is no longer charged for an external link squirrelscan's cloud link checker could not verify: one behind a bot wall, a throttled one, one the run's limit on deeper checks for its site left unverified, or a 404 waiting for its confirming check. The report lists those as unverified, as before. A link the checker did not answer in time is not charged either. Only links that work, redirect or are broken cost a credit (at most 1 per page): each batch of links is charged before it is checked, then settled down to the links the checker verified. The settling is done by squirrelscan's cloud, so it applies to every CLI version that pays for cloud link checks. A link to another of your own domains is external and is charged the same way. See [Credits and pricing](https://docs.squirrelscan.com/cloud/credits).
- The CLI's pricing text says the same: 1 credit per external link the cloud verifies, not per link it checks. That covers `squirrel credits`, the low-balance and credit wall lines, the one-time link pricing notice, the audit estimate and the billing note of the MCP `audit_website` tool.
- `squirrel credits` no longer lists `issue_enrich` (3 per issue). AI issue enrichment is switched off in squirrelscan's cloud, so nothing is sold or charged under it today. The keyword and content gap add-ons are listed as before.

### Changed

- `links/broken-external-links` says why a link could not be verified. A link that answered 404 once and waits for its confirming check reads `(unverified: awaiting confirmation)` on the unverifiable row: it is likely broken, not blocked. Other items keep `(unverified)` or `(unverified: {vendor})`. Each item also carries `meta.unverifiedReason` when the checker knew why: `blocked` for a wall or challenge, `unreachable` for a timeout or failed connection, or `awaiting-confirmation`. An unverifiable link squirrel checks from your machine gets `blocked`, or `unreachable` when its check timed out. The cloud link checker sends all three. The reason is stored with the audit, so `squirrel report` and `squirrel analyze` keep it. See [broken external links](https://docs.squirrelscan.com/rules/links/broken-external-links).
- `squirrel audit` and `squirrel report` say how many items a check left out in their HTML, markdown and text output, not only how many they list. A check that lists 20 of its 26 items now reads `20 items, 6 more not listed` in HTML and `20 item(s), 6 more not listed` in markdown, and the text format prints `... and 6 more items not listed` after the list. A check that lists no items but left some out says so, such as `1,500 items not listed`, where it used to say nothing. The count comes from the check's `details.additional`, which the JSON and LLM formats already reported. A check with nothing left out reads as before.
- A report published from the CLI carries the exact number of pages a rule fails or warns on when its issues reach different pages, in a new top-level `rulePageCounts` field of the JSON. Each issue lists a sample of its pages beside its own true count, but the pages two issues of one rule leave out cannot be told apart, so a rule with one issue on 46 pages and another on 4 different pages could only be counted as at least 46. The count is taken before the report is sampled, over this run's checks (findings carried over from an earlier audit are left out, as in the check tallies), and it is listed only for the rules that need it. See [Output formats via URL](https://docs.squirrelscan.com/reports#output-formats-via-url).

### Fixed

- `squirrel analyze` now replaces a crawl's stored rule results. It used to add a second copy of every check beside the ones the audit, or an earlier `analyze`, had stored, and `squirrel report` then showed the earlier run's items, so a rule change looked like it did nothing.
- `crawl/sitemap-valid` no longer passes a sitemap with a mismatched closing tag (`</lox>` for `</loc>`), an element left open or a raw `&` in a `<loc>` or other element text. It now fails its `sitemap-syntax` check with an error that names the problem and where it is, such as `XML is not well formed: char '&' is not expected. (line 6, column 49)`. The URLs squirrel can still read are kept. Whitespace before the XML declaration is tolerated, and a sitemap that declares its own entities in a DOCTYPE is not checked. See [crawl/sitemap-valid](https://docs.squirrelscan.com/rules/crawl/sitemap-valid).
- `crawl/robots-meta-conflict` reports a page that robots.txt blocks and that carries noindex only in an `X-Robots-Tag` header, and lists the pages on its finding. It decides "blocked by robots.txt" the way Google does: the longest matching `Allow` or `Disallow` wins, an `Allow` wins a tie, and `*` and `$` in a rule are honoured. Before, `Disallow: /dir/` plus `Allow: /dir/ok` counted `/dir/ok` as blocked, and `Disallow: /*.php` matched nothing. The same decision serves `crawl/indexability-conflicts`, `crawl/all-noindex-pages`, `crawl/schema-noindex-conflict` and the GraphQL probe's robots.txt check. The crawler's own robots.txt handling, used when `respect_robots` is on, is unchanged. See [crawl/robots-meta-conflict](https://docs.squirrelscan.com/rules/crawl/robots-meta-conflict).
- `security/csp` no longer reports a strict CSP as weak. In a `script-src` (or `default-src`) that also lists a nonce or a hash, or `'strict-dynamic'`, `'unsafe-inline'` no longer warns `csp-unsafe-scripts`, and next to `'strict-dynamic'` a wildcard host such as `*` no longer warns `csp-wildcard`: browsers ignore those sources (CSP Level 3). So a strict policy of the shape Google recommends, `script-src 'nonce-…' 'strict-dynamic' https: 'unsafe-inline'`, gets no warning. `'unsafe-eval'` still warns. See [security/csp](https://docs.squirrelscan.com/rules/security/csp).
- `security/sri` no longer reports the scripts and stylesheets Shopify injects into every store from `cdn.shopify.com/shopifycloud/` and `cdn.shopify.com/storefront/`, which Shopify updates in place so no store can pin a hash. Theme and app assets elsewhere on `cdn.shopify.com` are still checked. A new `exempt_hosts` option exempts other hosts whose files change at the same URL, by exact hostname: `[rule_options."security/sri"] exempt_hosts = ["static.klaviyo.com"]`. See [security/sri](https://docs.squirrelscan.com/rules/security/sri#options).
- A site with no compression or no caching headers is no longer scored twice for the same server setting. `perf/compression` and `perf/cache-headers` score it page by page, and the `bad-caching-compression` and `bad-caching-freshness` checks of `perf/bad-caching` now report the site's share at info status, which does not move the score. A site missing both now scores a little higher than before: a clean five-page test site served with neither went up 2 points in our smoke test. `bad-caching-validators` is unchanged. See [perf/bad-caching](https://docs.squirrelscan.com/rules/perf/bad-caching).
- A page that quotes a WAF's signature is no longer attributed to that WAF or read as its challenge page. A tutorial printing `<script src="https://js.datadome.co/tags.js">` in a code block, a support page showing `Incapsula incident ID: 1234-5678` in one, or a troubleshooting page that mentions `/cdn-cgi/challenge-platform/` could name the provider in the report's technologies, or be set aside as a challenge page and left out of page-level scoring. Script and markup signatures now count only inside a tag (not a link) or an inline script, and block-page wording only outside `<code>`, `<kbd>` and `<samp>` elements, comments and scripts. Real block and challenge pages are recognised as before. See [Bot protection or WAF challenge](https://docs.squirrelscan.com/guides/failed-audits#waf-challenge).
- `content/placeholder-text` now reads the page's `<title>` too. A title where `undefined`, `null` or `NaN` fills a whole segment between spaced separators (`undefined | Acme`) warns, and one holding `[object Object]` fails, in a new `placeholder-title` check. A page about the word, whose first `<h1>` or one of its `<code>` elements is exactly that word, such as MDN's `undefined - JavaScript | MDN`, is not reported. See [content/placeholder-text](https://docs.squirrelscan.com/rules/content/placeholder-text).
- `content/mojibake` reads the same rendered prose as `content/placeholder-text`. A sequence that appears only inside a `<template>` or a code-editor or syntax-highlighter container (CodeMirror, Monaco, highlight.js, Shiki, Prism) is no longer reported, and adjacent blocks such as table cells no longer fuse into a false sequence. See [content/mojibake](https://docs.squirrelscan.com/rules/content/mojibake).
- `perf/dom-size` counts elements and depth from `<body>`, as its widest-element check already did and as Lighthouse's DOM size audit does. `<head>` metadata such as hreflang alternates and preload hints no longer adds to a page's count or depth, so a small page with a large head reports the body's numbers. The total is the elements inside `<body>`, and `<body>` is depth 1, so a page's depth usually reads one level less than before. Thresholds are unchanged. See [perf/dom-size](https://docs.squirrelscan.com/rules/perf/dom-size).
- `i18n/hreflang` no longer reports "No self-referencing hreflang found" on a URL that answers with an HTTP redirect to a page that references itself. The crawl reads the redirect target's tags, so the self reference is now compared with the URL the redirect ended on. A redirected page's other hreflang findings, such as a missing `x-default`, are about the target's tags and stay. See [i18n/hreflang](https://docs.squirrelscan.com/rules/i18n/hreflang).
- `crawl/pagination` no longer warns that `/blog?page=1` canonicalizes to `/blog`. Page 1 of a list is the same content as the unpaginated URL, so that canonical is correct. Page 2 and later still warn when their canonical points at a URL with no page marker. See [crawl/pagination](https://docs.squirrelscan.com/rules/crawl/pagination).
- `schema/faq` no longer reports every question of a Yoast-style FAQ as missing its name and answer. When `mainEntity` lists node references (`{"@id": "…#q1"}`) to `Question` nodes elsewhere in the page's JSON-LD, the rule now reads the nodes they name, and a `null` entry counts as an invalid question instead of breaking the check. `schema/product` does the same for its first offer, and `schema/review` for `review` entries and `aggregateRating`, judging a review both referenced and present as its own node once. A reference to a node the page does not have is still reported. See [schema/faq](https://docs.squirrelscan.com/rules/schema/faq).
- The sitemap `lastmod` checks (`crawl/sitemap-lastmod-drift`, `crawl/sitemap-lastmod-churn`) and the cloaking probe read dates outside the W3C format more carefully. A time range such as `Sep 10 2024 12:00-14:00` used to be read as 12:00 at offset -14:00, and a value with a time range like that is now not read. An overnight range such as `22:00-02:00` cannot be told from a time and its offset, and still reads as one. A local time that daylight saving skips, such as `2024/03/10 02:30`, now reads as written on every machine. It used to come out an hour off on a machine in a zone that skips it.
- The XML report `squirrel audit` writes now states the scan scope, as the other formats do. Inside `<site>`, `<scan-scope origin="cli" crawled="42" max-pages="100" capped="false"/>` says where the audit ran, how many pages it crawled, the page limit in force and whether that limit stopped the crawl. `requested-max-pages` is added when the requested limit was lowered. A report from before scan scope existed renders as before. See [Reports](https://docs.squirrelscan.com/reports).
- An entity map published from the CLI that has more edges than the publish cap (1,500) now keeps the edges between its best-ranked entities. It used to keep the first 1,500 in alphabetical order, which left late-alphabet entities unconnected. A dangling reference ranks with the entity that makes it, so a problem entity's dangling edges are kept with it.

### Docs

- The README and the docs home page carry one feature list, in the same order, each item linked to its page. The rules configuration page lists all 22 rule categories, the content rules page drops the retired content quality score, and the dashboard audit settings page no longer says only owners and admins can change them.
- The cloud firewall, crawler and crawl settings pages say that cloud browser renders send a website's custom request headers, pinned to the rendered page's own origin, so a gated site no longer needs rendering turned off. A signed-in CLI audit's cloud renders still never carry `-H` headers.
- The XML examples in the docs match what the renderer writes.
- The docs check now fails on dead internal links, dead `#anchors`, missing anchors that other pages link to, and rule Options rows with an `unknown` type or `undefined` default, and the dead anchors it found are fixed.

## v0.0.116 (2026-10-16)

A release about link results and local sites. Cloudflare email-protection links no longer count as broken links, a public page's leftover link to a local-only name is flagged again, a `.test` or `.local` site typed without a scheme is audited over http, and the external link check shows its progress as it runs.

### Changed

- The external link check now reports its progress while it runs, so the CLI's "Checking external links" progress counts up as links are answered, where before it showed no count until the check ended. The check can also be given a time budget, which squirrelscan's cloud audits use. Links still unanswered when the budget runs out, or when one request takes too long, are reported as **Not checked** with reason `external-links-out-of-time`, never as broken, and the audit completes. See [links/broken-external-links](https://docs.squirrelscan.com/rules/links/broken-external-links#which-audits-check-external-links).
- The notice a CLI audit prints when some external links could not be verified from your machine now says what gets them checked by squirrelscan's cloud link checker: a signed-in Surface or Full audit, at 1 credit per link it checks (at most 1 per page). Signing in alone is not enough, since a Quick audit checks links from your machine either way. A signed-in Quick audit now gets the notice too, naming `--level surface`. The `--external-links` help no longer suggests that some level skips external links. See [Link checking](https://docs.squirrelscan.com/guides/link-checking#checking-links-from-the-cli-without-signing-in).

### Fixed

- `links/broken-links` no longer reports Cloudflare email-protection links as broken. With Cloudflare's Email Address Obfuscation on, every `mailto:` link and every email address in a page's text becomes a link to `/cdn-cgi/l/email-protection`, which answers an error when requested, so a site with an address in its footer had one broken link per address, sourced from every page. These links are email addresses, not pages: the crawl, the internal link check and the external link check never request them, and they are read as the `mailto:` links they stand for. The `broken-links` row's `details.emailProtectionLinks` says how many were left out. Other `/cdn-cgi/` links, such as image resizing URLs, are still checked. See [links/broken-links](https://docs.squirrelscan.com/rules/links/broken-links).
- A public page's link to a local-only name, such as a leftover `http://myapp.test/` from a CMS preview, stands out again. Since 0.0.114 the external link check does not request a `.test`, `.example` or `.invalid` name, or one under `.localdomain` or `.home`, and lists it as info where it used to count as a broken link. `content/dev-leakage` now warns about them as a new `local-name` kind: names under `.test`, `.example`, `.invalid`, `.local`, `.lan`, `.internal`, `.localdomain`, `.home` and the other local-only zones, and single-label hosts such as `intranet`. `.onion` and `.alt` names are not included. An audit of a local site such as `myapp.test` skips the rule, so its links to other local names are not reported. `reliability/broken-forms` likewise reports a form that posts to one of these names as `non-production-form-action`, without sending it, unless the audited site is itself local. See [content/dev-leakage](https://docs.squirrelscan.com/rules/content/dev-leakage).
- `squirrel audit myapp.test`, typed without a scheme, now audits `http://myapp.test/` instead of `https://myapp.test/`. Laravel Valet and Herd serve `.test` sites over plain http unless the site is secured, so the audit used to fail to connect. Every host the CLI treats as local or private now defaults to `http://` the way `localhost` and private addresses already did: `box.local`, `nas.lan`, `db.internal` and the other local-only names. A public host still defaults to `https://`, and a scheme you type is kept. See [Local audits](https://docs.squirrelscan.com/guides/local-audits-cli#local-and-private-hosts-stay-local).
- `a11y/aria-dialog-name`, `a11y/aria-command-name`, `a11y/aria-input-field-name`, `a11y/aria-labels` and `a11y/form-labels` no longer report controls that are out of the accessibility tree, as `a11y/button-name` already does. That covers a control with the `hidden` attribute or `aria-hidden="true"`, an inline `display: none` on it or an ancestor, an inline `visibility: hidden` on it, or a control inside a closed `<dialog>` or an unopened `popover`. A closed modal marked `aria-hidden="true"` no longer counts as an unnamed dialog. A control an inline style may hide in a form squirrel does not read exactly is reported as unconfirmed, a warning, not a failure. A closed native `<dialog>` is still checked, since pages open it with script. Hiding by `<style>` blocks and stylesheets is not read yet, so a control hidden only by a class rule is still reported. See [a11y/aria-dialog-name](https://docs.squirrelscan.com/rules/a11y/aria-dialog-name).

## v0.0.115 (2026-10-15)

Quick audits in the CLI now check the links that leave your site, as Surface and Full already do. At Quick they are checked from your machine and the link checks cost no credits. `squirrel audit --offline` stops checking anything on another site, and the inbound-link rules stop flagging the page a crawl starts on. Cloud audit defaults are unchanged in this release.

### Changed

- **Quick audits in the CLI check external links too.** Every audit level now checks the links that leave your site, Quick included.
  - A Quick audit checks them from your machine, signed in or not, and the link checks cost no credits.
  - A Quick audit now also requests the pages your site links to on other sites, signed out included, so it can take a little longer.
  - Skip them with `--no-external-links` or `[external_links] enabled = false`. `--offline` still skips them.
  - Cloud audits keep their current link check settings for now. Any change to the cloud defaults will be announced separately.
  - See [Link checking defaults](https://docs.squirrelscan.com/rules/links#link-checking-defaults).
- `links/broken-external-links` no longer calls every link it could not verify "blocked by WAF". Many are not a firewall: a timeout, a CDN error page or a 404 waiting for its confirming check lands in the same list. The row now reads `{count} external link(s) could not be verified - status unverifiable`, and each item reads `(unverified)`, with a vendor added when the checker named one. The check name, `waf-blocked-external-links`, is unchanged. See [broken external links](https://docs.squirrelscan.com/rules/links/broken-external-links).

### Fixed

- `squirrel audit --offline` no longer status-checks anything on another site: the third-party scripts, stylesheets and fonts the pages load, and sitemap URLs on another site, are left alone. `reliability/broken-resources` reports the third-party resources as not measured on an offline run, and `crawl/sitemap-4xx` says how many sitemap URLs on another site it skipped. Requests to the audited site can still end up on another host when the site sends them there: a page or asset redirect, or a sitemap that robots.txt lists on another host. See [audit](https://docs.squirrelscan.com/cli/audit).
- `links/orphan-pages`, `links/weak-internal-links` and `links/no-contextual-inbound` no longer report the page the crawl started on. When a site's root redirects to a deeper page (`/en/`, or a sign-in page), the redirect leads there, and often no link does, or only the logo in every header does, so the site's front door read as a page with too few incoming links. `integrity/orphan-page` already exempted it. See [links/orphan-pages](https://docs.squirrelscan.com/rules/links/orphan-pages).

## v0.0.114 (2026-10-15)

A pricing correction, and a release about trusting your link results. Version 0.0.113 said a signed-in audit's link checks were free. For the links the cloud checks, that was wrong, and this release puts it right: a signed-in audit now pays for its cloud link checks the same way a cloud audit does. Links squirrel checks on your machine stay free, and so do internal links. Beyond pricing, a link that meets a sign-in or bot wall is listed as unverifiable instead of broken, broken internal links say exactly what each audit covered, an audit of a site on your own network keeps what it finds there on your machine, and `squirrel analyze` fetches what its rules read the same guarded way `squirrel audit` does.

### Pricing

- A signed-in audit pays for its cloud link checks: 1 credit for each distinct external link the cloud's link checker answers, an unverifiable answer included, at most 1 per page of the audit's page limit, and only at the levels that send external links to the cloud (surface and full, or a custom level with cloud checks and external links on). Version 0.0.113 said these checks were free; they are not.
  - Still free: a link the cloud can't answer in time, which squirrel checks on your machine; internal links; and every link in a signed-out audit. A quick audit with `--external-links` checks its links on your machine and pays nothing for them.
  - Each page of the audit's page limit now reserves its link check, so the same `max_credits_per_audit` covers fewer pages, and starting a signed-in surface or full audit needs 1 more credit than before. The pre-audit estimate and the page cap fitted to your balance include the link checks. `squirrel credits` and the low-balance messages state the price, and the first signed-in audit that checks external links after you update prints a one-time notice. Skip the checks with `--no-external-links`.
  - An audit that can't register a run, such as one signed in with an organization API key, checks its links on your machine and pays nothing for them.
  - Older versions keep free cloud link checks until 2026-11-12. From then, they check their links on your machine until you run `squirrel self update`.
  - See [Credits and pricing](https://docs.squirrelscan.com/cloud/credits).

### Security

- An audit of a site on a private network (`localhost`, a private address, a `.local` name) no longer reads or writes the external link cache that every audit on your machine shares. A later audit of a public site could otherwise be answered from that cache about a public name that resolves to a private address. Results cached by earlier versions are not reused, so each link is checked again once after you update.
- No audit sends the cloud's link checker a link whose URL names a private or local host (a private IP address, `localhost`, a `.local` or single-label name). squirrel checks those itself. When the cloud declines a link because it, or a redirect it leads to, is on a private address, that is never reported as a broken link.
- `squirrel analyze` fetches the assets its rules read the way `squirrel audit` does. Its own copy of that step followed a script's redirects without checking where they led, so a script that redirected to a cloud metadata address led it to request that address. Every asset and link check, and every redirect those follow, is now held to the audit's rules. `analyze` also checks the internal links the crawl did not fetch, uses the crawl's own scope and page limit rather than the `squirrel.toml` in your current directory, and sends none of that file's custom request headers. It now also fetches fonts, preloaded scripts and web app manifests, status-checks third-party scripts, stylesheets and fonts while `reliability/broken-resources` is on, and no longer caches scripts between runs. See [analyze](https://docs.squirrelscan.com/cli/analyze).

### Changed

- A link checked from your own machine that meets a wall is listed as unverifiable, not broken. That covers a sign-in or bot wall (401, 403, 405, 406, or LinkedIn's 999), a challenge page served as a 503, and a site that never answers in time. Most of these used to be counted as broken, so a signed-out audit's broken link list was mostly links that work in a browser. They are now listed under `waf-blocked-external-links` in `links/broken-external-links`, and `links/dead-links` no longer counts them. A real 404 or 410, a plain 503, a domain that does not exist and a refused connection are still broken, and so are a storage bucket's 403 for a missing file, an HTTP sign-in prompt and a 405 that allows no GET. Walls and timeouts are no longer cached, so the next audit asks again, and one an earlier version cached as broken is checked again. A signed-out audit with unverifiable links says so and suggests `squirrel auth login`, since the cloud's link checker can usually get a real answer. See [links/broken-external-links](https://docs.squirrelscan.com/rules/links/broken-external-links).
- `links/broken-links` says what it covered on every row, the failing one included: how many internal link targets the pages link, how many the internal link check got an answer for, how many nothing fetched, and why (past the `internal_links.max_targets` limit, skipped by design, not trusted, or no answer). Comparing two audits can then tell a link that was fixed from one the later audit did not check. `squirrel report --diff` leaves these counts out of each broken link, so a change in coverage alone no longer marks every broken link as changed. A link that only a rate-limited page carries is no longer requested, or counted as skipped or past the limit. See [links/broken-links](https://docs.squirrelscan.com/rules/links/broken-links).
- Names under the reserved `.test`, `.example` and `.invalid` zones, and under `.localdomain`, `.home`, `.onion` and `.alt`, count as local hosts, like `.local`. An audit of a Laravel Valet or Herd site such as `myapp.test` is treated as an audit of your own machine: no publish, no cloud render, the delivery rules (such as HTTPS and caching) skipped, and its links to other local names checked from your machine. On a public site's audit, a link to one of these names is not requested and is listed as `refused-external-links` instead of broken. See [Local audits](https://docs.squirrelscan.com/guides/local-audits-cli#local-and-private-hosts-stay-local).

### Fixed

- `links/broken-links` keeps the crawl's answer for a linked page the crawl fetched but does not grade as a page. A PDF that loaded no longer counts as an unchecked target, so a site that links its own PDFs can read as fully checked, and one that answered 404 is still broken. A linked page that answered the crawl with rate limiting is listed in `rate-limited-links`, and one that answered with a bot-wall challenge in `refused-links`. See [links/broken-links](https://docs.squirrelscan.com/rules/links/broken-links).
- `integrity/orphan-page` no longer reports the page the crawl started on as a hidden page. A site whose root redirects to a deeper page, such as `/en/` or a sign-in page, had that landing page read as hidden, and as a likely injected page when it also carried a page-level signal. The opt-in cloaking probe no longer picks it either. See [integrity/orphan-page](https://docs.squirrelscan.com/rules/integrity/orphan-page).
- `crawl/sitemap-valid` reads a sitemap whose root uses a prefix bound to the sitemap namespace, such as the `ns0:urlset` that Python's ElementTree writes by default. It used to report an unknown sitemap format and read none of its URLs. A prefixed sitemap index reads too. See [crawl/sitemap-valid](https://docs.squirrelscan.com/rules/crawl/sitemap-valid).
- The sitemap date checks read every date as the period it names, the same way on every machine. A date with no time is the whole day, a datetime with no zone is read in UTC, and a date that is not a real date is left out instead of guessed at. `crawl/sitemap-lastmod-drift` no longer warns that a `lastmod` of `2024-09-10` is 253 days ahead of a page dated `2024`, `crawl/sitemap-lastmod-churn` counts the day a `lastmod` was written in its own zone and says when most of a sitemap's lastmods can't be read, and the cloaking probe stops treating pages dated only with this year as old two weeks into the year. See [crawl/sitemap-lastmod-drift](https://docs.squirrelscan.com/rules/crawl/sitemap-lastmod-drift).

## v0.0.113 (2026-10-15)

A safety and accuracy release. The external link check no longer requests links that are actions or carry a credential, such as one-click unsubscribe links, magic sign-in links and signed downloads, and every request it sends, redirect hops included, goes only to a public address (or a private one when the audited site is private), never to a link-local or cloud metadata address. `squirrel audit`'s asset checks can no longer be pointed at a cloud metadata service, the GraphQL probes no longer let a compressed answer inflate past their read limit, and an audit now closes each connection once it has read what it needs, so an endless body no longer keeps downloading. Sitemap dates, bot-protection names and a dozen rules report more accurately too.

### Security

- The external link check no longer requests third-party links that look like actions or carry a token. Examples are a newsletter's one-click unsubscribe link, a magic sign-in link or a signed download URL, where the URL itself is the credential and a request can use it up.
  - It uses the internal link check's rules (action words, token-shaped values, keys such as `token` or `sig`) and skips links whose text is plainly an action ("Log out", "Unsubscribe").
  - A signed-in audit does not send these links to the cloud's dead-link check either.
  - `links/broken-external-links` lists them in a new info check, `not-requested-external-links`, with tokens masked. They are never reported as working or broken, and they do not count against `max_links`.
  - When squirrel checks a link itself it now follows redirects by hand, so a short link that redirects into one stops at the redirect.
  - Every request and redirect hop goes only to a public address (private ones too for an audit of a private site), never to a link-local or cloud metadata address, and connects to the address it checked.
  - See [What the external link check never requests](https://docs.squirrelscan.com/configuration/external-links#what-the-external-link-check-never-requests).
- The internal and external link checks also skip three kinds of link they used to request.
  - A server-script extension (such as `.aspx`, `.php`, `.jsp` or `.do`) no longer counts as a word, so `/MyAccountLogOut.aspx` reads as the four-word sign-out it is. Any other action word is read the same way (`/delete-your-account.php`, like `/delete-your-account`).
  - Log out, log off and sign out now count in a path segment of five words (`/my-account-log-out-now`). A longer slug that only mentions signing out (`/blog/how-to-log-out-of-every-device`) is still checked.
  - A link with a credential in its query string is never requested: a key such as `api_key`, `x-api-key`, `pwd`, `session_id`, `accesstoken`, `authorization`, `jwt`, `x-amz-credential` or `x-goog-credential`, in any case, with `-`, `_` and `.` ignored, or in brackets (`config[api_key]`, `pwd[0]`).
  - A not-requested link listed in `links/broken-external-links` now has a path segment holding an email address masked, where `/unsubscribe/user@example.com/…` used to show the address. An asset name such as `logo@2x.png` is kept.
- External links refused for their address are now listed in `links/broken-external-links` as `refused-external-links` instead of silently left out, and never counted as working or broken. That covers a link-local or cloud metadata address on any audit, and a private or loopback one on a public site's audit.
  - A link refused on its URL alone is not counted as checked: it takes no slot under `max_links`, is not answered from the link cache (where an audit of a private site may have stored a verdict for the same URL), and is not sent to the cloud's dead-link check.
  - A re-audit no longer reports an old verdict for an external link this audit did not check.
- `squirrel audit`'s asset checks can no longer be pointed at a cloud metadata service.
  - A stylesheet, script, image, font, PDF or sitemap URL on the audited site is refused at the hop, before anything is sent, when it redirects to a link-local address (`169.254.0.0/16`, `fe80::/10`) or a metadata hostname, or sits on a subdomain outside the hosts the crawl itself requests whose name points at one.
  - The hosts the crawl itself requests are requested as before, so an audit of `localhost`, a LAN address or a `.local` name still loads its own assets.
  - A sitemap URL on another host is checked without your [custom request headers](https://docs.squirrelscan.com/configuration/crawler#headers). They used to go to whatever host a sitemap listed, Web Bot Auth signatures and `Authorization` included.
- The GraphQL probes behind `security/graphql-introspection` and `security/graphql-get-mutations` no longer let a site answer with a compression bomb.
  - Their requests went out with the runtime's own decompression on, and Bun inflates a gzip or brotli body in full as it arrives, before the probe's read limit applied. A probed endpoint could cost an audit gigabytes of memory.
  - They now fetch with that decompression off, like every other request an audit sends, and decompress the answer no further than the probe's limit (1 MB for introspection, 64 KB for the mutation probe).
  - Each probe also closes its connection once its answer is read, where an endless answer used to keep downloading until the 10-second timeout.
  - Findings are unchanged. See [security/graphql-introspection](https://docs.squirrelscan.com/rules/security/graphql-introspection).
- `integrity/brand-impersonation` and `integrity/fake-auth-overlay` no longer lose a signal to how a page's markup is spaced.
  - An off-brand "Sign in with Google" link right after `<h1>Welcome</h1>` used to read as `welcomesign in with google`, so the sign-in cue was missed and a correlated overlay dropped from fail to info.
  - The cues are now also read from element-separated text, with invisible characters removed and whitespace collapsed, so a newline, `&nbsp;`, a `<br>` or a zero-width space inside a link's label of up to 300 characters no longer hides it either. A longer label is read as before, lowercased only.
  - For `integrity/brand-impersonation`, a link whose own label says sign in or log in now counts as a credential affordance, like a password field.
  - See [integrity/brand-impersonation](https://docs.squirrelscan.com/rules/integrity/brand-impersonation).

### Changed

- A signed-in audit's link checks are free, a firewall-blocked link included: [Credits and pricing](https://docs.squirrelscan.com/cloud/credits#pricing) no longer lists a 2-credit charge for one. At the surface and full levels, a signed-in audit's external links go to the cloud's dead-link check, and any link it leaves unanswered is checked on your machine.
- A signed-in audit no longer waits out a busy dead-link service batch by batch. squirrel sends the service up to 200 external links at a time, and any link left out of a reply is checked locally. When a reply answers none of its links, squirrel now stops asking and checks the rest locally straight away. Before, it sent every remaining batch and waited on each, about 100 seconds on a site with 1,000 external links. See [links/dead-links](https://docs.squirrelscan.com/rules/links/dead-links).

### Fixed

- An audit no longer goes on downloading a response it is done with.
  - Bun keeps receiving the rest of a body it has stopped reading until the request is aborted, and most of squirrel's requests only cleared their timeout. A site answering with an endless body kept the connection open, and kept sending, after squirrel had moved on, in most cases until the audit ended.
  - That covered the reads with a size limit (robots.txt, sitemaps, `llms.txt` and the other root files, scripts, the external link check's look at a 403 page, the soft-404 and cloaking re-fetches, plain-HTTP page fetches in an audit that uses cloud rendering) and the status checks that drop a body unread (external link checks, asset checks, link target checks, the `reliability/broken-forms` probes, the reachability check of a localhost site).
  - squirrel now closes each connection as soon as it is done with it. What an audit reads is unchanged.
- A sitemap with a bare-year `<lastmod>2024</lastmod>`, which the W3C Datetime format allows, is now read. `crawl/sitemap-valid` used to report the whole file as an error starting `Parse error: entry.lastmod?.trim is not a function`, and none of its URLs were read.
  - Sitemap values are now kept as the text the file wrote, and a bad entry costs only itself, except that a raw `<` reads as an unclosed tag and can hide the entries after it.
  - An entry whose `<loc>` holds markup, a raw `<`, or appears twice is skipped and counted (`N <url> entries skipped: <loc> is not a single text value`), and the text around markup is never read as the URL.
  - A `<lastmod>`, `<changefreq>` or `<priority>` like that is dropped and its URL kept (`N <lastmod> values ignored: not a single text value`).
  - See [crawl/sitemap-valid](https://docs.squirrelscan.com/rules/crawl/sitemap-valid).
- `crawl/sitemap-lastmod-drift` and `crawl/sitemap-lastmod-churn` read a `lastmod` of just a year or a month (`2024`, `2024-09`, both valid W3C Datetime values) as that whole year or month, not its first day.
  - A year-stamped sitemap used to look months behind every page dated later that year (`lastmod 2024 vs dateModified 2024-09-10 (253 day(s))`), and churn reported a day the sitemap never wrote.
  - Drift is now measured from the nearer end of the period, and churn leaves such values out of its sample.
  - Churn's "too small to judge" message counts them: a sitemap with only a few lastmods, all years or months, used to read `Only 0 sitemap URL(s) carry a lastmod`.
  - See [crawl/sitemap-lastmod-drift](https://docs.squirrelscan.com/rules/crawl/sitemap-lastmod-drift).
- `links/broken-links` names the real reason in its Not checked line.
  - When the internal link check answered some targets and skipped others as actions, token links, out of the crawl scope or disallowed by robots.txt, the line said it `status-checked only the N most-linked targets` and told you to raise `internal_links.max_targets`, even with nothing over the limit.
  - The line now names the cause that applies, gives a count for each when there are several (past the limit, skipped, not trusted, no answer), and suggests raising `internal_links.max_targets` only when the limit left targets out. The check's `details.notFetched` carries the counts.
  - See [links/broken-links](https://docs.squirrelscan.com/rules/links/broken-links).
- With cloud link checking (signed in), a link the checker could not verify is listed with the firewall-blocked links as `status unverifiable`, never as broken. That covers a timeout or failed connection from the checker's network, a firewall refusal, and a 404 waiting for its confirming second check. Before, a timeout was counted as a broken link and a refused link was left out of the report. See [links/broken-external-links](https://docs.squirrelscan.com/rules/links/broken-external-links).
- Bot protection is named more accurately.
  - The vendor's own cookie names now count (Cloudflare's `__cf_bm`, DataDome's `datadome`, HUMAN's `_px3`, Kasada's `KP_UIDz`, Akamai Bot Manager's `_abck`, Imperva's `incap_ses_*`, AWS WAF's `aws-waf-token`), names only, never values.
  - A vendor behind a CDN is named over the CDN, so a DataDome block served through Cloudflare reads as DataDome.
  - A site on CloudFront, API Gateway or Lambda is no longer reported as behind AWS WAF from those services' own headers: only AWS WAF's action header, cookie or challenge script, or CloudFront's "Request blocked" error page, count.
- `eeat/privacy-policy`, `eeat/about-page` and `eeat/contact-page` no longer tell you to create a page your pages already link to.
  - When the crawl did not fetch the policy, because its path is excluded (`/policies/**` on a Shopify storefront) or the page limit came first, `eeat/privacy-policy` now reports `Privacy Policy linked but not crawled` as info. It warns `Privacy Policy link returns N` when the internal link probe saw that link answer a 4xx or 5xx other than 401, 403 or a rate limit, and it still warns `No Privacy Policy page found` when nothing links to a policy.
  - The About and Contact rules report `About page linked but not crawled` and `Contact page linked but not crawled` (or `About page link returns N`, `Contact page link returns N`), recognising the link by its path only.
  - All three count only links to the same host, so a footer link to another site's `/about`, or to reCAPTCHA's `policies.google.com/privacy`, never stands in for a missing page.
  - No extra requests are made. See [eeat/privacy-policy](https://docs.squirrelscan.com/rules/eeat/privacy-policy).
- `perf/critical-request-chains` and `perf/font-delivery` count only the CSS `@import`s a browser fetches. An `@import` inside a comment (`/* @import url(a.css); */`), a string or a `url()` no longer counts as a network request, and neither does one after another rule or inside `@media`, which a browser ignores.
- `content/placeholder-media` no longer reports a 1x1 inline `src` as a blank pixel when the image sits in a `<picture>` whose `<source srcset>` names a real image: the browser shows the source, so the `src` is a stub.
- `local/nap-consistency` no longer reads a button label as part of a phone number's format. A `tel:` link showing `+49 (0)6061 630 980 0` with `Jetzt anrufen` on German pages and `Call now` on English ones was reported as one number written two ways. Only the number's own characters (digits, `+`, parentheses, `.`, `/`, `-` and spaces) are compared now, and a genuinely different rendering such as `060616309800` still warns. See [local/nap-consistency](https://docs.squirrelscan.com/rules/local/nap-consistency).
- `schema/rating-scope` no longer warns that a rating is not visible when the page prints it in elements with no whitespace between them. `<h3>Customer rating</h3><p>5/5</p>` used to read as `Customer rating5/5`, where no rating phrase matched. The rule now also searches the page text with a space at every element boundary, so glued and spaced markup get the same verdict. See [schema/rating-scope](https://docs.squirrelscan.com/rules/schema/rating-scope).

## v0.0.112 (2026-10-13)

Seven new rules, and a new category to hold two of them. squirrelscan now ships 308 rules across 22 categories. The new **Reliability** category catches the things that look fine until a visitor needs them: a deleted script bundle behind a page that still answers 200, or a form that quietly loses every submission. Also new: broken in-page anchors, `security.txt` and version-leaking headers, the web app manifest, and a misspelling check with its own MIT-licensed word list. The new checks that request other hosts go through a new egress guard, so a page cannot point squirrel at your own network.

### Added

- New **Reliability** category, in the Performance score group, with its first rule, `reliability/broken-resources`. A page can answer 200 while the script or stylesheet it depends on returns 404 or 500, usually because a deploy deleted the hashed bundle that cached HTML still references.
  - A first-party script or stylesheet that answers 4xx or 5xx is an error. First-party means the same registrable domain as the site, so `cdn.example.com` counts for `www.example.com`.
  - A third-party file, a font or a network failure is a warning.
  - A 429, 430, 503 with `Retry-After` or a WAF challenge is recorded as unverified, never as broken.
  - One finding per URL lists every page that references it.
  - A fetch the time budget skipped or a cap dropped is noted as a partial check, and the pass says how many resources it checked.
  - Third-party files get a status-only check each: `HEAD` first, a `GET` only when the `HEAD` fails or answers 400 or above, and no body read. That is at most 50 per kind per audit, and only while the rule is enabled. These requests carry none of your custom request headers and go through the egress guard (see Security below).
  - See [reliability/broken-resources](https://docs.squirrelscan.com/rules/reliability/broken-resources).
- New rule `reliability/broken-forms`: a form can look perfect and still lose every submission.
  - A field with no `name` is never sent (warning).
  - A first-party action the crawl found 404 or 410 is an error.
  - An action on a staging, preview or localhost host, or a `mailto:` action, warns. On a localhost or private-network audit those hosts are the site's own and are not reported; on a preview deployment only localhost and private-IP actions are.
  - An action the crawl did not fetch is probed only at the `active` or `aggressive` probe level, at most once per endpoint (25 per audit, 10 per site, the site's own first). The probe sends `HEAD`, and a `GET` only when the `HEAD` is refused (405 or 501) or fails, never `POST`. It carries no cookies or custom headers and follows no redirects. A third-party action is probed only when the audit checks external links and only on public addresses; a same-site action only on the site's own hosts.
  - A 404 to that probe warns that the endpoint may accept `POST` only.
  - See [reliability/broken-forms](https://docs.squirrelscan.com/rules/reliability/broken-forms).
- New rule `links/broken-anchors`: a link to `#pricing`, or to `/docs/setup#install` on another crawled page, whose target id is gone still loads, and the reader lands at the top of the page instead of the section.
  - The rule warns once per broken target and fragment, lists every page that links to it, and labels a broken skip link.
  - It matches the way the browser does: percent-decoded, case-sensitive, `id` or `<a name>`.
  - It leaves out `#`, `#top`, purely numeric fragments such as `#0`, hash routes and text fragments.
  - A link into an unrendered client-side page is recorded as unconfirmed rather than broken.
  - See [links/broken-anchors](https://docs.squirrelscan.com/rules/links/broken-anchors).
- Two new security rules.
  - `security/security-txt` checks for an RFC 9116 `security.txt` at `/.well-known/security.txt`, and the legacy `/security.txt`. It warns when the file is missing (404 or 410), when the path answers with the site's HTML catch-all page, when `Contact` or `Expires` is missing, and when `Expires` is not an RFC 3339 date-time, has passed, or appears twice. A 401, 403, 429 or 5xx is recorded as not checked, never as missing.
  - `security/version-disclosure` warns when `Server`, `X-Powered-By`, `X-AspNet-Version`, `X-AspNetMvc-Version` or `X-Generator` names a software version (`Apache/2.4.41`, `PHP/7.4.3`), one finding per value listing every page it was seen on. A product name alone (`Server: nginx`) is fine. On pages stored by an earlier version only `Server` is checked; re-run with `--refresh` for the rest.
  - See [security/security-txt](https://docs.squirrelscan.com/rules/security/security-txt) and [security/version-disclosure](https://docs.squirrelscan.com/rules/security/version-disclosure).
- New rule `mobile/web-app-manifest`: the manifest a page links (`<link rel="manifest">`) sets the home-screen icon, name and splash colours, and nothing shows on a desktop browser when it rots.
  - The rule fetches each same-site manifest once, however many pages link it, and its same-origin icons.
  - A manifest that answers 4xx or 5xx, or is not valid JSON, is an error.
  - These are warnings: a wrong content type; a missing `name` (and `short_name`), `start_url` or `display`; a missing 192px or 512px PNG icon; a broken icon, or one whose real size differs from its declared `sizes`; a hex `theme_color` that differs from the pages' hex `theme-color`.
  - Redirects off the site, rate limits and WAF challenges are recorded as not checked.
  - See [mobile/web-app-manifest](https://docs.squirrelscan.com/rules/mobile/web-app-manifest).
- New rule `content/common-misspellings`: every word on English pages (`<html lang="en">`) is looked up in a bundled list of known misspellings (`recieve` for `receive`), and doubled function words such as "the the" are flagged.
  - A misspelling in a title, meta description or heading is a warning. One in body copy, and a doubled word, is info-level advice, which reports do not list yet.
  - Each finding names the correction, the page count and example pages with context.
  - Code, URLs, emails, ALL CAPS, other languages, British or American variants, and names (a word the page capitalises mid-sentence) are left alone. `ignore_words` takes your brand spellings.
  - The list of about 520 misspellings was written for squirrelscan and is MIT licensed.
  - See [content/common-misspellings](https://docs.squirrelscan.com/rules/content/common-misspellings).

### Security

- The new checks that send requests beyond the crawl go through an egress guard: the third-party status checks of `reliability/broken-resources`, the form action probes of `reliability/broken-forms`, and the manifest and icon fetches of `mobile/web-app-manifest`, which are held to the site's host and its subdomains on every redirect hop.
  - The guard checks the address before every hop, so a public URL that redirects to a private one is refused before the private hop is sent.
  - On a public site only public addresses are allowed, except the audited origin itself, which the crawl already requests. A private, loopback, link-local, CGNAT or reserved address, a name that is not public by itself (`localhost`, `*.internal`, a dotless host), and a name that resolves to such an address are all refused.
  - A site addressed by a private IP or a local name (`localhost:3000`, `192.168.1.10`, `nas.local`) may reach private hosts, never link-local or cloud metadata addresses.
  - Each guarded request connects to the address that was vetted, so DNS rebinding cannot swap it between the check and the request.
  - The third-party status checks and the form probes carry no cookies and none of your custom request headers or Web Bot Auth headers. Manifest and icon fetches stay on the site's host and its subdomains and carry your custom request headers, like the other same-site asset checks.
- Known limit: your custom request headers still go to subdomains of the audited host, not only the audited host itself (auditing `example.com` sends them to `cdn.example.com` too). Limiting them to the audited origin is planned.

### Docs

- The docs and README count 22 categories, and their per-category rule counts add up to 308. The dashboard crawl settings and the MCP pages describe the internal link checks setting and the `internal_links` and `external_links` switches.

## v0.0.111 (2026-10-13)

Broken links have nowhere left to hide. Every audit, Quick included, now status-checks the internal link targets its crawl did not fetch, so a linked 404 shows up even when it is not in your sitemap or sits past the page budget. External links stay opt-in at Quick, and there are new flags for both.

Behaviour changes:

- **squirrel sends requests it did not send before.** After the crawl, every audit sends a status-only `HEAD` to each internal link target the crawl did not fetch: up to 200 per audit, the links on the most pages first. Before those, it sends one `HEAD` to the audited URL, to see whether the server answers `HEAD` properly. These requests send no cookies, credentials or custom request headers, and never go to a link that looks like an action (log out, unsubscribe, delete, add to cart) or carries a token. Switch them off with `--no-internal-links` or `[internal_links] enabled = false`.
- **Expect new `links/broken-links` findings**, and Links scores that move with them: Quick audits now find linked 404s their sitemap does not list, and Surface and Full audits find broken pages past their page budget.
- **"Not checked" is narrower.** In 0.0.110 a Quick audit reported every internal link target it did not fetch as Not checked. Now that only covers the targets the status check did not answer: over the limit, outside the crawl scope or robots.txt, an action or token link, no answer, or a site whose `HEAD` answers cannot be trusted.
- **External links:** which levels check them by default does not change. Surface and Full do, and Quick does not unless you pass `--external-links`. An audit that checks them now requests at most its page budget or 200 distinct external links, whichever is more.

### Changed

- Internal link checks run at every audit level, Quick included. Each internal link target the crawl did not fetch gets a status-only `HEAD` request, or a one-byte `GET` when the server answers `HEAD` with 405 or 501.
  - The check covers up to 200 targets per audit, the links on the most pages first, inside the crawl scope and, when the crawl respects it, robots.txt. Change the limit with `[internal_links] max_targets`.
  - It is free: no page is added, rendered or charged.
  - A target that answers with 401 or 403 is recorded as unverifiable in an info-level `refused-links` check, never as broken. Reports do not list info checks yet.
  - See [Link checking defaults](https://docs.squirrelscan.com/rules/links#link-checking-defaults).
- The internal link check is built not to change anything on the site.
  - It never requests a link that looks like an action (log out, unsubscribe, delete, confirm, add to cart) or carries a token. It re-checks every redirect hop against the same rules, and it sends no cookies, credentials or custom request headers.
  - On a site that answers `HEAD` with an error on the audited URL, the targets' errors are not trusted, so they are never reported as broken.
  - These rules are a careful default, not a guarantee. A site that changes state on `GET` requests to links that read like pages should switch the check off with `--no-internal-links`.
  - See [What the internal link check never requests](https://docs.squirrelscan.com/configuration/external-links#what-the-internal-link-check-never-requests).
- An audit that checks external links now requests at most its page budget or 200 distinct external links, whichever is more, the links on the most pages first. The rest are listed as **Not checked** (reason `external-links-over-cap`). Only sites that link out to more than that see a difference. Change the limit with `[external_links] max_links`.

### Added

- `--external-links` checks external links for one run at any level, Quick included, and `--no-external-links` skips them. `--no-internal-links` switches the internal link check off.
  - `--external-links` cannot be combined with `--offline` or `--no-external-links`, and it overrides `[external_links] enabled = false`.
  - At Quick it makes the audit custom, `custom (quick + external_links on)`.
  - All three are in the shell completions.
- The local MCP server's `audit_website` tool takes `externalLinks` and `internalLinks` switches. `offline: true` with `externalLinks: true` is refused, as on the command line.

## v0.0.110 (2026-10-12)

A small release with two fixes worth having. A site that answers with compression bombs no longer eats gigabytes of your memory while squirrel crawls and checks it: squirrel now decodes compressed responses itself, as it reads them, and stops at each read's size limit. And a Quick audit stops telling you your links are fine when it never checked them: those checks now say **Not checked**, with what to run instead.

Behaviour changes:

- `links/broken-external-links` and `links/broken-links` report **Not checked** instead of a pass when they did not run. A Not checked result is left out of the score, and the JSON report gains a `notChecked` list when there is one. A Quick audit's Links score can drop a few points where the empty passes used to pad it.
- squirrel now decodes compressed pages and the other responses listed below itself (sitemaps already had their own reader). A response sent as `x-gzip` or an upper-case `GZIP` is now decoded, where it used to be read as raw bytes. A gzip body made of several members is read to the end of its first member, as browsers read it, where the previous release read every member. A page body that does not decode is still recorded as a decode failure, and the message now gives the decoder's reason.

### Fixed

- A compressed page, root file or checked resource that inflates to gigabytes no longer exhausts memory. The runtime could inflate a `Content-Encoding` body in full before squirrel read it, even when squirrel read it under its size limit, cancelled it unread or discarded it with a redirect. In our test, an audit of a four-page site whose page, redirect, robots.txt and llms.txt were each a 1 GiB bomb (sent as about 1 MB of compressed data) peaked at 1.8 to 2.8 GB of memory on the previous releases.
  - These requests now turn the runtime's decoding off, and squirrel decodes the body as it reads it, stopping at that read's limit: pages and redirects, robots.txt, llms.txt, the well-known and agent files, RSL licences, Markdown versions of pages, the reachability check, scripts, external links, and the soft-404 and cloaking re-checks. An asset's size is counted as its body streams by, without holding it. Sitemaps already turned the runtime's decoding off and capped what they read.
  - The same audit, run with this release's build, now peaks at about 275 MB, against about 150 MB for the same site without the bombs, and reports the same findings. The bomb page is cut at 10 MB, as before, which is where an uncompressed page over the limit is cut too.
  - These requests send the same `Accept-Encoding` as before, squirrel's decoder handles `gzip`, `deflate`, `br` and `zstd`, and bytes a server appends after a complete compressed body are still ignored. The decoding changes are listed under Behaviour changes above.
  - The CLI's script check now stops reading one byte past its size limit instead of downloading the whole script first, and an external link's 403 page is read up to 1 MB for bot-wall detection.
  - Per-request figures are in `benchmarks/2026-10-content-encoding-bombs.md`. See [Compressed responses](https://docs.squirrelscan.com/configuration/crawler#compressed-responses).
- A Quick audit no longer says your links are fine when it never checked them. Quick, `--offline` and `[external_links] enabled = false` do not request external links. Quick also does not follow internal links, unless the sitemaps give it nothing to crawl. Yet `links/broken-external-links` passed with "No external links found to check", and `links/broken-links` passed with "No broken internal links detected" when it had seen only the pages the crawl fetched.
  - `links/broken-external-links` now reports **Not checked** when external links were not checked. `links/broken-links` reports Not checked when the audit did not follow links and left internal link targets unfetched. Each comes with the reason and what to run instead.
  - The result appears in the console, text, Markdown and HTML reports, as `<not-checked>` in the LLM and XML reports, and as `notChecked` in the JSON report.
  - Not checked results are not scored. A broken target a Quick crawl does fetch, such as a 404 listed in the sitemap, is still reported. A Quick audit that fetched every internal link target and found none broken still passes `links/broken-links`.
  - See [Which audits can find a broken link](https://docs.squirrelscan.com/rules/links/broken-links#which-audits-can-find-a-broken-link).

## v0.0.109 (2026-10-12)

Published reports went on a diet. Whatever the size of the crawl, the report `squirrel` publishes is now a summary capped at 1 MiB: issues carry a sample of their pages and items plus the true counts, the score still comes from every check the audit ran, and the full detail stays on your machine. Heads up if a script or CI job runs it: `squirrel config validate` now checks `[rule_options]` and exits 1 on mistakes it used to wave through. Also in this release: `squirrel mcp` hands your agent the squirrelscan skills directly, Cloudflare pages with JavaScript Detections are no longer mistaken for bot challenges, gzip sitemaps get read, and a pile of rule fixes.

Thanks to @deniskern, whose reports are behind the gzip sitemap, `core/meta-title`, `core/charset`, `links/tel-mailto`, `a11y/aria-hidden-focus` and `a11y/button-name` fixes below.

### Added

- `squirrel mcp` serves the squirrelscan agent skills (`squirrelscan` 1.13 and `audit-website` 2.5) over MCP through the Skills extension (`io.modelcontextprotocol/skills`): `skills/list`, `skills/get` and every skill file through `resources/read`, each listed with its sha256 digest and size. A client that supports the extension gets the skills that match the server it connected to, with no separate install. See [Skills](https://docs.squirrelscan.com/cli/mcp#skills).

### Changed

- Behaviour change: `squirrel config validate` now checks `[rule_options]` and exits 1 when it finds a problem. It reports a table whose rule ID matches no rule, an option the rule does not declare, a value of the wrong type and an `enabled` that is not `true` or `false`, one `Invalid config:` line each, naming the table and the option. It used to print `Config valid` and exit 0 for all of these, so a `squirrel config validate && ...` step can now fail on a config that used to pass. `squirrel audit` runs the same check before it crawls: a wrong-typed option on a rule the audit runs stops it with `Error: [rule_options."core/meta-title"] min_length: ...` instead of failing after the crawl with a bare validation error, and the problems that change nothing are printed as warnings. The `config` subcommands now read and write the file `--config-file` names, the file an audit uses, where they always used the nearest `squirrel.toml`; `config set` still never creates a missing file. See [rule options](https://docs.squirrelscan.com/configuration/rule-options#what-happens-to-a-mistake).
- A published report is now a summary capped at 1 MiB, however many pages the audit crawled. Each issue lists a sample of its affected pages and items (usually 10 pages and 5 items) with the true counts, and the score still comes from every check the audit ran, not just the sampled ones. On the largest reports the samples shrink, and lower-priority issues can be cut down to their counts or left out. The report says it is a summary and where the full list is: the full per-page detail stays in the local project, and `squirrel report --format json` exports it. Large audits used to publish bodies of several MB. `squirrel audit` prints a warning when a report needs more than the usual sampling to fit, and a report that cannot fit at all is refused with `PAYLOAD_TOO_LARGE` before it is sent. `squirrel report --input <file> --publish` now refuses a file that has page checks but no crawled page list (the `--format json` export, or a published report) with `PUBLISH_PREPARE_FAILED`, where it used to publish a score built from its failures alone: publish the audit from its project with `squirrel report <audit-id> --publish`. See [What a published report holds](https://docs.squirrelscan.com/cli/report#what-a-published-report-holds).
- `squirrel channel` now runs on the same MCP SDK (v2) as `squirrel mcp`, and the CLI no longer ships the v1 SDK or the HTTP server packages it pulled in. The channel still connects with the 2025-era `initialize` handshake, which Claude Code needs to register it as a channel, and the docs now say so.
- `core/charset` reports a UTF-8 page whose charset meta is not first in `<head>` as placement advice at info status instead of the warning it shared with real encoding problems. Info checks do not count toward the score and are not listed in the report yet. On a page fetched without browser rendering, a charset `<meta>` that does not end within the first 1,024 bytes of the HTML is now a warning. The rule also warns when the `Content-Type` header and the page disagree about UTF-8, and reads a quoted header value such as `charset="utf-8"` without its quotes, but audits do not pass the header's charset to rules yet, so those two take effect once they do. See [core/charset](https://docs.squirrelscan.com/rules/core/charset).

### Fixed

- Gzip-compressed sitemap files, such as a `sitemap.xml.gz` child served as `application/gzip` without `Content-Encoding`, are now decompressed and parsed. `crawl/sitemap-valid` used to report each one as `Unknown sitemap format` and the crawl got none of its URLs. Sitemap requests now ask for gzip (`Accept-Encoding: gzip`, unless custom headers set another value) and squirrel decodes the response itself, because the runtime's own decoding inflated a whole response before it could be stopped: in our test, a 1 MB gzip bomb sent as `Content-Encoding: gzip` cost about 1.4 GB of memory. Reading and decompressing now stop at the sitemap protocol's 50 MB uncompressed limit, so a gzip bomb, or a response that keeps sending past 50 MB, is reported as `Sitemap exceeds the 50 MB uncompressed size limit`, and the same bomb now costs under 70 MB. The limit applies to every sitemap body, so an uncompressed sitemap over 50 MB, which search engines also reject, is now reported the same way instead of parsed. A body that does not decompress is reported as `Corrupt gzip body: <reason>` (`Corrupt br body` or `Corrupt deflate body` for those codings), and a coding squirrel does not decode as `Unsupported Content-Encoding: <coding>`.
- On a server that answers every path with a 200 page, the common sitemap locations squirrel guesses (`/sitemap.xml`, `/sitemap_index.xml` and six more) are no longer reported as eight invalid sitemaps. A guessed location that answers with an HTML page, or with a body that is not XML, now means no sitemap is there, so `crawl/sitemap-exists` reports `No XML sitemap found` where it used to pass on those pages. A sitemap that robots.txt or a sitemap index names and that answers with a page is still a `crawl/sitemap-valid` failure, now labelled `Not a sitemap: the URL returned an HTML page`.
- An ordinary page on a Cloudflare site with JavaScript Detections (which Bot Fight Mode turns on) is no longer classified as a bot-challenge page and set aside from scoring, and `ax/agent-blocking` no longer reports GPTBot and Claude-User as blocked on such a homepage. Cloudflare's JavaScript Detections script loads from `/cdn-cgi/challenge-platform/`, which was read as a challenge whenever it fell in the first 10 KB of the page, as it does on a small one. A challenge is now recognised by the challenge's own script (`/cdn-cgi/challenge-platform/h/…/orchestrate/`), `_cf_chl_opt` or `__cf_chl_`, and challenge wording such as "Just a moment" counts only on a `401`, `403`, `429` or `503`, or, for `ax/agent-blocking`, in the page `<title>`. A Cloudflare challenge page is still detected and named; a `200` page whose only sign is challenge wording is now scored as a page. Scores on affected sites change, because their pages are now scored.
- A page that mentions Imperva, or any other bot-protection provider, is no longer attributed to it. Body signatures are now the provider's own markup, script hosts and reference formats, not its name: Imperva's `Incapsula incident ID` line and `/_Incapsula_Resource`, DataDome's tag and captcha hosts, PerimeterX's `_pxAppId`, script host and captcha, Kasada's `window.KPSDK` and script path, Sucuri's block-page title and heading, Akamai's reference id and error host, and Cloudflare's ray id with its value. The `ips.js`, `cd.js` and `dd.js` attribution patterns, which matched any script whose name ends that way (`tips.js`, `abcd.js`, `add.js`), are gone or anchored to Kasada's own script path. A block page that carries one of these signatures, or the provider's headers, is still detected with its provider. One that carried only the provider's name no longer is, so a headerless `403` like that is reported as an ordinary refusal.
- A site behind Imperva that answers with `x-cdn: Imperva` is now recognised as Imperva bot protection, the same as `x-cdn: Incapsula`, so a blocked crawl names the right provider even when the response carries no `x-iinfo` header.
- `a11y/aria-hidden-focus` and `a11y/button-name` no longer report controls the markup shows are hidden. Both rules now share one check. It reads the `hidden` attribute, a closed `<dialog>` or unopened popover, and an inline `style` that plainly sets `display: none` or `visibility: hidden`. `a11y/button-name` also skips buttons under `aria-hidden="true"`. An inline style that sets `display` or `visibility` in a form the check cannot read exactly (a comment, `var()`, an unlisted keyword and the like) is reported as an unconfirmed warning (`aria-hidden-focus-unconfirmed`, `button-name-unconfirmed`), not a failure. `<style>` blocks and stylesheets are not read, so a control hidden only by a class or selector rule is still reported. Off-screen and transparent controls are still checked.
- `core/meta-title` measures the title as a browser shows it: runs of spaces, tabs and line breaks count as one space and the ends are trimmed. Themes that indent `<title>` across several lines (Shopware, Shopify) were reported `Title too long` because of their indentation. The finding's value and item now show the collapsed title, and a title holding only whitespace is reported missing, like an empty one.
- `links/tel-mailto` no longer reports a mismatch for a link such as `<a href="tel:+4960616309800">+49 (0)6061 630 980 0</a>`. The `(0)` is the optional trunk prefix, which is dropped after the country code, so the link dials the number shown. That display form is now formatting advice in a new `tel-trunk-prefix` check at info status, which does not count toward the score and is not listed in the report yet. The reading applies only to the link text and only to calling codes whose trunk prefix is 0 (+31, +32, +33, +41, +43, +44, +49, +61, +64 and +353); a display number that really differs from the href goes through the mismatch check as before. See [links/tel-mailto](https://docs.squirrelscan.com/rules/links/tel-mailto).
- `perf/total-byte-weight` no longer counts a page's inline CSS and JavaScript twice. The HTML size already includes them, and the rule added them again, so a page with a 1.8 MB inline stylesheet read as about 3,600 KB. The breakdown's HTML total holds the inline code, and its CSS and JavaScript totals now hold external files only. See [perf/total-byte-weight](https://docs.squirrelscan.com/rules/perf/total-byte-weight).
- `content/hidden-text` reads `<style>` sheets and inline styles the way a browser tokenizes them. A `{`, `}` or `;` inside an unquoted `url(...)`, inside a `(` or `[` block, or after a backslash no longer ends a rule or a declaration, so a sheet such as `.a{background:url(}.b{display:none}.c{)}`, which a browser reads as one rule, is no longer reported as hiding `.b`. See [content/hidden-text](https://docs.squirrelscan.com/rules/content/hidden-text).
- Template fan-out no longer shares a verdict between pages that differ in the `<html>` language or aria-hidden, the `<body>` aria-hidden, or a favicon link. Those are inputs three template rules read.
- `squirrel audit` no longer seems to hang after printing the report url on a machine with many local projects. Marking the report as published opened every project database under `~/.squirrel/projects` until it found the audit (5.5 s for 2,000 projects, and far longer on a large store); it now opens only the audited project's database. `squirrel report --publish` marks the database the report was loaded from.
- A release download that stalls no longer hangs `squirrel self update` or the background updater. The download used to be bounded only until the server sent its headers, so a body that stopped arriving left the detached updater waiting forever, holding the update lock until the lock went stale after 30 minutes. A download now fails when no data arrives for 60 seconds or it has not finished after 20 minutes, the lock is released, and a later run tries again. The new bounds apply to updates made from this version on: the update to this version still runs on the previous release's downloader.
- Docs: custom request headers are on every plan, Free included, where several pages said Pro only, and the pages that still called local audits free in general now say a local audit costs nothing only when it runs signed out or with `--offline`. The [firewall page](https://docs.squirrelscan.com/cloud/firewall) now covers letting an audit through Cloudflare Access, Vercel deployment protection and HTTP basic auth, the [failed audits guide](https://docs.squirrelscan.com/guides/failed-audits) walks through each failure cause, and the hosted MCP page lists every tool, `get_website_settings` and `update_website_settings` included. The docs, README and npm package now give one rule count: 300+.

## v0.0.108 (2026-10-10)

Audits now come in three sizes, called levels: quick, surface and full. A level is one name for a whole set of settings (pages, crawl strategy, cloud checks, rendering, external link checks and probing), defined once and shared by the CLI, the local MCP server and the dashboard, so a surface audit means the same thing wherever you start it. A signed-in cloud audit costs credits at every level, quick included: 50 for the audit plus 2 per audited page. Signed out or with `--offline`, the audit runs on your machine and costs nothing. The [Audit levels](https://docs.squirrelscan.com/guides/audit-levels) guide has what each level reads, checks and costs. Also in this release: the local MCP `audit_website` tool now bills a signed-in audit the way `squirrel audit` does, a dev server on `localhost` stops getting marked down for having no HTTPS, `squirrel self uninstall` is safe for package managers to call, and a pile of rule fixes.

### Added

- Audit levels: `--level quick|surface|full`. A level is a named set of audit settings (pages, crawl strategy, cloud checks, rendering, external link checks and probing), defined once and read by `squirrel audit`, `squirrel crawl`, the local MCP tools, the config and the shell completions. Quick reads up to 25 pages from the URL and its sitemaps (it follows links only when the sitemaps give it nothing to crawl), surface up to 100 pages with one page per URL pattern first, and full every page it can reach, up to 500. Without `--level` or `[crawler] coverage`, `squirrel audit` runs surface when you are signed in and quick when you are signed out or your session has expired, and `squirrel crawl` runs quick. `--coverage`/`-C` and `[crawler] coverage` keep working as the older names and `fast` still means quick. An unknown level, a repeated `--level` or `-C`, or two flags naming different levels stop with an error before the crawl starts. Picking a level fills in every setting; the flags and config values you already use (`--max-pages`, `--render-mode`, `--http`, `--probe`, `[external_links] enabled = false` and the rest) change single settings, and an audit whose settings differ from its level becomes custom. The run banner says which: `Level     surface · max 100 pages`, or `Level     custom (surface + max_pages 200)`. See [Audit levels](https://docs.squirrelscan.com/guides/audit-levels).
- Reports say which level they ran at. The JSON report has `meta.auditLevel` (`level`, `basedOn`, `changes`, `settings`), the LLM report an `<audit-level>` element, and the text, Markdown and HTML reports an `Audit level:` line. A JSON report loaded back with `squirrel report` keeps it. No existing field changes.
- The local MCP `audit_website` tool takes `level` (`coverage` still works) and defaults to surface. It applies the project config's page limit, rendering, external link and probing settings the way `squirrel audit` does, including `[crawler] max_pages`.
- After the crawl, the audit lists the pages whose response could not be decoded, with each URL and its declared content-encoding: the first five, then a count of the rest.

### Changed

- The local MCP `audit_website` tool bills a signed-in audit the way `squirrel audit` does, at every level: it registers the run (50 credits) and settles it on its audited pages (2 each), renders pages in the cloud browser as the level says (quick only the pages that need JavaScript, surface and full every page), and runs the cloud checks at surface and full. Before, it could run the cloud checks without registering an audit. A tool call cannot prompt, so when the estimate is above `[cloud] confirm_threshold` (50 by default, as in the CLI) the call returns it as `confirmation_required`, and the agent calls again with `confirm: true`. The page budget is fitted to the balance and to `[cloud] max_credits_per_audit`; an audit that cannot pay for even one page is refused with the cost and the balance, and so is one the server will not register. An audit that errors asks the server to mark its run failed, and stopping the server with Ctrl-C or a termination signal asks it to mark the run cancelled, so both settle like a failed or cancelled `squirrel audit`. Signed out, with `offline: true`, against a local or private host, and in `quick_check`, the tools still run on your machine with no cloud call.
- A level's settings are now the defaults. Quick no longer checks external links and probes passively, while surface and full check external links and probe actively, signed in or not. Before, external links were checked at every level and probing followed sign-in instead of the level. A signed-out audit with no flags runs quick, so it now skips external link checks. Explicit flags and config values win as before. `max_pages = 100`, which `squirrel init` writes into every config, still reads as unset, and so does `[external_links] enabled = true`, which it also writes, so a generated config no longer turns external link checks on at quick. Set `--level surface` or `full` to get them back.
- Hints and locked-check messages point at `--level` instead of `-C`, and the quick-level message no longer says "coverage".
- `security/leaked-secrets` reports a server-only secret found in a browser-served script (database connection strings, service-role and `sk_live_` keys, AWS secret keys and similar) in a new `leaked-secrets-critical` check, "shipped to every visitor". Publishable keys, DigitalOcean Spaces key ids, tutorial values (AWS's documented example keys, placeholder or `localhost` database URLs) and hits only in page HTML are unchanged.
- `perf/bad-caching` explains a missing ETag behind Cloudflare. Cloudflare drops the `ETag` from HTML it rewrites (Email Address Obfuscation, Automatic HTTPS Rewrites, Replace insecure JavaScript libraries, and JavaScript Detections, which Bot Fight Mode turns on), sometimes only for requests that ask for a page, so a plain `curl -I` can show a header browsers never get. When the validators check warns and at least half of the pages missing a validator came through Cloudflare, the finding now says the CDN may be the cause and lists the fixes: `no-transform` in the HTML `Cache-Control`, turning those features off, or also sending `Last-Modified`. The validators check now warns instead of failing, because a page with no lifetime and no validator already counts against the freshness check. A weak `ETag` (`W/"..."`) still counts as a validator for every content encoding. The [rule page](https://docs.squirrelscan.com/rules/perf/bad-caching) shows how to check which side removes it.
- `crawl/pdf-size` describes its 60MB failure threshold as squirrel's default, not as Google's limit. Google documents 64MB for PDFs; the rule's messages, description and option text now say so.
- `security/sri`, `content/meta-in-body` and `schema/rating-scope` use one message wording whatever the count, and `schema/rating-scope` no longer puts the rated entity's name in its check message, so one defect keeps one finding identity across pages.
- `squirrel self uninstall` only deletes what a squirrelscan install created, and is ready for package managers to call. It removes the `squirrel` link (in the default bin directory and the one recorded by `self install --bin-dir`) and `~/.squirrel/releases`, and keeps settings, credentials and audit data unless you pass `--purge`, which now also removes the cache directory. Each link is checked against the managed install before anything is removed: a link pointing anywhere else, an unrelated file at the link path, or a symlinked `~/.squirrel` is reported and left alone, and a symlink inside the releases is never followed. It will not delete a managed install when run from some other `squirrel` binary. It asks before deleting, and without a terminal it refuses unless you pass `--yes` (the new name for `--force`, which still works). With nothing left to remove, it exits 0. See [self uninstall](https://docs.squirrelscan.com/cli/self#uninstall).
- The install docs cover Homebrew: `brew install --cask squirrelscan/tap/squirrel` installs a launcher that runs the regular installer on first use, after which `squirrel self update` owns updates. `brew uninstall --cask squirrel` runs `squirrel self uninstall --yes`, and `--zap` also removes `~/.squirrel`. See the [quickstart](https://docs.squirrelscan.com/quickstart#homebrew).

### Fixed

- A clean site audited on `localhost` or a private-network host no longer scores a C or D for being a dev server. The transport and delivery rules (`security/https`, `security/hsts`, `security/http-to-https`, `perf/http2`, `perf/compression`, `perf/asset-compression`, `perf/cache-headers`, `perf/bad-caching`) are skipped there and left out of the score, so the same cause (no HTTPS, no compression, no caching policy) is no longer charged by several rules at once. The report says so in one line under the score, and the JSON report as `notApplicable`. The host is classified from the audit URL by the same check the cloud handoff already used, now shared in `@squirrelscan/utils`; public hosts score exactly as before. See [Transport and delivery rules do not apply](https://docs.squirrelscan.com/guides/local-audits-cli#transport-and-delivery-rules-do-not-apply).
- The docs said local audits were free. The agent setup pages, the cloud overview, the setup guides and every rule page now say it plainly: signed-out local audits need no account and cost nothing, and signed-in audits spend credits.
- `squirrel crawl -C fast` crawled with no page limit at all: the crawl cast the flag to a level without checking it, the page lookup for `fast` came back empty and the cap became `NaN`. The crawl now reads its level through the same parser as `audit`, so `fast` is quick (25 pages) and an unknown level stops before the crawl starts. A non-numeric `--max-pages` is refused too, instead of the same unbounded crawl.
- The local MCP `quick_check` tool described itself as a single-page check. It reads the URL and its sitemaps, 25 pages by default, and now says so. It also follows the project's `[crawler] max_pages` and `[security] probe` settings.
- The console report footer counts warnings the same way as its "Total:" line. Before, the footer counted advisory warnings from severity-"info" rules and the score line did not, so one report could show two warning totals.
- `squirrel audit -f json -o <file>` prints the "JSON report saved to" line on stderr instead of stdout.
- A malformed `squirrel.toml` prints the "TOML syntax error:" line with the parser detail again. The check compared the error name, which the parser never sets, so the labelled message never showed.
- `content/heading-hierarchy` does not count an empty heading the markup hides (`hidden`, inline `display:none` or `visibility:hidden`, or a hidden or `aria-hidden` ancestor). The parser marks those headings, so a cached parse counts the same as a fresh one.
- A signed-in audit of a localhost, private-network or other non-public host no longer sends the archive-indexing lookup to the cloud, where it could only come back empty.
- Template fan-out, which lets the pages of one template share a rule's verdict, now groups pages only when the markup those rules read matches too: the same scripts and stylesheets (and whether each carries `integrity`), the same `<meta>` tags with the same viewport, geo and refresh values, and the same number of `<main>` landmarks. Before, a page missing its viewport meta, carrying a second `<main>` or loading a different per-route bundle could inherit a sibling's result. Fan-out runs when the rule cache is off: in cloud audits, and in CLI audits with `SQUIRREL_RULE_CACHE=0`. On a recorded 4000-page gymshark.com crawl, 3931 of 3983 pages still group with their template (3946 before).
- Results replayed from an earlier run ignore an `items` field that is not a list, so a damaged stored row can no longer crash a smart audit or a publish while it merges results.
- `crawl/all-noindex-pages` validates its `warnOnPatterns` and `errorOnPatterns` options. A value that is not a list of strings now fails option validation, instead of reaching the matcher and breaking the rule.
- `perf/source-maps` ignores `<script>` and `<style>` inside `<noscript>`. A browser with scripting enabled never runs that markup, so a source map referenced there is no longer reported.
- `content/article-toc` finds a table of contents ItemList nested in a JSON-LD `@graph` wrapper, as Yoast, Rank Math and Slim SEO emit. Before, the rule reported a missing TOC schema on those sites.

## v0.0.107 (2026-10-09)

squirrelscan can now probe, politely: a new probing intensity setting decides how much an audit may send, and the first two probing rules (GraphQL introspection and GraphQL mutations over GET) use it. There is also a rule for auth tokens kept in web storage, a rule for a CSP that blocks the page's own resources, quieter secret scanning, and the entity page filter now behaves the same in the CLI, the MCP tools and the hosted API.

### Added

- `security/token-storage` flags JWTs and session or access tokens written to `localStorage` or `sessionStorage`. Anything in web storage can be read by any script on the page, so one XSS bug turns a stored token into an account takeover, where an `httpOnly` cookie would not. It is passive: it reads the inline scripts and the external scripts the crawl already fetched and sends no extra request. A key is split into words, and whole words decide, so `access_token`, `jwt` and `idToken` flag while `theme`, `dismissed` and `csrf` do not; a value shaped like a JWT flags under any key. The report names the script and the key and never prints the value.
- Two GraphQL probing rules, the first rules that use probing intensity. They run only when probing is `active` or `aggressive`, probe only the audited origin, and on a `passive` run send nothing. Both probe the GraphQL endpoints the audit found in your pages and scripts, plus `/graphql` and `/api/graphql`, at most five per rule, and never a path that names a state-changing action such as `logout` or `delete`. Below `aggressive` they skip paths `robots.txt` disallows. `security/graphql-introspection` sends one `GET` with the read-only query `{__schema{types{name}}}` and warns when an endpoint returns its schema, naming the endpoint and the type count; on an `aggressive` run it may follow up with one `POST` of the same query when the `GET` answer is GraphQL without a schema. `security/graphql-get-mutations` sends one `GET` with the no-op mutation `mutation{__typename}`, which cannot write, and fails when the server executes it, because a mutation reachable by `GET` can be fired cross-site with your visitors' cookies (CSRF). Disabled introspection, errors, a `405` and HTML or catch-all answers are not flagged. See [Security configuration](https://docs.squirrelscan.com/configuration/security#rules-that-probe). That makes 301 rules, 20 of them in Security.
- `security/csp-blocks-own-resources` flags a Content-Security-Policy that blocks what the page itself loads. It matches each page's own policy (the header and any `<meta http-equiv>` policy) against the page's scripts, preloaded modules, stylesheets, frames and images using real source matching, so `*.example.com` allows `cdn.example.com` but not `example.com`. It also looks inside the same-site chunks a page loads for third-party script URLs, and checks the hosts a detected vendor needs at runtime (Google Analytics 4 and Google Ads endpoints, Google Tag Manager, PostHog, Stripe, Cloudflare Turnstile, reCAPTCHA), which the HTML never names. A blocked analytics, ads, payments, captcha, form or booking host fails and any other host warns, naming the directive and the host to add. A page with no enforced policy passes, because a missing CSP stays with `security/csp`. See the [rule page](https://docs.squirrelscan.com/rules/security/csp-blocks-own-resources). That makes 298 rules, 17 of them in Security.
- Probing intensity, a third audit setting next to coverage and render mode. `--probe` (`-P`) takes `passive`, `active` or `aggressive`, with `--passive` and `--aggressive` as shortcuts and `--pentest` for `--coverage full --probe aggressive`. `--probe-budget` caps the wall-clock time of all probing together (default `30s` active, `2m` aggressive). `[security] probe` and `budget` set both in config. A logged-in audit defaults to `active` and a logged-out one to `passive`; `aggressive` is never a default. `--disable-discovery-probes` keeps probing passive. No probing rules ship yet, so no audit sends anything new: this adds the setting and the shared budget future rules will use. See [Security configuration](https://docs.squirrelscan.com/configuration/security).

### Changed

- Publishing from a large cloud audit no longer slows down as a site's page history grows. The merge indexes the prior pages once instead of copying them several times, builds the full page list only when something reads it, and writes back only the pages the run changed. At 25,000 pages this removes tens of milliseconds of cold-start work per publish.
- The `send_feedback` tool description in the local MCP server is neutral about when to use it, and a test now fails when the MCP docs drift from the tools the server lists.
- `squirrel entities` and the MCP `list_entities` tool now apply the same page filter rule as the hosted API, and a filtered result keeps `summary` site-wide. `--page` with an absolute `http(s)` URL is a prefix of the page URL, a value starting with `/` is a prefix of the path and query (so `--page /blog` no longer matches `https://example.com/tag/blog`), and anything else is a substring. Use `--page blog` for the old substring behavior. A filtered `squirrel entities -f json` and `list_entities` used to return a `summary` recomputed over the matching entities. They now return the site-wide `summary` and a new `filtered: { nodes, edges }` block with what the filters kept, so scripts that read `summary.nodeCount` after a filter should read `filtered.nodes` instead. `--diff` still compares recomputed summaries.
- The audit also fetches the same-site script chunks a page preloads with `<link rel="modulepreload">` or `<link rel="preload" as="script">`, so `security/csp-blocks-own-resources` can read the third-party script URLs inside them. They are kept apart from the scripts every other rule reads, so no other rule's result changes, and they are fetched only when a crawled page enforces a CSP, capped at 20 extra fetches per audit. The rule cache format changed, so the first audit of each site after the upgrade runs every rule fresh, once.

### Fixed

- `security/leaked-secrets` raises fewer false alarms. A label that ends in a credential word, such as a translated `Password:` heading in compiled JSX, is no longer read as a key whose value is the markup after it, template expressions and placeholder connection strings are not credentials, and a key that runs past a provider's format is reported as a secret of unknown provider instead of being named as that provider's. Public vendor identifiers in a script's query string (Mida, Klaviyo and reCAPTCHA site keys) are skipped. A Statsig `secret-` key is reported as a server secret and a `client-` key as the public SDK key it is.
- A site that sends response headers and then stalls its body can no longer hang the CLI. The shared request helper used by the reachability check, the robots.txt fetch and the update check disarmed its timeout as soon as the headers arrived, so the body read had no time limit. The timeout now covers the body too, and a stalled body fails like any other timeout.
- The audit engine can keep the cloud results it has already paid for when its caller stops the cloud analysis step at a deadline, instead of discarding all of them. A caller turns this on with the new `deadlineMs` option on the container prefetch (or by passing its own accumulator and calling `abandon()`). Results that came back are used by the rules, rules still waiting report `skipped` with reason `service-unavailable`, and no new cloud call starts after the deadline. The spend lists each call known to be charged, once: every call that came back, plus a render batch the cloud accepted but had not finished. A call still running at the deadline is not listed and may yet be charged, so the estimated balance after the run is marked approximate (`balanceAfterApproximate`). Nothing in the CLI sets a deadline, so CLI audits are unchanged, and a prefetch that finishes in time returns exactly what it did before. See [credits](https://docs.squirrelscan.com/cloud/credits#when-credits-run-out).

## v0.0.106 (2026-10-08)

`squirrel mcp` speaks the new MCP 2026-07-28 protocol, `squirrel channel` gives your Claude Code session a heads-up the moment a cloud audit lands, every rule now runs against the clock to keep booby-trapped pages from stalling an audit, and two new content rules catch the `info@example.com` and `placehold.co` your theme shipped with. Plus a big pile of false positives, swept out of the nest.

### Added

- `squirrel mcp` supports MCP protocol revision 2026-07-28 and the 2025-era protocol from one process. It moved to version 2 of the MCP SDK and picks the protocol from the client's first message: a 2026-07-28 client connects with no `initialize` handshake and reads the server's capabilities from `server/discover`, and an older client keeps the `initialize` handshake. There is nothing to configure. Tool names, descriptions and input schemas are the same in both, and the schemas are now published as JSON Schema 2020-12 rather than draft-07. The [MCP docs](https://docs.squirrelscan.com/cli/mcp#supported-protocol-versions) have the details.
- `squirrel channel` pushes cloud audit events into a running Claude Code session. Add it to your MCP config as `squirrel channel`, and when a cloud audit finishes, fails or finds new issues (`audit_complete`, `audit_failed`, `issues_detected`), your agent gets a one-line event with the ids it needs to pull the report and start on the fixes, without being asked. It polls your organization's notification feed every 30 seconds (`--interval`, from 5 to 86400), `--categories` picks the events, and it backs off on 429 and 5xx responses. Event text is built from validated ids, hostnames, counts and fixed strings, never from notification titles or text on your site, so a crawled page can't talk to your agent through it. It needs a login session (`squirrel auth login`), because API keys can't read the feed; without one it sends a single `login_required` event and keeps running. It remembers where it stopped, per organization, and catches up once on the next start (until the cloud feed supports cursors, that catch-up reads back only the latest 50 notifications). Channels are a research preview in Claude Code, so for now you start Claude Code with the development flag. The [channel guide](https://docs.squirrelscan.com/developers/channel) has the setup.
- Every rule's synchronous work runs under a time budget: one second per page for a page rule, and one second per page of the site for a site rule, capped at 60 seconds. A rule that waits on the network is timed up to its first wait, and its requests keep their own timeouts. A rule that runs past its budget is stopped and the audit carries on with the next rule. The report records it once per audit, as a failed `<rule>-error` check (`Rule error: exceeded its 1000 ms time budget and was abandoned`, naming the larger budget for a site rule) against the first page it happened on (or the whole site, for a site rule), and a page rule also gets an info `<rule>-timeouts` check with the number of pages it did not check. Ordinary pages come nowhere near it: measured over 500 pages, the slowest page rule's 99th percentile was about 6 ms. A page where a rule timed out is never stored in the rule cache, so the next audit runs it again. The [rules reference](https://docs.squirrelscan.com/rules#rule-time-budget) has the details.
- `content/placeholder-contact` flags contact details a template shipped with and nobody replaced: email addresses at `example.com`, `test.com` or `yourdomain.com`, the fictional `555-01xx` and UK `07700 900xxx` phone ranges, `123 Main St`, and handles such as `@yourhandle`. It reads the visible text and every link's `href`, so a `mailto:info@example.com` behind an "Email us" link counts. It fails on a contact or checkout page, skips other pages under documentation paths such as `/docs` and `/api`, warns everywhere else, and never judges a code sample. See the [rule page](https://docs.squirrelscan.com/rules/content/placeholder-contact).
- `content/placeholder-media` flags images that were never finished: a placeholder service source (`via.placeholder.com`, `placehold.co`, `dummyimage.com` and friends, or `placeholder` as a word in the image's filename), a blank 1x1 inline image used as content, and camera-default alt text such as `DSC_0001` or `IMG_1234`. A placeholder source or a blank stand-in fails and a camera-default alt warns. A lazy-loaded image is judged on its real `data-src`, not its stub. See the [rule page](https://docs.squirrelscan.com/rules/content/placeholder-media). That makes 297 rules, 23 of them in Content.
- The JSON report lists checks a rule skipped because it hit its scan limit, in a new top-level `skippedChecks` list with the rule, the check, the reason and the pages (with the full count when a long list is clipped), and `summary.skipped` adds up those skipped page checks. Before, the JSON dropped them, so a page that `content/hidden-text` or `content/dev-leakage` could not finish scanning read as clean. A report with no such skips has the same keys as before. The [output docs](https://docs.squirrelscan.com/configuration/output) now describe the JSON shape the CLI really writes.

### Changed

- `perf/total-byte-weight` scores each page on its own weight, as its 1600 KB and 5000 KB thresholds intend, instead of adding up the whole crawl. A page's weight is its HTML, its inline CSS and JS, and the stylesheets, scripts, images and fonts it loads, and a file several pages share counts toward each of them. The HTML and fonts (from a preload link or an inline `@font-face`) are counted for the first time. The message names the heaviest page and how many pages are over each threshold, and it says how many resources it could not size instead of quietly counting them as zero bytes. A site with one heavy page can now warn or fail where it didn't, and a large site of light pages no longer does. Same-site fonts are sized like images, normally with one `HEAD` request per distinct font, inside the existing resource check limit. See the [rule page](https://docs.squirrelscan.com/rules/perf/total-byte-weight).
- The rule cache is keyed on the rule code as well as the CLI version, so running from a source checkout no longer replays findings from before a rule change. The cache format changed, so the first audit of each site after the upgrade runs every rule fresh, once.
- `crawler.include` patterns narrow the crawl within its scope instead of replacing it. A path-only pattern such as `/blog/*` no longer admits `/blog/` URLs on other hosts (they could arrive through a sitemap), while an absolute-URL pattern still reaches the host it names. An explicit `[project] domains` list is a hard allowlist: an absolute include for a host it does not list is refused, with one warning naming both. A config that relied on a path-only include to reach another host needs an absolute pattern, or that host in `[project] domains`. The [crawler docs](https://docs.squirrelscan.com/configuration/crawler) have the details.
- Published reports from a large audit count every page the crawl fetched as audited. Before, a page left out of the published sample, or one no page check looked at, was missing from the audited count and from the page charge. On the next publish of such an audit, pages that were left out of the sample and passed every check count toward the score, so its score can rise once, toward what a complete cloud audit gives it.
- A rate-limited crawl says how much it never reached. The partial status reads like `437 pages rate limited by host; 1355 more discovered but not fetched`, and the text, markdown, llm and JSON reports carry the count of URLs it found but never fetched.
- Reports can say a cloud crawl stopped because it ran out of time rather than at its page limit: the scan scope line adds `stopped early on time`, the partial-scan note says the site may have more pages than the score covers (without suggesting a higher page limit, which wouldn't help), and the JSON report carries `stopReason: "time"` next to `maxPages`, the llm output `stop-reason="time"`.
- The render limit warning says how many pages your plan renders at once, per audit: 1 on Free, 5 on Pro and 10 on Team.
- The credit wall links to the plan comparison on the pricing page next to the upgrade link, and an account already on a paid plan is pointed at a top-up instead of being pitched the plan it already pays for.
- Installer error reports include the version being installed and, on Linux, whether the system uses glibc or musl, so a failed install can be matched to its release.
- The local project store (`~/.squirrel/projects/<domain>/project.db`) upgrades itself to schema version 33 the first time this version opens it, to store each page's `hreflang` alternates. It only adds a column, so v0.0.105 can still open the upgraded store.

### Fixed

Thanks to @deniskern, whose reports are behind the `hreflang`, noindex, `dom-size`, autocomplete, empty heading, `meta-in-body`, video caption and LCP fixes below, and the new `skippedChecks` list.

- `core/title-unique`, `content/duplicate-title` and `content/duplicate-description` no longer report region variants of one page, such as `/en-gb/shirt` and `/en-us/shirt`, as duplicates when each lists the other as an `hreflang` alternate in the same language and neither canonicalises elsewhere. A `de` and `en` pair with one title is still reported. A page reused from the crawl cache picks this up once it is fetched again, or with `--refresh`.
- `crawl/indexability-conflicts` no longer reports robots.txt `Allow` plus `noindex` as a conflict, since that is the supported way to deindex a page. Its remaining info check, a page robots.txt blocks without a `noindex`, now lists the pages.
- `crawl/sitemap-coverage` no longer lists a noindex page as missing from the sitemap, and `content/title-pattern-outlier` leaves noindex pages out of its template vote, when the site itself is indexable.
- The `dom-max-children` check of `perf/dom-size` counts `<body>` only, so a `<head>` full of `hreflang` alternates or preload hints no longer trips its 60-children limit.
- `a11y/autocomplete-tokens` no longer asks for an `autocomplete` token on a country select that is the only personal-data field in its form, such as a locale or market switcher. An explicit token is still checked.
- `a11y/empty-heading` skips headings hidden in the markup (`hidden`, inline `display:none` or `visibility:hidden`, or an `aria-hidden` or hidden ancestor), and each item shows the heading's tag and its position on the page, so two empty `<h2>`s can be told apart.
- `content/meta-in-body` skips schema.org microdata `<meta itemprop>` tags, which HTML allows in `<body>`.
- `a11y/video-captions` and `video/video-accessible` skip decorative video, one that is `aria-hidden` or muted with no controls and autoplays or loops, and both rules now agree on what counts as decorative.
- `perf/lcp-hints` uses the same LCP candidate finder as `perf/lcp-fetchpriority`, so header and nav images, small logos, icons and tracking pixels no longer count as likely LCP images, and a preload matches its image across relative and absolute URLs, query strings and `srcset`.
- `content/date-agreement` reads dates in French, German, Spanish, Italian, Portuguese and Dutch, year-month-day dates with Japanese, Chinese and Korean markers, and numeric dates, reading an ambiguous `08/01/2026` both ways. It stays quiet about a date it can't read instead of warning that the page shows none, and a year in a slug like `/reviews/2024-honda-civic-review` no longer counts as a publication date.
- `security/new-tab` no longer warns on `target="_blank"` without `noopener`, because browsers imply it, and `noreferrer` implies it too. It warns only on an explicit `rel="opener"`, reads `rel` as a list of tokens rather than a substring, and a missing `noreferrer` is an info-level privacy note.
- `security/mixed-content` reports only `http://` URLs in markup that loads a resource, so canonical and alternate `<link>`s, which are never fetched, no longer count. Loopback URLs such as `localhost` and `127.0.0.1` are not mixed content and get their own `local-development-url` warning, and each finding names its tag and whether a browser would likely block it or upgrade it, and says it comes from the markup rather than an observed load.
- `links/no-contextual-inbound` skips when the crawl stopped at its page limit, because a page it never reached could hold the link. `legal/subprocessor-disclosure` warns only when the crawl shows a commercial offer (a pricing, plans, enterprise or trust page, or a sales or demo link), so a pre-launch waitlist page is skipped. `content/keyword-stuffing` no longer counts the site's own brand name, taken from its domain.
- An audit of a site that refuses the crawler (401, 403, 429 or a bot challenge) no longer reports its robots.txt, sitemap, `llms.txt` or Markdown response as missing. `crawl/robots-txt`, `crawl/sitemap-exists`, `ax/llms-txt` and `ax/markdown-response` say "not checked" and name who refused, a failed or blocked audit scores no categories, and the text, markdown, llm and JSON reports list the refused requests and, when the response names it, the bot protection behind them.
- A response whose body doesn't match its declared `content-encoding` is recorded as a failed page, with an error naming the URL and the encoding, and the audit is marked partial with a count such as `2 pages could not be decoded (bad content-encoding)`. Before, the page vanished and the audit claimed to be complete.
- A meta refresh inside `<noscript>` no longer moves the audit to the no-JavaScript page. A browser with scripting on never follows it.
- A cached page reused by an incremental crawl follows the same link discovery settings as a freshly fetched one. With link discovery turned off, one reused homepage used to put the whole site back in the queue.
- A JSON-LD node with its own `@type` and a `@graph` keeps its own type, so a `WebPage` wrapping an `Organization` is checked as both. A page reused from the crawl cache picks this up once it is fetched again, or with `--refresh`.
- Soft-404 detection picks up framework error pages served with a 200, such as a Next.js `__next_error__` shell, as candidates in every audit. The engine the CLI uses read that marker from the page's DOM after it had already released it, so it missed them.
- The entity map published with a report sets aside about a fifth of its node budget (more on a small map, so each kind of problem still gets one) for nodes that show the entity problems the rules report (conflicting properties, dangling references, a missing or malformed `@id`, a split identity and the rest), taking turns so no one kind crowds out the rest. A finding's evidence is no longer sampled out of the map just because the entity is rarely linked. The map in the HTML report is chosen the same way.
- Merged report messages no longer turn HTTP statuses into ranges: redirect chains ending in a 404 and a 500 stay separate rows instead of merging into a `(404 to 500)` status that doesn't exist. Redirect messages now write the status as `(HTTP 404)`.
- A signed-in audit whose publish gets a 5xx after the report was already saved now returns the report URL instead of failing. The CLI checks whether the run gained a newly linked report, and does not post the report again after a 5xx.

### Security

- Six regular expression scans that a crafted page could make backtrack for seconds now run in linear time and match exactly what they matched before: four in `security/leaked-secrets` (JSON Web Tokens, Google OAuth client ids, the `<script>` tag scan and the key-name look-back), the CSS custom property scan behind the template fingerprint, and the title separator in `content/title-pattern-outlier`. The time budget above is the backstop for anything we haven't found yet.

## v0.0.105 — 2026-10-07

`images/responsive-size` measures thumbnails in pixels, `schema/json-ld-valid` follows schema.org and Google more closely and now checks the fields of each breadcrumb and FAQ question, and `squirrel entities` shows the page each dangling reference comes from.

### Changed

- `images/responsive-size` compares a thumbnail's real pixel size with the size its `width` and `height` attributes give it, allowing for 2x screens, the way Lighthouse's responsive images audit does. It still looks only at images 100x100 or smaller by those attributes (the default `max_thumbnail_dimension`), with no `srcset` and outside `<picture>`. A large image shown small is now reported even when its file is light, such as a 1200x1200 JPEG of 20 KB shown at 64x64, once the pixels a 2x screen never draws come to 4 KiB or more of the file, so this rule can report more than before. With the pixel size known, an image no more than twice the size it is shown at is not reported, animated or not, so an animated WebP shown at its own size no longer is. When the pixel size can't be read, such as a JPEG whose dimensions sit past the bytes read, the rule falls back to the file size check from v0.0.104, which still skips SVG, ICO, GIF and animated images. The [rule page](https://docs.squirrelscan.com/rules/images/responsive-size) has the details.
- To read that pixel size, the image check now requests the first 32 KiB of each image on the host you audit and its subdomains, normally with one ranged `GET` in place of the `HEAD` it sent before. At the default 500-image limit that is about 16 MB of image data, less when files are small or reused from the cache. A server that rejects the range, or answers without a length, can cost extra requests. Raster images an earlier version measured are requested again on the next audit so their size can be read, even when their cache headers would have let the audit reuse them.
- `schema/json-ld-valid` now checks the fields of each entry in a `BreadcrumbList` and a `FAQPage`. Those per-entry checks never ran before, so the rule can report findings it did not: a crumb with no `position`, no `item` (the last crumb may leave it out, as Google allows) or no `name` on the crumb or its `item`, and a question with no `name` or `acceptedAnswer`.
- `a11y/label-content-name-mismatch` and the `tabindex-very-high` check of `a11y/tabindex` list up to ten elements, and now count the elements past those ten toward the score as well, up to 20 per check and page, the same cap every failing check has. A page with more than ten of them can score lower. Warning checks that cut their item lists short now also record how many items they left out, as `details.additional` in the JSON report: `tabindex-positive`, and checks in `a11y/identical-links-same-purpose`, `a11y/link-in-text-block`, `perf/animated-content`, `perf/source-maps` and `schema/rating-scope`. Warnings count once per check and page, so their scores don't change.
- The local project store (`~/.squirrel/projects/<domain>/project.db`) upgrades itself to schema version 32 the first time this version opens it. Version 31 stores the pages behind each entity map reference and version 32 stores each image's pixel size and whether it is animated. Both only add columns, so v0.0.104 can still open the upgraded store.

### Fixed

- `schema/json-ld-valid` no longer flags valid markup: a single recipe ingredient, recipe instructions given as text or as a single step, a single FAQ question or breadcrumb not wrapped in a list, a breadcrumb named on its `item` node, a Product offer that is an `AggregateOffer` (it needs `lowPrice` and `priceCurrency`, not `price` and `availability`), an Article with no publisher or a publisher with no logo, and fields given on a top-level node that has an `@id` but no `@type`, which a reference to that `@id` now finds. A page reused from the crawl cache picks up that last fix once it is fetched again, or with `--refresh`.
- `squirrel entities` and the entity tools in `squirrel mcp` show the page each dangling reference comes from. The "Example page" column was always empty, because the store kept no pages for a reference. The edges and `site` they read back now match the audit report's entity map, and `site` is the URL you audited rather than the site's origin (older audits that never recorded that URL still show the origin). New audits store the pages, and `squirrel analyze` fills them in for an audit stored by an earlier version.
- A finding in your dashboard for an element you fixed, or for one a rule update renamed, now resolves when a published audit checks that page again and lists every item of that check, even while the page still fails the check for another element. Before, it stayed open for as long as the page failed the check at all. A check that lists only some of its items, or could not finish its scan, keeps the rest open, because the audit can't tell they were fixed.
- `content/hidden-text` and `content/dev-leakage` skip a page that hits their scan limits when the part they read was clean, instead of passing it. The pass told your dashboard the page was clean, so a finding from an earlier audit that sat past the limit was marked fixed while it was still there. It now stays open.
- The configuration docs use the rule ids and option names the rules read. Entries such as `[rule_options."performance/ttfb"]`, `exclude_patterns` and `min_external_links` matched no rule or option, and an audit ignores an unknown rule id or option without a warning (`squirrel config validate` doesn't catch it either), so copying them changed nothing. `content/keyword-stuffing`'s `density_threshold` is a percentage (`3`, not `0.03`), and the URL patterns these rule options take are a substring, a `/segment/` or a `regex:`, never a `*` glob. The [rule options reference](https://docs.squirrelscan.com/configuration/rule-options) is corrected and points to the Options table on each rule's page, and the `squirrel init` page shows the config file the command really writes.

### Security

- The MCP SDK is updated to 1.32 for a published advisory in its OAuth client (GHSA-6qxp-vccf-f47h). `squirrel mcp` runs only the SDK's stdio server and the OAuth client is not part of the squirrel binary, so the CLI was not exposed.

## v0.0.104 — 2026-10-06

Pages kept out of search stop counting against title, description and heading checks, and four fixes from community bug reports cut false positives in structured data, image and accessibility checks.

### Changed

- Pages kept out of search are no longer graded on how they would look in search results. On a page whose robots meta tag or `X-Robots-Tag` header says `noindex`, `core/meta-title`, `core/meta-description` and `core/h1` record a skipped check instead of a finding, and `core/title-unique`, `content/duplicate-title`, `content/duplicate-description` and `links/orphan-pages` leave the page out. Scores can rise for sites with noindex pages such as thank-you pages, internal search or account pages, because those findings no longer count. Accessibility, security, performance and broken-link rules still check every page. When the homepage itself is noindex, as on a staging site or a Vercel, Netlify or Cloudflare Pages preview deployment, nothing is skipped, so a pre-launch audit still checks titles, descriptions and headings everywhere. The [rules reference](https://docs.squirrelscan.com/rules#pages-kept-out-of-search) has the details. Thanks to @deniskern for the report (#457).

### Fixed

- `schema/json-ld-valid` accepts an `ImageObject` (or an `{"@id"}` reference) for `image` and `logo`, and resolves `@id` references across the page's JSON-LD, so `@unhead/schema-org` (Nuxt) pages validate clean. Validation errors are no longer repeated under "Invalid JSON-LD syntax", and a page reused from the crawl cache is validated again instead of replaying the previous release's results. Thanks to @deniskern for the report (#463).
- `images/responsive-size` reports a small image only when its measured file is heavier than its displayed size needs, instead of flagging every thumbnail without `srcset`. Thanks to @deniskern for the report (#464).
- `a11y/color-contrast` reports only contrast it measured: an inline text and background color pair under 4.5:1. Guesses from class names and stylesheets, such as `text-gray-300`, are no longer findings. Thanks to @deniskern for the report (#465).
- `a11y/aria-dialog-name` identifies an unnamed dialog with no id by its classes and start tag (`dialog.newsletter-popup`) instead of a bare `dialog`. Thanks to @deniskern for the report (#462).
- Entity map findings link to the entity map guide at its new home, https://docs.squirrelscan.com/guides/entity-map/fixing.

### Security

- Dependencies are updated for published security advisories, including `smol-toml`, which reads `squirrel.toml`.

## v0.0.103 — 2026-10-05

Two rule fixes from community bug reports: fewer false accessibility warnings on honeypot and hidden fields, and noindex set by a response header now shows up in the report.

### Fixed

- `a11y/aria-hidden-focus` no longer reports elements a keyboard user cannot reach. Inside an `aria-hidden` region, an element with `tabindex="-1"`, a disabled form control, a hidden input, and anything under an `inert` or `hidden` element now count as not focusable, matching axe-core. Honeypot spam fields from form builders were the usual false positive, on every page that had the form. A link or button you can still Tab to inside `aria-hidden` is reported as before. Thanks to @deniskern for the report (#456).
- `core/robots-meta` now reports `noindex` and `nofollow` sent in the `X-Robots-Tag` response header, including the crawler-scoped form (`X-Robots-Tag: googlebot: noindex`). Before, a page kept out of search only by the header appeared nowhere in the report. Each message now names its source, so a directive set by a CDN or server config is easy to tell from one in the page source; existing robots meta tag messages end with "via robots meta tag". Thanks to @deniskern for the report (#457).

## v0.0.102 — 2026-10-03

The spend line after a signed-in audit now counts the same pages your report shows as audited.

### Fixed

- The cloud credits line after a signed-in audit counts the pages the report shows as audited: its coverage line ("Coverage: audited 12 of 12 known pages"), or its page count when there is no coverage line. Before, it used the crawl count, which also includes error pages such as a `404` kept for its broken-link finding, so the line could show more pages than the report did. A cloud render paid for a page that turned out to be an error is refunded when the audit completes, and pages a smart audit carries forward from an earlier audit are not charged again. The server settles the charge for every CLI version, so this changes what the CLI prints, not what you pay. The [credits page](https://docs.squirrelscan.com/cloud/credits) explains the count.

## v0.0.101 — 2026-10-02

The CLI's credit estimates and spend line now match how signed-in audits are billed, and a balance that can't cover the page limit lowers the limit instead of running out part-way.

### Changed

- Signed-in audits are estimated and billed at 50 credits plus 2 per audited page, however the page was fetched: plain HTTP, a cloud browser render, the render cache, a `304 Not Modified`, or a plain fetch after a render failed. Each page is charged once per audit, and rendering does not change the price, so choose `--http` or rendering for accuracy, not to save credits. A 19-page audit costs 88 credits.
- A cloud audit pays 1 credit per distinct external link it checks, and the same link on twenty pages is one check. Link checks the CLI runs for `squirrel audit`, and all internal links, stay free.
- A balance that can't cover the page limit now lowers the limit, with a notice saying how many pages it covers, instead of running out part-way. `[cloud] max_credits_per_audit` works the same way: its default of 1,000 covers 475 pages. Below 52 credits (the base plus one page) the audit runs local-only.
- `squirrel credits`, the out-of-credits messages and the consent prompt state the same price, and the cloud spend line after an audit matches what your balance was charged, for example `Cloud credits used: 88 (audit-base 50, 19 audited pages 38)`. Earlier versions are billed the same way, but their estimate and spend line can show less than was charged.
- The [failed audits guide](https://docs.squirrelscan.com/guides/failed-audits#troubleshooting) has a section for each cause a cloud audit can fail with, saying what it means, how to check it and what to do.

## v0.0.100 — 2026-10-02

Large audits use about half the memory and keep every page they crawl, an audit that cannot write its local store says so before it starts, and a round of rule fixes stops flagging module scripts, `<noscript>` fallbacks and CSP host wildcards that were never a problem.

### Changed

- Large audits use about half the memory. The rules phase no longer holds every page's findings until the report, and the report no longer reads every page body back out of the local store. A 4,000-page audit of 1.5 MB pages peaked at about 3 GB, down from about 5.8 GB, and the report step is several times faster. Findings and scores are unchanged.
- The local content store's 1 GB cap is configurable: `[storage] content_store_max_bytes` in `squirrel.toml` takes a byte count or a size such as `"4GB"`, and `SQUIRREL_CONTENT_STORE_MAX_BYTES` sets it for one run. The default is still 1 GB. `squirrel self doctor` shows the store's size, the cap and the last eviction, and warns when the store is over the cap.

### Fixed

- An audit never evicts its own pages from the local content store. Once a crawl outgrew the cap, the store pruned the audit's earliest pages before the rules read them back, and those pages quietly dropped out of the audit. An audit now keeps every page it stored until it finishes, even past the cap, and the next one prunes the store back down. When pages were evicted earlier, a re-audit requests them again in full and says how many, and `squirrel report` and a resumed audit say how many are missing.
- An audit whose local store it cannot write now stops before it starts, with one line naming the file, why (owned by root after a `sudo` run, blocked by a coding agent's sandbox, read-only, a directory, damaged, disk full) and the command that fixes it. Before, it failed partway with `attempt to write a readonly database`, or fetched every page, saved none and ended with a bare "No pages were crawled". Nothing is charged when the check fails (#403).
- A signed-in audit that fails within its first second, or whose terminal is closed, now shows as failed or cancelled in your dashboard. Before, it could be flipped back to running and an hour later marked "stopped reporting progress". Closing the terminal now cancels the run, the same as Ctrl-C.
- Pages that embed fonts as base64 in a `<style>` block no longer stall the audit. `a11y/color-contrast` read that CSS in quadratic time, so a chat widget's 428KB of `@font-face` data held one page for over a minute; the same page now takes milliseconds, with the same findings. `links/tel-mailto` had the same flaw on a mailto link wrapped around a long unbroken run of text.
- `perf/inp-hints`, `perf/render-blocking` and `perf/critical-request-chains` no longer count `<script type="module">` as render-blocking. Module scripts are deferred by default, `nomodule` scripts never run in a modern browser, and scripts with a non-JavaScript type (consent-gated `text/plain`, Partytown) never block either. The three rules now agree on which scripts block. Thanks to @deniskern for the report (#424).
- Rules no longer report content inside `<noscript>` as if it loads or renders. Tracking pixels, GTM iframes, and fallback images and stylesheets placed there for visitors without JavaScript stopped showing up as missing alt text, untitled frames, missing SRI and the like, on roughly 30 rules. Thanks to @deniskern for the report (#434).
- `a11y/aria-required-children` accepts the implicit roles of native elements, so `<input type="radio">` inside `role="radiogroup"` counts as a radio, and the same goes for options, list items, rows and cells. Thanks to @deniskern for the report (#435).
- `security/csp` no longer calls a host wildcard like `https://*.example.com` a bare `*`; a bare `*` host still warns (#427).
- `perf/source-maps` reports a source map from a shared bundle once, listing every page that loads it, with a separate finding per section bundle, instead of one finding per page.
- `crawl/sitemap-domain` and the `sitemap-orphans` checks list a 50-URL sample with the exact count. A 100,000-URL sitemap used to make a 12 MB JSON report on its own; it is now about 50 KB, and the orphan count no longer stops at 10,000.

## v0.0.99 — 2026-09-30

`squirrel setup` gets you from install to your first audit in about a minute, the CLI installs and updates the agent skills itself, `--no-publish` really does skip the publish, and `--disable-discovery-probes` turns off the pre-crawl requests that got some audits banned by server firewalls.

### Added

- `squirrel setup`: one guided first run. It signs you in (optional, local audits never need an account), installs the agent skills for Claude Code, Codex, Cursor and more (default yes), and turns on auto-update, then hands you the command for your first audit. Run it again any time: each step says when it is already done. `--yes` takes every default, `--dry-run` shows what it would do. The installers now end with one next step, `squirrel setup`.
- Running `squirrel` on its own shows a quick start and every command grouped by what it is for (audits, agents, cloud, settings), in place of a flat list that ended in `ERROR No command specified`. `squirrel --help`, group help such as `squirrel self`, and each command's `--help` use the same layout, with examples.
- The CLI, `install.sh` and `install.ps1` share one header: the pixel squirrel from squirrelscan.com, in the site's colours. It uses truecolor or 256 colours depending on what the terminal supports, a plain silhouette with `NO_COLOR` or piped output, and text alone without UTF-8.
- `squirrel feedback` works without a terminal, so an agent or a script can send it. Pass the text with `-m`/`--message`, as plain words, or piped on stdin and it sends without a single prompt. `--json` prints one result object and, on any failure, exits 1 with an error code and the web form's URL. `--run-id` and `--website-id` say which audit or site it is about, and `--email` sets the reply address, which otherwise falls back to the one you last gave, then your signed-in account's. At a terminal with no text it asks, as before.
- `send_feedback` on `squirrel mcp`: the local server gets the feedback tool the hosted one already had, sent through the same path as `squirrel feedback`.
- `squirrel audit --disable-discovery-probes`, or `[crawler] disable_discovery_probes = true` in `squirrel.toml`, turns off the requests an audit sends before its first page for the files agents look for: `llms.txt`, `/.well-known/*`, `/openapi.json`, `/swagger.json`, `AGENTS.md`, and the homepage fetched as GPTBot and Claude-User. Some firewalls ban a client for asking for `/swagger.json`. A common fail2ban "sensitive files" jail does exactly that, every request after it gets connection refused, and the audit fails right after it starts. robots.txt, sitemap discovery and the page you asked for still run. The flag wins over the config for one run, so `--disable-discovery-probes=false` sends the probes when the config turns them off. The [crawler docs](https://docs.squirrelscan.com/configuration/crawler#discovery-probes) list every request, and how to let the audit through your firewall instead.

### Changed

- Input piped to `squirrel feedback` is now the feedback itself, not answers to its prompts. A pipe left open and silent for 5 seconds counts as finished, so the command can't hang waiting on it.
- `squirrel skills` installs and updates the agent skills itself: no Node, no `npx`, no other tool. It reads the published `manifest.json` in [squirrelscan/skills](https://github.com/squirrelscan/skills), downloads only the files that changed, checks every one against its sha256, and only then writes the skills to `~/.claude/skills/` (`$CLAUDE_CONFIG_DIR/skills/` when set) and `~/.agents/skills/` (Codex, Cursor, Gemini CLI and other Agent Skills tools) as real copies, so it works the same on macOS, Linux and Windows. A failed or mismatched download writes nothing and leaves the previous install as it was.
- The commands: `squirrel skills` (the same as `squirrel skills status`: what is installed where against the latest version), `install [skill...] [--agent claude|agents|all] [--project] [--dry-run]`, `update [skill...] [--check] [--force] [--dry-run] [--json]` and `uninstall [skill...] [--agent ...] [--project]`, which removes only what squirrel wrote. `update --check` exits 1 when an update is available, and 2 when the check itself fails, for scripts and agents. `--project` means the repo you run it in (the nearest folder with a `.git`), and each repo's copies are updated from inside that repo.
- A skill file you edited is never overwritten silently. squirrel records the hash of every file it writes; `update` keeps an edited file and says so, and `--force` replaces it after backing your copy up to `~/.squirrel/skills/backups/`. Your own files in a skill folder stay put.
- Skills installed earlier with `npx skills` are taken over: squirrel updates them in place, replaces the symlinks `npx skills` made with copies, and removes them from its lock file after copying it to `.skill-lock.json.bak`, so the two tools stop updating the same folders. A skill folder that links elsewhere, such as your own checkout, or that holds another author's skill of the same name, is left alone.
- Auto-update keeps the installed skills current. On the first run after the CLI updates itself, a background job updates the skills you already have (never one you don't, and never inside a repo): no prompts, edits kept, once per version, a 60 second limit, and no network at all when none are installed. It follows `auto_update`, is off in CI and with `SQUIRREL_NO_UPDATE`, and `squirrel self settings set skills_auto_update false` turns off just the skills. It runs after the update has landed, so it can never fail or delay it.
- The agent skills and agent plugins have one home: [squirrelscan/skills](https://github.com/squirrelscan/skills). This repo no longer carries copies: its `skills/` directory and the Claude Code, Cursor and Agent Plugins manifests are gone. The Claude Code plugin (`/plugin marketplace add squirrelscan/skills`), the Cursor plugin and the Agent Plugins package each bundle both skills with the hosted MCP server there. None carries a version, so Claude Code versions its plugin by commit and every change to the skills reaches plugin users without a CLI release.
- If you added the `squirrelscan/squirrelscan` Claude Code marketplace, it keeps working: its plugin entry now points at squirrelscan/skills, so `/plugin marketplace update squirrelscan` then `/plugin update squirrelscan@squirrelscan` moves you over. The Cursor plugin can't redirect that way; install it from squirrelscan/skills.
- The discovery probes follow your rule selection. A probe goes out only when a rule that reads it is going to run, so `--rule-exclude ax` sends none of them and `--rule-exclude ax/api-discovery` leaves out the OpenAPI, Swagger and OAuth paths.
- The discovery probes queue behind `per_host_concurrency` and `per_host_delay_ms` like every page does. They used to go out 20 at a time, whatever those were set to, so a polite crawl was polite everywhere except in its first second. They are plain requests, so they keep those settings when cloud rendering loads pages one at a time.
- An agent experience check whose probe was not sent, or whose probe for a file like `/llms.txt` or `/.well-known/mcp.json` got no answer (a refused connection from a firewall that just banned the audit, or a timeout), says "not checked" (value `not-checked`) instead of reporting the file missing, and is not scored.

### Fixed

- `squirrel skills install` works again. In v0.0.98 it stopped with "No valid skills found" once the skills moved to their own repository; it now installs them from [squirrelscan/skills](https://github.com/squirrelscan/skills) directly.
- A mistyped command now says what you probably meant (`squirrel audti` suggests `squirrel audit`, `squirrel skills instal` suggests `squirrel skills install`) and exits 1 without a stack trace. A missing argument shows the command's usage and an example, and a command group run on its own (`squirrel self`) shows its help and exits 0.
- `squirrel -c <path> <command>` works: the config path given before the command was read as the command name ("Unknown command").
- `squirrel skills update` updates the skills. It used to pass a repository to `npx skills update`, which reads its arguments as skill names, so it matched nothing installed and changed nothing.
- `squirrel audit --no-publish` skips the publish. The flag never reached the command, so a signed-in run published anyway, or ended in "Could not auto-publish" when the connection failed. `--no-publish` together with `--publish` (or `-p`) now stops with an error before the audit starts, whatever the order. Before, the pair was accepted and `--no-publish` ignored.

## v0.0.98 — 2026-09-23

A crawl no longer slows down as your local page cache grows, and the entity map that travels with a report now carries a representative sample of a large site instead of an alphabetical slice of it.

### Fixed

- A crawl's speed no longer tracks the size of your lifetime page cache. Storing a page ended in a count over the whole content store, an aggregate no index can answer without walking every row, so a long crawl got slower as it went and the same audit took longer against a large cache than against an empty one. The store now answers from a running total, and pruning drains to its target in batches instead of stopping short and pruning again on the very next page. A 400-page audit against a roughly 1 GB store now matches the same audit against an empty one, 17.4s against 17.5s; before it was 28.2s against 17.8s on a cold store.
- The entity map published with a report keeps a sample of the site rather than its alphabetical head. Entities declared on several pages come first, then one-off entities stratified by type so a catalogue of thousands of products cannot crowd out the organisation, website and brand entities the map exists to show, and the per-page entities a graph hides by default are held to a small share. Every type present in the map keeps at least one entry.
- The copies of the entity map that travel are bounded and say what they dropped. The published copy and the copy inlined into an HTML report each have their own node, edge, string and total-size limits, and both now carry the number of entities, references and pages left out. A clipped map is no longer indistinguishable from a small site. The summary still describes the whole site, not the sample, so the totals you read are the real ones. Your local copy on disk is unchanged and stays complete.

## v0.0.97 — 2026-09-19

The macOS binaries carry a signature macOS accepts again, the installer stops blaming memory for a binary the system killed, and a `Sitemap:` line in robots.txt written without a scheme is read as the host it names.

### Fixed

- The macOS binaries are signed again. `bun build --compile` writes its bundle into the executable but leaves the linker's ad-hoc signature describing the file as it was before, so `codesign --verify --strict` failed on every darwin asset we have published, and a Mac that enforces signatures killed the binary on sight. That is what the installs failing on Apple Silicon with exit 137 were hitting. Both darwin binaries are now re-signed after the build and before anything hashes them, and a macOS step verifies the signature and the recorded hashes before a release can publish.
- The installer no longer tells a Mac user that a killed binary is out of memory. On macOS it names the two causes that are actually possible, a rejected code signature or security software, gives the command that tells them apart, and puts the macOS version in the report it sends.
- A `Sitemap:` line in robots.txt that leaves out the scheme is read as the host it names instead of as a path on the audited site. `Sitemap: example.com/sitemap.xml` is now fetched at `https://example.com/sitemap.xml`, where it used to be fetched at `https://example.com/example.com/sitemap.xml` and 404. A declared sitemap whose path is not one of the common locations is reached again, so its URLs count towards sitemap coverage, orphan pages and missing pages, and a sitemap declared on another host (a CDN) is fetched there, still without the audit's own request headers. The report no longer lists a robots.txt sitemap failure that only our own resolution created, stores the resolved URL in every field that carries one, and reports the missing scheme as a robots.txt problem rather than repairing it silently.

## v0.0.96 — 2026-09-17

Every audit now builds a map of the entities your site declares, a new command and five MCP tools read it, thirteen rules check it, and the leaked-secrets scanner went from a thousand false alarms on real sites to a few hundred correct public keys.

### Added

- **Entity map on every audit.** Structured data across the whole crawl is resolved into one graph (organisations, people, products, articles, and the pages that declare them), stored with the audit and embedded in every report format. Report-only: no score changes.
- `squirrel entities` queries that map: a summary of what your site declares, a lookup by `@id`, key or name, and `--list` over stored audits. `--type`, `--page` and `--problem` narrow the result in every output format, not just on screen.
- Export the graph as `csv`, `dot`, `graphml` or `mermaid`, alongside the existing `json`, `jsonld`, `html` and `markdown`.
- `squirrel entities --diff` compares two audits of a site and reports entities added and removed, `@id` changes, and new and resolved conflicts and dangling references. An entity is only called removed when every page that declared it was crawled again; anything else is reported as not crawled, so a smaller crawl never reads as a site that deleted its structured data.
- Five entity tools on `squirrel mcp`: `list_entities`, `get_entity`, `get_entity_graph`, `compare_entities` (with `occurrence_threshold`) and `get_entity_findings`. They read the local project store: no auth, no credits, no round trip.
- Thirteen `schema/entity-*` rules over the map: missing organisation and website entities, split identities, conflicting declarations, dangling references, orphans, publisher mismatches, type drift, `@id` format, missing `sameAs`, authors, and one local business per page. Each has a rule doc page.
- After a local audit, a signed-in user whose reports have never reached the cloud gets a one-line nudge to publish (with an explicit unlisted visibility). It shows once; the first publish switches it off for good.
- When an audit is refused for lack of credits, the CLI shows the cost, your balance, the reset date and an upgrade link scoped to the organisation that hit the wall, on the preflight warning and on `squirrel credits`. The wall also prints the balance again (it never did: the number was read from the wrong place in the response).
- After a published audit of a site on a recurring schedule, the CLI prints one line naming the cadence and the link that turns it off. When the site wanted a schedule but the plan's scheduled-site slots are spent, the line says so instead, with the plan's limit and an upgrade link. `squirrel report --publish` keeps a bare URL on stdout and prints the line on stderr. The line renders what the cloud sends, never a guess of its own.
- Leaked-secrets decodes what it scans: HTML character references, `\u` and `\x` escapes in scripts, and base64 runs that decode to text (data URIs and SRI hashes are never decoded). AWS access key ids, GitHub tokens, JWTs (Supabase `service_role` is high, `anon` is public, an expired token is a new `leaked-secrets-expired` info check), Algolia secured keys, Stripe, Slack and Sentry tokens are decoded offline so the finding carries what the token is, and a GitHub token with a bad checksum is dropped.

### Changed

- Leaked-secrets precision. Prefix patterns respect a left boundary, brand keywords must sit within 40 characters before the value, minified member keys no longer count as assignments, and public-by-design keys (PostHog, Shopify Storefront, Mixpanel, Raygun, and generic API keys under twelve public brands) report as public instead of leaks. On a private corpus of 383 real pages: 1,235 findings before, 352 after, none high. Scans are also faster.
- Leaked-secrets checked against a 197-site launch corpus. Twelve false-positive classes fixed, each paired with the real shape it must still catch: a run of `A` in a base64 payload is not a Twitter bearer token, a decoder table is not a Telegram token, a font CDN path is not a DigitalOcean key, a credential word in a ternary branch is not a key, a connection string with no password has nothing to leak, and Amplitude and Supabase publishable keys report as public while `sb_secret_` keys are now caught. On the 56 sites that fired at the previous release: 172 findings before, 0 after, with no true positive lost.
- The Discord bot token pattern no longer goes quadratic on long base64 runs (1.6 s to 2.5 ms on a 200 KB data URI page).

### Fixed

- Reports print the page limit you asked for alongside the one the run used, so a run clamped from 10,000 to 4,320 pages no longer tells you to raise a limit that was already higher.
- Merged check messages carry their counts instead of a bare `N`. When pages disagree on a count the message shows the range (`3 to 6 image(s) missing alt`); pages that disagree on any other number (a date, a size, a code) keep their own message instead of being merged. Digits inside words are left alone, so `H1` no longer reads `HN`.
- `perf/bad-caching` no longer fails a page that revalidates correctly. A document served with `max-age=0` or `no-cache` plus an ETag or Last-Modified declares a caching policy and passes; `no-store`, and a validator with no `Cache-Control` and no `Expires`, still do not. On the launch corpus this check failed 163 of 196 sites, most of them doing the right thing.
- `integrity/template-discontinuity` no longer calls a site's own signed-out or empty-state page "likely injected". A page that loads the site's own stylesheets or scripts is reported for review, never escalated; shared public hosts (font and script CDNs) do not count as the site's own. Escalation is now a warning rather than a failure, so one off-template page cannot zero Site Integrity, and the escalation is withheld when the crawl hit its page limit with fewer than `minBaselinePagesWhenCapped` pages (default 20).

### Docs

- New pages for the entity map (CLI, formats, cloud), cloud crawl scope, include/exclude patterns and authorised crawls; the rule catalogue counts refreshed.
- Scheduled audits: the docs now name every place a schedule is disclosed (report page, completion email, digest, CLI line), the resolved findings the digest lists, and what happens when a run is skipped for credits.
- Scheduled audits: a table of the five schedule states (off, active, capped, unschedulable, paused), what the dashboard shows for a site whose plan slots are spent, and how a freed slot is filled.
- Adding a website in the dashboard now asks for a scan depth (default surface) and a schedule (default weekly, on from creation); the docs page for adding a website describes both and what happens when the plan's scheduled-site slots are spent.
- The hosted MCP server's reference page lists its five entity tools, and the published API spec documents the entity export endpoint's eight formats and its new `exclude_type` parameter.
- The cloud entity map docs describe the dashboard's history view: metric series across audits and the change list between two audits, with the eight change kinds it can show and the one gap it cannot yet.

## v0.0.95

Two fixes for scores that moved when nothing on the site had, one for local audits
that reached out to the cloud, and an installer that works where GitHub does not.

### Changed

- Audits of `localhost`, loopback, and private-network addresses no longer hand anything to a hosted runner: no publish, no run registration, no cloud rendering, and no site added to your dashboard. This covers `squirrel report --publish` as well as `squirrel audit`, and internal names such as `box.local` and `metadata.google.internal` as well as private IP ranges. The audit, its report, and the content-based cloud analysis are unchanged, and the CLI prints one line saying the report stayed local. Hosted services cannot reach those addresses, so a dashboard site for one could never be screenshotted, re-rendered, or re-audited.

### Fixed

- Published cloud reports no longer count findings the CLI carried from its local
  store as pages crawled this run. A machine with an old local audit database
  could publish thousands of stale findings, which the cloud stored as first seen
  today and scored as if every one of those pages had just been crawled, swinging
  the health score by tens of points between identical runs. Carried findings keep
  the date the cloud last saw them, and the audited-page count is now the pages the
  crawl actually visited.
- Two page URLs that differ only by their query string are two pages again.
  Findings on `/p?id=1` and `/p?id=2` were stored under one URL, piling every
  page's issues onto a single entry in the report.
- A signed-in audit of a local or private-network address no longer submits its pages to the cloud render service, which charged on submit for renders the hosted browser then refused.
- The installer now downloads from install.squirrelscan.com when GitHub is
  unreachable, so an install no longer dies on networks that cannot reach
  GitHub's release hosts. Both sources are checksum-verified against the release
  manifest. Set `SQUIRREL_FORCE_MIRROR=1` to skip GitHub from the start, and if
  both hosts fail the installer now prints the two URLs it tried.
- A download host that answers with a sign-in or error page instead of the
  release manifest is now treated as a failed source, so the installer moves on
  to the other host rather than stopping on a parse error. This is what a
  captive portal or an intercepting proxy looks like.

## v0.0.94

A one-line follow-up to v0.0.93 for the cloud audits that still ended before
their first page: the quick crawl phase now waits for the entry page's retry.

### Fixed

- A quick cloud audit's crawl phase now holds the entry page's worst case. The
  130 s phase ended before the entry retry added in v0.0.93 could report, so a
  slow origin still failed with "no pages collected". Quick runs get a 210 s
  crawl phase and a 330 s runtime (the post-crawl slice is unchanged); surface
  and full are untouched. squirrelscan/repo#1699 squirrelscan/repo#2026

## v0.0.93

A release for the audits that never started. Two cloud fixes stop a slow or
oddly-shaped origin from ending an audit before its first page (one site had
failed every attempt since August), the CLI starts on a third of the memory so
`install.sh` no longer dies at the last step on capped machines, and a
re-audit of an unchanged site replays its rule results instead of re-running
them. Plus three contributed fixes from the community. We are convinced this is
the fastest way to crawl and audit a site, and it is now also the most patient
one.

### Changed

- **A re-audit of an unchanged site replays its rule results.** A page whose
  inputs its rules read are all unchanged is neither parsed nor rule-checked
  again; its stored results are replayed. On a 2,500-page site the warm rules
  phase falls from 110 s to 12 s and the warm audit from 143 s to 44 s, with
  the report byte-identical to a cold run. Site-scope rules always run. When
  the cache is on, template fan-out (#279) is off for that run, which costs the
  cold rules phase about 7%; set `SQUIRREL_RULE_CACHE=0` to disable the cache.
  Figures are in `benchmarks/2026-09-perf-program.md`. squirrelscan/repo#1990

### Fixed

- Cloud rendering now reserves time for its plain-HTTP fallback inside each
  page's fetch deadline: the render has the deadline minus 12 seconds to
  itself, then the plain fetch starts and races it, and whichever lands first
  serves the page. A render that finishes late but inside the deadline is still
  used, and a crawl stop mid-submit no longer leaves the server's render debit
  unrecorded. The cloud runner's per-page deadline rises from 12 to 30 seconds
  (the CLI's default) so a far-away origin no longer decides the audit; the
  preamble budget, sitemap walk window and entry-page retry that derive from
  it are documented next to the constant. squirrelscan/repo#2026

- A cloud audit of a site whose sitemap points at another domain no longer fails
  with "No pages were crawled from <site>: The operation was aborted." when the
  entry page's first fetch hits its deadline. The entry URL now gets one more
  plain fetch with a doubled deadline before the audit is given up (a `warning`
  event says so), an abort from a document fetcher classifies as a timeout that
  names the fetcher and the deadline instead of `unknown` with the runtime's
  text, and a crawl whose preamble budget runs out records a warning naming the
  budget. squirrelscan/repo#1699

- `squirrel` starts light. Every invocation used to evaluate the whole CLI
  (the audit engine and every rule package included) before parsing a single
  argument, which put `squirrel self install` at about 140 MB resident and got
  it killed (exit 137) at the last step of `install.sh` on memory-capped
  machines. Subcommands and the startup extras now load on demand, and the
  standalone binary is built with `--splitting`, so `self install` and
  `--version` peak at about 43 MB. Commands that need the engine load it when
  they run. #2023
- `install.sh` finishes the install itself when `self install` is killed by a
  signal (the file work needs no memory), then checks that the binary runs. A
  binary that will not run is reported under its own step with the binary and
  link paths, a memory figure, the swap recipe, and the cloud dashboard as the
  no-binary alternative, instead of "retry". #2023
- `squirrel self update` now checks that the binary your PATH resolves is the one
  it just installed, and says so when it isn't. It used to flip the symlink
  recorded at install time and report success on that alone, so a stale
  `install_bin_dir` (or a second `squirrel` earlier on PATH) left you running the
  old version after every "Updated to vX". A recorded bin directory that no longer
  exists is now dropped, and the update falls back to the default one. #293
- `squirrel self doctor` gained an Install location check: the recorded
  `install_bin_dir`, the link and the release version it points at, and the
  `squirrel` your PATH actually resolves, with a warning when they disagree. #293

- The script fetch cache is reachable again. It stored a script under the hash
  of its content but looked it up by the hash of its URL, so every audit
  re-downloaded every script. Both sides now key by URL, a cached script older
  than a day is fetched again, and a refresh replaces the stale row instead of
  keeping the first body forever. Thanks to @WilliamK112 for the fix. #182 #206
  #303

- The CLI's end-of-run report to the cloud is retried on transport errors and
  5xx responses, three attempts with a short backoff, so a completed audit is
  no longer left "running" on the dashboard until the reaper finds it. Thanks
  to @WilliamK112. #178 #208

- `install.ps1` enables TLS 1.2 before its first network call, so Windows
  PowerShell 5.1 with legacy protocol defaults can download the release. Thanks
  to @WilliamK112. #166 #207

## v0.0.92

A release about running again. v0.0.91 made a big audit fit in memory; this
one makes the second audit of the same site cheaper than the first, lets a
local audit crawl 10,000 pages, and cuts the rules pass on script-heavy pages
by 40%. It also adds the disk tooling a project database needs once audits
accumulate, and fixes the CLI minting API keys against the wrong organization
for accounts with more than one.

### By the numbers

Every figure is from the checked-in record in
`benchmarks/2026-09-perf-program.md`. Laptop rows are a cold `squirrel audit
--coverage full`, heap sampled after a forced collection at exit.

| | v0.0.91 | v0.0.92 |
|---|---|---|
| 2,500-page audit, wall time | 502 s | 177 s |
| 2,500-page audit, retained heap | 3,902 MB | 996 MB |
| 1,000-page audit, wall time | 194 s | 128 s |
| 1,000-page audit, retained heap | 1,662 MB | 565 MB |
| Largest local audit | 5,000 pages | 10,000 pages in 12 min, 5.4 GB peak RSS |
| SQL statements compiled on a warm 120-page re-crawl | 1,482 | 48 |
| Rules pass on a 1 MB script-heavy page | 274 ms | 165 ms |
| Page-rule CPU on a templated site (25 template-scoped rules) | | 13% less |
| Report assembly at 1,000 pages, peak memory | | about 150 MB less |
| Hosted publish merge carrying 60,000 prior findings | 330 MB | under 100 MB |
| Hosted re-audit of an unchanged 150-page site | 115 pages rendered | 17 rendered, report byte-identical |
| Project database after six audits of a 40-page site | 14.7 MB | 11.9 MB |

### Added

- **`squirrel self disk` shows where `~/.squirrel` goes, and `--prune` gets it
  back.** Every audit keeps its full history in the project database, so a
  re-audited site grows by roughly one audit per run (about 95 MB per audit of
  a 1,000-page site). `squirrel self disk` lists per-project and total usage.
  `squirrel self disk --prune --keep N` retires the audits beyond the newest N,
  prints the plan, asks, and then rebuilds the database so the space returns
  to the filesystem. `--keep` is required: a retired audit can no longer be
  rendered, and `report --list`, `--diff` and `--regression-since` reach into
  that history, so the window is your call. Retiring keeps everything the next
  audit reads (the newest page record per URL, sub-resources, links, images),
  so an incremental re-crawl still gets its `ETag`s. A retired audit stays
  listed, marked with the date its data was reclaimed, and `report`, `--diff`,
  `--regression-since` and `analyze` refuse it instead of rendering an empty
  report.

- **`squirrel keys` takes `--org`, and `auth whoami` says which org you are.**
  On an account with more than one organization, `keys create` minted against
  the newest one rather than the active one, silently. It now takes
  `--org <slug|id>`, lists the organizations and refuses when there is more
  than one and no `--org`, and `keys list` and `keys revoke` are scoped the
  same way. `auth status` and `auth whoami` print the active organization.

- **The audit says when `--max-pages` was clamped.** Asking for more pages than
  the cap allows used to run at the cap and say nothing. The audit now prints
  the requested and effective limits, and the JSON and LLM reports carry both,
  so a clamped audit is distinguishable from a complete one.

- **Template-aware rules.** Pages of one site share their chrome (header,
  navigation, footer, script stack) far more than their structure: a real
  storefront's 247 pages fall into 13 chrome clusters. Every page now carries
  a template cluster key, and page rules whose verdict depends only on the
  chrome (viewport, doctype, favicon, consent mode, tag manager, font and
  script delivery, subresource integrity, and others) run once per cluster
  with the verdict fanned out to the cluster's other members, with findings
  byte-identical to running them on every page. About 13% less rule CPU on
  that storefront. `SQUIRREL_TEMPLATE_FANOUT=0` turns it off.

- **The crawl says when its base is the wrong host of a pair.** When the seed
  redirects between the apex and `www` and the probe is refused, the crawl
  used to pin itself to the wrong host and drop every link as cross-domain,
  producing a one-page audit. The probe now sends a real user agent, recovers
  the base from the links it sees, and warns when the two disagree.

- **A project keeps its last 3 audits.** Re-auditing wrote a whole new crawl and
  retired nothing, so `project.db` grew by about one audit every time: roughly
  95 MB per audit of a 1,000-page site, forever, with nothing saying so. A
  successful audit now retires the audits older than the newest three, which
  turns that growth into a ceiling. Set the window with `[storage] keep_audits`,
  or turn it off with `0` or `false`. A retired audit stays listed and says when
  its data went; it can no longer be opened, diffed, or used as a
  `--regression-since` baseline, so raise the window if you keep an old audit as
  a reference. A run that ends `failed` or `blocked` neither retires anything
  nor takes a place in the window, and the page cache the next audit reads is
  never part of what goes: a re-audit after retirement still serves every
  unchanged page from its conditional GET. `squirrel self disk --prune` now
  offers to rebuild a project whose audits were already retired, which is what
  returns the freed space to the filesystem.

### Changed

- **The rules pass on script-heavy pages is 40% cheaper.** On a page carrying
  800 KB of inline script the rules phase cost 274 ms per page; it is now 165.
  The secret scan and keyword scans skip any pattern whose mandatory literals
  are provably absent from the page, the skip-link rule stops serializing the
  whole body once per heading, and two script rules stop counting with regular
  expressions that built arrays to read their length. Findings are unchanged.

- **The report reads a crawl's checks once, not twice.** Assembling the report
  loaded every rule result twice; it now loads them once and reuses the rows,
  which is about 150 MB less peak memory at 1,000 pages. The report also stops
  building per-page fields (response headers, image lists, structured data)
  that no output format or renderer ever read.

- **A warm re-crawl compiles seven statements, not thousands.** The storage
  layer prepared its per-page statements on every call; they are cached now,
  which takes a re-crawl of an unchanged site from about twelve compilations
  per page to well under one.

- **Hosted audits stream the carried side of the publish merge.** Finalizing a
  hosted re-audit held every previously open finding in memory at once, about
  5 KB each, so a site carrying 60,000 open findings needed 330 MB inside a
  128 MB worker. Prior findings now stream from a cursor and the report's
  carried side is a bounded per-rule sample with exact counts, which brings
  that case under 100 MB with the same scores.

- **A page fingerprint survives a Shopify cache regeneration.** Shopify rewrites
  request ids and shuffles app-block order between two fetches of the same
  page, which made every page look changed. The fingerprint now ignores those.

- **A local audit crawls up to 10,000 pages.** The hard cap on `--max-pages`
  and `[crawler] max_pages` was 5,000; it is now 10,000, on every plan, local
  audits being free either way. A 10,000-page audit peaks at about 5.4 GB of
  memory and takes about twelve minutes on a laptop, so the cap is a real
  ceiling rather than a formality: past it, split the audit by section with
  `include` patterns. Cloud audits follow their plan instead, and Team's
  ceiling rises to 10,000 with this release.

  Publishing a report from a crawl this size needs an API that accepts it, so
  update the CLI only after the hosted side has: an older server rejects a
  publish carrying more than 2,000 page statuses or 5,000 crawled URLs.

- **A local audit no longer holds the whole site in memory.** The CLI's
  post-crawl phases ran the resident pipeline: one parsed page plus its DOM per
  crawled page, held from the end of the crawl through the entire rules pass,
  and a second full read of every page to assemble the report. Retained heap
  grew about 1.5 MB per crawled page, so a 2,500-page audit ended holding 3.9 GB
  while the operating system's "resident" figure read a reassuring 1.4 GB.
  Every phase after the crawl now walks the pages table in batches sized to the
  site and drops each batch before reading the next, which is what the hosted
  runtime has done since v0.0.91. Reports are unchanged, page for page.

  Batch size follows the site's own average page against a byte budget.
  `SQUIRREL_STREAM_BATCH_BYTES` sets that budget (48 MB of raw HTML by default)
  and `SQUIRREL_STREAM_BATCH_PAGES` pins an exact page count instead. Turning
  the budget below roughly a dozen pages' worth is counterproductive: the same
  crawl becomes several times as many read-parse-collect cycles and peaks
  higher, not lower.

- **A 429 is reported as a rate limit, not a broken link.** The link rules used
  to count a rate-limited response as broken; it now needs the status lead-in
  like every other status.

- **Crawl bookkeeping fixes.** The frontier's page-exists check always answered
  yes; the content-store prune check answers from a covering index instead of
  a full scan on every stored page; the container's cloud-prefetch payloads no
  longer hold their pages alive after use.

## v0.0.91

A release about big sites. A 500-page audit of a store whose pages weigh a
megabyte each used to hold every parsed page in memory at once, run out of
room, and fail three times in a row after the crawl had already finished. The
audit engine now streams: pages are parsed in batches sized to the site, the
rules pass runs over one batch at a time, and the report is assembled from
per-rule tallies instead of from every finding at once. The same pass makes a
finding mean one defect instead of one defect per page, adds three content
rules for things that should never have shipped, and tightens the installer.

### Added

- **Three content rules for leftovers.** `content/placeholder-text` flags lorem
  ipsum, unrendered template tags such as `{{ user.name }}`, `[object Object]`,
  `undefined` in a table cell and `TODO` markers in visible copy.
  `content/unrendered-markup` catches literal markdown, escaped HTML and
  double-encoded entities that reached the page as text, and stays quiet
  inside code blocks and syntax-highlighted samples. `content/dev-leakage`
  finds `localhost`, private IP ranges, `staging.` and `dev.` hosts, preview
  deploys (`vercel.app`, `netlify.app`, `pages.dev`, ngrok) and plain `http://`
  links back to the site's own origin, on a production page.

- **A zero-page audit says why.** When the crawl fetches nothing, the report,
  the CLI output and the failure notice now name the cause: the host did not
  resolve, the certificate was rejected, the connection closed before a
  response, the origin timed out, or it answered with a 4xx or 5xx. Before,
  every one of those read "No pages were crawled".

### Changed

- **The audit engine streams instead of holding the whole site.** Link checks,
  asset fetches, the rules pass and the report are all built from batches of
  parsed pages rather than one array of every page. The batch is sized from a
  byte budget (48 MB of raw HTML by default, `SQUIRREL_STREAM_BATCH_BYTES`)
  divided by the site's own average page size, so a docs site with 20 KB pages
  and a store with 1 MB pages both fit. Peak memory now tracks the batch, not
  the page count. Progress output reports the sub-phases of the pass
  (universe, site fetch, page rules, site rules, assemble) as they happen.

- **A finding is one defect, not one defect per page.** An item-level finding
  such as a cross-origin script without Subresource Integrity now carries its
  own message and locator instead of inheriting the page's count ("26
  resources without SRI" on one page, "24" on the next). The same script
  missing on 400 pages is one finding with 400 affected pages. This also fixes
  the reverse defect, where unrelated items on the same page shared a
  fingerprint because the page count matched.

- **Longer budget for large full audits.** The per-page time allowance for a
  full-coverage audit rose from 4.8 to 7.2 seconds, so a 500-page audit of
  script-heavy pages reaches the one-hour ceiling instead of being cut off
  partway through the rules pass.

- **The installer pins its transport.** Every `curl` in `install.sh` now
  refuses anything but HTTPS (including across redirects), requires TLS 1.2 or
  newer and follows at most three redirects.

- **The CLI is built on Bun 1.4.** The runtime the `squirrel` binary is
  compiled with moved from 1.3.14 to 1.4.0, the release Bun rewrote in Rust.
  The visible effect is size: the Linux binaries that the install script and
  containers pull are 11 to 14 percent smaller (about 90 MB instead of 101 MB
  for glibc, 83 MB instead of 97 MB for musl and Alpine), the Windows binary
  is 8 percent smaller, and the CLI starts about 10 ms faster. Audit results
  are byte-identical across the two runtimes: the same sites produce the same
  scores, the same issue counts and the same reports. Every install target was
  built and run on the new runtime, including the Alpine and musl path.

- **A DNS failure is reported as a DNS failure.** Bun 1.4 is the first runtime
  that distinguishes a host that does not resolve from one that refuses the
  connection, and the CLI now passes that distinction through, so an audit of
  a mistyped domain says the name did not resolve rather than that the server
  was unreachable.

## v0.0.90

A release about sites that do not answer the way you expect. A store that
throttles, an origin that sends headers and then goes quiet, a seed URL that
bounces somewhere else: each of these used to produce a report that was either
wrong or silent about what it did not see. This pass teaches the crawler to
wait when it is told to wait, to give up when nothing is coming, and to say in
the report which of those happened. It also adds a compression check for
assets, closes three gaps in the leaked-secrets scan, and lets the CLI apply an
update it already knows about before it runs.

### Added

- **Rate limiting is handled as rate limiting.** A 429, a Shopify 430, or a 503
  that carries `Retry-After` now pauses every worker aimed at that host, drops
  it to one request in flight, and waits out the backoff (honouring
  `Retry-After` when the server sends one) instead of retrying three times in a
  second while the other workers keep firing. A new `[crawler] max_backoff_ms`
  setting (default five minutes) caps how long one host can hold the crawl.
  Throttled URLs are no longer reported as broken links or 4xx sitemap
  entries: they move to an "unverifiable" bucket, the report carries a
  `rateLimited` count and host list, and a crawl that lost pages this way is
  marked `partial` with a reason that names the host. The progress line says
  which host is throttling and how long it is waiting.

- **Uncompressed text assets are reported.** New `perf/asset-compression` rule
  flags stylesheets, scripts and other compressible text resources over 100 KB
  that were served with no content encoding, biggest first, with the pages that
  load them and the estimated saving. A server that gzips its HTML but not its
  CSS is a common misconfiguration and was invisible before.

- **The CLI applies a pending update before it runs.** When auto-update is on
  and an earlier background check already found a newer version, the next
  command installs it first and re-runs itself on the new binary, so a run
  right after a release no longer reports results from the version before it.
  The wait is capped at two minutes and any failure falls back to running the
  command on the current binary.

- **An agent setup prompt after login.** `squirrel auth login` now ends, in the
  terminal and on the browser success page, with the one-line prompt that
  points a coding agent at the setup docs, with a copy button.

- **Free plan schedules one website.** Scheduled audits are no longer the paid
  line. The free plan can schedule one website weekly or monthly; daily
  schedules and more websites remain on paid plans.

### Fixed

- **A stalled body no longer hangs the crawl.** Every fetch deadline was
  cleared the moment response headers arrived, so an origin that answered 200
  and then trickled or stopped its body could park the crawl forever before it
  had even started. The deadline now stays armed through the body read, in the
  crawler, the engine's script and external-link fetchers, and the CLI's own
  copies of them.

- **The crawl preamble has one budget.** The root probes that run before page
  one (redirect resolution, robots, llms.txt, well-known files and friends)
  share a single wall-clock budget instead of seven sequential timeouts, so a
  slow origin can no longer spend the whole crawl phase before fetching a page.
  A probe that ran out of budget is recorded as unknown, never as a confirmed
  absence. The sitemap walk runs on a progress window instead, so a site with
  many legitimate sitemaps is slow but complete.

- **A refused off-site redirect is disclosed.** When the seed URL redirects
  off its own domain the crawler refuses to follow it and audits the seed. The
  report now says so in every format, and says where the redirect pointed, so
  the scores cannot be read as being about a URL nobody visited.

- **Leaked-secrets finds three more shapes.** A quoted JSON key
  (`{"apiKey":"…"}`), an environment fallback (`process.env.KEY || "…"`), and a
  standard-base64 bearer token were each slipping past the scan. All three are
  detected now.

- **Leaked-secrets no longer reports a spaced-out checksum.** A `sha256` key
  with a run of whitespace before its value was read as an unnamed assignment
  and reported as a key. The look-back now spends its budget on characters
  that carry meaning, and refuses to read a word out of a fragment it cut in
  half, so a checksum stays a checksum and a real credential cut mid-name still
  reports.

- **Leaked-secrets is fast on pages with thousands of matches.** Overlap
  suppression compared every finding against every other, which was quadratic:
  an 875 KB page of 16,000 keys spent two seconds in that one loop. It now
  indexes by window and produces byte-identical results in a fraction of the
  time.

- **Markdown reports keep their metadata out of the warning.** The partial-scan
  hint was emitted as a blockquote in the middle of the metadata lines, and
  CommonMark's lazy continuation pulled the recovery note and the version into
  the quote. It is a plain line now.

### Changed

- **Domain stats are paused.** The domain-level summary (backlinks, referring
  domains, organic keywords and traffic, domain rank) described a site's market
  position rather than anything you could fix in the code, and it sat
  awkwardly next to everything else a report tells you. `cloud.domain_stats`
  now defaults to `false` and the section is no longer rendered or charged
  for. Reports that already captured it keep their section. It may come back.

## v0.0.89

A release about not crying wolf. A rule that reports a problem that is not there
costs more than a rule that stays quiet, because it teaches people to skim past
the whole category, and a handful of checks had a shape that looked like a defect
and was not: a redirect that no server ever sent, a checksum read as a leaked key,
a decorative image read as a missing description. This pass fixes those, tightens
how large sites and large reports are judged, and makes a few failures explain
themselves instead of leaving a bare error.

### Fixed

- **A redirect chain is only reported when a redirect actually happened.** The
  crawler normalizes a URL before it fetches it, so a link written one way and
  fetched another looked like a hop even though no server sent a 3xx. Both the
  redirect-chain and canonical-chain checks now build a chain only from responses
  the crawl actually observed, so a tidy site that simply writes its links in a
  different form than it serves them is no longer told it redirects to itself.

- **Attribute names are matched the way a browser matches them.** HTML attribute
  names are case-insensitive, but the parser was comparing them exactly, so
  markup that spells an attribute in camelCase (`inputMode`, or `ALT` in caps)
  slipped past the rules that read it. That was a quiet source of both missed
  findings and false warnings on framework-rendered pages, and it is fixed
  everywhere at once.

- **An empty alt on a decorative image is correct, not missing.** A spacer or a
  purely decorative image that carries `alt=""` and `aria-hidden` is doing the
  right thing, and the alt-text check no longer counts it as a missing
  description.

- **Checksums are no longer mistaken for leaked secrets.** A SHA-256 hash printed
  on a downloads or releases page is a 64-character hex string, which the
  leaked-secret scan was flagging as a possible key. It is not one, and it is no
  longer reported.

- **Mojibake detection leaves code alone.** The garbled-text check now skips
  `code`, `pre`, `samp` and `kbd`, where byte sequences that look like mojibake
  are usually just the sample being shown on purpose.

- **A large sitemap is held to the right limit.** A sitemap index is allowed
  50,000 child sitemaps, and each of those up to 50,000 URLs, but the check was
  applying the per-file URL limit to the index as a whole, so a healthy sharded
  site with more than 50,000 URLs across its shards was told its index was too
  big. The index and the shards are now each measured against their own limit.

- **Sitemap freshness reads the page's own date.** The lastmod-drift check now
  compares a sitemap entry against the page's own document-level date rather than
  the first date found anywhere in its structured data, so a sitewide
  organization or website node dated years ago no longer makes an up-to-date page
  look stale.

- **A first audit no longer implies a previous one.** Findings on pages the audit
  has not rendered yet are now labelled "unrendered" instead of "carried", which
  used to suggest a prior audit existed when it did not.

- **A large report records what it left out.** When a report reaches the cap on
  how much per-page detail it keeps for a single rule, it now records the true
  affected-page and check totals it clipped, so the coverage on a big crawl is
  never quietly understated.

- **An install killed for memory explains itself.** A `curl | sh` install on a
  small machine can be killed by the out-of-memory killer, which leaves no output
  at all, so the installer reported nothing but a number. It now names the likely
  cause and the ways out: add swap, move to a machine with more memory, or
  download the binary and place it yourself.

- **A malformed cloud response no longer ends the audit.** A success response
  from the hosted editor-summary that was missing its prose used to crash the run
  after the crawl had already finished. The CLI now takes what it can and
  completes the audit.

## v0.0.88

Two rules about the difference between a page that is linked and a page that is
supported. A site's navigation links every page from every other page, which
makes the whole site look evenly connected when most of it is not: a page whose
only inbound links are the ones repeated in the header and footer carries no
signal about what it is for or why it matters. The same template logic cuts the
other way for the site's own assets, where one shared layout should give every
page the same favicon and share image, and a page that disagrees is usually
running an older template nobody remembers owning.

The engine is now at 278 rules across 21 categories.

### Added

- **`links/no-contextual-inbound`** reports pages whose only internal inbound
  links come from sitewide chrome: the nav, header, footer or sidebar. Those
  links help discovery, but they are identical on every page, so they say
  nothing about the page they point at. The fix is a link from the body copy of
  a related article, hub or category page with anchor text that describes the
  destination, which is what passes topical relevance. The minimum count is
  configurable for sites that treat a single contextual link as enough.

- **`social/asset-divergence`** reports pages whose favicon, theme-color or
  fallback share image differs from the rest of the site. These come from one
  layout, so every page should carry the same three, and the ones that do not
  are a section that missed a redesign or a second layout still in service. The
  visible cost is a tab icon that changes as visitors move around and link
  previews that do not match. Per-page share images on articles and products
  are correct and are not reported: the comparison is against the fallback the
  rest of the site shares.

### Changed

- **Custom request headers are available on every plan.** Auditing a staging
  site behind an auth header is how you check work before it ships, and it was
  gated behind Pro. It is not any more.

### Fixed

- **`squirrel credits` linked to a page that did not exist.** The top-up link
  it printed had never resolved to anything. It now lands on the billing page
  for your account, and older versions of the CLI that still print the old
  address are redirected there too.

- **Running out of credits during an audit now says what to do about it.** The
  CLI printed a bare warning with no price and nowhere to go. It now reports
  the balance, what the audit needed, and where to top up or upgrade.

- **Reinstalling over a stale `squirrel` symlink no longer fails.** If
  `~/.local/bin/squirrel` pointed at a release that had been cleaned up, the
  installer refused to replace it. It now does. The install script also no
  longer dies part way through on systems where `sh` is dash, which is the
  default on Debian and Ubuntu.

## v0.0.87

A reliability fix for long audits. An audit is not just its crawl: once the last
page is fetched there is still link checking, rule evaluation, scoring,
rendering and publishing to do, and on a large site that second half can take
longer than the first. The CLI reported its progress only while pages were being
crawled, so for the whole of that second half it went quiet, and a run that was
working normally became indistinguishable from one that had died. Past a point
the server concluded it had died and marked it failed, discarding a completed
crawl and delivering no report.

The bigger the site, the more likely this was, which is the wrong way round.

### Fixed

- **A long audit is no longer given up on while it is still running.** The CLI
  now reports that it is alive for the entire run rather than only during the
  crawl, so the time spent on rules, scoring and rendering no longer counts
  against it. Audits of large sites that previously failed near the end, after
  the crawl had already finished, should now complete and publish. If one of
  yours did this, re-running it on this version is worth a try.

- **Interrupting a crawl now tells you how to resume it.** Crawls have always
  been saved as they go, and an interrupted one can be picked up where it
  stopped with `--resume` instead of started again. Nothing said so, so a
  cancelled crawl of a few hundred pages looked like lost work. Cancelling now
  reports how many pages are saved and prints the exact command to continue.

## v0.0.86

Three rules about the gap between what your markup claims and what your pages
actually show. Structured data is a promise made to a machine that never reads
the page, so nothing in a per-page validity check can tell you the promise is
false: a rating block is well-formed whether or not anyone can see a rating, and
a `lastmod` is a valid date whether or not anything changed that day. These
rules ask the second question.

The engine is now at 275 rules across 21 categories.

### Added

- **`schema/rating-scope`** reports `AggregateRating` markup that is not about
  the page it sits on. `schema/review` validates the shape of a rating block, so
  one sitewide rating emitted by a template passes on every page of a site,
  including the privacy policy. Two checks: whether a rating is visible anywhere
  in the page's own text, and whether the rated entity is the subject of a page
  where a rating could apply at all. A third-party review widget clears the
  first, since its badge is injected client-side and a raw crawl cannot see it.
  The finding names the page type and the rated entity, and frames the risk as a
  structured-data manual action rather than a validation error, because that is
  what it is.

- **`crawl/sitemap-lastmod-drift`** reports sitemap `lastmod` values that
  disagree with the page's own date. Two directions, because they come from
  different mistakes: a `lastmod` older than the page's `dateModified` usually
  means a stale sitemap or an inverted published/updated precedence, and one
  newer by more than a month usually means the field is stamped when the site
  builds. Each finding reports both dates and the gap in days. Pages carrying no
  date of their own are skipped rather than guessed at.

- **`crawl/sitemap-lastmod-churn`** reports `lastmod` values that have collapsed
  onto one or two days across the whole sitemap, which means they are stamped at
  build time and carry no freshness signal at all. Google News sitemaps are
  excluded: they hold about 48 hours of articles by design, so their dates are
  supposed to cluster.

### Fixed

- **Anchor text is judged per destination, not per link.** A card that links to
  the same page twice, once from its image and once from its headline, was
  reported as having empty anchor text for the image link. Only one link in such
  a group needs to describe the destination, and screen readers announce the
  group together, so the checks now evaluate links to a target as a unit.

## v0.0.85

Five new rules that grade a page against the rest of your own site instead of
against a fixed threshold. Every audit rule until now asked the same question of
every site on the internet: is this title too long, is this page too thin. That
works for the rules where one right answer exists, and it is useless for the
much larger class of problem where the only evidence something is wrong is that
one page disagrees with the other nine hundred. A 200 word page is thin on a
documentation site and normal on a news site. A product page missing `Product`
markup only matters because its siblings have it.

These rules learn the norm from your crawl and report the deviants, which means
they need a crawl big enough to have a norm. All five stay silent below 10
crawled pages, and stay silent when no clear majority exists, reporting a
skipped check that says which condition was not met rather than guessing. A site
that is legitimately heterogeneous should see nothing from them, and that is the
intended result, not a failure.

The engine is now at 272 rules across 21 categories.

### Added

- **`content/thin-vs-site-norm`** reports pages far shorter than comparable pages
  on the same site. Pages are grouped by section first, so a terse tag listing is
  not measured against your long-form posts, and the outlier test uses a robust
  spread rather than a mean, so a handful of very long pages cannot drag the
  threshold up and hide the thin ones.

- **`content/title-pattern-outlier`** learns your title template and reports the
  titles that break it. Most sites settle on one shape, `Page | Brand` or
  `Brand: Page`, usually because a template emits it. The pages that do not match
  are usually the ones a human wrote by hand or a migration missed: brand missing
  entirely, brand on the wrong end, a different separator.

- **`schema/coverage-outlier`** reports pages missing the structured-data markup
  their siblings have. If 90% of your product pages carry `Product` and a dozen
  do not, those dozen lose rich results, and nothing in a per-page check can see
  it because each page is individually valid.

- **`url/slug-convention`** reports URLs that break your site's own conventions:
  case, word separator, trailing slash, file extension. Mixed conventions
  usually mean two generations of routing coexisting, which is where duplicate
  content comes from.

- **`core/canonical-form-drift`** reports canonical URLs that disagree in form
  across the site, for example some absolute and some relative, or some with the
  `www` host and some without. Each one is individually valid, so per-page
  validation passes while search engines see an inconsistent story about which
  URL is the real one.

### Fixed

- **A site behind a WAF challenge is no longer reported as unreachable.** Adding
  a domain probed it first and accepted only a normal response. A site sitting
  behind Vercel's Attack Challenge Mode, Cloudflare's, or any similar protection
  answers that probe with a challenge rather than the page, and the domain was
  refused as if the site were down. The probe now treats any HTTP response as
  proof the site is there, because it is.

- **A crawl that lost its handshake no longer disappears.** If the network
  dropped the call that registers a run, the CLI retried and the server treated
  the retry as a second, unrelated run. The original became an orphan: work that
  had been done, could not be found, and showed up later as a failed audit. The
  registration now carries an idempotency key, so a retry resolves to the same
  run, and an orphaned run is adopted when its report is published.

- **Long crawls are no longer killed while they are working.** The job that
  cleans up abandoned runs measured age alone, so a genuinely slow crawl of a
  large site could be marked failed while it was still making progress. It now
  looks at progress before deciding a run is dead, and audits that were reaped
  and then delivered anyway are repaid.

- **Renders you did not get are no longer charged.** A page render that failed
  was still billed, and a run could spend past the estimate it quoted you when
  it started. Failed renders are refunded and spend is capped at the run's own
  quote.

- **Cloud audits run every rule you are paying for.** Audits started from a
  website or from the GitHub integration were dispatched without the flag that
  enables the paid services the rules depend on, so eight rules quietly skipped
  while the audit billed in full. Both paths now dispatch with those services
  enabled and a bounded credit cap.

- **A failed audit refunds the organization that was actually charged.** When a
  run failed after its base charge, the refund was aimed at the organization
  named in the request rather than the one billed. If you had not named one
  explicitly, those two were different and nothing was refunded at all.

- **A missing `robots.txt` is reported as an error, not a warning.** No
  `robots.txt` means no place to declare a sitemap and no control over crawling.
  That is not a nice-to-have.

- **Report issues are ordered by severity across the whole report.** Sorting
  happened inside each category, so a critical issue in the last category sat
  below a warning in the first, and the top of the report was not the worst of
  the findings.

- **Windows installs no longer fail with a permission error.** The installer
  linked the binary with a symlink, which needs Developer Mode or an elevated
  shell on Windows, and failed with `EPERM` otherwise. It now falls back to a
  copy. A failing `squirrel self install` also prints what actually went wrong
  instead of a bare exit code.

## v0.0.84

A crawl-correctness release. squirrelscan was requesting URLs your site never
links and then reporting the redirects it had caused. On any site whose URLs end
in a slash, which is the default on WordPress, Hugo and Jekyll, that invented
findings, and on some hosts it also spent part of the page budget on redirect
pages instead of your content.

### Fixed

- **The crawler no longer asks for a URL your site never linked.** URL
  normalization dropped the trailing slash before the request went out, so a site
  whose every internal link ends in `/` was asked for `/about` when it only
  publishes `/about/`. Two things followed from that, and both are fixed.

  First, the origin answered with a redirect, and `links/redirect-chains` and
  `crawl/canonical-chain` reported it: a redirect that existed only because we
  asked for it. Those findings were wrong rather than merely noisy, and they
  fanned out, because the check for links pointing at redirecting URLs then
  blamed nearly every page that linked the correct form. If your report listed
  pages redirecting to themselves with a slash added, that section should now be
  empty. Genuine redirects are unaffected: a page you really do link at a URL
  that really does redirect is still reported.

  Second, and only on some hosts: a few sites answer the no-slash URL with a
  `200` and a small JavaScript redirect page rather than an HTTP redirect. There
  is no redirect for the crawler to follow, so that page was stored and graded as
  though it were your article, and title, charset and word count were judged
  against a few hundred bytes of redirect script. In one 15 page crawl of a blog
  hosted this way, 12 of the 15 stored pages were redirect pages rather than
  posts. Sites that answer with an ordinary HTTP redirect were never affected
  this way, because the crawler followed it and stored the real page. If your
  site is in the first group, expect finding counts and scores to move in both
  directions: some checks stop failing because they had been grading a redirect
  page, and others start reporting because your content is finally being read.

- **A redirect chain no longer shows a status the hop never returned.** When a
  page is rendered in the cloud, the render service reports the page it landed
  on, never the statuses of the redirects that got it there. Those unseen
  statuses were filled in with the landing page's own status, producing chains
  that read `(200) → (200)`. A first hop that returned 200 did not redirect at
  all. Hops squirrelscan did not observe are now recorded as unknown and shown
  without a status, and no chain can claim a hop redirected while also reporting
  that it returned 200.

- **`squirrel auth status` explains an organization API key instead of blaming
  it.** An `sq_` organization API key works for audits, publishing and credits,
  but the identity lookup behind `squirrel auth status` and `squirrel auth
  whoami` accepts only the login token that `squirrel auth login` issues. That
  rejection was reported as the key being invalid, revoked, expired or from the
  wrong environment, none of which was usually true. It now says what actually
  happened, and tells you to unset `SQUIRRELSCAN_API_KEY` after logging in, since
  an environment key takes precedence over a session for every cloud call.

### Changed

- **A site that links both `/about` and `/about/` now has both crawled.** They
  are different URLs, and only a request can tell you which one redirects, so
  collapsing them into one meant the answer depended on which form the crawler
  happened to see first. Sites that link a single consistent form, which is
  nearly all of them, crawl exactly as before.

## v0.0.83

Three new rules, a rebuilt local-SEO check, and a crawl-correctness fix for seeds
that redirect off your site. The rule set is now 267.

### Added

- **`content/hidden-text` flags text and links hidden from visitors but left
  visible to crawlers.** Google's spam policies treat this as deceptive, and
  pages doing it can lose rankings or drop out of search entirely. The rule
  looks for the techniques that have no innocent explanation: an off-screen
  `text-indent`, a zero font size, same-on-same colour, a zero-size clip. It
  deliberately does not accuse you over `display:none` or `opacity:0` on their
  own, because that is what every accordion, modal, and scroll-reveal library
  writes. Content revealed inside a `@media` block, by a transition on a
  compound selector, or alongside a transform is read as UI rather than
  concealment. It is a warning at weight 6, and escalates to a failure only when
  hidden *links* are involved, which is the stronger spam signal.
- **`a11y/autocomplete-tokens` checks that fields collecting a person's own data
  carry the right autofill token.** Name, email, phone, address, and payment
  fields with the correct WHATWG token fill in one tap, which is the difference
  between a completed checkout and an abandoned one, and WCAG 2.1 success
  criterion 1.3.5 requires it. Section and shipping/billing prefixes are
  understood. A token the browser does not recognise is ignored outright, so a
  typo like `firstname` is worse than nothing, and `autocomplete="off"` on
  personal data does not stop autofill in modern browsers, it only stops the
  accurate kind.
- **`a11y/input-types` checks that fields use the right input type and keyboard
  hint.** `type="email"`, `type="tel"`, `type="url"`, and `type="number"` each
  summon the right mobile keyboard and bring free browser validation with them.
  The rule also flags `type="number"` on digit strings such as postal codes,
  phone numbers, and card numbers, where it strips leading zeros and silently
  discards anything that is not a valid float, and `novalidate` on a form that
  still declares `required` or `pattern` and ships no replacement validation.

### Changed

- **`local/nap-consistency` now compares your business details across the whole
  site.** It used to judge one page at a time. It now collects the name, address,
  and phone from every crawled page and reports when the same value is rendered
  several different ways, which is the drift that actually costs you local
  citations. Phone numbers declared in `tel:` links count alongside JSON-LD, so a
  footer that formats the number differently from your markup is visible. The
  cross-page half only fires once enough pages declare a signal, and the rule
  still skips sites with no local-business signal at all.
- **`security/form-https` now separates a real downgrade from an already-insecure
  page.** Actions are resolved against the page URL, so a relative or
  protocol-relative `action` inherits the page's scheme instead of being guessed
  at, and `formaction` on submit buttons is read too. An HTTPS page posting to
  `http://` now fails: the padlock tells the user they are safe while the
  submission travels in the clear. An HTTP page posting to `http://` stays a
  warning, and a page with nothing to submit reports as info rather than passing
  silently.

### Fixed

- **A seed that redirects off-site no longer re-bases the whole audit.** If the
  URL you passed redirected to another site, that target became the audit's base:
  every root probe (robots.txt, llms.txt, sitemap discovery, the `.well-known`
  and agent-manifest sweep) went to a host you never named, and the target's
  content was stored and reported under your seed's name. A site redirecting to a
  CDN or a parked domain produced a report describing the target while claiming
  to describe the seed. The base is now pinned to the seed. A redirect is adopted
  only when it stays on the same registrable domain and port, so `http` to
  `https` upgrades and apex to `www` bounces still work; one that leaves is
  refused, and the refused target is recorded as the report's `finalUrl` so you
  can still see it. The same rule applies per page: a page whose redirects landed
  off-site is dropped rather than filed under your audit, unless your own scope
  config admits it.
- **Building objects from untrusted keys is hardened.** Keys taken from crawled
  content can no longer reach an object's prototype.
- **The install endpoint always serves the current release.** Release channel
  metadata and the install scripts are now published as part of the release
  itself and verified against the live endpoint before the run is allowed to
  finish, so a new version cannot be announced while the installer still hands
  out the previous one.

## v0.0.82

Follow-ups to the v0.0.81 security release, plus two crawl-correctness fixes.
Pages listed in a sitemap with query strings are now crawled at the right URL,
and a single network blip no longer takes down a whole audit.

### Fixed

- **Sitemap URLs with query strings are crawled correctly.** XML requires `&` to
  be written `&amp;` inside a `<loc>`, and that escape was surviving into the
  URL the crawler enqueued. A sitemap entry for `?a=1&amp;b=2` was fetched
  literally, so those pages 404'd or were audited as the wrong URL, and on a
  site that paginates or filters through query strings that can be most of the
  sitemap. All five predefined XML escapes are now decoded, in a urlset and in
  the child entries of a sitemap index.
- **A single network blip no longer aborts the audit.** The pre-flight
  reachability probe had no retry, so one transient DNS failure, connection
  reset, or timeout ended the run before the crawl started. It now makes up to
  three attempts with a short backoff, inside a 20 second overall budget so a
  genuinely unreachable site still fails quickly. Only transient failures are
  retried: a refused connection or an HTTP error is still reported on the first
  attempt.
- **The bounded-read guard now covers every path.** v0.0.81 bounded untrusted
  response bodies as they stream. On the fallback path taken when a runtime
  hands back no readable stream, the limit was still applied only once the body
  was in memory. That path now refuses an over-declared `content-length` before
  reading anything, and truncates by bytes rather than characters, so a
  multi-byte character cannot split at the boundary.
- **Builtin crypto imports are explicit.** The crawler and the fetchers imported
  `crypto` unqualified. That is an undeclared dependency which can resolve to a
  deprecated npm stub instead of the runtime builtin, depending on what else is
  installed. Both now import `node:crypto`.

## v0.0.81

A security release, plus two new content rules. Audits now treat everything a
site tells them to fetch, and everything a site tells them to print, as
untrusted, and `squirrel self settings` no longer prints your credentials.

Everyone should update. If you audit sites you do not control, or you use
`-H/--header` to pass authenticated headers, update before your next run.

### Added

- **`content/stale-copyright` flags a footer year that has fallen behind.** A
  copyright year stuck in the past is the most common "this site is abandoned"
  signal a visitor sees, and it costs nothing to fix. It is a warning at low
  weight, so one templated footer repeated across every page cannot dominate
  your content score.
- **`content/mojibake` flags encoding corruption in visible text.** Catches
  garbled sequences like `â€™` and `Ã©`, and replacement characters, in the text
  your visitors actually read. These almost always mean a template, export, or
  CMS migration lost the original encoding, and the same corruption is usually
  sitting in fields you cannot see, such as meta descriptions and alt text.

### Fixed

- **Redirects can no longer change protocol.** Every fetch derived from page
  content, including redirect targets, sitemap and RSL references, `Link`
  headers, and client-side meta refresh, is now restricted to `http` and
  `https`. Previously a site could redirect an audit to a non-http URL and have
  the result stored in the report.
- **Custom headers stay on their origin.** Values passed with `-H/--header` are
  now scoped to the origin you sent them to and are dropped when a redirect
  crosses to another origin, on auxiliary probe requests as well as page
  fetches. These values are documented as secrets, so this closes a path where
  a redirect could forward them to a host you did not choose.
- **A hostile response can no longer exhaust an audit's memory.** Every read of
  an untrusted response body is now bounded as it streams and cancelled at the
  limit: robots.txt, sitemaps, `llms.txt`, `.well-known` documents, RSL,
  fetched scripts, and page bodies. The previous guards could not do this. A
  `content-length` header is absent on a chunked response and reports the
  compressed size on an encoded one, and the size limit was otherwise applied
  only once the whole body was already in memory. A small compressed file that
  expands to gigabytes now stops at the limit instead.
- **A site can no longer repaint your terminal.** Page text reaches the console
  report and the `text` and `llm` outputs through many fields, and it could
  carry terminal control sequences: a site could embed an escape that clears
  your screen and prints its own "0 issues found" over the real result. Control
  characters are now stripped where the report is written. The console keeps
  colour codes, which can only change how text looks and never move the cursor
  or clear the screen, so the report itself is unchanged.
- **`squirrel self settings` redacts credentials.** The command printed the
  stored auth token, and any provider keys held in the plaintext fallback used
  when the OS keychain is unavailable. Output is now redacted. If you have
  pasted this output anywhere, rotate the token with `squirrel auth login`.
- **Project names cannot escape their directory.** A `[project] name` in
  `squirrel.toml` is now contained before it is used to build the local
  database path.
- **Repo-local settings are limited to safe keys.** A `settings.json` inside a
  checkout can now only influence the documented writable settings, so cloning
  an untrusted repository cannot redirect where the CLI installs updates.
- **Consistent lowercase branding.** The product is "squirrelscan" everywhere,
  including the text report title and the database lock warning.

## v0.0.80

The CLI is now open source under MIT, with the public repo set up as the canonical
home for the CLI and docs. This release also hardens the public surface and makes
sure the telemetry opt-out is honored everywhere.

### Added

- **MIT licensed CLI.** `squirrelscan` is now open source under MIT.
- **Public repo source of truth.** CLI builds and docs now come from the public
  repository.
- **Telemetry opt-out respected everywhere.** `NO_TELEMETRY` is honored by the
  CLI and install flow.

### Fixed

- **Public-repo hardening.** Release and update paths were tightened to avoid
  command injection, traversal, unsafe URL handling, and Markdown injection
  issues.
- **Parser and sanitizer performance issues.** Several regex-heavy paths were
  rewritten to avoid ReDoS-style slowdowns.
- **Secret and scheme filtering tightened.** Unsafe URLs and non-http(s) inputs
  are now rejected more consistently.

## v0.0.79

Clearer page limits, more armor for audits of slow or messy sites, and a lot of under-the-hood groundwork for auditing much bigger sites. More on that soon.

### Added

- **Audits tell you when they hit your plan's page limit.** If a site has more pages than your plan covers in one cloud audit, the report and your audit listings now say the crawl was capped and at what count, instead of quietly auditing a subset. Coding agents get the same notice through the MCP server, so your agent knows it saw part of the site, not all of it.
- **`squirrel crawl` gets the speed controls.** The `--concurrency` and `--per-host` flags and the localhost fast path that `squirrel audit` gained in v0.0.74 now work on the standalone crawl command too.

### Fixed

- **Very slow or bot-hostile sites can no longer stall a cloud audit.** Analysis of each asset and network probe now runs under its own time budget, and sites that drip-feed bytes to waste crawler time are detected and cut off. An audit of a hostile site finishes with what it could get instead of hanging until the overall timeout.
- **More publish hardening for messy sites.** Absurdly long URLs are skipped during the crawl instead of gumming up the works later, every remaining free-text field is trimmed at publish time, and size limits are now enforced byte-accurately so emoji and other multi-byte characters can't split at a boundary. This closes out the class of failures where one extreme page could sink an otherwise good report.

## v0.0.78

A reliability release for cloud audits. Heavy sites that used to kill the audit engine outright now complete, the easiest way for a good audit to die at the finish line is gone, failed audits always refund, and audits show you they are alive while they work.

### Fixed

- **Audits of heavy sites complete instead of dying silently.** Sites with very large pages could exhaust the audit engine's memory mid-analysis: the audit went quiet and eventually showed up as timed out, with no report after multiple retries. Audit engines now run with 16x the memory and 8x the CPU, and the exact audits that failed this way now run to completion. If the engine ever does die, the audit is marked failed within moments, with a clear message and an automatic refund, instead of hanging in silence.
- **Audits no longer fail because a page has very long text.** A single oversized headline, or any absurdly long string anywhere on a site, could fail the whole audit at publish time: no report, just a refund and a shrug. Publishing now trims display text to fit instead of rejecting the report, across every field, and the same guard covers long lists (a site with issues on more than a thousand pages could trip it too). Big messy sites are exactly the ones that need auditing, so this one mattered.
- **Blocked-site audits refund automatically.** When a site blocks the crawler outright (bot protection, 403s at the door), the audit failed but kept its base charge, because the failure notice it published counted as a delivered report. Refunds now check what the report actually says. Every failure path, blocked, down, errored, cancelled, or stalled, nets zero credits.
- **Post-crawl steps have hard deadlines.** One audit sat for 52 minutes in a stuck enrichment call after its crawl had already finished. Every post-crawl step now has a deadline: a hung enrichment is dropped, its section is omitted, and the audit finishes with everything else intact. An overall backstop bounds the whole run even if a future step misbehaves.
- **Deleted websites stay deleted.** If a bookkeeping step failed during a delete, the site could keep showing up in your website listings until you deleted it again. The record now retries durably until it lands.

### Added

- **Live heartbeat while an audit works.** The audit feed now shows "still working" progress every 30 seconds through the slow parts, so a long analysis is visibly alive instead of frozen, and a genuinely stuck audit is caught and refunded much sooner.

## v0.0.77

Fixed issues now actually clear themselves. If you fixed something on a page that a later crawl never revisited, the finding used to sit there open forever and drag your score down. Three separate causes, all fixed. Reports also tell you what they scanned, label anything carried over from an earlier crawl, and five false positives are gone.

### Added

- **Reports disclose their scan scope.** Every report now states what it actually looked at: how the run started, how deep it crawled, how many pages it covered, and how to run a full scan when you want the rest. No more guessing whether a clean report means "clean" or "barely looked".
- **Carried-forward findings are labeled everywhere.** A finding on a page that wasn't re-crawled this run is now marked as carried, with per-rule rollups ("4 of 12 pages carried from previous crawls") in the cloud report, the dashboard, and `get_report` over MCP. When a rule is clean on every page checked this run and stays red only because of carried pages, it says so, so you can tell "still broken" from "probably fixed, not re-checked yet".
- **"Was on N pages" expands to the actual URLs.** In both the cloud report and the dashboard you can open the affected-page list, show all of them when it's long, copy the lot as plain text, and see which URLs were checked this run versus carried over.
- **Agent clients get tool hints over MCP.** Tools now advertise whether they only read, whether they change anything, and whether they touch the outside world, so agents can decide what's safe to call without asking first.

### Fixed

- **Fixed issues clear instead of piling up.** Findings on pages that a later crawl never revisited stayed open indefinitely, and the accumulating warnings kept pushing the health score down. Three causes, all fixed: crawls now seed the frontier with pages that have open carried findings (and stop wasting budget on URLs that are known to be gone), reports over 100 affected pages per check can now resolve pages that were clipped from the published sample, and a page confirmed still failing this run gets a fresh "last seen" stamp instead of looking unconfirmed. On a large site with thousands of stale carried warnings, this is the difference between a score that recovers and one that only ever falls.
- **One health score, not two.** The score in your terminal and the score on the published report could disagree on the same run (84 in one place, 56 in the other). The published score is now authoritative everywhere.
- **A burst of cloud audits no longer wedges dispatch.** Stopped audit containers held onto their instance slots, so five audits in quick succession could block new runs for up to an hour. Containers are now torn down properly when a run ends.
- **Privacy policy pages are found where they actually live.** A `/privacy` page titled "Privacy Policy" and linked from the footer was reported missing. It's detected now.
- **No more phantom Angular on Tailwind sites.** Class names like `tracking-tight` and `leading-relaxed` contain `ng-`, which was enough to report Angular on sites that have never seen it. Detection now requires real framework signals.
- **Cookie-consent checks read the page, not the prose.** A page that merely mentions GDPR or cookies (a privacy policy, for instance) was treated as if it had a consent banner. The check now looks for actual consent machinery.
- **Soft 404s confirm before warning.** A page that briefly served an error shell during the crawl could produce a finding you couldn't reproduce a minute later. Findings are now confirmed before they're reported.
- **Honeypot fields stop failing accessibility.** Hidden anti-spam form fields were reported as focusable hidden content with no useful advice. They're now recognized, downgraded, and told exactly what to add (`tabindex="-1"`).
- **Malformed publish dates are caught.** A raw database timestamp in `datePublished` passed validation silently. Structured-data dates are now validated as real ISO 8601.
- **`squirrel self doctor` stops suggesting you delete your settings.** A permission error reading the user settings file was reported as corruption, complete with a destructive "delete this file" hint. Permission problems are now reported as permission problems.
- **The updater speaks up when it keeps failing.** If background auto-updates fail repeatedly, the CLI now tells you plainly to run `squirrel self update` rather than quietly staying out of date. Commands also wait for a pending update to settle before exiting, so an update in flight isn't cut off mid-write.

### Faster

- **Probe responses stream with a hard size cap.** Checks that fetch supporting files no longer read an entire oversized response into memory before deciding they don't need it, which trims both time and memory on sites with large assets.

## v0.0.76

Big audits publish again, and two false positives are gone. Reports now stay under the publish limit no matter how many pages you crawl, you get warned before starting a cloud audit you can't afford, and a failed publish refunds the whole audit. Plus a new check: soft 404s.

### Added

- **New check: soft 404s.** Pages that return HTTP 200 but actually render "page not found" content (framework error shells, not-found titles) now get flagged. Search engines treat these as thin or duplicate content, and they usually mean a route is silently broken. Detection is conservative: it requires multiple strong signals before flagging, so a short page with an unlucky title won't trip it.
- **Content and legal checks skip error pages.** Rules like cookie consent and content quality no longer judge a page that is really a 404 in disguise. That was the source of phantom "missing GDPR consent" warnings on sites whose error pages leaked into the crawl. Skipped pages are shown as skipped, not silently dropped.
- **Know the cost before you spend.** Cloud audits now estimate their credit cost up front (flat base plus per page) and warn you, or ask for confirmation in a terminal, when your balance won't cover it, instead of burning credits on a run that can't finish the way you wanted.

### Fixed

- **Large reports publish again.** Publishing a big audit (hundreds of pages) could fail with "report exceeds 5MB" even though the real limit is 20MB. Two bugs, both fixed: the error message quoted a stale limit, and site-wide findings embedded every crawled URL, so payload size grew with crawl size. Findings are now sampled (up to 100 pages per finding, with a count of how many more there are), which keeps any report, from 10 pages to thousands, comfortably under the limit. The CLI also checks the size before uploading and trims further instead of failing after the crawl.
- **Cloudflare Turnstile is no longer invisible.** Forms protected by Turnstile (and other CAPTCHAs) using the explicit-render or preloaded loader pattern were flagged as unprotected. The check now recognizes preload hints and empty widget mount points, so protected forms pass.
- **Failed publishes refund the audit.** If your report can't be published because of a size limit or a server error, the entire audit's credits are refunded automatically instead of leaving you charged for a report you never got.

## v0.0.75

Credits stop being a mystery: every audit now shows exactly what it cost and why, and your org gets a full transaction log. Also the first release to arrive on Windows through the repaired self-updater: if you're on 0.0.74, this update installs itself.

### Added

- **See exactly what every audit cost.** Cloud audit reports now include a cost breakdown: the flat audit base, each rendered page, cache hits, and any refunds. It appears on the report page in the dashboard, and agents get it too: `get_report` over MCP includes a cost summary, and a new `list_credit_transactions` tool pages through your org's full credit ledger. There's also a new Transactions view in dashboard settings showing every grant, debit, and refund. If your per-audit cost seems to swing, this is where you see why: only pages whose source changed get re-rendered, so audits right after a deploy render (and bill) more pages than audits of a quiet site.
- **`squirrel feedback` learned categories.** An interactive picker (or the `--category` flag) files your note as a bug report, feature request, praise, confusion, missing data, or tool ergonomics, and records which CLI version it came from. The same categories run through the CLI, MCP, dashboard, and website, so feedback lands in one place no matter where you send it.
- **Delete websites for real.** A new `delete_website` MCP tool (with dashboard support) removes a site and immediately frees the slot against your website cap.
- **Dashboard polish.** Tracked issues can be filtered by how they were found (full crawl vs smart audit), and page-limit settings now show the effective cap when a plan ceiling clamps a custom value.

### Fixed

- **`squirrel self doctor` no longer cries corruption over a permission error.** Running doctor from a directory it can't read (locked-down CI images, restricted shells) misreported healthy settings as corrupt and exited non-zero. Permission problems on the working directory are now reported as exactly that, and the rest of the checkup runs normally.
- **MCP sessions no longer drop when tokens refresh concurrently.** Two clients refreshing the same session at the same time could race and knock each other out; a short reuse window now lets both land on the rotated token.

### Faster

- **Repeat cloud audits skip redundant summary work.** Summaries for pages unchanged since the last run are served from a content-keyed cache instead of being recomputed, so re-audits finish sooner.

## v0.0.74

Pick your rules and skim your results: audits gain include/exclude filters and a summary mode, local dev crawls get dramatically faster, and Windows self-updates stop dying mid-download. Plus a batch of sharp-edge fixes across auth warnings, settings handling, and cloud publishing.

### Added

- **Filter which rules run with `--rule-include` / `--rule-exclude`.** `squirrel audit --rule-include ax,performance` runs only those categories; `--rule-exclude images` skips them. Bare names cover a whole category, `category/rule` targets a single rule. The report is marked partial and the health score recomputes from what ran. Typos, contradictory filters, and `--fail-on` gates against excluded categories all error before crawling instead of wasting a run.
- **`--summary` for a quick score check.** Console output trims to the score, category breakdown, and issue counts with no per-issue detail: handy for CI logs and fast re-checks. Works on `squirrel audit` and `squirrel report`.
- **Localhost audits are much faster.** Plain-HTTP loopback targets (your dev server) automatically skip the polite per-host crawl delay, and new `--concurrency` / `--per-host` flags control parallel fetches. Public sites keep the respectful defaults.

### Fixed

- **Windows self-updates no longer die mid-download.** The background updater ran as a detached child that Windows kills the moment the parent command exits (Job Object semantics), so updates silently never landed. The update now runs in-process with a bounded grace period at exit, and downloads are atomic: a killed update just retries next run.
- **A corrupt or unreadable session file now warns loudly in every command.** Cloud-touching commands explain the session could not be loaded and how to check it, instead of silently running anonymous. When an environment token authenticates the run anyway, the warning is suppressed entirely: no more false "running anonymous" on authenticated CI runs.
- **Settings lookup no longer mistakes permission errors for missing files.** An unreadable parent directory now surfaces a clear error instead of silently skipping your local settings.
- **Windows users get pointed at the right installer.** Running install.sh from Git Bash or MSYS now prints the PowerShell one-liner instead of a dead end.
- **Cloud publish reliability:** oversized robots.txt content is clamped instead of rejecting the whole report, and a timing window where a just-published report's run could still be reaped and refunded is closed.

## v0.0.73

Hosted MCP grows up: sessions renew themselves instead of expiring, connecting shows exactly what you're granting, and agents get a direct feedback channel. Plus a friendlier installer and a stack of cloud reliability fixes.

### Added

- **Hosted MCP sessions no longer expire out from under you.** Connecting over OAuth now issues rotating refresh tokens, so a session renews itself silently instead of going stale and demanding a browser re-consent every 30 days. Any replay of an already-used refresh token revokes the whole session family on the spot.
- **The MCP consent screen shows exactly what you're granting.** Approving a client now lists each permission (run audits, view credits, create API keys) with individual toggles, and the required read access is clearly marked. A client that asks for nothing specific no longer receives a full-access grant by default.
- **Agents can send feedback mid-session.** A new `send_feedback` MCP tool takes a category and a message, optionally tied to a run or website, so an agent can report confusing output or missing data the moment it hits it. Works with read-only credentials.
- **The terminal report now leads with the big picture.** `squirrel audit` output opens with the four top-level group scores as a bar breakdown, and categories are ordered most-severe-first, matching the other report formats.
- **A friendlier install.** The install script greets you with the CLI's own banner and finishes with a numbered get-started guide: first audit, agent skills, cloud login, plus shell completion and `squirrel self doctor` hints.
- **Failed installs can now tell us why.** The install scripts report a failure's platform, step, and a sanitized error line (paths scrubbed, nothing personal) so broken installs get fixed fast. Reporting never blocks or slows an install, and setting `NO_TELEMETRY` disables it, same as the CLI.

### Fixed

- **A cloud audit that wedges mid-run is now failed at its own deadline and refunded.** Stuck running audits were previously reaped by a blanket 75-minute backstop; each run is now judged against its own configured budget, fails promptly with an honest message, and refunds automatically whichever path notices first.
- **Quick audits stay quick.** The post-crawl phase (site metadata, technology detection) now respects the audit's overall time budget instead of adding up to four unbounded minutes to a fast crawl.
- **Rendered audits no longer lose cookies.** A header-handling bug made cloud rendering drop every cookie a site set, breaking pages behind cookie-dependent front-ends and blinding the cookie security rules. All Set-Cookie headers now survive the full render path.
- **CLI settings writes are now atomic.** A crash or full disk mid-write can no longer corrupt `settings.json`; settings are written with owner-only permissions, and a permission problem reading credentials is reported loudly instead of being treated as logged out.
- **Crawls cut short now say so.** A crawl interrupted by the time backstop gets a distinct "stopped" status: its collected pages are still analyzable, and `squirrel report` explains the crawl stopped before finishing instead of leaving an ambiguous state.
- **Max pages per audit now follows your plan on every path.** A couple of API paths could start an audit above the plan's page ceiling or estimate below it; dispatch and pricing now clamp consistently, and a stored setting above your plan's ceiling is honored at the ceiling.
- Publishing a report with an extremely long list of findings on a single check no longer fails the audit; oversized lists are trimmed safely with a note, keeping the rest of the report intact.
- Toggling a website's badge on and off in quick succession now always lands on the state you chose, even when the clicks race.
- When an audit fails because the CLI that started it disconnected, the failure message now says exactly that instead of a generic infrastructure error.

## v0.0.72

Repeat audits get dramatically faster and cheaper: unchanged pages now skip cloud rendering entirely, and rendered pages come back as each one finishes instead of waiting on a whole batch.

### Fixed

- **Repeat audits reuse renders the way they were always meant to.** Two bugs kept the unchanged-page check from ever engaging: sites that send no cache validators never recorded a content fingerprint, and sites whose HTML embeds a millisecond timestamp produced a different fingerprint on every fetch. Both are fixed, so a re-run of an unchanged site now skips rendering, and its per-page render charges, outright. In testing, a repeat audit's crawl phase dropped from minutes to about a second.
- **Rendered pages stream back as each one finishes.** Render results were previously held until an entire batch completed, so one slow page delayed every page behind it. Fresh crawls of render-heavy sites are noticeably faster, helped by quicker render queue pickup and more rendering headroom per browser.
- **A page with an extremely long identifier can no longer fail the whole report.** Publishing rejected a report when a check item's identifier (often a very long data: image URL) exceeded an internal length cap, failing the audit. The CLI and the server now shorten these safely while keeping distinct items distinct.
- **Cloud audits interrupted by infrastructure hiccups now retry themselves.** A cloud audit whose container never started or died mid-run previously failed on the spot. It now gets one automatic redispatch before giving up, with guards that stop a superseded container from ever overwriting the retried run's results. A retry that also fails still refunds automatically.
- Brief platform blips, like a dropped database connection or a rate limiter restarting during a deploy, are retried once instead of surfacing as errors in the dashboard, the API, and the MCP server.
- The dashboard no longer crashes for users browsing with Google Translate or similar extensions that rewrite the page.

## v0.0.71

Agent experience goes deep: a much larger set of rules auditing how AI agents read, reach, and act on your site, plus major crawler and cloud reliability fixes.

### Added

- **The Agent Experience category grows from 4 to 17 rules.** New checks cover agent access (whether GPTBot, Claude-User and friends get the same content as a browser, including bot-challenge and pay-per-crawl detection), content signals and licensing (contradictory bot policies across scopes, noai signals, RSL licenses), agent-facing files (AGENTS.md, llms.txt including lookalike SPA shells, MCP server cards, A2A agent cards and other well-known agent endpoints), API discoverability (OpenAPI, OAuth self-onboarding), and response token weight for agents on a budget. The crawler now probes these agent surfaces on every audit.
- New security rules: subresource integrity on external scripts, and cookie security flags checked against real response headers. The catalog now totals 261 rules across 21 categories.
- Report issues are now ordered by severity in every output format, so the most important findings always come first.
- Failures outside your site's control, like an unreachable third-party link, are now reported as warnings with an expected-failure tag instead of counting against the audit as errors.

### Fixed

- **Cloud audits that stalled mid-crawl and timed out now complete normally.** A crawler concurrency slot could leak when a page fetch failed a certain way, eventually deadlocking the crawl until the run hit its time limit. This was the main cause of recent cloud audit timeouts; affected runs were refunded automatically.
- Crawls stop promptly and cleanly at the page cap instead of letting in-flight work run past it.
- Publishing a report with the full rule catalog could be rejected after the catalog grew past an internal limit. The limit is raised and now guarded by tests so it cannot silently recur.
- Auto and hybrid render modes no longer render pages that were already rendered during the crawl, making rendered audits cheaper.
- Reports now say when a cloud check did not run and why, instead of leaving a silent gap in the results.
- Set-Cookie headers now flow through the whole audit pipeline, so cookie security rules evaluate the real headers your site sends.
- Creating a new site through a cloud audit or the MCP server now respects your account's website limit like every other path.

## v0.0.70

A dashboard and reliability release: clearer audit status, honest failure reporting, and safer invites.

### Fixed

- **Your dashboard issue count and Issues page now agree.** A website card could show a large issue count while the Issues page showed none, because the two read from different places and the issue list could lag behind the latest audit. The Issues page now tells you when a sync is pending and gives you a one-click resync from your most recent report.
- **Website thumbnails no longer hang on "Capturing…".** A screenshot that failed to capture would spin forever and read as a broken empty box on every visit. Captures now report their outcome, so a finished thumbnail appears right away and a failed one falls back to a clean placeholder instead of an endless spinner.
- **Blocked audits read honestly in the dashboard.** When a site's bot protection or firewall blocks the crawler, the report now explains that the site blocked the scan and how to let it through, instead of an unexplained grid of zeros or a misleading "Starting" label.
- **Signed-in audits are tracked reliably and respect your site limit.** An audit started while signed in that failed to register no longer runs silently untracked, and creating a brand-new site through an audit now honors your account's website limit like every other path.
- Audits that fail to start now report the failure and refund any credits reserved for them, closing gaps where an early failure could go unrecorded.
- Repeat audits no longer risk matching a page against a stale content fingerprint, keeping cached-page reuse accurate across runs.
- Organization invite requests made with an API key are now authorized against that key's own organization and scope, not the account that created the key.

## v0.0.69

A reliability hotfix: audits that stalled without producing a report now run normally.

### Fixed

- **Audits that hung and collected no pages now work.** After some upgrades, a project's local database could be left without a column the crawler writes on every page, so each page silently failed to save. The audit then crawled until it hit its time limit without ever producing a report, spending render credits along the way. squirrel now repairs the missing column automatically the next time it opens the project, so affected sites audit normally again. If you saw an audit run for many minutes and then fail with "no pages collected", this is the fix.
- Audits now stop quickly when every page fails to save or fetch, instead of grinding all the way to the crawl time limit. A systematic failure now fails fast with a clear message rather than burning time and credits.

## v0.0.68

A reliability release: accurate reports on large crawls, honest failure reporting, and faster repeat audits.

### Added

- New `--fresh-ua` flag on `audit` and `crawl` to re-roll the browser identity the crawler uses for a project.

### Changed

- The crawler now picks its random browser identity once per project and reuses it on every run. Repeat audits hit the render and analysis caches far more often, making re-runs faster and cheaper.
- JSON reports now include `status` and `statusReason`, so a failed or blocked audit no longer reads as a clean pass to scripts and agents consuming JSON output.

### Fixed

- **Large crawls keep every affected page in the report.** On audits of hundreds of pages, a rule that flagged many of them could have its list of affected pages silently cut off past an internal limit, dropping pages from the published report and skewing the score. Those pages now fold into one accurate finding, so big audits report and score every page they should.
- Quick-coverage audits on paid plans no longer blame a cloud outage for checks that quick mode intentionally skips. The report explains it was a quick scan, shows how to run the full set, and renders the Agents score as locked instead of silently missing.
- Sites behind Cloudflare and similar bot protection that answer with a 503 challenge page are now reported as blocked with actionable advice, instead of a generic "site unreachable".
- Audits started with a bare domain (`squirrel audit example.com`) now reliably appear in your dashboard run history. They ran fine before but could be invisible to run tracking.
- Debug logs print real error details instead of `[object Object]`.
- The `crawl` command docs now describe the `--coverage` flag and the real default page budget.

## v0.0.67

Simpler pricing and faster repeat audits.

### Changed

- **New flat pricing: 50 credits per audit plus 2 credits per rendered page.** Everything else that runs inside an audit is now included: AI content analysis, authority signals, technology detection, the editor summary, site metadata, domain stats, ad-block detection, dead-link checking, and report publishing. Keyword and content gap analyses stay optional add-ons at 25 credits each. A 50-page rendered audit costs exactly 150 credits, and the estimate you confirm up front is the price you pay.
- **Publishing is always free.** Publishing a report at any visibility, including flipping an existing report to public later, never costs credits.
- **Failed audits are refunded automatically.** If an audit fails or is cancelled before delivering a report, its charges are returned, including the base.
- **Audits need a balance of at least 50 credits to start.** Below that, the CLI runs the audit locally, tells you why, and skips cloud features instead of charging you partway.

### Fixed

- **The end-of-audit credits line now matches your ledger.** It is built from the amounts the server actually charged, including the audit base, instead of client-side estimates that could overstate spend.
- **Crawler user agents are modern browsers again.** The random user-agent pool no longer includes decade-old browser versions that bot protection loves to challenge, so crawls of protected sites are far less likely to stall or get served challenge pages.
- **Lower memory use on large audits.** The audit engine now releases parsed pages it is not actively using, cutting the working set on 100+ page runs and avoiding severe slowdowns on memory-pressured machines.

### New

- **Per-phase timing breakdown.** Run with `--debug` to see exactly where audit time goes (crawl, cloud analysis, rules, report). The same breakdown is stored with the run, which makes slow-audit reports much easier to diagnose.
- **Repeat audits are much faster.** Unchanged pages reuse cached rendering and AI analysis server-side. In our testing, re-auditing an unchanged 100-page site dropped from about 40 minutes to about 4.

## v0.0.66

A reliability release: honest reports when a site blocks the crawler, cloud audits back at full power, and you now hear about it when an audit fails.

### Fixed

- **Cloud audits ran without rendering and cloud checks.** Audits triggered from the dashboard were silently locked out of browser rendering, technology detection, and the cloud checks. On sites with bot protection this often meant an empty, failed report. Dashboard audits now run with full capabilities.
- **Blocked sites now say so.** When bot protection, a firewall, an auth wall, or rate limiting refuses the crawler, the report is now marked blocked and explains what happened, with concrete next steps: allowlist the crawler, turn off the blocking rule for the audit, or run the CLI from a trusted network. Previously these audits published an empty report that could read like a clean pass. The agent-facing report formats carry the same signal, so your coding agent knows the audit was blocked instead of concluding your site has no issues.
- **Failed audits no longer show "No issues found."** A report with zero crawled pages renders its failure state instead of a success summary.

### New

- **Audit failure notifications.** When an audit fails, you get a dashboard notification with the reason and a link to the affected website. Failures are also tracked on our side so we can spot problems before you report them.

### Changed

- **robots.txt is no longer enforced by default.** Audits are run by site owners, so `Disallow` rules and `Crawl-delay` no longer apply to your own audit. robots.txt is still fetched and parsed for sitemap discovery and the robots audit rule. Opt back in with `respect_robots = true` in your config; when enforced, `Crawl-delay` is capped at 2 seconds so a slow directive can't stretch an audit into minutes of waiting.

## v0.0.65

The Team plan arrives, plus clearer auth guidance from the local MCP server.

### New

- **Team plan.** Invite teammates into an org at $29/seat/month (2-seat minimum, billed monthly), with a shared pool of 3,000 credits per seat. Assign roles (admin, editor, viewer, billing) and manage seats from Settings → Team in the dashboard.

### Improvements

- **Clearer auth errors from the local MCP server.** Calling an authenticated tool without a session now returns an actionable error naming both fixes: set `SQUIRRELSCAN_API_KEY` for headless and CI use, or run `squirrel auth login` for an interactive session.

## v0.0.64

Four new rules, four score groups on every report, a false-positive cleanup across the rule set, and a hosted MCP server.

### New

- **Four new performance and image rules (249 total).** LCP images without `fetchpriority="high"`, slow web font delivery (`font-display`, preload), hidden carousel slides eagerly loading images, and rendered vs intrinsic image aspect-ratio mismatches.
- **Four score groups.** Every report now rolls categories up into SEO, Performance, Security, and Agents scores, with a redesigned report UI and shareable OG cards to match.
- **Hosted MCP server.** Point any MCP client at `https://mcp.squirrelscan.com` and your agent gets the full toolset with OAuth, no local install. Rule lookups now include a concrete recommendation and a docs link, and audit status reports live progress and a completion reason.
- **New tutorials.** Step-by-step guides for fixing your site with an AI agent, running local audits with the CLI, and going deeper with cloud audits, at [docs.squirrelscan.com/guides](https://docs.squirrelscan.com/guides).

### Fixes

- **Fewer false positives across the rule set.** Service-area businesses without a street address pass LocalBusiness checks, phone matching understands country codes and trunk zeros in `tel:` links, FormShield counts as form protection, license banners no longer flag minified JS, keyword-stuffing ignores stopwords and repeated CTA buttons, sitemap coverage respects the crawl page cap, and hidden carousel slides are no longer told to lazy-load above the fold.
- **Fairer scores.** Category scores weigh how many items each finding affects, so one big issue no longer counts the same as one tiny one.

### Improvements

- **Free cloud audits got the full treatment.** Logged-in free accounts now run the same scan pipeline as Pro, differing only in included credits.

## v0.0.61

Reliability and hardening release — bug fixes across Site Profile, cloud rules, and custom headers, plus a faster, cheaper cloud-audit default.

### Fixes

- **Site Profile capture fixed.** Domain metadata (registrar, domain age, nameservers) captures reliably again — a rule-matching regression that could leave the Site Profile section blank on some audits is resolved.
- **More reliable registrar/age lookups for `.au` and other ccTLD sites.** Domain-fact lookups that were timing out from the cloud now retry with a proper user-agent and log the reason on failure, so Site Profile data shows up more consistently.
- **Custom request headers are validated.** Header values containing control characters (CR, LF, or NUL) are now rejected, closing a header-injection vector on the `-H` / `[crawler] headers` feature added in v0.0.60.
- **Site-metadata cloud rule fixed on Google models.** A schema-compatibility error (HTTP 400) that could make the site-metadata rule fail is resolved.
- **Honest smart re-audit status.** A smart re-audit whose first run crawls zero pages no longer reports itself as "completed" — it surfaces the real state instead.

### Improvements

- **Faster, cheaper cloud audits.** Cloud audits now default to Gemini Flash 3.1, trimming latency and cost on the cloud-backed rules with no change to results.

## v0.0.58

### Fixes

- **Signed-in Pro audits now run the full rule set by default.** A bare `squirrel audit <url>` on a Pro account now defaults to `surface` coverage, so the cloud-backed rules (AI, E-E-A-T, blocking) and the editor's summary run automatically — no need to pass `--coverage surface`. Free and anonymous runs keep the fast `quick` default (no cloud calls). Pass `--coverage` (or set `[crawler] coverage` in `squirrel.toml`) to override either way.
- A Pro audit that can't reach the cloud (transient network blip) no longer silently drops to the smaller `quick` crawl — it keeps the full crawl depth while skipping the unavailable cloud steps.

## v0.0.57

### New Audit Rules — Agent Experience (AX)

Three new rules in the Agent Experience category, focused on how well your site serves AI agents and crawlers (242 rules total):

- **ax/llms-txt** — detects `/llms.txt` (and `/llms-full.txt`) at the domain root and checks its basic Markdown format. An emerging standard that gives AI agents a curated, machine-readable map of your site.
- **ax/markdown-response** — checks whether your site serves `text/markdown` via content negotiation (or exposes a `.md` variant of the homepage). Agents increasingly prefer clean Markdown over rendered HTML.
- **ax/content-without-js** — flags significant main content that only appears in the JS-rendered DOM and is invisible to agents that read raw HTML.

Browse the full rule set → https://docs.squirrelscan.com/rules

### Improvements

- **MCP server** — API-key authentication with scope-gated tools for the local stdio server.
- **Faster cloud rendering** — render submissions are batched and poll loops coalesced for quicker audits.
- **Faster large-site crawls** — URL dispatch and row cleanup are batched to cut overhead on big sites.
- **More accurate domain detection** — refreshed the bundled Public Suffix List snapshot.

### Fixes

- Cloud audits that stall past their deadline are now finalized automatically instead of hanging.
- More efficient handling of error and empty pages during analysis.
