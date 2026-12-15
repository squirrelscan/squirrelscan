import type {
  AuditFailureDetail,
  AuditFailureSource,
  RedirectChain,
  RedirectHop,
  RenderLayout,
  RenderedRequest,
  RenderRuntimeDiagnostics,
  ResponseHeaders,
  SecurityHeaders,
} from "@squirrelscan/core-contracts";
import type { DocumentFetcher } from "@squirrelscan/fetchers";

import {
  auditFailureDetail,
  classifyAuditFailureReasonText,
  classifyFetchErrorCode,
  fetchErrorCode,
} from "@squirrelscan/core-contracts/failure-reason";
import { RATE_LIMITED_FRONTIER_REASON_PREFIX } from "@squirrelscan/core-contracts/storage";
import {
  CHROME_SEC_CH_UA,
  TECH_DETECT_HEADER_MAX_CHARS,
  TECH_DETECT_HEADER_NAMES,
  TECH_DETECT_PRESENCE_HEADERS,
} from "@squirrelscan/utils/constants";
import {
  headersForRedirect,
  mergeHeaderRecords,
  techCookieNames,
} from "@squirrelscan/utils/headers";
import {
  EgressRefusedError,
  egressGuardedSend,
  egressRefuses,
  type EgressPolicy,
} from "@squirrelscan/utils/public-egress";
import {
  isRateLimitedResponse,
  parseRetryAfterMs,
  rateLimitBackoffMs,
} from "@squirrelscan/utils/rate-limit";
import {
  DEFAULT_MAX_DOCUMENT_BODY_BYTES,
  fetchUndecoded,
  isDecompressionError,
  readBodyCapped,
} from "@squirrelscan/utils/response-body";
import { isHttpOrHttpsUrl } from "@squirrelscan/utils/safe-fetch";
import {
  classifyWafResponse,
  inspectWafChallengePage,
  type WafChallengeDetail,
} from "@squirrelscan/utils/waf";
import { Effect, Duration, Schedule, pipe } from "effect";

import { detectPayment } from "./agent-access";

export type CrawlErrorType =
  | "timeout"
  | "network"
  | "parse"
  | "decode"
  | "blocked"
  | "rate_limit"
  | "tls";

/** The generic timeout sentence; a `timeout` error carrying anything else is naming its deadline. */
const TIMEOUT_MESSAGE = "Crawl request timed out";

/** Bound refusal-body reads while leaving enough context to reject real pages. */
const WAF_CHALLENGE_BODY_BYTES = 64 * 1024;

/** The detector's reading of a challenge or block page: who served it and why it was called one. */
export interface WafBlockInfo {
  provider: string | null;
  providerId: string | null;
  signal: string;
  /**
   * Where the page was served, when the request redirected there (#1258). A seed that
   * redirects to a challenge is blocked at the destination, and the crawler reads this
   * to see that a second request for the same destination is the same page.
   */
  finalUrl?: string;
}

export class CrawlError extends Error {
  constructor(
    readonly url: string,
    readonly type: CrawlErrorType,
    message: string,
    /**
     * Minimum wait the ORIGIN asked for, in milliseconds, parsed from
     * `Retry-After` (#1829). Milliseconds rather than the header's seconds so
     * every wait in the backoff path shares one unit. Only ever set on a
     * `rate_limit` error, and only when the origin actually sent the header.
     */
    readonly retryAfterMs?: number,
    /**
     * The HTTP status the origin answered with, when it answered at all
     * (#1822). Set for the status guards below (403/429/5xx) so a caller can
     * classify a root failure as `http_4xx` vs `http_5xx` without re-parsing
     * the message. Absent for transport-level failures, which never got one.
     */
    readonly status?: number,
    /**
     * The runtime error code behind a transport failure (#1822), read off the
     * error's `cause` chain. Preferred over the message when classifying: a
     * code is a stable contract, the prose around it is not. Bun 1.3 called a
     * DNS failure `ConnectionRefused` with "Unable to connect"; Bun 1.4 calls
     * the same failure `ENOTFOUND` (squirrelscan/repo#1840).
     */
    readonly errorCode?: string,
    /**
     * Which perimeter provider served a challenge or block page, and the
     * marker that said so (#1253). Only set on a `blocked` error the WAF
     * detector claimed; a bare 403 carries none.
     */
    readonly wafBlock?: WafBlockInfo,
    /**
     * A refusal-shaped page from a known provider with no block marker (#1258). Set on a
     * bare `blocked` 403 only; it does not change how the fetch fails.
     */
    readonly wafSuspect?: WafBlockInfo
  ) {
    super(message);
    this.name = "CrawlError";
  }

  /**
   * `message` names WHICH request gave up and at what deadline when the caller
   * knows (#1699: "page fetch via cloud-render gave up after 12000ms"); the
   * default is the generic sentence every per-request deadline has always used.
   */
  static timeout(url: string, message: string = TIMEOUT_MESSAGE): CrawlError {
    return new CrawlError(url, "timeout", message);
  }

  static network(
    url: string,
    message: string,
    status?: number,
    errorCode?: string
  ): CrawlError {
    return new CrawlError(
      url,
      "network",
      message,
      undefined,
      status,
      errorCode
    );
  }

  static parse(url: string, message: string): CrawlError {
    return new CrawlError(url, "parse", message);
  }

  /**
   * The response arrived but its body could not be decoded: the server declared
   * a `content-encoding` the bytes do not honour (or truncated the stream).
   * Names the URL and the encoding because the runtime's own report of this is
   * the bare "Decompression error: ZlibError" and nothing else.
   */
  static decode(
    url: string,
    contentEncoding: string | null,
    cause: string
  ): CrawlError {
    const encoding = contentEncoding?.trim() || "none declared";
    return new CrawlError(
      url,
      "decode",
      `Could not decode response body from ${url} (content-encoding: ${encoding}): ${cause}`
    );
  }

  static blocked(
    url: string,
    message = "Request blocked by server",
    status = 403,
    wafBlock?: WafBlockInfo,
    wafSuspect?: WafBlockInfo
  ): CrawlError {
    return new CrawlError(
      url,
      "blocked",
      message,
      undefined,
      status,
      undefined,
      wafBlock,
      wafSuspect
    );
  }

  static rateLimit(
    url: string,
    retryAfterMs?: number,
    status?: number
  ): CrawlError {
    const suffix = status ? ` (${status})` : "";
    const wait =
      retryAfterMs === undefined
        ? ""
        : `, retry after ${Math.round(retryAfterMs / 1000)}s`;
    // #1822: a throttle without an explicit status is still a 429-shaped
    // refusal, so it classifies with the other 4xx refusals.
    return new CrawlError(
      url,
      "rate_limit",
      `${RATE_LIMITED_FRONTIER_REASON_PREFIX}${suffix}${wait}`,
      retryAfterMs,
      status ?? 429
    );
  }

  static tls(url: string, message: string): CrawlError {
    return new CrawlError(url, "tls", `TLS/connection error: ${message}`);
  }
}

/**
 * An abort is a deadline firing — ours, or the fetcher's own shorter one — in
 * every runtime spelling: Bun's native `DOMException` ("The operation was
 * aborted."), Node's `AbortError`, and the cloud fetcher's own ("Cloud render
 * aborted"). A fiber interrupt also arrives this way, but Effect discards the
 * result of an interrupted `tryPromise`, so that case never reaches a report.
 */
function isAbortError(error: unknown): boolean {
  // `name` only. A message match ("connection aborted by peer") would turn a
  // transport failure into a claimed deadline, and the fetchers this path
  // sees all set the name: Bun's DOMException, Node's AbortError, and the
  // cloud fetcher's own `abortError()`.
  return (error as { name?: unknown } | null)?.name === "AbortError";
}

