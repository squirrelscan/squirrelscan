import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  type AffectedConfig,
  type Tree,
  buildGraph,
  decide,
  parseConfig,
  plan,
  preloadsOf,
  select,
} from "./affected-tests.ts";
import { testFilesIn } from "./test-suites.ts";

const repoRoot = join(import.meta.dirname, "..");

/** An in-memory repository: path -> file text. */
function tree(files: Record<string, string>): Tree {
  return { files: Object.keys(files), read: (p) => files[p] };
}

const config: AffectedConfig = {
  integration: [
    { file: "packages/audit-engine/tests/golden.test.ts", why: "golden" },
    { file: "apps/cli/tests/smoke-e2e.test.ts", why: "smoke" },
  ],
  global: ["**/tests/helpers/**"],
  registries: ["packages/rules/src/*/index.ts"],
  inert: [],
};

const fixture = {
  "package.json": "{}",
  "bunfig.toml": '[test]\npreload = ["./packages/rules/tests/preload.ts"]\n',
  "packages/rules/tests/preload.ts": "export {};",
  "packages/utils/package.json": JSON.stringify({
    name: "@x/utils",
    exports: { ".": "./src/index.ts", "./url": "./src/url.ts" },
  }),
  "packages/rules/package.json": JSON.stringify({
    name: "@x/rules",
    exports: { ".": "./src/index.ts" },
  }),
  "apps/cli/package.json": JSON.stringify({ name: "@x/cli" }),
  "packages/utils/src/index.ts":
    'export * from "./url";\nexport * from "./other";',
  "packages/utils/src/url.ts": "export const url = 1;",
  "packages/utils/src/other.ts": "export const other = 1;",
  "packages/utils/tests/other.test.ts": 'import { other } from "../src/other";',
  "packages/rules/src/index.ts": 'export { rules } from "./seo";',
  "packages/rules/src/seo/index.ts":
    'import { titleRule } from "./title";\nimport { descRule } from "./desc";\nexport const rules = [titleRule, descRule];',
  "packages/rules/src/seo/title.ts":
    'import { url } from "@x/utils/url";\nexport const titleRule = url;',
  "packages/rules/src/seo/desc.ts": "export const descRule = 1;",
  "packages/rules/tests/title.test.ts":
    'import { titleRule } from "../src/seo/title";',
  "packages/rules/tests/desc.test.ts":
    'import { descRule } from "../src/seo/desc";',
  "packages/rules/tests/registry.test.ts":
    'import { rules } from "../src/seo";',
  "packages/rules/tests/fixtures/page.html": "<html></html>",
  "packages/audit-engine/package.json": JSON.stringify({
    name: "@x/audit-engine",
  }),
  "packages/audit-engine/src/engine.ts":
    'import { rules } from "@x/rules";\nexport const run = rules;',
  "packages/audit-engine/tests/engine.test.ts":
    'import { run } from "../src/engine";',
  "packages/audit-engine/tests/golden.test.ts":
    'import { run } from "../src/engine";',
  "apps/cli/src/cli.ts":
    'import { run } from "@x/audit-engine";\nexport default run;',
  "apps/cli/src/commands/pages.ts": 'import "@x/utils";',
  "apps/cli/src/commands/auth.ts": "export const auth = 1;",
  "apps/cli/tests/pages.test.ts": 'import "../src/commands/pages";',
  "apps/cli/tests/auth.test.ts": 'import "../src/commands/auth";',
  "apps/cli/tests/spawn.test.ts": 'Bun.spawn(["bun", "run", "src/cli.ts"]);',
  "apps/cli/tests/smoke-e2e.test.ts": "export {};",
  "apps/cli/tests/unrelated.test.ts": "export {};",
  "scripts/other.test.ts": "export {};",
  "docs/rules/seo/title.mdx": "# title",
  "README.md": "x",
  LICENSE: "x",
};
const t = tree(fixture);

