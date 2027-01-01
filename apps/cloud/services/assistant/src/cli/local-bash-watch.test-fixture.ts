import { afterEach, beforeEach, spyOn } from "bun:test";
import { existsSync, readdirSync, readFileSync, readlinkSync } from "node:fs";

type Output = { fd: number; name: string; end: string | null; readers: { mock: { results: Array<{ value: unknown }> } } };
type MachineProcess = { pid: number; name: string; state: string; session: number; startedAt: number; kernel: boolean };
type Command = Pick<Bun.Subprocess, "pid" | "exited" | "stdout" | "stderr">;

/** The bit in the flags of a process that marks a thread of the kernel (PF_KTHREAD). */
const KERNEL_THREAD = 0x0020_0000;

const STATES: Record<string, string> = {
  R: "is running",
  S: "is waiting",
  D: "is waiting for the disk or another device",
  T: "is stopped",
  Z: "has ended and was not collected",
};

const orNull = <T>(look: () => T): T | null => {
  try {
    return look();
  } catch {
    return null;
  }
};

const machineProcess = (proc: string, pid: number): MachineProcess | null => {
  const stat = orNull(() => readFileSync(`${proc}/${pid}/stat`, "utf8"));
  if (stat === null) return null;
  // The name stands in brackets and may hold any character, so the fields start after the last one.
  const end = stat.lastIndexOf(")");
  const fields = stat.slice(end + 2).split(" ");
  return {
    pid,
    name: stat.slice(stat.indexOf("(") + 1, end),
    state: fields[0] ?? "?",
    session: Number(fields[3]),
    startedAt: Number(fields[19]),
    kernel: (Number(fields[6]) & KERNEL_THREAD) !== 0,
  };
};