/** Hostname of a URL, for a failure reason. Never the path/query. */
function failureHost(url: string): string | undefined {
  try {
    return new URL(url).hostname || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Turn a {@link CrawlError} into the structured failure the report's
 * `statusReason` / `statusReasonCode` are built from (#1822).
 *
 * The `type` + `status` the fetcher already carries settle most classes
 * outright; only a transport-level `network` failure has to be read off the
 * runtime's message, which is what `classifyAuditFailureReasonText` is for
 * (Bun, Node and undici all phrase DNS and socket failures differently). A
 * message we cannot attribute stays `unknown` and keeps the raw text as its
 * detail, so the reason is still more specific than "No pages were crawled" and
 * never reads as though nothing failed.
 */
export function crawlErrorToFailureDetail(
  error: CrawlError,
  source: AuditFailureSource = "entry"
): AuditFailureDetail {
  const host = failureHost(error.url);
  const message = error.message;
  const base = { host, source, status: error.status };

  switch (error.type) {
    case "timeout":
      // A timeout that names its step and deadline (#1699) keeps that as the
      // detail; the generic sentence adds nothing to the reason line.
      return auditFailureDetail({
        ...base,
        code: "timeout",
        ...(message !== TIMEOUT_MESSAGE ? { detail: message } : {}),
      });
    case "tls":
      // `CrawlError.tls` prefixes the runtime message; drop the prefix so the
      // reason sentence does not say "TLS" twice.
      return auditFailureDetail({
        ...base,
        code: "tls",
        detail: message.replace(/^TLS\/connection error:\s?/, ""),
      });
    case "blocked":
      return auditFailureDetail({
        ...base,
        code: "http_4xx",
        status: error.status ?? 403,
        detail: message,
      });
    case "rate_limit":
      // Always reported as 429, the status a throttle MEANS, even when the
      // origin dressed it as a 503 with a Retry-After (#1829). The status it
      // actually sent is already in the message.
      return auditFailureDetail({
        ...base,
        code: "http_4xx",
        status: 429,
        detail: message,
      });
    case "network": {
      if (error.status !== undefined && error.status >= 500) {
        return auditFailureDetail({ ...base, code: "http_5xx" });
      }
      if (error.status !== undefined && error.status >= 400) {
        return auditFailureDetail({
          ...base,
          code: "http_4xx",
          detail: message,
        });
      }
      return auditFailureDetail({
        ...base,
        // The runtime code first, the message only when it names nothing we
        // recognize: the code is a stable contract, the prose is not.
        code:
          classifyFetchErrorCode(error.errorCode) ??
          classifyAuditFailureReasonText(message),
        detail: message,
      });
    }
    case "parse":
    case "decode":
      return auditFailureDetail({ ...base, code: "unknown", detail: message });
  }
}

/**
 * Markers for TLS / client-certificate / status-0 connection failures.
 *
 * These surface differently across runtimes (Bun/Node/undici) and the cloud
 * impersonation fetcher, but all mean "couldn't complete a TLS handshake /
 * never got an HTTP status" rather than a normal HTTP-level failure. Detecting
 * them lets us fall back to a standard fetch (dropping impersonation) instead
 * of treating them as a generic network error and silently dropping the page.
 *
 * Markers are intentionally broad substring matches to catch varied runtime
 * phrasings; the only cost of a false positive is one extra standard-fetch
 * fallback attempt, never a wrong audit result. (Bun/undici/Node TLS errors
 * don't embed hostnames, so generic "ssl"/"tls" substrings are safe here.)
 */
const TLS_ERROR_MARKERS = [
  "tls",
  "ssl",
  "certificate",
  "cert_",
  "self-signed",
  "self signed",
  "handshake",
  "alpn",
  "eproto",
  "err_tls",
  "unable to verify",
  "unable to get local issuer",
  "depth_zero_self_signed",
  "wrong_version_number",
  "client certificate",
  "client-cert",
  "decryption failed",
  "bad record mac",
  "sslv3",
];

/** Max nested `error.cause` levels to walk (undici can chain a few deep). */
const MAX_CAUSE_DEPTH = 5;

/**
 * A `status` of 0 means the request never produced an HTTP response (the TLS
 * handshake / connection never completed). Treated as a TLS/connection failure.
 */
export const NEVER_CONNECTED_STATUS = 0;

/**
 * A page the crawl's egress policy refused before sending anything (repo#3430):
 * its host is, or resolves to, a link-local or cloud metadata address.
 */
function egressRefusal(url: string, _error: EgressRefusedError): CrawlError {
  // Short enough for a failure reason's 120 characters, and says why.
  return CrawlError.network(
    url,
    "Not requested: the host resolves to a link-local or cloud metadata address",
    undefined,
    EGRESS_REFUSED
  );
}

/** `CrawlError.errorCode` of a request the egress policy refused before sending. */
export const EGRESS_REFUSED = "EGRESS_REFUSED";

/**
 * Detect whether a thrown fetch error / status code indicates a TLS,
 * client-certificate, or status-0 ("never connected") failure.
 *
 * `status === 0` from the impersonation fetcher means the request never
 * produced an HTTP response — treated as a TLS/connection failure here so the
 * caller can fall back to a standard fetch. Walks nested `error.cause` chains
 * (bounded by MAX_CAUSE_DEPTH) since runtimes wrap the real TLS error a few
 * levels deep (e.g. undici's "fetch failed" → cause → cause).
 */
export function isTlsError(error: unknown, status?: number): boolean {
  if (status === NEVER_CONNECTED_STATUS) return true;

  const parts: string[] = [];
  let current = error as
    | { message?: unknown; cause?: unknown; code?: unknown }
    | null
    | undefined;
  for (let depth = 0; current && depth < MAX_CAUSE_DEPTH; depth++) {
    if (typeof current.message === "string") parts.push(current.message);
    if (typeof current.code === "string") parts.push(current.code);
    current = current.cause as typeof current;
  }

  const haystack = parts.join(" ").toLowerCase();
  if (!haystack) return false;
  return TLS_ERROR_MARKERS.some((marker) => haystack.includes(marker));
}

interface RetryPolicy {
  maxAttempts: number;
  baseDelayMs: number;
  backoffMultiplier: number;
  jitter: boolean;
}

const defaultRetryPolicy: RetryPolicy = {
  maxAttempts: 3,
  baseDelayMs: 500,
  backoffMultiplier: 2,
  jitter: true,
};

/**
 * Errors the generic exponential retry handles.
 *
 * `rate_limit` is deliberately NOT here (#1829). It used to be, which is how a
 * 429 got three retries at 500ms/1s and then gave up ~1.5s later with the page
 * recorded as failed. Throttling now has its own schedule in
 * {@link fetchPageWithRetry} — longer waits, `Retry-After` honoured, and the
 * host-wide pause the crawler injects. Adding it back here would give it two
 * competing retry budgets that multiply.
 */
/**
 * A body that does not decode: a server lied about (or truncated) its
 * `content-encoding`. Pages are fetched undecoded and decoded while read
 * (#2717), so this is mostly our ContentDecodingError now; the runtime's own
 * "BrotliDecompressionError" / "ZlibError" still matches.
 */
export { isDecompressionError };

function isRetryable(error: CrawlError): boolean {
  // An egress refusal (repo#3430) is a decision, not a failure: a retry refuses again.
  if (error.errorCode === EGRESS_REFUSED) return false;
  return (
    error.type === "timeout" || error.type === "network" || error.type === "tls"
  );
}

function withRetry<A, R>(
  effect: Effect.Effect<A, CrawlError, R>,
  policy: RetryPolicy = defaultRetryPolicy
): Effect.Effect<A, CrawlError, R> {
  let schedule = pipe(
    Schedule.exponential(
      Duration.millis(policy.baseDelayMs),
      policy.backoffMultiplier
    ),
    Schedule.compose(Schedule.recurs(Math.max(0, policy.maxAttempts - 1)))
  );

  if (policy.jitter) {
    schedule = Schedule.addDelay(schedule, () =>
      Duration.millis(Math.random() * policy.baseDelayMs * 0.5)
    );
  }

  return Effect.retry(effect, {
    schedule,
    while: (error) => isRetryable(error),
  });
}

interface RequestTiming {
  fetchStart: number;
  responseTime: number;
}

// Exported so audit-time re-fetch passes (e.g. soft-404 confirmation) can build
// requests identical to the crawl's — same UA + sec-fetch/sec-ch headers — so an
// origin that varies on them can't diverge between crawl and confirmation (#1177).
export function applyBrowserHeaders(headers: Headers, userAgent: string): void {
  if (!headers.has("User-Agent")) {
    headers.set("User-Agent", userAgent);
  }
  if (!headers.has("Accept")) {
    headers.set(
      "Accept",
      "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
    );
  }
  // No default Accept-Language (#1355): a search-engine bot sends none, and sites
  // that redirect by it would send every locale path to one language. A value set
  // in `[crawler] headers` is passed through as given.
  if (!headers.has("Upgrade-Insecure-Requests")) {
    headers.set("Upgrade-Insecure-Requests", "1");
  }
  if (!headers.has("sec-ch-ua")) {
    headers.set("sec-ch-ua", CHROME_SEC_CH_UA);
  }
  if (!headers.has("sec-ch-ua-mobile")) {
    headers.set("sec-ch-ua-mobile", "?0");
  }
  if (!headers.has("sec-ch-ua-platform")) {
    headers.set("sec-ch-ua-platform", '"macOS"');
  }
  if (!headers.has("sec-fetch-dest")) {
    headers.set("sec-fetch-dest", "document");
  }
  if (!headers.has("sec-fetch-mode")) {
    headers.set("sec-fetch-mode", "navigate");
  }
  if (!headers.has("sec-fetch-site")) {
    headers.set("sec-fetch-site", "none");
  }
  if (!headers.has("sec-fetch-user")) {
    headers.set("sec-fetch-user", "?1");
  }
}

/**
 * A response whose deadline is still armed. The timer that aborts the request
 * survives past the headers, so it still covers the caller's body read (#1729);
 * ownership passes to the caller, which must `disarm` it on every exit path.
 */
interface TimedResponse {
  response: Response;
  timing: RequestTiming;
  /** Clear the deadline. Idempotent; safe after the response is fully read. */
  disarm: () => void;
  /** Abort the request — cancels an in-flight body read and frees the socket. */
  abort: () => void;
}

function requestWithTiming(
  url: string,
  options: RequestInit,
  timeoutMs: number,
  userAgent: string,
  send: (url: string, init: RequestInit) => Promise<Response> = fetchUndecoded
): Effect.Effect<TimedResponse, CrawlError, never> {
  return Effect.tryPromise({
    // Forward the fiber-interrupt signal so a wedged socket is aborted and the host-slot release runs (#405).
    try: async (signal) => {
      const fetchStart = Date.now();
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), timeoutMs);
      const onInterrupt = () => controller.abort();
      if (signal.aborted) controller.abort();
      else signal.addEventListener("abort", onInterrupt, { once: true });

      let handedOff = false;
      try {
        const headers = new Headers(options.headers);
        applyBrowserHeaders(headers, userAgent);

        // #2717: undecoded on every hop, or the runtime inflates a
        // Content-Encoding body in full before the capped read below (or the
        // abort of a discarded 3xx) can stop it.
        const response = await send(url, {
          ...options,
          headers,
          signal: controller.signal,
        });

        const responseTime = Date.now();
        // #1729: the deadline is deliberately NOT cleared here. `fetch` settles
        // when the HEADERS land, so clearing it here left the caller's body read
        // with no time bound — an origin that answered 200 and then stalled its
        // body burned the whole per-URL watchdog instead of `timeoutMs`. The
        // caller disarms once it has read or abandoned the body.
        handedOff = true;
        return {
          response,
          timing: { fetchStart, responseTime },
          disarm: () => clearTimeout(timeout),
          abort: () => controller.abort(),
        };
      } finally {
        // The request-phase interrupt bridge always ends here — this signal
        // belongs to THIS effect and means nothing once it settles. The body
        // read installs its own bridge through `abort`.
        signal.removeEventListener("abort", onInterrupt);
        if (!handedOff) clearTimeout(timeout);
      }
    },
    catch: (error) => {
      const message = (error as Error).message?.toLowerCase() ?? "";
      const isAbort =
        (error as Error).name === "AbortError" || message.includes("timed out");
      if (isAbort) return CrawlError.timeout(url);
      if (error instanceof EgressRefusedError) return egressRefusal(url, error);
      if (isTlsError(error))
        return CrawlError.tls(url, (error as Error).message);
      // #1822: the runtime code is captured HERE because this is the last place
      // the original error object exists; everything downstream sees only the
      // CrawlError. Bun 1.4 reports a DNS failure as ENOTFOUND, which no amount
      // of reading the message reliably recovers on older runtimes.
      return CrawlError.network(
        url,
        (error as Error).message,
        undefined,
        fetchErrorCode(error)
      );
    },
  });
}

export interface FetchResult {
  url: string;
  finalUrl: string;
  status: number;
  loadTime: number;
  /** Absent for cloud-rendered fetches — submit+queue+render wall time is not server TTFB. */
  ttfb?: number;
  downloadTime?: number;
  headers: ResponseHeaders;
  securityHeaders: SecurityHeaders;
  contentType: string | null;
  body: string;
  sizeBytes: number;
  redirectChain: RedirectChain;
  /** Which fetcher/egress served this page (e.g. "cloud-render", "fetch", "browser") — persisted per page (#512). */
  fetcherId?: string;
  /** Why a fallback egress served this page, when it did (e.g. "render-block") (#512). */
  fallbackReason?: string;
  /** sha256 of the normalized raw source, when the conditional-render gate probed and rendered — persisted as the page's source_hash for next-run reuse (#839). */
  sourceHash?: string;
  /** The HTML the server sent, on a rendered page whose probe succeeded (#1769). */
  serverHtml?: string;
  /** Mobile-viewport layout payload, when the cloud render ran the mobile pass (repo#4218). */
  layout?: RenderLayout;
  /** A 304 synthesized from a full 200 by the conditional-render gate: its headers are complete (repo#4765). */
  synthesizedNotModified?: boolean;
  /** XHR and fetch requests the rendered page issued, when the render service reported them. */
  renderedRequests?: RenderedRequest[];
  /** Page errors, failed requests and CSP violations the render recorded (#704, #425). */
  renderRuntime?: RenderRuntimeDiagnostics;
  /** Browser render cost only, threaded from the browser-queue fetcher's server-measured value (#826). Absent for non-rendered fetches. */
  renderTimeMs?: number;
  /** Queue delivery lag + browser-pool acquisition + concurrency-slot wait before rendering started (#826). Absent for non-rendered fetches. */
  queueWaitMs?: number;
  /**
   * What a 402 carried (#2474): the `detectPayment` signal (`crawler-price`,
   * `crawler-error`, `x402-body`, or `http-402` for a bare 402). Set on a 402
   * only; the entry-failure classifier reads it to tell a site that charges
   * crawlers from a paused or unpaid account.
   */
  paymentSignal?: string;
}

/** Structured context emitted when a TLS/status-0 failure or fallback occurs. */
export interface TlsEvent {
  /** "fallback" = impersonation failed, retrying with standard fetch.
   *  "fallback_ok" = standard fetch succeeded after impersonation failed.
   *  "fallback_failed" = standard fetch also failed.
   *  "error" = a TLS/status-0 failure on the standard (non-impersonation) path. */
  kind: "fallback" | "fallback_ok" | "fallback_failed" | "error";
  url: string;
  /** Fetcher id that produced the original TLS failure (e.g. "browser-queue"). */
  fetcherId?: string;
  /** Recovered HTTP status from the standard-fetch fallback. Set only on "fallback_ok". */
  recoveredStatus?: number;
  /**
   * True when the failure never completed a connection / produced no HTTP
   * status: "error" (a thrown TLS exception) and "fallback_failed" when the
   * fallback also failed on TLS. False when the fallback failed with an HTTP
   * status (e.g. 429); unset on the transient "fallback" / recovered "fallback_ok".
   */
  wasNeverConnected?: boolean;
  message: string;
}

export interface FetchOptions {
  userAgent: string;
  timeoutMs: number;
  followRedirects: boolean;
  headers?: Record<string, string>;
  fetcher?: DocumentFetcher;
  /**
   * Egress policy for every REDIRECT hop (repo#2830): a redirect that leaves the
   * crawl's hosts for a link-local or cloud metadata address ends the fetch at
   * that hop, never requested. The URL asked for is the crawl's own and is not
   * vetted. Unset, redirects are checked for scheme only (#1392).
   */
  egress?: EgressPolicy;
  /**
   * Outer attempts `fetchPageWithRetry` may make for a retryable transport
   * failure. Unset, the path decides (one through a document fetcher, three
   * standard). The entry URL's second-chance fetch sets 1 (#1699): it already
   * IS the retry, and three more at a doubled deadline would run past the
   * per-URL watchdog.
   */
  attempts?: number;
  /**
   * Structured logging hook for TLS/status-0 failures and standard-fetch
   * fallbacks. Defaults to a no-op so the package stays silent unless the
   * consumer (CLI/crawler) wires a logger. Lets these failures be observed
   * instead of vanishing into a generic network error.
   */
  onTlsEvent?: (event: TlsEvent) => void;
  /**
   * sha256 of the stored copy's normalized source, forwarded to the fetcher so
   * the conditional-render gate can reuse the stored render when unchanged
   * (#839). Only the render-all gate reads it; every other fetcher ignores it.
   */
  storedSourceHash?: string;
  /**
   * Crawl-wide rate-limit control (#1829). Left unset the fetcher still backs
   * off properly for this one URL; the crawler injects a host-scoped
   * implementation so a single 429 also pauses every other worker aimed at
   * that host and drops its concurrency.
   */
  rateLimit?: RateLimitControl;
}

/** One rate-limit response, as reported to {@link RateLimitControl}. */
export interface RateLimitEncounter {
  url: string;
  /** 1-based count of rate-limit responses seen for this URL. */
  attempt: number;
  /** Minimum wait the origin asked for, if it sent `Retry-After`. */
  retryAfterMs?: number;
}

/** What the caller decided to do about one rate-limit response. */
export interface RateLimitDecision {
  /** Wait to observe before the next attempt. */
  waitMs: number;
  /** The host has spent its backoff budget: stop retrying this URL. */
  exhausted: boolean;
}

export interface RateLimitControl {
  /** Cap on a single wait and on the cumulative wait for one URL. */
  maxBackoffMs: number;
  /**
   * Decide the wait for a rate-limit response. The crawler routes this through
   * its per-host registry so the pause applies crawl-wide, not just here.
   */
  onRateLimited?: (encounter: RateLimitEncounter) => RateLimitDecision;
  /** A successful response, so a throttled host can earn recovery back. */
  onSuccess?: (url: string) => void;
  /**
   * Wall-clock left for this URL. A wait longer than what remains would be cut
   * short by the crawl's per-URL watchdog and reported as a timeout — an
   * unhelpful lie about a host we know is throttling — so the loop stops and
   * fails honestly with the rate-limit error instead.
   */
  remainingMs?: () => number;
  /** Called immediately before each backoff sleep, for progress output. */
  onBackoff?: (encounter: RateLimitEncounter & { waitMs: number }) => void;
}

function extractResponseHeaders(headers: Headers): ResponseHeaders {
  // `getSetCookie()` returns each Set-Cookie header exactly as sent, unlike
  // `.get()` which comma-joins duplicates — ambiguous with the comma inside a
  // cookie's own `Expires=Wed, 09 Jun 2021...` attribute. Joined with "\n"
  // (can't appear in a header value), aligned with the CLI fetch path
  // (packages/fetchers/src/index.ts) and the hosted render path so rules see
  // one shape regardless of which fetcher produced the page.
  const setCookies = headers.getSetCookie();
  return {
    contentType: headers.get("content-type"),
    contentEncoding: headers.get("content-encoding"),
    cacheControl: headers.get("cache-control"),
    expires: headers.get("expires"),
    vary: headers.get("vary"),
    etag: headers.get("etag"),
    server: headers.get("server"),
    lastModified: headers.get("last-modified"),
    link: headers.get("link"),
    serverTiming: headers.get("server-timing"),
    age: headers.get("age"),
    xCache: headers.get("x-cache"),
    cfCacheStatus: headers.get("cf-cache-status"),
    xVercelCache: headers.get("x-vercel-cache"),
    altSvc: headers.get("alt-svc"),
    acceptRanges: headers.get("accept-ranges"),
    xPoweredBy: headers.get("x-powered-by"),
    xAspNetVersion: headers.get("x-aspnet-version"),
    xAspNetMvcVersion: headers.get("x-aspnetmvc-version"),
    xGenerator: headers.get("x-generator"),
    setCookie: setCookies.length > 0 ? setCookies.join("\n") : null,
    techHeaders: extractTechHeaders(headers, setCookies),
  };
}

/**
 * The headers technology detection reads, kept so a local audit can detect
 * from the stored page (pub#871). Only listed names, each value capped, so a
 * page record cannot grow with whatever a server sends. A header detection
 * only tests for presence keeps "1", and Set-Cookie keeps its cookie names
 * (`name=`, one per line), so no token or session value is kept here.
 */
function extractTechHeaders(
  headers: Headers,
  setCookies: string[]
): Record<string, string> | null {
  const out: Record<string, string> = {};
  let any = false;
  for (const name of TECH_DETECT_HEADER_NAMES) {
    const value = headers.get(name);
    if (value === null) continue;
    out[name] = TECH_DETECT_PRESENCE_HEADERS.has(name)
      ? "1"
      : value.slice(0, TECH_DETECT_HEADER_MAX_CHARS);
    any = true;
  }
  const cookieNames = techCookieNames(setCookies);
  if (cookieNames) {
    out["set-cookie"] = cookieNames;
    any = true;
  }
  return any ? out : null;
}

function extractSecurityHeaders(headers: Headers): SecurityHeaders {
  return {
    hsts: headers.get("strict-transport-security"),
    csp: headers.get("content-security-policy"),
    xFrameOptions: headers.get("x-frame-options"),
    xContentTypeOptions: headers.get("x-content-type-options"),
    referrerPolicy: headers.get("referrer-policy"),
    permissionsPolicy: headers.get("permissions-policy"),
    xRobotsTag: headers.get("x-robots-tag"),
  };
}

function normalizeContentType(value: string | null): string | null {
  if (!value) return null;
  return value.split(";")[0]?.trim().toLowerCase() ?? null;
}

/**
 * The `charset` parameter of a Content-Type value, unquoted (pub#674):
 * `text/html; charset="UTF-8"` gives `UTF-8`. Parameters split on `;` outside
 * quoted strings, and a quoted value drops its escapes (RFC 9110 5.6.4). Only a
 * token (RFC 9110 5.6.2) of at most 40 characters counts as a label.
 */
export function contentTypeCharset(
  value: string | null | undefined
): string | null {
  if (!value) return null;
  const params: string[] = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]!;
    if (quoted && ch === "\\" && i + 1 < value.length) {
      current += ch + value[++i];
      continue;
    }
    if (ch === '"') quoted = !quoted;
    if (ch === ";" && !quoted) {
      params.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  params.push(current);
  for (const param of params.slice(1)) {
    const eq = param.indexOf("=");
    if (eq === -1 || param.slice(0, eq).trim().toLowerCase() !== "charset")
      continue;
    let label = param.slice(eq + 1).trim();
    const quotedLabel = /^"((?:[^"\\]|\\.)*)"$/.exec(label);
    if (quotedLabel) label = quotedLabel[1]!.replace(/\\(.)/g, "$1");
    return /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,40}$/.test(label) ? label : null;
  }
  return null;
}

