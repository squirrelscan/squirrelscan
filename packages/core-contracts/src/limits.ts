import type { CoverageMode } from "./index";

// ── Audit Runtime ───────────────────────────────────────────────
// Source of truth for the cloud-audit BASE timeout budgets enforced by
// worker-agent (runtime cap in entry.ts, container hard-kill in index.ts,
// crawl-phase soft-stop in component-runtime.ts). Page budgets past the presets
// scale these linearly, capped at 1h — see worker-agent timeouts.ts, which also
// derives the container hard timeout (runtime + 180s SIGKILL margin). Invariants:
//   hardTimeout ≥ runtime + hardTimeoutMarginMs   (mark-failed lands before SIGKILL)
//   crawlPhase  <  runtime                         (partial pages still audit+publish)
// quick raised 170s→240s / 90s→130s (#578): ~20+ page Wix sites finished at
// ~174s on a cold cache and tipped the old 170s cap; 240s gives headroom without
// unbounding the budget.
// quick raised again 240s→330s / 130s→210s (squirrelscan/repo#1699, #2026):
// the crawl phase must be able to hold the ENTRY page's worst case before the
// first page can exist, or a slow origin fails with "no pages collected" before
// the entry retry from #304 ever reports. That worst case, all bounds from
// CLOUD_CRAWLER below: preamble 45s + sitemap walk 20s + entry outer deadline
// 30s + plain entry retry 60s = 155s, plus one page round at the outer deadline
// (30s) so a stored entry page is followed by at least one more fetch, plus
// margin: 210s. The 130s phase ended at 95s of preamble + entry and cut the 60s
// retry short every time (nuxt.daigo.ru, verified 2026-09-09 on v0.0.93). The
// runtime moves by the same 80s so the post-crawl slice (rules, prefetch,
// publish) keeps its 110s and both invariants above hold.
/**
 * The phases a run's liveness is judged in (#2112).
 *
 * Deliberately COARSER than the container's own `PostCrawlStage` vocabulary. A
 * stall window is a statement about how long a phase may legitimately look
 * silent, and that is a property of the KIND of work, not of the stage label:
 * `rules_site_fetch` and `rules_page_rules` are both "rules", and splitting the
 * window between them would mean tuning five numbers where one answers the
 * question. The container maps its current stage onto one of these.
 *
 * Ordered as a run passes through them, which is also the order to read the
 * windows below in.
 */
export const AUDIT_LIVENESS_PHASES = [
  "crawl",
  "external_links",
  "cloud_prefetch",
  "rules",
  "publish",
] as const;

export type AuditLivenessPhase = (typeof AUDIT_LIVENESS_PHASES)[number];

/**
 * The two wall-clock ceilings, by what the run is paying for.
 *
 * A class rather than a plan id because the ceiling is a safety net against a
 * wedged container, not a product feature, and every paid plan wants the same
 * answer. The private side maps its container classes onto these.
 */
export type AuditPlanClass = "free" | "paid";

