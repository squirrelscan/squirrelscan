/**
 * Run tracker — best-effort lifecycle signals so a signed-in `squirrel audit`
 * appears live in the dashboard the instant it starts (epic #271).
 *
 *   registerRun (at start) -> markRunning (before crawl)
 *     -> reportProgress (throttled, during crawl) -> finalizeRun (at end)
 *
 * The whole flow is BEST-EFFORT: a failure, timeout, or unreachable API must
 * NEVER block or fail the local audit. `registerRun` is the only awaited call
 * (we need the ids it returns); the rest are fire-and-forget. All transport —
 * base URL, bearer auth, User-Agent, timeout — is owned by `cliApi`, so this
 * file is just the agent-runs lifecycle shapes.
 *
 * Gating lives at the call site (audit.ts): only signed-in, non-`--offline`
 * runs register. `--no-publish` still registers (the run shows in YOUR
 * dashboard) — publishing only governs the shareable report.
 */
import type { UpgradeOffer } from "@squirrelscan/cloud-client";

import { isApiKey } from "@squirrelscan/core-contracts/api-keys";

import { cliApi } from "@/lib/api-client";
import { readCreditClamp, type CreditClamp } from "@/lib/credit-clamp";
import { resolveCredential } from "@/self/credentials";
import { logger } from "@/utils/logger";
import { parseUserUrl } from "@/utils/url";

// Register runs CONCURRENTLY with the crawl (audit.ts kicks the promise off
// without awaiting), so a generous ceiling costs nothing at audit start. The old
// 5s ceiling did cost something else: a register the SERVER committed (run row +
// 50cr base debit) but whose response arrived late resolved null here, and the
// audit then ran fully untracked — no markRunning, no finalize, no runId in
// publish — so the run was reaped as an orphan pending and the delivered audit
// was refunded to free (#1534, ~9% of CLI runs, concentrated far from us-west).
// Give the round-trip room, then retry once; only a genuinely dead API falls
// through to an untracked audit.
const REGISTER_TIMEOUT_MS = 12_000;
// The retry's shorter ceiling bounds the total register budget (~20s) so a dead
// API can't hold the end-of-run finalizer (which awaits this promise) that long
// past a very fast audit.
const REGISTER_RETRY_TIMEOUT_MS = 8_000;
const PATCH_TIMEOUT_MS = 10_000;
const FINALIZE_MAX_ATTEMPTS = 3;
const FINALIZE_RETRY_BASE_DELAY_MS = 100;
const FINALIZE_RETRY_MAX_DELAY_MS = 500;
// Progress is the most frequent signal (throttled to ≤1/s at the call site) and
// the least important — keep its timeout short so a slow tick never piles up.
const PROGRESS_TIMEOUT_MS = 3_000;

/** Completion reasons the CLI emits (subset of the API's CompletionReason). */
export type CliCompletionReason = "success" | "error" | "user_cancel";

export interface RegisteredRun {
  runId: string;
  /**
   * Null when the server registered the run but deliberately created NO hosted
   * website for it (#1841) — today only a host no hosted service can reach.
   * The run is real and trackable; it just has no dashboard site to hang off.
   */
  websiteId: string | null;
  auditId: string;
  /**
   * Lifecycle base path resolved ONCE at register time. Threaded into every
   * later call so the whole lifecycle (register → markRunning → progress →
   * finalize) is consistent even if the credential changes mid-run — a run
   * registered org-scoped must never be PATCHed user-scoped (or vice versa).
   */
  lifecycleBase: string;
  /**
   * Credits the server debited for the flat audit base at registration
   * (pricing v10, #391). 0 from servers that predate the base charge.
   */
  baseCharged: number;
  /** Balance total right after the base debit; null when the server omits it. */
  balanceAfterBase: number | null;
  /**
   * Why the server created no hosted website for this run (#1841), or null when
   * it created (or resolved) one as usual. `non_public_host` is the only value
   * today: the API's egress classifier is stricter than the CLI's preflight, so
   * a host that looks public here (`box.local`, `metadata.google.internal`, a
   * dotless name) is refused there. The CLI reports it rather than leaving the
   * user to wonder why the site never appeared.
   */
  websiteSkippedReason: string | null;
  /**
   * #3649: the server confirmed it registered this run as ephemeral (no website,
   * no schedule, no screenshot). False for every ordinary run AND for an
   * ephemeral request an older server ignored, which is why the CLI checks it
   * rather than trusting that the field it sent was honoured.
   */
  ephemeral?: boolean;
  /** The credit clamp the cloud recorded for this run (#2476); absent when none. */
  creditClamp?: CreditClamp;
}

