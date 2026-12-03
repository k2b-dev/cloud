import { describe, expect, mock, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, watch, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installPackedConsumer, packedConsumerCommandError, runPackedConsumerCommand } from "./packed-consumer-command";

const blocked = "error: No version matching ^7.29.16 for @babel/traverse (blocked by minimum-release-age: 259200)";
const install = ["/usr/local/bin/bun", "install", "--ignore-scripts", "--registry=https://registry.npmjs.org"];

describe("packed consumer command failures", () => {
  for (const label of [undefined, "Install in fresh external repository"]) {
    test(`identifies an install age block with ${label ? "the Cloud label" : "the UI command label"}`, () => {
      const error = packedConsumerCommandError({ cmd: install, code: 1, stdout: "Resolving dependencies", stderr: blocked, label });
      expect(error.message).toStartWith("PACKED_CONSUMER_RELEASE_AGE_BLOCKED:");
      expect(error.message).toContain("Consumer validation is incomplete");
      expect(error.message).toContain("The check remains failed and the age policy is unchanged");
      expect(error.message).toContain(`${label ?? install.join(" ")} failed (1)`);
      expect(error.message).toEndWith(`Resolving dependencies\n${blocked}`);
    });
  }

  test("recognizes the explicit Bun diagnostic in stdout too", () => {
    expect(packedConsumerCommandError({ cmd: install, code: 1, stdout: blocked, stderr: "" }).message).toStartWith(
      "PACKED_CONSUMER_RELEASE_AGE_BLOCKED:",
    );
  });

  for (const stderr of [
    "error: No version matching ^7.29.16 for @babel/traverse",
    "error: Failed to download tarball: ConnectionRefused",
    "error: Package not found: @k2b/missing",
    "minimumReleaseAge = 259200",
  ]) {
    test(`preserves an ordinary install failure: ${stderr}`, () => {
      expect(packedConsumerCommandError({ cmd: install, code: 1, stdout: "output", stderr }).message).toBe(
        `${install.join(" ")} failed (1)\noutput\n${stderr}`,
      );
    });
  }

  test("does not reclassify a build or typecheck that prints the same text", () => {
    for (const cmd of [
      ["bun", "run", "build"],
      ["bun", "node_modules/typescript/bin/tsc", "--noEmit"],
    ]) {
      expect(packedConsumerCommandError({ cmd, code: 2, stdout: "", stderr: blocked, label: "Validate consumer" }).message).toBe(
        `Validate consumer failed (2)\n\n${blocked}`,
      );
    }
  });
});

describe("external consumer install policy", () => {
  for (const ci of [false, true]) {
    for (const stall of ["none", "first", "all"]) {
      for (const failure of ["", blocked, "error: Failed to download tarball: ConnectionRefused"]) {
        test(`${ci ? "CI" : "local"}: ${stall} stall; ${failure || "success"}`, async () => {
          const consumer = await mkdtemp(join(tmpdir(), "cloud-packed-install-test-"));
          const log = mock((_message: string) => {});
          const controller = new AbortController();
          const deadlines = new Map<number, { callback: () => void; ms: number }>();
          const delays: number[] = [];
          let timerId = 0;
          const limit = ci ? 120_000 : 300_000;
          let monitor: Promise<void> | undefined;
          try {
            await writeFile(join(consumer, "package.json"), '{"private":true}');
            const policy = "[install]\nminimumReleaseAge = 259200\n";
            await writeFile(join(consumer, "bunfig.toml"), policy);
            await mkdir(join(consumer, "node_modules"));
            await writeFile(join(consumer, "node_modules/partial"), "partial install");
            const executable = join(consumer, "fake-bun");
            await writeFile(
              executable,
              `#!${process.execPath}
const file = Bun.file("attempts");
const attempt = await file.exists() ? Number(await file.text()) + 1 : 1;
await Bun.write(file, String(attempt));
if (process.env.PACKED_TEST !== "isolated") throw new Error("lost consumer environment");
if (process.argv.slice(2).join(" ") !== "install --ignore-scripts --registry=https://registry.npmjs.org") throw new Error("changed install flags");
if (attempt === 2 && await Bun.file("node_modules/partial").exists()) throw new Error("partial install survived the stall");
if (${JSON.stringify(stall)} === "all" || (${JSON.stringify(stall)} === "first" && attempt === 1)) {
  console.log("Resolving dependencies");
  await Bun.write("ready-" + attempt, "ready");
  await Bun.sleep(60_000);
}
console.log("consumer output");
${failure ? `console.error(${JSON.stringify(failure)}); process.exit(3);` : ""}
`,
              { mode: 0o755 },
            );
            // Advance the deadline only after the actual child is ready. Bun startup
            // speed is never mistaken for a stalled attempt, even under runner load.
            const events = watch(consumer, { signal: controller.signal });
            monitor = (async () => {
              const seen = new Set<string>();
              try {
                for await (const event of events) {
                  const name = event.filename ?? "";
                  if (!/^ready-\d+$/.test(name) || seen.has(name)) continue;
                  seen.add(name);
                  const deadline = [...deadlines.values()].find((timer) => timer.ms === limit);
                  if (!deadline) throw new Error("ready child has no install deadline");
                  deadline.callback();
                }
              } catch (error) {
                if (!controller.signal.aborted) throw error;
              }
            })();
            const operation = installPackedConsumer({
              cmd: [executable, ...install.slice(1)],
              cwd: consumer,
              env: { PACKED_TEST: "isolated" },
              label: "Install in fresh external repository",
              ci,
              log,
              schedule: (callback, ms) => {
                const id = ++timerId;
                deadlines.set(id, { callback, ms });
                delays.push(ms);
                return () => {
                  deadlines.delete(id);
                };
              },
            });
            const stalled = stall === "all" || (stall === "first" && !ci);
            if (stalled || failure) {
              const error = await operation.then(
                () => undefined,
                (cause: unknown) => cause,
              );
              expect(error).toBeInstanceOf(Error);
              if (!(error instanceof Error)) throw new Error("install did not fail");
              if (stalled) {
                expect(error.message).toStartWith("PACKED_CONSUMER_INSTALL_STALLED:");
                expect(error.message).toContain(
                  `stalled: ${ci ? "both CI attempts" : "the local attempt"} exceeded ${limit / 1000} seconds`,
                );
                expect(error.message).toContain("No retries remain");
                expect(error.message).toContain("Resolving dependencies");
              } else {
                expect(error.message).toContain("Install in fresh external repository failed (3)");
                expect(error.message).toContain(`consumer output\n\n${failure}`);
                expect(error.message.startsWith("PACKED_CONSUMER_RELEASE_AGE_BLOCKED:")).toBe(failure === blocked);
              }
            } else expect(await operation).toContain("consumer output\n");
            const attempts = stall !== "none" && ci ? 2 : 1;
            expect(await readFile(join(consumer, "attempts"), "utf8")).toBe(String(attempts));
            expect(delays.filter((ms) => ms === limit)).toHaveLength(attempts);
            expect(deadlines.size).toBe(0);
            expect(log.mock.calls.flat().filter((message) => message.includes("::warning"))).toHaveLength(attempts - 1);
            expect(await readFile(join(consumer, "package.json"), "utf8")).toBe('{"private":true}');
            expect(await readFile(join(consumer, "bunfig.toml"), "utf8")).toBe(policy);
            expect(await Bun.file(join(consumer, "node_modules/partial")).exists()).toBe(attempts === 1);
          } finally {
            controller.abort();
            await monitor;
            await rm(consumer, { recursive: true, force: true });
          }
        });
      }
    }
  }
});