/** The selected tests as `path` -> reasons, or the "everything" reason. */
function picked(changed: string[], tr: Tree = t, cfg: AffectedConfig = config) {
  const out = select(tr, changed, cfg);
  return out.all ? { all: out.why } : Object.fromEntries(out.reasons);
}

function files(changed: string[], tr: Tree = t) {
  const out = select(tr, changed, config);
  return out.all ? "ALL" : [...out.reasons.keys()].sort();
}

describe("select: what a diff reaches", () => {
  test("a one-rule change selects that rule's tests and the integration set, not unrelated CLI tests", () => {
    expect(files(["packages/rules/src/seo/desc.ts"])).toEqual([
      "apps/cli/tests/smoke-e2e.test.ts",
      "packages/audit-engine/tests/golden.test.ts",
      "packages/rules/tests/desc.test.ts",
    ]);
  });

  test("says why each test is selected", () => {
    expect(picked(["packages/rules/src/seo/desc.ts"])).toEqual({
      "packages/rules/tests/desc.test.ts": [
        "imports packages/rules/src/seo/desc.ts",
      ],
      "packages/audit-engine/tests/golden.test.ts": ["integration set"],
      "apps/cli/tests/smoke-e2e.test.ts": ["integration set"],
    });
  });

  test("a changed test selects itself, once", () => {
    expect(
      picked(["packages/rules/tests/title.test.ts"])[
        "packages/rules/tests/title.test.ts"
      ]
    ).toEqual(["changed"]);
  });

  test("follows a workspace package name, and the exports subpath, to source", () => {
    expect(files(["packages/utils/src/url.ts"])).toEqual([
      "apps/cli/tests/pages.test.ts",
      "apps/cli/tests/smoke-e2e.test.ts",
      "packages/audit-engine/tests/golden.test.ts",
      "packages/rules/tests/title.test.ts",
    ]);
  });

  test("follows imports transitively through a barrel and across packages", () => {
    const got = files(["packages/utils/src/other.ts"]);
    expect(got).toContain("packages/utils/tests/other.test.ts");
    expect(got).toContain("apps/cli/tests/pages.test.ts");
  });

  test("a rule is not reached through its registry, so it does not select every engine test", () => {
    // seo/index.ts only lists rules: without cutting that edge, any rule change
    // would reach the engine, the CLI and nearly every test.
    expect(files(["packages/rules/src/seo/title.ts"])).not.toContain(
      "apps/cli/tests/unrelated.test.ts"
    );
    expect(files(["packages/rules/src/seo/title.ts"])).not.toContain(
      "packages/audit-engine/tests/engine.test.ts"
    );
    expect(files(["packages/rules/src/seo/title.ts"])).not.toContain(
      "packages/rules/tests/registry.test.ts"
    );
  });

  test("a change to the registry itself reaches everything that loads it", () => {
    const got = files(["packages/rules/src/seo/index.ts"]);
    expect(got).toContain("packages/rules/tests/registry.test.ts");
    expect(got).toContain("packages/audit-engine/tests/engine.test.ts");
  });

  test("a test that spawns a file by path depends on that file", () => {
    expect(files(["apps/cli/src/cli.ts"])).toContain(
      "apps/cli/tests/spawn.test.ts"
    );
  });

  test("a test that enables a rule by id depends on the file declaring that id", () => {
    const byId = tree({
      ...fixture,
      "packages/rules/src/seo/desc.ts":
        'export const descRule = { meta: { id: "seo/desc" } };',
      "packages/audit-engine/tests/by-id.test.ts":
        'run({ rules: { enable: ["seo/desc"] } });',
    });
    expect(files(["packages/rules/src/seo/desc.ts"], byId)).toContain(
      "packages/audit-engine/tests/by-id.test.ts"
    );
    expect(files(["packages/rules/src/seo/title.ts"], byId)).not.toContain(
      "packages/audit-engine/tests/by-id.test.ts"
    );
  });

  test("a non-code file selects every test of its package, and tests that import it", () => {
    const got = files(["packages/rules/tests/fixtures/page.html"]);
    expect(got).toContain("packages/rules/tests/title.test.ts");
    expect(got).toContain("packages/rules/tests/registry.test.ts");
    expect(got).not.toContain("packages/utils/tests/other.test.ts");
    expect(
      picked(["packages/rules/tests/fixtures/page.html"])[
        "packages/rules/tests/desc.test.ts"
      ]
    ).toEqual(["package fallback: packages/rules/tests/fixtures/page.html"]);
  });

  test("a deleted non-code file still selects its package", () => {
    expect(files(["packages/rules/tests/fixtures/gone.html"])).toContain(
      "packages/rules/tests/title.test.ts"
    );
  });

  test("a test file importing a test helper is reached through the helper", () => {
    const withHelper = tree({
      ...fixture,
      "apps/cli/tests/utils/make.ts": "export const make = 1;",
      "apps/cli/tests/uses-make.test.ts":
        'import { make } from "./utils/make";',
    });
    expect(files(["apps/cli/tests/utils/make.ts"], withHelper)).toContain(
      "apps/cli/tests/uses-make.test.ts"
    );
  });
});