export interface RegisterRunInput {
  url: string;
  mode?: "audit" | "audit-fix" | "fix" | "recommend";
  /**
   * #3649: ask the server to register this run without finding or creating a
   * website, writing a schedule or taking a screenshot. Credits are charged as
   * for any signed-in run. Sent only when true, so the default body is unchanged.
   */
  ephemeral?: boolean;
  /** Crawl config snapshot (maxPages, coverageMode, …) — stored on the run. */
  config?: Record<string, unknown>;
}

export interface ProgressInput {
  pagesFetched: number;
  pagesTotal: number;
  pagesFailed: number;
}

export interface FinalizeRunInput {
  status: "completed" | "failed" | "cancelled";
  completedAt: string;
  healthScore?: number | null;
  issuesFound?: number | null;
  /** Published report id, when the run published a shareable report. */
  reportId?: string | null;
  completionReason?: CliCompletionReason;
  error?: string;
  /**
   * #1168: structured classification of a PUBLISH failure (PAYLOAD_TOO_LARGE,
   * TOKEN_INVALID, VALIDATION_ERROR, …) on an otherwise-successful audit. The API
   * refunds the whole audit for size/server-class publish failures and ignores it
   * for auth/user-caused ones. Absent for successful publishes and non-publish exits.
   */
  errorCode?: string;
  /**
   * Per-phase wall-clock ms for this run (#857), incl. `publish` when it ran.
   * Merged into the run's `config` jsonb as `phaseTimingsMs` — the API merges
   * rather than overwrites `config`, so this never drops the register-time
   * maxPages/coverageMode/runner fields already stored there.
   */
  phaseTimingsMs?: Record<string, number>;
  /**
   * Pages this audit audited (#2290): the report.pages basis
   * (`scanScope.pagesCrawled`). A completed run is billed 2 credits for each,
   * less the pages its renders already paid for; the server settles it once,
   * idempotently, so a retried finalize never charges twice. Older servers
   * ignore the field.
   */
  pagesAudited?: number;
}

/**
 * #1179: pick the score/issues to finalize agent_runs with. A signed-in publish
 * re-merges server-side and can land a DIFFERENT score than the CLI's local
 * pre-publish estimate; when the publish succeeded we adopt the SERVER numbers so
 * the dashboard "runs" history matches the published report (they used to diverge
 * hard on big sites: 84 local vs 56 published). Precedence:
 *  - invalid audit (down/403/0-page) → null score, regardless of server (parity
 *    with the report/DO null-score guards);
 *  - publish succeeded (server value present, incl. an explicit null) → server;
 *  - no publish / older server (undefined) → the local estimate stands.
 */
export function resolveRunFinalizeScore(input: {
  invalidAudit: boolean;
  localHealthScore: number | null;
  localIssuesFound: number;
  serverHealthScore?: number | null;
  serverIssuesFound?: number;
}): { healthScore: number | null; issuesFound: number } {
  return {
    healthScore: input.invalidAudit
      ? null
      : input.serverHealthScore !== undefined
        ? input.serverHealthScore
        : input.localHealthScore,
    issuesFound:
      input.serverIssuesFound !== undefined
        ? input.serverIssuesFound
        : input.localIssuesFound,
  };
}

/**
 * Lifecycle base path. Org API keys (`sq_`) can't use the userId-scoped routes
 * (they `rejectApiKey`, #200); the `/org/*` twins authorize by orgId instead
 * (#280). Login tokens / Clerk sessions keep the original userId-scoped routes.
 */
function lifecycleBase(): string {
  const cred = resolveCredential();
  return cred && isApiKey(cred.token) ? "/v1/agent-runs/org" : "/v1/agent-runs";
}

/**
 * Path for a specific run. Shared by the lifecycle PATCH/progress calls here and
 * the publish 5xx recovery read of the run's linked reportId.
 */
export function runPath(
  runId: string,
  suffix = "",
  base = lifecycleBase()
): string {
  return `${base}/${encodeURIComponent(runId)}${suffix}`;
}

