import { expect, mock, test } from "bun:test";
import { slowRunnerError, warmUp } from "../test/browser";

// Warm scenes of WebKit warm-ups in runs 43836439570 and 43840817498: shards of normal runners, then shard 17, where
// bun install already took 20 s instead of 3–8 s and 14 recovery tests ran into their 5 s one after another (#3526).
const normalRunners = [
  [768, 845, 781],
  [1345, 1614, 1175],
  [1387, 1583, 1164],
];
const slowRunner = [5402, 4387, 4396];

test("a normal runner's warm-up lets the browser suites run", () => {
  for (const scenes of normalRunners) expect(slowRunnerError(scenes)).toBeUndefined();
});

test("a runner that needs half a test's 5 s for each warm scene stops before the first suite", () => {
  expect(slowRunnerError(slowRunner)).toContain("at least 4387 ms");
  // One slow scene on a normal runner is a hiccup; only the fastest scene speaks for the runner.
  expect(slowRunnerError([900, 4800, 1000])).toBeUndefined();
});

// The four warm-up scenes of run 52817675812, whose map scene ran into the warm-up's 2 minutes.
const verySlowRunner = [28_000, 10_600, 11_000, 10_700];
const quickRunner = [2500, 1300, 1400, 1100];
const measured = (times: number[]) => times.map((ms) => async () => ms);
const never = () => new Promise<never>(() => {});
// Whatever the warm-up can still do without its hanging step, it has done after one turn of the event loop.
const afterOneTurn = <T>(run: Promise<T>) => Promise.race([run, Bun.sleep(0).then(() => "still running" as const)]);

test("slow scenes end the warm-up with the message before the map begins", async () => {
  const map = mock(async () => {});
  expect(await warmUp(measured(verySlowRunner), map)).toContain("at least 10600 ms");
  expect(map).not.toHaveBeenCalled();
});

test("a map that never gets ready on a quick runner is left to the time limit, never called a slow runner", async () => {
  const map = mock(never);
  expect(await afterOneTurn(warmUp(measured(quickRunner), map))).toBe("still running");
  expect(map).toHaveBeenCalled();

  const timeout = new Error("locator.waitFor: Timeout 30000ms exceeded.");
  const ended = await warmUp(measured(quickRunner), () => Promise.reject(timeout)).catch((error: unknown) => error);
  expect(ended).toBe(timeout);
});

test("a scene that never ends gives no message and no map", async () => {
  const map = mock(async () => {});
  const scenes = [...measured(verySlowRunner.slice(0, 3)), never];
  expect(await afterOneTurn(warmUp(scenes, map))).toBe("still running");
  expect(map).not.toHaveBeenCalled();
});

test("one slow scene among quick ones gives no message and the map is drawn", async () => {
  for (const times of [
    [28_000, 1300, 1400, 1100],
    [2500, 1300, 11_000, 1100],
  ]) {
    const map = mock(async () => {});
    expect(await warmUp(measured(times), map)).toBeUndefined();
    expect(map).toHaveBeenCalled();
  }
});