describe("select: docs-only and the integration set", () => {
  test("a docs-only change selects nothing", () => {
    expect(
      files([
        "docs/rules/seo/title.mdx",
        "README.md",
        "changelog.d/1-x.added.md",
      ])
    ).toEqual([]);
  });

  test("a docs change next to a code change still gets the integration set", () => {
    expect(
      files(["docs/rules/seo/title.mdx", "packages/utils/src/other.ts"])
    ).toContain("apps/cli/tests/smoke-e2e.test.ts");
  });

  test("a change in a package nothing imports still runs the integration set", () => {
    expect(files(["apps/cli/src/commands/auth.ts"])).toEqual([
      "apps/cli/tests/auth.test.ts",
      "apps/cli/tests/smoke-e2e.test.ts",
      "packages/audit-engine/tests/golden.test.ts",
    ]);
  });

  test("an inert path selects nothing", () => {
    expect(files(["benchmarks/x.md"], t)).toBe("ALL"); // unknown without the inert glob
    const inert = select(t, ["benchmarks/x.md"], {
      ...config,
      inert: ["benchmarks/**"],
    });
    expect(inert).toEqual({ all: false, reasons: new Map() });
  });
});

describe("select: global inputs run everything", () => {
  const everything: [string, string][] = [
    ["a lockfile", "bun.lock"],
    ["the root manifest", "package.json"],
    ["a package manifest", "packages/utils/package.json"],
    ["a bunfig", "bunfig.toml"],
    ["a tsconfig", "apps/cli/tsconfig.json"],
    ["a tsconfig variant", "packages/rules/tsconfig.build.json"],
    ["a test preload", "packages/rules/tests/preload.ts"],
    ["a shared test helper", "packages/rules/tests/helpers/declared.ts"],
    ["a workflow", ".github/workflows/ci.yml"],
    ["a CI action", ".github/actions/setup-bun/action.yml"],
    ["the suite split", "scripts/test-suites.ts"],
    ["the selector config", "scripts/affected-tests.config.json"],
  ];
  for (const [name, path] of everything) {
    test(`${name} (${path})`, () => {
      const out = select(t, [path, "packages/utils/src/other.ts"], {
        ...config,
        global: [
          ...config.global,
          "scripts/test-suites.ts",
          "scripts/affected-tests.ts",
        ],
      });
      expect(out.all).toBe(true);
      expect(out.all && out.why).toContain(path);
    });
  }

  test("a docs template under .github is docs, not CI", () => {
    expect(
      files([".github/DOCS_STYLE.md", ".github/ISSUE_TEMPLATE/bug.md"])
    ).toEqual([]);
  });
});