export const AUDIT_RUNTIME = {
  timeoutByCoverageMs: {
    quick: 330_000,
    surface: 900_000,
    full: 2_400_000,
  } satisfies Record<CoverageMode, number>,
  crawlPhaseTimeoutByCoverageMs: {
    quick: 210_000,
    surface: 540_000,
    full: 1_800_000,
  } satisfies Record<CoverageMode, number>,
  // Minimum gap between hardTimeout and runtime so the catch block's mark-failed
  // callback (retries + event flush) completes before the container is killed.
  // 120s is deliberately tight-but-sufficient: the worst-case callback budget
  // (up to 10s flush + 8 mark-failed attempts × 5s + backoff) is ~60–65s.
  hardTimeoutMarginMs: 120_000,
  // Page-scaled runtime cap scalars (#1058). Single source for the scaling both
  // worker-agent (timeouts.ts) and the API reaper (run-staleness.ts) apply to
  // the per-coverage BASE budgets above — the reaper can't cross-import
  // worker-agent, so before this these were duplicated literals; drift between
  // the two would mean the reaper reaps a run before/after the container is
  // actually guaranteed dead.
  //   Was 4_800 (full budget ÷ its 500-page preset), which gave a 500-page full
  //   audit exactly the 2400s base. A 474-page rendered crawl of ~1MB Shopify
  //   pages needs ~27min to crawl + ~16min of rules on the container (#1864) and
  //   timed out at 310/474 pages with memory to spare (#1862). 7_200 lets the
  //   500-page preset reach the 1h ceiling; quick/surface presets are unchanged
  //   (25 × 7.2s = 180s < 240s base, 100 × 7.2s = 720s < 900s base).
  runPerPageMs: 7_200,
  // 1h ceiling so a wedged crawl can't pin a container indefinitely.
  maxRunTimeoutMs: 3_600_000,
  // Gap the DO leaves between the runtime cap and container SIGKILL. Wider
  // than hardTimeoutMarginMs (the enforced minimum above) so an env override
  // can still raise the runtime a little.
  sigkillMarginMs: 180_000,
  rulesPhaseTimeoutMs: 1_800_000,
  // Must exceed the worst-case container hard timeout (1h run cap + 180s margin,
  // see worker-agent timeouts.ts) or the reaper kills legitimate large runs.
  staleRunThresholdMs: 75 * 60 * 1000,
  pendingTimeoutMs: 5 * 60 * 1000,
  // Post-crawl cloud-feature (smart-audit) bounds (#1008). The container's cloud
  // service calls (site-metadata / ai-parse / authority / editor-summary / …) are
  // best-effort enrichment proxied to the API's LLM/SEO providers; a hung provider
  // must degrade to "no enrichment", never eat the run's wall-clock budget:
  //   - cloudCallTimeoutMs: per-request hard timeout on the container's
  //     CloudServicesClient. The CLI default is 120s — half the quick run cap —
  //     so a single hung call (empirically site-metadata, which times out ~always:
  //     1 success / 3 days) can consume it. Quick clamps hard; surface/full keep
  //     the provider's ~90s ceiling since their budgets have the headroom.
  //   - cloudPrefetchBudgetMs: aggregate wall-clock for the multi-call Stage-0/1
  //     prefetch (site profile → gaps / authority / ai-parse …). Sequential calls
  //     compound past any per-call cap, so cap the whole phase; once spent, rules
  //     run without the enrichment (same graceful path as a prefetch failure).
  cloudCallTimeoutByCoverageMs: {
    quick: 40_000,
    surface: 90_000,
    full: 90_000,
  } satisfies Record<CoverageMode, number>,
  cloudPrefetchBudgetByCoverageMs: {
    quick: 45_000,
    surface: 300_000,
    full: 600_000,
  } satisfies Record<CoverageMode, number>,
  // repo#1995 / repo#2129: the cloud prefetch budget scales with the crawl.
  // The cloud runner (private worker-agent timeouts.ts) sizes it from these
  // two values; they moved here unchanged so the rule is written down once:
  //
  //   scaled = maxPages x cloudPrefetchPerPageMs
  //   share  = runBudget x cloudPrefetchRunShare
  //   budget = min(max(floor, min(scaled, share)), runBudget / 2)
  //
  // where floor is cloudPrefetchBudgetByCoverageMs[coverage] (600s for full)
  // and runBudget is the run's page-scaled wall clock. So a full-coverage
  // prefetch gets 600 ms a page, never more than a quarter of the run, never
  // less than its 600s floor, and never more than half the run.
  //
  // 600 ms a page is a doubled LOWER BOUND, not a measurement: the first
  // hosted 2,000-page run spent its full 600s and had not finished, so it
  // needed more than 300 ms a page. An over-estimate is safe because the
  // share, not the rate, bounds the phase. When the budget fires the engine
  // keeps every result that returned, and every rule reading a service that
  // had not answered reports "not checked"
  // (CLOUD_PREFETCH_OUT_OF_TIME_SKIP_REASON), never passed.
  cloudPrefetchPerPageMs: 600,
  cloudPrefetchRunShare: 0.25,
  // #1214: per-stage wall-clock budget for each SINGLE-CALL post-crawl cloud
  // stage (tech-detect / editor-summary / domain-stats / threat-intel). Sized
  // ABOVE cloudCallTimeoutByCoverageMs so the client's per-request timeout fires
  // first (typed error → logged fallback); the deadline is the backstop for a
  // call whose timeout is defeated (run 01KXYKKYMM: wedged past every client
  // bound for 52min). On deadline the stage is abandoned: its report section is
  // omitted, the run continues. timeouts.test.ts guards the ordering invariant.
  cloudStageBudgetByCoverageMs: {
    quick: 50_000,
    surface: 105_000,
    full: 105_000,
  } satisfies Record<CoverageMode, number>,
  // ── Liveness (#2112) ──────────────────────────────────────────
  //
  // How long a phase may make NO progress before the run is treated as wedged.
  // This is what terminates a run now; the wall-clock budgets above bound
  // individual phases, and `absoluteCeilingMsByPlanClass` is the backstop for a
  // run that keeps reporting progress forever.
  //
  // The premise: a run that is still fetching pages or finishing rule batches is
  // not a run to kill, however long it has been going. A 50,000-page site is
  // slow, not broken, and the fixed cap it used to die under was a statement
  // about our patience rather than about its health. Progress is a page fetched,
  // a rule batch completed, a stage event, or a heartbeat whose progress counter
  // moved — a bare heartbeat is a liveness signal from the PROCESS and says
  // nothing about the WORK, so it does not reset these.
  //
  // Sized per phase from what each one can legitimately do between two progress
  // signals, with room for the worst case rather than the typical one:
  //   crawl           — one page. Bounded by the per-URL watchdog (max(120s, 6xT))
  //                     plus rate-limit backoff, which caps at 5 minutes per host
  //                     (#1829). A host that throttles hard can therefore be
  //                     silent for most of ten minutes and still be healthy.
  //   external_links  — one batch of outbound link checks against third-party
  //                     hosts we do not control, each with its own timeout and
  //                     backoff. Same shape as crawl and the same window.
  //   cloud_prefetch  — one enrichment call. The per-call client timeout is 90s
  //                     and the phase batches 20 pages at a time, so a slow
  //                     provider can hold several minutes without being stuck.
  //   rules           — one rule batch over one page set. The dominant cost on a
  //                     large crawl (~2s/page on script-heavy pages, #1864), and
  //                     the sub-phases that report progress are coarse, so this
  //                     gets half again what crawl does.
  //   publish         — one chunk of a chunked publish, which on a large report
  //                     is a multi-megabyte upload that may be retried. Matches
  //                     rules rather than crawl because a failed chunk is retried
  //                     with backoff before anything is reported.
  //
  // Ten and fifteen minutes are round numbers, and intentionally so: every one of
  // them is far above the worst case measured for its phase, because the cost of
  // being wrong is asymmetric. Too long and a wedged container burns until the
  // ceiling; too short and we kill a healthy audit of a large site, which is the
  // exact failure this replaces.
  stallWindowMsByPhase: {
    crawl: 600_000,
    external_links: 600_000,
    cloud_prefetch: 600_000,
    rules: 900_000,
    publish: 900_000,
  } satisfies Record<AuditLivenessPhase, number>,
  // The backstop, per plan class: the point past which a run is wedged whatever
  // its progress events claim.
  //
  // Free keeps the hour it has always had. Free is capped at 500 pages and 500 x
  // `runPerPageMs` is exactly that hour, so the ceiling has never been what bound
  // a free run and this changes nothing for it.
  //
  // Paid goes to 24h, up from the 4h that shipped in the private worker (#1993).
  // Four hours was chosen as a wall-clock BUDGET, and as a budget it was
  // defensible; as a liveness backstop it is far too tight, because the whole
  // point is that a run making steady progress on a 500,000-page site should
  // finish. A run that is genuinely wedged is now caught by its stall window in
  // ten or fifteen minutes, not in four hours, so raising the backstop makes the
  // common failure FASTER to detect, not slower.
  //
  // NOTE for anything that derives an operational window from this: the container
  // hard timeout and the deploy rollout grace are sized from the ceiling, and a
  // 24h grace is a real cost (a deploy holds old-image containers that long).
  // Whether those follow the ceiling is a private-side decision and should be a
  // deliberate one.
  absoluteCeilingMsByPlanClass: {
    free: 3_600_000,
    paid: 24 * 60 * 60 * 1000,
  } satisfies Record<AuditPlanClass, number>,
} as const;

