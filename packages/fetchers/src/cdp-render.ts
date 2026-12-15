// Local-browser render fetcher over the Chrome DevTools Protocol (#2306).
//
// `--render-cdp <url>` points the audit at a Chrome the user already runs (agent-browser, Playwright,
// browserless, a CI image). Each HTML page the CRAWLER chose to fetch is opened in a new tab of an
// isolated browser context (no saved cookies or storage), and the rendered DOM comes back
// with the main document's status, headers and redirect chain. Nothing goes to the squirrelscan cloud.
//
// The crawler decides which URLs are fetched (robots.txt, page limits, scope) and calls the fetcher
// only for those, so the browser never opens a page the crawler would skip. A page the browser cannot
// render (error, timeout, non-HTML, bot wall) is served by the plain-HTTP fallback, and an endpoint
// that cannot be reached turns the whole run to plain HTTP for good, with the reason reported.
//
// No dependency: the protocol is JSON over the runtime's own WebSocket.

import type { RedirectChain } from "@squirrelscan/core-contracts";

import { egressRefuses } from "@squirrelscan/utils/public-egress";

import type { DocumentFetcher, FetchRequest, FetchResponse } from "./index";

/** The id the report, the crawler and the controller recognise this fetcher by. */
export const CDP_RENDER_FETCHER_ID = "cdp-render";

/** Largest WebSocket message taken from the browser, and largest rendered DOM (the plain fetcher's 10 MB cap). */
const MAX_RENDERED_HTML_BYTES = 10 * 1024 * 1024;
const MAX_CDP_MESSAGE_BYTES = 24 * 1024 * 1024;
const COMMAND_TIMEOUT_MS = 15_000;
const CLEANUP_TIMEOUT_MS = 2_000;

/** Every fallback reason this fetcher gives starts with this, so a report line can name the renderer. */
export const CDP_REASON_PREFIX = "Chrome";

const DEFAULT_RENDER_TIMEOUT_MS = 30_000;
const DEFAULT_CONNECT_TIMEOUT_MS = 5_000;
/** Quiet time after the load event with no request in flight, so client code can build the page. */
const DEFAULT_SETTLE_MS = 400;
/** The most the page may keep requesting after load before we take the DOM as it is. */
const MAX_SETTLE_WAIT_MS = 5_000;
/** A bot wall or error status the plain request may answer differently. */
const BLOCK_STATUSES: ReadonlySet<number> = new Set([401, 403, 429, 503]);

export interface CdpRenderFetcherOptions {
  /** `ws://host:port/devtools/browser/<id>` or `http://host:port` (resolved through `/json/version`). */
  endpoint: string;
  /** Plain-HTTP fetcher: serves pages the browser cannot, and every page once the endpoint is lost. */
  fallback: DocumentFetcher;
  /** Called once when the whole run moves to plain HTTP, with the reason for the report. */
  onFallback?: (reason: string) => void;
  /** Called for a page the browser did not render and the plain fetch served. */
  onPageFallback?: (url: string, reason: string) => void;
  /**
   * Allow a non-loopback endpoint. Off by default: a remote browser sees every page the audit
   * opens, and the DevTools port gives full control of that browser.
   */
  allowRemote?: boolean;
  connectTimeoutMs?: number;
  settleMs?: number;
}

/** Hosts a DevTools endpoint may name without the user allowing a remote browser. */
export function isLoopbackCdpHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return (
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h === "::1" ||
    /^127(?:\.\d{1,3}){3}$/.test(h)
  );
}

interface CdpMessage {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { message?: string };
  sessionId?: string;
}

type Listener = (params: Record<string, unknown>, sessionId?: string) => void;

/** A browser-level CDP connection: request/response by id, events by method. */
class CdpConnection {
  private nextId = 1;
  private readonly pending = new Map<
    number,
    {
      resolve: (v: Record<string, unknown>) => void;
      reject: (e: Error) => void;
    }
  >();
  private readonly listeners = new Map<string, Set<Listener>>();
  private closed = false;
  private readonly closeHandlers = new Set<() => void>();