/** What `POST /register` answers with — ids plus the pricing-v10 extras. */
type RegisterResponseBody = Partial<
  Omit<RegisteredRun, "websiteId" | "creditClamp">
> & {
  /** Untrusted until `readCreditClamp` validates it (#2476). */
  creditClamp?: unknown;
  websiteId?: string | null;
  balance?: { total?: number } | null;
  /**
   * The typed error envelope (apps/api lib/api-error.ts). Everything about a
   * FAILURE lives under here — including `balance`, which is why the top-level
   * `balance` above only ever describes a SUCCESSFUL register. Reading the
   * failure balance off the top level (as this did until #2183) silently found
   * nothing, so the credit wall printed no balance at all.
   */
  error?:
    | {
        code?: string;
        message?: string;
        required?: number;
        balance?: { total?: number; periodEnd?: string | null } | null;
        upgrade?: UpgradeOffer | null;
      }
    /** The bare-string shape: a role refusal ("forbidden_role") or a rate limit. */
    | string;
  /** Beside a bare `error: "forbidden_role"`: what the role may not do. */
  message?: string;
  /**
   * #1841. Present only when the server declined to create a hosted website for
   * this run. Absent on every older server and on every ordinary register, so
   * its absence must read as "a website was resolved", never as a skip.
   */
  websiteRegistration?: { skipped?: boolean; reason?: string } | null;
  /**
   * #3649: echoed `true` when the server honoured `ephemeral: true`. An older
   * server ignores the request field and omits this, so absence on an ephemeral
   * request means the run was registered the ordinary way.
   */
  ephemeral?: boolean;
};

/**
 * Register-failure codes worth interrupting the user for: persistent, actionable
 * account-state problems where the run then goes untracked/unpublished and the
 * user can act (raise the cap, top up credits, reactivate). An explicit
 * allowlist rather than the whole 4xx range (#816 review) — a 429 rate-limit is
 * transient (and its body is a plain-string `error`, no `code`), and an
 * unexpected backend error the register handler maps to a generic 400 is not
 * actually about the user's input; both must stay silent per best-effort intent.
 * These match the codes registerRunHandler actually emits (agent-runs.ts).
 */
const DEFINITIVE_REGISTER_FAILURE_CODES = new Set([
  "WEBSITE_LIMIT",
  "INSUFFICIENT_CREDITS",
  "ORG_LOCKED",
]);

/** The org role matrix's refusal code (squirrelscan cloud, #3293 there). */
const FORBIDDEN_ROLE = "forbidden_role";
/** An org API key without the scope the request needs (cloud #3409). */
const MISSING_SCOPE = "missing_scope";

/**
 * A refusal by the org's role matrix or by an API key's scopes, in either shape
 * the cloud sends: the bare `error: "forbidden_role"` with `message` beside it,
 * or the typed envelope `error: { code, message }` (cloud #3409 moves to it).
 * Definitive and actionable (ask for another role, or a key with the scope).
 */
function roleOrScopeRefusal(
  data: RegisterResponseBody | null | undefined
): { code: string; message: string } | null {
  if (data?.error === FORBIDDEN_ROLE) {
    return {
      code: FORBIDDEN_ROLE,
      message:
        data.message ?? "your role in this organization does not run audits",
    };
  }
  const envelope = typeof data?.error === "object" ? data.error : undefined;
  if (envelope?.code === FORBIDDEN_ROLE) {
    return {
      code: FORBIDDEN_ROLE,
      message:
        envelope.message ??
        "your role in this organization does not run audits",
    };
  }
  if (envelope?.code === MISSING_SCOPE) {
    return {
      code: MISSING_SCOPE,
      message:
        envelope.message ??
        "your API key does not include the scope to run audits",
    };
  }
  return null;
}

/**
 * What the caller is told about a definitive register failure. The `code` is
 * carried, not just the message, because the three failures need three
 * different answers: out of credits is an upgrade, at the website limit is a
 * cleanup, locked is a billing fix. Collapsing them to one string left the CLI
 * printing the server's sentence and nothing the user could act on.
 */