/**
 * Stall window for a phase, failing OPEN to the longest window there is.
 *
 * An unrecognized phase is a phase this build does not know about, which is
 * evidence the caller is newer than this contract, not evidence that the run is
 * stuck. Killing a healthy audit is the expensive mistake here and waiting an
 * extra five minutes is the cheap one, so the unknown takes the most generous
 * answer rather than a default that happens to be first in the table.
 */
export function stallWindowForPhaseMs(
  phase: string | null | undefined
): number {
  const windows = AUDIT_RUNTIME.stallWindowMsByPhase;
  return phase && Object.hasOwn(windows, phase)
    ? windows[phase as AuditLivenessPhase]
    : Math.max(...Object.values(windows));
}

/**
 * The longest stall window any phase has.
 *
 * For callers that must bound a run whose phase they do not know — the reaper
 * reading a run that has not reported one yet — and that therefore cannot pick a
 * window. Derived so adding a longer phase moves it.
 */
export const MAX_STALL_WINDOW_MS = Math.max(
  ...Object.values(AUDIT_RUNTIME.stallWindowMsByPhase)
);

// ── Fix Runner ──────────────────────────────────────────────────
export const FIX_DEFAULTS = {
  timeoutMs: 3 * 60 * 60 * 1000,
  maxTurns: 1000,
  maxBudgetUsd: 100,
  maxIssueFanout: 25,
  hardTimeoutMarginMs: 5 * 60 * 1000,
} as const;

// ── Issue Agent ──────────────────────────────────────────────
export const ISSUE_DEFAULTS = {
  timeoutMs: 10 * 60 * 1000,
  maxTurns: 100,
  maxBudgetUsd: 5,
  hardTimeoutMarginMs: 5 * 60 * 1000,
} as const;

// ── Cloud Resource Checks ───────────────────────────────────────
export const CLOUD_RESOURCE_CHECK = {
  timeoutMs: 10_000,
  maxItems: 100,
  budgetMs: 45_000,
  // #1252: tarpit detection during asset fetch. A single check whose wall time
  // exceeds tarpitLatencyMs (or that aborts/errors) is a "strike" against its
  // host; tarpitStrikes consecutive strikes skip that host's REMAINING fetches
  // instead of waiting out the whole budget on an escalating-latency origin
  // (activera.com.au: 0.5s → 9.7s → 18s → 29s → 65s/page). A fast success
  // clears the streak, so a single slow asset never trips the skip.
  tarpitLatencyMs: 6_000,
  tarpitStrikes: 3,
} as const;

// ── Cloud Rules Phase (#1252) ───────────────────────────────────
// The cloud rules block is sync CPU over materialized DOMs. Without a
// cooperative MACROTASK yield the single-threaded loop starves every timer at
// once — the rules-phase deadline, the post-crawl backstop, AND the container's
// 30s liveness heartbeat (microtask `await`s between pages never return to the
// timers phase). So a healthy-but-slow rules phase was indistinguishable from a
// wedged container and the stale reaper killed it (the #1251 incident).
export const CLOUD_RULES = {
  // Yield to the event loop at least this often (ms) during the page-rule loop
  // so macrotask timers/heartbeats fire between pages. Tiny vs per-page cost.
  // This is what lets the rules-phase Effect.timeoutFail (and the container's
  // 30s liveness heartbeat) actually fire; without it sync CPU starves them.
  yieldEveryMs: 50,
  // Emit a rules progress event every N pages — resets the reaper and shows real
  // advancement, so "slow" is visibly distinct from "wedged" in the event feed.
  heartbeatEveryPages: 10,
} as const;

// ── Browser Queue (cloud rendering) ─────────────────────────────
export const BROWSER_QUEUE = {
  defaultTimeoutMs: 20_000,
  minTimeoutMs: 5_000,
  maxTimeoutMs: 45_000,
} as const;

// ── Cloud Crawler ───────────────────────────────────────────────
// The cloud runner's per-page fetch deadline (`config.crawler.timeout_ms` in
// the container; worker-agent resolves it from SQUIRREL_CRAWLER_TIMEOUT_MS
// clamped to [min, max]). It is the OUTER deadline of one page fetch through
// the cloud document fetcher, and the fetcher splits it (squirrelscan/repo#2026):
//
//   render gets `outer - fallbackHeadroomMs` to itself, then the plain-HTTP
//   fallback starts and races it for the last `fallbackHeadroomMs`, whichever
//   lands first serving the page. The fallback is therefore guaranteed its
//   headroom INSIDE the outer deadline, so any outer deadline still yields a
//   page whenever plain HTTP can fetch it in that time, and a render that
//   finishes late but inside the deadline is still used (it was charged on
//   submit). The headroom is clamped to half the outer so render always keeps
//   at least half. At the defaults: render 18s alone, then 12s racing.
//
// 12s → 30s (squirrelscan/repo#2026, the class fix under #1699): 12s was the
// tightest per-request bound in the system and, on its own, decided the audit
// for a far-away origin (nuxt.daigo.ru: ~1s TTFB from a dev box, slower from
// the container's egress) whose frontier was the seed alone. 30s is what the
// CLI's plain path and the crawler default already give a page. Rationale
// against the run budget: this is a CEILING only a stalled page pays, the
// crawl-phase budget (AUDIT_RUNTIME.crawlPhaseTimeoutByCoverageMs) still
// bounds the run, and the tail a stalled site can add is concurrency × 30s.
//
// THREE windows derive from it in packages/crawler, so raising it moves them:
//   - preamble budget  = min(45s, 3 × T)  → 45s (was 36s); the sequential root
//     probes (robots, llms, markdown, well-known, agent access, RSL) share it.
//   - sitemap walk window = min(20s, 3 × T) → 20s (unchanged, already capped);
//     the walk's hard stop (60s) does not derive from T.
//   - entry fetch: the seed's first attempt is one outer deadline through the
//     document fetcher (render + fallback as above); when that times out with
//     nothing stored, the plain retry from #1699 gets 2 × T → 60s (was 24s).
//   Also the per-URL watchdog, max(120s, 6 × T) → 180s (was 120s).
// Worst case on a quick run (130s crawl phase) with every stage at its bound:
// 45 + 20 + 30 = 95s before the entry retry, which the crawl-phase stop can
// then cut short. The old numbers summed to 36 + 20 + 45 (the render batch
// budget) + 12 = 113s with NO retry inside the phase, so this is not a
// regression on that path, and a healthy origin never approaches any of it.
export const CLOUD_CRAWLER = {
  defaultTimeoutMs: 30_000,
  minTimeoutMs: 3_000,
  maxTimeoutMs: 60_000,
  // Reserved for the plain-HTTP fallback inside the outer deadline (see above).
  // 12s = what the WHOLE page fetch used to get, so the fallback never has less
  // than it had before the raise.
  fallbackHeadroomMs: 12_000,
} as const;

