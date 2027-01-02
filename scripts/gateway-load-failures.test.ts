import { expect, test } from "bun:test";
import { type LoadAnswer, sendLoad } from "./gateway-load";
import {
  errorReason,
  type FailedRequest,
  LOG_LINES_PER_WINDOW,
  logWindows,
  printLogsAround,
  type RequestFailure,
  recordFailure,
} from "./gateway-load-failures";

test("a made-up failure is named in the report and in the output, without content", async () => {
  const report: FailedRequest[] = [];
  const output: string[] = [];
  const answers: (() => LoadAnswer)[] = [
    () => ({ status: 200 }),
    () => ({ status: 503 }),
    () => {
      throw Object.assign(new TypeError("http://secret.test/?token=1 closed"), { code: "ECONNRESET" });
    },
    () => ({ status: 200 }),
  ];
  let sent = 0;
  const metrics = await sendLoad({
    requests: answers.length,
    path: "/auth/login",
    send: async () => answers[sent++]!(),
    swap: async () => {},
    onFailure: (failure) => recordFailure(report, { label: "candidate", round: 4, phase: "swap", ...failure }, (line) => output.push(line)),
  });

  expect(sent).toBe(answers.length);
  expect(metrics.errors).toBe(2);
  expect(report.map(({ label, round, phase, path, reason }) => ({ label, round, phase, path, reason }))).toEqual([
    { label: "candidate", round: 4, phase: "swap", path: "/auth/login", reason: "status 503" },
    { label: "candidate", round: 4, phase: "swap", path: "/auth/login", reason: "TypeError ECONNRESET" },
  ]);
  for (const failed of report) {
    expect(failed.ms).toBeGreaterThanOrEqual(0);
    expect(failed.msAfterStop).toBeGreaterThan(0);
    expect(Number.isNaN(Date.parse(failed.at))).toBe(false);
  }
  expect(output).toEqual(report.map((failed) => `Failed request: ${JSON.stringify(failed)}`));
  expect(output.join()).not.toContain("secret");
});

test("a phase without a stop names no time after one", async () => {
  const failures: RequestFailure[] = [];
  await sendLoad({
    requests: 1,
    path: "/auth/login",
    send: async () => ({ status: 502 }),
    onFailure: (failure) => failures.push(failure),
  });
  expect(failures.map((failure) => failure.msAfterStop)).toEqual([null]);
});

test("only the type and the code of an error are kept", () => {
  expect(errorReason(new DOMException("took too long", "TimeoutError"))).toBe("TimeoutError");
  expect(errorReason(Object.assign(new Error("x"), { code: "with spaces and /path" }))).toBe("Error");
  expect(errorReason("a string that could be anything")).toBe("unknown error");
});

const failure = (at: string, ms: number): RequestFailure => ({ path: "/auth/login", reason: "status 503", at, ms, msAfterStop: 10 });

test("failures close together share five seconds of log", () => {
  const windows = logWindows([
    failure("2027-01-02T10:00:10.000Z", 2_000),
    failure("2027-01-02T10:00:09.000Z", 3),
    failure("2027-01-02T10:01:00.000Z", 3),
  ]);
  expect(windows.map(({ since, until }) => [new Date(since).toISOString(), new Date(until).toISOString()])).toEqual([
    ["2027-01-02T10:00:06.500Z", "2027-01-02T10:00:14.500Z"],
    ["2027-01-02T10:00:57.500Z", "2027-01-02T10:01:02.503Z"],
  ]);
});

test("the log lines of each container are printed in order, prefixed and bounded", async () => {
  const output: string[] = [];
  const waited: number[] = [];
  await printLogsAround(
    [failure("2027-01-02T10:00:00.000Z", 0)],
    [
      { title: "gateway", name: "g" },
      { title: "older core", name: "old" },
      { title: "newer core", name: "new" },
    ],
    {
      logs: async (name) => {
        if (name === "new") throw new Error("gone");
        if (name === "old") return Array.from({ length: LOG_LINES_PER_WINDOW + 3 }, () => "line").join("\n");
        return "2027-01-02T10:00:01Z later\n2027-01-02T09:59:59Z ::error::earlier";
      },
      sleep: async (ms) => void waited.push(ms),
      now: () => Date.parse("2027-01-02T10:00:01.000Z"),
      print: (line) => output.push(line),
    },
  );
  expect(waited).toEqual([1_500]);
  expect(output.slice(0, 3)).toEqual([
    "--- gateway, 2027-01-02T09:59:57.500Z to 2027-01-02T10:00:02.500Z",
    "gateway | 2027-01-02T09:59:59Z ::error::earlier",
    "gateway | 2027-01-02T10:00:01Z later",
  ]);
  expect(output.filter((line) => line === "older core | line")).toHaveLength(LOG_LINES_PER_WINDOW);
  expect(output).toContain("older core | (3 later lines left out)");
  expect(output.at(-1)).toBe("newer core | (log could not be read)");
});