export interface RegisterFailure {
  code: string;
  message: string;
  /** Balance at the time of the failure; null when the server didn't say. */
  balance: number | null;
  /**
   * #2183. What the refused charge needed, when the org's credits come back,
   * and the org-targeted upgrade offer — all read off the refusal, never
   * recomputed here. A CLI binary already on someone's machine can never be
   * corrected, which is exactly why the price and the URL are the server's to
   * state. Null throughout for a server that predates the fields.
   */
  required: number | null;
  resetAt: string | null;
  upgrade: UpgradeOffer | null;
}

/**
 * Read an `upgrade` object off a refusal, or null.
 *
 * All-or-nothing: a partial offer would print a price with no link, or a link
 * with no price. One null check at the render site is then the whole contract.
 */
function readUpgradeOffer(raw: unknown): UpgradeOffer | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.url !== "string" || o.url.length === 0) return null;
  if (typeof o.name !== "string" || o.name.length === 0) return null;
  if (typeof o.priceMonthUsd !== "number") return null;
  if (typeof o.priceYearUsd !== "number") return null;
  if (typeof o.monthlyCredits !== "number") return null;
  return {
    url: o.url,
    plan: typeof o.plan === "string" ? o.plan : "pro",
    interval: typeof o.interval === "string" ? o.interval : "month",
    name: o.name,
    priceMonthUsd: o.priceMonthUsd,
    priceYearUsd: o.priceYearUsd,
    monthlyCredits: o.monthlyCredits,
  };
}

/** The register endpoint refuses a longer URL (400), which leaves the run untracked. */
export const MAX_REGISTER_URL_LENGTH = 2048;

/**
 * The start URL an audit can run on, or null. Same parse as the audit
 * (`parseUserUrl`: http/https only, a host, a scheme added to a bare domain,
 * credentials and fragment dropped), re-checked on the normalised result.
 */
