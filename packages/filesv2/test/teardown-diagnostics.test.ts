import { afterEach, beforeEach, expect, jest, mock, spyOn, test } from "bun:test";
import { withTeardownDiagnostics } from "./teardown-diagnostics";

let report: ReturnType<typeof spyOn<typeof console, "error">>;
beforeEach(() => {
  jest.useFakeTimers();
  report = spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  report.mockRestore();
  jest.useRealTimers();
});

test("a slow DROP names its step and captures database waits before the hook deadline", async () => {
  const cleanup = Promise.withResolvers<void>();
  const snapshot = Promise.withResolvers<string>();
  const describe = mock(() => snapshot.promise);
  let finished = false;
  const pending = withTeardownDiagnostics("DROP DATABASE owned_test", () => cleanup.promise, describe).then(() => {
    finished = true;
  });
  try {
    jest.advanceTimersByTime(1_000);
    expect(report).toHaveBeenCalledWith("DROP DATABASE owned_test is still running after 1000 ms");
    // Start the snapshot, then finish the DROP while the snapshot is still running.
    await Promise.resolve();
    expect(describe).toHaveBeenCalledTimes(1);
    cleanup.resolve();
    await Promise.resolve();
    expect(finished).toBe(false);
    snapshot.resolve("Database activity: wait=IPC:ProcSignalBarrier blocked by 123");
    await pending;
    expect(report).toHaveBeenCalledWith("DROP DATABASE owned_test:\nDatabase activity: wait=IPC:ProcSignalBarrier blocked by 123");
  } finally {
    cleanup.resolve();
    snapshot.resolve("released");
    await pending;
  }
});

test("fast cleanup cancels the diagnostic timer", async () => {
  const describe = mock(async () => "unexpected snapshot");
  await withTeardownDiagnostics("close clients", async () => {}, describe);
  jest.advanceTimersByTime(5_000);
  expect(describe).not.toHaveBeenCalled();
  expect(report).not.toHaveBeenCalled();
});

test("a cleanup failure retains its cause, names its step and cancels diagnostics", async () => {
  const failure = new Error("connection failed");
  const describe = mock(async () => "unexpected snapshot");
  await expect(
    withTeardownDiagnostics(
      "close clients",
      async () => {
        throw failure;
      },
      describe,
    ),
  ).rejects.toMatchObject({ message: "close clients failed", cause: failure });
  jest.advanceTimersByTime(5_000);
  expect(describe).not.toHaveBeenCalled();
  expect(report).not.toHaveBeenCalled();
});

test("a failed snapshot is reported without replacing the cleanup result", async () => {
  const cleanup = Promise.withResolvers<void>();
  const pending = withTeardownDiagnostics(
    "DROP DATABASE owned_test",
    () => cleanup.promise,
    async () => {
      throw new Error("observer unavailable");
    },
  );
  try {
    jest.advanceTimersByTime(1_000);
  } finally {
    cleanup.resolve();
    await pending;
  }
  expect(report).toHaveBeenCalledWith("DROP DATABASE owned_test: database activity unavailable: Error: observer unavailable");
});
