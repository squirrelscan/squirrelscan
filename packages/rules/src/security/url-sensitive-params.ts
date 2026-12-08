// security/url-sensitive-params - sensitive data in URL query parameters
//
// Query strings are copied into server and proxy logs, browser history, analytics and the Referer
// header, so a token or an email address in a URL spreads far past the visitor. The rule reads the
// page's own URL, its a[href] links, form[action], the canonical and the og:url. A parameter is
// flagged by its NAME (token, api_key, password...) or by the SHAPE of its value: the leaked-secrets
// detectors, through redactSecretsInUrl, decide what looks like a secret. Values are never printed.

import type { CheckItem } from "@squirrelscan/core-contracts";

import type { CheckResult, Rule, RuleContext, RuleResult } from "../types";

import { redactSecretsInUrl, scanContentBounded } from "./leaked-secrets";

const CHECK = "url-sensitive-params";
const PERSONAL_CHECK = "url-personal-params";
/** Items kept per check: a site that links a token on every page must not grow the report. */
const MAX_ITEMS = 25;
/** Query strings longer than this are not parsed: they are attacker-sized input. */
const MAX_URL_LENGTH = 8192;
const MAX_PARAMS_PER_URL = 100;
/**
 * Query-bearing URLs examined per page. The scan is synchronous and the rule time budget cannot interrupt it, so a
 * page with hundreds of thousands of links must not block the event loop for seconds.
 */
export const MAX_QUERY_URLS_PER_PAGE = 500;
const MAX_NAME_LENGTH = 100;

/**
 * Strong credential names, compared without case, `_`, `-` or `.`: the name says the value is a secret, so any
 * non-placeholder value of 4+ characters is flagged (`password=hunter2`).
 */
const STRONG_NAMES: ReadonlySet<string> = new Set([
  "accesstoken",
  "authtoken",
  "idtoken",
  "refreshtoken",
  "sessiontoken",
  "bearer",
  "apikey",
  "xapikey",
  "secret",
  "clientsecret",
  "secretkey",
  "privatekey",
  "accesskey",
  "authkey",
  "password",
  "passwd",
  "pwd",
  "jwt",
  "authorization",
  "xamzsecuritytoken",
  "signature",
]);

/**
 * Ambiguous names: they are also ordinary words or counters (`pass=season`, `auth=sso`, `session_id=42`), so
 * the value must look like a secret: a known shape, or length plus entropy.
 */
const AMBIGUOUS_NAMES: ReadonlySet<string> = new Set([
  "token",
  "pass",
  "auth",
  "session",
  "sessionid",
  "sessid",
  "sid",
  "phpsessid",
  "jsessionid",
  "aspsessionid",
  "key",
  "code",
]);

/** A name ending in one of these is a strong credential name too (`stripe_secret`, `user_password`). */
const STRONG_SUFFIXES = ["secret", "password", "apikey"];
/** `user_token` and the like: a token by name, but still needs a secret-looking value. */
const AMBIGUOUS_SUFFIXES = ["token"];
/** Tokens that are not credentials: pagination cursors, CSRF and captcha tokens, unsubscribe ids. */
const BENIGN_NAME_PARTS = [
  "page",
  "cursor",
  "next",
  "continuation",
  "csrf",
  "xsrf",
  "captcha",
  "nonce",
  "tokenizer",
  "unsubscribe",
];

const PERSONAL_NAMES: ReadonlySet<string> = new Set([
  "email",
  "emailaddress",
  "useremail",
  "phone",
  "phonenumber",
  "mobile",
  "ssn",
  "dob",
  "birthdate",
  "creditcard",
  "cardnumber",
  "cvv",
]);

const EMAIL_VALUE_RE = /^[^\s@/]{1,64}@[^\s@/]{1,255}\.[a-z]{2,24}$/i;
const FLAG_VALUES: ReadonlySet<string> = new Set([
  "true",
  "false",
  "yes",
  "no",
  "0",
  "1",
  "null",
  "undefined",
]);

export type ParamKind = "credential" | "personal";
export type ParamReason = "name" | "value";

export interface SensitiveParam {
  name: string;
  kind: ParamKind;
  reason: ParamReason;
}

function normalizeName(name: string): string {
  return name.toLowerCase().replace(/[_\-.\s]/g, "");
}

type NameTier = "strong" | "ambiguous" | null;

