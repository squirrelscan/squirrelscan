#!/usr/bin/env bun
/**
 * Turn bun's junit report into the body of the nightly failure issue (#2447).
 *
 *   bun run scripts/failed-test-files.ts <junit.xml> [run-url]
 *
 * Prints markdown naming every test file with a failing test, and the failing test
 * names under it. Exit code 0 even when there are failures: the workflow decides
 * from the test step's own result. A missing or unreadable report still prints a
 * body (the crash case: a timeout or an OOM kill writes no report).
 */

const MAX_FILES = 100;
const MAX_NAMES_PER_FILE = 10;

/** Failing tests per test file, from `<testcase>` elements that contain a failure or error. */
export function failedTestsByFile(xml: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const decodeEntities = (s: string) =>
    s
      .replaceAll("&lt;", "<")
      .replaceAll("&gt;", ">")
      .replaceAll("&quot;", '"')
      .replaceAll("&apos;", "'")
      .replaceAll("&amp;", "&");
  for (const m of xml.matchAll(
    /<testcase\s([^>]{0,2000}?)(\/>|>([\s\S]{0,4000}?)<\/testcase>)/g
  )) {
    const body = m[3] ?? "";
    if (!/<(?:failure|error)[\s>/]/.test(body)) continue;
    const attrs = m[1] as string;
    const file =
      attrs.match(/\sfile="([^"]{1,1024})"/)?.[1] ??
      attrs.match(/^file="([^"]{1,1024})"/)?.[1];
    const name =
      attrs.match(/(?:^|\s)name="([^"]{0,1024})"/)?.[1] ?? "(unnamed)";
    if (file === undefined) continue;
    const key = decodeEntities(file);
    const list = out.get(key);
    if (list) list.push(decodeEntities(name));
    else out.set(key, [decodeEntities(name)]);
  }
  return out;
}

export function issueBody(
  xml: string | undefined,
  runUrl: string | undefined
): string {
  const lines = ["The nightly full test suite failed on `main`.", ""];
  if (runUrl) lines.push(`Run: ${runUrl}`, "");
  const failed =
    xml === undefined ? new Map<string, string[]>() : failedTestsByFile(xml);
  if (failed.size === 0) {
    lines.push(
      xml === undefined
        ? "No junit report was written, so the run probably crashed or timed out before the tests finished. Read the run log."
        : "The report lists no failing test case. Read the run log: a file may have failed to load."
    );
    return lines.join("\n");
  }
  lines.push(
    `${failed.size} test file${failed.size === 1 ? "" : "s"} failed:`,
    ""
  );
  for (const [file, names] of [...failed]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .slice(0, MAX_FILES)) {
    lines.push(`- \`${file}\``);
    for (const name of names.slice(0, MAX_NAMES_PER_FILE))
      lines.push(`  - ${name.replaceAll("`", "'")}`);
    if (names.length > MAX_NAMES_PER_FILE)
      lines.push(`  - and ${names.length - MAX_NAMES_PER_FILE} more`);
  }
  if (failed.size > MAX_FILES)
    lines.push(`- and ${failed.size - MAX_FILES} more files`);
  return lines.join("\n");
}

if (import.meta.main) {
  const [report, runUrl] = process.argv.slice(2);
  const file = report ? Bun.file(report) : undefined;
  const xml = file && (await file.exists()) ? await file.text() : undefined;
  console.log(issueBody(xml, runUrl));
}
