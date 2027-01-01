import { afterAll, beforeAll, beforeEach, describe, expect, onTestFinished, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describeCommands, reportOpenLocalCommands, watchCommand } from "./local-bash-watch.test-fixture";

const start = (command: string) => {
  const child = Bun.spawn({ cmd: ["/bin/bash", "-c", command], stdin: "pipe", stdout: "pipe", stderr: "pipe", detached: true });
  onTestFinished(() => {
    child.kill("SIGKILL");
  });
  return child;
};

const watch = (...args: Parameters<typeof watchCommand>) => {
  const { describeOpen, stop } = watchCommand(...args);
  onTestFinished(stop);
  return describeOpen;
};

/**
 * Waits until the report shows `state`: a program that was just started can still be loading, and the report says so.
 * When it never shows it, the test ends at its limit and prints the last report.
 */
const reportWith = async (describeOpen: () => string | null, state: string) => {
  let report = "";
  let over = false;
  onTestFinished(() => {
    over = true;
    if (!report.includes(state)) console.error(`The report never showed "${state}". The last one:\n${report}`);
  });
  while (!over && !report.includes(state)) {
    report = describeOpen() ?? "Nothing is open.";
    await Bun.sleep(5);
  }
  return report;
};

/** Waits for an output that never comes to its end. Take it after the watch has begun, as `cld` does. */
const unreadEnd = () => new ReadableStream<Uint8Array<ArrayBuffer>>();
/** Reads both outputs to their end, as `cld` does. */
const readAll = (child: Pick<Bun.PipedSubprocess, "stdout" | "stderr">) =>
  Promise.all(
    [child.stdout.getReader(), child.stderr.getReader()].map(async (reader) => {
      while (!(await reader.read()).done);
      await reader.closed;
    }),
  );
const text = async (reader: { read: () => Promise<{ value?: Uint8Array }> }) => new TextDecoder().decode((await reader.read()).value);
/** The end of a process or of an output that `cld` never hears about. */
const unnoticed = new Promise<number>(() => {});
const stat = (pid: number) => readFileSync(`/proc/${pid}/stat`, "utf8");

/** Closes itself to looks from outside, as ssh-agent does, and holds the outputs it was given. */
const closedProgram = `const { symbols } = require("bun:ffi").dlopen("libc.so.6", { prctl: { args: ["i32", "u64", "u64", "u64", "u64"], returns: "i32" } }); symbols.prctl(4, 0n, 0n, 0n, 0n); console.log(process.pid); Bun.sleepSync(30_000);`;

