import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import * as logging from "../services/logging";
import { endOnStopSignal } from "./startup-stop";

const events: string[] = [];
const signals = ["SIGTERM", "SIGINT"] as const;
const listeners = () => signals.map((signal) => process.listenerCount(signal));
let spies: { mockRestore: () => void }[] = [];
beforeEach(() => {
  events.length = 0;
  const log = (message: string) => {
    events.push(message);
  };
  spies = [
    spyOn(logging, "logger").mockReturnValue({ debug: log, info: log, warn: log, error: log }),
    spyOn(process, "exit").mockImplementation((code) => {
      events.push(`exit ${code}`);
      return undefined as never;
    }),
  ];
});
afterEach(() => {
  for (const spy of spies) spy.mockRestore();
});

for (const signal of signals)
  test(`${signal} says farewell once, ends with status 0 and lets the start go no further`, async () => {
    const before = listeners();
    const farewell = Promise.withResolvers<void>();
    const waiting = Promise.withResolvers<void>();
    void endOnStopSignal("inventory", async (stop) => {
      stop.withdraw = () => {
        events.push("withdraw");
        return farewell.promise;
      };
      await stop.checkpoint();
      events.push("waits");
      await waiting.promise;
      await stop.checkpoint();
      events.push("goes on");
    });
    await Promise.resolve();
    expect(listeners()).toEqual(before.map((count) => count + 1));
    const [end] = process.listeners(signal).slice(-1);
    try {
      process.emit(signal);
      process.emit(signal);
      waiting.resolve();
      await Bun.sleep(0);
      expect(events).toEqual(["waits", "Stopping: inventory", "withdraw"]);
      farewell.resolve();
      await Bun.sleep(0);
      expect(events).toEqual(["waits", "Stopping: inventory", "withdraw", "exit 0"]);
    } finally {
      // The process would be gone by now.
      for (const each of signals) process.off(each, end as () => void);
    }
  });

test("a finished or failed start leaves no listener of its own", async () => {
  const before = listeners();
  const running = () => {};
  await endOnStopSignal("inventory", async () => {
    process.on("SIGTERM", running);
  });
  expect(process.listeners("SIGTERM").at(-1)).toBe(running);
  process.off("SIGTERM", running);
  expect(listeners()).toEqual(before);
  await expect(endOnStopSignal("inventory", () => Promise.reject(new Error("no setup")))).rejects.toThrow("no setup");
  expect(listeners()).toEqual(before);
});