// ── Crawler Worker (DO) ─────────────────────────────────────────
export const CRAWLER_WORKER = {
  // Pages rendered concurrently per browser per consumer invocation. 3→4 (#992):
  // conservative bump for throughput; Browser Rendering session limits still
  // apply account-wide, so the pool caps total concurrency regardless.
  // No longer read by the hosted renderer: squirrelscan/repo#2480 replaced it
  // with a measured pool shape of its own. Kept for anything pinned to it.
  queueConcurrency: 4,
  batchDelayMs: 1_000,
  fallbackAlarmMs: 30_000,
  stuckThresholdMs: 5 * 60 * 1000,
  maxPageRetries: 3,
} as const;

// ── Callback / Retry Policies ───────────────────────────────────
export const CALLBACK_RETRY = {
  maxAttempts: 8,
  baseDelayMs: 500,
  maxDelayMs: 4_000,
  requestTimeoutMs: 5_000,
  eventMaxAttempts: 3,
} as const;

export const RECONCILE_RETRY = {
  maxAttempts: 20,
  baseDelayMs: 1_000,
  requestTimeoutMs: 5_000,
} as const;

// ── API Pagination & Search ─────────────────────────────────────
export const API_PAGINATION = {
  defaultLimit: 50,
  maxLimit: 100,
  maxSearchLength: 200,
} as const;

// ── Scheduler ───────────────────────────────────────────────────
export const SCHEDULER = {
  defaultBatchSize: 20,
  lockDurationMs: 5 * 60 * 1000,
  pruneAgeDays: 90,
} as const;

// ── Report Limits ───────────────────────────────────────────────
export const REPORT_LIMITS = {
  // Report page-count ceiling for the CLOUD crawl config + sitemap arrays
  // (planMaxPages, cloud/custom-crawl caps all track this). Decoupled from the
  // per-check pages cap below (#918): raising THIS raises crawl cost.
  //
  // 2,000 → 10,000 (#1028): the ceiling was set when a published report carried
  // one entry per affected page, so payload grew with crawl size. #1167 made the
  // publish payload FLAT in crawl size (PUBLISH_LIMITS.maxPagesPerCheckPublish
  // samples each check to 100 pages) and #1023's chunked NDJSON findings ingest
  // removed the single-body ceiling on findings, so the 20MB gate no longer
  // scales with pages crawled. The binding constraint is now container MEMORY:
  // a measured 10,000-page CLI audit peaked at 4,562 MB RSS / 4,425 MB heap
  // (~0.39 MB retained per page, linear), which fits the standard-4 class paid
  // plans run on (#1869) and does NOT fit free's 4 GiB — which is why the free
  // plan's ladder value stays at 500 rather than tracking this.
  maxPages: 10_000,
  // Max pages a single folded aggregate check may list (fold cap +
  // checkResultSchema.pages). Set to MAX_PAGES_CAP so an audit crawling up to
  // the crawl ceiling keeps EVERY affected page in the published report instead
  // of silently clipping (#918) — the fold reduces N per-page checks to ONE
  // aggregate, and the publish payload guard degrades to a signalled clip
  // before the 20MB gate. Was strictly ABOVE maxPages while the cloud ceiling
  // (2,000) sat below the CLI's (5,000); now that both ceilings are 10,000 it
  // EQUALS maxPages, which is the same invariant ("covers a full crawl"), not
  // a weakening of it.
  maxPagesPerCheck: 10_000,
  maxChecksPerPage: 200,
  maxItemsPerCheck: 1000,
  maxUrlLength: 2048,
  maxShortString: 255,
  maxMediumString: 1000,
  maxLongString: 5000,
  // A single finding's opaque JSON `payload` ({items,details,pages}) column cap
  // (#1023 chunk ingest + page_findings store). Larger than maxLongString: one
  // finding can legitimately carry a few maxMediumString ids/labels + maxUrlLength
  // source pages (~6KB) — 16KB fits that with headroom while still bounding a
  // pathological blob. The ingest DROPS a payload over this (never truncates JSON).
  maxFindingPayload: 16 * 1024,
  // meta description gets extra headroom over maxMediumString (search engines
  // truncate around 155-320 chars for display, but some CMSes stuff far more
  // into the tag) and stays aligned with hosted report validation.
  maxMetaDescriptionString: 2000,
  // Must stay ABOVE the shipped rules-catalog count with headroom — the API
  // publish schema rejects whole reports past this, so hitting it strands
  // every cloud/CLI publish in prod (#982: 251 rules vs old cap of 250).
  // packages/rules has a drift-guard test asserting catalog count < this.
  maxRules: 400,
  maxChecksPerRule: 500,
  maxSummaryItems: 1000,
  maxSourcePages: 5,
  // Caps both sitemaps.discovered and each entry's childSitemaps — mega-site
  // sitemap indexes (techcrunch: 2057 children) must be trimmed CLI-side or
  // the publish 400s wholesale.
  maxSitemapEntries: 2000,
} as const;

