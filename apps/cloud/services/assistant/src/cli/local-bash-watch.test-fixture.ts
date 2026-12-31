import { afterEach, beforeEach, spyOn } from "bun:test";
import { existsSync, readdirSync, readFileSync, readlinkSync } from "node:fs";

type Output = { fd: number; name: string; end: string | null; readers: { mock: { results: Array<{ value: unknown }> } } };
type MachineProcess = { pid: number; name: string; state: string; session: number };

const STATES: Record<string, string> = {
  R: "is running",
  S: "is waiting",
  D: "is waiting for the disk or another device",
  T: "is stopped",
  Z: "has ended and was not collected",
};

/** A process may end between two looks at it, and those of other people are closed to us. */
const orNull = <T>(look: () => T): T | null => {
  try {
    return look();
  } catch {
    return null;
  }
};

const machineProcesses = (): MachineProcess[] =>
  readdirSync("/proc")
    .filter((entry) => /^\d+$/.test(entry))
    .flatMap((pid) => {
      const stat = orNull(() => readFileSync(`/proc/${pid}/stat`, "utf8"));
      if (stat === null) return [];
      // The name stands in brackets and may hold any character, so the fields start after the last one.
      const end = stat.lastIndexOf(")");
      const [state = "?", , , session] = stat.slice(end + 2).split(" ");
      return [{ pid: Number(pid), name: stat.slice(stat.indexOf("(") + 1, end), state, session: Number(session) }];
    });

const holds = (pid: number, end: string): boolean =>
  (orNull(() => readdirSync(`/proc/${pid}/fd`)) ?? []).some((fd) => orNull(() => readlinkSync(`/proc/${pid}/fd/${fd}`)) === end);

/** Names and states only: arguments, environment and paths could hold data of the machine. */
const line = ({ pid, name, state }: MachineProcess): string => {
  const place = orNull(() => readFileSync(`/proc/${pid}/wchan`, "utf8"));
  return `  ${name}: ${STATES[state] ?? "is in a state without a name here"} (${state}${place && place !== "0" ? `, ${place}` : ""})`;
};

/**
 * Watches one started command from outside. `describeOpen` says what is still open,
 * or null when the process and both outputs have come to their end.
 */
export const watchCommand = (child: Bun.Subprocess): { describeOpen: () => string | null; stop: () => void } => {
  const startedAt = performance.now();
  const outputs = [1, 2].flatMap((fd) => {
    const stream = fd === 1 ? child.stdout : child.stderr;
    if (!(stream instanceof ReadableStream)) return [];
    const output: Output = { fd, name: fd === 1 ? "its output" : "its errors", end: null, readers: spyOn(stream, "getReader") };
    return [output];
  });
  // While the program is being loaded, the machine refuses this look for a moment.
  let nextLook: ReturnType<typeof setTimeout> | undefined;
  const findEnds = (tries: number) => {
    for (const output of outputs) output.end ??= orNull(() => readlinkSync(`/proc/${child.pid}/fd/${output.fd}`));
    if (tries === 0 || outputs.every(({ end }) => end !== null)) return;
    // runtime-timer: only a test looks here, at most 50 times, and stop() ends it with the test.
    nextLook = setTimeout(() => findEnds(tries - 1), 1);
  };
  findEnds(50);

  const describeOpen = () => {
    const processOpen = Bun.peek.status(child.exited) === "pending";
    const openOutputs = outputs.filter(({ readers }) => {
      const reader = readers.mock.results.at(-1)?.value;
      return !(reader instanceof ReadableStreamDefaultReader) || Bun.peek.status(reader.closed) === "pending";
    });
    if (!processOpen && openOutputs.length === 0) return null;

    const waited = ((performance.now() - startedAt) / 1000).toFixed(1);
    const open = [...(processOpen ? ["the process"] : []), ...openOutputs.map(({ name }) => name)].join(", ");
    const report = (verdict: string, lines: string[] = []) =>
      [`A local command is still open after ${waited} s. Still open: ${open}.`, verdict, ...lines].join("\n");
    if (!existsSync("/proc/self/stat"))
      return report("Cannot tell whether the command had ended: this machine does not show its processes.");

    const all = machineProcesses();
    const holders = all.filter(({ pid }) => pid !== process.pid && openOutputs.some(({ end }) => end !== null && holds(pid, end)));
    // The command leads a session of its own, so this also finds what its shell started.
    const lines = all.filter((entry) => entry.pid === child.pid || entry.session === child.pid || holders.includes(entry)).map(line);
    const own = all.find(({ pid }) => pid === child.pid);
    if (processOpen) {
      return own && own.state !== "Z"
        ? report("The command had NOT ended: its process is still there. What it waits for:", lines)
        : report(
            `The command HAD ENDED, and its end was not noticed: its process ${own ? "has ended and was not collected" : "is gone"}.`,
            lines,
          );
    }
    if (holders.length > 0) return report("The command had ended, but another program still holds what is open:", lines);
    return openOutputs.some(({ end }) => end === null)
      ? report("The command had ended. Cannot tell whether another program still holds what is open.")
      : report("The command HAD ENDED and no other program holds what is open, and that end was not noticed.");
  };
  return { describeOpen, stop: () => clearTimeout(nextLook) };
};

/**
 * Call it once in a test file that starts real local commands. Shortly before the limit of a test
 * it says what a command still waits for; the test then fails as it would without it (#6799).
 */
export const reportOpenLocalCommands = (afterMs = 4_500): void => {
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
    const timer = setTimeout(() => {
      const reports = commands.map(({ describeOpen }) => describeOpen()).filter((report) => report !== null);
      for (const report of reports) console.error(report);
      if (commands.length > 0 && reports.length === 0) console.error("This test still waits, but not for a local command: all had ended.");
    }, afterMs);
    stop = () => {
      clearTimeout(timer);
      for (const command of commands) command.stop();
      spawn.mockRestore();
    };
  });
  afterEach(() => stop());
};