function credentialTier(name: string): NameTier {
  const n = normalizeName(name);
  if (STRONG_NAMES.has(n)) return "strong";
  if (AMBIGUOUS_NAMES.has(n)) return "ambiguous";
  if (BENIGN_NAME_PARTS.some((part) => n.includes(part))) return null;
  if (STRONG_SUFFIXES.some((suffix) => n.endsWith(suffix))) return "strong";
  if (AMBIGUOUS_SUFFIXES.some((suffix) => n.endsWith(suffix)))
    return "ambiguous";
  return null;
}

function isCredentialName(name: string): boolean {
  return credentialTier(name) !== null;
}

/** A template placeholder or a flag is not a value somebody could have leaked. */
function isInertValue(value: string): boolean {
  const v = value.trim();
  if (v === "" || FLAG_VALUES.has(v.toLowerCase())) return true;
  return /^(?:[{<[$%:*]|\$\{)/.test(v) || /^\*+$/.test(v);
}

const PLACEHOLDER_WORDS: ReadonlySet<string> = new Set([
  "demo",
  "test",
  "example",
  "sample",
  "placeholder",
  "changeme",
  "dummy",
  "fake",
  "none",
  "null",
  "undefined",
  "true",
  "false",
]);

/** A documentation or demo value (`demo`, `YOUR_API_KEY`, `xxxxxxxx`, `<token>`, `{{token}}`, `%s`) is not a leaked secret. */
function isPlaceholderValue(value: string): boolean {
  const v = value.trim();
  if (PLACEHOLDER_WORDS.has(v.toLowerCase())) return true;
  if (/^YOUR_[A-Z0-9_]{1,64}$/.test(v)) return true;
  if (
    /^[A-Z][A-Z0-9]{0,31}(?:_[A-Z0-9]{1,32}){0,8}_(?:KEY|TOKEN|SECRET)$/.test(v)
  )
    return true;
  if (/^(.)\1{3,}$/su.test(v)) return true;
  return /^(?:<[^>]{0,256}>|\{[^}]{0,256}\}|\$\{[^}]{0,256}\}|%s)$/.test(v);
}

/** Names whose value is an identifier built to sit in a URL: an OAuth client id is shown to every visitor. */
const PUBLIC_NAMES: ReadonlySet<string> = new Set([
  "clientid",
  "xamzcredential",
  "awsaccesskeyid",
]);
/** A lone AWS access key id (optionally with its credential scope) is an identifier, not the secret half. */
const AWS_KEY_ID_RE = /^(?:AKIA|ASIA)[A-Z2-7]{16}(?:\/[\w\-/]{0,100})?$/;

function isPublicByDesign(name: string, value: string): boolean {
  if (PUBLIC_NAMES.has(normalizeName(name)) || AWS_KEY_ID_RE.test(value))
    return true;
  const { secrets } = scanContentBounded(
    `${JSON.stringify(name)}:${JSON.stringify(value)}`,
    "external-script"
  );
  return secrets.length > 0 && secrets.every((s) => s.publicByDesign);
}

/** Does a value alone look like a secret, by the leaked-secrets matchers? Public-by-design keys do not count. */
function valueLooksSecret(name: string, value: string): boolean {
  if (value.length < 8) return false;
  try {
    const probe = new URL("https://example.com/");
    probe.searchParams.set(name, value);
    const href = probe.href;
    if (redactSecretsInUrl(href) === href) return false;
    return !isPublicByDesign(name, value);
  } catch {
    return false;
  }
}

function shannonEntropy(v: string): number {
  const counts = new Map<string, number>();
  for (const ch of v) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let h = 0;
  for (const c of counts.values()) {
    const p = c / v.length;
    h -= p * Math.log2(p);
  }
  return h;
}

/**
 * Does a credential-named parameter carry a credential? A strong name needs only a real value (4+ characters, not
 * public by design). An ambiguous name also needs a secret shape, or length, letters, digits and entropy. There is
 * no length cap: the URL is already capped at MAX_URL_LENGTH, and an STS session token is over a thousand characters.
 */
function credentialValueOk(
  tier: "strong" | "ambiguous",
  name: string,
  value: string,
  looksSecret: () => boolean
): boolean {
  const v = value.trim();
  if (v.length < 4) return false;
  if (tier === "strong")
    return !isPlaceholderValue(v) && !isPublicByDesign(name, v);
  if (PUBLIC_NAMES.has(normalizeName(name)) || AWS_KEY_ID_RE.test(v))
    return false;
  if (looksSecret()) return true;
  if (v.length < 16 || /\s/.test(v)) return false;
  return (
    /\d/.test(v) &&
    /[A-Za-z]/.test(v) &&
    shannonEntropy(v) >= 3 &&
    !isPublicByDesign(name, v)
  );
}

/** The sensitive parameters of one URL. Ordinary ones (page, utm_*, id, q, sort) are never returned. */
export function sensitiveParamsOf(url: string): SensitiveParam[] {
  if (url.length > MAX_URL_LENGTH) return [];
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return [];
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return [];
  const out: SensitiveParam[] = [];
  const seen = new Set<string>();
  let count = 0;
  for (const [name, value] of parsed.searchParams) {
    if (++count > MAX_PARAMS_PER_URL) break;
    if (seen.has(name) || isInertValue(value) || isPlaceholderValue(value))
      continue;
    let found: SensitiveParam | null = null;
    // One leaked-secrets scan per parameter, shared by the name and value branches.
    let secretShape: boolean | undefined;
    const looksSecret = (): boolean =>
      (secretShape ??= valueLooksSecret(name, value));
    const tier = credentialTier(name);
    if (tier && credentialValueOk(tier, name, value, looksSecret))
      found = { name, kind: "credential", reason: "name" };
    else if (PERSONAL_NAMES.has(normalizeName(name)))
      found = { name, kind: "personal", reason: "name" };
    else if (looksSecret())
      found = { name, kind: "credential", reason: "value" };
    else if (EMAIL_VALUE_RE.test(value))
      found = { name, kind: "personal", reason: "value" };
    if (found) {
      seen.add(name);
      out.push(found);
    }
  }
  return out;
}

/**
 * The URL as a finding shows it: origin and path, no credentials, query or fragment. A secret in the path
 * (`/reset/<jwt>`) is masked by the leaked-secrets matchers before the string is cut.
 */
function bareUrl(url: string): string {
  try {
    const u = new URL(url);
    return redactSecretsInUrl(`${u.origin}${maskPath(u.pathname)}`).slice(
      0,
      200
    );
  } catch {
    return "(unparsable URL)";
  }
}

const OPAQUE_SEGMENT_RE = /^[A-Za-z0-9_-]{24,256}$/;
const EMAIL_SEGMENT_RE = /^[^\s@/]{1,64}@[^\s@/]{1,255}$/;

/**
 * Masks what a path can carry that the leaked-secrets matchers miss: `;name=value` matrix parameters with a
 * credential or personal name, long opaque segments (session ids, reset tokens), and email addresses.
 */
function maskPath(pathname: string): string {
  return pathname
    .split("/")
    .map((raw) => {
      let seg = raw;
      try {
        seg = decodeURIComponent(raw);
      } catch {
        // keep the raw segment
      }
      if (EMAIL_SEGMENT_RE.test(seg)) return "[redacted]";
      const parts = seg.split(";");
      const masked = parts.map((part, i) => {
        if (i === 0)
          return OPAQUE_SEGMENT_RE.test(part) && /\d/.test(part)
            ? "[redacted]"
            : part;
        const eq = part.indexOf("=");
        if (eq < 0) return part;
        const name = part.slice(0, eq);
        return isCredentialName(name) || PERSONAL_NAMES.has(normalizeName(name))
          ? `${name.slice(0, MAX_NAME_LENGTH)}=[redacted]`
          : part;
      });
      return masked.join(";");
    })
    .join("/");
}

/** A parameter name as a finding shows it: a name that is itself a secret (`?sk_live_...=1`) is never printed. */
function shownName(name: string): string {
  // Without `=`, the leaked-secrets matcher reads the name as a value.
  const probe = `https://example.com/?${encodeURIComponent(name)}`;
  if (redactSecretsInUrl(probe) !== probe) return "[redacted]";
  return name.slice(0, MAX_NAME_LENGTH);
}

interface Candidate {
  source: string;
  url: string;
}

interface Candidates {
  list: Candidate[];
  /** True when query-bearing URLs past MAX_QUERY_URLS_PER_PAGE were left unread. */
  capped: boolean;
}

/**
 * The distinct query-bearing URLs of a page, at most MAX_QUERY_URLS_PER_PAGE of them. The page URL, canonical and
 * og:url come first so a page full of links cannot push them past the cap.
 */
function candidates(ctx: RuleContext): Candidates {
  const base = ctx.page.url;
  const list: Candidate[] = [];
  const seen = new Set<string>();
  let capped = false;
  const add = (source: string, raw: string | null | undefined): boolean => {
    if (!raw || !raw.includes("?")) return true;
    let url: string;
    try {
      const parsed = new URL(raw.trim(), base);
      if (parsed.search.length <= 1) return true;
      url = parsed.href;
    } catch {
      return true;
    }
    const key = JSON.stringify([source, url]);
    if (seen.has(key)) return true;
    // Capped only when a distinct query-bearing URL past the cap exists, so exactly the cap is not capped.
    if (list.length >= MAX_QUERY_URLS_PER_PAGE) {
      capped = true;
      return false;
    }
    seen.add(key);
    list.push({ source, url });
    return true;
  };
  add("page URL", base);
  add("canonical", ctx.parsed.meta.canonical);
  add("og:url", ctx.parsed.og.url);
  for (const link of ctx.parsed.links) if (!add("link", link.url)) break;
  const doc = ctx.parsed.document;
  if (doc && !capped) {
    for (const form of doc.querySelectorAll("form[action]"))
      if (!add("form action", form.getAttribute("action"))) break;
    // The parser skips `#...` anchors, but a query-bearing href is still an a[href].
    if (!capped)
      for (const a of doc.querySelectorAll("a[href]"))
        if (!add("link", a.getAttribute("href"))) break;
  }
  return { list, capped };
}

export const urlSensitiveParamsRule: Rule = {
  meta: {
    id: "security/url-sensitive-params",
    name: "Sensitive data in URLs",
    description:
      "Checks URLs, links, form actions and canonical URLs for tokens, secrets, passwords and personal data in query parameters",
    solution:
      "Query strings are written to server and proxy logs, browser history and analytics, and are sent in the Referer header to other sites. Move tokens, API keys, session ids, passwords and email addresses out of the URL: send them in a POST body or an Authorization header, or keep the session in a cookie. Rotate any credential that has already appeared in a URL.",
    category: "security",
    scope: "page",
    findingScope: "page",
    verdictScope: "page",
    severity: "error",
    weight: 7,
    checks: [
      { name: CHECK, outcome: "problem" },
      { name: PERSONAL_CHECK, outcome: "problem" },
      { name: CHECK, outcome: "clean", clears: [CHECK, PERSONAL_CHECK] },
    ],
  },

  run(ctx: RuleContext): RuleResult {
    const credentials: CheckItem[] = [];
    const personal: CheckItem[] = [];
    let credentialTotal = 0;
    let personalTotal = 0;
    const { list, capped } = candidates(ctx);
    const examined = list.length;

    for (const { source, url } of list) {
      const params = sensitiveParamsOf(url);
      if (params.length === 0) continue;
      const where = bareUrl(url);
      for (const param of params) {
        const name = shownName(param.name);
        const why =
          param.reason === "name"
            ? "a parameter name that carries sensitive data"
            : "a value shaped like " +
              (param.kind === "credential" ? "a secret" : "an email address");
        const item: CheckItem = {
          id: `${source}: ${where}?${name}=[redacted]`.slice(0, 300),
          label: `${source} ${where} has "${name}" in its query string: ${why}`,
          meta: {
            source,
            url: where,
            param: name,
            reason: param.reason,
            kind: param.kind,
          },
        };
        if (param.kind === "credential") {
          credentialTotal++;
          if (credentials.length < MAX_ITEMS) credentials.push(item);
        } else {
          personalTotal++;
          if (personal.length < MAX_ITEMS) personal.push(item);
        }
      }
    }

    const checks: CheckResult[] = [];
    if (credentialTotal > 0) {
      checks.push({
        name: CHECK,
        status: "fail",
        message: `${credentialTotal} URL parameter(s) carry a token, key, password or other secret`,
        items: credentials,
        details: { urlsChecked: examined, total: credentialTotal, capped },
      });
    }
    if (personalTotal > 0) {
      checks.push({
        name: PERSONAL_CHECK,
        status: "warn",
        message: `${personalTotal} URL parameter(s) carry personal data such as an email address`,
        items: personal,
        details: { urlsChecked: examined, total: personalTotal, capped },
      });
    }
    if (credentialTotal === 0 && personalTotal === 0) {
      checks.push({
        name: CHECK,
        status: "pass",
        message: "No sensitive data found in URL query parameters",
        details: { urlsChecked: examined, capped },
      });
    }
    return { checks };
  },
};
