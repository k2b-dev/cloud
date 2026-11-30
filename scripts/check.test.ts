import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { slotLock } from "./heavy-lock";

// `--help` checks nothing, so it prints its rules at once while another run holds the machine's heavy-run slot.
const check = join(import.meta.dir, "check.ts");
let dir: string;
let holder: ReturnType<typeof Bun.spawn> | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cloud-check-help-"));
});

afterEach(async () => {
  try {
    if (holder) {
      writeFileSync(join(dir, "release"), "");
      // Kill the process group, flock and its shell, also when the test failed.
      try {
        process.kill(-holder.pid, "SIGKILL");
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
      }
      await holder.exited;
    }
  } finally {
    holder = undefined;
    rmSync(dir, { recursive: true, force: true });
  }
});

test.skipIf(!Bun.which("flock"))(
  "--help and -h print the usage and exit 0 while another run holds the heavy-run slot",
  async () => {
    const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: dir, CLOUD_HEAVY_SLOTS: "1" };
    delete env.CI;
    delete env.CLOUD_HEAVY_LOCK;
    for (const key of Object.keys(env)) if (key.startsWith("CLOUD_TEST_")) delete env[key];

    const started = join(dir, "started");
    holder = Bun.spawn(
      ["flock", slotLock(0, dir), "sh", "-c", 'touch "$0"; while [ ! -e "$1" ]; do sleep 0.05; done', started, join(dir, "release")],
      { env, stdin: "ignore", stdout: "ignore", stderr: "ignore", detached: true },
    );
    const deadline = performance.now() + 10_000;
    while (!existsSync(started)) {
      if (performance.now() >= deadline) throw new Error("The slot holder did not start.");
      await Bun.sleep(10);
    }

    for (const flag of ["--help", "-h"]) {
      const child = Bun.spawn([process.execPath, "--no-env-file", check, flag], {
        env,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        detached: true,
      });
      // A run that waits for the slot never ends while the holder lives. End its whole group, the flock child that
      // holds the pipes too, so the test reports the wait instead of hanging.
      const timer = setTimeout(() => process.kill(-child.pid, "SIGKILL"), 20_000);
      const [stdout, stderr, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      clearTimeout(timer);
      expect({ flag, code, waited: stderr.includes("Waiting for") }).toEqual({ flag, code: 0, waited: false });
      expect(stdout).toStartWith("usage: bun scripts/check.ts");
      expect(stdout).toMatch(/^ {2}biome /m);
    }
  },
  60_000,
);