function normalizeServerTimingValue(value: string): string {
  return value.replace(/(?<!,)\s+(?=[!#$%&'*+\-.^_`|~0-9A-Za-z]+;)/g, ",");
}

function setHeaderSafely(headers: Headers, key: string, value: string): void {
  const sanitized = value.replace(/[\r\n]+/g, " ").trim();
  if (!sanitized) return;

  const lowerKey = key.toLowerCase();
  const candidates =
    lowerKey === "server-timing"
      ? Array.from(new Set([normalizeServerTimingValue(sanitized), sanitized]))
      : [sanitized];

  for (const candidate of candidates) {
    try {
      headers.set(key, candidate);
      return;
    } catch {
      // Ignore invalid header values and continue.
    }
  }
}

function headersFromRecord(record: Record<string, string>): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(record)) {
    if (key.toLowerCase() === "set-cookie") {
      // A DocumentFetcher's `headers["set-cookie"]` is "\n"-joined, one entry
      // per real Set-Cookie header. `setHeaderSafely`
      // below strips \r\n (turning it into one space-joined, corrupted
      // cookie), so append each cookie separately instead — `Headers.append`
      // keeps repeated Set-Cookie entries distinct, matching native
      // multi-Set-Cookie semantics, and a legal cookie value/attribute can't
      // itself contain a raw newline (RFC 6265 excludes control characters).
      for (const cookie of value.split("\n")) {
        const trimmed = cookie.trim();
        if (!trimmed) continue;
        try {
          headers.append("set-cookie", trimmed);
        } catch {
          // Ignore invalid header values and continue.
        }
      }
      continue;
    }
    setHeaderSafely(headers, key, value);
  }
  return headers;
}

function parseContentLength(headers: Headers, body: string): number {
  const sizeHeader = headers.get("content-length");
  const sizeBytes = sizeHeader
    ? Number.parseInt(sizeHeader, 10)
    : new Blob([body]).size;
  return Number.isNaN(sizeBytes) ? new Blob([body]).size : sizeBytes;
}

/**
 * A perimeter provider's challenge or block page, as a failed fetch (#1253).
 * Any status: AWS WAF answers a challenge with 202 and a CAPTCHA with 405, and
 * Akamai, F5 and DataDome serve theirs as 200, so the page would otherwise be
 * stored and audited as the site. Needs the body only for the providers that
 * have no header of their own; a header-only block passes `undefined`.
 */
export function applyWafGuard(
  url: string,
  status: number,
  headers: Headers,
  body?: string,
  servedAt?: string
): Effect.Effect<void, CrawlError, never> {
  const challenge = inspectWafBlock(status, headers, body);
  if (!challenge) return Effect.void;
  return Effect.fail(wafBlockedError(url, status, challenge, servedAt));
}

function inspectWafBlock(
  status: number,
  headers: Headers,
  body?: string
): WafChallengeDetail | null {
  // A 5xx other than 503 is the origin failing, not a perimeter provider
  // answering (a Cloudflare 502 page carries its ray id like a block page does).
  if (status >= 500 && status !== 503) return null;
  const result = inspectWafChallengePage({
    status,
    headers: {
      server: headers.get("server"),
      cfCacheStatus: headers.get("cf-cache-status"),
      xCache: headers.get("x-cache"),
      raw: headers,
    },
    html: body ?? null,
  });
  return result.detected ? result : null;
}

/**
 * A refusal-shaped page from a known provider with no block marker (#1258): the reading
 * `classifyWafResponse` calls `suspect`. Never fails a fetch; the caller records it so the
 * report can warn.
 */
export function suspectWafBlock(
  status: number,
  headers: Headers,
  body?: string
): WafBlockInfo | null {
  const result = classifyWafResponse({
    status,
    headers: {
      server: headers.get("server"),
      cfCacheStatus: headers.get("cf-cache-status"),
      xCache: headers.get("x-cache"),
      raw: headers,
    },
    html: body ?? null,
  });
  if (result.verdict !== "suspect") return null;
  return {
    provider: result.provider,
    providerId: result.providerId,
    signal: result.signal ?? "refusal page",
  };
}

function wafBlockedError(
  url: string,
  status: number,
  challenge: WafChallengeDetail,
  servedAt?: string
): CrawlError {
  return CrawlError.blocked(
    url,
    `Blocked by ${challenge.provider ?? "bot protection"} challenge (${status})`,
    status,
    {
      provider: challenge.provider,
      providerId: challenge.providerId,
      signal: challenge.signal ?? "challenge page",
      ...(servedAt && servedAt !== url ? { finalUrl: servedAt } : {}),
    }
  );
}

/**
 * Classify an HTTP status into a fetch failure (or let it through). Exported so
 * tests can drive the real classification through the injectable fetch seam.
 */
export function applyStatusGuards(
  url: string,
  status: number,
  headers: Headers,
  body?: string,
  servedAt?: string
): Effect.Effect<void, CrawlError, never> {
  // A provider's challenge beats every status reading below, 429 included: a
  // Kasada challenge is a 429 and is not throttling, so it must not be retried
  // as one (#1253). A refusal carries proof in the response itself: Server:
  // cloudflare alone is not enough, because ordinary auth/geo blocks carry it
  // too (#446).
  const challenge = inspectWafBlock(status, headers, body);
  // `cf-mitigated: challenge` is a challenge at every status, 429 included
  // (#2474): Cloudflare uses it on throttled-looking 429s too, but retrying
  // never clears a challenge, so it is a refusal with its own next step and
  // never a rate limit.
  if (challenge)
    return Effect.fail(wafBlockedError(url, status, challenge, servedAt));

  // 429 and Shopify's 430 are unconditional throttling (#1829). A 503 is
  // ambiguous — checked further down, AFTER the bot-challenge detection, since
  // a challenge interstitial is a refusal we must not keep retrying.
  if (isRateLimitedResponse(status)) {
    return Effect.fail(
      CrawlError.rateLimit(
        url,
        parseRetryAfterMs(headers.get("retry-after")),
        status
      )
    );
  }

  if (status === 403) {
    return Effect.fail(
      CrawlError.blocked(
        url,
        undefined,
        403,
        undefined,
        suspectWafBlock(status, headers, body) ?? undefined
      )
    );
  }

  if (status >= 500) {
    // Cloudflare/PerimeterX/Akamai bot walls serve their JS challenge as a 503,
    // which is the site refusing the crawler, not an outage — classify it as
    // blocked (non-retryable; a challenge never clears on retry) so a walled
    // root gets the actionable blocked notice instead of "unreachable" (#802).
    if (status === 503) {
      // A 503 that carries Retry-After is the origin asking us to come back
      // later, which is the same contract as a 429 — back off instead of
      // recording the page as a server error (#1829). A bare 503 is a real
      // outage and stays one; the challenge checks above already claimed the
      // bot-wall case, which must NOT be retried.
      const retryAfterMs = parseRetryAfterMs(headers.get("retry-after"));
      if (isRateLimitedResponse(status, headers.get("retry-after"))) {
        return Effect.fail(CrawlError.rateLimit(url, retryAfterMs, status));
      }
    }
    return Effect.fail(
      CrawlError.network(url, `Server error: ${status}`, status)
    );
  }

  return Effect.void;
}

export function paymentSignalOf(
  status: number,
  headers: Headers,
  body: string
): { paymentSignal: string } | Record<string, never> {
  if (status !== 402) return {};
  const signal = detectPayment(status, headers, body);
  return signal ? { paymentSignal: signal } : {};
}

function fetchWithDocumentFetcher(
  url: string,
  headers: Record<string, string>,
  options: FetchOptions
): Effect.Effect<FetchResult, CrawlError, never> {
  if (!options.fetcher) {
    return Effect.fail(CrawlError.network(url, "No custom fetcher configured"));
  }

  return Effect.gen(function* () {
    // `signal` is aborted when this fiber is interrupted (e.g. the per-URL
    // watchdog timeout or crawler.stop()). Forwarding it lets the fetcher
    // actually cancel a wedged request — without it a never-returning cloud
    // render would park here uninterruptibly, never run the host-slot release
    // in processUrl's `finally`, and deadlock the crawl.
    const response = yield* Effect.tryPromise({
      try: (signal) =>
        options.fetcher!.fetch({
          url,
          method: "GET",
          headers,
          timeoutMs: options.timeoutMs,
          followRedirects: options.followRedirects,
          signal,
          storedSourceHash: options.storedSourceHash,
          ...(options.egress ? { egress: options.egress } : {}),
        }),
      catch: (error) => {
        if (isTlsError(error))
          return CrawlError.tls(url, (error as Error).message);
        // #1699: an abort is the fetcher's deadline (or ours) firing — the
        // same class the standard path reports. Mapping it to `network` with
        // the raw runtime text made a zero-page cloud audit say "No pages were
        // crawled from <site>: The operation was aborted." with reason code
        // `unknown`, when the truthful reason is a timeout naming the step.
        // "deadline", not "after": the fetcher may have cut itself off ahead
        // of the deadline it was handed, and the sentence must stay true.
        if (isAbortError(error)) {
          return CrawlError.timeout(
            url,
            `page fetch via ${options.fetcher!.id} was aborted (deadline ${options.timeoutMs}ms)`
          );
        }
        if (error instanceof EgressRefusedError)
          return egressRefusal(url, error);
        return CrawlError.network(
          url,
          (error as Error).message,
          undefined,
          fetchErrorCode(error)
        );
      },
    });

    // status === 0 from the impersonation fetcher means the request never
    // produced an HTTP response (TLS handshake / client-cert failure) — surface
    // it as a TLS error so the caller can fall back to a standard fetch instead
    // of treating a never-connected page as a real (network) failure.
    if (isTlsError(undefined, response.status)) {
      return yield* Effect.fail(
        CrawlError.tls(
          url,
          `impersonation fetch returned status ${response.status}`
        )
      );
    }

    const responseHeaders = headersFromRecord(response.headers);
    yield* applyStatusGuards(
      url,
      response.status,
      responseHeaders,
      response.body
    );

    // Cloud-rendered fetches measure submit + queue + browser render, not
    // server response time — leaving ttfb/downloadTime unset makes the perf
    // rules skip instead of reporting a false "very slow server" signal.
    const isCloudRender =
      response.fetcherMethod === "cloud-render" ||
      response.fetcherMethod === "cdp-render";
    const ttfb = response.timing.responseAt - response.timing.startedAt;
    const loadTime = Math.max(
      0,
      response.timing.finishedAt - response.timing.startedAt
    );
    const downloadTime = Math.max(0, loadTime - ttfb);
    const contentType = normalizeContentType(
      responseHeaders.get("content-type")
    );
    const sizeBytes = parseContentLength(responseHeaders, response.body);

    return {
      url,
      finalUrl: response.finalUrl,
      status: response.status,
      loadTime,
      ttfb: isCloudRender ? undefined : ttfb,
      downloadTime: isCloudRender ? undefined : downloadTime,
      headers: extractResponseHeaders(responseHeaders),
      securityHeaders: extractSecurityHeaders(responseHeaders),
      contentType,
      body: response.body,
      sizeBytes,
      redirectChain: response.redirectChain,
      // Egress/method that served this page + any fallback reason, threaded from
      // the document fetcher so the crawler can persist it per page (#512).
      fetcherId: response.fetcherMethod,
      fallbackReason: response.fallbackReason,
      // Normalized-source hash, set only when the conditional-render gate probed
      // and rendered — persisted as the page's source_hash for next-run reuse (#839).
      sourceHash: response.sourceHash,
      serverHtml: response.serverHtml,
      ...(response.layout ? { layout: response.layout } : {}),
      synthesizedNotModified: response.synthesizedNotModified,
      renderedRequests: response.renderedRequests,
      renderRuntime: response.renderRuntime,
      ...paymentSignalOf(response.status, responseHeaders, response.body),
      // Queue-wait vs render-time breakdown, set only by the browser-queue
      // fetcher (#826).
      renderTimeMs: response.renderTimeMs,
      queueWaitMs: response.queueWaitMs,
    };
  });
}

/**
 * Standard (non-impersonation) fetch path: plain `fetch` with browser-like
 * headers, manual redirect following, and reachability/redirect detection.
 * Used both as the default path (no custom fetcher) and as the fallback when an
 * impersonation/custom fetcher fails with a TLS/status-0 error.
 */
function fetchPageStandard(
  url: string,
  options: FetchOptions
): Effect.Effect<FetchResult, CrawlError, never> {
  // Suspended so the armed-deadline state below is built per RUN, not per call:
  // callers retry this same Effect value (see `withRetry` on the fallback path),
  // and two runs must never share one `held` slot.
  return Effect.suspend(() => fetchPageStandardOnce(url, options));
}

function fetchPageStandardOnce(
  url: string,
  options: FetchOptions
): Effect.Effect<FetchResult, CrawlError, never> {
  // #1729: the response whose deadline is still armed. Held across the redirect
  // loop and the body read, and released by the `Effect.ensuring` below on EVERY
  // exit — success, failure, or interrupt. A `try/finally` inside `Effect.gen`
  // would not run on failure, which is how a dangling timer would keep a
  // process alive.
  let held: TimedResponse | null = null;
  const release = (): void => {
    if (!held) return;
    held.disarm();
    // Aborting, not just disarming. `release` runs only as this effect leaves,
    // so nothing reads the held body afterwards. On the success path it is a
    // no-op for a body read to the end, and it is what closes the connection
    // when the capped read stopped short (#766): cancelling the stream does not,
    // Bun goes on downloading until the signal aborts. On every failure path —
    // a terminal 403/429/5xx that fails the status guard before any read, or a
    // hop still held when the NEXT request fails — nobody ever consumes it.
    // Disarming alone parked that socket and its buffered chunks for the life
    // of the process, which is the leak class this whole change exists to kill.
    held.abort();
    held = null;
  };

  return Effect.gen(function* () {
    let headers = new Headers(
      mergeHeaderRecords(
        {
          "User-Agent": options.userAgent,
          Accept:
            "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Upgrade-Insecure-Requests": "1",
        },
        options.headers
      )
    );

    const MAX_REDIRECTS = 10;
    const hops: RedirectHop[] = [];
    const visited = new Set<string>();
    const egress = options.egress;
    const guardedSend = egress
      ? egressGuardedSend(fetchUndecoded, egress)
      : fetchUndecoded;
    let currentUrl = url;
    let isLoop = false;
    let endsInError = false;
    let finalResponse: Response | null = null;
    let finalTiming: RequestTiming | null = null;
    let lastResponse: Response | null = null;
    let lastTiming: RequestTiming | null = null;

    for (let i = 0; i < MAX_REDIRECTS; i++) {
      if (visited.has(currentUrl)) {
        isLoop = true;
        break;
      }
      visited.add(currentUrl);

      const timed = yield* requestWithTiming(
        currentUrl,
        {
          method: "GET",
          headers,
          redirect: "manual",
        },
        options.timeoutMs,
        options.userAgent,
        // Every hop goes out through the crawl's egress policy: a redirect hop
        // vetted (and pinned, outside the hosted proxy) by the same policy that
        // let it through above, and the page itself, which the policy trusts
        // by name unless the crawl pins its own hosts (repo#3430).
        egress ? guardedSend : fetchUndecoded
      );
      const { response, timing } = timed;

      // This hop supersedes the previous one: once a newer response exists the
      // older can no longer become `lastResponse`, so drop its body (freeing the
      // socket, which the redirect loop never did) and its deadline.
      held?.abort();
      held?.disarm();
      held = timed;

      lastResponse = response;
      lastTiming = timing;

      hops.push({
        url: currentUrl,
        statusCode: response.status,
        type: "http",
      });

      if (
        options.followRedirects &&
        response.status >= 300 &&
        response.status < 400
      ) {
        const location = response.headers.get("location");
        if (!location) {
          endsInError = true;
          finalResponse = response;
          finalTiming = timing;
          break;
        }
        // An unparseable Location (`http://[`) is a terminal error hop like a
        // missing one. `new URL` throws, and a throw inside Effect.gen is a
        // defect, which failed the whole fetch instead of this page (#3382).
        let nextUrl: string;
        try {
          nextUrl = new URL(location, currentUrl).toString();
        } catch {
          endsInError = true;
          finalResponse = response;
          finalTiming = timing;
          break;
        }
        // SECURITY (#1392): this hand-rolled manual-redirect loop bypasses the
        // runtime's native cross-protocol-redirect rejection, so a
        // `Location: file:///…` (or data:/blob:/ftp:/…) would otherwise be
        // blindly re-fetched and its body stored (crawler.ts stores result.body
        // unconditionally). Refuse any non-http(s) redirect target — treat it as
        // a terminal error hop, never fetch it. Scheme-only: private/loopback
        // HOSTS stay allowed so internal-site audits keep working.
        if (!isHttpOrHttpsUrl(nextUrl)) {
          endsInError = true;
          finalResponse = response;
          finalTiming = timing;
          break;
        }
        // repo#2830: an open redirect on the site (`/go?u=http://169.254.169.254/`)
        // must not send the auditor's machine to a metadata or link-local
        // address. Ends here like the refused scheme above. A resolver failure
        // or timeout here falls through to the guarded send, which vets the hop
        // again and fails it with that error (a retryable network or timeout
        // failure, DNS reason kept); nothing is sent unvetted.
        const refused =
          egress &&
          (yield* Effect.promise(() =>
            egressRefuses(
              nextUrl,
              egress,
              AbortSignal.timeout(options.timeoutMs)
            ).catch(() => false)
          ));
        if (refused) {
          endsInError = true;
          finalResponse = response;
          finalTiming = timing;
          break;
        }
        headers = headersForRedirect(headers, currentUrl, nextUrl);
        currentUrl = nextUrl;
        continue;
      }

      if (response.status >= 400) {
        endsInError = true;
      }

      finalResponse = response;
      finalTiming = timing;
      break;
    }

    if (!finalResponse && lastResponse && lastTiming) {
      finalResponse = lastResponse;
      finalTiming = lastTiming;
      endsInError = true;
    }

    if (!finalResponse || !finalTiming) {
      return yield* Effect.fail(
        CrawlError.network(url, "Failed to fetch final response")
      );
    }

    const ttfb = finalTiming.responseTime - finalTiming.fetchStart;

    const readBody = (maxBytes = DEFAULT_MAX_DOCUMENT_BODY_BYTES) =>
      Effect.tryPromise({
        // Race the body read against the interrupt signal so a stalled stream doesn't leak the host slot (#405).
        try: async (signal) => {
          let onAbort: (() => void) | undefined;
          try {
            return await Promise.race([
              readBodyCapped(finalResponse, maxBytes),
              new Promise<never>((_, reject) => {
                // #1729: aborting the request as well as losing the race is what
                // actually cancels the read. Rejecting alone only frees the FIBER
                // — `readBodyCapped` would stay parked on `reader.read()` for the
                // life of the process, holding the socket and its buffered chunks.
                const giveUp = (): void => {
                  held?.abort();
                  reject(new Error("aborted"));
                };
                if (signal.aborted) return giveUp();
                onAbort = giveUp;
                signal.addEventListener("abort", onAbort, { once: true });
              }),
            ]);
          } finally {
            if (onAbort) signal.removeEventListener("abort", onAbort);
          }
        },
        catch: (error) => {
          // #1729: the deadline firing mid-body is a timeout, not a malformed
          // response — report it as the same class as a headers-phase timeout so
          // it is not miscounted as a parse failure.
          if ((error as Error).name === "AbortError")
            return CrawlError.timeout(url);
          // A body the runtime could not decompress is not a malformed response
          // we can say nothing about: it is attributable to the declared
          // encoding, and the crawl counts it so the report can say so.
          if (isDecompressionError(error)) {
            return CrawlError.decode(
              url,
              finalResponse.headers.get("content-encoding"),
              (error as Error).message
            );
          }
          return CrawlError.parse(
            url,
            `Failed to read response: ${(error as Error).message}`
          );
        },
      });

    // A 403/503/429 needs a bounded body prefix to tell a bot-challenge
    // interstitial from an ordinary refusal/outage/throttle (#446/#802/#1253).
    // These statuses always fail the guard below, so consuming the stream here
    // is safe. A provider header (`cf-mitigated`) is already enough and avoids
    // the read. A 200, 202 or 405 challenge is judged on the full body after
    // it is read, below.
    const statusMayBeChallenge =
      finalResponse.status === 403 ||
      finalResponse.status === 503 ||
      finalResponse.status === 429;
    const challengeBody =
      statusMayBeChallenge &&
      finalResponse.headers.get("cf-mitigated") !== "challenge"
        ? yield* readBody(WAF_CHALLENGE_BODY_BYTES).pipe(
            Effect.catchAll((error) => {
              // A 403 or 429 already proves the request was refused. The body is
              // only sampled to name the challenge provider, so an unreadable
              // or stalled sample degrades to the generic blocked or throttled
              // result.
              if (
                finalResponse.status === 403 ||
                finalResponse.status === 429
              ) {
                return Effect.succeed(undefined);
              }

              // #1729: for a 503, a deadline firing on a stalled body is a
              // TIMEOUT. Swallowing it here would blame the origin with the
              // generic "Server error: 503" for what was actually our deadline.
              // Every other read failure still degrades to "no body".
              return error.type === "timeout"
                ? Effect.fail(error)
                : Effect.succeed(undefined);
            })
          )
        : undefined;

    // Where the chain ended, so a challenge served after a redirect says so (#1258).
    const servedAt = hops.length > 0 ? hops[hops.length - 1]!.url : url;
    yield* applyStatusGuards(
      url,
      finalResponse.status,
      finalResponse.headers,
      challengeBody,
      servedAt
    );

    const body = yield* readBody();
    // A challenge served as 200, 202 or 405 passes the status guards, so it is
    // judged here, on the body, before it is stored as the site (#1253).
    yield* applyWafGuard(
      url,
      finalResponse.status,
      finalResponse.headers,
      body,
      servedAt
    );

    const loadTime = Date.now() - finalTiming.fetchStart;
    const downloadTime = loadTime - ttfb;

    const contentType = normalizeContentType(
      finalResponse.headers.get("content-type")
    );
    const sizeBytes = parseContentLength(finalResponse.headers, body);

    const finalUrl = hops.length > 0 ? hops[hops.length - 1]!.url : url;

    let httpsToHttp = false;
    let httpToHttps = false;
    for (let i = 0; i < hops.length - 1; i++) {
      const from = hops[i]!.url;
      const to = hops[i + 1]!.url;
      if (from.startsWith("https://") && to.startsWith("http://")) {
        httpsToHttp = true;
      }
      if (from.startsWith("http://") && to.startsWith("https://")) {
        httpToHttps = true;
      }
    }

    const redirectChain: RedirectChain = {
      sourceUrl: url,
      finalUrl,
      hops,
      chainLength: Math.max(0, hops.length - 1),
      isLoop,
      endsInError,
      httpsToHttp,
      httpToHttps,
    };

    return {
      url,
      finalUrl,
      status: finalResponse.status,
      loadTime,
      ttfb,
      downloadTime,
      headers: extractResponseHeaders(finalResponse.headers),
      securityHeaders: extractSecurityHeaders(finalResponse.headers),
      contentType,
      body,
      sizeBytes,
      redirectChain,
      // Plain-HTTP path — served directly by `fetch`, no cloud render (#512).
      fetcherId: "fetch",
      ...paymentSignalOf(finalResponse.status, finalResponse.headers, body),
    };
  }).pipe(Effect.ensuring(Effect.sync(release)));
}

export function fetchPage(
  url: string,
  options: FetchOptions
): Effect.Effect<FetchResult, CrawlError, never> {
  const emit = (event: TlsEvent): void => {
    try {
      options.onTlsEvent?.(event);
    } catch (hookError) {
      // A broken consumer hook must never break a crawl, but surface it so it's
      // diagnosable instead of vanishing entirely.
      console.error("onTlsEvent hook threw:", hookError);
    }
  };

  // No custom fetcher → standard fetch path directly. Surface TLS failures
  // with context so they aren't silent. wasNeverConnected: a thrown TLS
  // exception means no HTTP status was ever produced.
  if (!options.fetcher) {
    return fetchPageStandard(url, options).pipe(
      Effect.tapError((error) =>
        Effect.sync(() => {
          if (error.type === "tls") {
            emit({
              kind: "error",
              url,
              wasNeverConnected: true,
              message: error.message,
            });
          }
        })
      )
    );
  }

  const fetcherId = options.fetcher.id;
  // Headers passed to the custom fetcher only; the standard-fetch fallback
  // rebuilds its own from options inside fetchPageStandard.
  const headers = mergeHeaderRecords(
    {
      "User-Agent": options.userAgent,
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Upgrade-Insecure-Requests": "1",
    },
    options.headers
  );

  // Impersonation/custom fetcher path. On a TLS/status-0 failure, fall back to a
  // standard fetch (dropping impersonation) so the audit can still detect
  // reachability + redirects instead of silently dropping the page.
  return fetchWithDocumentFetcher(url, headers, options).pipe(
    Effect.catchIf(
      (error) => error.type === "tls",
      (error) =>
        Effect.gen(function* () {
          emit({
            kind: "fallback",
            url,
            fetcherId,
            message: `${error.message}, falling back to standard fetch`,
          });

          // onTlsEvent unset: fetchPageStandard never emits; fallback events go
          // via emit() here. The fallback is a best-effort last resort after
          // impersonation already failed, so cap retries low to avoid adding
          // minutes of backoff to a large audit of a TLS-misconfigured site.
          const fallbackOptions: FetchOptions = {
            ...options,
            fetcher: undefined,
            onTlsEvent: undefined,
          };
          const result = yield* Effect.either(
            withRetry(fetchPageStandard(url, fallbackOptions), {
              ...defaultRetryPolicy,
              maxAttempts: 2,
            })
          );

          if (result._tag === "Left") {
            emit({
              kind: "fallback_failed",
              url,
              fetcherId,
              // never connected only when the fallback also failed on TLS.
              wasNeverConnected: result.left.type === "tls",
              message: result.left.message,
            });
            return yield* Effect.fail(result.left);
          }

          emit({
            kind: "fallback_ok",
            url,
            fetcherId,
            recoveredStatus: result.right.status,
            message: `standard fetch recovered ${url} (status ${result.right.status})`,
          });
          return result.right;
        })
    )
  );
}

/** Crawl-loop fetch seam — defaults to fetchPageWithRetry, injectable for deterministic tests (#315). */
export type CrawlFetcher = (
  url: string,
  options: FetchOptions
) => Effect.Effect<FetchResult, CrawlError, never>;

/**
 * Rate-limit responses tolerated for one URL before it is given up on.
 *
 * Six attempts = five waits. With the 5s base and ×2 growth that is
 * 5+10+20+40+80 = 155s, comfortably inside the 5-minute default cap, so the
 * "at least 5 retries" contract holds without the cumulative cap cutting in.
 */
export const RATE_LIMIT_MAX_ATTEMPTS = 6;

/** First wait when the origin sent no `Retry-After` (#1829: was 500ms). */
export const RATE_LIMIT_BASE_DELAY_MS = 5_000;

/** Fallback cap when no {@link RateLimitControl} is supplied. */
export const RATE_LIMIT_DEFAULT_MAX_BACKOFF_MS = 300_000;

export function fetchPageWithRetry(
  url: string,
  options: FetchOptions
): Effect.Effect<FetchResult, CrawlError, never> {
  // INVARIANT: the custom-fetcher path runs exactly ONE outer attempt. fetchPage
  // already owns the impersonation→standard-fetch fallback and its own retry
  // budget internally, so a retryable (e.g. tls) error returned from it must NOT
  // be re-driven through the whole impersonation+fallback dance again. Do not
  // raise this above 1 for the fetcher path without removing the inner fallback
  // retry first — otherwise retries multiply (outer × inner).
  //
  // Rate limiting is exempt from that invariant and counted separately below:
  // the inner fallback only ever retries TLS failures, so a throttled response
  // cannot multiply through the fallback's OWN retry budget. Capping THROTTLING
  // at one attempt for the cloud fetcher would be the wrong trade anyway — that
  // is the path that crawls the large storefronts which throttle in the first
  // place.
  //
  // KNOWN COST, bounded and accepted: on a host that fails the custom fetcher
  // with TLS *and* rate-limits the standard fallback, each outer rate-limit
  // attempt replays impersonation → fallback, so six attempts cost twelve
  // requests rather than six. They are still spaced by the full backoff
  // schedule (>= 1s, growing from 5s), so this is at most a doubling spread over
  // minutes, not a burst. Collapsing it would mean threading "which layer
  // produced this error" through the fallback, which buys little for a
  // combination that needs a TLS-broken AND throttling origin.
  const maxAttempts = options.attempts ?? (options.fetcher ? 1 : 3);
  const attemptOnce = withRetry(fetchPage(url, options), {
    ...defaultRetryPolicy,
    maxAttempts,
  });

  const control = options.rateLimit;
  const maxBackoffMs = Math.max(
    0,
    control?.maxBackoffMs ?? RATE_LIMIT_DEFAULT_MAX_BACKOFF_MS
  );

  return Effect.gen(function* () {
    // Rate-limit responses seen for THIS url, and what they have cost so far.
    // Both are per-URL; the host-wide equivalents live in the injected control.
    let encountered = 0;
    let cumulativeWaitMs = 0;

    while (true) {
      const outcome = yield* Effect.either(attemptOnce);

      if (outcome._tag === "Right") {
        // Only a 2xx counts toward a host's recovery. `applyStatusGuards` lets
        // most 4xx through as successful fetches, so counting every `Right`
        // meant twenty 404s handed a throttled host its concurrency back —
        // against the registry's own "consecutive 2xx" contract.
        if (outcome.right.status >= 200 && outcome.right.status < 300) {
          control?.onSuccess?.(url);
        }
        return outcome.right;
      }

      const error = outcome.left;
      if (error.type !== "rate_limit") {
        return yield* Effect.fail(error);
      }

      encountered += 1;
      const encounter: RateLimitEncounter = {
        url,
        attempt: encountered,
        retryAfterMs: error.retryAfterMs,
      };

      // Reported BEFORE the attempt cap is checked. The host registry has to see
      // every refusal, including the last one — skipping it left a host that
      // refused six times looking like it had refused five, so its strike count
      // and backoff budget under-counted on the very URLs that proved it was
      // throttling hardest.
      const decision: RateLimitDecision = control?.onRateLimited?.(
        encounter
      ) ?? {
        waitMs: rateLimitBackoffMs({
          attempt: encountered,
          baseDelayMs: RATE_LIMIT_BASE_DELAY_MS,
          maxBackoffMs,
          retryAfterMs: error.retryAfterMs,
        }),
        exhausted: false,
      };

      if (encountered >= RATE_LIMIT_MAX_ATTEMPTS) {
        return yield* Effect.fail(error);
      }

      // The host gave up: stop asking. The caller records the URL as
      // rate-limited rather than fetched, and the crawl moves to other hosts.
      if (decision.exhausted) {
        return yield* Effect.fail(error);
      }

      // Cumulative cap for this URL, independent of the host-wide one.
      const remainingBudget = Math.max(0, maxBackoffMs - cumulativeWaitMs);
      const waitMs = Math.min(Math.max(0, decision.waitMs), remainingBudget);
      if (waitMs <= 0 && decision.waitMs > 0) {
        return yield* Effect.fail(error);
      }

      // Deadline safety (#1829): never start a wait the run cannot afford.
      const remaining = control?.remainingMs?.();
      if (remaining !== undefined && waitMs >= remaining) {
        return yield* Effect.fail(error);
      }

      cumulativeWaitMs += waitMs;
      control?.onBackoff?.({ ...encounter, waitMs });
      // A zero wait retries immediately, and that is correct rather than a spin:
      // the host registry returns 0 only when the backoff window it set has
      // already elapsed. Every wait it computes is floored at
      // MIN_RATE_LIMIT_WAIT_MS, so this cannot become a burst, and the attempt
      // cap bounds it regardless of what an injected control returns.
      if (waitMs > 0) {
        yield* Effect.sleep(Duration.millis(waitMs));
      }
    }
  });
}

export function fetchPageSafe(
  url: string,
  options: FetchOptions
): Effect.Effect<FetchResult | null, never, never> {
  return pipe(
    fetchPageWithRetry(url, options),
    Effect.catchAll(() => Effect.succeed(null))
  );
}
