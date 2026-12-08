import { expect, mock, onTestFinished, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, watch, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { imageInstallLimit, install } from "./ci-install";

test("image bounds require an explicit positive build argument", () => {
  expect(imageInstallLimit("")).toBeNull();
  expect(imageInstallLimit("120")).toBe(120_000);
  expect(imageInstallLimit("2147483")).toBe(2_147_483_000);
  for (const value of ["0", "-1", "1.5", "abc", "Infinity", "2147484", "9007199254740991"])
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
  const controller = new AbortController();
  const deadlines = new Map<number, { callback: () => void; ms: number }>();
  let timerId = 0;
  let monitor: Promise<void> | undefined;
  try {
    const events = watch(dir, { signal: controller.signal });
    monitor = (async () => {
      const seen = new Set<string>();
      try {
        for await (const event of events) {
          const name = event.filename ?? "";
          if (!/^(?:ready|term)-\d+$/.test(name) || seen.has(name)) continue;
          seen.add(name);
          const ms = name.startsWith("ready-") ? 120_000 : 10_000;
          const timer = [...deadlines.values()].find((timer) => timer.ms === ms);
          if (!timer) throw new Error(`child ${name} has no scheduled timer`);
          timer.callback();
        }
      } catch (error) {
        if (!controller.signal.aborted) throw error;
      }
    })();
    const { code } = await install({
      command: [
        process.execPath,
        "-e",
        `const file = Bun.file(process.argv[1]);
         const attempt = await file.exists() ? Number(await file.text()) + 1 : 1;
         await Bun.write(file, String(attempt));
         if (${ignoreTerm}) process.on("SIGTERM", () => { void Bun.write(process.argv[2] + "/term-" + attempt, "ready"); });
         if (attempt === 1 || ${bothStall}) {
           await Bun.write(process.argv[2] + "/ready-" + attempt, "ready");
           await Bun.sleep(60_000);
         }`,
        counter,
        dir,
      ],
      clean,
      log,
      // Only advance time after the child has started (and acknowledged TERM
      // for escalation). Slow Bun startup cannot be mistaken for an install stall.
      schedule: (callback, ms) => {
        const id = ++timerId;
        deadlines.set(id, { callback, ms });
        return () => {
          deadlines.delete(id);
        };
      },
    });
    expect(deadlines.size).toBe(0);
    return { code, attempts: Number(await readFile(counter, "utf8")), clean, log };
  } finally {
    controller.abort();
    await monitor;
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

test.skipIf(process.platform === "win32").each([true, false])(
  "a descendant cannot outlive an install deadline (capture=%s)",
  async (captureOutput) => {
    const dir = await mkdtemp(join(tmpdir(), "cloud-install-descendant-"));
    const controller = new AbortController();
    const deadlines = new Map<number, () => void>();
    const events = watch(dir, { signal: controller.signal });
    const monitor = (async () => {
      try {
        for await (const event of events) {
          const deadline = event.filename === "ready" ? 120_000 : event.filename === "term" && captureOutput ? 10_000 : 0;
          if (deadline) deadlines.get(deadline)?.();
        }
      } catch (error) {
        if (!controller.signal.aborted) throw error;
      }
    })();
    onTestFinished(async () => {
      controller.abort();
      for (const [file, group] of [
        ["parent", true],
        ["ready", false],
      ] as const) {
        const pid = Number(
          await Bun.file(join(dir, file))
            .text()
            .catch(() => "0"),
        );
        if (!pid) continue;
        try {
          process.kill(group ? -pid : pid, "SIGKILL");
        } catch (error) {
          if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
        }
      }
      await monitor;
      await rm(dir, { recursive: true, force: true });
    });
    const descendant = `process.on("SIGTERM", () => { void Bun.write(${JSON.stringify(join(dir, "term"))}, "term"); });
await Bun.write(${JSON.stringify(join(dir, "ready"))}, String(process.pid)); setInterval(() => {}, 1000);`;
    const result = await install({
      command: [
        process.execPath,
        "-e",
        `await Bun.write(${JSON.stringify(join(dir, "parent"))}, String(process.pid));
const child = Bun.spawn([process.execPath,"-e",${JSON.stringify(descendant)}], {stdout:"inherit",stderr:"inherit"}); child.unref();
${captureOutput ? "process.exit(0)" : 'process.on("SIGTERM",()=>process.exit(0));setInterval(()=>{},1000)'};`,
      ],
      captureOutput,
      retryStall: false,
      log: () => {},
      schedule: (callback, ms) => {
        deadlines.set(ms, callback);
        return () => {
          deadlines.delete(ms);
        };
      },
    });
    expect(result).toMatchObject({ code: 1, stalled: true });
    expect(deadlines.size).toBe(0);
    if (process.platform === "linux") {
      const pid = Number(await Bun.file(join(dir, "ready")).text());
      for (;;) {
        const state = await Bun.file(`/proc/${pid}/stat`)
          .text()
          .catch(() => "");
        if (state === "" || /^\d+ \(.*\) Z /.test(state)) break;
        await Bun.sleep(1);
      }
    }
  },
);

test.skipIf(process.platform === "win32").each(["SIGINT", "SIGTERM", "SIGHUP"] as const)(
  "%s reaches the install group and removes its forwarding handlers",
  async (signal) => {
    const dir = await mkdtemp(join(tmpdir(), "cloud-install-signal-"));
    const ready = join(dir, "ready");
    const received = join(dir, "received");
    const leaf = `process.on(${JSON.stringify(signal)}, async () => {await Bun.write(${JSON.stringify(received)},"yes");process.exit(0)});
await Bun.write(${JSON.stringify(ready)},String(process.pid));setInterval(()=>{},1000);`;
    const driver = `import { install } from ${JSON.stringify(import.meta.path.replace(/\.test\.ts$/, ".ts"))};
import { watch } from "node:fs/promises";
const signals=["SIGINT","SIGTERM","SIGHUP"];
const before=signals.map(s=>process.listenerCount(s));
const abort=new AbortController();const events=watch(${JSON.stringify(dir)},{signal:abort.signal});
const monitor=(async()=>{try{for await(const event of events){if(event.filename==="ready")process.kill(process.pid,${JSON.stringify(signal)})}}catch(error){if(!abort.signal.aborted)throw error}})();
try {
 const result=await install({command:[process.execPath,"-e",${JSON.stringify(leaf)}],captureOutput:true,log:()=>{}});
 console.log(JSON.stringify({code:result.code,received:await Bun.file(${JSON.stringify(received)}).text(),before,after:signals.map(s=>process.listenerCount(s))}));
} finally {abort.abort();await monitor}`;
    const child = Bun.spawn([process.execPath, "--no-env-file", "-e", driver], { stdout: "pipe", stderr: "pipe" });
    onTestFinished(async () => {
      if (child.exitCode === null) child.kill();
      const pid = Number(
        await Bun.file(ready)
          .text()
          .catch(() => "0"),
      );
      if (pid)
        try {
          process.kill(-pid, "SIGKILL");
        } catch (error) {
          if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
        }
      await child.exited;
      await rm(dir, { recursive: true, force: true });
    });
    const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
    const report = JSON.parse(stdout);
    expect(report).toMatchObject({ code: { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 }[signal], received: "yes" });
    expect(report.after).toEqual(report.before);
  },
);
