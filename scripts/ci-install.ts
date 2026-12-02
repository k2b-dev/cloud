/**
 * Install dependencies with a bound on registry/network hangs.
 *
 * Usage: bun scripts/ci-install.ts [bun ci arguments]
 *        bun scripts/ci-install.ts --image [bun install arguments]
 *
 * Images use frozen-lockfile installs, preserving production and filter flags.
 * The helper needs only Bun and the workspace manifests, including outside CI.
 *
 * Each attempt gets two minutes. Only a stalled install is retried, once,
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

const root = join(import.meta.dir, "..");

// Warm-cache installs take ~2–5 s; healthy cold registry installs took at most
// ~22 s across 480 recent CI installs. Two minutes is a stall, not a slow install.
// 38 uncached image installs across eight green CI runs on 2026-12-02:
// p50 7.8 s, p95 12.9 s, max 16.2 s, so images use the same bound.
// Eight packed-consumer installs: p50 1.50 s, p95/max 5.60 s (including
// post-install isolation checks), so the external consumer also uses this bound.
export const INSTALL_LIMIT_MS = 2 * 60 * 1000;

const cleanNodeModules = async (cwd: string) => {
  const manifest: { workspaces?: { packages: string[] } } = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8"));
  await Promise.all(
    [".", ...(manifest.workspaces?.packages ?? [])].map((path) => rm(join(cwd, path, "node_modules"), { recursive: true, force: true })),
  );
};

export const install = async ({
  command = Bun.argv[2] === "--image" ? ["bun", "install", "--frozen-lockfile", ...Bun.argv.slice(3)] : ["bun", "ci", ...Bun.argv.slice(2)],
  limitMs = INSTALL_LIMIT_MS,
  killAfterMs = 10_000,
  cwd = root,
  env = process.env,
  captureOutput = false,
  clean = () => cleanNodeModules(cwd),
  log = console.log,
}: {
  command?: string[];
  limitMs?: number;
  killAfterMs?: number;
  cwd?: string;
  env?: Record<string, string | undefined>;
  captureOutput?: boolean;
  clean?: () => Promise<void>;
  log?: (message: string) => void;
} = {}): Promise<{ code: number; stdout: string; stderr: string }> => {
  const label = command[1] === "install" ? "bun install" : "bun ci";
  const bound = `${limitMs / 1000} seconds`;
  let stdout = "";
  let stderr = "";
  for (let attempt = 1; attempt <= 2; attempt++) {
    const started = performance.now();
    const child = Bun.spawn(command, {
      cwd,
      env,
      stdin: captureOutput ? "ignore" : "inherit",
      stdout: captureOutput ? "pipe" : "inherit",
      stderr: captureOutput ? "pipe" : "inherit",
    });
    let stalled = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const limitTimer = setTimeout(() => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      stalled = true;
      child.kill("SIGTERM");
      killTimer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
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
      clearTimeout(limitTimer);
      clearTimeout(killTimer);
    }
    log(`${label} attempt ${attempt} finished after ${((performance.now() - started) / 1000).toFixed(1)} seconds`);
    if (!stalled) {
      if (code !== 0) log(`::error title=${label} failed::${label} exited with ${code}`);
      return { code, stdout, stderr };
    }
    if (attempt === 2) {
      log(`::error title=${label} stalled::The second attempt did not finish within ${bound}: registry/network hang. No retries remain.`);
      return { code: 1, stdout, stderr };
    }
    log(
      `::warning title=${label} stalled::The attempt did not finish within ${bound}: registry/network hang. The install is retried once.`,
    );
    await clean();
  }
  return { code: 1, stdout, stderr };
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
    process.exit((await install()).code);
  }
}
