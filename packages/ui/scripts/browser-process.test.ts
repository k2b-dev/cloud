import { expect, spyOn, test } from "bun:test";
import { killProcessGroup, processGroupAlive } from "../test/browser";

const signal = (pid: number, name: NodeJS.Signals) => {
  try {
    process.kill(pid, name);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
  }
};

const stat = async (pid: number) => {
  const source = await Bun.file(`/proc/${pid}/stat`).text();
  const fields = source.slice(source.lastIndexOf(")") + 2).split(" ");
  return { state: fields[0], parent: Number(fields[1]), group: Number(fields[2]) };
};

// Linux reads `/proc`; a system without it asks `ps`. A directory that does not exist stands in for such a system.
const sources = [
  ["/proc", "/proc"],
  ["ps", "/nonexistent-proc"],
] as const;

test.skipIf(process.platform !== "linux").each(sources)("a zombie-only process group counts as gone (%s)", async (_name, proc) => {
  // Stop the parent before killing its child, so the kernel retains a real zombie until cleanup resumes it.
  const parent = Bun.spawn(
    [
      process.execPath,
      "--no-env-file",
      "-e",
      `const child = Bun.spawn(["sleep", "30"], { detached: true, stdout: "ignore", stderr: "ignore" });
       console.log(child.pid);
       await Bun.stdin.text();
       child.kill("SIGKILL");
       await child.exited;`,
    ],
    { stdin: "pipe", stdout: "pipe", stderr: "inherit" },
  );
  let pid: number | undefined;
  try {
    const reader = parent.stdout.getReader();
    const first = await reader.read();
    reader.releaseLock();
    pid = Number(new TextDecoder().decode(first.value).trim());
    expect(pid).toBeGreaterThan(0);
    signal(parent.pid, "SIGSTOP");
    const stopped = performance.now() + 2000;
    while ((await stat(parent.pid)).state !== "T" && performance.now() < stopped) await Bun.sleep(10);
    expect((await stat(parent.pid)).state).toBe("T");
    signal(pid, "SIGKILL");
    const deadline = performance.now() + 2000;
    while ((await stat(pid)).state !== "Z" && performance.now() < deadline) await Bun.sleep(10);
    expect(await stat(pid)).toEqual({ state: "Z", parent: parent.pid, group: pid });
    // Signal 0 reports this dead group as present, even after SIGKILL.
    expect(() => process.kill(-pid!, 0)).not.toThrow();
    expect(processGroupAlive(pid, { proc })).toBe(false);
    await killProcessGroup({ pid, kill: async () => {} }, 0, { proc });
    expect((await stat(pid)).state).toBe("Z");
  } finally {
    if (pid !== undefined) signal(pid, "SIGKILL");
    signal(parent.pid, "SIGCONT");
    parent.stdin.end();
    await parent.exited;
  }
});

test.skipIf(process.platform !== "linux").each(sources)(
  "cleanup kills a living orphan after its leader exits (%s)",
  async (_name, proc) => {
    const leader = Bun.spawn(["sh", "-c", "sleep 30 >/dev/null 2>&1 & echo $!"], {
      detached: true,
      stdout: "pipe",
      stderr: "inherit",
    });
    let pid: number | undefined;
    try {
      pid = Number((await new Response(leader.stdout).text()).trim());
      expect(pid).toBeGreaterThan(0);
      expect(await leader.exited).toBe(0);
      const orphan = await stat(pid);
      expect(orphan.parent).not.toBe(leader.pid);
      expect(orphan.group).toBe(leader.pid);
      expect(orphan.state).not.toBe("Z");
      expect(processGroupAlive(leader.pid, { proc })).toBe(true);
      await killProcessGroup({ pid: leader.pid, kill: async () => {} }, 0, { proc });
      let alive = false;
      try {
        alive = !["Z", "X"].includes((await stat(pid)).state!);
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
      }
      expect(alive).toBe(false);
      expect(processGroupAlive(leader.pid, { proc })).toBe(false);
    } finally {
      if (pid !== undefined) signal(pid, "SIGKILL");
      leader.kill("SIGKILL");
      await leader.exited;
    }
  },
);

/** A process group of its own that lives until the test kills it, as a browser does. */
const sleeper = () => Bun.spawn(["sleep", "30"], { detached: true, stdout: "ignore", stderr: "ignore" });

// A process start that blocks this process is what used up a closing hook's time (#6830).
test.skipIf(process.platform !== "linux")("inspecting and killing a group with /proc starts no process", async () => {
  const group = sleeper();
  const spawn = spyOn(Bun, "spawnSync").mockImplementation(() => {
    throw new Error("Started a process");
  });
  try {
    expect(processGroupAlive(group.pid)).toBe(true);
    await killProcessGroup({ pid: group.pid, kill: async () => {} }, 0);
    expect(processGroupAlive(group.pid)).toBe(false);
    expect(spawn).not.toHaveBeenCalled();
  } finally {
    spawn.mockRestore();
    group.kill("SIGKILL");
    await group.exited;
  }
});

test.skipIf(process.platform !== "linux")("without /proc, a ps that does not answer ends at the deadline and says so", async () => {
  const group = sleeper();
  try {
    const ps = ["sh", "-c", "exec sleep 30"];
    // It gets the least time a kill gets, although the deadline has passed. A hang would exceed the test's own limit.
    expect(() => processGroupAlive(group.pid, { proc: "/nonexistent-proc", ps, deadline: Date.now() })).toThrow(
      new RegExp(`^Cannot inspect browser process group ${group.pid}: ps did not finish after \\d+ ms$`),
    );
  } finally {
    group.kill("SIGKILL");
    await group.exited;
  }
});

test.skipIf(process.platform !== "linux")("without /proc, a missing ps or one that ends by a signal is named", async () => {
  const group = sleeper();
  // A far deadline: what these report does not depend on how fast the machine starts them.
  const deadline = Date.now() + 60_000;
  const inspect = (ps: string[]) => () => processGroupAlive(group.pid, { proc: "/nonexistent-proc", ps, deadline });
  const named = (reason: string) => new RegExp(`^Cannot inspect browser process group ${group.pid}: ps ${reason} after \\d+ ms$`);
  try {
    expect(inspect(["/nonexistent-ps"])).toThrow(named("could not start \\(.*nonexistent-ps.*\\)"));
    expect(inspect(["sh", "-c", "kill -TERM $$"])).toThrow(named("was ended by SIGTERM \\(no error output\\)"));
    expect(inspect(["sh", "-c", "echo broken >&2; exit 3"])).toThrow(named("exited with code 3 \\(broken\\)"));
  } finally {
    group.kill("SIGKILL");
    await group.exited;
  }
});

test.skipIf(process.platform !== "linux")(
  "a group that survives its kill fails, also past the deadline, and says for how long",
  async () => {
    const group = sleeper();
    const original = process.kill.bind(process);
    // The kill does not reach the group, so it survives.
    const kill = spyOn(process, "kill").mockImplementation((pid, signal) => (signal === "SIGKILL" ? true : original(pid, signal)));
    try {
      const error = await killProcessGroup({ pid: group.pid, kill: async () => {} }, 1234, { deadline: Date.now() }).catch(
        (error: unknown) => error,
      );
      expect(String(error)).toMatch(
        new RegExp(`process group ${group.pid} still alive after the kill; graceful wait 1234 ms, kill wait \\d+ ms$`),
      );
    } finally {
      kill.mockRestore();
      group.kill("SIGKILL");
      await group.exited;
    }
  },
);