export function auditableUrl(raw: string): string | null {
  const parsed = parseUserUrl(raw);
  if (!parsed.ok) return null;
  try {
    const u = new URL(parsed.url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    if (!u.hostname) return null;
    return u.toString();
  } catch {
    return null;
  }
}

/**
 * The URL to register a run for: an {@link auditableUrl} that fits the
 * register endpoint. Its query is kept (it is part of the audited URL).
 */
export function registerableUrl(raw: string): string | null {
  const url = auditableUrl(raw);
  return url !== null && url.length <= MAX_REGISTER_URL_LENGTH ? url : null;
}

/**
 * Register the run at audit START. Returns the ids the dashboard needs to track
 * it live, or null on ANY failure (no credential, network error, non-2xx, bad
 * body) — the audit then simply proceeds untracked.
 *
 * A LOST response (timeout / transport failure) is retried ONCE under the same
 * client-generated idempotency key (#1534). Falling through to null is the
 * expensive outcome, not the slow one: the server may already have committed the
 * run row and its 50cr base debit, and an untracked audit then gets reaped as an
 * orphan pending run and refunded — a delivered audit, for free.
 *
 * `onWarn` is invoked ONLY on a DEFINITIVE, actionable failure (see
 * DEFINITIVE_REGISTER_FAILURE_CODES) so the caller can surface it loudly
 * (#816): at the website limit / out of credits / org locked means the run runs
 * untracked and unpublished-to-dashboard and the user should know why.
 * Everything else — transient network/5xx, rate limits, generic 400s — stays
 * silent: best-effort tracking must not spam noise on a flaky connection.
 */
export async function registerRun(
  input: RegisterRunInput,
  onWarn?: (failure: RegisterFailure) => void
): Promise<RegisteredRun | null> {
  // Resolve the base ONCE here; thread it through the returned RegisteredRun.
  const base = lifecycleBase();
  // Callers pass the user's raw input. Only a URL the audit itself would accept
  // is registered: anything else (an unsupported scheme, no host, junk) never
  // creates a run, so nothing is debited for an audit that cannot start.
  // A bare domain gets its scheme added; credentials in the URL are dropped.
  const url = registerableUrl(input.url);
  if (!url) {
    logger.debug(
      "run-tracker: register skipped, not a registerable http(s) URL"
    );
    return null;
  }
  // #1534: one key for BOTH attempts, so a retry that races a first attempt the
  // server is still committing converges on the SAME run row and the SAME
  // audit_base debit rather than creating (and charging for) a second run.
  // Servers before #1534 ignore the unknown field, so the retry is only as safe
  // as the old behavior there — which is why the timeout is generous first.
  const idempotencyKey = crypto.randomUUID();
  const body = {
    url,
    mode: input.mode ?? "audit",
    idempotencyKey,
    ...(input.ephemeral ? { ephemeral: true } : {}),
    ...(input.config ? { config: JSON.stringify(input.config) } : {}),
  };

  let ok = false;
  let status = 0;
  let data: RegisterResponseBody | null = null;
  // Attempt 2 is for a LOST response only (`status === 0`: timeout, socket
  // reset, DNS blip) — that is the #1534 failure mode. A server that answered,
  // with any status, has decided; re-asking would only duplicate the request.
  for (const timeoutMs of [REGISTER_TIMEOUT_MS, REGISTER_RETRY_TIMEOUT_MS]) {
    ({ ok, status, data } = await cliApi.request<RegisterResponseBody>(
      `${base}/register`,
      { method: "POST", auth: "required", timeoutMs, body }
    ));
    if (ok || status !== 0) break;
    logger.debug("run-tracker: register lost its response, retrying once", {
      timeoutMs,
    });
  }

  if (!ok || !data) {
    if (status !== 0) {
      // Structured args so the logger's key-based redaction sees the body;
      // pre-stringifying here would bypass it.
      logger.debug("run-tracker: register non-2xx", { status, body: data });
      // Surface only definitive, actionable failures to the user (#816); a bare
      // string `error` body (e.g. rate-limit) has no `.code` → stays silent.
      // A role refusal (the org's role matrix: a viewer or billing member
      // cannot run audits) or a key without the scope is definitive and
      // actionable, so the user hears it rather than finding the run missing
      // from the dashboard.
      const refusal = roleOrScopeRefusal(data);
      if (onWarn && refusal) {
        onWarn({
          ...refusal,
          balance: null,
          required: null,
          resetAt: null,
          upgrade: null,
        });
        return null;
      }
      const envelope = typeof data?.error === "object" ? data.error : undefined;
      const code = envelope?.code;
      if (onWarn && code && DEFINITIVE_REGISTER_FAILURE_CODES.has(code)) {
        // Everything below reads the ENVELOPE (`error.*`). The top-level
        // `balance` is the success shape and is never present on a refusal —
        // reading it here left `registerFailureLines` with a balance branch
        // that could not fire, so the wall never showed a number (#2183).
        onWarn({
          code,
          message:
            envelope?.message ?? "the run won't appear in your dashboard",
          balance:
            typeof envelope?.balance?.total === "number"
              ? envelope.balance.total
              : null,
          required:
            typeof envelope?.required === "number" ? envelope.required : null,
          resetAt:
            typeof envelope?.balance?.periodEnd === "string"
              ? envelope.balance.periodEnd
              : null,
          upgrade: readUpgradeOffer(envelope?.upgrade),
        });
      }
    }
    return null;
  }
  // #1841: a websiteId-less response is only legitimate when the server SAYS it
  // skipped the website. Without that marker a missing id is the old "bad body"
  // case and must still fall through to an untracked audit — otherwise a
  // malformed response would silently register a run the CLI cannot finalize
  // against any site.
  const websiteSkippedReason =
    data.websiteRegistration?.skipped === true
      ? (data.websiteRegistration.reason ?? "unknown")
      : null;
  if (!data.runId || !data.auditId) return null;
  // #3649: an ephemeral run has no website by design, but only when the server
  // SAYS it honoured the request; the same marker rule as #1841 above.
  const ephemeral = input.ephemeral === true && data.ephemeral === true;
  if (!data.websiteId && !websiteSkippedReason && !ephemeral) return null;
  return {
    runId: data.runId,
    websiteId: data.websiteId ?? null,
    auditId: data.auditId,
    lifecycleBase: base,
    // Pricing v10 fields; absent from older servers → 0 / null.
    baseCharged: typeof data.baseCharged === "number" ? data.baseCharged : 0,
    balanceAfterBase:
      typeof data.balance?.total === "number" ? data.balance.total : null,
    websiteSkippedReason,
    ...(ephemeral ? { ephemeral: true } : {}),
    ...(readCreditClamp(data.creditClamp)
      ? { creditClamp: readCreditClamp(data.creditClamp) }
      : {}),
  };
}

/** Flip the run to "running" once the crawl begins. Fire-and-forget. */
export async function markRunning(
  runId: string,
  startedAt: string,
  base = lifecycleBase()
): Promise<void> {
  await cliApi.send(runPath(runId, "", base), {
    method: "PATCH",
    auth: "required",
    timeoutMs: PATCH_TIMEOUT_MS,
    body: { status: "running", startedAt },
  });
}

/**
 * Push coarse crawl progress for a running audit so the dashboard shows a live
 * progress bar (#271 phase 5). Fire-and-forget; the caller throttles cadence
 * (≤1/s). A failure just leaves the bar a beat behind until the next tick.
 */
export async function reportProgress(
  runId: string,
  input: ProgressInput,
  base = lifecycleBase()
): Promise<void> {
  lastProgressSentAtMs = Date.now();
  await cliApi.send(runPath(runId, "/progress", base), {
    method: "POST",
    auth: "required",
    timeoutMs: PROGRESS_TIMEOUT_MS,
    body: {
      pagesFetched: Math.max(0, Math.round(input.pagesFetched)),
      pagesTotal: Math.max(0, Math.round(input.pagesTotal)),
      pagesFailed: Math.max(0, Math.round(input.pagesFailed)),
    },
  });
}

// ── Liveness heartbeat (#1583) ────────────────────────────────────────────
//
// The server reaps a CLI run that has shown no activity for its budget, and a
// progress POST is the ONLY activity signal a CLI run produces (it writes no
// agent_run_events; the handler stamps config.lastProgressAtMs instead). But
// progress was emitted from the `crawling` branch of onProgress ALONE, so every
// post-crawl phase — external links, cloud fetch, rules, scoring, render,
// publish — was silent. On a large site that stretch outruns the deadline and a
// perfectly healthy run gets reaped with its work discarded: darussalam.id
// crawled 454 pages, went quiet at its last page, and was killed 76 minutes
// later having never stopped working.
//
// The heartbeat is deliberately phase-AGNOSTIC — a timer spanning markRunning →
// finalize rather than a reportProgress call added to each of today's phases.
// Per-phase plumbing would fix the four phases that exist now and silently
// reintroduce the bug the next time one is added; a timer cannot miss a phase
// it does not know about.
const HEARTBEAT_INTERVAL_MS = 30_000;

// Timestamp of the newest progress POST from any source, so a heartbeat tick
// during the crawl (when real progress is already flowing at ≤1/s) skips its
// redundant request instead of doubling the cadence.
let lastProgressSentAtMs = 0;

// A CLI process tracks at most one run, so one active heartbeat is the whole
// story and module state is honest here.
let activeHeartbeat: ReturnType<typeof setInterval> | null = null;

/**
 * Start the liveness heartbeat for a registered run. `snapshot` is read at each
 * tick so the beat always carries the CURRENT counts — during the crawl that is
 * live progress, and after it the final tally, which is what keeps the run's
 * page total honest while the post-crawl phases work through it.
 *
 * Best-effort like the rest of the lifecycle: the timer is unref'd so it can
 * never hold the process open, and a failed tick is swallowed — the next one is
 * 30s away and the deadline is far wider than that.
 */
export function startRunHeartbeat(
  runId: string,
  snapshot: () => ProgressInput,
  base = lifecycleBase(),
  intervalMs = HEARTBEAT_INTERVAL_MS
): void {
  stopRunHeartbeat();
  activeHeartbeat = setInterval(() => {
    // Real progress is already keeping the run alive — don't double the cadence.
    if (Date.now() - lastProgressSentAtMs < intervalMs) return;
    void reportProgress(runId, snapshot(), base).catch(() => {
      // Best-effort: a dropped beat is recoverable, a thrown one is not.
    });
  }, intervalMs);
  // Never let the heartbeat be the reason the CLI does not exit.
  activeHeartbeat.unref?.();
}

/** Stop the heartbeat. Idempotent; safe to call when none is running. */
export function stopRunHeartbeat(): void {
  if (activeHeartbeat) {
    clearInterval(activeHeartbeat);
    activeHeartbeat = null;
  }
}

/** Close the run out at the end (after publish). Best-effort and never throws. */
export async function finalizeRun(
  runId: string,
  input: FinalizeRunInput,
  base = lifecycleBase()
): Promise<void> {
  // updateRunSchema rejects null for these optionals (z.*.optional(), not
  // .nullable()), so OMIT a field rather than send null. healthScore must be an
  // int in [0,100]; issuesFound a non-negative int.
  const body: Record<string, unknown> = {
    status: input.status,
    completedAt: input.completedAt,
  };
  if (typeof input.healthScore === "number") {
    body.healthScore = Math.max(
      0,
      Math.min(100, Math.round(input.healthScore))
    );
  }
  if (typeof input.issuesFound === "number") {
    body.issuesFound = Math.max(0, Math.round(input.issuesFound));
  }
  if (input.reportId) body.reportId = input.reportId;
  if (input.completionReason) body.completionReason = input.completionReason;
  if (input.error) body.error = input.error.slice(0, 500);
  if (input.errorCode) body.errorCode = input.errorCode.slice(0, 100);
  if (typeof input.pagesAudited === "number" && input.pagesAudited >= 0) {
    body.pagesAudited = Math.floor(input.pagesAudited);
  }
  if (input.phaseTimingsMs && Object.keys(input.phaseTimingsMs).length > 0) {
    body.config = { phaseTimingsMs: input.phaseTimingsMs };
  }

  for (let attempt = 1; attempt <= FINALIZE_MAX_ATTEMPTS; attempt++) {
    const result = await cliApi.request(runPath(runId, "", base), {
      method: "PATCH",
      auth: "required",
      timeoutMs: PATCH_TIMEOUT_MS,
      body,
    });
    if (result.ok) return;

    const retryable =
      result.status === 0 || (result.status >= 500 && result.status <= 599);
    if (!retryable || attempt === FINALIZE_MAX_ATTEMPTS) {
      logger.debug("run-tracker: finalize failed", {
        status: result.status,
        attempts: attempt,
      });
      return;
    }

    const delayMs = Math.min(
      FINALIZE_RETRY_BASE_DELAY_MS * 2 ** (attempt - 1),
      FINALIZE_RETRY_MAX_DELAY_MS
    );
    logger.debug("run-tracker: finalize transient failure, retrying", {
      status: result.status,
      attempt,
      delayMs,
    });
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
}

/**
 * One tracked run's life from register to its terminal PATCH (#1663). The CLI audit and the MCP
 * server each used to drive this themselves (a finalizer here, a lifecycle map in
 * `mcp/billed-audit.ts`), and each reimplemented the same two rules, which now live in one place:
 *
 *  - `close` sends the terminal state AT MOST ONCE, whichever exit path calls it first (the audit
 *    finishing, an error, a signal, a shutdown). Every later call waits for that one PATCH rather than
 *    returning at once, so an interrupt arriving while an error path's finalize is still in flight
 *    does not exit before it lands.
 *  - `markRunning` never lands after the terminal state. The API applies whichever status arrives
 *    LAST, so a late `running` would flip a finished run back and have it reaped as stalled.
 */
export interface RunLifecycle {
  /** The registered run, or null when there is none (register failed, or nothing was registered). */
  readonly registered: Promise<RegisteredRun | null>;
  /**
   * Flip the run to running, once. Waits for the register, never throws, and is a no-op without a
   * run, on a second call, and once `close` has been called.
   */
  markRunning: (startedAt: string) => Promise<void>;
  /**
   * PATCH the run to its terminal state at most once. Waits for the register and for the
   * `markRunning` PATCH to settle first. No registered run: resolves without sending anything.
   */
  close: (input: FinalizeRunInput) => Promise<void>;
  /** `close` has been called: a terminal state is chosen (its PATCH may still be in flight). */
  isClosed: () => boolean;
}

export interface RunLifecycleOptions {
  /**
   * A markRunning the caller already sent, which the terminal PATCH then waits for. Used by
   * {@link createRunFinalizer}; a caller that goes through {@link RunLifecycle.markRunning} omits it.
   */
  running?: Promise<unknown>;
  /** Stop the module's progress heartbeat before the terminal PATCH (#1583). Default true: the CLI's. */
  stopHeartbeat?: boolean;
  /** Called once with the run as soon as register answers with one. Must not throw. */
  onRegistered?: (run: RegisteredRun) => void;
  /** The PATCHes, swappable in tests. */
  deps?: {
    markRunning: typeof markRunning;
    finalizeRun: typeof finalizeRun;
  };
}

export function createRunLifecycle(
  registered: Promise<RegisteredRun | null>,
  options: RunLifecycleOptions = {}
): RunLifecycle {
  const send = options.deps ?? { markRunning, finalizeRun };
  const stopHeartbeat = options.stopHeartbeat ?? true;
  let running: Promise<unknown> | undefined = options.running;
  let closing: Promise<void> | null = null;
  void registered.then(
    (run) => {
      if (run) options.onRegistered?.(run);
    },
    () => {}
  );
  return {
    registered,
    markRunning: (startedAt) => {
      // After close, a no-op: the terminal state is chosen and `running` would overwrite it.
      if (closing !== null) return Promise.resolve();
      running ??= (async () => {
        const run = await registered.catch(() => null);
        // `close` may have been called while the register was in flight: running must not follow it.
        if (!run || closing !== null) return;
        await send.markRunning(run.runId, startedAt, run.lifecycleBase);
      })().catch(() => {});
      return running.then(
        () => {},
        () => {}
      );
    },
    close: (input) => {
      closing ??= (async () => {
        // #1583: stopping BEFORE the terminal PATCH means a beat can never race in behind it and
        // re-stamp activity on a finished run.
        if (stopHeartbeat) stopRunHeartbeat();
        const run = await registered.catch(() => null);
        await running?.catch(() => {});
        if (run) await send.finalizeRun(run.runId, input, run.lifecycleBase);
      })();
      return closing;
    },
    isClosed: () => closing !== null,
  };
}

/**
 * How long a second interrupt waits for the terminal PATCH the first one started before it lets the
 * process die. The PATCH has its own timeout and retries, so this is the user's patience, not the
 * PATCH's: a second Ctrl-C means "now", but "now" still gets a short chance to land the status.
 */
export const SECOND_INTERRUPT_WAIT_MS = 3_000;

/**
 * The signal half of the lifecycle (#1663): finalize the run on the first SIGINT, SIGTERM or SIGHUP,
 * then re-raise it so the process ends the way the signal says.
 *
 * It must be installed with `process.on`, not `process.once`. With `once` the first signal removes the
 * handler, so a second Ctrl-C during the terminal PATCH took the runtime's default, killed the process
 * under the PATCH, and left the run waiting for the server's reaper. Here a later signal waits for the
 * PATCH already in flight (it never starts a second one: `close` is at most once), but no longer than
 * `waitMs`, and then exits.
 *
 * `finalize` is called on the first signal only. `exit` re-raises the signal; it may run more than
 * once (the first signal's finalize settling after a second signal already exited) and must be safe to.
 */
export function createInterruptHandler(options: {
  finalize: () => Promise<void>;
  exit: (signal: NodeJS.Signals) => void;
  waitMs?: number;
}): (signal: NodeJS.Signals) => void {
  const waitMs = options.waitMs ?? SECOND_INTERRUPT_WAIT_MS;
  let finalizing: Promise<void> | null = null;
  return (signal) => {
    if (finalizing === null) {
      finalizing = options.finalize().catch(() => {});
      void finalizing.finally(() => options.exit(signal));
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cap = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, waitMs);
    });
    void Promise.race([finalizing, cap]).finally(() => {
      clearTimeout(timer);
      options.exit(signal);
    });
  };
}

/**
 * Build a finalizer that PATCHes the registered run to a terminal state AT MOST
 * ONCE (#332). Resolves the run id by awaiting `registerPromise` (its own
 * timeout bounds the wait), so a finalize racing an in-flight register still
 * lands — every exit path (success, error, interrupt, crash) shares one guard.
 * No registered run (promise resolves null) → silently no-ops.
 *
 * `running` is the caller's in-flight markRunning, when it sent one, and the
 * terminal PATCH waits for it to settle. The API applies whichever status lands
 * LAST, and both go out the moment register resolves: an audit that fails in
 * milliseconds (an unreachable site, a local store it cannot write) had its
 * `failed` overwritten by `running` and was reaped an hour later as "CLI audit
 * stopped reporting progress before it finished". markRunning never throws and
 * is bounded by its own timeout, so the wait is too.
 *
 * The `close` of {@link createRunLifecycle}, for a caller that sent its own markRunning.
 */
export function createRunFinalizer(
  registerPromise: Promise<RegisteredRun | null>,
  running?: Promise<unknown>
): (input: FinalizeRunInput) => Promise<void> {
  return createRunLifecycle(registerPromise, running ? { running } : {}).close;
}
