import { describe, expect, test } from "bun:test";
import { assertInstallerEnvCannotReachProduction, DEAD_ERROR_ENDPOINT } from "./install-test-env";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const shellInstaller = await Bun.file(new URL("../install.sh", import.meta.url)).text();
const powershellInstaller = await Bun.file(new URL("../install.ps1", import.meta.url)).text();
const npmPostinstall = await Bun.file(
  new URL("../npm/scripts/postinstall.js", import.meta.url),
).text();
const ciWorkflow = await Bun.file(new URL("../.github/workflows/ci.yml", import.meta.url)).text();
const powershellContract = await Bun.file(
  new URL("../scripts/install-ps-contract.test.ps1", import.meta.url),
).text();

// Tests that spawn a shell (and the installer inside it) get 30 s, not bun's
// 5 s default: on a loaded host the spawn alone can eat the default and fail a
// test whose code is fine (#2193). Bun 1.4 ignores a describe-level timeout, so
// each spawning test passes this one.
const SPAWN_TIMEOUT_MS = 30_000;

// --- curl test double -----------------------------------------------------
// install.sh pins every curl to HTTPS (#165), so a plaintext loopback server
// can no longer stand in for an endpoint, and a TLS one would need a CA the
// child curl trusts — macOS ships a SecureTransport curl that does not read
// CURL_CA_BUNDLE, so that would pass in CI and fail on half the dev machines.
// Shim curl on PATH instead. Recording argv is also what proves the hardening
// flags reach a real invocation rather than merely appearing in the source.
const CURL_SHIM = `#!/bin/bash
# One redirect for the whole record: a reader that sees the trailing separator
# knows the argv it is holding is complete.
{
  for a in "$@"; do printf '%s\\0' "$a"; done
  printf '\\036'
} >> "$SHIM_LOG"

if [ -n "\${SHIM_FAIL_MATCH:-}" ]; then
  for a in "$@"; do
    case "$a" in *"$SHIM_FAIL_MATCH"*) exit 22 ;; esac
  done
fi

# The family probe (-v) reads curl's "Trying <address>" line from stderr: SHIM_TRACE stands in for it.
# SHIM_PROBE_SLEEP makes the probe slow and SHIM_PROBE_FAIL makes it die with curl's timeout code.
for a in "$@"; do
  if [ "$a" = "-v" ]; then
    [ -n "\${SHIM_PROBE_SLEEP:-}" ] && sleep "$SHIM_PROBE_SLEEP"
    [ -n "\${SHIM_PROBE_FAIL:-}" ] && exit 28
    [ -n "\${SHIM_TRACE:-}" ] && printf '%s\\n' "$SHIM_TRACE" >&2
  fi
done

# SHIM_GET_RC: every request that is not the report POST exits with this code (a real curl failure, reports still go through).
if [ -n "\${SHIM_GET_RC:-}" ]; then
  case " $* " in *" POST "*) ;; *) exit "$SHIM_GET_RC" ;; esac
fi

# A second body for URLs matching SHIM_ALT_MATCH, so one source can answer with
# something the other does not: a 200 carrying HTML from one host and a real
# manifest from the other is the scenario this whole fallback exists for.
body="\${SHIM_BODY:-}"
if [ -n "\${SHIM_ALT_MATCH:-}" ]; then
  for a in "$@"; do
    case "$a" in *"$SHIM_ALT_MATCH"*) body="\${SHIM_ALT_BODY:-}" ;; esac
  done
fi

out=""
prev=""
for a in "$@"; do
  if [ "$prev" = "-o" ]; then out="$a"; fi
  prev="$a"
done

if [ -n "$out" ]; then
  printf '%s' "$body" > "$out"
else
  printf '%s' "$body"
fi
exit 0
`;

// Two sourceable cuts of the installer: everything above the EXIT trap (the
// reporting preamble), and everything above the final `main "$@"` (the whole
// script as a function library, which is what the download helpers need).
const INSTALLER_PREAMBLE = shellInstaller.slice(
  0,
  shellInstaller.indexOf("trap report_on_exit EXIT"),
);
const INSTALLER_BODY = shellInstaller.slice(0, shellInstaller.lastIndexOf('\nmain "$@"'));

type CurlShimRun = {
  /** argv of each curl invocation, in the order the script made them. */
  calls: string[][];
  stdout: string;
  stderr: string;
  code: number;
};

const parseCurlLog = (raw: string): string[][] =>
  raw
    .split("\u001e")
    .filter((record) => record.length > 0)
    // Every record is `arg\0arg\0…arg\0`, so the split leaves a trailing "".
    .map((record) => record.split("\u0000").slice(0, -1));