describe("packed artifact command bounds", () => {
  test("terminates a hanging child with a named timeout instead of blocking the shard", () => {
    const spawn = Bun.spawnSync;
    // Fail before launching an unbounded child on the old implementation. The fixed
    // path uses Bun's actual timeout and forced kill, without a test sleep or retry.
    const call = spyOn(Bun, "spawnSync").mockImplementation((options) => {
      expect("timeout" in options && options.timeout).toBe(100);
      expect("killSignal" in options && options.killSignal).toBe("SIGKILL");
      expect("detached" in options && options.detached).toBe(process.platform !== "win32");
      return spawn(options);
    });
    const cmd = [process.execPath, "-e", 'process.on("SIGTERM", () => {}); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)'];
    try {
      expect(() => runPackedConsumerCommand(cmd, tmpdir(), process.env, 100)).toThrow(
        `PACKED_CONSUMER_COMMAND_TIMEOUT: ${cmd.join(" ")} exceeded 100 ms`,
      );
    } finally {
      call.mockRestore();
    }
  });

  test("caps each diagnostic stream at its final 64 KiB", () => {
    const error = packedConsumerCommandError({
      cmd: ["bun", "check"],
      code: 1,
      stdout: "START" + "x".repeat(80_000) + "OUT_END",
      stderr: "START" + "y".repeat(80_000) + "ERR_END",
    });
    expect(error.message).not.toContain("START");
    expect(error.message).toContain("OUT_END");
    expect(error.message).toEndWith("ERR_END");
    expect(Buffer.byteLength(error.message)).toBeLessThan(2 * 64 * 1024 + 128);
  });

  test.skipIf(process.platform === "win32")("kills the timed-out command's process group", () => {
    const spawn = Bun.spawnSync;
    const call = spyOn(Bun, "spawnSync").mockImplementation(() => ({
      ...spawn([process.execPath, "-e", "process.exit(0)"]),
      pid: 12345,
      exitedDueToTimeout: true,
    }));
    const kill = spyOn(process, "kill").mockImplementation(() => true);
    try {
      expect(() => runPackedConsumerCommand(["npm", "pack"], tmpdir())).toThrow("PACKED_CONSUMER_COMMAND_TIMEOUT");
      expect(kill).toHaveBeenCalledWith(-12345, "SIGKILL");
    } finally {
      kill.mockRestore();
      call.mockRestore();
    }
  });

  test("keeps stdout and stderr with the timeout diagnostic", () => {
    const spawn = Bun.spawnSync;
    const call = spyOn(Bun, "spawnSync").mockImplementation(() => ({
      ...spawn([process.execPath, "-e", 'console.log("partial output"); console.error("registry stalled"); process.exit(1)']),
      exitedDueToTimeout: true,
    }));
    try {
      expect(() => runPackedConsumerCommand(["npm", "pack"], tmpdir())).toThrow(
        /PACKED_CONSUMER_COMMAND_TIMEOUT: npm pack exceeded 120000 ms[\s\S]*partial output\n\nregistry stalled/,
      );
    } finally {
      call.mockRestore();
    }
  });

  test("keeps successful output and ordinary command failures distinct from timeouts", () => {
    expect(runPackedConsumerCommand([process.execPath, "-e", 'console.log("packed")'], tmpdir())).toBe("packed\n");
    expect(() => runPackedConsumerCommand([process.execPath, "-e", 'console.error("broken package"); process.exit(3)'], tmpdir())).toThrow(
      "failed (3)\n\nbroken package",
    );
  });
});
