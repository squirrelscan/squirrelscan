#!/usr/bin/env bun
/**
 * Diff-based test selection for CI (#2447).
 *
 * The merge queue used to run every test file (~1500, 30+ minutes of tests) whatever
 * the diff. This picks the test files a diff can affect. Preflight runs it to gate
 * the CLI and Package test jobs, and `scripts/test-suites.ts --run <suite> --affected
 * <base>` runs it again inside each job so both see the same selection. The full
 * suite still runs nightly (nightly-tests.yml) and in release.yml: selection is an
 * optimisation of the merge queue, never the only line of defence.
 *
 * A diff selects:
 *   changed      a changed test file;
 *   imports      every test whose static import graph reaches a changed source file;
 *   package      for a changed non-code file in a package (fixture, JSON, HTML, data),
 *                every test of that package, plus tests that import the file;
 *   integration  the always-run set in scripts/affected-tests.config.json, on any
 *                change outside the docs set;
 *   global       EVERYTHING: a manifest, lockfile, bunfig, tsconfig, preload, shared
 *                test helper, CI file, or this selector or its config.
 *
 * Fail open: a path the selector has no rule for, an import it cannot parse or
 * resolve, a missing base, or any thrown error selects everything and says why.
 *
 * The graph is static (Bun.Transpiler.scanImports), with workspace package names
 * resolved to their source through each package.json `exports`. Two things it
 * cannot see are covered on purpose: tests that read files or spawn the CLI by path
 * (a string literal naming a tracked file or directory is treated as an edge), and
 * everything else by the integration set and the nightly full run.
 *
 * Usage:
 *   bun run scripts/affected-tests.ts --base <sha> [--job cli|package] [--list]
 *   bun run scripts/affected-tests.ts --paths a.ts b.json        (explicit diff)
 *   ... --github-output     print `cli_tests=` and `package_tests=` for $GITHUB_OUTPUT
 */

import { readFileSync } from "node:fs";
import { join, normalize } from "node:path";

import {
  TEST_FILE,
  planSuites,
  selectedBy,
  suiteRoot,
  testFilesIn,
} from "./test-suites.ts";

const repoRoot = join(import.meta.dirname, "..");
const configPath = "scripts/affected-tests.config.json";

export interface AffectedConfig {
  /** Tests that run on every change outside the docs set, each with its reason. */
  integration: { file: string; why: string }[];
  /** Globs of paths that select every test. */
  global: string[];
  /**
   * Globs of registry modules: files that only list plugins (a rule category's
   * index.ts, the CLI command table). Their import edges do not propagate, so a
   * change to one rule selects that rule's tests rather than every test that loads
   * the whole registry. The integration set covers the registry as a whole.
   */
  registries: string[];
  /** Globs of non-code paths that no test reads, so they select nothing. */
  inert: string[];
}

export interface Tree {
  /** Tracked repo-relative paths. */
  files: string[];
  read(path: string): string | undefined;
}

export type Selection =
  | { all: true; why: string }
  | { all: false; reasons: Map<string, string[]> };

