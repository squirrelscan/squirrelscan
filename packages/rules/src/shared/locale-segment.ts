const LOCALE_SEGMENT = /^[a-z]{2}(?:[-_][a-z0-9]{2,4})?$/i;

/** The locale of a URL: its first path segment when that looks like one (/fr/, /pt-br/, /es-419), else "". */
export function localeKey(url: string): string {
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    return "";
  }
  const first = path.split("/")[1] ?? "";
  return LOCALE_SEGMENT.test(first)
    ? first.toLowerCase().replace("_", "-")
    : "";
}
