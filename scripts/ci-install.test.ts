import { expect, mock, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { imageInstallLimit, install } from "./ci-install";

test("image bounds require an explicit positive build argument", () => {
  expect(imageInstallLimit("")).toBeNull();
  expect(imageInstallLimit("120")).toBe(120_000);
  for (const value of ["0", "-1", "1.5", "abc", "Infinity", "9007199254740991"])
    expect(() => imageInstallLimit(value)).toThrow("INSTALL_LIMIT_SECONDS");
});

test("an unbounded image install schedules no deadline or kill timer", async () => {
  const schedule = mock(() => {
    throw new Error("unbounded install started a timer");
  });
  const result = await install({
    command: [process.execPath, "-e", "process.exit(0)"],
    limitMs: imageInstallLimit(""),
    schedule,
    log: () => {},
  });
  expect(result.code).toBe(0);
  expect(schedule).not.toHaveBeenCalled();
});

test("succeeds on the first attempt without cleaning or retrying", async () => {
  const clean = mock(async () => {});
  const log = mock((_message: string) => {});
  expect((await install({ command: ["bun", "-e", "process.exit(0)"], clean, log })).code).toBe(0);
  expect(clean).not.toHaveBeenCalled();
  expect(log.mock.calls).toHaveLength(1);
  expect(log.mock.calls[0]).toEqual([expect.stringContaining("attempt 1 finished after")]);
});

test("returns a non-stall failure's exit code without cleaning or retrying", async () => {
  const clean = mock(async () => {});
  const log = mock((_message: string) => {});
  expect((await install({ command: ["bun", "-e", "process.exit(3)"], clean, log })).code).toBe(3);
  expect(clean).not.toHaveBeenCalled();
  expect(log.mock.calls).toEqual([
    [expect.stringContaining("attempt 1 finished after")],
    ["::error title=bun ci failed::bun ci exited with 3"],
  ]);
});

for (const exitCode of [0, 3]) {
  test(`a standalone image install forwards frozen production/filter flags and returns ${exitCode} without retry`, async () => {
    const root = await mkdtemp(join(tmpdir(), "cloud-image-install-"));
    try {
      await mkdir(join(root, "scripts"));
      await writeFile(join(root, "scripts/ci-install.ts"), await Bun.file(new URL("./ci-install.ts", import.meta.url)).text());
      // The copied installer has no repository imports or CI tools available.
      await writeFile(join(root, "package.json"), JSON.stringify({ workspaces: { packages: [] } }));
      await writeFile(
        join(root, "no-timers.ts"),
        'globalThis.setTimeout = () => { throw new Error("image without opt-in started a timer"); };',
      );
      await writeFile(join(root, "bun"), `#!/bin/sh\nprintf '%s\\n' "$@"\nexit ${exitCode}\n`, { mode: 0o755 });
      const child = Bun.spawn(
        [
          process.execPath,
          "--preload",
          join(root, "no-timers.ts"),
          join(root, "scripts/ci-install.ts"),
          "--image",
          "--ignore-scripts",
          "--production",
          "--filter",
          "@k2b/cloud-docs",
        ],
        {
          cwd: root,
          env: { ...process.env, PATH: root, CI: "true", INSTALL_LIMIT_SECONDS: "" },
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      const [code, output, error] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
      expect({ code, error }).toEqual({ code: exitCode, error: "" });
      expect(output).toStartWith("install\n--frozen-lockfile\n--ignore-scripts\n--production\n--filter\n@k2b/cloud-docs\n");
      expect(output).toContain("bun install attempt 1 finished after");
      expect(output).not.toContain("attempt 2");
      if (exitCode !== 0) expect(output).toContain("::error title=bun install failed::bun install exited with 3");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}

/** A counter records actual process starts, including attempts stopped by the bound. */
const stalledInstall = async (bothStall: boolean, ignoreTerm = false) => {
  const dir = await mkdtemp(join(tmpdir(), "cloud-ci-install-"));
  const counter = join(dir, "attempts");
  const clean = mock(async () => {});
  const log = mock((_message: string) => {});
  try {
    const { code } = await install({
      command: [
        "bun",
        "-e",
        `const file = Bun.file(process.argv[1]);
         const attempt = await file.exists() ? Number(await file.text()) + 1 : 1;
         await Bun.write(file, String(attempt));
         if (${ignoreTerm}) process.on("SIGTERM", () => {});
         if (attempt === 1 || ${bothStall}) await Bun.sleep(60_000);`,
        counter,
      ],
      limitMs: 1500,
      killAfterMs: 100,
      clean,
      log,
    });
    return { code, attempts: Number(await readFile(counter, "utf8")), clean, log };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

test("cleans once and retries when the first attempt stalls", async () => {
  const { code, attempts, clean, log } = await stalledInstall(false);
  expect(code).toBe(0);
  expect(attempts).toBe(2);
  expect(clean).toHaveBeenCalledTimes(1);
  expect(log.mock.calls.flat()).toContainEqual(expect.stringContaining("::warning title=bun ci stalled::"));
});

test("fails after exactly two stalls, including a process that ignores SIGTERM", async () => {
  const { code, attempts, clean, log } = await stalledInstall(true, true);
  expect(code).toBe(1);
  expect(attempts).toBe(2);
  expect(clean).toHaveBeenCalledTimes(1);
  expect(log.mock.calls.flat()).toContainEqual(expect.stringContaining("::error title=bun ci stalled::"));
});
