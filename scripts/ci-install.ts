/**
 * Install dependencies with a bound on registry/network hangs.
 *
 * Usage: bun scripts/ci-install.ts [bun ci arguments]
 *        bun scripts/ci-install.ts --image [bun install arguments]
 *
 * Images use frozen-lockfile installs, preserving production and filter flags.
 * The helper needs only Bun and the workspace manifests, including outside CI.
 *
 * The CI runner gets two minutes per attempt. Image mode has no deadline unless
 * INSTALL_LIMIT_SECONDS is explicitly set (CI builds pass 120 as a build arg).
 * Only a stalled CI install is retried, once,
 * after removing root and workspace node_modules. The Bun cache stays intact.
 *
 * This repeats dependency installation, never a test or consumer check.
 * Frozen workspace/image installs retain bun.lock; an external consumer
 * retains its manifest, dependency policy and any generated lockfile.
 * A deterministic install failure is not retried.
 */
import { readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { Glob } from "bun";

const root = join(import.meta.dir, "..");

// Warm-cache installs take ~2–5 s; healthy cold registry installs took at most
// ~22 s across 480 recent CI installs. These observations bound CI only:
// operators on slower networks can legitimately take much longer.
// 38 uncached image installs across eight green CI runs on 2026-12-02:
// p50 7.8 s, p95 12.9 s, max 16.2 s, so CI images use the same bound.
// Eight packed-consumer installs: p50 1.50 s, p95/max 5.60 s (including
// post-install isolation checks), so the CI external consumer uses this bound.
export const INSTALL_LIMIT_MS = 2 * 60 * 1000;

export const imageInstallLimit = (seconds = process.env.INSTALL_LIMIT_SECONDS): number | null => {
  if (seconds === undefined || seconds === "") return null;
  if (
    !/^\d+$/.test(seconds) ||
    !Number.isSafeInteger(Number(seconds)) ||
    Number(seconds) <= 0 ||
    Number(seconds) > Math.floor(0x7fffffff / 1000)
  ) {
    throw new Error("INSTALL_LIMIT_SECONDS must be empty or an integer from 1 to 2147483 (the timer limit)");
  }
  return Number(seconds) * 1000;
};

const scheduleTimer = (callback: () => void, ms: number): (() => void) => {
  const timer = setTimeout(callback, ms);
  return () => clearTimeout(timer);
};

const cleanNodeModules = async (cwd: string) => {
  const manifest: { workspaces?: { packages: string[] } } = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8"));
  // Images copy this file alone, so it expands the workspace patterns itself.
  const workspaces = (manifest.workspaces?.packages ?? []).flatMap((pattern) => [...new Glob(pattern).scanSync({ cwd, onlyFiles: false })]);
  await Promise.all([".", ...workspaces].map((path) => rm(join(cwd, path, "node_modules"), { recursive: true, force: true })));
};

export const install = async ({
  command = Bun.argv[2] === "--image" ? ["bun", "install", "--frozen-lockfile", ...Bun.argv.slice(3)] : ["bun", "ci", ...Bun.argv.slice(2)],
  limitMs = INSTALL_LIMIT_MS,
  retryStall = true,
  killAfterMs = 10_000,
  cwd = root,
  env = process.env,
  captureOutput = false,
  clean = () => cleanNodeModules(cwd),
  log = console.log,
  schedule = scheduleTimer,
}: {
  command?: string[];
  limitMs?: number | null;
  retryStall?: boolean;
  killAfterMs?: number;
  cwd?: string;
  env?: Record<string, string | undefined>;
  captureOutput?: boolean;
  clean?: () => Promise<void>;
  log?: (message: string) => void;
  schedule?: typeof scheduleTimer;
} = {}): Promise<{ code: number; stdout: string; stderr: string; stalled: boolean }> => {
  const label = command[1] === "install" ? "bun install" : "bun ci";
  const bound = `${(limitMs ?? 0) / 1000} seconds`;
  const attempts = retryStall ? 2 : 1;
  let stdout = "";
  let stderr = "";
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const started = performance.now();
    const child = Bun.spawn(command, {
      cwd,
      env,
      stdin: captureOutput ? "ignore" : "inherit",
      stdout: captureOutput ? "pipe" : "inherit",
      stderr: captureOutput ? "pipe" : "inherit",
      detached: limitMs !== null && process.platform !== "win32",
    });
    // A descendant can keep captured pipes open after the direct child exits.
    const signalGroup = (signal: NodeJS.Signals) => {
      if (process.platform === "win32") {
        child.kill(signal);
        return;
      }
      try {
        process.kill(-child.pid, signal);
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
      }
    };
    let stalled = false;
    let interrupted: "SIGINT" | "SIGTERM" | "SIGHUP" | undefined;
    let cancelKill: (() => void) | undefined;
    const handlers = (["SIGINT", "SIGTERM", "SIGHUP"] as const).map((signal) => {
      const forward = () => {
        interrupted = signal;
        signalGroup(signal);
        cancelKill ??= schedule(() => signalGroup("SIGKILL"), killAfterMs);
      };
      if (limitMs !== null && process.platform !== "win32") process.on(signal, forward);
      return { signal, forward };
    });
    const cancelLimit =
      limitMs === null
        ? undefined
        : schedule(() => {
            stalled = true;
            signalGroup("SIGTERM");
            cancelKill ??= schedule(() => {
              signalGroup("SIGKILL");
            }, killAfterMs);
          }, limitMs);

    let code: number;
    try {
      const [exitCode, output, error] = await Promise.all([
        child.exited,
        child.stdout ? new Response(child.stdout).text() : "",
        child.stderr ? new Response(child.stderr).text() : "",
      ]);
      code = exitCode;
      stdout += output;
      stderr += error;
    } finally {
      cancelLimit?.();
      cancelKill?.();
      // Inherit mode can finish waiting for the parent before a descendant exits.
      if (stalled || interrupted) signalGroup("SIGKILL");
      for (const { signal, forward } of handlers) process.off(signal, forward);
    }
    log(`${label} attempt ${attempt} finished after ${((performance.now() - started) / 1000).toFixed(1)} seconds`);
    if (interrupted) return { code: { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 }[interrupted], stdout, stderr, stalled: false };
    if (!stalled) {
      if (code !== 0) log(`::error title=${label} failed::${label} exited with ${code}`);
      return { code, stdout, stderr, stalled: false };
    }
    if (attempt === attempts) {
      log(`::error title=${label} stalled::Attempt ${attempt} exceeded the ${bound} total-time limit. No retries remain.`);
      return { code: 1, stdout, stderr, stalled: true };
    }
    log(`::warning title=${label} stalled::The attempt exceeded the ${bound} CI total-time limit. The install is retried once.`);
    await clean();
  }
  return { code: 1, stdout, stderr, stalled: true };
};

if (import.meta.main) {
  if (Bun.argv.includes("--help")) {
    const header = readFileSync(import.meta.path, "utf8").split("*/")[0] ?? "";
    console.log(
      header
        .replace(/^\/\*\*\n/, "")
        .replace(/^ \* ?/gm, "")
        .trim(),
    );
  } else {
    process.exit((await install({ limitMs: Bun.argv[2] === "--image" ? imageInstallLimit() : INSTALL_LIMIT_MS })).code);
  }
}