// ── Check Details Record (#1288) ────────────────────────────────
// `check.details` is a free-form `z.record(z.unknown())` at the publish
// schema — unlike every other display field (#1216/#1263) it has no single
// shape to clamp a string against, so it's bounded structurally instead (see
// clampDetailsRecord in ./clamp).
//
// maxDepth/maxKeysPerLevel bound the per-axis worst case, but they MULTIPLY:
// maxDepth permits 4 container levels (depths 0-3; clampDetailsValue's own
// doc explains the off-by-one), each up to maxKeysPerLevel=20 wide, so the
// structural pass alone can visit up to 20^4 = 160,000 leaf nodes before
// maxBytes ever runs — the per-axis caps bound WIDTH and DEPTH but not TOTAL
// WORK. maxNodes closes that: a hard ceiling on values visited during the
// structural walk (clampDetailsValue increments + checks it on every call,
// short-circuiting once exceeded), independent of how depth/width combine.
// 1000 is enormous headroom for real data (176 rule-emitted `details` shapes
// audited for #1288 are all well under 50 total nodes) while decisively
// bounding the pathological case to a small constant instead of 160,000.
//
// maxBytes remains the backstop against a record that's WITHIN maxNodes but
// still serializes large (near-max-length strings at every one of those
// nodes) — real `details` are well under 1KB, so this too is generous
// headroom, not a tight fit; this is a pathological-input backstop, not a
// budget real reports are expected to approach.
export const CHECK_DETAILS_LIMITS = {
  maxDepth: 3,
  maxKeysPerLevel: 20,
  maxNodes: 1000,
  maxBytes: 8 * 1024,
} as const;

// ── Per-website Custom Crawl Config (#318) ─────────────────────
// maxPages reuses REPORT_LIMITS.maxPages as the hard ceiling.
export const CUSTOM_CRAWL_CONFIG = {
  maxDepth: 10,
} as const;

// ── JSON report: per-page list (#1260) ─────────────────────────
// `squirrel audit --include-pages -f json` lists every crawled page with its status and
// how many rules reported on it. A list over this many entries is cut and marked
// (`pagesTruncated`), so a report stays bounded however large the crawl.
export const JSON_REPORT_PAGES = {
  maxEntries: 2_000,
} as const;

// ── Grouped lcp-preload evidence (#1656) ───────────────────────
// A grouped `lcp-preload` finding lists each affected page's own candidates in
// `details.pageEvidence`. Bounded by page count and by serialized bytes
// (`maxBytes`, well under REPORT_LIMITS.maxFindingPayload: ingest drops a whole
// finding payload that is over it, and URLs can be 2048 chars). Pages past
// either cap are counted in `details.pageEvidenceOmittedPages`.
export const LCP_PAGE_EVIDENCE = {
  maxPages: 25,
  maxCandidatesPerPage: 3,
  maxBytes: 4 * 1024,
} as const;

/**
 * Most URLs one targeted run (`targetUrls`, #1777) takes. A list longer than this keeps its first
 * `MAX_TARGET_URLS`; the rest are counted (`scanScope.targeted.overLimit`), not stored, so an input of any size
 * costs a bounded number of frontier rows.
 */
export const MAX_TARGET_URLS = 1000;

/** The JSON report's schema version (`meta.schemaVersion`): major.minor. 1.1 added the opt-in `pages` list (#1260); 1.2 added `meta.requestedUrl` (#1369) and `finalUrl` and `outcome` on the pages rows (#1260); 1.3 added `technologies.truncated` (#1387); 1.4 added `meta.ignored` (#1262); 1.5 added `executedRules` and, with `--include-pages`, rows with outcome `skipped` or `error` and a `reason` for URLs the crawl requested but stored no page for (#1396); 1.6 added `technologies.items[].origin` (#1406); 1.7 added `meta.resume` (#1658); 1.8 added the top-level `outcome` (#1657); 1.9 added `outcome` on `skippedChecks` and `notChecked` entries (#1661); 1.10 added `meta.storeIntegrity` (#1667); 1.11 added the top-level `render` (#1664); 1.12 added the top-level `crawlPhase` (#1639) and `details.pageEvidence` on a grouped `lcp-preload` finding (#1656); 1.13 added the top-level `lockedRules` and `cause` and `causeDetail` on `notChecked` entries (#1734); 1.14 added `meta.pageTypes` (#1744); 1.15 added `redirects` and `redirectsTotal` beside `pages` with `--include-pages` (#1762); 1.16 added `meta.targeted` on a targeted run (#1777); 1.17 added the top-level `host` with addresses, GeoIP country and connect latency (#10); 1.18 added `host.edge`, the edge provider, its matching sources and the origin, and `host.cloudRange`, a whole-cloud range match that is never an edge (#1807); 1.19 added `meta.respectRobots` and `meta.robotsBlockedPages`, whether the crawl honoured robots.txt and how many pages it kept out (#1782); 1.20 added the top-level `rules`, the status and scope of every rule (#1747); 1.21 added the top-level `cacheStats` (#1981); 1.22 added optional `observation` metadata to checks in `issues`, `infoChecks` and `notChecked` (#2302); 1.23 added the top-level `reportBody`, set when a very large crawl gets a sampled report body (squirrelscan/repo#2352); 1.24 added `meta.discovered`, the distinct URLs the crawl knew of split by sitemap and links (repo#3079). 1.25 added `meta.partialAudit` on a run narrowed by `--rule-include` or `--rule-exclude` (repo#1082). 1.26 added the top-level `cacheFreshness`, the no-cache fetch note (squirrelscan/squirrelscan#2032). 1.27 added `wcag` and `wcagLevel` on a11y issues, the top-level `wcagByLevel` and `meta.partialAudit.wcagLevel` (repo#3093). 1.28 added the top-level `javascript`, the JavaScript shipped block (repo#3397). 1.29 added the top-level `userAgentFallback`, set when the crawl ran with the honest User-Agent because the site reset browser-like clients (squirrelscan/squirrelscan#2140). 1.30 added `meta.coverage.requested` and `meta.coverage.findings`, the requested page set and per rule check pages held, re-checked and carried (squirrelscan/squirrelscan#2079). 1.31 added the top-level `seedTwin`, set when the seed host served a bot challenge and the crawl re-seeded from its www or apex twin (squirrelscan/squirrelscan#2257). 1.32 added `pageShare` (`share`, `label`, `crawledPages`) on every fix-once unit: `componentFixGroups`, `componentFixRollups` and `siteResourceFixGroups` (squirrelscan/repo#1885). */
export const JSON_REPORT_SCHEMA_VERSION = "1.32";