/** What a process has open. A process that is gone has nothing open; one that refuses the look may have anything. */
const openFiles = (proc: string, pid: number): string[] | "refused" => {
  const unlessGone = <T>(look: () => T, gone: T): T => {
    try {
      return look();
    } catch (error) {
      if (error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ESRCH")) return gone;
      throw error;
    }
  };
  try {
    return unlessGone(() => readdirSync(`${proc}/${pid}/fd`), []).map((fd) =>
      unlessGone(() => readlinkSync(`${proc}/${pid}/fd/${fd}`), ""),
    );
  } catch {
    return "refused";
  }
};

/** Names and states only: arguments, environment and paths could hold data of the machine. */
const line = (proc: string, { pid, name, state }: MachineProcess): string => {
  const place = orNull(() => readFileSync(`${proc}/${pid}/wchan`, "utf8"));
  return `  ${name}: ${STATES[state] ?? "is in a state without a name here"} (${state}${place && place !== "0" ? `, ${place}` : ""})`;
};

/**
 * Watches one started command from outside. `describeOpen` says what is still open,
 * or null when the process and both outputs have come to their end.
 */
export const watchCommand = (child: Command, proc = "/proc"): { describeOpen: () => string | null; stop: () => void } => {
  const startedAt = performance.now();
  const commandStart = machineProcess(proc, child.pid)?.startedAt ?? 0;
  const outputs = [1, 2].flatMap((fd) => {
    const stream = fd === 1 ? child.stdout : child.stderr;
    if (!(stream instanceof ReadableStream)) return [];
    const output: Output = { fd, name: fd === 1 ? "its output" : "its errors", end: null, readers: spyOn(stream, "getReader") };
    return [output];
  });
  // While the program is being loaded, the machine refuses this look for a moment.
  let nextLook: ReturnType<typeof setTimeout> | undefined;
  const findEnds = (tries: number) => {
    for (const output of outputs) output.end ??= orNull(() => readlinkSync(`${proc}/${child.pid}/fd/${output.fd}`));
    if (tries === 0 || outputs.every(({ end }) => end !== null)) return;
    // runtime-timer: only a test looks here, at most 50 times, and stop() ends it with the test.
    nextLook = setTimeout(() => findEnds(tries - 1), 1);
  };
  findEnds(50);

  const describeOpen = () => {
    const processOpen = Bun.peek.status(child.exited) === "pending";
    // `cld` reads with getReader(). An output that nobody reads that way is nobody's wait.
    const openOutputs = outputs.filter(({ readers }) => {
      const reader = readers.mock.results.at(-1)?.value;
      return reader instanceof ReadableStreamDefaultReader && Bun.peek.status(reader.closed) === "pending";
    });
    if (!processOpen && openOutputs.length === 0) return null;

    const waited = ((performance.now() - startedAt) / 1000).toFixed(1);
    const open = [...(processOpen ? ["the process"] : []), ...openOutputs.map(({ name }) => name)].join(", ");
    const report = (...lines: string[]) => [`A local command is still open after ${waited} s. Still open: ${open}.`, ...lines].join("\n");

    // Process 1 always runs. Where it cannot be seen, a process that is not listed may still be there.
    const showsAll = existsSync(`${proc}/1/stat`);
    const all = (orNull(() => readdirSync(proc)) ?? [])
      .filter((entry) => /^\d+$/.test(entry))
      .map((entry) => machineProcess(proc, Number(entry)))
      .filter((entry) => entry !== null);
    const others = all
      .filter(({ pid, state, kernel }) => pid !== process.pid && state !== "Z" && !kernel)
      .map((entry) => ({ entry, files: openFiles(proc, entry.pid) }));
    const holdersOf = ({ end }: Output) => others.filter(({ files }) => end !== null && files.includes(end)).map(({ entry }) => entry);

    if (processOpen) {
      const own = all.find(({ pid }) => pid === child.pid);
      if (!own && !showsAll) return report("Cannot tell whether the command had ended: this machine does not show all its processes.");
      const holders = openOutputs.flatMap(holdersOf);
      // The command leads a session of its own, so this also finds what its shell started.
      const lines = all
        .filter((entry) => entry.pid === child.pid || entry.session === child.pid || holders.includes(entry))
        .map((entry) => line(proc, entry));
      return own && own.state !== "Z"
        ? report("The command had NOT ended: its process is still there. What it waits for:", ...lines)
        : report(
            `The command HAD ENDED, and its end was not noticed: its process ${own ? "has ended and was not collected" : "is gone"}.`,
            ...lines,
          );
    }

    // An output passes from parent to child, so a program that is older than the command cannot hold it.
    const closed = others.filter(({ entry, files }) => files === "refused" && entry.startedAt >= commandStart).map(({ entry }) => entry);
    return report(
      "The command had ended.",
      ...openOutputs.flatMap((output) => {
        const holders = holdersOf(output);
        if (holders.length > 0) return [`Another program still holds ${output.name}:`, ...holders.map((entry) => line(proc, entry))];
        if (!showsAll)
          return [`Cannot tell whether another program still holds ${output.name}: this machine does not show all its processes.`];
        if (output.end === null)
          return [`Cannot tell whether another program still holds ${output.name}: the command ended too early to look.`];
        if (closed.length > 0)
          return [
            `Cannot tell whether another program still holds ${output.name}. These started since then and do not show what they hold:`,
            ...closed.map((entry) => line(proc, entry)),
          ];
        return [`NO other program holds ${output.name}, and that end was not noticed.`];
      }),
    );
  };
  return { describeOpen, stop: () => clearTimeout(nextLook) };
};

/** What a test that is about to run into its limit says about the local commands it started. */
export const describeCommands = (commands: Array<Pick<ReturnType<typeof watchCommand>, "describeOpen">>): string[] => {
  if (commands.length === 0) return ["This test is still running, and no local command was started."];
  const reports = commands.map(({ describeOpen }) => describeOpen()).filter((report) => report !== null);
  return reports.length > 0
    ? reports
    : ["This test is still running, but not because of a local command: all that were started had ended."];
};

/**
 * Call it once in a test file that starts real local commands. Shortly before the limit of a test
 * it says what a command still waits for; the test then fails as it would without it (#6799).
 */
export const reportOpenLocalCommands = (afterMs = 4_500, moments = 10): void => {
  let stop: () => void = () => {};
  beforeEach(() => {
    const nativeSpawn = Bun.spawn;
    const commands: Array<ReturnType<typeof watchCommand>> = [];
    const spawn = spyOn(Bun, "spawn").mockImplementation((...args) => {
      const [command, options] = args;
      if (options !== undefined && (typeof options !== "object" || options === null)) throw new Error("Invalid spawn options");
      const request = Array.isArray(command) ? { ...options, cmd: command } : command;
      const child = nativeSpawn(request);
      if (request.cmd[0] === "/bin/bash") commands.push(watchCommand(child));
      return child;
    });
    let looking = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // After a stall of the machine a timer can run before `cld` could hear of an end. Each moment begins
    // only when the one before is over, so `cld` gets its turns also when the machine stalls again.
    const look = (moments: number) => {
      looking = moments > 0;
      if (looking) {
        // runtime-timer: only a test looks here, at most `moments` times, and stop() ends it with the test.
        timer = setTimeout(() => look(moments - 1), 10);
        return;
      }
      for (const report of describeCommands(commands)) console.error(report);
    };
    timer = setTimeout(() => look(moments), afterMs);
    stop = () => {
      clearTimeout(timer);
      if (looking) console.error("Cannot tell what this test waited for: it ended before the look at its local commands.");
      for (const command of commands) command.stop();
      spawn.mockRestore();
    };
  });
  afterEach(() => stop());
};
