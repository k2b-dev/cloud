/**
 * Passing tests that used more than half of their time limit, for the notice of `scripts/run-tests.ts`. The runner
 * names a file in `CLOUD_TEST_TIMES`; `test-times-preload.ts` times each test and writes these lines into it. Bun tells no test
 * its limit, so it is put together here as Bun does: the test's own, else the file's `setDefaultTimeout`, else
 * `--timeout`, else 5 s. A limit given to `describe` changes nothing in Bun.
 */
import { appendFileSync, readFileSync } from "node:fs";
import { format } from "node:util";

export const testTimesEnv = "CLOUD_TEST_TIMES";

export type TestTime = { file: string; name: string; ms: number; limit: number };

export const nearLimit = (ms: number, limit: number): boolean => ms > limit / 2 && ms <= limit;

/** The last `--timeout` of a command line, in both spellings. */
export const timeoutFlag = (args: readonly string[]): number | undefined => {
  let found: number | undefined;
  for (const [index, arg] of args.entries()) {
    const value = arg === "--timeout" ? args[index + 1] : arg.startsWith("--timeout=") ? arg.slice("--timeout=".length) : undefined;
    if (value !== undefined && Number.isFinite(Number(value))) found = Number(value);
  }
  return found;
};

/** `--timeout` of this process: a flag of its command line is in no variable of Bun, one of `BUN_OPTIONS` only there. */
const processTimeout = (): number => {
  let line: string[] = [];
  try {
    line = readFileSync("/proc/self/cmdline", "utf8").split("\0");
  } catch {
    const listed = Bun.spawnSync(["ps", "-o", "args=", "-p", String(process.pid)], { stdout: "pipe", stderr: "ignore" });
    line = listed.stdout.toString().trim().split(/\s+/);
  }
  return timeoutFlag([...process.execArgv, ...line]) ?? 5000;
};

let flag: number | undefined;
/** `setDefaultTimeout` holds for the file that calls it. */
let fileDefault: { file: string; ms: number } | undefined;

export const rememberDefaultTimeout = (ms: number): void => {
  fileDefault = { file: Bun.main, ms };
};

/** The limit of a test registered with `options`, asked while it runs. */
export const testLimit = (options: unknown): number => {
  if (typeof options === "number") return options;
  if (typeof options === "object" && options !== null && "timeout" in options && typeof options.timeout === "number")
    return options.timeout;
  if (fileDefault?.file === Bun.main) return fileDefault.ms;
  flag ??= processTimeout();
  return flag;
};

/** The name of one row of `each`: Bun puts the row's values into the name, and gives no way to ask for the result. */
export const rowName = (name: string, row: readonly unknown[]): string => {
  let next = 0;
  return name.replace(/%[sdifjop%]|\$([A-Za-z_][\w.]*)/g, (mark, path: string | undefined) => {
    if (mark === "%%") return "%";
    if (path !== undefined) {
      let value: unknown = row[0];
      for (const key of path.split(".")) value = typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
      return value === undefined ? mark : String(value);
    }
    if (next >= row.length) return mark;
    const value = row[next++];
    return mark === "%p" || (mark === "%s" && typeof value === "object") ? JSON.stringify(value) : format(mark, value);
  });
};

/** Keeps a passed test that used more than half of its limit. A failure to write changes no result. */
export const recordTestTime = (name: string, ms: number, limit: number): void => {
  const target = process.env[testTimesEnv];
  if (!target || !nearLimit(ms, limit)) return;
  const time: TestTime = { file: Bun.main, name, ms: Math.round(ms), limit };
  try {
    appendFileSync(target, `${JSON.stringify(time)}\n`);
  } catch (error) {
    console.warn("[test-times] could not keep the time of a test:", error);
  }
};
