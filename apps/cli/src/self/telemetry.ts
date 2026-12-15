import type { AuditFailureReasonCode } from "@squirrelscan/core-contracts/failure-reason";

import { TELEMETRY_TIMEOUT_MS } from "@/constants";
import { cliApi } from "@/lib/api-client";
import { DEFAULT_API_URL, getApiUrl } from "@/self/api";

import type { CrashReport } from "./crash-reporter";
import type { UserSettings } from "./types";

import { version } from "../../package.json";
import { getOrCreateInstallId } from "./install-id";
import {
  loadSettingsFromScope,
  loadUserSettings,
  updateSettings,
} from "./settings";

export type TelemetryEvent =
  | "audit"
  | "error"
  | "update"
  | "update_auto"
  | "update_auto_started"
  | "update_auto_skipped"
  | "update_auto_error"
  | "update_check"
  | "update_available"
  | "update_check_error"
  | "update_notified"
  | "update_prompt_accepted"
  | "update_prompt_declined"
  // First-run funnel: which step ran, whether login and the first audit worked.
  | "setup_started"
  | "setup_step"
  | "setup_completed"
  | "setup_audit_accepted"
  | "setup_audit_declined"
  | "login_completed"
  | "first_audit_ok"
  | "first_audit_failed";

interface TelemetryPayload {
  event: TelemetryEvent;
  install_id?: string;
  version: string;
  error_type?: string;
  // Crash events only (repo#705): see CrashReport.
  reference?: string;
  stack?: string;
  command?: string;
  platform?: string;
  source?: string;
  error_message?: string;
}

/** DO_NOT_TRACK (consoledonottrack.com): "1" or "true" turns telemetry off. */
function doNotTrackSet(): boolean {
  const v = process.env.DO_NOT_TRACK?.toLowerCase();
  return v === "1" || v === "true";
}

/**
 * A project's `.squirrel/settings.json` can opt out too. An unreadable project
 * file fails closed (telemetry off): an opt-out we cannot read still counts.
 */
function projectOptOut(): boolean {
  const local = loadSettingsFromScope("local");
  return !local.ok || local.data.telemetry === false;
}

/**
 * The one gate for everything telemetry sends or records: NO_TELEMETRY (any
 * defined value), DO_NOT_TRACK=1/true, `telemetry=false` in the settings the
 * caller holds, and `telemetry=false` in the project scope.
 */
export function isTelemetryDisabled(settings?: UserSettings): boolean {
  return (
    typeof process.env.NO_TELEMETRY !== "undefined" ||
    doNotTrackSet() ||
    settings?.telemetry === false ||
    projectOptOut()
  );
}

// v2: telemetry carries the user ID once signed in.
// v3: a crash also sends its code locations (repo#705).
const TELEMETRY_NOTICE_VERSION = 3;
/** The login session rides along only once the v2 wording has been seen. */
const SESSION_NOTICE_MIN_VERSION = 2;
/** A crash's stack frames ride along only once the v3 wording has been seen. */
const CRASH_STACK_NOTICE_MIN_VERSION = 3;

export function showTelemetryNotice(settings: UserSettings): void {
  if (isTelemetryDisabled(settings)) return;
  if (
    settings.telemetry_notice_shown &&
    (settings.telemetry_notice_version ?? 1) >= TELEMETRY_NOTICE_VERSION
  )
    return;

  const updated = updateSettings({
    telemetry_notice_shown: true,
    telemetry_notice_version: TELEMETRY_NOTICE_VERSION,
  });
  if (!updated.ok) return;

  console.error(
    [
      "squirrelscan collects minimal telemetry: event name, CLI version, a random",
      "install ID, and bounded error categories. If the CLI crashes, it also sends",
      "the crash's code locations (function, file name and line, no paths). Once",
      "you sign in, it also sends your login session so events are tied to your",
      "account (never an API key). It never sends URLs, report contents, or raw",
      "error messages.",
      "Disable it with `squirrel self settings set telemetry false`, `NO_TELEMETRY=1`",
      "or `DO_NOT_TRACK=1`.",
      "",
    ].join("\n")
  );
}

export function trackTelemetryEvent(
  event: TelemetryEvent,
  settings?: UserSettings,
  detail?: { error_type?: string; error_message?: string }
): void {
  void trackTelemetryEventSent(event, settings, detail);
}

/**
 * Same as `trackTelemetryEvent`, but returns the send so a caller that is
 * about to exit can await it. Never rejects; resolves at once when opted out.
 */
