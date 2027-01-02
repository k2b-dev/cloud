/** Says what happened to each request that the load comparison counts as failed. No response content, no header. */
import type { Phase } from "./gateway-load-metrics";

/** Lines of one replica or the gateway that a window prints at most, so a run in which everything fails stays readable. */
export const LOG_LINES_PER_WINDOW = 200;
/** Together five seconds around a request that failed at once. */
const LOG_MARGIN_MS = 2_500;
const PLAIN = /^[A-Za-z0-9_]{1,60}$/;

export type RequestFailure = {
  /** Path of the requested address. */
  path: string;
  /** What the request met: a status, the kind of error, or why it was not sent. */
  reason: string;
  /** When it was due to leave the load generator. */
  at: string;
  ms: number;
  /** Start of the request after the older replica began to stop, negative before; null in a phase without a stop. */
  msAfterStop: number | null;
};

export type FailedRequest = RequestFailure & { label: "release" | "candidate"; round: number; phase: Phase };

/** Into the report and, as its own line, into the output. */
export const recordFailure = (failures: FailedRequest[], failed: FailedRequest, print: (line: string) => void) => {
  failures.push(failed);
  print(`Failed request: ${JSON.stringify(failed)}`);
};

/** Only the type and the code of an error. A message can repeat the address or content. */
export const errorReason = (error: unknown): string => {
  if (!(error instanceof Error)) return "unknown error";
  const name = PLAIN.test(error.name) ? error.name : "Error";
  return "code" in error && typeof error.code === "string" && PLAIN.test(error.code) ? `${name} ${error.code}` : name;
};

/** The times around the failed requests, with overlapping ones joined. */
export const logWindows = (failures: RequestFailure[]): { since: number; until: number }[] => {
  const windows: { since: number; until: number }[] = [];
  for (const { at, ms } of [...failures].sort((a, b) => a.at.localeCompare(b.at))) {
    const since = Date.parse(at) - LOG_MARGIN_MS;
    const until = Math.ceil(Date.parse(at) + ms) + LOG_MARGIN_MS;
    const last = windows.at(-1);
    if (last && since <= last.until) last.until = Math.max(last.until, until);
    else windows.push({ since, until });
  }
  return windows;
};

/** Every line starts with its container, so no log line can act as a workflow command. */
export const printLogsAround = async (
  failures: RequestFailure[],
  containers: { title: string; name: string }[],
  io: {
    logs: (name: string, since: string, until: string) => Promise<string>;
    sleep: (ms: number) => Promise<unknown>;
    now: () => number;
    print: (line: string) => void;
  },
) => {
  for (const window of logWindows(failures)) {
    await io.sleep(Math.max(0, window.until - io.now()));
    const since = new Date(window.since).toISOString();
    const until = new Date(window.until).toISOString();
    for (const { title, name } of containers) {
      io.print(`--- ${title}, ${since} to ${until}`);
      try {
        // Docker returns stdout and stderr apart; each line starts with its time.
        const lines = (await io.logs(name, since, until))
          .split(/\r?\n|\r/)
          .filter(Boolean)
          .sort();
        if (lines.length === 0) io.print(`${title} | (no lines)`);
        for (const line of lines.slice(0, LOG_LINES_PER_WINDOW)) io.print(`${title} | ${line}`);
        if (lines.length > LOG_LINES_PER_WINDOW) io.print(`${title} | (${lines.length - LOG_LINES_PER_WINDOW} later lines left out)`);
      } catch {
        io.print(`${title} | (log could not be read)`);
      }
    }
  }
};