// ── LLM Report Output ──────────────────────────────────────────
export const LLM_REPORT = {
  maxAffectedPages: 5,
  maxItems: 5,
  maxItemSourcePages: 5,
  maxMetaValueLength: 200,
} as const;

// ── Publish Limits (CLI → API) ──────────────────────────────────
export const PUBLISH_LIMITS = {
  maxItems: 50,
  maxSummary: 10,
  maxSitemapUrls: 100,
  // Must match the API's checkItemSchema sourcePages cap — payloads
  // exceeding it are rejected wholesale with VALIDATION_ERROR.
  maxSourcePagesPerItem: 100,
  // #1167: publish-time per-check page sampling. A published report is a SUMMARY,
  // so a site-wide failing rule ships a fixed-size SAMPLE of affected-page URLs
  // (+ the true count via details.pagesTruncated), never every URL. This makes the
  // publish payload O(rules × sample_cap) — flat from a 10-page audit to a 100k-page
  // one — instead of scaling with crawl size × failure count (public #26: a 500-page
  // audit produced a 22.85MB payload that blew the 20MB gate AFTER 1050 credits spent).
  maxPagesPerCheckPublish: 100,
  // #1167: at publish, cap each item's sourcePages HARDER than the schema max
  // (maxSourcePagesPerItem). sourcePages exists only so the server can attribute a
  // merged item to a few of the sampled pages; 100 is attribution overkill and the
  // dominant "items remainder" bloat (root cause #2). 10 keeps per-check item bytes
  // bounded while preserving enough attribution for the (default-off) smart-audits merge.
  maxSourcePagesPerItemPublish: 10,
} as const;

// #1185: bounds for the unsampled publish resolution signal (resolution.ts).
// Everything here degrades SAFELY when hit: a crawled URL past the cap, a
// dropped key, or a truncated hash set all fall back to pre-#1185 carry
// behavior on the server — never to a wrong resolve.
export const RESOLUTION_SIGNAL_LIMITS = {
  // Full crawled-URL list cap — tracks the crawl ceiling (MAX_PAGES_CAP). These
  // are raw URLs, not hashes, so this is the one axis of the signal that scales
  // with crawl size: 10,000 typical URLs is ~0.8MB against the 20MB publish
  // gate. The pathological case (every URL at maxUrlLength) is 20MB, but that
  // was already 10MB at 5,000 — the ratio is what changed, not the class of
  // risk. A crawl past this cap degrades safely: pages beyond it fall back to
  // pre-#1185 carry behavior, never to a wrong resolve.
  maxCrawledUrls: 10_000,
  // Per-check failing-hash cap — tracks REPORT_LIMITS.maxPagesPerCheck (the
  // fold's own page cap, past which the source list is already incomplete).
  // maxHashesTotal below is UNCHANGED, so the signal's total hash budget (and
  // therefore its worst-case bytes) does not move with this.
  maxHashesPerCheck: 10_000,
  // Per-MAP hash budget, enforced independently for `failing` and for
  // `notEvaluated` (both by the builder and by the publish schema's refines) —
  // so the schema-permitted worst case is ~200k hashes × ~11 bytes ≈ 2.2MB, not
  // 1.1MB. Still small against the 20MB publish gate even for a pathological
  // every-rule-fails run; size future changes against the doubled figure.
  maxHashesTotal: 100_000,
  // Max `${ruleId}|${checkName}` keys (catalog ≈ 261 rules × a few check
  // classes each; 2000 is generous headroom).
  maxChecks: 2_000,
} as const;

// #2658: one byte budget for the two publish fields sized by pages CRAWLED rather
// than by findings, which no per-check sample can bound: the compact resolution
// signal (`resolutionSignalCompact`, see core-contracts/resolution.ts) and the
// non-2xx `pageStatuses`. Measured together as serialized JSON bytes.
//
// 192 KiB of the 1 MiB published-report budget (#2655), REPORT_CAPS.signalMaxBytes.
// The signal ships the crawled URLs deflated: on the real-shape fixture's checks,
// 6 to 25 bytes a page with realistic URLs, so a typical site fits all 10,000
// pages; random 63-byte paths cost about 40 and fit about 4,500. Past the budget
// the builder drops keys or clips the page list, and both degrade to carrying
// findings forward, never to a wrong resolve (rules/src/resolution.ts).
export const RESOLUTION_PUBLISH_LIMITS = {
  maxBytes: 192 * 1024,
  // `pageStatuses`' share, clipped first so a site with thousands of redirects or
  // 404s cannot crowd out the signal: ~400 entries of ordinary URLs. A 404/410 it
  // clips is still named in the signal (its `removed` indexes), so it is staled.
  maxPageStatusBytes: 32 * 1024,
  // Inflated size of the signal's deflated payload. The builder never emits more
  // and the decoder stops reading past it, so a small body cannot expand into a
  // large allocation on the server.
  maxInflatedBytes: 4 * 1024 * 1024,
} as const;

// ── Published report cap (repo#2656) ────────────────────────────
/**
 * The largest a publish request body may be, envelope included, as UTF-8 bytes.
 * One constant for every producer (CLI, cloud container) and every API route:
 * a published report is a capped summary BY DESIGN, and full per-page detail
 * stays where it already lives (the CLI's project database and `squirrel report`
 * exports, the cloud findings store).
 *
 * The capper (`capReportForPublish`) holds the whole body to it whatever the
 * crawl size: the scoring transport that grows with pages crawled (the
 * resolution signal and `pageStatuses`) has its own fixed share,
 * RESOLUTION_PUBLISH_LIMITS (repo#2658), and the rest of the report gets the rest.
 *
 * 1 MiB because the API isolate that parses and renders the body dies from about
 * 2.8MB (repo#2634, zod clamping costs 20-25 MiB of heap per MiB of report).
 */
export const PUBLISHED_REPORT_MAX_BYTES = 1024 * 1024;