describe("select: fail open", () => {
  test("an unknown path selects everything and says so", () => {
    expect(picked(["LICENSE"])).toEqual({ all: "unknown path: LICENSE" });
    expect(picked([".gitignore"])).toEqual({ all: "unknown path: .gitignore" });
  });

  test("an empty diff selects everything", () => {
    expect(picked([])).toEqual({ all: "empty diff" });
  });
});

describe("plan: unresolved or unparseable imports", () => {
  test("an import in a file a test reaches runs everything, naming it", () => {
    const broken = tree({
      ...fixture,
      "packages/utils/src/other.ts": 'import "./missing";',
    });
    const out = plan(broken, ["packages/rules/src/seo/desc.ts"], config);
    expect(out.all).toBe(true);
    expect(out.decision).toContain(
      'packages/utils/src/other.ts: cannot resolve import "./missing"'
    );
  });

  test("an unparseable file a test reaches runs everything", () => {
    const broken = tree({
      ...fixture,
      "packages/utils/src/other.ts": "import { from ;;;",
    });
    expect(plan(broken, ["packages/rules/src/seo/desc.ts"], config).all).toBe(
      true
    );
  });

  test("a dead script no test reaches does not widen the run", () => {
    const dead = tree({
      ...fixture,
      "apps/cli/scripts/old.ts": 'import "../src/gone";',
    });
    expect(plan(dead, ["packages/rules/src/seo/desc.ts"], config).all).toBe(
      false
    );
  });

  test("a throwing tree reads as everything, not a crash", () => {
    const throwing: Tree = {
      files: t.files,
      read: () => {
        throw new Error("disk on fire");
      },
    };
    const out = plan(throwing, ["packages/rules/src/seo/desc.ts"], config);
    expect(out.all).toBe(true);
    expect(out.decision).toContain("selector error: disk on fire");
  });
});

describe("plan: per job", () => {
  test("splits the selection into the CLI job and the Package job", () => {
    const out = plan(t, ["packages/rules/src/seo/desc.ts"], config);
    expect([...out.byJob.cli.keys()]).toEqual([
      "apps/cli/tests/smoke-e2e.test.ts",
    ]);
    expect([...out.byJob.package.keys()].sort()).toEqual([
      "packages/audit-engine/tests/golden.test.ts",
      "packages/rules/tests/desc.test.ts",
    ]);
  });

  test("a docs-only diff leaves both jobs empty, so both are skipped", () => {
    const out = plan(t, ["docs/rules/seo/title.mdx"], config);
    expect(out.byJob.cli.size + out.byJob.package.size).toBe(0);
  });

  test("everything puts every test in a job, once", () => {
    const out = plan(t, ["bun.lock"], config);
    expect(out.byJob.cli.size + out.byJob.package.size).toBe(
      testFilesIn(t.files).length
    );
  });
});

describe("config and preloads", () => {
  test("reads preloads from bunfig.toml", () => {
    expect(preloadsOf('[test]\npreload = ["./a.ts", "./b/c.ts"]\n')).toEqual([
      "a.ts",
      "b/c.ts",
    ]);
  });

  test("rejects an integration entry that does not exist, or has no reason", () => {
    const set = new Set(["a.test.ts"]);
    const base = { global: [], registries: [], inert: [] };
    expect(() =>
      parseConfig(
        JSON.stringify({
          ...base,
          integration: [{ file: "gone.test.ts", why: "x" }],
        }),
        set
      )
    ).toThrow("not a tracked file");
    expect(() =>
      parseConfig(
        JSON.stringify({
          ...base,
          integration: [{ file: "a.test.ts", why: "" }],
        }),
        set
      )
    ).toThrow("needs");
    expect(() => parseConfig("{}", set)).toThrow("needs");
  });

  test("buildGraph resolves a tsconfig-style subpath missing from exports", () => {
    const graph = buildGraph(
      tree({
        "packages/utils/package.json": JSON.stringify({
          name: "@x/utils",
          exports: { ".": "./src/index.ts" },
        }),
        "packages/utils/src/index.ts": "",
        "packages/utils/src/deep/thing.ts": "",
        "apps/cli/src/a.ts": 'import "@x/utils/deep/thing";',
      })
    );
    expect(graph.problems).toEqual([]);
    expect([...(graph.imports.get("apps/cli/src/a.ts") ?? [])]).toEqual([
      "packages/utils/src/deep/thing.ts",
    ]);
  });
});