const PACKAGE_ROOTS = ["apps", "packages", "scripts", "npm", "docs"];
const CODE_FILE = /\.(?:[mc]?[jt]sx?)$/;
const PROBE_EXTENSIONS = [
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".mts",
  ".cts",
  ".json",
];
const MAX_SCANNED_BYTES = 2_000_000;
/** A quoted path-like string: bounded, no spaces, so it cannot go quadratic. */
const PATH_LITERAL =
  /(["'`])((?:\.{1,2}\/|\/)?[\w@.+~-]{1,80}(?:\/[\w@.+~-]{1,80}){0,12})\1/g;

/** The packages whose tests run in the CLI job; every other suite is "package". */
const CLI_JOB_SUITES = new Set(["report", "cli", "crawler"]);

export function jobOfSuite(suite: string): "cli" | "package" {
  return CLI_JOB_SUITES.has(suite) ? "cli" : "package";
}

function globMatches(patterns: string[], path: string): boolean {
  return patterns.some((p) => new Bun.Glob(p).match(path));
}

function parentDir(path: string): string {
  const i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i);
}

function joinPath(dir: string, rel: string): string | undefined {
  const joined = normalize(dir === "" ? rel : `${dir}/${rel}`).replaceAll(
    "\\",
    "/"
  );
  return joined.startsWith("..") ? undefined : joined.replace(/^\.\//, "");
}

/** Throws when the config is malformed, which the caller turns into "everything". */
export function parseConfig(text: string, files: Set<string>): AffectedConfig {
  const raw = JSON.parse(text) as Partial<AffectedConfig>;
  if (
    !Array.isArray(raw.integration) ||
    !Array.isArray(raw.global) ||
    !Array.isArray(raw.registries) ||
    !Array.isArray(raw.inert)
  ) {
    throw new Error(
      `${configPath} needs "integration", "global", "registries" and "inert" arrays`
    );
  }
  for (const entry of raw.integration) {
    if (
      typeof entry?.file !== "string" ||
      typeof entry.why !== "string" ||
      entry.why === ""
    ) {
      throw new Error(
        `${configPath}: every integration entry needs "file" and "why"`
      );
    }
    if (!files.has(entry.file)) {
      throw new Error(
        `${configPath}: integration entry ${entry.file} is not a tracked file`
      );
    }
  }
  return raw as AffectedConfig;
}

/** The files bunfig.toml preloads: they run before every test, so they are global. */
export function preloadsOf(bunfig: string): string[] {
  const out: string[] = [];
  for (const m of bunfig.matchAll(/^\s*preload\s*=\s*\[([^\]]{0,2000})\]/gm)) {
    for (const s of (m[1] as string).matchAll(/["']([^"']{1,300})["']/g)) {
      out.push((s[1] as string).replace(/^\.\//, ""));
    }
  }
  return out;
}

interface Workspace {
  dir: string;
  exports: Record<string, unknown>;
}

function exportTarget(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (value !== null && typeof value === "object") {
    for (const key of ["bun", "import", "default", "types"]) {
      const hit = exportTarget((value as Record<string, unknown>)[key]);
      if (hit !== undefined) return hit;
    }
  }
  return undefined;
}

function workspacesOf(tree: Tree): Map<string, Workspace> {
  const out = new Map<string, Workspace>();
  for (const file of tree.files) {
    if (!/^(?:apps|packages)\/[^/]+\/package\.json$/.test(file)) continue;
    const pkg = JSON.parse(tree.read(file) ?? "{}") as {
      name?: string;
      exports?: unknown;
    };
    if (typeof pkg.name !== "string") continue;
    const exp =
      typeof pkg.exports === "string"
        ? { ".": pkg.exports }
        : ((pkg.exports ?? {}) as Record<string, unknown>);
    out.set(pkg.name, { dir: parentDir(file), exports: exp });
  }
  return out;
}

export interface Graph {
  /** file -> files it imports or names by path. */
  edges: Map<string, Set<string>>;
  /** The subset of `edges` that are real imports, not path literals. */
  imports: Map<string, Set<string>>;
  /** Imports the graph could not resolve or parse. */
  problems: { file: string; why: string }[];
}

/** Resolve a relative or workspace specifier to a tracked file. */
export function resolveSpecifier(
  from: string,
  spec: string,
  files: Set<string>,
  workspaces: Map<string, Workspace>
): string | "external" | undefined {
  const probe = (base: string): string | undefined => {
    if (files.has(base)) return base;
    const stem = base.replace(/\.(?:[mc]?js)$/, "");
    for (const ext of PROBE_EXTENSIONS) {
      if (files.has(base + ext)) return base + ext;
      if (stem !== base && files.has(stem + ext)) return stem + ext;
    }
    for (const ext of PROBE_EXTENSIONS)
      if (files.has(`${base}/index${ext}`)) return `${base}/index${ext}`;
    return undefined;
  };
  if (spec.includes("node_modules/")) return "external";
  // tsconfig `paths`: "@/x" is the importing app's src/.
  if (spec.startsWith("@/")) {
    const app = from.match(/^(?:apps|packages)\/[^/]+/)?.[0];
    return app === undefined ? undefined : probe(`${app}/src/${spec.slice(2)}`);
  }
  if (spec.startsWith(".") || spec.startsWith("/")) {
    const joined = spec.startsWith("/")
      ? spec.slice(1)
      : joinPath(parentDir(from), spec);
    return joined === undefined ? undefined : probe(joined);
  }
  const m = spec.match(/^(@[^/]+\/[^/]+|[^/@][^/]*)(\/.*)?$/);
  const ws = m ? workspaces.get(m[1] as string) : undefined;
  if (!m || !ws) return "external";
  const sub = m[2] ? `.${m[2]}` : ".";
  let target = exportTarget(ws.exports[sub]);
  if (target === undefined) {
    for (const [key, value] of Object.entries(ws.exports)) {
      const star = key.indexOf("*");
      if (
        star < 0 ||
        !sub.startsWith(key.slice(0, star)) ||
        !sub.endsWith(key.slice(star + 1))
      )
        continue;
      const hit = exportTarget(value);
      if (hit !== undefined)
        target = hit.replace(
          "*",
          sub.slice(star, sub.length - (key.length - star - 1))
        );
    }
  }
  // tsconfig `paths` maps "@squirrelscan/<pkg>/<sub>" to the package's src/<sub>,
  // which bun honours at runtime even where `exports` does not list it.
  if (target === undefined)
    return m[2] ? probe(`${ws.dir}/src${m[2]}`) : undefined;
  return probe(joinPath(ws.dir, target) ?? "");
}

/**
 * Path-like string literals that name a tracked file or, in a test, a directory.
 * A source file that scans a directory (the rules fingerprint reads every rule)
 * would otherwise tie the whole package together.
 */
function literalEdges(
  from: string,
  text: string,
  files: Set<string>,
  dirs: Map<string, string[]> | undefined,
  skip: Set<string>,
  ruleFiles: Map<string, string>
): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(PATH_LITERAL)) {
    const lit = m[2] as string;
    const last = lit.slice(lit.lastIndexOf("/") + 1);
    const hasSlash = lit.includes("/");
    const hasExt = /\.[A-Za-z0-9]{1,8}$/.test(last);
    // An import specifier is already an edge; reading it again as a directory
    // literal would tie a test to everything under a registry it imports.
    // A rule id ("core/charset") in a test names the file that declares the rule:
    // tests enable and read rules by id through the registry, with no import.
    const declaredIn = ruleFiles.get(lit);
    if (declaredIn !== undefined) out.push(declaredIn);
    if (lit === "." || lit === ".." || (!hasSlash && !hasExt) || skip.has(lit))
      continue;
    // Resolve against the file's directory and each ancestor, so "src/cli.ts" and
    // "../../src/cli.ts" both name the file a test spawns.
    for (let dir = parentDir(from); ; dir = parentDir(dir)) {
      const p = lit.startsWith("/") ? lit.slice(1) : joinPath(dir, lit);
      if (p !== undefined) {
        if (files.has(p)) {
          out.push(p);
          break;
        }
        const inside = hasSlash ? dirs?.get(p) : undefined;
        if (inside) {
          out.push(...inside);
          break;
        }
      }
      if (dir === "" || lit.startsWith("/")) break;
    }
  }
  return out;
}

/** Rule id -> the file whose `meta` declares it, for every rule under packages/rules/src. */
export function ruleIdFiles(tree: Tree): Map<string, string> {
  const out = new Map<string, string>();
  for (const file of tree.files) {
    if (
      !file.startsWith("packages/rules/src/") ||
      !CODE_FILE.test(file) ||
      TEST_FILE.test(file)
    )
      continue;
    const text = tree.read(file);
    if (text === undefined || text.length > MAX_SCANNED_BYTES) continue;
    for (const m of text.matchAll(
      /\bid:\s*["']([a-z0-9-]{1,40}\/[a-z0-9-]{1,80})["']/g
    )) {
      if (!out.has(m[1] as string)) out.set(m[1] as string, file);
    }
  }
  return out;
}

export function buildGraph(tree: Tree): Graph {
  const files = new Set(tree.files);
  const workspaces = workspacesOf(tree);
  const dirs = new Map<string, string[]>();
  for (const f of tree.files) {
    for (let d = parentDir(f); d !== ""; d = parentDir(d)) {
      const list = dirs.get(d);
      if (list) list.push(f);
      else dirs.set(d, [f]);
    }
  }
  const ruleFiles = ruleIdFiles(tree);
  const transpilers = new Map<string, Bun.Transpiler>();
  const edges = new Map<string, Set<string>>();
  const imports = new Map<string, Set<string>>();
  const problems: Graph["problems"] = [];

  for (const file of tree.files) {
    if (!CODE_FILE.test(file)) continue;
    const text = tree.read(file);
    if (text === undefined || text.length > MAX_SCANNED_BYTES) continue;
    const loader = file.endsWith("x")
      ? file.includes(".t")
        ? "tsx"
        : "jsx"
      : /\.[mc]?t/.test(file)
        ? "ts"
        : "js";
    let transpiler = transpilers.get(loader);
    if (!transpiler) {
      transpiler = new Bun.Transpiler({ loader });
      transpilers.set(loader, transpiler);
    }
    const out = new Set<string>();
    const specs = new Set<string>();
    try {
      // scanImports rejects a hashbang line.
      for (const imp of transpiler.scanImports(
        text.replace(/^#![^\n]{0,200}/, "")
      )) {
        specs.add(imp.path);
        const hit = resolveSpecifier(file, imp.path, files, workspaces);
        if (hit === undefined)
          problems.push({ file, why: `cannot resolve import "${imp.path}"` });
        else if (hit !== "external") out.add(hit);
      }
    } catch (error) {
      problems.push({
        file,
        why: `cannot parse imports (${error instanceof Error ? error.message : String(error)})`,
      });
      continue;
    }
    if (out.size > 0) imports.set(file, new Set(out));
    const isTest = TEST_FILE.test(file);
    for (const lit of literalEdges(
      file,
      text,
      files,
      isTest ? dirs : undefined,
      specs,
      isTest ? ruleFiles : new Map()
    )) {
      // A source file naming a test (in a comment or message) does not depend on it.
      if (lit !== file && (isTest || !TEST_FILE.test(lit))) out.add(lit);
    }
    if (out.size > 0) edges.set(file, out);
  }
  return { edges, imports, problems };
}

const DOCS_SET =
  /^(?:docs\/.*\.(?:mdx?|json|png|jpe?g|svg|webp|gif|css|ya?ml|toml)|(?:README|CONTRIBUTING|AGENTS|CODE_OF_CONDUCT|SECURITY|TRADEMARKS|CHANGELOG)\.md|changelog\.d\/.*|\.github\/(?:DOCS_STYLE\.md|ISSUE_TEMPLATE\/.*|PULL_REQUEST_TEMPLATE.*))$/;

/**
 * Select the tests a diff affects. `changed` is `git diff --name-only --no-renames`
 * (deleted paths included).
 */
export function select(
  tree: Tree,
  changed: string[],
  config: AffectedConfig,
  graph: Graph = buildGraph(tree)
): Selection {
  const fileSet = new Set(tree.files);
  const tests = testFilesIn(tree.files);
  const testSet = new Set(tests);
  const paths = changed.filter((p) => p !== "");
  if (paths.length === 0) return { all: true, why: "empty diff" };

  const bunfig = tree.read("bunfig.toml") ?? "";
  const preloads = new Set(preloadsOf(bunfig));
  for (const file of tree.files) {
    if (file.endsWith("/bunfig.toml"))
      for (const p of preloadsOf(tree.read(file) ?? ""))
        preloads.add(join(parentDir(file), p));
  }

  const reasons = new Map<string, string[]>();
  const add = (test: string, why: string) => {
    const list = reasons.get(test);
    if (!list) reasons.set(test, [why]);
    else if (!list.includes(why)) list.push(why);
  };

  // Reverse graph, built once.
  const importers = new Map<string, string[]>();
  for (const [from, tos] of graph.edges) {
    if (globMatches(config.registries, from)) continue;
    for (const to of tos) {
      const list = importers.get(to);
      if (list) list.push(from);
      else importers.set(to, [from]);
    }
  }

  const roots = new Map<string, string>();
  let codeChange = false;
  for (const path of paths) {
    const base = path.slice(path.lastIndexOf("/") + 1);
    if (
      base === "package.json" ||
      base === "bun.lock" ||
      base === "bun.lockb" ||
      base === "bunfig.toml" ||
      /^tsconfig.*\.json$/.test(base) ||
      (path.startsWith(".github/") && !DOCS_SET.test(path)) ||
      preloads.has(path) ||
      path === configPath ||
      globMatches(config.global, path)
    ) {
      return { all: true, why: `global input: ${path}` };
    }
    if (DOCS_SET.test(path) || globMatches(config.inert, path)) continue;
    const top = path.split("/")[0] as string;
    // A path outside the package roots is unknown, unless code names it (install.sh,
    // read by a test): then the graph below follows it.
    if (!PACKAGE_ROOTS.includes(top) && !importers.has(path)) {
      return { all: true, why: `unknown path: ${path}` };
    }
    codeChange = true;
    if (testSet.has(path)) add(path, "changed");
    roots.set(path, path);
    if (!CODE_FILE.test(path) && fileSet.has(path)) {
      // Non-code file in a package: its own tests, whatever the graph says.
      const root = suiteRoot(path);
      for (const test of selectedBy([root], tests))
        add(test, `package fallback: ${path}`);
    } else if (!fileSet.has(path) && !CODE_FILE.test(path)) {
      const root = suiteRoot(path);
      for (const test of selectedBy([root], tests))
        add(test, `package fallback: ${path} (deleted)`);
    }
  }

  // Transitive importers of every changed path.
  for (const [path] of roots) {
    const seen = new Set<string>([path]);
    const queue = [path];
    while (queue.length > 0) {
      const next = queue.shift() as string;
      for (const from of importers.get(next) ?? []) {
        if (seen.has(from)) continue;
        seen.add(from);
        queue.push(from);
        if (testSet.has(from))
          add(from, from === path ? "changed" : `imports ${path}`);
      }
    }
  }

  if (codeChange) {
    for (const { file } of config.integration) add(file, "integration set");
  }
  return { all: false, reasons };
}

export interface Plan {
  decision: string;
  /** test file -> reasons; every test of the job when `all`. */
  byJob: Record<"cli" | "package", Map<string, string[]>>;
  all: boolean;
}

export function plan(
  tree: Tree,
  changed: string[],
  config: AffectedConfig
): Plan {
  const suites = planSuites(testFilesIn(tree.files));
  const tests = testFilesIn(tree.files);
  const byJob: Plan["byJob"] = { cli: new Map(), package: new Map() };
  const jobFor = (test: string) =>
    jobOfSuite(
      suites.find((s) => selectedBy(s.roots, [test]).length === 1)?.name ??
        "rest"
    );

  let selection: Selection;
  try {
    const graph = buildGraph(tree);
    // An import we cannot follow could hide a dependency: run everything. A dead
    // script no test reaches cannot hide one, so it is skipped.
    const testSet = new Set(tests);
    const importers = new Map<string, string[]>();
    for (const [from, tos] of graph.imports) {
      for (const to of tos)
        importers.set(to, [...(importers.get(to) ?? []), from]);
    }
    const reachesTest = (start: string): boolean => {
      const seen = new Set([start]);
      const queue = [start];
      while (queue.length > 0) {
        const next = queue.pop() as string;
        if (testSet.has(next)) return true;
        for (const from of importers.get(next) ?? []) {
          if (!seen.has(from)) {
            seen.add(from);
            queue.push(from);
          }
        }
      }
      return false;
    };
    const blocking = graph.problems.filter((p) => reachesTest(p.file));
    selection =
      blocking.length > 0
        ? {
            all: true,
            why: `unresolved imports (${blocking.length}): ${blocking
              .slice(0, 3)
              .map((p) => `${p.file}: ${p.why}`)
              .join("; ")}`,
          }
        : select(tree, changed, config, graph);
  } catch (error) {
    selection = {
      all: true,
      why: `selector error: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (selection.all) {
    for (const test of tests)
      byJob[jobFor(test)].set(test, [`everything: ${selection.why}`]);
    return { decision: `everything (${selection.why})`, byJob, all: true };
  }
  for (const [test, why] of selection.reasons)
    byJob[jobFor(test)].set(test, why);
  return { decision: "selected", byJob, all: false };
}

function localTree(): Tree {
  const out = Bun.spawnSync(["git", "ls-files", "-z"], { cwd: repoRoot });
  if (out.exitCode !== 0)
    throw new Error(`git ls-files failed: ${out.stderr.toString()}`);
  const files = out.stdout
    .toString()
    .split("\0")
    .filter((f) => f !== "");
  const cache = new Map<string, string | undefined>();
  return {
    files,
    read(path) {
      if (cache.has(path)) return cache.get(path);
      let text: string | undefined;
      try {
        text = readFileSync(join(repoRoot, path), "utf8");
      } catch {
        text = undefined;
      }
      cache.set(path, text);
      return text;
    },
  };
}

function changedSince(base: string): string[] {
  const out = Bun.spawnSync(
    [
      "git",
      "-c",
      "core.quotepath=false",
      "diff",
      "--name-only",
      "--no-renames",
      "-z",
      base,
      "HEAD",
    ],
    { cwd: repoRoot }
  );
  if (out.exitCode !== 0)
    throw new Error(`git diff ${base} failed: ${out.stderr.toString().trim()}`);
  return out.stdout
    .toString()
    .split("\0")
    .filter((f) => f !== "");
}

/** The whole decision for a CLI run, failing open on anything unexpected. */
export function decide(args: { base?: string; paths?: string[] }): Plan {
  const tree = localTree();
  const empty: Plan["byJob"] = { cli: new Map(), package: new Map() };
  try {
    const config = parseConfig(
      tree.read(configPath) ?? "",
      new Set(tree.files)
    );
    let changed: string[];
    if (args.paths) changed = args.paths;
    else if (!args.base || /^0+$/.test(args.base))
      throw new Error("no base commit");
    else changed = changedSince(args.base);
    return plan(tree, changed, config);
  } catch (error) {
    const why = `selector error: ${error instanceof Error ? error.message : String(error)}`;
    const everything: Plan = {
      decision: `everything (${why})`,
      byJob: empty,
      all: true,
    };
    const suites = planSuites(testFilesIn(tree.files));
    for (const test of testFilesIn(tree.files)) {
      const suite = suites.find(
        (s) => selectedBy(s.roots, [test]).length === 1
      );
      everything.byJob[jobOfSuite(suite?.name ?? "rest")].set(test, [
        `everything: ${why}`,
      ]);
    }
    return everything;
  }
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const opt = (name: string) => {
    const i = args.indexOf(name);
    return i < 0 ? undefined : args[i + 1];
  };
  const pathsAt = args.indexOf("--paths");
  const paths =
    pathsAt < 0
      ? undefined
      : args.slice(pathsAt + 1).filter((a) => !a.startsWith("--"));
  const result = decide({ base: opt("--base"), paths });
  const job = opt("--job") as "cli" | "package" | undefined;

  if (args.includes("--github-output")) {
    const line = (j: "cli" | "package") =>
      `${j}_tests=${result.byJob[j].size > 0}`;
    console.log([line("cli"), line("package")].join("\n"));
    console.error(`affected-tests: ${result.decision}`);
    for (const j of ["cli", "package"] as const) {
      console.error(
        `affected-tests: ${j} job runs ${result.byJob[j].size} test files`
      );
    }
    return 0;
  }
  for (const j of ["cli", "package"] as const) {
    if (job && job !== j) continue;
    console.log(
      `# ${j}: ${result.byJob[j].size} test files (${result.decision})`
    );
    if (args.includes("--list") || args.includes("--explain")) {
      for (const [test, why] of [...result.byJob[j]].sort(([a], [b]) =>
        a < b ? -1 : 1
      )) {
        console.log(
          args.includes("--explain") ? `${test}\t${why.join("; ")}` : test
        );
      }
    }
  }
  return 0;
}

if (import.meta.main) process.exit(await main());