describe.skipIf(!existsSync("/proc/1/stat"))("the report about an open local command", () => {
  test("says that a command which does not end is still there, and names it without its arguments", async () => {
    const child = start("echo ready; exec sleep 30.5");
    const describeOpen = watch(child);
    child.stderr.getReader();
    await child.stdout.getReader().read();

    const report = await reportWith(describeOpen, "sleep: is waiting (S");
    expect(report).toContain("Still open: the process, its output, its errors.");
    expect(report).toContain("The command had NOT ended");
    expect(report).not.toContain("30.5");
  });

  test("says that a command had ended when its process is gone and its end was not noticed", async () => {
    const child = start("true");
    const describeOpen = watch({ pid: child.pid, exited: unnoticed, stdout: child.stdout, stderr: child.stderr });
    await Promise.all([child.exited, readAll(child)]);

    const report = describeOpen();
    expect(report).toContain("Still open: the process.\n");
    expect(report).toContain("The command HAD ENDED, and its end was not noticed: its process is gone.");
  });

  test("says that a command had ended when its process was not collected", async () => {
    // The shell becomes a program that never collects its child, and only then lets the child end.
    const parent = start("exec 3<&0; (read -r _ <&3) & echo $!; exec sleep 30");
    const pid = Number(await text(parent.stdout.getReader()));
    while (!stat(parent.pid).includes("(sleep)")) await Bun.sleep(5);
    const describeOpen = watch({ pid, exited: unnoticed, stdout: undefined, stderr: undefined });
    expect(describeOpen()).toContain("The command had NOT ended");
    parent.stdin.write("\n");
    parent.stdin.flush();
    while (!/\) Z /.test(stat(pid))) await Bun.sleep(5);

    const report = describeOpen();
    expect(report).toContain("The command HAD ENDED, and its end was not noticed: its process has ended and was not collected.");
    expect(report).not.toContain("NOT ended");
  });

  test("names the program that still holds the output of a command that had ended", async () => {
    const child = start("setsid sleep 30 2>&- & echo $!; wait");
    const describeOpen = watch(child);
    const holder = Number(await text(child.stdout.getReader()));
    onTestFinished(() => {
      process.kill(holder, "SIGKILL");
    });
    // It left the session of the command, so it is named as soon as it is known to hold the output.
    while (!describeOpen()?.includes("sleep")) await Bun.sleep(5);
    child.kill("SIGKILL");
    const errors = child.stderr.getReader();
    await Promise.all([child.exited, errors.read(), errors.closed]);

    const report = await reportWith(describeOpen, "sleep: is waiting (S");
    expect(report).toContain("Still open: its output.");
    expect(report).toContain("The command had ended.\nAnother program still holds its output:\n  sleep: is waiting (S");
  });

  test("says that it cannot tell when the command ended before the first look", async () => {
    const child = start("true");
    await child.exited;
    const stdout = unreadEnd();
    const describeOpen = watch({ pid: child.pid, exited: child.exited, stdout, stderr: undefined });
    stdout.getReader();
    const report = describeOpen();
    expect(report).toContain("Cannot tell whether another program still holds its output: the command ended too early to look.");
  });

  // The administrator may look into every program, so nothing is closed there.
  test.skipIf(process.getuid?.() === 0)("says that it cannot tell when a program does not show what it holds", async () => {
    const child = start(`'${process.execPath}' --no-env-file -e '${closedProgram}' & wait`);
    const holder = Number(await text(child.stdout.getReader()));
    onTestFinished(() => {
      process.kill(holder, "SIGKILL");
    });
    // The shell has certainly been loaded by now, so the first look finds its outputs.
    const [stdout, stderr] = [unreadEnd(), unreadEnd()];
    const describeOpen = watch({ pid: child.pid, exited: child.exited, stdout, stderr });
    stdout.getReader();
    stderr.getReader();
    child.kill("SIGKILL");
    await child.exited;

    const report = describeOpen();
    const name = /\((.*)\)/.exec(stat(holder))?.[1];
    expect(report).toContain("The command had ended.");
    for (const output of ["its output", "its errors"])
      expect(report).toContain(`Cannot tell whether another program still holds ${output}.`);
    expect(report).toContain(`\n  ${name}: `);
    expect(report).not.toContain("NO other program");
  });

  test("says nothing about a command that came to its end", async () => {
    const child = start("echo out; echo err >&2");
    const describeOpen = watch(child);
    await Promise.all([child.exited, readAll(child)]);
    expect(describeOpen()).toBeNull();
    expect(describeCommands([{ describeOpen }])).toEqual([
      "This test is still running, but not because of a local command: all that were started had ended.",
    ]);
  });
});

test.skipIf(!existsSync("/proc/1/stat"))("an output that nobody reads is not a wait", async () => {
  const child = start("true");
  const describeOpen = watch(child);
  await child.exited;
  expect(describeOpen()).toBeNull();
});