const runWithCurlShim = async (
  script: string,
  {
    cut = "body",
    prelude = "",
    body = "",
    failMatch = "",
    altMatch = "",
    altBody = "",
    env = {},
    settleMs = 0,
    untilPost = false,
  }: {
    cut?: "body" | "preamble";
    /** Shell run BEFORE the installer is sourced (a function that shadows a command, say). */
    prelude?: string;
    /** What the shim answers with: written to `-o <file>` when given, else stdout. */
    body?: string;
    /** The shim exits 22 (curl's HTTP-error code) when any argv contains this. */
    failMatch?: string;
    /** URLs containing this get `altBody` instead of `body`. */
    altMatch?: string;
    altBody?: string;
    env?: Record<string, string | undefined>;
    /** How long to wait for a detached (backgrounded) curl to log its argv. */
    settleMs?: number;
    /**
     * Keep waiting until a POST (the report itself) is logged, not just any complete record. The
     * detached reporter probes the IP family first, with its own curl (`-v`), and POSTs after: waiting
     * for the first complete record returns between the two, which is a race a slower Linux runner loses.
     */
    untilPost?: boolean;
  } = {},
): Promise<CurlShimRun> => {
  const dir = mkdtempSync(join(tmpdir(), "install-curl-shim-"));
  const log = join(dir, "curl-calls");
  const shim = join(dir, "curl");
  const sourced = join(dir, "installer.sh");
  await Bun.write(shim, CURL_SHIM);
  chmodSync(shim, 0o755);
  await Bun.write(sourced, cut === "body" ? INSTALLER_BODY : INSTALLER_PREAMBLE);
  await Bun.write(log, "");

  try {
    const spawnEnv = {
        ...process.env,
        NO_TELEMETRY: "1",
        // Keep the ambient environment out of the recorded argv. A GITHUB_TOKEN
        // reaches get_latest_version's auth header, and a failing expect() on
        // that argv would print the token into a public CI log.
        GITHUB_TOKEN: undefined,
        SQUIRREL_CHANNEL: undefined,
        SQUIRREL_VERSION: undefined,
        // #3896: never the production default: a shim that fails to intercept must not reach it.
        SQUIRREL_ERROR_ENDPOINT: DEAD_ERROR_ENDPOINT,
        // The payload tests source the preamble on purpose; a sourced install.sh is otherwise silent (#5020).
        SQUIRREL_REPORT_WHEN_SOURCED: "1",
        SQUIRREL_RELEASES_ENDPOINT: undefined,
        PATH: `${dir}:${process.env.PATH ?? ""}`,
        SHIM_LOG: log,
        SHIM_BODY: body,
        SHIM_FAIL_MATCH: failMatch,
        SHIM_ALT_MATCH: altMatch,
        SHIM_ALT_BODY: altBody,
        ...env,
      } as Record<string, string>;
    assertInstallerEnvCannotReachProduction(spawnEnv);
    const proc = Bun.spawn(["bash", "-c", `${prelude}\nsource "$1"; ${script}`, "--", sourced], {
      env: spawnEnv,
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    const code = await proc.exited;
    // Wait for a COMPLETE record, not merely a non-empty file: a half-written
    // one would parse into an argv with no --data and fail as a JSON error.
    let raw = await Bun.file(log).text();
    const settled = (text: string) =>
      text.endsWith("\u001e") &&
      (!untilPost || parseCurlLog(text).some((argv) => argv.includes("POST")));
    for (let waited = 0; waited < settleMs && !settled(raw); waited += 50) {
      await Bun.sleep(50);
      raw = await Bun.file(log).text();
    }
    return { calls: parseCurlLog(raw), stdout, stderr, code };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

// --- curl transport hardening (#165) --------------------------------------
// curl's defaults follow a redirect from https straight to plain http and
// negotiate whatever TLS version the local build still allows.
const CURL_HARDENING = [
  ["--proto", "=https"],
  ["--proto-redir", "=https"],
  ["--tlsv1.2"],
  ["--max-redirs", "3"],
];

/** Which hardening options are absent from a recorded argv, as adjacent pairs. */
const missingFromArgv = (argv: string[]): string[] => {
  const joined = `\u0000${argv.join("\u0000")}\u0000`;
  return CURL_HARDENING.filter(
    (option) => !joined.includes(`\u0000${option.join("\u0000")}\u0000`),
  ).map((option) => option.join(" "));
};

/** The `--data` payload of a recorded argv. */
const curlDataArg = (argv: string[]): string => argv[argv.indexOf("--data") + 1] ?? "";

/**
 * Every curl the script actually executes, as (1-based line, argument text).
 * Each hit's text starts AT its own curl and runs to the end of the folded
 * logical line, so a second curl on the line is judged on its own arguments
 * rather than borrowing the first one's.
 *
 * Skipped: whole-line comments, the `command -v curl` presence probes, and the
 * copy of the published one-liner inside user-facing hint text — a curl behind
 * an odd number of unescaped double quotes is in a string, not command
 * position. `curl_args=(…)` never matches: the bare word needs trailing space.
 * A path-qualified `/usr/bin/curl` does match, deliberately.
 */
const curlInvocations = (script: string): { line: number; text: string }[] => {
  const lines = script.split("\n");
  const found: { line: number; text: string }[] = [];
  for (const [index, line] of lines.entries()) {
    if (/^\s*#/.test(line)) continue;
    // Fold bash line continuations so the whole argument list is in view.
    let folded = line;
    for (let next = index; /\\$/.test(lines[next]) && next + 1 < lines.length; next += 1) {
      folded += `\n${lines[next + 1]}`;
    }
    for (const match of line.matchAll(/(?<![\w-])curl(?=\s)/g)) {
      const before = line.slice(0, match.index);
      if (/command\s+-v\s+$/.test(before)) continue;
      if ((before.replace(/\\"/g, "").match(/"/g) ?? []).length % 2 === 1) continue;
      found.push({ line: index + 1, text: folded.slice(match.index) });
    }
  }
  return found;
};

/** Quoting differs between the array literal and the sh re-exec; ignore it. */
const unquote = (text: string) => text.replace(/["']/g, "").replace(/\s+/g, " ");

const arrayRefs = (text: string): string[] =>
  [...text.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\[@\]\}/g)].map((match) => match[1]);

/**
 * Whether an argv array is seeded from CURL_TLS_ARGS, or spells the flags out.
 * EVERY assignment of the name has to qualify, since a later one that drops the
 * flags is the one that wins at the call site. A literal `)` inside an array
 * body (a `$(…)` substitution) truncates the match and reads as unhardened,
 * which fails loudly rather than passing something through.
 */
const arrayIsHardened = (script: string, name: string, seen: Set<string>): boolean => {
  if (name === "CURL_TLS_ARGS") return true;
  if (seen.has(name)) return false;
  seen.add(name);
  const definitions = [
    ...script.matchAll(new RegExp(`(?:^|\\s)(?:local\\s+)?${name}=\\(([^)]*)\\)`, "gm")),
  ];
  if (definitions.length === 0) return false;
  return definitions.every((definition) => {
    const flat = unquote(definition[1]);
    return (
      arrayRefs(flat).some((ref) => arrayIsHardened(script, ref, seen)) ||
      CURL_HARDENING.every((option) => flat.includes(option.join(" ")))
    );
  });
};

/** Which hardening options a call site neither spells out nor inherits. */
const missingHardening = (script: string, invocation: string): string[] => {
  const flat = unquote(invocation);
  if (arrayRefs(flat).some((ref) => arrayIsHardened(script, ref, new Set()))) return [];
  return CURL_HARDENING.filter((option) => !flat.includes(option.join(" "))).map((option) =>
    option.join(" "),
  );
};

describe("installer privacy and supply-chain contracts", () => {
  test("NO_TELEMETRY uses presence semantics in both standalone installers", () => {
    expect(shellInstaller).toContain('[ "${NO_TELEMETRY+x}" = x ]');
    expect(powershellInstaller).toContain("Test-Path Env:NO_TELEMETRY");
  });

  test("npm postinstall does not invoke package runners or install global tools", () => {
    expect(npmPostinstall).not.toContain("npxCmd");
    expect(npmPostinstall).not.toContain('["skills", "add"');
    expect(npmPostinstall).not.toContain('"-g"');
  });
});

describe("PowerShell installer transport security", () => {
  test("enables TLS 1.2 before network calls without replacing newer protocols", () => {
    const tlsFloor = powershellInstaller.match(
      /\[Net\.ServicePointManager\]::SecurityProtocol\s*=\s*`\s*\n\s*\[Net\.ServicePointManager\]::SecurityProtocol\s+-bor\s+\[Net\.SecurityProtocolType\]::Tls12/,
    );
    expect(tlsFloor).not.toBeNull();

    const tlsFloorIndex = tlsFloor?.index ?? -1;
    const firstNetworkCall = Math.min(
      powershellInstaller.indexOf("Invoke-RestMethod"),
      powershellInstaller.indexOf("Invoke-WebRequest"),
    );

    expect(tlsFloorIndex).toBeGreaterThan(-1);
    expect(tlsFloorIndex).toBeLessThan(firstNetworkCall);
  });
});

// A `self install` failure used to report an exit code and nothing else, which
// made a real Windows break undiagnosable (#1538). Both installers now capture
// the command's own output and carry a bounded, scrubbed tail of it.
describe.concurrent("self install failure reporting", () => {
  test("both installers send error_output; install.sh is at report version 4 (host and ip_family), install.ps1 at 3", () => {
    expect(shellInstaller).toContain('INSTALLER_REPORT_VERSION="4"');
    expect(shellInstaller).toContain('"error_output":"%s"');
    expect(powershellInstaller).toContain('$InstallerReportVersion = "3"');
    expect(powershellInstaller).toContain("error_output   = $scrubbedOutput");
  });

  test("sh runs self install under tee and reports the binary's own exit code", () => {
    expect(shellInstaller).toContain(
      '"$binary" self install --bin-dir "$bin_dir" 2>&1 | tee "$log"',
    );
    // tee's status is not the binary's — PIPESTATUS[0] is, and run_self_install returns it.
    expect(shellInstaller).toContain('return "${PIPESTATUS[0]}"');
    expect(shellInstaller).toContain('run_self_install "$exec_binary" "$bin_dir" "$self_install_log"');
    expect(shellInstaller).toContain('LAST_ERROR_CODE="$rc"');
  });

  test("ps1 captures self install output instead of running it bare", () => {
    expect(powershellInstaller).toContain(
      'Invoke-CapturedCommand -FilePath $binaryPath -Arguments @("self", "install")',
    );
    expect(powershellInstaller).not.toContain("& $binaryPath self install\n");
    // Native stderr under $ErrorActionPreference = "Stop" would otherwise blow
    // up as a NativeCommandError before the exit code could be read.
    expect(powershellInstaller).toContain('$ErrorActionPreference = "Continue"');
  });

  test("captured output is bounded and home paths are scrubbed before sending", () => {
    expect(shellInstaller).toContain("ERROR_OUTPUT_MAX=1000");
    expect(shellInstaller).toContain('scrubbed=${scrubbed//"$HOME"/$tilde}');
    expect(powershellInstaller).toContain("$ErrorOutputMax = 1000");
    expect(powershellInstaller).toContain(
      '$scrubbed.Replace($env:USERPROFILE, "~")',
    );
  });
});

// A self install killed by the kernel (137 = SIGKILL, in the field the OOM
// killer on a small VPS) produces no output at all, so it used to surface as a
// bare "failed with exit code 137" and report under the same step as a genuine
// self-install bug (#1654).
describe.concurrent("self install killed by a signal", () => {
  // Everything under test lives in the sourceable preamble, above the EXIT trap.
  const sourcePreamble = async (script: string, env: Record<string, string> = {}) => {
    const preambleEnd = shellInstaller.indexOf("trap report_on_exit EXIT");
    expect(preambleEnd).toBeGreaterThan(0);
    const preamble = join(tmpdir(), `install-kill-${process.pid}-${Math.random()}.sh`);
    await Bun.write(preamble, shellInstaller.slice(0, preambleEnd));
    try {
      const proc = Bun.spawn(["bash", "-c", `source "$1"; ${script}`, "--", preamble], {
        env: { ...process.env, NO_TELEMETRY: "1", ...env } as Record<string, string>,
        stdout: "pipe",
        stderr: "pipe",
      });
      const [stdout, stderr] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ]);
      return { stdout, stderr, code: await proc.exited };
    } finally {
      rmSync(preamble, { force: true });
    }
  };

  test("137 and 143 report under their own step; every other code does not", async () => {
    const { stdout } = await sourcePreamble(
      'for c in 137 143 0 1 2 126 127 255; do printf "%s=%s\\n" "$c" "$(self_install_step_for_code "$c")"; done',
    );
    expect(stdout.trim().split("\n")).toEqual([
      "137=self_install_killed",
      "143=self_install_killed",
      // Criterion: non-signal failures keep reporting exactly as before.
      "0=self_install",
      "1=self_install",
      "2=self_install",
      "126=self_install",
      "127=self_install",
      "255=self_install",
    ]);
  }, SPAWN_TIMEOUT_MS);

  test("the killed step is what report_error actually POSTs", async () => {
    const { calls } = await runWithCurlShim(
      'report_error "$(self_install_step_for_code 137)" 137 "killed" ""; sleep 1',
      { cut: "preamble", env: { NO_TELEMETRY: undefined }, settleMs: 5000 },
    );

    expect(calls).toHaveLength(1);
    const report = JSON.parse(curlDataArg(calls[0])) as Record<string, unknown>;
    // Distinct from "self_install", which is what makes Sentry fingerprint
    // OOM kills apart from real self-install failures.
    expect(report.step).toBe("self_install_killed");
    expect(report.exit_code).toBe(137);
  }, SPAWN_TIMEOUT_MS);

  test("only SIGKILL claims memory; SIGTERM stays non-committal", async () => {
    const { stdout } = await sourcePreamble(
      'self_install_kill_headline 137; printf "\\n"; self_install_kill_headline 143',
    );
    const [sigkill, sigterm] = stdout.split("\n");
    expect(sigkill).toBe(
      "Self install was killed by the system (exit 137, SIGKILL), most likely out of memory",
    );
    // SIGTERM also arrives from timeout wrappers and cancelled CI jobs.
    expect(sigterm).toBe(
      "Self install was stopped by a signal before it finished (exit 143, SIGTERM)",
    );
    expect(sigterm).not.toContain("memory");
  }, SPAWN_TIMEOUT_MS);

  test("SIGKILL guidance names the cause and the ways out of it", async () => {
    const { stdout } = await sourcePreamble("self_install_kill_guidance 137");
    expect(stdout).toContain("out-of-memory killer");
    expect(stdout).toContain("mkswap /swapfile");
    // The direct-download escape hatch for a machine that cannot grow.
    expect(stdout).toContain("https://github.com/squirrelscan/squirrelscan/releases");
    // No em-dashes in user-facing copy.
    expect(stdout).not.toContain("—");
  }, SPAWN_TIMEOUT_MS);

  test("SIGTERM guidance does not send the user off to add swap", async () => {
    const { stdout } = await sourcePreamble("self_install_kill_guidance 143");
    // The headline already declines to blame memory; the detail must agree.
    expect(stdout).not.toContain("out-of-memory killer");
    expect(stdout).not.toContain("swapon");
    expect(stdout).toContain("timeout wrapper");
    expect(stdout).toContain("https://github.com/squirrelscan/squirrelscan/releases");
    expect(stdout).not.toContain("—");
  }, SPAWN_TIMEOUT_MS);

  test("error() prints detail to the user but keeps it out of the report line", async () => {
    // error() exits, so it runs in a subshell here and the message is read back
    // from the file it persists to for exactly that reason.
    const { stderr, stdout } = await sourcePreamble(
      '( error "short line" "long detail block" ) || true; cat "$ERROR_MSG_FILE"',
    );
    expect(stderr).toContain("short line");
    expect(stderr).toContain("long detail block");
    // Only the short line rides along in the report.
    expect(stdout).toBe("short line");
  }, SPAWN_TIMEOUT_MS);

  // Cap sizes are compared as digit strings because a cgroup limit routinely
  // exceeds what bash arithmetic can hold.
  describe("uint_gt", () => {
    const compare = async (pairs: [string, string][]) => {
      const script = pairs
        .map(([a, b]) => `if uint_gt "${a}" "${b}"; then echo true; else echo false; fi`)
        .join("; ");
      const { stdout } = await sourcePreamble(script);
      return stdout.trim().split("\n");
    };

    test("orders equal-length values, the branch that needs the locale pin", async () => {
      expect(
        await compare([
          ["268435456", "234881024"],
          ["234881024", "268435456"],
          ["268435456", "268435456"],
          ["1099511627777", "1099511627776"],
        ]),
      ).toEqual(["true", "false", "false", "true"]);
    }, SPAWN_TIMEOUT_MS);

    test("orders values too large for bash arithmetic", async () => {
      expect(
        await compare([
          // UINT64_MAX and PAGE_COUNTER_MAX: both wrap a signed compare.
          ["18446744073709551615", "1099511627776"],
          ["9223372036854771712", "1099511627776"],
          ["99999999999999999999999999", "1099511627776"],
          ["268435456", "1099511627776"],
        ]),
      ).toEqual(["true", "true", "true", "false"]);
    }, SPAWN_TIMEOUT_MS);

    test("normalizes leading zeros instead of comparing them as length", async () => {
      expect(
        await compare([
          ["0000000009", "10"],
          ["010", "9"],
          ["000", "0"],
        ]),
      ).toEqual(["false", "true", "false"]);
    }, SPAWN_TIMEOUT_MS);
  });

  describe("memory probe", () => {
    // The probe reads the kernel through indirected paths, so the container
    // cases it exists for are testable against fixtures.
    const withFixture = async (files: Record<string, string>) => {
      const root = join(tmpdir(), `install-cg-${process.pid}-${Math.random()}`);
      for (const [path, body] of Object.entries(files)) {
        await Bun.write(join(root, path), body);
      }
      try {
        return await sourcePreamble("available_memory_mib", {
          SQUIRREL_CGROUP_ROOT: join(root, "cgroup"),
          SQUIRREL_PROC_SELF_CGROUP: join(root, "self-cgroup"),
          SQUIRREL_PROC_MEMINFO: join(root, "meminfo"),
        });
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    };

    // 8GB free on the host. Inside a capped container this must never win.
    const HOST_MEMINFO = "MemTotal: 16000000 kB\nMemAvailable: 8388608 kB\n";

    test("reports headroom under a cgroup v2 cap, not the host's memory", async () => {
      const { stdout } = await withFixture({
        "self-cgroup": "0::/\n",
        "cgroup/memory.max": "268435456\n", // 256MB cap
        "cgroup/memory.current": "234881024\n", // 224MB used
        meminfo: HOST_MEMINFO,
      });
      expect(stdout).toBe("32");
    }, SPAWN_TIMEOUT_MS);

    test("resolves a nested v2 cgroup rather than the hierarchy root", async () => {
      const { stdout } = await withFixture({
        "self-cgroup": "0::/docker/abc123\n",
        "cgroup/memory.max": "max\n", // the root is uncapped
        "cgroup/docker/abc123/memory.max": "134217728\n", // 128MB
        "cgroup/docker/abc123/memory.current": "67108864\n", // 64MB
        meminfo: HOST_MEMINFO,
      });
      expect(stdout).toBe("64");
    }, SPAWN_TIMEOUT_MS);

    test("reports zero, not a negative, when usage is at the cap", async () => {
      const { stdout } = await withFixture({
        "self-cgroup": "0::/\n",
        "cgroup/memory.max": "268435456",
        "cgroup/memory.current": "300000000", // over the cap, as at an OOM kill
        meminfo: HOST_MEMINFO,
      });
      expect(stdout).toBe("0");
    }, SPAWN_TIMEOUT_MS);

    test("reads a cgroup v1 memory controller", async () => {
      const { stdout } = await withFixture({
        "self-cgroup": "9:memory:/docker/abc123\n8:cpu:/docker/abc123\n",
        "cgroup/memory/docker/abc123/memory.limit_in_bytes": "268435456\n",
        "cgroup/memory/docker/abc123/memory.usage_in_bytes": "134217728\n",
        meminfo: HOST_MEMINFO,
      });
      expect(stdout).toBe("128");
    }, SPAWN_TIMEOUT_MS);

    test("honours a capped ancestor when the leaf itself is uncapped", async () => {
      // systemd sets MemoryMax on a slice and leaves the unit below it at
      // "max"; the ancestor's limit binds just as hard.
      const { stdout } = await withFixture({
        "self-cgroup": "0::/system.slice/squirrel.service\n",
        "cgroup/system.slice/squirrel.service/memory.max": "max\n",
        "cgroup/system.slice/memory.max": "268435456\n", // 256MB on the slice
        "cgroup/system.slice/memory.current": "234881024\n", // 224MB used
        "cgroup/memory.max": "max\n",
        meminfo: HOST_MEMINFO,
      });
      expect(stdout).toBe("32");
    }, SPAWN_TIMEOUT_MS);

    test("takes the tightest cap when several ancestors are capped", async () => {
      const { stdout } = await withFixture({
        "self-cgroup": "0::/a/b\n",
        "cgroup/a/b/memory.max": "1073741824\n", // 1GB, 512MB free
        "cgroup/a/b/memory.current": "536870912\n",
        "cgroup/a/memory.max": "268435456\n", // 256MB, 32MB free: tighter
        "cgroup/a/memory.current": "234881024\n",
        "cgroup/memory.max": "max\n",
        meminfo: HOST_MEMINFO,
      });
      expect(stdout).toBe("32");
    }, SPAWN_TIMEOUT_MS);

    test("a UINT64_MAX limit reads as uncapped, not an exabyte cap", async () => {
      // Bash compares signed, so this value wraps: without a string-wise guard
      // it passes the sanity bound and yields a garbage headroom figure.
      const { stdout } = await withFixture({
        "self-cgroup": "9:memory:/\n",
        "cgroup/memory/memory.limit_in_bytes": "18446744073709551615\n",
        "cgroup/memory/memory.usage_in_bytes": "134217728\n",
        meminfo: HOST_MEMINFO,
      });
      expect(stdout).toBe("8192");
    }, SPAWN_TIMEOUT_MS);

    test("treats a v1 PAGE_COUNTER_MAX sentinel as uncapped", async () => {
      const { stdout } = await withFixture({
        "self-cgroup": "9:memory:/\n",
        "cgroup/memory/memory.limit_in_bytes": "9223372036854771712\n",
        "cgroup/memory/memory.usage_in_bytes": "134217728\n",
        meminfo: HOST_MEMINFO,
      });
      expect(stdout).toBe("8192"); // the host figure is the honest one here
    }, SPAWN_TIMEOUT_MS);

    test("stays silent when a cap exists but its usage cannot be read", async () => {
      const { stdout } = await withFixture({
        "self-cgroup": "0::/\n",
        "cgroup/memory.max": "268435456\n",
        // memory.current missing: quoting the host's 8GB here would be a lie.
        meminfo: HOST_MEMINFO,
      });
      expect(stdout).toBe("");
    }, SPAWN_TIMEOUT_MS);

    test("falls back to the host only when demonstrably uncapped", async () => {
      const { stdout } = await withFixture({
        "self-cgroup": "0::/\n",
        "cgroup/memory.max": "max\n",
        meminfo: HOST_MEMINFO,
      });
      expect(stdout).toBe("8192");
    }, SPAWN_TIMEOUT_MS);

    test.each([
      ["a", "relative, and never shortens under ${rel%/*}"],
      ["a/b", "relative, shortens to a then stalls"],
      ["/../../etc", "escapes the cgroup root"],
      ["/a/./b", "un-normalized"],
      ["//a", "empty component"],
    ])("refuses the malformed cgroup path %p (%s)", async (rel) => {
      // The old walk had no termination guard: a path that never shortens hung
      // the installer on the failure path, which is worse than the bug it is
      // there to explain. The suite timeout is the real assertion.
      const { stdout } = await withFixture({
        "self-cgroup": `0::${rel}\n`,
        "cgroup/memory.max": "268435456\n",
        "cgroup/memory.current": "234881024\n",
        meminfo: HOST_MEMINFO,
      });
      // Falls through to the host figure rather than following the path.
      expect(stdout).toBe("8192");
    }, SPAWN_TIMEOUT_MS);

    // The cases above are refused by is_safe_cgroup_rel before they reach the
    // walk, so they would still pass with the loop guard removed. Drive the
    // walk directly to cover the guard on its own.
    test.each(["a", "a/b", "", "/", "/a", "/a/b/c"])(
      "the walk itself terminates on rel %p",
      async (rel) => {
        const { stdout, code } = await sourcePreamble(
          `cgroup_tree_headroom_mib /nonexistent memory.max memory.current "${rel}"`,
        );
        expect(code).toBe(0);
        expect(stdout).toBe("");
      },
      SPAWN_TIMEOUT_MS,
    );

    test("emits nothing rather than a guess when no interface is readable", async () => {
      const { stdout } = await withFixture({ "self-cgroup": "" });
      expect(stdout).toBe("");
    }, SPAWN_TIMEOUT_MS);

    test("never emits a non-numeric figure on the real machine", async () => {
      // Empty when it cannot tell (macOS has no /proc); digits only otherwise.
      const { stdout } = await sourcePreamble("available_memory_mib");
      expect(stdout).toMatch(/^\d*$/);
    }, SPAWN_TIMEOUT_MS);
  });

  test("the self install branch routes the killed codes through both helpers", () => {
    // The branch itself sits below the sourceable preamble, so pin the wiring.
    expect(shellInstaller).toContain('CURRENT_STEP=$(self_install_step_for_code "$rc")');
    expect(shellInstaller).toContain('if [ "$CURRENT_STEP" = "$SELF_INSTALL_KILLED_STEP" ]; then');
    // #2023: a killed self install is finished by hand; the headline and the
    // memory guidance still reach the user when even the file work fails.
    expect(shellInstaller).toContain(
      'install_by_hand_and_verify "$exec_binary" "$version" "$bin_dir" "$rc"',
    );
    expect(shellInstaller).toContain(
      'error "$(self_install_kill_headline "$kill_rc")" "$(self_install_kill_guidance "$kill_rc")"',
    );
    // Unchanged fallback for every non-signal failure.
    expect(shellInstaller).toContain('error "Self install failed with exit code $rc"');
  });
});

// Behavioural, not textual: source the shell installer's reporting preamble and
// watch what report_error actually POSTs.
// The describes that spawn bash are `describe.concurrent`: nearly all their wall time is the installer's own
// sleeps and the settle wait for a detached curl, and every case owns a fresh mkdtemp dir and env.
describe.concurrent("install.sh report_error payload", () => {
  test("carries a scrubbed, tail-truncated error_output as valid JSON", async () => {
    expect(INSTALLER_PREAMBLE.length).toBeGreaterThan(0);
    const home = process.env.HOME ?? "";
    const output = `${"noise ".repeat(400)}EPERM: operation not permitted, symlink -> ${home}/.local/bin/squirrel`;

    // The reporter POSTs from a detached subshell, so give it a beat to land.
    const { calls } = await runWithCurlShim(
      'report_error self_install 1 "Self install failed with exit code 1" "$REPORT_OUTPUT"; sleep 1',
      {
        cut: "preamble",
        env: { NO_TELEMETRY: undefined, REPORT_OUTPUT: output },
        settleMs: 5000,
      },
    );

    expect(calls).toHaveLength(1);
    const report = JSON.parse(curlDataArg(calls[0])) as Record<string, unknown>;
    expect(report.step).toBe("self_install");
    expect(report.script_version).toBe("4");
    const errorOutput = report.error_output as string;
    expect(errorOutput.length).toBe(1000); // bounded
    // Tail kept: the failure is at the END of a command's output.
    expect(errorOutput).toEndWith("~/.local/bin/squirrel");
    if (home) expect(errorOutput).not.toContain(home);
  }, SPAWN_TIMEOUT_MS);

  // INSTALLER-WORKER-7: 82 events with step init, exit code 7 and no line. A bare
  // curl failure under set -e left nothing to say where it was going.
  test("a curl connection failure names the host, never the path or credentials", async () => {
    const run = async (script: string) => {
      const { calls } = await runWithCurlShim(script, {
        cut: "preamble",
        env: { NO_TELEMETRY: undefined },
        settleMs: 5000,
      });
      // The family probe is a second curl call: the report is the one that POSTs.
      const posts = calls.filter((argv) => argv.includes("POST"));
      expect(posts).toHaveLength(1);
      return JSON.parse(curlDataArg(posts[0] as string[])) as Record<string, unknown>;
    };
    for (const code of [6, 7, 28]) {
      const report = await run(
        `CRED=secret; ( note_fetch_host "https://user:\${CRED}@install.squirrelscan.com:443/releases/stable?token=abc"; (exit ${code}) || report_on_exit ); sleep 1`,
      );
      expect(report.exit_code).toBe(code);
      expect(report.error_line).toBe(`curl exit ${code} reaching install.squirrelscan.com`);
      expect(JSON.stringify(report)).not.toMatch(/secret|token=abc|\/releases/);
    }
    // Before any request, with no failing command seen, curl is not blamed: the report says what it knows (#5020).
    const early = await run("( (exit 7) || report_on_exit ); sleep 1");
    expect(early.error_line).toMatch(/^exit 7: no failing command was recorded \(sourced, bash \d+\.\d+\)$/);
  }, SPAWN_TIMEOUT_MS);

  test("a curl that really failed is named as curl, with the host once a request was made (#5020)", async () => {
    // A curl that really failed (exit 7 on a real request, reports still go through) is named as curl.
    const failing = async (script: string) => {
      const { calls } = await runWithCurlShim(script, {
        cut: "preamble",
        env: { NO_TELEMETRY: undefined, SHIM_GET_RC: "7" },
        settleMs: 5000,
        untilPost: true,
      });
      const posts = calls.filter((argv) => argv.includes("POST"));
      expect(posts).toHaveLength(1);
      return JSON.parse(curlDataArg(posts[0] as string[])) as Record<string, unknown>;
    };
    // The preamble stops before the traps, so install the two the script does.
    const traps = `trap report_on_exit EXIT; set -E; trap 'record_failed_command "$LINENO" "$BASH_COMMAND"' ERR; `;
    const bareCurl = await failing(`${traps}curl -fsS https://x.example/a; sleep 1`);
    expect(bareCurl.exit_code).toBe(7);
    expect(bareCurl.error_line).toBe("curl exit 7 reaching an unknown host (before the first request)");
    const namedCurl = await failing(
      `${traps}note_fetch_host "https://install.squirrelscan.com/releases/stable"; curl -fsS https://install.squirrelscan.com/releases/stable; sleep 1`,
    );
    expect(namedCurl.exit_code).toBe(7);
    expect(namedCurl.error_line).toBe("curl exit 7 reaching install.squirrelscan.com");
    expect(namedCurl.host).toBe("install.squirrelscan.com");
  }, SPAWN_TIMEOUT_MS);

  test("a failure with its own message, or a non-network code, keeps its report as before", async () => {
    const { calls } = await runWithCurlShim(
      '( note_fetch_host "https://api.github.com/x"; LAST_ERROR_MSG="Self install failed"; (exit 7) || report_on_exit ); sleep 1',
      { cut: "preamble", env: { NO_TELEMETRY: undefined }, settleMs: 5000 },
    );
    const posts = calls.filter((argv) => argv.includes("POST"));
    expect(posts).toHaveLength(1);
    const report = JSON.parse(curlDataArg(posts[0] as string[])) as Record<string, unknown>;
    expect(report.error_line).toBe("Self install failed");
    const plain = await runWithCurlShim('( (exit 1) || report_on_exit ); sleep 1', {
      cut: "preamble",
      env: { NO_TELEMETRY: undefined },
      settleMs: 5000,
    });
    expect((JSON.parse(curlDataArg(plain.calls[0])) as Record<string, unknown>).error_line).toMatch(
      /^exit 1: no failing command was recorded \(sourced, bash \d+\.\d+\)$/,
    );
  }, SPAWN_TIMEOUT_MS);

  // #1681: the report names the host and the IP family the connection was attempted on, for every
  // curl network failure code, and never carries a name from the user's own network.
  describe("host and ip_family (#1681)", () => {
    const post = async (script: string, env: Record<string, string | undefined> = {}) => {
      const { calls } = await runWithCurlShim(script, {
        cut: "preamble",
        env: { NO_TELEMETRY: undefined, ...env },
        settleMs: 5000,
        untilPost: true,
      });
      const posts = calls.filter((argv) => argv.includes("POST"));
      expect(posts).toHaveLength(1);
      return {
        report: JSON.parse(curlDataArg(posts[0] as string[])) as Record<string, unknown>,
        probes: calls.filter((argv) => argv.includes("-v")),
      };
    };
    const request = 'note_fetch_host "https://user:pw@install.squirrelscan.com:443/releases/stable?token=abc"';

    test.each([6, 7, 28, 35, 52, 56])("exit %i carries the host and a family", async (code) => {
      const { report } = await post(
        `( ${request}; (exit ${code}) || report_on_exit ); sleep 1`,
        { SHIM_TRACE: "*   Trying 104.21.1.2:443..." },
      );
      expect(report.exit_code).toBe(code);
      expect(report.host).toBe("install.squirrelscan.com");
      expect(report.ip_family).toBe("v4");
      expect(report.step).toBe("startup");
      expect(JSON.stringify(report)).not.toMatch(/pw|token=abc|\/releases/);
    }, SPAWN_TIMEOUT_MS);

    const families: Array<[string, string, string]> = [
      ["an IPv4 address", "*   Trying 104.21.1.2:443...", "v4"],
      ["an IPv6 address (curl 7.81)", "*   Trying 2606:4700::6810:84e5:443...", "v6"],
      ["an IPv6 address (curl 8, bracketed)", "*   Trying [2606:4700::6810:84e5]:443...", "v6"],
      ["no address tried (the name did not resolve)", "", "unknown"],
      ["something that is not an address line", "* Could not resolve host: install.squirrelscan.com", "unknown"],
    ];
    for (const [name, trace, want] of families) {
      test(`the family is read from ${name}`, async () => {
        const { report, probes } = await post(
          `( ${request}; (exit 7) || report_on_exit ); sleep 1`,
          { SHIM_TRACE: trace },
        );
        expect(report.ip_family).toBe(want);
        // One probe, against our own host, with the transport hardening and a bound.
        expect(probes).toHaveLength(1);
        expect(probes[0]).toContain("https://install.squirrelscan.com/");
        expect(probes[0]).toContain("--connect-timeout");
        expect(missingFromArgv(probes[0] as string[])).toEqual([]);
      }, SPAWN_TIMEOUT_MS);
    }

    test("a host the script was pointed at is reported as custom, with no probe and no name", async () => {
      const { report, probes } = await post(
        '( note_fetch_host "https://mirror.corp.internal/releases/stable"; (exit 7) || report_on_exit ); sleep 1',
        { SHIM_TRACE: "*   Trying 10.0.0.9:443..." },
      );
      expect(report.host).toBe("custom");
      expect(report.ip_family).toBe("unknown");
      expect(report.error_line).toBe("curl exit 7 reaching custom");
      expect(probes).toHaveLength(0);
      expect(JSON.stringify(report)).not.toMatch(/corp|internal|10\.0\.0\.9/);
    }, SPAWN_TIMEOUT_MS);

    test("the GitHub hosts the assets live on are named", async () => {
      for (const host of ["api.github.com", "github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com", "x.githubusercontent.com"]) {
        const { report } = await post(
          `( note_fetch_host "https://${host}/a/b"; (exit 6) || report_on_exit ); sleep 1`,
        );
        expect(report.host).toBe(host);
      }
    }, SPAWN_TIMEOUT_MS);

    test("a request made in a command substitution still names its host", async () => {
      // get_latest_version runs as version=$(...): the variable it sets dies with the subshell.
      const { report } = await post(
        `v=$( ${request}; true ); ( (exit 7) || report_on_exit ); sleep 1`,
        { SHIM_TRACE: "*   Trying [2606:4700::1]:443..." },
      );
      expect(report.host).toBe("install.squirrelscan.com");
      expect(report.error_line).toBe("curl exit 7 reaching install.squirrelscan.com");
      expect(report.ip_family).toBe("v6");
    }, SPAWN_TIMEOUT_MS);

    // error() exits 1, so a download or release fetch that failed on the network reports exit code 1:
    // the host and family still ride along, from the curl code the failing request recorded.
    test("a failed request whose report carries the installer's own exit code still names host and family", async () => {
      const { report } = await post(
        `( ${request}; note_fetch_rc 7; LAST_ERROR_MSG="Failed to fetch releases"; (exit 1) || report_on_exit ); sleep 1`,
        { SHIM_TRACE: "*   Trying [2606:4700::1]:443..." },
      );
      expect(report.exit_code).toBe(1);
      expect(report.error_line).toBe("Failed to fetch releases");
      expect(report.host).toBe("install.squirrelscan.com");
      expect(report.ip_family).toBe("v6");
    }, SPAWN_TIMEOUT_MS);

    test("an HTTP error, or a request made after the failure, does not carry the failure forward", async () => {
      const http = await post(
        `( ${request}; note_fetch_rc 22; LAST_ERROR_MSG="x"; (exit 1) || report_on_exit ); sleep 1`,
      );
      expect("host" in http.report).toBe(false);
      const later = await post(
        `( ${request}; note_fetch_rc 7; note_fetch_host "https://github.com/x"; LAST_ERROR_MSG="Checksum mismatch"; (exit 1) || report_on_exit ); sleep 1`,
      );
      expect("host" in later.report).toBe(false);
    }, SPAWN_TIMEOUT_MS);

    test("a failure recorded in a command substitution reaches the exit trap", async () => {
      const { report } = await post(
        `v=$( ${request}; note_fetch_rc 28; true ); ( LAST_ERROR_MSG="Failed to fetch releases"; (exit 1) || report_on_exit ); sleep 1`,
        { SHIM_TRACE: "*   Trying 1.2.3.4:443..." },
      );
      expect(report.host).toBe("install.squirrelscan.com");
      expect(report.ip_family).toBe("v4");
    }, SPAWN_TIMEOUT_MS);

    test("every request site records the failure's curl code", () => {
      expect(shellInstaller).toContain('note_fetch_rc "$rc"');
      expect(shellInstaller.match(/note_fetch_rc "\$fetch_rc"/g)?.length).toBe(2);
    });

    // The LAST request decides (#1681 review): a failure that a retry then cured, or a later request
    // that ended another way, must not leave host and family behind for an unrelated error.
    test("a failed attempt that a retry cured leaves no host, family or probe for a later error", async () => {
      const { report, probes } = await post(
        `( ${request}; note_fetch_rc 28; note_fetch_rc 0; LAST_ERROR_MSG="Checksum mismatch"; (exit 1) || report_on_exit ); sleep 1`,
        { SHIM_TRACE: "*   Trying 1.2.3.4:443..." },
      );
      expect(report.error_line).toBe("Checksum mismatch");
      expect("host" in report).toBe(false);
      expect("ip_family" in report).toBe(false);
      expect(probes).toHaveLength(0);
    }, SPAWN_TIMEOUT_MS);

    test("a request that fails another way (an HTTP error) also forgets an earlier network failure", async () => {
      const { report, probes } = await post(
        `( ${request}; note_fetch_rc 7; note_fetch_rc 22; LAST_ERROR_MSG="x"; (exit 1) || report_on_exit ); sleep 1`,
      );
      expect("host" in report).toBe(false);
      expect(probes).toHaveLength(0);
    }, SPAWN_TIMEOUT_MS);

    test("a cured failure inside a command substitution is forgotten by the exit trap too", async () => {
      const { report } = await post(
        `v=$( ${request}; note_fetch_rc 28; note_fetch_rc 0; true ); ( LAST_ERROR_MSG="Checksum mismatch"; (exit 1) || report_on_exit ); sleep 1`,
      );
      expect("host" in report).toBe(false);
    }, SPAWN_TIMEOUT_MS);

    // A curl whose first call times out (28) and whose second succeeds. It runs in a background subshell
    // (fetch_with_retry waits on it), so its call count lives in a file.
    const FLAKY_CURL =
      'cnt=$(mktemp); : > "$cnt"; sleep() { :; }; curl() { case " $* " in *" -X POST "*|*" -v "*) command curl "$@"; return $? ;; esac; c=$(cat "$cnt"); echo $((c + 1)) > "$cnt"; if [ -z "$c" ] || [ "$c" = 0 ]; then return 28; fi; return 0; }';

    test("fetch_with_retry forgets the first attempt's failure when the second succeeds", async () => {
      const { stdout } = await runWithCurlShim(
        `${FLAKY_CURL}; fetch_with_retry "https://github.com/a/b" /dev/null 2>/dev/null; echo "rc=$?"; echo "var=[\${LAST_CURL_CODE}]"; echo "file=$(cat "$FETCH_HOST_FILE")"`,
        { cut: "body", env: { NO_TELEMETRY: "1" } },
      );
      expect(stdout).toContain("rc=0");
      expect(stdout).toContain("var=[]");
      expect(stdout).toContain("file=github.com|");
      expect(stdout).not.toContain("|28");
    }, SPAWN_TIMEOUT_MS);

    test("a download that timed out, then succeeded, leaves no host, family or probe for the next error", async () => {
      const { calls } = await runWithCurlShim(
        `${FLAKY_CURL}; ( fetch_with_retry "https://github.com/a/b" /dev/null 2>/dev/null; LAST_ERROR_MSG="Checksum mismatch"; (exit 1) || report_on_exit ); sleep 1`,
        { cut: "body", env: { NO_TELEMETRY: undefined, SHIM_TRACE: "*   Trying 1.2.3.4:443..." }, settleMs: 5000, untilPost: true },
      );
      const posts = calls.filter((argv) => argv.includes("POST"));
      expect(posts).toHaveLength(1);
      const report = JSON.parse(curlDataArg(posts[0] as string[])) as Record<string, unknown>;
      expect(report.error_line).toBe("Checksum mismatch");
      expect("host" in report).toBe(false);
      expect("ip_family" in report).toBe(false);
      expect(calls.filter((argv) => argv.includes("-v"))).toHaveLength(0);
    }, SPAWN_TIMEOUT_MS);

    test("a download that fails every attempt still names its host and family", async () => {
      const { calls } = await runWithCurlShim(
        `cnt=$(mktemp); sleep() { :; }; curl() { case " $* " in *" -X POST "*|*" -v "*) command curl "$@"; return $? ;; esac; return 7; }; ( fetch_with_retry "https://github.com/a/b" /dev/null 2>/dev/null || true; LAST_ERROR_MSG="Download failed"; (exit 1) || report_on_exit ); sleep 1`,
        { cut: "body", env: { NO_TELEMETRY: undefined, SHIM_TRACE: "*   Trying [2606:4700::1]:443..." }, settleMs: 5000, untilPost: true },
      );
      const posts = calls.filter((argv) => argv.includes("POST"));
      expect(posts).toHaveLength(1);
      const report = JSON.parse(curlDataArg(posts[0] as string[])) as Record<string, unknown>;
      expect(report.host).toBe("github.com");
      expect(report.ip_family).toBe("v6");
    }, SPAWN_TIMEOUT_MS);

    // The host is the authority of the URL, and a fragment ends it.
    test.each([
      ["https://evil.com#x@install.squirrelscan.com/a", "custom"],
      ["https://evil.com?x=@install.squirrelscan.com/a", "custom"],
      ["https://user@install.squirrelscan.com/a", "install.squirrelscan.com"],
      ["https://install.squirrelscan.com:443/a#frag", "install.squirrelscan.com"],
      ["https://install.squirrelscan.com.evil.com/a", "custom"],
    ])("%s is reported as %s", async (url, want) => {
      const { report } = await post(
        `( note_fetch_host "${url}"; (exit 7) || report_on_exit ); sleep 1`,
      );
      expect(report.host).toBe(want);
    }, SPAWN_TIMEOUT_MS);

    // The probe is a short, bounded request to our own host that ignores proxy settings, and a failing
    // or slow one never changes the report or delays the install.
    test("the probe ignores proxy environment variables and is bounded", async () => {
      const { probes } = await post(
        `( ${request}; (exit 7) || report_on_exit ); sleep 1`,
        { SHIM_TRACE: "*   Trying 1.2.3.4:443...", https_proxy: "http://proxy.corp.example:3128" },
      );
      expect(probes).toHaveLength(1);
      const argv = probes[0] as string[];
      expect(argv[argv.indexOf("--noproxy") + 1]).toBe("*");
      expect(argv).toContain("--connect-timeout");
      expect(argv).toContain("--max-time");
      expect(argv.join(" ")).not.toContain("proxy.corp.example");
    }, SPAWN_TIMEOUT_MS);

    test("a probe that fails (curl exit 28) leaves ip_family unknown and the report still goes", async () => {
      const { report, probes } = await post(
        `( ${request}; (exit 7) || report_on_exit ); sleep 1`,
        { SHIM_PROBE_FAIL: "1" },
      );
      expect(probes).toHaveLength(1);
      expect(report.host).toBe("install.squirrelscan.com");
      expect(report.ip_family).toBe("unknown");
      expect(report.exit_code).toBe(7);
    }, SPAWN_TIMEOUT_MS);

    test("a slow probe does not delay the install: the exit trap returns at once and the report still lands", async () => {
      const { calls, stdout } = await runWithCurlShim(
        `( ${request}; s=$SECONDS; (exit 7) || report_on_exit; echo "trap-seconds=$((SECONDS - s))" ); sleep 4`,
        { cut: "preamble", env: { NO_TELEMETRY: undefined, SHIM_PROBE_SLEEP: "2", SHIM_TRACE: "*   Trying 1.2.3.4:443..." }, settleMs: 8000, untilPost: true },
      );
      expect(stdout).toMatch(/trap-seconds=[01]\b/);
      const posts = calls.filter((argv) => argv.includes("POST"));
      expect(posts).toHaveLength(1);
      expect((JSON.parse(curlDataArg(posts[0] as string[])) as Record<string, unknown>).ip_family).toBe("v4");
    }, SPAWN_TIMEOUT_MS);

    // The state file never outlives the run, on any exit path.
    describe("the state file", () => {
      const fileAfter = async (script: string, prelude = "") => {
        const { stdout } = await runWithCurlShim(
          `f="$FETCH_HOST_FILE"; ${script}; if [ -n "$f" ] && [ -e "$f" ]; then echo present; else echo gone; fi`,
          { cut: "preamble", prelude, env: { NO_TELEMETRY: "1" } },
        );
        return stdout.trim().split("\n").pop();
      };

      test("it exists while the run is going", async () => {
        const { stdout } = await runWithCurlShim(
          `${request}; [ -f "$FETCH_HOST_FILE" ] && echo present`,
          { cut: "preamble", env: { NO_TELEMETRY: "1" } },
        );
        expect(stdout.trim()).toBe("present");
      }, SPAWN_TIMEOUT_MS);

      test("a normal exit removes it", async () => {
        expect(await fileAfter(`( ${request}; (exit 0) || true; report_on_exit )`)).toBe("gone");
      }, SPAWN_TIMEOUT_MS);

      test.each([1, 7, 129, 130, 143])("exit code %i removes it", async (code) => {
        expect(await fileAfter(`( ${request}; note_fetch_rc 7; (exit ${code}) || report_on_exit )`)).toBe("gone");
      }, SPAWN_TIMEOUT_MS);

      test("a run that never made a request removes it too", async () => {
        expect(await fileAfter("( (exit 1) || report_on_exit )")).toBe("gone");
      }, SPAWN_TIMEOUT_MS);

      test("when mktemp fails there is no file, nothing is written, and the host is still reported", async () => {
        const { calls, stdout, stderr } = await runWithCurlShim(
          `echo "file=[$FETCH_HOST_FILE]"; ( ${request}; note_fetch_rc 7; (exit 1) || report_on_exit ); sleep 1`,
          {
            cut: "preamble",
            prelude: "mktemp() { return 1; }",
            env: { NO_TELEMETRY: undefined, SHIM_TRACE: "*   Trying 1.2.3.4:443..." },
            settleMs: 5000,
          },
        );
        expect(stdout).toContain("file=[]");
        expect(stderr).not.toMatch(/No such file|Permission denied|unbound/);
        const posts = calls.filter((argv) => argv.includes("POST"));
        expect(posts).toHaveLength(1);
        const report = JSON.parse(curlDataArg(posts[0] as string[])) as Record<string, unknown>;
        // Same shell, so the variable carries it; only a subshell's request needs the file.
        expect(report.host).toBe("install.squirrelscan.com");
        expect(report.ip_family).toBe("v4");
      }, SPAWN_TIMEOUT_MS);

      test("when mktemp fails a request in a command substitution is lost quietly, not fatally", async () => {
        const { calls, stderr } = await runWithCurlShim(
          `v=$( ${request}; note_fetch_rc 7; true ); ( LAST_ERROR_MSG="Failed to fetch releases"; (exit 1) || report_on_exit ); sleep 1`,
          { cut: "preamble", prelude: "mktemp() { return 1; }", env: { NO_TELEMETRY: undefined }, settleMs: 5000 },
        );
        expect(stderr).not.toMatch(/No such file|Permission denied|unbound/);
        const posts = calls.filter((argv) => argv.includes("POST"));
        expect(posts).toHaveLength(1);
        expect("host" in (JSON.parse(curlDataArg(posts[0] as string[])) as Record<string, unknown>)).toBe(false);
      }, SPAWN_TIMEOUT_MS);
    });

    test("before any request, or for a code that is not a network failure, there is no host or family", async () => {
      const early = await post("( (exit 7) || report_on_exit ); sleep 1");
      expect("host" in early.report).toBe(false);
      expect("ip_family" in early.report).toBe(false);
      expect(early.probes).toHaveLength(0);
      const plain = await post(`( ${request}; (exit 1) || report_on_exit ); sleep 1`);
      expect("host" in plain.report).toBe(false);
      expect("ip_family" in plain.report).toBe(false);
    }, SPAWN_TIMEOUT_MS);

    test("the report is still one valid JSON object with the fields it always had", async () => {
      const { report } = await post(
        `( ${request}; (exit 7) || report_on_exit ); sleep 1`,
        { SHIM_TRACE: "*   Trying 1.2.3.4:443..." },
      );
      for (const key of ["script", "script_version", "channel", "os", "arch", "step", "exit_code", "error_line", "error_output"]) {
        expect(key in report).toBe(true);
      }
      expect(report.script_version).toBe("4");
    }, SPAWN_TIMEOUT_MS);
  });

  // #1681: a report is never sent with step `init`.
  describe("the step is always a named one (#1681)", () => {
    const stepOf = async (script: string) => {
      const { calls } = await runWithCurlShim(script, {
        cut: "preamble",
        env: { NO_TELEMETRY: undefined },
        settleMs: 5000,
      });
      const posts = calls.filter((argv) => argv.includes("POST"));
      expect(posts).toHaveLength(1);
      return (JSON.parse(curlDataArg(posts[0] as string[])) as Record<string, unknown>).step;
    };

    test("the observed payload (exit 7 before any step) now reports `startup`, not `init`", async () => {
      expect(await stepOf("( (exit 7) || report_on_exit ); sleep 1")).toBe("startup");
    }, SPAWN_TIMEOUT_MS);

    test("an empty step, or the old `init`, reads as `startup`", async () => {
      expect(await stepOf('report_error "" 1 "x" ""; sleep 1')).toBe("startup");
      expect(await stepOf('report_error init 1 "x" ""; sleep 1')).toBe("startup");
    }, SPAWN_TIMEOUT_MS);

    test("a named step is sent as it is", async () => {
      expect(await stepOf('report_error fetch_releases 7 "x" ""; sleep 1')).toBe("fetch_releases");
    }, SPAWN_TIMEOUT_MS);

    test("the script's default step is `startup`, and `init` is not a step anywhere in it", () => {
      expect(shellInstaller).toContain('CURRENT_STEP="startup"');
      expect(shellInstaller).not.toContain('CURRENT_STEP="init"');
      expect(shellInstaller).not.toMatch(/CURRENT_STEP="init/);
    });
  });

  test("every install.sh request site records its host", () => {
    expect(shellInstaller).toContain('note_fetch_host "$url"');
    expect(shellInstaller).toContain('note_fetch_host "${RELEASES_ENDPOINT}/${channel}"');
    expect(shellInstaller).toContain('note_fetch_host "$api_url"');
  });

  test("carries the release version bare, and libc on Linux", async () => {
    const { calls } = await runWithCurlShim(
      'INSTALLER_RELEASE_VERSION="v1.2.3"; report_error download_binary 1 "x" ""; sleep 1',
      { cut: "preamble", env: { NO_TELEMETRY: undefined }, settleMs: 5000 },
    );
    expect(calls).toHaveLength(1);
    const report = JSON.parse(curlDataArg(calls[0])) as Record<string, unknown>;
    expect(report.version).toBe("1.2.3");
    if (process.platform === "linux") {
      expect(["musl", "glibc"]).toContain(report.libc as string);
    } else {
      expect(report).not.toHaveProperty("libc");
    }
  }, SPAWN_TIMEOUT_MS);

  // detect_libc must be defined in the preamble, ahead of report_error's first
  // call: a missing function would silently report "glibc" for everyone.
  test("detect_libc is defined before the exit trap", () => {
    expect(INSTALLER_PREAMBLE).toContain("detect_libc() {");
  });

  test.skipIf(process.platform !== "linux")(
    "reports musl exactly when detect_libc says musl",
    async () => {
      const run = async (stub: string) => {
        const { calls } = await runWithCurlShim(
          `${stub}; report_error download_binary 1 "x" ""; sleep 1`,
          { cut: "preamble", env: { NO_TELEMETRY: undefined }, settleMs: 5000 },
        );
        expect(calls).toHaveLength(1);
        return (JSON.parse(curlDataArg(calls[0])) as Record<string, unknown>).libc;
      };
      expect(await run('detect_libc() { echo "-musl"; }')).toBe("musl");
      expect(await run('detect_libc() { echo ""; }')).toBe("glibc");
    },
    30_000,
  );

  describe("ensure_musl_runtime failure message", () => {
    const run = (prelude: string) =>
      runWithCurlShim("ensure_musl_runtime", {
        cut: "body",
        prelude: `ls() { return 1; }\napk() { :; }\n${prelude}`,
      });
    const noOpenssl =
      'command() { if [ "$1" = "-v" ] && [ "$2" = "openssl" ]; then return 1; fi; builtin command "$@"; }';
    const noSudo =
      'command() { if [ "$1" = "-v" ] && [ "$2" = "sudo" ]; then return 1; fi; builtin command "$@"; }';

    test("non-root with passwordless sudo: installs through sudo -n apk", async () => {
      const r = await run(`id() { echo 1000; }\nsudo() { :; }\n${noOpenssl}`);
      expect(r.code).toBe(0);
      expect(r.stderr).toContain("Installed");
    }, SPAWN_TIMEOUT_MS);

    test("non-root with sudo needing a password: names sudo apk add and links the install page", async () => {
      const r = await run(`id() { echo 1000; }\nsudo() { return 1; }\n${noOpenssl}`);
      expect(r.code).not.toBe(0);
      expect(r.stderr).toContain("sudo apk add libstdc++ openssl");
      expect(r.stderr).toContain("https://docs.squirrelscan.com/install");
      expect(r.stderr).toContain("Missing libstdc++");
    }, SPAWN_TIMEOUT_MS);

    test("root with libstdc++ present but no openssl: apk adds openssl only", async () => {
      const r = await runWithCurlShim("ensure_musl_runtime", {
        cut: "body",
        prelude: `ls() { return 0; }\nid() { echo 0; }\napk() { return 0; }\ncommand() { if [ "$1" = "-v" ] && [ "$2" = "openssl" ]; then return 1; fi; builtin command "$@"; }`,
      });
      expect(r.code).toBe(0);
      expect(r.stderr).toContain("Installed openssl");
      expect(r.stderr).not.toContain("libstdc++");
    }, SPAWN_TIMEOUT_MS);

    test("non-root without sudo: names plain apk add", async () => {
      const r = await run(`id() { echo 1000; }\n${noSudo}`);
      expect(r.code).not.toBe(0);
      expect(r.stderr).toContain("apk add libstdc++");
      expect(r.stderr).not.toContain("sudo apk add");
    }, SPAWN_TIMEOUT_MS);
  });

  test("omits version while it is not yet known", async () => {
    const { calls } = await runWithCurlShim('report_error check_deps 1 "x" ""; sleep 1', {
      cut: "preamble",
      env: { NO_TELEMETRY: undefined },
      settleMs: 5000,
    });
    expect(calls).toHaveLength(1);
    const report = JSON.parse(curlDataArg(calls[0])) as Record<string, unknown>;
    expect(report).not.toHaveProperty("version");
  }, SPAWN_TIMEOUT_MS);

  test("main records the pinned and the resolved version, in both installers", () => {
    expect(shellInstaller.split('INSTALLER_RELEASE_VERSION="${version#v}"')).toHaveLength(3);
    expect(powershellInstaller.split("$script:ReleaseVersion = $version -replace '^v', ''")).toHaveLength(3);
    expect(powershellInstaller).toContain('$payload["version"] = $script:ReleaseVersion');
  });
});

// curl follows a redirect from https to plain http by default and negotiates
// whatever TLS the local build still allows. The binary is checksum-verified
// against the manifest, but the metadata fetches and the bash re-exec have
// nothing but the transport behind them (#165).
describe.concurrent("install.sh curl transport hardening", () => {
  test("the flag set is defined once, with all four options", () => {
    expect(shellInstaller).toContain(
      "CURL_TLS_ARGS=(--proto '=https' --proto-redir '=https' --tlsv1.2 --max-redirs 3)",
    );
  });

  test("the POSIX-sh re-exec hardens its curl inline, above the array", () => {
    // This one runs under /bin/sh before the bash-only preamble that defines
    // CURL_TLS_ARGS, so it cannot use it and has to repeat the flags.
    expect(shellInstaller).toContain(
      `exec bash -c 'curl -fsSL --proto "=https" --proto-redir "=https" --tlsv1.2 --max-redirs 3 https://install.squirrelscan.com/install.sh | bash'`,
    );
  });

  test("every curl the script executes is hardened, and none escapes the scan", () => {
    const invocations = curlInvocations(shellInstaller);
    // The count is pinned only so a refactor that hides an EXISTING call site
    // from the scan fails instead of passing vacuously. It cannot notice a new
    // call site the scan is blind to; only the scan itself can. Seven today:
    // the fetcher, the release-signature fetch (repo#5032), both
    // release-metadata fetches, the failure-report POST, the IP family probe,
    // and the POSIX-sh re-exec.
    expect(invocations.map((found) => found.line)).toHaveLength(7);
    for (const { line, text } of invocations) {
      expect([line, missingHardening(shellInstaller, text)]).toEqual([line, []]);
    }
  });

  test.each([
    ["a path-qualified call", '/usr/bin/curl -fsSL http://evil.test/x'],
    ["a second call on the line", 'curl "${CURL_TLS_ARGS[@]}" "$u" || curl -fsSL http://evil.test'],
    ["a call after a probe", 'command -v curl >/dev/null && curl -fsSL http://evil.test'],
    ["a hardened array named elsewhere", 'echo "${CURL_TLS_ARGS[@]}"; curl -fsSL http://evil.test'],
  ])("the scan still catches %s", (_label, line) => {
    // Each of these slipped past an earlier draft of the scan. They are the
    // shapes a future edit is most likely to reintroduce, so they are pinned
    // here rather than left to the reviewer's eye.
    const invocations = curlInvocations(line);
    expect(invocations.length).toBeGreaterThan(0);
    expect(
      invocations.map((found) => missingHardening(shellInstaller, found.text)).flat(),
    ).not.toEqual([]);
  });

  test("the scan refuses an array whose later assignment drops the flags", () => {
    const script = [
      "CURL_TLS_ARGS=(--proto '=https' --proto-redir '=https' --tlsv1.2 --max-redirs 3)",
      'local args=("${CURL_TLS_ARGS[@]}" -fsSL)',
      'args=(-fsSL --proxy "$P")',
      'curl "${args[@]}" "$url"',
    ].join("\n");
    const [invocation] = curlInvocations(script);
    expect(missingHardening(script, invocation.text)).toHaveLength(4);
  });

  test("fetch_with_retry passes the flags to the real command", async () => {
    const { calls, code } = await runWithCurlShim(
      'out=$(mktemp); fetch_with_retry "https://example.test/manifest.json" "$out"; rm -f "$out"',
      { body: "{}" },
    );
    expect(code).toBe(0);
    expect(calls).toHaveLength(1);
    expect(missingFromArgv(calls[0])).toEqual([]);
    expect(calls[0]).toContain("https://example.test/manifest.json");
  }, SPAWN_TIMEOUT_MS);

  test("get_latest_version passes the flags on the release-metadata fetch", async () => {
    const { calls, stdout } = await runWithCurlShim("USE_JQ=false; get_latest_version stable", {
      body: '{"version": "1.2.3"}',
    });
    expect(stdout.trim()).toBe("v1.2.3");
    expect(calls).toHaveLength(1);
    expect(missingFromArgv(calls[0])).toEqual([]);
    expect(calls[0]).toContain("https://install.squirrelscan.com/releases/stable");
  }, SPAWN_TIMEOUT_MS);

  test("get_latest_version passes the flags on the GitHub API fallback too", async () => {
    // The fallback is the branch a corporate NAT hitting the R2 endpoint takes,
    // so it is the one least likely to be exercised by hand.
    const { calls, stdout } = await runWithCurlShim("USE_JQ=false; get_latest_version stable", {
      body: '[{"tag_name": "v1.2.3", "prerelease": false}]',
      failMatch: "/releases/stable",
    });
    expect(stdout.trim()).toBe("v1.2.3");
    expect(calls).toHaveLength(2);
    expect(calls.map(missingFromArgv)).toEqual([[], []]);
    expect(calls[1]).toContain(
      "https://api.github.com/repos/squirrelscan/squirrelscan/releases",
    );
  }, SPAWN_TIMEOUT_MS);

  test("the failure-report POST passes the flags from its detached subshell", async () => {
    const { calls } = await runWithCurlShim('report_error fetch_releases 1 "boom" ""; sleep 1', {
      cut: "preamble",
      env: { NO_TELEMETRY: undefined },
      settleMs: 5000,
    });
    expect(calls).toHaveLength(1);
    expect(missingFromArgv(calls[0])).toEqual([]);
    // The run goes to the dead endpoint (#3896); the production default is pinned in the script itself.
    expect(calls[0]).toContain(DEAD_ERROR_ENDPOINT);
    expect(shellInstaller).toContain(
      'ERROR_ENDPOINT="${SQUIRREL_ERROR_ENDPOINT:-https://install.squirrelscan.com/error}"',
    );
    // Same detached-POST shape as the two payload tests, so the same budget:
    // the script sleeps 1s and the harness can wait 5s more on a loaded runner.
  }, SPAWN_TIMEOUT_MS);

  // Everything above this point shims curl, so it would pass just as happily
  // with `--tlsv.1.2` in the array. Nothing else pre-merge would catch that:
  // `bash -n` does not know curl's options, and the install-test workflow runs
  // only on release and fetches install.sh from main, not from the tree under
  // test. So hand the flag set to the real curl once. No network: port 1 is
  // closed, exit 7 means the options parsed, exit 2 means one did not.
  test("the real curl on this machine accepts the flag set", async () => {
    const curl = Bun.which("curl");
    expect(curl).not.toBeNull();
    const dir = mkdtempSync(join(tmpdir(), "install-curl-flags-"));
    const sourced = join(dir, "installer.sh");
    await Bun.write(sourced, INSTALLER_BODY);
    try {
      const proc = Bun.spawn(
        [
          "bash",
          "-c",
          'source "$1"; curl "${CURL_TLS_ARGS[@]}" -sS -o /dev/null --max-time 5 https://127.0.0.1:1/x',
          "--",
          sourced,
        ],
        { stdout: "pipe", stderr: "pipe" },
      );
      const stderr = await new Response(proc.stderr).text();
      const code = await proc.exited;
      // The message names the offending option, so assert on it first: it is
      // the readable half of the failure. The exit code is the backstop.
      expect(stderr).not.toContain("is unknown");
      // 2 is curl's "failed to initialize", which is what a bad option exits.
      expect(code).not.toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, SPAWN_TIMEOUT_MS);
});

// A self install killed by a signal now finishes by hand: install.sh lays the
// release out itself (the binary never got to its trivial file work), then
// proves the installed binary runs. A binary that will not run reports under
// its own step with the paths already in place (#2023).
describe.concurrent("by-hand install after a killed self install (#2023)", () => {
  const scratch = () => {
    const dir = mkdtempSync(join(tmpdir(), "install-by-hand-"));
    return { dir, home: join(dir, "home"), bin: join(dir, "bin"), tmp: join(dir, "tmp") };
  };
  const fakeBinary = (dir: string, name: string, body: string) => {
    const path = join(dir, name);
    writeFileSync(path, `#!/bin/bash\n${body}\n`);
    chmodSync(path, 0o755);
    return path;
  };
  const versionOnly = 'if [ "$1" = "--version" ]; then echo "9.9.9"; exit 0; fi\nkill -9 $$';
  const alwaysKilled = "kill -9 $$";

  test("kill codes map to verify_binary_killed, everything else to verify_binary", async () => {
    const { stdout } = await runWithCurlShim(
      'for c in 137 143 0 1 126; do printf "%s=%s\\n" "$c" "$(verify_binary_step_for_code "$c")"; done',
      { cut: "preamble" },
    );
    expect(stdout.trim().split("\n")).toEqual([
      "137=verify_binary_killed",
      "143=verify_binary_killed",
      "0=verify_binary",
      "1=verify_binary",
      "126=verify_binary",
    ]);
  }, SPAWN_TIMEOUT_MS);

  test("place_release_by_hand lays the release out the way self install does", async () => {
    const { dir, home, bin } = scratch();
    try {
      mkdirSync(bin, { recursive: true });
      // A dangling link is what an upgrade over a pruned release leaves behind
      // (#132): it must be replaced, not tripped over.
      symlinkSync(join(dir, "gone"), join(bin, "squirrel"));
      const binary = fakeBinary(dir, "downloaded", versionOnly);
      const { stdout, code } = await runWithCurlShim(
        `place_release_by_hand "${binary}" v9.9.9 "${bin}"`,
        { cut: "preamble", env: { HOME: home } },
      );
      expect(code).toBe(0);
      const target = join(home, ".squirrel", "releases", "9.9.9", "squirrel");
      expect(stdout).toBe(target);
      expect(statSync(target).mode & 0o755).toBe(0o755);
      expect(readlinkSync(join(bin, "squirrel"))).toBe(target);
      const settings = JSON.parse(readFileSync(join(home, ".squirrel", "settings.json"), "utf8"));
      expect(settings).toEqual({ install_bin_dir: bin });
      expect(statSync(join(home, ".squirrel", "settings.json")).mode & 0o777).toBe(0o600);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, SPAWN_TIMEOUT_MS);

  test.each([
    ["without jq, value replaced", "false", '{\n  "channel": "beta",\n  "install_bin_dir": null\n}\n'],
    ["without jq, key inserted", "false", '{\n  "channel": "beta",\n  "telemetry": false\n}\n'],
    ["without jq, one-line file", "false", '{"channel":"beta","install_bin_dir":null}'],
    ["with jq", "true", '{"channel":"beta","install_bin_dir":"/old"}'],
  ])("record_install_bin_dir keeps existing settings (%s)", async (_name, useJq, existing) => {
    if (useJq === "true" && !Bun.which("jq")) return;
    const { dir, home } = scratch();
    // `&`, `#` and `$` are the characters a sed or ${var/../..} replacement
    // would give a meaning to (codex review); the recorded path must be verbatim.
    const bin = join(dir, "a&b#c$x");
    try {
      mkdirSync(join(home, ".squirrel"), { recursive: true });
      const settingsPath = join(home, ".squirrel", "settings.json");
      writeFileSync(settingsPath, existing);
      // Single-quoted for bash: the path carries a `$`.
      const { code, stderr } = await runWithCurlShim(
        `record_install_bin_dir "${settingsPath}" '${bin}'`,
        { cut: "preamble", env: { HOME: home, USE_JQ: useJq } },
      );
      expect(code).toBe(0);
      expect(stderr).not.toContain("Warning");
      const settings = JSON.parse(readFileSync(settingsPath, "utf8"));
      expect(settings.channel).toBe("beta");
      expect(settings.install_bin_dir).toBe(bin);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, SPAWN_TIMEOUT_MS);

  test("without jq, an empty object gains the key with no trailing comma", async () => {
    const { dir, home, bin } = scratch();
    try {
      mkdirSync(join(home, ".squirrel"), { recursive: true });
      const settingsPath = join(home, ".squirrel", "settings.json");
      writeFileSync(settingsPath, "{}\n");
      const { code } = await runWithCurlShim(`record_install_bin_dir "${settingsPath}" "${bin}"`, {
        cut: "preamble",
        env: { HOME: home, USE_JQ: "false" },
      });
      expect(code).toBe(0);
      expect(JSON.parse(readFileSync(settingsPath, "utf8"))).toEqual({ install_bin_dir: bin });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, SPAWN_TIMEOUT_MS);

  test("without jq, a recorded directory is left byte-for-byte alone", async () => {
    const { dir, home, bin } = scratch();
    try {
      mkdirSync(join(home, ".squirrel"), { recursive: true });
      const settingsPath = join(home, ".squirrel", "settings.json");
      // An escaped quote inside the value is what a naive regex stops at.
      const existing = '{"install_bin_dir":"/old\\"name","telemetry":false}';
      writeFileSync(settingsPath, existing);
      const { code, stderr } = await runWithCurlShim(
        `record_install_bin_dir "${settingsPath}" "${bin}"`,
        { cut: "preamble", env: { HOME: home, USE_JQ: "false" } },
      );
      expect(code).toBe(0);
      expect(stderr).toContain("already records an install directory");
      expect(readFileSync(settingsPath, "utf8")).toBe(existing);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, SPAWN_TIMEOUT_MS);

  test("a path that cannot be a plain JSON string is left unrecorded, not mangled", async () => {
    const { dir, home } = scratch();
    try {
      const settingsPath = join(home, ".squirrel", "settings.json");
      const { code, stderr } = await runWithCurlShim(
        `record_install_bin_dir "${settingsPath}" '${join(dir, 'we"ird')}'`,
        { cut: "preamble", env: { HOME: home } },
      );
      expect(code).toBe(0);
      expect(stderr).toContain("Not recording");
      expect(existsSync(settingsPath)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, SPAWN_TIMEOUT_MS);

  test("a binary that runs after the kill completes the install", async () => {
    const { dir, home, bin, tmp } = scratch();
    try {
      mkdirSync(tmp, { recursive: true });
      const binary = fakeBinary(dir, "downloaded", versionOnly);
      const { code, stdout, stderr, calls } = await runWithCurlShim(
        `TMPDIR_TO_CLEAN="${tmp}"; install_by_hand_and_verify "${binary}" v9.9.9 "${bin}" 137`,
        { env: { HOME: home } },
      );
      expect(code).toBe(0);
      expect(stdout).toContain("9.9.9");
      expect(stderr).toContain("killed by the system (exit 137, SIGKILL)");
      expect(stderr).toContain("Installed by hand");
      expect(readlinkSync(join(bin, "squirrel"))).toBe(
        join(home, ".squirrel", "releases", "9.9.9", "squirrel"),
      );
      // A completed install is not a failure: nothing is reported.
      expect(calls).toHaveLength(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, SPAWN_TIMEOUT_MS);

  test("a binary that cannot run reports under verify_binary_killed with the paths in place", async () => {
    const { dir, home, bin, tmp } = scratch();
    try {
      mkdirSync(tmp, { recursive: true });
      const binary = fakeBinary(dir, "downloaded", alwaysKilled);
      const { code, stderr, calls } = await runWithCurlShim(
        `TMPDIR_TO_CLEAN="${tmp}"; install_by_hand_and_verify "${binary}" v9.9.9 "${bin}" 137`,
        { env: { HOME: home, NO_TELEMETRY: undefined }, settleMs: 5000 },
      );
      expect(code).toBe(1);
      const target = join(home, ".squirrel", "releases", "9.9.9", "squirrel");
      // The files ARE installed; the message says where, and what to do that
      // is not "retry".
      expect(existsSync(target)).toBe(true);
      expect(stderr).toContain(`Binary: ${target}`);
      expect(stderr).toContain("squirrel --version");
      expect(stderr).toContain("https://app.squirrelscan.com");
      expect(stderr).not.toContain("Re-run this installer");
      expect(calls).toHaveLength(1);
      const report = JSON.parse(curlDataArg(calls[0])) as Record<string, unknown>;
      expect(report.step).toBe("verify_binary_killed");
      expect(report.exit_code).toBe(137);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, SPAWN_TIMEOUT_MS);

  // #2310. `bun build --compile` left the darwin binaries carrying a stale
  // ad-hoc signature, and macOS SIGKILLs those. The generic 137 text sent
  // those users off to add swap to a Mac that had plenty.
  const DARWIN = "is_darwin() { return 0; }; macos_product_version() { printf '15.6'; }; ";
  const NOT_DARWIN = "is_darwin() { return 1; }; ";

  test("on macOS a killed binary is blamed on the signature, not on memory", async () => {
    const { stdout } = await runWithCurlShim(
      `${DARWIN}binary_unrunnable_guidance 137 /r/squirrel /b/squirrel`,
    );
    expect(stdout).toContain("code signature being rejected");
    expect(stdout).toContain("security software");
    expect(stdout).toContain("macOS version: 15.6");
    // The one command that tells the two causes apart.
    expect(stdout).toContain("codesign --verify --strict '/r/squirrel'");
    expect(stdout).not.toContain("out-of-memory killer");
    expect(stdout).not.toContain("swapfile");
  }, SPAWN_TIMEOUT_MS);

  // The stubbed tests here would stay green if `is_darwin` or
  // `macos_product_version` themselves broke, so this shims what those two
  // read (`uname`, `sw_vers`) and runs the real helpers.
  const darwinShims = (productVersion: string | null): string => {
    const dir = mkdtempSync(join(tmpdir(), "install-darwin-shim-"));
    const uname = join(dir, "uname");
    writeFileSync(uname, "#!/bin/bash\ncase \"$1\" in\n  -m) printf 'arm64\\n' ;;\n  *) printf 'Darwin\\n' ;;\nesac\n");
    chmodSync(uname, 0o755);
    const swVers = join(dir, "sw_vers");
    // A Mac with no usable sw_vers is the case the version has to survive.
    writeFileSync(
      swVers,
      productVersion === null ? "#!/bin/bash\nexit 1\n" : `#!/bin/bash\nprintf '${productVersion}\\n'\n`,
    );
    chmodSync(swVers, 0o755);
    return dir;
  };

  test("the real helpers read a Mac off uname and sw_vers", async () => {
    const dir = darwinShims("26.1");
    try {
      const { stdout } = await runWithCurlShim(
        "binary_unrunnable_guidance 137 /r/squirrel /b/squirrel",
        { env: { PATH: `${dir}:${process.env.PATH ?? ""}` } },
      );
      expect(stdout).toContain("code signature being rejected");
      expect(stdout).toContain("macOS version: 26.1");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, SPAWN_TIMEOUT_MS);

  test("a Mac whose sw_vers fails still gets the signature guidance", async () => {
    const dir = darwinShims(null);
    try {
      const { stdout, code } = await runWithCurlShim(
        "binary_unrunnable_guidance 137 /r/squirrel /b/squirrel",
        { env: { PATH: `${dir}:${process.env.PATH ?? ""}` } },
      );
      expect(code).toBe(0);
      expect(stdout).toContain("code signature being rejected");
      expect(stdout).not.toContain("macOS version:");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, SPAWN_TIMEOUT_MS);

  test("the printed codesign command quotes a path with a space", async () => {
    const dir = darwinShims("26.1");
    try {
      const { stdout } = await runWithCurlShim(
        `${DARWIN}binary_unrunnable_guidance 137 "/r/my squirrel" /b/squirrel`,
        { env: { PATH: `${dir}:${process.env.PATH ?? ""}` } },
      );
      expect(stdout).toContain("codesign --verify --strict '/r/my squirrel'");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, SPAWN_TIMEOUT_MS);

  test("off macOS a killed binary still reads as the out-of-memory killer", async () => {
    const { stdout } = await runWithCurlShim(
      `${NOT_DARWIN}binary_unrunnable_guidance 137 /r/squirrel /b/squirrel`,
    );
    expect(stdout).toContain("out-of-memory killer");
    expect(stdout).toContain("swapfile");
    expect(stdout).not.toContain("code signature");
  }, SPAWN_TIMEOUT_MS);

  test("the darwin verify_binary_killed report carries the macOS version", async () => {
    const { dir, home, bin, tmp } = scratch();
    try {
      mkdirSync(tmp, { recursive: true });
      const binary = fakeBinary(dir, "downloaded", alwaysKilled);
      const { code, calls } = await runWithCurlShim(
        `${DARWIN}TMPDIR_TO_CLEAN="${tmp}"; install_by_hand_and_verify "${binary}" v9.9.9 "${bin}" 137`,
        { env: { HOME: home, NO_TELEMETRY: undefined }, settleMs: 5000 },
      );
      expect(code).toBe(1);
      expect(calls).toHaveLength(1);
      const report = JSON.parse(curlDataArg(calls[0])) as Record<string, unknown>;
      expect(report.step).toBe("verify_binary_killed");
      // The worker keeps a fixed set of fields, so the version has to ride in
      // the message, and the message keeps its HEAD when it is truncated.
      expect(report.error_line).toContain("macOS 15.6");
      expect(String(report.error_line).indexOf("macOS 15.6")).toBeLessThan(120);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, SPAWN_TIMEOUT_MS);
});

// --- release metadata validation (#167) ----------------------------------
describe.concurrent("release metadata validation (#167)", () => {
  test.each([
    ["v1.2.3", true],
    ["1.2.3-beta.1", true],
    ["1.2.3+build.7", true],
    [".", false],
    ["..", false],
    ["v..", false],
    ["../v1.2.3", false],
    ["v1.2.3/asset", false],
    ["v1.2.3?download=1", false],
    ["v1.2.3\n", false],
  ])("version %p is accepted: %p", async (version, accepted) => {
    const { code } = await runWithCurlShim(`valid_release_version ${JSON.stringify(version)}`);
    expect(code === 0).toBe(accepted);
  });

  test.each([
    ["squirrel-1.2.3-linux-x64", true],
    ["manifest.json", true],
    ["../squirrel", false],
    ["nested/squirrel", false],
    ["-squirrel", false],
  ])("filename %p is accepted: %p", async (filename, accepted) => {
    const { code } = await runWithCurlShim(`valid_release_filename ${JSON.stringify(filename)}`);
    expect(code === 0).toBe(accepted);
  });

  test("rejects invalid URL metadata before invoking curl", async () => {
    const invalidVersion = await runWithCurlShim(
      'fetch_release_asset "../v1.2.3" manifest.json /tmp/unused manifest',
    );
    expect(invalidVersion.code).toBe(1);
    expect(invalidVersion.calls).toHaveLength(0);
    expect(invalidVersion.stderr).toContain("Invalid release version");

    const invalidFilename = await runWithCurlShim(
      'fetch_release_asset v1.2.3 "../squirrel" /tmp/unused binary',
    );
    expect(invalidFilename.code).toBe(1);
    expect(invalidFilename.calls).toHaveLength(0);
    expect(invalidFilename.stderr).toContain("Invalid release asset filename");
  });

  test("rejects an invalid manifest checksum before downloading the binary", async () => {
    const manifest =
      '{"version":"1.2.3","binaries":{"linux-x64":{"filename":"squirrel-linux-x64","sha256":"not-a-sha256"}}}';
    const { calls, code, stderr } = await runWithCurlShim(
      "USE_JQ=true; download_and_install v1.2.3 linux-x64 /tmp/squirrel-invalid-sha-bin",
      { body: manifest },
    );
    expect(code).toBe(1);
    expect(calls).toHaveLength(1);
    expect(stderr).toContain("Invalid SHA256 in release manifest");
  });

  test("compares valid SHA256 values case-insensitively", async () => {
    const lower = "ab".repeat(32);
    const upper = lower.toUpperCase();
    const manifest = JSON.stringify({
      version: "1.2.3",
      binaries: { "linux-x64": { filename: "squirrel-linux-x64", sha256: upper } },
    });
    const script = `
      fetch_release_asset() {
        if [ "$2" = manifest.json ]; then
          printf '%s' ${JSON.stringify(manifest)} > "$3"
        else
          printf '#!/bin/bash\\nexit 1\\n' > "$3"
        fi
        DOWNLOAD_SOURCE=github.com
      }
      compute_sha256() { printf '%s' ${JSON.stringify(lower)}; }
      USE_JQ=true
      download_and_install v1.2.3 linux-x64 /tmp/squirrel-uppercase-sha-bin
    `;
    const { code, stderr } = await runWithCurlShim(script);
    expect(code).toBe(1); // the synthetic binary fails after checksum verification
    expect(stderr).toContain(`Checksum verified: ${lower.slice(0, 16)}...`);
    expect(stderr).not.toContain("Checksum mismatch");
  });
});

// --- the mirror fallback (#2064) ------------------------------------------
// GitHub release-asset URLs redirect to release-assets.githubusercontent.com,
// which some networks cannot reach. Every asset now has a second source at
// install.squirrelscan.com/dl.
describe.concurrent("release asset download falls back to the mirror (#2064)", () => {
  const GITHUB_ASSET =
    "https://github.com/squirrelscan/squirrelscan/releases/download/v1.2.3/squirrel-1.2.3-linux-x64";
  const MIRROR_ASSET =
    "https://install.squirrelscan.com/dl/v1.2.3/squirrel-1.2.3-linux-x64";
  const fetchAsset =
    'out=$(mktemp); fetch_release_asset v1.2.3 squirrel-1.2.3-linux-x64 "$out" binary; rc=$?; cat "$out"; rm -f "$out"; exit $rc';
  const GITHUB_MANIFEST =
    "https://github.com/squirrelscan/squirrelscan/releases/download/v1.2.3/manifest.json";
  const MANIFEST = '{"version":"1.2.3","binaries":{"linux-x64":{"filename":"f","sha256":"s"}}}';
  const HTML = "<!DOCTYPE html><html><body>Sign in to continue</body></html>";

  test("GitHub is tried first and the mirror is not touched when it answers", async () => {
    const { calls, code, stdout } = await runWithCurlShim(fetchAsset, { body: "BYTES" });
    expect(code).toBe(0);
    expect(stdout).toContain("BYTES");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain(GITHUB_ASSET);
  });

  test("a blocked github.com is followed by the mirror, and the bytes still arrive", async () => {
    const { calls, code, stdout, stderr } = await runWithCurlShim(fetchAsset, {
      body: "BYTES",
      failMatch: "github.com",
    });
    expect(code).toBe(0);
    expect(stdout).toContain("BYTES");
    // Three attempts at GitHub (fetch_with_retry), then the mirror answers.
    expect(calls.filter((argv) => argv.includes(GITHUB_ASSET))).toHaveLength(3);
    expect(calls[calls.length - 1]).toContain(MIRROR_ASSET);
    expect(stderr).toContain("trying install.squirrelscan.com");
  }, 30_000);

  test("the mirror leg is hardened like every other curl", async () => {
    const { calls } = await runWithCurlShim(fetchAsset, {
      body: "BYTES",
      failMatch: "github.com",
    });
    expect(calls.map(missingFromArgv)).toEqual(calls.map(() => []));
  }, 30_000);

  test("SQUIRREL_FORCE_MIRROR skips github.com entirely", async () => {
    const { calls, code } = await runWithCurlShim(fetchAsset, {
      body: "BYTES",
      env: { SQUIRREL_FORCE_MIRROR: "1" },
    });
    expect(code).toBe(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain(MIRROR_ASSET);
    // The exact URL, not a "github.com" substring: fetch_release_asset builds
    // only this one GitHub URL, so its absence is the whole claim, and a
    // substring host test is the shape of a real sanitiser bug elsewhere.
    expect(calls.flat()).not.toContain(GITHUB_ASSET);
  });

  test.each([
    ["", false],
    ["0", false],
    ["false", false],
    ["FALSE", false],
    ["  ", false],
    ["1", true],
    ["true", true],
    ["yes", true],
  ])("SQUIRREL_FORCE_MIRROR=%p enables the mirror-only path: %p", async (value, expected) => {
    // Value semantics, not presence: a stray empty assignment in a profile must
    // not silently reroute every install (SQUIRREL_NO_UPDATE reads the same).
    const { code } = await runWithCurlShim("force_mirror_enabled", {
      env: { SQUIRREL_FORCE_MIRROR: value },
    });
    expect(code === 0).toBe(expected);
  });

  test("SQUIRREL_DOWNLOAD_ENDPOINT redirects the mirror leg", async () => {
    const { calls } = await runWithCurlShim(fetchAsset, {
      body: "BYTES",
      env: {
        SQUIRREL_FORCE_MIRROR: "1",
        SQUIRREL_DOWNLOAD_ENDPOINT: "https://mirror.test/dl",
      },
    });
    expect(calls[0]).toContain("https://mirror.test/dl/v1.2.3/squirrel-1.2.3-linux-x64");
  });

  test("both sources failing leaves both URLs for the report", async () => {
    const { code, stdout } = await runWithCurlShim(
      'out=$(mktemp); fetch_release_asset v1.2.3 squirrel-1.2.3-linux-x64 "$out" binary || true; rm -f "$out"; download_failure_output',
      { body: "BYTES", failMatch: "http" },
    );
    expect(code).toBe(0);
    expect(stdout).toContain(`tried ${GITHUB_ASSET} (failed)`);
    expect(stdout).toContain(`tried ${MIRROR_ASSET} (failed)`);
  }, 30_000);

  test("a secret anywhere in the mirror URL is gone before it is shown or reported", async () => {
    // SQUIRREL_DOWNLOAD_ENDPOINT is user-supplied and a token can hide in the
    // userinfo, the query or the fragment. The report scrubber strips home
    // paths and clamps length; it knows nothing about URL structure.
    const { stdout } = await runWithCurlShim(
      'DOWNLOAD_URL_GITHUB="https://github.com/x/y"; DOWNLOAD_URL_MIRROR="https://alice:dummy-secret@mirror.test/dl/a?token=querysecret#fragsecret"; download_failure_output; download_failure_guidance a binary /tmp/bin',  // pragma: allowlist secret -- a synthetic credential is the input under test
    );
    for (const secret of ["dummy-secret", "querysecret", "fragsecret"]) {
      expect(stdout).not.toContain(secret);
    }
    // Still enough to tell which host was tried, which is why we carry it.
    expect(stdout).toContain("https://mirror.test/dl/a");
  });

  test("the telemetry payload itself carries no part of a credentialed endpoint", async () => {
    // The helper being clean is not the claim; what leaves the machine is.
    const { calls } = await runWithCurlShim(
      'CURRENT_STEP=download_binary; DOWNLOAD_URL_GITHUB="https://github.com/x/y"; DOWNLOAD_URL_MIRROR="https://u:pw@host/x?token=y#z"; report_error download_binary 1 "$(download_failure_report_line binary)" "$(download_failure_output)"; sleep 1',  // pragma: allowlist secret -- a synthetic credential is the input under test
      { env: { NO_TELEMETRY: undefined }, settleMs: 5000 },
    );
    const payload = calls[0]?.[calls[0].indexOf("--data") + 1] ?? "";
    expect(payload).not.toBe("");
    for (const secret of ["pw@", "token=y", "#z"]) {
      expect(payload).not.toContain(secret);
    }
    expect(payload).toContain("https://host/x");
    expect(JSON.parse(payload).step).toBe("download_binary");
  }, 15_000);

  test("redaction leaves an ordinary URL and an @ in the path alone", async () => {
    const { stdout } = await runWithCurlShim(
      'redact_url "https://install.squirrelscan.com/dl/v1/a"; echo; redact_url "https://host/p@th/a"',
    );
    expect(stdout.trim().split("\n")).toEqual([
      "https://install.squirrelscan.com/dl/v1/a",
      "https://host/p@th/a",
    ]);
  });

  test("the printed recipe survives a bin dir with a space, a quote and a dollar", async () => {
    // The recipe is meant to be copy-pasted, so it has to be valid shell for
    // the path this run actually resolved.
    const { stdout } = await runWithCurlShim(
      `download_failure_guidance asset binary "/tmp/Test User/it's \\$weird/bin"`,
    );
    const recipe = stdout.split("\n").find((l) => l.includes("mv asset")) ?? "";
    expect(recipe).toContain(`mkdir -p '/tmp/Test User/it'\\''s $weird/bin'`);
    // Round-trip it: eval must reproduce exactly one argument.
    const check = await runWithCurlShim(
      `set -- ${recipe.slice(recipe.indexOf("mv asset") + "mv asset ".length)}; echo "$#"; echo "$1"`,
    );
    expect(check.stdout.trim().split("\n")).toEqual([
      "1",
      "/tmp/Test User/it's $weird/bin/squirrel",
    ]);
  });

  test("a skipped GitHub leg is reported as skipped, not failed", async () => {
    const { stdout } = await runWithCurlShim(
      'DOWNLOAD_URL_GITHUB="https://github.com/x/y"; DOWNLOAD_URL_MIRROR="https://m.test/dl/a"; download_failure_output',
      { env: { SQUIRREL_FORCE_MIRROR: "1" } },
    );
    expect(stdout).toContain("skipped https://github.com/x/y (SQUIRREL_FORCE_MIRROR)");
    expect(stdout).toContain("tried https://m.test/dl/a (failed)");
    expect(stdout).not.toContain("tried https://github.com/x/y (failed)");
  });

  test("the reported line names the escape hatch, and changes when it is already set", async () => {
    const normal = await runWithCurlShim("download_failure_report_line binary");
    expect(normal.stdout).toContain("SQUIRREL_FORCE_MIRROR=1");
    const forced = await runWithCurlShim("download_failure_report_line binary", {
      env: { SQUIRREL_FORCE_MIRROR: "1" },
    });
    expect(forced.stdout).toContain("github.com was skipped");
    expect(forced.stdout).not.toContain("retry with SQUIRREL_FORCE_MIRROR=1");
  });

  test("the reported line names both hosts and stays inside ERROR_LINE_MAX", async () => {
    // Two full asset URLs are ~170 chars and would be truncated out of
    // error_line, so the hosts go there and the URLs ride in error_output.
    const { stdout } = await runWithCurlShim(
      'download_failure_report_line binary; echo "MAX=$ERROR_LINE_MAX"',
    );
    const [line, max] = stdout.trim().split("\n");
    expect(line).toContain("github.com");
    expect(line).toContain("install.squirrelscan.com");
    expect(line.length).toBeLessThanOrEqual(Number(max.replace("MAX=", "")));
  });

  test("the retry recipe puts the flag on the bash side of the pipe", async () => {
    // `VAR=1 curl … | bash` sets VAR for curl, not for the bash that runs the
    // script, so the recipe would be a no-op written that way.
    const { stdout } = await runWithCurlShim(
      'download_failure_guidance squirrel-1.2.3-linux-x64 binary /home/u/.local/bin',
    );
    expect(stdout).toContain(
      "curl -fsSL https://install.squirrelscan.com | SQUIRREL_FORCE_MIRROR=1 bash",
    );
    expect(stdout).not.toMatch(/SQUIRREL_FORCE_MIRROR=1\s+curl/);
  });

  test("the by-hand recipe is offered for a binary and withheld for a manifest", async () => {
    // Telling someone to mv a manifest.json to <bin>/squirrel is worse than
    // saying nothing.
    const binary = await runWithCurlShim(
      'download_failure_guidance squirrel-1.2.3-linux-x64 binary /home/u/.local/bin',
    );
    expect(binary.stdout).toContain(
      "mv squirrel-1.2.3-linux-x64 '/home/u/.local/bin/squirrel'",
    );

    const manifest = await runWithCurlShim(
      'download_failure_guidance manifest.json manifest /home/u/.local/bin',
    );
    expect(manifest.stdout).not.toContain("mv manifest.json");
    expect(manifest.stdout).toContain("Allowlist github.com or install.squirrelscan.com");
  });

  test("guidance says github was skipped rather than printing a URL it never tried", async () => {
    const { stdout } = await runWithCurlShim(
      'download_failure_guidance squirrel-1.2.3-linux-x64 binary /home/u/.local/bin',
      { env: { SQUIRREL_FORCE_MIRROR: "1" } },
    );
    expect(stdout).toContain("skipped (SQUIRREL_FORCE_MIRROR is set)");
    expect(stdout).not.toContain("If github.com is blocked on this network");
  });

  test("both download steps go through the two-source helper, not a bare GitHub URL", () => {
    // A call site that reconstructs the GitHub URL by hand would silently lose
    // the fallback, and nothing else here would notice.
    expect(shellInstaller).toContain(
      'fetch_release_asset "$version" "manifest.json" "$tmpdir/manifest.json" "manifest"',
    );
    expect(shellInstaller).toContain(
      'fetch_release_asset "$version" "$filename" "$tmpdir/squirrel" "binary"',
    );
    const downloadUrls = shellInstaller.match(/https:\/\/github\.com\/\$\{REPO\}\/releases\/download/g);
    expect(downloadUrls).toHaveLength(1); // only the one inside fetch_release_asset
  });

  test("a 200 carrying HTML is a failed source, not a manifest", async () => {
    // A captive portal, a proxy error page and an index-for-every-path bucket
    // all return HTML with a 200. Before this, that reached jq, which died, and
    // `set -e` took the script down with an empty report: exit 5, no message,
    // no URLs.
    const html = "<!DOCTYPE html><html><body>Sign in to continue</body></html>";
    const { code, stderr } = await runWithCurlShim(
      'USE_JQ=true; out=$(mktemp); fetch_release_asset v1.2.3 manifest.json "$out" manifest manifest_looks_valid; rc=$?; rm -f "$out"; exit $rc',
      { body: html },
    );
    expect(code).not.toBe(0);
    expect(stderr).toContain("returned something that is not a manifest");
  }, 30_000);

  test.each([
    ["an HTML page", "<!DOCTYPE html><html><body>hi</body></html>", false],
    ["an empty body", "", false],
    ["valid JSON that is not a manifest", '{"message":"Not Found"}', false],
    ["a JSON array", "[]", false],
    ["a real manifest", '{"version":"1.2.3","binaries":{"linux-x64":{"filename":"f","sha256":"s"}}}', true],
  ])("manifest_looks_valid rejects %s", async (_name, body, expected) => {
    const { code } = await runWithCurlShim(
      `USE_JQ=true; f=$(mktemp); printf '%s' ${JSON.stringify(body)} > "$f"; manifest_looks_valid "$f"; rc=$?; rm -f "$f"; exit $rc`,
    );
    expect(code === 0).toBe(expected);
  });

  test("manifest_looks_valid agrees with itself without jq", async () => {
    // The grep fallback is the path a machine without jq takes, and it is the
    // one nobody exercises by hand.
    const real = '{"version":"1.2.3","binaries":{"linux-x64":{"filename":"f","sha256":"s"}}}';
    const html = "<!DOCTYPE html><html><body>hi</body></html>";
    const run = (body: string) =>
      runWithCurlShim(
        `USE_JQ=false; f=$(mktemp); printf '%s' ${JSON.stringify(body)} > "$f"; manifest_looks_valid "$f"; rc=$?; rm -f "$f"; exit $rc`,
      );
    expect((await run(real)).code).toBe(0);
    expect((await run(html)).code).not.toBe(0);
  });

  test("a GitHub 200 carrying HTML falls through to the mirror's real manifest", async () => {
    // The recovery half, with GitHub actually SERVING the HTML rather than
    // failing at transport: a 200 is the whole point of the scenario.
    const { calls, code, stdout, stderr } = await runWithCurlShim(
      'USE_JQ=true; out=$(mktemp); fetch_release_asset v1.2.3 manifest.json "$out" manifest manifest_looks_valid; rc=$?; cat "$out"; rm -f "$out"; echo "SOURCE=$DOWNLOAD_SOURCE"; exit $rc',
      { body: MANIFEST, altMatch: "github.com", altBody: HTML },
    );
    expect(code).toBe(0);
    // GitHub answered 200, so the only reason we moved on is the content check.
    // Exact URL, not a host substring: one attempt, no retry, then the mirror.
    expect(calls.filter((argv) => argv.includes(GITHUB_MANIFEST))).toHaveLength(1);
    expect(calls[calls.length - 1]).toContain(
      "https://install.squirrelscan.com/dl/v1.2.3/manifest.json",
    );
    expect(stderr).toContain("github.com returned something that is not a manifest");
    expect(stdout).toContain("SOURCE=install.squirrelscan.com");
    expect(stdout).toContain('"binaries"');
  }, 30_000);

  test("HTML from both sources ends at the actionable error, not a parse crash", async () => {
    // Before the content check this exited 5 on a jq parse error with an empty
    // report. It has to exit through error() with both URLs instead.
    const { code, stdout } = await runWithCurlShim(
      'USE_JQ=true; out=$(mktemp); fetch_release_asset v1.2.3 manifest.json "$out" manifest manifest_looks_valid || { download_failure_output; echo "EXHAUSTED"; }; rm -f "$out"',
      { body: HTML },
    );
    expect(code).toBe(0);
    expect(stdout).toContain("EXHAUSTED");
    expect(stdout).toContain("tried https://github.com/");
    expect(stdout).toContain("tried https://install.squirrelscan.com/dl/");
  }, 30_000);

  test("the whole download step exits through error(), not a jq parse crash", async () => {
    // The end-to-end shape of the bug. Before the content check this exited 5
    // with `jq: parse error` and nothing else; now it exits 1 from error(),
    // which is what carries the message and both URLs to the report.
    // error() calls `exit`, which ends the sourced shell, so the exit code IS
    // the assertion here.
    const { code, stdout, stderr } = await runWithCurlShim(
      'USE_JQ=true; download_and_install v1.2.3 linux-x64 /tmp/lane-c-bin',
      { body: HTML },
    );
    const out = `${stdout}${stderr}`;
    expect(code).toBe(1);
    expect(out).not.toContain("parse error");
    expect(out).toContain("Failed to download the manifest from github.com and install.squirrelscan.com");
    expect(out).toContain("https://install.squirrelscan.com/dl/v1.2.3/manifest.json");
  }, 30_000);

  test("the GitHub path prints nothing new, so its output stays byte-identical", async () => {
    // Only a mirror download announces where it came from. Almost every install
    // takes the GitHub path and must look exactly as it did before.
    const { stdout, stderr } = await runWithCurlShim(
      'download_and_install_source_line() { :; }; fetch_release_asset v1.2.3 f "$(mktemp)" binary; echo "SOURCE=$DOWNLOAD_SOURCE"',
      { body: "BYTES" },
    );
    expect(`${stdout}${stderr}`).toContain("SOURCE=github.com");
    expect(`${stdout}${stderr}`).not.toContain("Downloaded from");
  });

  test("the source line is emitted only for the mirror", () => {
    // Guard the call site itself: the announcement lives behind the condition.
    expect(shellInstaller).toContain('if [ "$DOWNLOAD_SOURCE" != "github.com" ]; then');
    const announce = shellInstaller.match(/info "Downloaded from \$\{DOWNLOAD_SOURCE\}"/g);
    expect(announce).toHaveLength(1);
    expect(powershellInstaller).toContain('if ($script:DownloadSource -ne "github.com") {');
  });

  test("CI probes for pwsh instead of declaring it as the shell", () => {
    // `shell: pwsh` is resolved before the step's command runs, so on a runner
    // without pwsh the step dies with a shell-not-found error that reads like an
    // installer bug. Probing from bash degrades to a skip.
    expect(ciWorkflow).not.toContain("shell: pwsh\n");
    expect(ciWorkflow).toContain("if ! command -v pwsh > /dev/null 2>&1; then");
    expect(ciWorkflow).toContain("::notice::pwsh is not available on this runner");
    expect(ciWorkflow).toContain("pwsh -NoProfile -File ./scripts/install-ps-contract.test.ps1");
  });

  test("the ps1 contract script parses the whole installer, not just the part it runs", () => {
    // It dot-sources only the text above `Main`, so a syntax error past that
    // point would otherwise ship unseen.
    expect(powershellContract).toContain("Parser]::ParseFile(");
    expect(powershellContract).toContain("$parseErrors");
  });

  test("both installers ship the same mirror env vars", () => {
    for (const script of [shellInstaller, powershellInstaller]) {
      expect(script).toContain("SQUIRREL_FORCE_MIRROR");
      expect(script).toContain("SQUIRREL_DOWNLOAD_ENDPOINT");
      expect(script).toContain("https://install.squirrelscan.com/dl");
    }
  });

  test("ps1 routes both downloads through the two-source helpers", () => {
    expect(powershellInstaller).toContain(
      'Get-ReleaseAssetJson -Version $Version -Asset "manifest.json" -Label "manifest"',
    );
    expect(powershellInstaller).toContain(
      'Get-ReleaseAsset -Version $Version -Asset $filename -OutFile $binaryPath -Label "binary"',
    );
    // No call site may rebuild a GitHub download URL outside Get-DownloadSources.
    const downloadUrls = powershellInstaller.match(
      /"https:\/\/github\.com\/\$Repo\/releases\/download/g,
    );
    expect(downloadUrls).toHaveLength(1);
  });

  test("ps1 guards the script-scope bin dir against a missing LOCALAPPDATA", () => {
    // Join-Path throws on a null Path, and at script scope under
    // $ErrorActionPreference = "Stop" that kills the installer on line one,
    // before the banner, in any environment without LOCALAPPDATA.
    expect(powershellInstaller).toContain("$script:InstallBinDir = if ($env:LOCALAPPDATA) {");
    expect(powershellInstaller).not.toMatch(
      /\$script:InstallBinDir = Join-Path \$env:LOCALAPPDATA/,
    );
  });

  test("ps1 deletes a partial download before trying the next source", () => {
    // Invoke-WebRequest -OutFile leaves the partial file behind, and the mirror
    // leg would then be asked to overwrite it.
    expect(powershellInstaller).toContain(
      "if (Test-Path $OutFile) { Remove-Item -Path $OutFile -Force -ErrorAction SilentlyContinue }",
    );
  });
});

// --- release manifest fetch failures are diagnosable (repo#1595) ----------
// A curl stand-in that answers each endpoint with a chosen exit code and HTTP status, in the shape
// `-w '\n@@status:%{http_code}'` produces.
const fetchShim = (primary: string, fallback: string) => `
curl() {
  local url="" a
  for a in "$@"; do url="$a"; done
  case "$url" in
    *api.github.com*) ${fallback} ;;
    *) ${primary} ;;
  esac
}
`;

describe.concurrent("release manifest fetch failure message (repo#1595)", () => {
  const run = (primary: string, fallback: string) =>
    runWithCurlShim("USE_JQ=false; get_latest_version stable", {
      prelude: fetchShim(primary, fallback),
    });

  test("both endpoints unreachable: names each host and curl exit code, says network, gives the manual URL", async () => {
    const { code, stderr } = await run("return 7", "return 7");
    expect(code).toBe(1);
    expect(stderr).toContain(
      "Cannot reach the release servers (install.squirrelscan.com: curl exit 7; api.github.com: curl exit 7)",
    );
    expect(stderr).toContain("https://github.com/squirrelscan/squirrelscan/releases");
  });

  test("an HTTP error is reported with its status and called unusable, not a network failure", async () => {
    const { code, stderr } = await run(
      "printf '\\n@@status:503'; return 22",
      "printf '\\n@@status:403'; return 22",
    );
    expect(code).toBe(1);
    expect(stderr).toContain(
      "The release endpoints returned something unusable (install.squirrelscan.com: HTTP 503 (curl exit 22); api.github.com: HTTP 403 (curl exit 22))",
    );
    expect(stderr).not.toContain("Cannot reach");
  });

  test("a 200 without release data is unusable and still reaches error_line", async () => {
    const { code, stderr } = await run(
      "printf '<html></html>\\n@@status:200'",
      "printf '[]\\n@@status:200'",
    );
    expect(code).toBe(1);
    expect(stderr).toContain("install.squirrelscan.com: HTTP 200 but no usable release data");
    expect(stderr).toContain("api.github.com: HTTP 200 but no usable release data");
  });

  test("both endpoints answering 200 with a captive-portal page name both outcomes, not 'No stable releases'", async () => {
    for (const jq of ["false", "true"]) {
      if (jq === "true" && !Bun.which("jq")) continue;
      const { code, stderr } = await runWithCurlShim(`USE_JQ=${jq}; get_latest_version stable`, {
        prelude: fetchShim(
          "printf '<html>login</html>\\n@@status:200'",
          "printf '<html>login</html>\\n@@status:200'",
        ),
      });
      expect(code).toBe(1);
      expect(stderr).toContain(
        "The release endpoints returned something unusable (install.squirrelscan.com: HTTP 200 but no usable release data; api.github.com: HTTP 200 but no usable release data)",
      );
      expect(stderr).not.toContain("No stable releases");
    }
  });

  test.skipIf(!Bun.which("jq"))("a real release list with no stable release still returns empty for the caller", async () => {
    const { code, stdout, stderr } = await runWithCurlShim("USE_JQ=true; get_latest_version stable", {
      prelude: fetchShim(
        "return 7",
        'printf \'[{"tag_name": "v1.0.0-beta.1", "prerelease": true}]\\n@@status:200\'',
      ),
    });
    expect(code).toBe(0);
    expect(stdout.trim()).toBe("");
    expect(stderr).not.toContain("something unusable");
  });

  // GitHub's list is large and spread over many lines. A `printf | grep -q` check under pipefail
  // dies of SIGPIPE (141) once grep exits at its first match, which would call a real list
  // "unusable"; the list here is well past a 64 KB pipe buffer with tag_name on the first line.
  test.skipIf(!Bun.which("jq"))("a large multi-line release list with no stable release is not called unusable", async () => {
    const pad = "x".repeat(200);
    const { code, stdout, stderr } = await runWithCurlShim("USE_JQ=true; get_latest_version stable", {
      prelude: fetchShim(
        "return 7",
        `printf '[\\n{"tag_name": "v1.0.0-beta.0", "prerelease": true}'; for i in $(seq 1 1000); do printf ',\\n{"tag_name": "v1.0.0-beta.%s", "prerelease": true, "body": "${pad}"}' "$i"; done; printf '\\n]\\n@@status:200'`,
      ),
    });
    expect(code).toBe(0);
    expect(stdout.trim()).toBe("");
    expect(stderr).not.toContain("something unusable");
  });

  test("a custom releases endpoint is reported as custom, never by its name", async () => {
    const { stderr } = await runWithCurlShim("USE_JQ=false; get_latest_version stable", {
      prelude: fetchShim("return 6", "return 6"),
      env: { SQUIRREL_RELEASES_ENDPOINT: "https://mirror.corp.example/releases" },
    });
    expect(stderr).toContain("custom: curl exit 6");
    expect(stderr).not.toContain("corp.example");
  });

  test("a good primary answer still returns the version", async () => {
    const { code, stdout } = await run(
      'printf \'{"version":"1.2.3"}\\n@@status:200\'',
      "return 7",
    );
    expect(code).toBe(0);
    expect(stdout.trim()).toBe("v1.2.3");
  });
});
