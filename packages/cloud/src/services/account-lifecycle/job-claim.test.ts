import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { withJobClaim } from "./job-claim";

const ackWaitMs = 120_000;
const SECOND = 1_000;

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

/** The broker's side of a claim: it goes to another worker once `ackWaitMs` pass without a report. */
const claim = (report: () => Promise<void> = async () => {}) => {
  const stop = new AbortController();
  const state = { reports: 0, silentMs: 0, longestSilenceMs: 0, errors: [] as unknown[], stop };
  const context = {
    signal: stop.signal,
    heartbeat: async () => {
      state.reports++;
      await report();
      state.silentMs = 0;
    },
  };
  const options = { ackWaitMs, onError: (error: unknown) => state.errors.push(error) };
  /** Moves the clock in steps of a second, so that each report settles before the next step. */
  const pass = async (ms: number) => {
    for (let at = 0; at < ms; at += SECOND) {
      state.silentMs += SECOND;
      state.longestSilenceMs = Math.max(state.longestSilenceMs, state.silentMs);
      jest.advanceTimersByTime(SECOND);
      for (let turn = 0; turn < 10; turn++) await Promise.resolve();
    }
  };
  return { state, context, options, pass };
};

test("a single step of five minutes keeps its claim", async () => {
  const { state, context, options, pass } = claim();
  const step = Promise.withResolvers<string>();
  const run = withJobClaim(context, options, () => step.promise);
  await pass(300 * SECOND);
  expect(state.longestSilenceMs).toBeLessThan(ackWaitMs / 2);
  expect(state.reports).toBe(10);
  step.resolve("done");
  expect(await run).toBe("done");
});

test("a run of ten seconds reports at most once, however many steps it takes", async () => {
  const { state, context, options, pass } = claim();
  await withJobClaim(context, options, async () => {
    for (let step = 0; step < 10; step++) await pass(SECOND);
  });
  expect(state.reports).toBeLessThanOrEqual(1);
});

test("nothing is reported after success, an error or an abort", async () => {
  for (const end of ["success", "error", "abort"] as const) {
    const { state, context, options, pass } = claim();
    const step = Promise.withResolvers<void>();
    const run = withJobClaim(context, options, async (signal) => {
      await step.promise;
      signal.throwIfAborted();
    });
    await pass(40 * SECOND);
    if (end === "abort") {
      state.stop.abort(new Error("stopping"));
      // The step in flight still works, so its claim stays until it has ended.
      await pass(150 * SECOND);
      expect(state.longestSilenceMs).toBeLessThan(ackWaitMs / 2);
    }
    if (end === "error") step.reject(new Error("failed step"));
    else step.resolve();
    if (end === "success") await run;
    else await expect(run).rejects.toThrow(end === "error" ? "failed step" : "stopping");
    const reports = state.reports;
    await pass(600 * SECOND);
    expect(state.reports).toBe(reports);
  }
});

test("a report in flight at the end starts no new watch", async () => {
  const report = Promise.withResolvers<void>();
  const { context, options, pass } = claim(() => report.promise);
  const step = Promise.withResolvers<void>();
  let aborted = false;
  const run = withJobClaim(context, options, async (signal) => {
    signal.addEventListener("abort", () => (aborted = true));
    await step.promise;
  });
  await pass(31 * SECOND);
  step.resolve();
  await run;
  report.resolve();
  await pass(600 * SECOND);
  expect(aborted).toBe(false);
});

test("a failed report is handed on and the next one keeps the claim", async () => {
  let failures = 2;
  const { state, context, options, pass } = claim(async () => {
    if (failures-- > 0) throw new Error("broker unavailable");
  });
  const step = Promise.withResolvers<void>();
  const run = withJobClaim(context, options, async (signal) => {
    await step.promise;
    signal.throwIfAborted();
  });
  await pass(300 * SECOND);
  expect(state.errors).toEqual([new Error("broker unavailable"), new Error("broker unavailable")]);
  expect(state.longestSilenceMs).toBeLessThan(ackWaitMs);
  step.resolve();
  await run;
});

test("the run stops before another worker can take it over when reports fail or hang", async () => {
  const outages = [() => Promise.reject(new Error("broker unavailable")), () => new Promise<void>(() => {})];
  for (const outage of outages) {
    const { state, context, options, pass } = claim(outage);
    let stoppedAfterMs = 0;
    const run = withJobClaim(context, options, async (signal) => {
      const stopped = Promise.withResolvers<void>();
      signal.addEventListener("abort", () => {
        stoppedAfterMs = state.silentMs;
        stopped.resolve();
      });
      await stopped.promise;
      signal.throwIfAborted();
    });
    // Attach the expectation first: the run fails while the clock moves.
    const failed = expect(run).rejects.toThrow("claim of this job could not be renewed");
    await pass(ackWaitMs);
    await failed;
    expect(stoppedAfterMs).toBeGreaterThan(ackWaitMs / 2);
    expect(stoppedAfterMs).toBeLessThan(ackWaitMs);
  }
});