describe("decide: fail open on a bad base", () => {
  test("no base commit runs everything", () => {
    const out = decide({ base: "" });
    expect(out.all).toBe(true);
    expect(out.decision).toContain("no base commit");
  });

  test("an unreachable base runs everything", () => {
    const out = decide({ base: "1234567890123456789012345678901234567890" });
    expect(out.all).toBe(true);
    expect(out.decision).toContain("selector error");
  });
});

describe("the real repository", () => {
  const real = (() => {
    const out = Bun.spawnSync(["git", "ls-files", "-z"], { cwd: repoRoot });
    const files = out.stdout.toString().split("\0").filter(Boolean);
    return {
      files,
      read(path: string) {
        try {
          return readFileSync(join(repoRoot, path), "utf8");
        } catch {
          return undefined;
        }
      },
    } satisfies Tree;
  })();
  const realConfig = parseConfig(
    real.read("scripts/affected-tests.config.json") ?? "",
    new Set(real.files)
  );
  const total = testFilesIn(real.files).length;
  const count = (changed: string[]) => {
    const out = plan(real, changed, realConfig);
    return {
      all: out.all,
      n: out.byJob.cli.size + out.byJob.package.size,
      out,
    };
  };

  test("every integration entry is a test file, and each one explains itself", () => {
    const tests = new Set(testFilesIn(real.files));
    for (const { file, why } of realConfig.integration) {
      expect(tests.has(file)).toBe(true);
      expect(why.length).toBeGreaterThan(20);
    }
    for (const needle of [
      "canonical-golden",
      "e2e",
      "docs-sync",
      "docs-rule-pages",
      "rule-count",
    ]) {
      expect(realConfig.integration.some((e) => e.file.includes(needle))).toBe(
        true
      );
    }
  });

  test("the graph resolves every import a test can reach", () => {
    // A dead script may be broken; anything a test reaches must resolve, or the
    // selector fails open on every diff.
    const out = plan(real, ["packages/rules/src/core/charset.ts"], realConfig);
    expect(out.decision).toBe("selected");
  });

  test("one rule change selects a handful of tests, not the suite", () => {
    const { all, n, out } = count(["packages/rules/src/core/charset.ts"]);
    expect(all).toBe(false);
    expect(n).toBeLessThan(total / 20);
    expect(
      out.byJob.package.has("packages/rules/tests/core-charset.test.ts")
    ).toBe(true);
    for (const { file } of realConfig.integration) {
      expect([...out.byJob.cli.keys(), ...out.byJob.package.keys()]).toContain(
        file
      );
    }
    expect(
      out.byJob.cli.has("apps/cli/tests/cli/audit-ignore-e2e.test.ts")
    ).toBe(false);
  });

  test("a CLI command change selects its tests and the smoke set", () => {
    const { all, n } = count(["apps/cli/src/cli/commands/pages.ts"]);
    expect(all).toBe(false);
    expect(n).toBeLessThan(total / 10);
  });

  test("a lockfile bump selects every test file", () => {
    const { all, n } = count(["bun.lock"]);
    expect(all).toBe(true);
    expect(n).toBe(total);
  });

  test("a docs-only change selects nothing", () => {
    expect(count(["docs/rules/index.mdx", "changelog.d/1-x.added.md"]).n).toBe(
      0
    );
  });
});