describe("the verdict about an output, with made-up processes", () => {
  const COMMAND = 50;
  const started = async () => {
    const proc = await mkdtemp(join(tmpdir(), "cld-watch-"));
    onTestFinished(() => rm(proc, { recursive: true, force: true }));
    /** `files` is what the process has open, or "refused" when it does not show that. */
    const add = async (pid: number, name: string, startedAt: number, files: string[] | "refused", flags = 0) => {
      await mkdir(join(proc, `${pid}`));
      await writeFile(join(proc, `${pid}/stat`), `${pid} (${name}) S 1 1 1 0 -1 ${flags} ${"0 ".repeat(12)}${startedAt} 0`);
      if (files === "refused") return writeFile(join(proc, `${pid}/fd`), "");
      await mkdir(join(proc, `${pid}/fd`));
      for (const [index, file] of files.entries()) await symlink(file, join(proc, `${pid}/fd/${index + 1}`));
    };
    await add(1, "init", 0, "refused");
    await add(COMMAND, "bash", 1_000, ["socket:[1]", "socket:[2]"]);
    const [stdout, stderr] = [unreadEnd(), unreadEnd()];
    const describeOpen = watch({ pid: COMMAND, exited: Promise.resolve(0), stdout, stderr }, proc);
    stdout.getReader();
    stderr.getReader();
    await rm(join(proc, `${COMMAND}`), { recursive: true });
    return { proc, add, describeOpen };
  };
  const NOT_NOTICED = (output: string) => `NO other program holds ${output}, and that end was not noticed.`;

  test("is certain although older programs and the kernel do not show what they hold", async () => {
    const { add, describeOpen } = await started();
    await add(60, "older", 999, "refused");
    await add(61, "kworker", 1_001, "refused", 0x0420_8060);
    await add(62, "other", 1_001, ["socket:[3]"]);
    expect(describeOpen()).toEndWith(`The command had ended.\n${NOT_NOTICED("its output")}\n${NOT_NOTICED("its errors")}`);
  });

  test("names a later program that does not show what it holds", async () => {
    const { add, describeOpen } = await started();
    await add(60, "closed", 1_000, "refused");
    const report = describeOpen();
    for (const output of ["its output", "its errors"])
      expect(report).toContain(
        `Cannot tell whether another program still holds ${output}. These started since then and do not show what they hold:\n  closed: is waiting (S)`,
      );
    expect(report).not.toContain("NO other program");
  });

  test("looks again for the outputs of a command that did not show them at first", async () => {
    const { proc, add } = await started();
    await add(COMMAND, "bash", 1_000, "refused");
    const stdout = unreadEnd();
    const describeOpen = watch({ pid: COMMAND, exited: Promise.resolve(0), stdout, stderr: undefined }, proc);
    stdout.getReader();
    expect(describeOpen()).toContain("the command ended too early to look");
    rmSync(join(proc, `${COMMAND}/fd`));
    mkdirSync(join(proc, `${COMMAND}/fd`));
    symlinkSync("socket:[1]", join(proc, `${COMMAND}/fd/1`));
    while (describeOpen()?.includes("too early to look")) await Bun.sleep(1);
    expect(describeOpen()).toContain("Another program still holds its output:\n  bash: is waiting (S)");
  });

  test("is given for each output on its own", async () => {
    const { add, describeOpen } = await started();
    await add(60, "holder", 1_001, ["socket:[1]"]);
    expect(describeOpen()).toEndWith(`Another program still holds its output:\n  holder: is waiting (S)\n${NOT_NOTICED("its errors")}`);
  });

  test("is not certain when the machine does not show all processes", async () => {
    const { proc, describeOpen } = await started();
    await rm(join(proc, "1"), { recursive: true });
    const report = describeOpen();
    expect(report).toContain("The command had ended.\nCannot tell whether another program still holds its output: this machine");
    expect(report).not.toContain("NO other program");

    const running = watch({ pid: COMMAND, exited: unnoticed, stdout: undefined, stderr: undefined }, proc)();
    expect(running).toContain("Cannot tell whether the command had ended: this machine does not show all its processes.");
  });
});

/** The first line that the report prints. Call it before the report begins, so no line can come too early. */
const firstReport = () => {
  const said = Promise.withResolvers<unknown>();
  beforeEach(() => {
    const error = spyOn(console, "error").mockImplementation((line) => said.resolve(line));
    onTestFinished(() => {
      error.mockRestore();
    });
  });
  return said.promise;
};

describe("shortly before the limit of a test", () => {
  const said = firstReport();
  reportOpenLocalCommands(1);

  test("it says when no local command was started", async () => {
    expect(await said).toBe("This test is still running, and no local command was started.");
  });
});

describe.skipIf(!existsSync("/proc/1/stat"))("after a stall of the machine", () => {
  const said = firstReport();
  // This timer is due just before the one of the report. The command starts and ends while nothing else can run.
  beforeEach(() => {
    setTimeout(() => {
      const child = Bun.spawn({ cmd: ["/bin/bash", "-c", "true"], stdin: "ignore", stdout: "pipe", stderr: "pipe" });
      void readAll(child);
      while (!/\) Z /.test(stat(child.pid))) Bun.sleepSync(1);
    }, 1);
  });
  reportOpenLocalCommands(1);

  test("an end that nobody could notice yet is not reported as not noticed", async () => {
    expect(await said).toBe("This test is still running, but not because of a local command: all that were started had ended.");
  });
});

describe("a test that ends before the look", () => {
  const said: unknown[] = [];
  let restore = () => {};
  beforeAll(() => {
    const error = spyOn(console, "error").mockImplementation((line) => said.push(line));
    restore = () => error.mockRestore();
  });
  // The look never comes, so the test ends before it however slow the machine is.
  reportOpenLocalCommands(1, Number.POSITIVE_INFINITY);
  afterAll(() => {
    restore();
    expect(said).toEqual(["Cannot tell what this test waited for: it ended before the look at its local commands."]);
  });

  test("says so instead of nothing", async () => {
    // Due after the timer of the report, so that one has run first.
    await Bun.sleep(20);
  });
});
