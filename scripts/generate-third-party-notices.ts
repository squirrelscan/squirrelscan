#!/usr/bin/env bun

import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { dirname, join, parse, resolve } from "node:path";

import { bundledPackages, isSilentBundler, silentBundlerError } from "./third-party-bundled";

interface PackageJson {
  name?: string;
  version?: string;
  license?: string;
  repository?: string | { url?: string };
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

interface PackageNotice {
  name: string;
  version: string;
  license: string;
  source: string;
  noticeHashes: string[];
}

const root = resolve(import.meta.dir, "..");
const geoipSnapshot = JSON.parse(
  readFileSync(join(root, "packages", "utils", "geoip-db", "SNAPSHOT.json"), "utf8"),
) as { snapshot: string; sourceSha256: string };
const workspacePackages = new Map<string, string>();

for (const directory of [join(root, "apps", "cli"), ...new Bun.Glob("packages/*").scanSync(root)]) {
  const absolute = resolve(root, directory);
  const packagePath = join(absolute, "package.json");
  if (!existsSync(packagePath)) continue;
  const pkg = JSON.parse(readFileSync(packagePath, "utf8")) as PackageJson;
  if (pkg.name) workspacePackages.set(pkg.name, absolute);
}

function dependencyPackageDirectory(name: string, fromDirectory: string): string | null {
  const workspace = workspacePackages.get(name);
  if (workspace) return workspace;

  let cursor = fromDirectory;
  while (true) {
    const candidate = join(cursor, "node_modules", ...name.split("/"), "package.json");
    if (existsSync(candidate)) return dirname(realpathSync(candidate));
    const parent = dirname(cursor);
    if (parent === cursor) return null;
    cursor = parent;
  }
}

function repositoryUrl(repository: PackageJson["repository"]): string {
  const value = typeof repository === "string" ? repository : repository?.url;
  if (!value) return "";
  const normalized = value
    .replace(/^git\+/, "")
    .replace(/^git@github\.com:/, "https://github.com/")
    .replace(/^ssh:\/\/git@github\.com[:/]/, "https://github.com/")
    .replace(/^git:\/\/git@github\.com\//, "https://github.com/")
    .replace(/^git:\/\/github\.com\//, "https://github.com/")
    .replace(/\.git$/, "");
  return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(normalized)
    ? `https://github.com/${normalized}`
    : normalized;
}

function hashText(value: string): string {
  return new Bun.CryptoHasher("sha256").update(value).digest("hex");
}

/**
 * Versions recorded in bun.lock, keyed by package name.
 *
 * The walk below reads versions off whatever happens to be installed in
 * node_modules, which is local state: a partial or stale install silently
 * yields a different version than the lockfile pins, so the generated notices
 * disagree with a correct repo and `--check` fails for a reason the contributor
 * cannot see (#1410). The lockfile is the authority, so any disagreement is
 * reported as "your install is stale", not as "the notices are wrong".
 */
function lockfileVersions(): Map<string, Set<string>> {
  const versions = new Map<string, Set<string>>();
  const path = join(root, "bun.lock");
  if (!existsSync(path)) return versions;
  // bun.lock is JSONC: strip trailing commas before parsing.
  const raw = readFileSync(path, "utf8").replace(/,(\s*[}\]])/g, "$1");
  let parsed: { packages?: Record<string, unknown> };
  try {
    parsed = JSON.parse(raw) as { packages?: Record<string, unknown> };
  } catch {
    return versions;
  }
  // A name can legitimately appear at several versions — the lockfile records
  // nested resolutions under path keys ("@squirrelscan/config/zod"), so collect
  // every version per name rather than letting the last key win.
  for (const entry of Object.values(parsed.packages ?? {})) {
    const descriptor = Array.isArray(entry) ? entry[0] : entry;
    if (typeof descriptor !== "string") continue;
    // "name@version" / "@scope/name@version" — split on the LAST @.
    const at = descriptor.lastIndexOf("@");
    if (at <= 0) continue;
    const name = descriptor.slice(0, at);
    const version = descriptor.slice(at + 1);
    const existing = versions.get(name);
    if (existing) existing.add(version);
    else versions.set(name, new Set([version]));
  }
  return versions;
}

const lockedVersions = lockfileVersions();
const versionMismatches: string[] = [];

const packages = new Map<string, PackageNotice>();
const noticeTexts = new Map<string, { filename: string; text: string; packages: Set<string> }>();
const visitedDirectories = new Set<string>();

/**
 * Packages a dependency ships INSIDE its own files rather than as a dependency
 * are found by `bundledPackages` (scripts/third-party-bundled.ts). Their license
 * text cannot be read from node_modules (nothing is installed), so it is
 * committed under `scripts/third-party-embedded/`, one
 * `<name with / as __>@<version>/` directory with the package's `package.json`
 * fields and license file, and a bundled package without one is an error.
 */
const embeddedDirectory = join(root, "scripts", "third-party-embedded");
const embeddedMissing: string[] = [];
const silentBundlers: string[] = [];

function recordNotice(realDirectory: string, pkg: PackageJson): void {
  const id = `${pkg.name}@${pkg.version ?? "unknown"}`;
  const noticeHashes: string[] = [];
  for (const filename of readdirSync(realDirectory).sort()) {
    if (!/^(licen[cs]e|copying|notice)(\..*)?$/i.test(filename)) continue;
    const path = join(realDirectory, filename);
    let text: string;
    try {
      text = readFileSync(path, "utf8").trim();
    } catch {
      continue;
    }
    if (!text) continue;
    const hash = hashText(text);
    noticeHashes.push(hash);
    const existing = noticeTexts.get(hash);
    if (existing) {
      existing.packages.add(id);
    } else {
      noticeTexts.set(hash, { filename, text, packages: new Set([id]) });
    }
  }

  packages.set(id, {
    name: pkg.name!,
    version: pkg.version ?? "unknown",
    license: pkg.license ?? "SEE PACKAGE",
    source: repositoryUrl(pkg.repository),
    noticeHashes,
  });
}

function visit(directory: string): void {
  const realDirectory = realpathSync(directory);
  if (visitedDirectories.has(realDirectory)) return;
  visitedDirectories.add(realDirectory);

  const pkg = JSON.parse(readFileSync(join(realDirectory, "package.json"), "utf8")) as PackageJson;
  const dependencyNames = new Set([
    ...Object.keys(pkg.dependencies ?? {}),
    ...Object.keys(pkg.optionalDependencies ?? {}),
    ...Object.keys(pkg.peerDependencies ?? {}),
  ]);

  if (pkg.name && !pkg.name.startsWith("@squirrelscan/")) {
    const locked = lockedVersions.get(pkg.name);
    if (locked && pkg.version && !locked.has(pkg.version)) {
      versionMismatches.push(
        `${pkg.name}: installed ${pkg.version}, bun.lock has ${[...locked].sort().join(", ")}`,
      );
    }
    recordNotice(realDirectory, pkg);
    const id = `${pkg.name}@${pkg.version ?? "unknown"}`;
    const bundledHere = bundledPackages(realDirectory);
    if (isSilentBundler(pkg.name, bundledHere)) silentBundlers.push(id);
    for (const bundled of [...bundledHere].sort()) {
      const committed = join(embeddedDirectory, bundled.replace("/", "__"));
      if (!existsSync(join(committed, "package.json"))) {
        embeddedMissing.push(`${bundled} (bundled in ${id})`);
        continue;
      }
      const bundledPkg = JSON.parse(readFileSync(join(committed, "package.json"), "utf8")) as PackageJson;
      recordNotice(committed, bundledPkg);
    }
  }

  for (const name of [...dependencyNames].sort()) {
    const dependencyDirectory = dependencyPackageDirectory(name, realDirectory);
    if (dependencyDirectory) visit(dependencyDirectory);
  }
}

visit(join(root, "apps", "cli"));

const lines = [
  "# Third-Party Notices",
  "",
  "The squirrelscan CLI distribution includes the following third-party software.",
  "This file is generated by `scripts/generate-third-party-notices.ts` from the",
  "runtime dependency closure of `apps/cli`.",
  "",
  "## Package Inventory",
  "",
  "| Package | License | Source |",
  "| --- | --- | --- |",
];

for (const notice of [...packages.values()].sort((a, b) =>
  `${a.name}@${a.version}`.localeCompare(`${b.name}@${b.version}`),
)) {
  const source = notice.source ? `[source](${notice.source})` : "-";
  lines.push(`| \`${notice.name}@${notice.version}\` | ${notice.license} | ${source} |`);
}

lines.push(
  "",
  "## Bundled Data",
  "",
  "| Data | License | Source |",
  "| --- | --- | --- |",
  `| DB-IP IP to ASN Lite, snapshot ${geoipSnapshot.edge.asn.snapshot} (source sha256 \`${geoipSnapshot.edge.asn.sourceSha256}\`), reduced to the ASNs of edge providers | CC BY 4.0 | [db-ip.com](https://db-ip.com/db/download/ip-to-asn-lite) |`,
  `| Cloudflare, Amazon CloudFront, Fastly, Google Cloud and Azure Front Door published IP ranges, fetched ${geoipSnapshot.edge.fetchedAt} | Provider-published lists | cloudflare.com/ips, ip-ranges.amazonaws.com, api.fastly.com/public-ip-list, gstatic.com/ipranges/cloud.json, Microsoft Service Tags |`,
  `| DB-IP IP to Country Lite, snapshot ${geoipSnapshot.snapshot} (source sha256 \`${geoipSnapshot.sourceSha256}\`) | CC BY 4.0 | [db-ip.com](https://db-ip.com/db/download/ip-to-country-lite) |`,
  "| simple-icons 14.15.0, the SVG paths of technology logos in `packages/report/src/output/page/tech-icons.generated.ts` (`packages/report/scripts/generate-tech-icons.ts`) | CC0 1.0 | [simpleicons.org](https://simpleicons.org) |",
  "| Technology fingerprint signals (script hosts, markers and library file names) read from the HTTPArchive/wappalyzer snapshot at commit `aff18efaf` and rewritten as patterns in `packages/tech-detect/src/fingerprints/wappalyzer-mit.ts` | MIT | [HTTPArchive/wappalyzer@aff18efaf](https://github.com/HTTPArchive/wappalyzer/tree/aff18efafa0768504118b4a11424555602dcfebe) |",
  "",
  "IP Geolocation by [DB-IP](https://db-ip.com). The database is licensed under the Creative Commons",
  "Attribution 4.0 International License (https://creativecommons.org/licenses/by/4.0/). It is compiled",
  "into `packages/utils/geoip-db/country.bin.gz` by `packages/utils/scripts/build-geoip-db.ts`; the data is",
  "modified from the original CSV only by merging adjacent ranges of the same country. The IP to ASN Lite",
  "data is under the same licence and is reduced to the rows of a fixed list of edge-provider ASNs",
  "(`scripts/refresh-edge-data.ts`). The provider range lists are the providers' own published files, reduced",
  "to the CloudFront service, the AzureFrontDoor.Frontend tag and the other lists as published.",
  "",
  "Technology logos in the HTML report are the simple-icons project's SVG paths (CC0 1.0). Brand names and logos",
  "are trademarks of their owners and appear only to identify the technology a site uses.",
  "The technology fingerprints in `packages/tech-detect/src/fingerprints/wappalyzer-mit.ts` were ported from the",
  "Wappalyzer technology data as it stood at commit `aff18efaf` of https://github.com/HTTPArchive/wappalyzer,",
  "the last revision before that data was relicensed. Each pattern was rewritten; the notice of the MIT license",
  "that covers that revision follows.",
  "",
  ...[
    "Copyright 2008 Wappalyzer",
    "",
    "Permission is hereby granted, free of charge, to any person obtaining a",
    "copy of this software and associated documentation files (the",
    '"Software"), to deal in the Software without restriction, including',
    "without limitation the rights to use, copy, modify, merge, publish,",
    "distribute, sublicense, and/or sell copies of the Software, and to",
    "permit persons to whom the Software is furnished to do so, subject to",
    "the following conditions:",
    "",
    "The above copyright notice and this permission notice shall be included",
    "in all copies or substantial portions of the Software.",
    "",
    'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS',
    "OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF",
    "MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.",
    "IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY",
    "CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT,",
    "TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE",
    "SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.",
  ].map((line) => (line ? `    ${line}` : "")),
);

lines.push("", "## License And Notice Texts", "");

for (const [hash, notice] of [...noticeTexts].sort(([a], [b]) => a.localeCompare(b))) {
  lines.push(
    `### ${notice.filename} (${hash.slice(0, 12)})`,
    "",
    `Packages: ${[...notice.packages]
      .sort()
      .map((id) => `\`${id}\``)
      .join(", ")}`,
    "",
    ...notice.text
      .split(/\r?\n/)
      .map((line) => line.replace(/[ \t]+$/, ""))
      .map((line) => (line ? `    ${line}` : "")),
    "",
  );
}

const output = `${lines.join("\n").replace(/\n+$/, "")}\n`;
const targets = [join(root, "THIRD_PARTY_NOTICES.md"), join(root, "npm", "THIRD_PARTY_NOTICES.md")];

// A stale/partial node_modules yields versions the lockfile does not pin, so
// the notices generated from it are wrong no matter what the committed file
// says. Fail on that directly instead of reporting it as out-of-date notices.
const silentError = silentBundlerError(silentBundlers);
if (silentError) {
  console.error(silentError);
  process.exit(1);
}

if (embeddedMissing.length > 0) {
  console.error("Packages bundled inside a dependency have no committed license text:");
  for (const missing of embeddedMissing.sort()) console.error(`  ${missing}`);
  console.error(
    "Add each one's package.json (name, version, license, repository) and license file under scripts/third-party-embedded/<name with / as __>@<version>/.",
  );
  process.exit(1);
}

if (versionMismatches.length > 0) {
  console.error("Installed dependencies do not match bun.lock:");
  for (const mismatch of versionMismatches.sort()) console.error(`  ${mismatch}`);
  console.error("Run `bun install` and try again.");
  process.exit(1);
}

if (process.argv.includes("--check")) {
  const stale = targets.filter((target) => {
    try {
      return readFileSync(target, "utf8") !== output;
    } catch {
      return true;
    }
  });
  if (stale.length > 0) {
    console.error(`Third-party notices are out of date: ${stale.join(", ")}`);
    console.error("Run `bun run notices:generate` and commit the result.");
    process.exit(1);
  }
  console.log(`Third-party notices are up to date (${packages.size} packages).`);
} else {
  for (const target of targets) await Bun.write(target, output);
  console.log(`Wrote notices for ${packages.size} packages (${noticeTexts.size} unique texts).`);
}
