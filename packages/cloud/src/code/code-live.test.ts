import { afterEach, expect, spyOn, test } from "bun:test";
import * as live from "../browser/live";
import { followCodeRuns } from "../ssr/code-page/code-live";
import { CodeRunEventSchema } from "./live-events";

const event = {
  type: "code.run" as const,
  runId: "11111111-1111-4111-8111-111111111111",
  state: "running" as const,
  at: "2026-11-14T12:00:00.000Z",
};
const spies: { mockRestore(): void }[] = [];
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

test("Code run hints contain only a stable ID, state, timestamp, the run's automation and when it was created", () => {
  expect(CodeRunEventSchema.parse(event)).toEqual(event);
  const placed = { ...event, entrypoint: "wochenbericht", createdAt: "2026-11-14T11:59:58.000Z" };
  expect(CodeRunEventSchema.parse(placed)).toEqual(placed);
  expect(CodeRunEventSchema.parse({ ...event, state: "cancelled" }).state).toBe("cancelled");
  for (const extra of [
    { payload: "private" },
    { name: "private" },
    { state: "paused" },
    { at: "today" },
    { entrypoint: "" },
    { entrypoint: "x".repeat(513) },
    { createdAt: "yesterday" },
  ])
    expect(CodeRunEventSchema.safeParse({ ...event, ...extra }).success).toBe(false);
});

test("the cross-app helper follows Core, forwards hints, separates resync, and disposes", async () => {
  let deliver = async (_data: unknown) => {};
  let resync = async () => {};
  let caughtUp = (_value: boolean) => {};
  let closed = false;
  const calls: unknown[] = [];
  const spy = spyOn(live, "liveConnection").mockImplementation((url) => {
    calls.push(url);
    return {
      subscribe: (channel, scope, handlers) => {
        calls.push({ channel, scope, cursor: handlers.cursor });
        deliver = async (data) => handlers.apply([{ data: handlers.parse(data), cursor: "cursor" }]);
        resync = handlers.resync;
        caughtUp = (value) => handlers.caughtUp?.(value);
        return {
          close: () => {
            closed = true;
          },
        };
      },
    };
  });
  spies.push(spy);
  const runs: unknown[] = [];
  let reloads = 0;
  const stop = followCodeRuns(
    "c_test",
    (run) => {
      runs.push(run);
    },
    () => {
      reloads++;
    },
  );
  expect(calls).toEqual(["/api/ai/live", { channel: "code", scope: { codeId: "c_test" }, cursor: null }]);
  caughtUp(false);
  expect(reloads).toBe(0);
  caughtUp(true);
  await Promise.resolve();
  expect(reloads).toBe(1);
  await deliver(event);
  expect(runs).toEqual([{ runId: event.runId, state: event.state, at: event.at }]);
  await deliver({ ...event, state: "cancelled" });
  expect(runs.at(-1)).toEqual({ runId: event.runId, state: "cancelled", at: event.at });
  // A hint that names its automation and creation time passes both on.
  await deliver({ ...event, state: "succeeded", entrypoint: "wochenbericht", createdAt: "2026-11-14T11:59:58.000Z" });
  expect(runs.at(-1)).toEqual({
    runId: event.runId,
    state: "succeeded",
    at: event.at,
    entrypoint: "wochenbericht",
    createdAt: "2026-11-14T11:59:58.000Z",
  });
  await resync();
  expect(reloads).toBe(2);
  caughtUp(false);
  caughtUp(true);
  expect(reloads).toBe(2);
  expect(runs).toHaveLength(3);
  stop();
  expect(closed).toBe(true);
  await deliver(event);
  expect(runs).toHaveLength(3);
});