function trackTelemetryEventSent(
  event: TelemetryEvent,
  settings?: UserSettings,
  detail?: { error_type?: string; error_message?: string }
): Promise<void> {
  if (isTelemetryDisabled(settings)) return Promise.resolve();

  return sendTelemetryEvent({
    event,
    version,
    ...(detail?.error_type && { error_type: detail.error_type.slice(0, 128) }),
    ...(detail?.error_message && {
      error_message: detail.error_message.slice(0, 256),
    }),
  }).catch(() => {});
}

/**
 * Fixed, short description per bounded update failure code. Never raw output,
 * so no URL, host, path, email or token can ride along. Any code not listed
 * here is reported as UNKNOWN.
 */
const SELF_UPDATE_FAILURES = {
  ATTESTATION_FAILED: "Release attestation check failed",
  SIGNATURE_FAILED: "Release signature check failed",
  SIGNATURE_REQUIRED: "A release signature was required but missing",
  CHECKSUM_MISMATCH: "Downloaded binary checksum did not match",
  DOWNLOAD_FAILED: "Release download failed",
  DOWNLOAD_ABORTED: "Release download was aborted",
  DOWNLOAD_TIMEOUT: "Release download timed out",
  NETWORK_ERROR: "Network request failed",
  UPDATE_IN_PROGRESS: "Another update was already in progress",
  UNMANAGED_INSTALL: "Install is not managed by self update",
  UNSUPPORTED_PLATFORM: "Platform is not supported",
  MANIFEST_NOT_FOUND: "Release manifest was not found",
  NO_MANIFEST: "Update was available but had no manifest",
  INVALID_RELEASE: "Release data was invalid",
  INVALID_JSON: "Release data was not valid JSON",
  INVALID_KEY: "Release key was invalid",
  INVALID_BIN_DIR: "Install directory was invalid",
  INSTALL_FAILED: "Writing the new binary failed",
  SYMLINK_FAILED: "Linking the new binary failed",
  UNKNOWN: "Update failed for an unrecognised reason",
} as const;

export type SelfUpdateFailureCode = keyof typeof SELF_UPDATE_FAILURES;

/**
 * Longest a failed manual update waits for its failure event to leave before
 * the process may exit. Below TELEMETRY_TIMEOUT_MS (3000) on purpose.
 */
export const SELF_UPDATE_TELEMETRY_CAP_MS = Math.min(
  TELEMETRY_TIMEOUT_MS,
  2_000
);

/** Which flow ran the update: the command, or the startup banner prompt. */
export type SelfUpdateSource = "self_update" | "self_update_prompt";

/**
 * Report ONE failed foreground update as an `error` event
 * (`<source>:<CODE>`), sent with the running (pre-update) version. A success
 * sends nothing: recovery is visible as the install's next event carrying the
 * new version. Same opt-out gate as every other event.
 */
export function trackSelfUpdateFailure(
  source: SelfUpdateSource,
  rawCode: string | undefined,
  settings?: UserSettings
): Promise<void> {
  const code: SelfUpdateFailureCode =
    rawCode && Object.hasOwn(SELF_UPDATE_FAILURES, rawCode)
      ? (rawCode as SelfUpdateFailureCode)
      : "UNKNOWN";
  return trackTelemetryEventSent("error", settings, {
    error_type: `${source}:${code}`,
    error_message: SELF_UPDATE_FAILURES[code],
  });
}

// Bounded detail for first-run events: a lowercase slug, never free text, so a
// URL, host, path or email cannot ride along even by mistake.
const DETAIL_PATTERN = /^[a-z0-9_:-]{1,64}$/;

/**
 * Track a first-run funnel event. `detail` is a fixed slug (step:outcome or a
 * failure class); anything that is not one is dropped, not truncated.
 */
export function trackFirstRunEvent(
  event: TelemetryEvent,
  settings?: UserSettings,
  detail?: string
): void {
  trackTelemetryEvent(
    event,
    settings,
    detail && DETAIL_PATTERN.test(detail) ? { error_type: detail } : undefined
  );
}

/**
 * Report the outcome of the install's first audit, once. The marker is written
 * whether or not telemetry is on, so turning it on later never mislabels a
 * later audit as the first. Offline runs are not first audits (they send no
 * telemetry at all), so callers skip them.
 */
let firstAuditReported = false;