  private constructor(private readonly socket: WebSocket) {
    socket.addEventListener("message", (event) => {
      // A browser (or whatever answers on the port) can send any size: drop the connection past the cap.
      const data: unknown = event.data;
      const size =
        typeof data === "string"
          ? data.length
          : data instanceof ArrayBuffer
            ? data.byteLength
            : Number.POSITIVE_INFINITY;
      if (size > MAX_CDP_MESSAGE_BYTES) {
        this.fail("browser message over the size limit");
        return;
      }
      let msg: CdpMessage;
      try {
        const parsed: unknown = JSON.parse(String(data));
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
          return;
        msg = parsed as CdpMessage;
      } catch {
        return;
      }
      if (msg.id !== undefined && typeof msg.id !== "number") return;
      if (
        msg.result !== undefined &&
        (typeof msg.result !== "object" || msg.result === null)
      )
        msg.result = {};
      if (msg.id !== undefined) {
        const waiter = this.pending.get(msg.id);
        if (!waiter) return;
        this.pending.delete(msg.id);
        if (msg.error)
          waiter.reject(new Error(msg.error.message ?? "CDP error"));
        else waiter.resolve(msg.result ?? {});
      } else if (msg.method) {
        for (const l of this.listeners.get(msg.method) ?? [])
          l(msg.params ?? {}, msg.sessionId);
      }
    });
    const onClose = () => {
      if (this.closed) return;
      this.closed = true;
      for (const waiter of this.pending.values())
        waiter.reject(new Error("browser connection closed"));
      this.pending.clear();
      for (const h of this.closeHandlers) h();
    };
    socket.addEventListener("close", onClose);
    socket.addEventListener("error", onClose);
    this.onSocketClosed = onClose;
  }

  private readonly onSocketClosed: () => void;

  /** Marks the connection dead (rejecting every waiter) and closes the socket. */
  private fail(_why: string): void {
    this.onSocketClosed();
    try {
      this.socket.close();
    } catch {
      // already closed
    }
  }