/** One sample level of the report capper: what an issue class keeps. */
export interface ReportCapTier {
  /** Affected-page URLs kept per issue class (the rest → `details.pagesTruncated`). */
  readonly pagesPerClass: number;
  /** Items kept per issue class (the rest → `details.additional`). */
  readonly itemsPerClass: number;
  /** `sourcePages` kept per kept item. */
  readonly sourcePagesPerItem: number;
  /**
   * UTF-16 code units kept of a check's message (and string `value`/`expected`),
   * the unit the publish schema's string caps count. Not bytes: CJK text is up
   * to 3 bytes a unit in UTF-8. The byte fitter measures real UTF-8 bytes, so
   * this only shapes how much text each level keeps, never the size bound.
   */
  readonly messageChars: number;
}

/**
 * What a published report keeps, per section (repo#2656). Applied by
 * `capReportForPublish` (audit-engine), the one function both publish producers
 * call. Every number is a tunable: change it here and both producers follow.
 *
 * The per-class sample is the shape on every real site: 10 affected pages and
 * 5 items per (rule, check name, status, provenance) issue class, with the true
 * counts beside them. Tuned on 187 real published reports, the largest and a
 * random sample (repo#2656, a standalone simulation of these caps): p99 545 KiB,
 * max 590 KiB, flat in pages (the 5,463-page one came out at 418 KiB).
 *
 * `tiers` are the sample levels a class can be given, largest first. Every class
 * gets `tiers[0]` while the body fits. When it does not, the byte fitter fills
 * breadth first: every class gets a counts row (the last level), then a small
 * sample, then the full one, in priority order while the budget lasts, so the
 * classes that matter most keep their sample and none vanishes. Past that it
 * shrinks the display sections and drops the entity map, then admits counts
 * rows by byte budget (see `capReportForPublish`), which is what makes the size
 * bounded for any input rather than for the inputs measured.
 */
export const REPORT_CAPS = {
  tiers: [
    {
      pagesPerClass: 10,
      itemsPerClass: 5,
      sourcePagesPerItem: 1,
      messageChars: 500,
    },
    {
      pagesPerClass: 3,
      itemsPerClass: 1,
      sourcePagesPerItem: 1,
      messageChars: 300,
    },
    // Counts only: no page or item samples, just the class and its true totals.
    {
      pagesPerClass: 0,
      itemsPerClass: 0,
      sourcePagesPerItem: 0,
      messageChars: 200,
    },
  ] satisfies readonly ReportCapTier[],
  /**
   * Issue classes kept per rule. A rule past it keeps the classes that matter
   * most (fail, then warn, then the rest, largest first) and stamps the dropped
   * total on the last kept one as `details.checksTruncated`.
   */
  classesPerRule: 25,
  /** Site-wide checks (`siteChecks`): affected pages and items kept per check. */
  siteCheckPages: 10,
  siteCheckItems: 10,
  /** `resourceSizes`: rows kept per category, and `sourcePages` per row. */
  resourceRowsPerCategory: 20,
  resourceSourcePages: 3,
  /** `robotsTxt.rules`: directives kept across all user-agent groups. */
  robotsDirectives: 50,
  /**
   * `sitemaps`: discovered sitemaps kept, child sitemaps and URLs kept per
   * sitemap. One real index listed 2,000 children (234 KiB).
   */
  sitemapEntries: 25,
  sitemapChildren: 10,
  sitemapUrls: 10,
  /**
   * The display sections at their minimum, for a body whose counts rows alone
   * do not fit: summary lists, robots directives and sitemap URL statuses
   * empty, these many sitemaps (no children) and resource rows per category
   * (no `sourcePages`).
   */
  minimalSitemapEntries: 5,
  minimalResourceRows: 5,
  /** Serialized ceiling of the published entity map (UTF-16 units, as `projectEntityMap` measures). */
  entityMapMaxBytes: 128 * 1024,
  /**
   * Bytes kept back inside {@link PUBLISHED_REPORT_MAX_BYTES} for the scoring
   * transport that sampling cannot shrink: the compact resolution signal and
   * `pageStatuses`, both sized by pages crawled. The same number as
   * RESOLUTION_PUBLISH_LIMITS.maxBytes, which their builder fits them to
   * (repo#2658). The capper fits everything else into the rest.
   */
  signalMaxBytes: RESOLUTION_PUBLISH_LIMITS.maxBytes,
  /**
   * `pageStatuses`' share of {@link signalMaxBytes}
   * (RESOLUTION_PUBLISH_LIMITS.maxPageStatusBytes). Clipping it is safe in one
   * direction only, the one taken: fewer carried findings get staled for a
   * removed page, and they carry instead (see `clipPageStatusesToBytes`).
   */
  pageStatusesMaxBytes: RESOLUTION_PUBLISH_LIMITS.maxPageStatusBytes,
  /**
   * Bytes kept back for the request envelope around the report (visibility,
   * linkage ids). With {@link signalMaxBytes}, leaves the report itself at
   * least 816 KiB of the 1 MiB.
   */
  envelopeBytes: 16 * 1024,
} as const;

// ── Coverage Mode Page Limits ───────────────────────────────────
export const COVERAGE_PAGE_LIMITS = {
  quick: 25,
  surface: 100,
  full: 500,
} as const satisfies Record<CoverageMode, number>;

/**
 * Link checking bounds (repo#2729). Internal and external link checks are on at
 * every level (`EXTERNAL_LINKS_DEFAULT_ON`), so each
 * needs a ceiling an audit can never exceed.
 *
 * - `externalPerAuditMin`: an audit requests at most `max(pages, this)` distinct
 *   external links, most-linked first (and any the caller asks to check first);
 *   the rest are reported as not checked. Two real sites linked out to 37,740
 *   and 42,228 distinct URLs in one audit, which is why there is a ceiling at
 *   all; 200 covers the 90th percentile of audits that checked them (about 110).
 *   This bounds REQUESTS. What a cloud audit is charged is bounded separately
 *   and lower: 1 credit per link up to one per page of its budget
 *   (`externalLinkBudget` in credits.ts), the rest checked free.
 * - `internalTargetProbes`: status-only requests (HEAD, then GET) for internal
 *   link targets the crawl did not fetch, most-linked first. Free: no render,
 *   no rules, no page charge.
 */
export const LINK_CHECK_LIMITS = {
  externalPerAuditMin: 200,
  internalTargetProbes: 200,
} as const;