export function trackFirstAudit(
  outcome:
    | { ok: true }
    | { ok: false; failureClass: AuditFailureReasonCode | "exception" },
  settings?: UserSettings
): void {
  // The settings snapshot can predate this run's own report, so a process
  // guard keeps a late throw after a reported result from sending twice.
  // Gate first: opting out must not consume the marker.
  if (isTelemetryDisabled(settings)) return;
  if (firstAuditReported || settings?.first_audit_reported_at) return;
  // The snapshot can be missing or stale (another process may have reported):
  // the marker on disk decides.
  const onDisk = loadUserSettings();
  if (onDisk.ok && onDisk.data.telemetry === false) return;
  if (onDisk.ok && onDisk.data.first_audit_reported_at) return;
  firstAuditReported = true;
  // Marker first, send second: "once" beats "at least once". A send that
  // fails (offline, process exit) loses this event rather than repeating it.
  const updated = updateSettings({
    first_audit_reported_at: new Date().toISOString(),
  });
  if (!updated.ok) return;
  if (outcome.ok) trackFirstRunEvent("first_audit_ok", settings);
  else trackFirstRunEvent("first_audit_failed", settings, outcome.failureClass);
}

/** Test hook: forget that this process already reported a first audit. */
export function resetFirstAuditReportedForTests(): void {
  firstAuditReported = false;
}

/**
 * The login session's token (`sqcli_...`), when signed in and unexpired. The
 * API turns it into a user ID server-side. An org API key (env or otherwise)
 * is never sent to telemetry.
 */
function loginSessionToken(): string | null {
  // Only the production API ever receives the session on this always-on path:
  // a SQUIRREL_API_SERVER override (dev, a stray env var) gets anonymous events.
  if (getApiUrl() !== DEFAULT_API_URL) return null;
  const loaded = loadUserSettings();
  if (!loaded.ok || loaded.data.telemetry === false) return null;
  // Only once the user has seen the notice that says the session is sent.
  if (
    (loaded.data.telemetry_notice_version ?? 0) < SESSION_NOTICE_MIN_VERSION
  ) {
    return null;
  }
  const auth = loaded.data.auth;
  if (!auth?.token || !auth.token.startsWith("sqcli_")) return null;
  // Fail closed: an unparseable expiry reads as expired.
  if (auth.expiresAt) {
    const expires = Date.parse(auth.expiresAt);
    if (Number.isNaN(expires) || expires <= Date.now()) return null;
  }
  return auth.token;
}

export function trackError(
  error: Error | string,
  context?: string,
  settings?: UserSettings
): void {
  if (isTelemetryDisabled(settings)) return;

  const errorType =
    context ??
    (error instanceof Error ? error.name || error.constructor.name : "Error");

  void sendTelemetryEvent({
    event: "error",
    version,
    error_type: errorType.slice(0, 128),
  });
}

/**
 * Send one crash event (repo#705) on the error event path. The API forwards it
 * to error tracking server-side, so the binary carries no third-party DSN.
 * Stack frames are included only once this install has seen the notice that
 * says they are sent; before that the crash still reports its class and
 * reference. Resolves once the request settles, so a crashing process can
 * wait for it before exiting.
 */
export async function sendCrashReport(
  report: CrashReport,
  settings?: UserSettings
): Promise<void> {
  if (isTelemetryDisabled(settings)) return;
  const loaded = loadUserSettings();
  const stackDisclosed =
    loaded.ok &&
    (loaded.data.telemetry_notice_version ?? 0) >=
      CRASH_STACK_NOTICE_MIN_VERSION;
  await sendTelemetryEvent({
    event: "error",
    version,
    error_type: report.error_type.slice(0, 128),
    reference: report.reference,
    ...(stackDisclosed && report.stack && { stack: report.stack }),
    ...(report.command && { command: report.command }),
    platform: report.platform,
    source: report.source,
  });
}

async function sendTelemetryEvent(payload: TelemetryPayload): Promise<void> {
  // Re-check immediately before touching settings so a late-set kill switch
  // still prevents install-ID reads or creation.
  if (isTelemetryDisabled()) return;

  // The caller may not have had settings (unreadable at start): honour the
  // user-scope opt-out from disk too before touching anything.
  const loaded = loadUserSettings();
  // An unreadable file may hold the opt-out: fail closed, like the project scope.
  if (!loaded.ok || loaded.data.telemetry === false) return;

  const installId = getOrCreateInstallId();
  if (installId) payload.install_id = installId;

  // Signed in, the login session token attributes the event to the user (the
  // API resolves it to a user ID). Org API keys are never sent here.
  await cliApi.send("/v1/traces", {
    method: "POST",
    token: loginSessionToken(),
    timeoutMs: TELEMETRY_TIMEOUT_MS,
    body: payload,
  });
}