  static connect(url: string, timeoutMs: number): Promise<CdpConnection> {
    return new Promise((resolve, reject) => {
      let socket: WebSocket;
      try {
        socket = new WebSocket(url);
      } catch {
        // The runtime's message can echo the URL, userinfo included: keep it out of the reason.
        reject(new Error("could not open a WebSocket to the endpoint"));
        return;
      }
      const timer = setTimeout(() => {
        socket.close();
        reject(new Error(`timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      socket.addEventListener("open", () => {
        clearTimeout(timer);
        resolve(new CdpConnection(socket));
      });
      socket.addEventListener("error", () => {
        clearTimeout(timer);
        reject(new Error("connection refused"));
      });
    });
  }

  get isOpen(): boolean {
    return !this.closed;
  }

  onClose(handler: () => void): void {
    this.closeHandlers.add(handler);
  }

  /** Every command has a deadline (and honours `signal`): a browser that stops answering cannot hang a caller. */
  send(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
    opts: { timeoutMs?: number; signal?: AbortSignal } = {}
  ): Promise<Record<string, unknown>> {
    if (this.closed)
      return Promise.reject(new Error("browser connection closed"));
    if (opts.signal?.aborted) return Promise.reject(abortError());
    const id = this.nextId++;
    const timeoutMs = opts.timeoutMs ?? COMMAND_TIMEOUT_MS;
    return new Promise((resolve, reject) => {
      const finish = () => {
        clearTimeout(timer);
        opts.signal?.removeEventListener("abort", onAbort);
      };
      const timer = setTimeout(() => {
        this.pending.delete(id);
        finish();
        reject(new Error(`${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      const onAbort = () => {
        this.pending.delete(id);
        finish();
        reject(abortError());
      };
      opts.signal?.addEventListener("abort", onAbort, { once: true });
      this.pending.set(id, {
        resolve: (v) => {
          finish();
          resolve(v);
        },
        reject: (e) => {
          finish();
          reject(e);
        },
      });
      this.socket.send(
        JSON.stringify({
          id,
          method,
          params,
          ...(sessionId ? { sessionId } : {}),
        })
      );
    });
  }

  on(method: string, listener: Listener): () => void {
    let set = this.listeners.get(method);
    if (!set) {
      set = new Set();
      this.listeners.set(method, set);
    }
    set.add(listener);
    return () => set.delete(listener);
  }

  close(): void {
    this.socket.close();
  }
}

/**
 * The browser-level WebSocket URL for an endpoint. A `ws(s)://` URL is used as given; an
 * `http(s)://host:port` one is asked for its `webSocketDebuggerUrl` at `/json/version`.
 */
export async function resolveCdpWebSocketUrl(
  endpoint: string,
  timeoutMs = DEFAULT_CONNECT_TIMEOUT_MS,
  allowRemote = false
): Promise<string> {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    // The raw endpoint may carry user:pass; the message lands in the report and the log.
    throw new Error("the endpoint is not a URL");
  }
  if (!allowRemote && !isLoopbackCdpHost(url.hostname))
    throw new Error(
      "the endpoint is not a loopback address (pass --render-cdp-allow-remote to use a remote browser)"
    );
  if (url.protocol === "ws:" || url.protocol === "wss:") return endpoint;
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new Error("expected a ws:// or http:// endpoint");
  const versionUrl = new URL("/json/version", url);
  const res = await fetch(versionUrl, {
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    // `new URL(path, base)` keeps the base's userinfo: strip it so a password in the endpoint
    // never reaches report.render.fallbackReason or the log.
    const shown = new URL(versionUrl);
    shown.username = "";
    shown.password = "";
    throw new Error(`${shown.href} answered ${res.status}`);
  }
  const info = (await res.json()) as { webSocketDebuggerUrl?: unknown };
  if (typeof info.webSocketDebuggerUrl !== "string")
    throw new Error("no webSocketDebuggerUrl in /json/version");
  // The browser reports the address it sees itself on (often 127.0.0.1 or a container name):
  // keep the host the user gave us, which is the one that reached it.
  const ws = new URL(info.webSocketDebuggerUrl);
  ws.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  ws.host = url.host;
  return ws.href;
}

function lowerHeaders(raw: unknown): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  if (raw && typeof raw === "object") {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>))
      out[k.toLowerCase()] = String(v);
  }
  return out;
}

class RenderBlocked extends Error {}
class NotHtml extends Error {}

function abortError(): Error {
  const e = new Error("The operation was aborted");
  e.name = "AbortError";
  return e;
}

export interface CdpRenderFetcher extends DocumentFetcher {
  /** Drops the browser connection (the tabs are already closed); safe to call when never connected. */
  close(): Promise<void>;
}

export function createCdpRenderFetcher(
  opts: CdpRenderFetcherOptions
): CdpRenderFetcher {
  const settleMs = opts.settleMs ?? DEFAULT_SETTLE_MS;
  let connection: Promise<CdpConnection> | undefined;
  // An isolated browser context: the audit never sees the browser's saved cookies or storage, so
  // nothing the user did not configure reaches the audited site, and nothing it sets persists.
  let contextId: string | undefined;
  let fallbackActive = false;

  function activateFallback(reason: string): void {
    if (fallbackActive) return;
    fallbackActive = true;
    opts.onFallback?.(reason);
  }

  function ensureConnection(): Promise<CdpConnection> {
    connection ??= (async () => {
      const wsUrl = await resolveCdpWebSocketUrl(
        opts.endpoint,
        opts.connectTimeoutMs,
        opts.allowRemote
      );
      const conn = await CdpConnection.connect(
        wsUrl,
        opts.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS
      );
      try {
        const ctx = await conn.send(
          "Target.createBrowserContext",
          {
            disposeOnDetach: true,
          },
          undefined,
          { timeoutMs: opts.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS }
        );
        // Fail closed: without an isolated context a page would open in the browser's own profile.
        if (
          typeof ctx.browserContextId !== "string" ||
          ctx.browserContextId === ""
        )
          throw new Error("the browser did not create an isolated context");
        contextId = ctx.browserContextId;
      } catch (err) {
        conn.close();
        throw err;
      }
      conn.onClose(() => {
        activateFallback(`${CDP_REASON_PREFIX} connection lost`);
      });
      return conn;
    })();
    return connection;
  }

  async function renderPage(
    conn: CdpConnection,
    req: FetchRequest
  ): Promise<FetchResponse> {
    const timeoutMs = req.timeoutMs ?? DEFAULT_RENDER_TIMEOUT_MS;
    const startedAt = Date.now();
    if (!contextId) throw new Error("no isolated browser context");
    const sig = req.signal;
    const cmdOpts = {
      timeoutMs: Math.min(timeoutMs, COMMAND_TIMEOUT_MS),
      signal: sig,
    };
    const created = await conn.send(
      "Target.createTarget",
      { url: "about:blank", browserContextId: contextId },
      undefined,
      cmdOpts
    );
    const targetId = created.targetId;
    if (typeof targetId !== "string" || targetId === "")
      throw new Error("the browser did not open a tab");
    let sessionId: string | undefined;
    const offs: Array<() => void> = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    try {
      const attached = await conn.send(
        "Target.attachToTarget",
        { targetId, flatten: true },
        undefined,
        cmdOpts
      );
      if (typeof attached.sessionId !== "string")
        throw new Error("the browser did not attach to the tab");
      sessionId = attached.sessionId;
      const sid = sessionId;
      const forSession =
        (fn: Listener): Listener =>
        (params, s) => {
          if (s === sid) fn(params, s);
        };
      const listen = (method: string, fn: Listener) =>
        offs.push(conn.on(method, forSession(fn)));

      // Main-frame document requests; a redirect reuses the request id.
      const hops: RedirectChain["hops"] = [];
      let mainRequestId: string | undefined;
      let mainStatus = 0;
      let mainHeaders: Record<string, string> = {};
      let mainMime = "";
      let responseAt = startedAt;
      let loaded = false;
      const inflight = new Set<string>();
      let mainUrl = "";
      let lastActivity = Date.now();
      let failed: Error | undefined;

      listen("Network.requestWillBeSent", (p) => {
        const requestId = String(p.requestId);
        inflight.add(requestId);
        lastActivity = Date.now();
        if (p.type === "Document" && p.frameId === targetId) {
          const redirect = p.redirectResponse as
            | { url?: string; status?: number }
            | undefined;
          if (mainRequestId === requestId && redirect) {
            hops.push({
              url: String(redirect.url ?? ""),
              statusCode: Number(redirect.status ?? 0),
              type: "http",
            });
          } else if (mainRequestId !== requestId) {
            mainRequestId = requestId;
          }
        }
      });
      listen("Network.responseReceived", (p) => {
        lastActivity = Date.now();
        if (p.requestId === mainRequestId && p.type === "Document") {
          const r = p.response as {
            status?: number;
            headers?: unknown;
            mimeType?: string;
          };
          mainStatus = Number(r.status ?? 0);
          mainHeaders = lowerHeaders(r.headers);
          mainMime = String(r.mimeType ?? "");
          mainUrl = String((p.response as { url?: string }).url ?? "");
          responseAt = Date.now();
        }
      });
      const done = (p: Record<string, unknown>) => {
        inflight.delete(String(p.requestId));
        lastActivity = Date.now();
      };
      listen("Network.loadingFinished", done);
      listen("Network.loadingFailed", (p) => {
        done(p);
        if (p.requestId === mainRequestId && !mainStatus)
          failed = new Error(String(p.errorText ?? "navigation failed"));
      });
      listen("Page.loadEventFired", () => {
        loaded = true;
        lastActivity = Date.now();
      });
      // Vet each redirect hop of a document request like the plain fetcher does (#2830): a hop to a
      // link-local or metadata address off the site is never requested.
      listen("Fetch.requestPaused", (p) => {
        void (async () => {
          const requestId = String(p.requestId);
          try {
            const url = String((p.request as { url?: string }).url ?? "");
            const isHop = p.redirectedRequestId !== undefined;
            if (isHop && req.egress && (await egressRefuses(url, req.egress))) {
              await conn.send(
                "Fetch.failRequest",
                { requestId, errorReason: "BlockedByClient" },
                sid
              );
              return;
            }
            await conn.send("Fetch.continueRequest", { requestId }, sid);
          } catch {
            // A closed target or connection: the render rejects through its own timers.
          }
        })();
      });

      await Promise.all([
        conn.send("Page.enable", {}, sid, cmdOpts),
        conn.send("Network.enable", {}, sid, cmdOpts),
        conn.send(
          "Fetch.enable",
          { patterns: [{ resourceType: "Document", requestStage: "Request" }] },
          sid,
          cmdOpts
        ),
      ]);
      if (req.headers?.["User-Agent"])
        await conn.send(
          "Network.setUserAgentOverride",
          { userAgent: req.headers["User-Agent"] },
          sid,
          cmdOpts
        );

      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`render timed out after ${timeoutMs}ms`)),
          timeoutMs
        );
        if (req.signal) {
          onAbort = () => reject(abortError());
          if (req.signal.aborted) onAbort();
          else req.signal.addEventListener("abort", onAbort, { once: true });
        }
      });
      deadline.catch(() => {});

      const work = (async () => {
        await conn.send("Page.navigate", { url: req.url }, sid, cmdOpts);
        // Load event, then a quiet moment (no request in flight) so client code has built the page.
        const loadWaitStart = Date.now();
        for (;;) {
          if (failed) throw failed;
          if (loaded) break;
          if (Date.now() - loadWaitStart > timeoutMs) break;
          await new Promise((r) => setTimeout(r, 25));
        }
        const settleStart = Date.now();
        while (
          Date.now() - settleStart < MAX_SETTLE_WAIT_MS &&
          (inflight.size > 0 || Date.now() - lastActivity < settleMs)
        ) {
          await new Promise((r) => setTimeout(r, 25));
        }
        if (failed) throw failed;
        if (!mainStatus) throw new Error("no document response observed");
        if (BLOCK_STATUSES.has(mainStatus)) throw new RenderBlocked("blocked");
        if (!/html/i.test(mainMime)) throw new NotHtml("not html");
        // An isolated world: the page's own scripts (which may replace JSON.stringify or the DOM
        // accessors) cannot forge what we read back.
        const world = await conn.send(
          "Page.createIsolatedWorld",
          { frameId: targetId, worldName: "squirrelscan" },
          sid,
          cmdOpts
        );
        if (typeof world.executionContextId !== "number")
          throw new Error("could not read the rendered page");
        const evaluated = await conn.send(
          "Runtime.evaluate",
          {
            expression:
              "JSON.stringify({href:location.href,html:'<!DOCTYPE html>'+document.documentElement.outerHTML})",
            returnByValue: true,
            contextId: world.executionContextId,
          },
          sid,
          cmdOpts
        );
        const value = (evaluated.result as { value?: unknown } | undefined)
          ?.value;
        if (
          evaluated.exceptionDetails !== undefined ||
          typeof value !== "string"
        )
          throw new Error("could not read the rendered page");
        if (value.length > MAX_CDP_MESSAGE_BYTES)
          throw new Error("rendered page over the size limit");
        const parsed = JSON.parse(value) as { href?: unknown; html?: unknown };
        if (typeof parsed.href !== "string" || typeof parsed.html !== "string")
          throw new Error("could not read the rendered page");
        let hrefProtocol = "";
        try {
          hrefProtocol = new URL(parsed.href).protocol;
        } catch {
          // falls through to the refusal
        }
        if (hrefProtocol !== "http:" && hrefProtocol !== "https:")
          throw new Error("rendered page has a non-http URL");
        if (Buffer.byteLength(parsed.html) > MAX_RENDERED_HTML_BYTES)
          throw new Error("rendered page over the size limit");
        return { href: parsed.href, html: parsed.html };
      })();

      const { href, html } = await Promise.race([work, deadline]);
      const finishedAt = Date.now();
      // The last hop is the landing page with its own status; a document that rewrote its URL
      // (history.pushState, a client redirect) lands on `href`.
      const landing = {
        url: mainUrl || req.url,
        statusCode: mainStatus,
        type: "http" as const,
      };
      const allHops: RedirectChain["hops"] = [...hops, landing];
      let httpsToHttp = false;
      let httpToHttps = false;
      for (let i = 0; i < allHops.length - 1; i++) {
        const from = allHops[i]?.url ?? "";
        const to = allHops[i + 1]?.url ?? "";
        if (from.startsWith("https://") && to.startsWith("http://"))
          httpsToHttp = true;
        if (from.startsWith("http://") && to.startsWith("https://"))
          httpToHttps = true;
      }
      return {
        url: req.url,
        finalUrl: href,
        status: mainStatus,
        headers: mainHeaders,
        body: html,
        timing: { startedAt, responseAt, finishedAt },
        redirectChain: {
          sourceUrl: req.url,
          finalUrl: href,
          hops: allHops,
          chainLength: Math.max(0, allHops.length - 1),
          isLoop: false,
          endsInError: mainStatus >= 400,
          httpsToHttp,
          httpToHttps,
        },
        fetcherMethod: CDP_RENDER_FETCHER_ID,
      };
    } finally {
      if (timer) clearTimeout(timer);
      if (onAbort) req.signal?.removeEventListener("abort", onAbort);
      for (const off of offs) off();
      // Bounded: a browser that stopped answering must not hold the page open.
      await conn
        .send("Target.closeTarget", { targetId }, undefined, {
          timeoutMs: CLEANUP_TIMEOUT_MS,
        })
        .catch(() => {});
    }
  }

  return {
    id: CDP_RENDER_FETCHER_ID,
    capabilities: { jsRendering: true, cookies: true, screenshot: false },
    async close() {
      const pending = connection;
      connection = undefined;
      fallbackActive = true;
      const ctxId = contextId;
      contextId = undefined;
      // A connection attempt that never settles must not hold the audit's teardown.
      const conn = pending
        ? await Promise.race([
            pending.catch(() => undefined),
            new Promise<undefined>((r) =>
              setTimeout(r, CLEANUP_TIMEOUT_MS, undefined)
            ),
          ])
        : undefined;
      if (conn && ctxId)
        await conn
          .send(
            "Target.disposeBrowserContext",
            { browserContextId: ctxId },
            undefined,
            { timeoutMs: CLEANUP_TIMEOUT_MS }
          )
          .catch(() => {});
      conn?.close();
    },
    async fetch(req: FetchRequest): Promise<FetchResponse> {
      const plain = (reason?: string) =>
        opts.fallback
          .fetch(req)
          .then((r) => (reason ? { ...r, fallbackReason: reason } : r));
      // The browser cannot do these: a HEAD or other method, or a page the caller wants unfollowed.
      if (
        fallbackActive ||
        (req.method && req.method.toUpperCase() !== "GET") ||
        req.followRedirects === false
      )
        return plain();
      if (req.signal?.aborted) throw abortError();

      let conn: CdpConnection;
      try {
        conn = await ensureConnection();
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error);
        activateFallback(`${CDP_REASON_PREFIX} endpoint unreachable (${why})`);
        return plain("render-unavailable");
      }
      if (!conn.isOpen) return plain("render-unavailable");

      try {
        return await renderPage(conn, req);
      } catch (error) {
        if (req.signal?.aborted) throw error;
        if (error instanceof RenderBlocked) {
          opts.onPageFallback?.(req.url, "blocked by site");
          return plain("render-block");
        }
        const why =
          error instanceof NotHtml
            ? "not an HTML document"
            : error instanceof Error
              ? error.message
              : String(error);
        opts.onPageFallback?.(req.url, why);
        return plain("render-failed");
      }
    },
  };
}