/** Distinct external links one audit may request: its page budget, at least `externalPerAuditMin`. */
export function externalLinkCheckCap(pages: number): number {
  const budget = Number.isFinite(pages) ? Math.trunc(pages) : 0;
  return Math.max(LINK_CHECK_LIMITS.externalPerAuditMin, budget);
}

// Hard ceiling on a single crawl, applied by the CLI (resolvePageLimit) and by
// every cloud dispatch path via REPORT_LIMITS.maxPages, which now equals it.
// 5,000 → 10,000 (#1028): see the memory arithmetic on REPORT_LIMITS.maxPages.
//
// ROLLOUT: server before CLI. The API validates a publish against ITS OWN copy
// of these constants, and rejects the whole payload rather than clamping it, so
// a CLI binary built with this cap publishing to an API still on the old one
// fails outright — for `pageStatuses` (was capped at the old maxPages) that
// bites at 2,001 pages, well below the new ceiling. Deploy the hosted side
// first, then cut the CLI release.
export const MAX_PAGES_CAP = 10_000;

// Upper bound for the CLI --concurrency / --per-host flags (#1068). Guards
// against an absurd worker-pool size; mirrors MAX_PAGES_CAP's clamp posture.
export const MAX_CRAWL_CONCURRENCY = 100;

// ── Enrichment ──────────────────────────────────────────────────
export const ENRICHMENT = {
  // Master kill switch for AI issue enrichment (recommendation/fix
  // generation). Disabled for now: it's wasted spend without a linked GitHub
  // repo to act on the recommendations, and is slated to become an enterprise
  // feature. Flip to `true` (or replace with a plan/repo gate) to re-enable.
  // Every enrichment entry point (post-audit auto-enrich, the queue step, and
  // the /enrich, /summary, /bulk-enrich endpoints) checks this.
  enabled: false,
  autoSafetyCap: 50,
  batchSize: 5,
} as const;

// ── Memory ──────────────────────────────────────────────────────
export const MEMORY = {
  embedTimeoutMs: 10_000,
  dedupThreshold: 0.9,
  maxTotalTokens: 2_000,
  maxPerItemTokens: 400,
  fixRunnerTimeoutMs: 5_000,
} as const;

// ── Database Connection Pool ────────────────────────────────────
// idleTimeoutSec must stay BELOW Hyperdrive's own idle-reap window so postgres.js
// closes idle pooled connections first (clean, transparent reconnect) instead of
// Hyperdrive force-closing them and surfacing an async "Idle connection closed by
// Hyperdrive" error (Sentry API-1). maxLifetimeSec bounds connection age likewise.
export const DB_POOL = {
  idleTimeoutSec: 4,
  connectTimeoutSec: 10,
  maxLifetimeSec: 60 * 10,
} as const;

// ── Telemetry ───────────────────────────────────────────────────
export const TELEMETRY = { timeoutMs: 3_000 } as const;

// ── Dashboard SSE ───────────────────────────────────────────────
export const CLIENT_STREAM = { maxReconnectDelayMs: 10_000 } as const;

// ── Cloud Service Limits ────────────────────────────────────────
export const SERVICE_LIMITS = {
  maxBodyBytes: 5 * 1024 * 1024,
  aiParseBatchPages: 20,
  authorityBatchPages: 20,
  deadLinksBatchUrls: 200,
  renderBatchUrls: 10,
  /** Max sampled pages per tech-detect call (home + a few representative pages). */
  techDetectMaxPages: 12,
  /** Defensive per-page HTML cap (bytes) for tech-detect; CLI pre-caps too. */
  techDetectMaxHtmlBytes: 512 * 1024,
  /** Max scripts considered per page for tech-detect detectors. */
  techDetectMaxScriptsPerPage: 60,
  /** First-party script bodies tech-detect reads (#1254): bytes kept per bundle (default; `[tech_detect] bundle_bytes`). */
  techDetectBundleBytes: 64 * 1024,
  /** ...per page, over every bundle attached to it. */
  techDetectPageScriptBytes: 512 * 1024,
  /** ...per audit; sized so the cloud payload stays inside maxBodyBytes after JSON escaping. */
  techDetectAuditScriptBytes: 1024 * 1024,
  /**
   * The local scan sends nothing anywhere, so it reads bundles whole (#1387): per bundle
   * (default; `[tech_detect] bundle_bytes`), over every bundle of a page, and of an audit.
   * The bytes are already in memory from the crawl; these bound only the work.
   */
  techDetectLocalBundleBytes: 8 * 1024 * 1024,
  techDetectLocalPageScriptBytes: 32 * 1024 * 1024,
  techDetectLocalAuditScriptBytes: 64 * 1024 * 1024,
  /** Largest `[tech_detect] bundle_bytes` the config accepts. */
  techDetectMaxBundleBytes: 16 * 1024 * 1024,
  /** Wall-clock budget for the local tech scan of one page; the report says when it ran out. */
  techDetectLocalPageBudgetMs: 30_000,
  /** Max sampled pages per site-metadata call (home + a few representative pages). */
  metadataMaxPages: 6,
  /** Defensive cap (bytes) on the total JSON-LD payload per site-metadata call. */
  metadataMaxJsonLdBytes: 32_768,
  /** Max category lines accepted per editor-summary call (CLI sends the worst few). */
  editorSummaryMaxCategories: 24,
  /** Max flagged rules accepted per editor-summary call: every flagged rule of a real audit (about 320 rules exist), so no category is cut out of the summary. */
  editorSummaryMaxIssues: 120,
  /** Max detected technologies sent per editor-summary call. */
  editorSummaryMaxTechnologies: 60,
  /** Max failing rule ids sent per editor-summary call (the catalog has about 320 rules). */
  editorSummaryMaxFailingRuleIds: 500,
  /** Most `ruleId|checkName` keys per list of the editor summary's check evidence (#3944). */
  editorSummaryMaxCheckKeys: 600,
  /** Max ranked priorities kept in a stored editor's summary. */
  editorSummaryMaxPriorities: 8,
  blocklistBatchValues: 2000,
  gapsMaxCompetitors: 5,
  gapsMaxSeeds: 50,
  gapsMaxResults: 100,
} as const;
