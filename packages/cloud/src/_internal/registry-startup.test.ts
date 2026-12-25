import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { ResourceDriftError, SyncLifecycleError } from "@k2b/sync";
import { JetStreamApiError } from "@nats-io/jetstream";
import * as logging from "../services/logging";
import { createRegistryStartup, RegistrationRefusedError, RegistryStartupEndedError } from "./registry-startup";

const warnings: { message: string; retryInMs: unknown }[] = [];
let logs: ReturnType<typeof spyOn>;
beforeEach(() => {
  warnings.length = 0;
  logs = spyOn(logging, "logger").mockReturnValue({
    debug: () => {},
    info: () => {},
    warn: (message, metadata) => {
      warnings.push({ message, retryInMs: metadata?.retryInMs });
    },
    error: () => {},
  });
});
afterEach(() => {
  logs.mockRestore();
});

const quick = { baseMs: 1, maxMs: 1, jitter: 0 };
const answer = (code: number, err_code: number, description: string) => new JetStreamApiError({ code, err_code, description });
const noAnswer = () => Promise.reject(new Error("timeout"));
const signalListeners = () => process.listenerCount("SIGTERM") + process.listenerCount("SIGINT");

test("repeats a step until it succeeds, one attempt at a time, and logs each failure once", async () => {
  const listeners = signalListeners();
  let attempts = 0;
  let running = 0;
  await createRegistryStartup({ appId: "inventory", backoff: quick }).run("register the app", async () => {
    attempts++;
    running++;
    expect(running).toBe(1);
    await Bun.sleep(1);
    running--;
    // Several timeouts of one `sync.ready()` arrive as a lifecycle error.
    if (attempts === 1) throw new SyncLifecycleError("sync.ready() failed: timeout | timeout");
    if (attempts === 2) await noAnswer();
  });
  expect(attempts).toBe(3);
  expect(warnings.map(({ message }) => message)).toEqual(Array(2).fill("The app registry did not answer; trying again"));
  expect(signalListeners()).toBe(listeners);
});

test("ends with one line that names the app, the wait and the last error once all steps used up their time", async () => {
  const startup = createRegistryStartup({ appId: "inventory", budgetMs: 100, backoff: quick });
  await startup.run("read the registered apps", () => Bun.sleep(60));
  const startedAt = performance.now();
  const ended = await startup.run("register the app", noAnswer).catch((error: unknown) => error);
  // The first step already took most of the shared allowance.
  expect(performance.now() - startedAt).toBeLessThan(95);
  expect(ended).toBeInstanceOf(RegistryStartupEndedError);
  expect(ended).toMatchObject({
    reason: "unanswered",
    message:
      'App "inventory" stops: the app registry in NATS did not answer for 0.1 seconds while it waited to register the app (last error: timeout)',
  });
  const attempts = warnings.length;
  await Bun.sleep(10);
  expect(warnings).toHaveLength(attempts);
});

test("an attempt that never settles still ends", async () => {
  const startup = createRegistryStartup({ appId: "inventory", budgetMs: 10 });
  await expect(startup.run("register the app", () => new Promise(() => {}))).rejects.toMatchObject({ reason: "unanswered" });
});

test("a refusal fails at once", async () => {
  for (const refusal of [
    new RegistrationRefusedError("SDK export name collision"),
    new ResourceDriftError("KV_apps", []),
    answer(500, 10074, "replicas > 1 not supported in non-clustered mode"),
  ]) {
    let attempts = 0;
    const failed = createRegistryStartup({ appId: "inventory" }).run("register the app", async () => {
      attempts++;
      throw refusal;
    });
    await expect(failed).rejects.toBe(refusal);
    expect(attempts).toBe(1);
  }
  expect(warnings).toEqual([]);
});

test("what JetStream answers only shortly after a stall is asked again", async () => {
  const answers = [answer(503, 10008, "JetStream system temporarily unavailable"), answer(404, 10014, "consumer not found")];
  await createRegistryStartup({ appId: "inventory", backoff: quick }).run("read the registered apps", async () => {
    const failure = answers.shift();
    if (failure) throw failure;
  });
  expect(answers).toEqual([]);
  expect(warnings).toHaveLength(2);
});

test("a stop signal ends the wait between two attempts", async () => {
  const listeners = signalListeners();
  const startup = createRegistryStartup({ appId: "inventory", backoff: { baseMs: 60_000, maxMs: 60_000, jitter: 0 } });
  const waiting = startup.run("register the app", noAnswer);
  const ended = waiting.catch((error: unknown) => error);
  while (warnings.length === 0) await Bun.sleep(1);
  process.emit("SIGTERM");
  expect(await ended).toMatchObject({ reason: "stopped", message: "Stopping: inventory" });
  expect(signalListeners()).toBe(listeners);
});

test("twenty apps that fail together ask again at different moments", async () => {
  let draw = 0;
  const random = spyOn(Math, "random").mockImplementation(() => (draw++ % 20) / 20);
  try {
    const ended = Array.from({ length: 20 }, (_, index) =>
      createRegistryStartup({ appId: `app-${index}`, budgetMs: 20 })
        .run("register the app", noAnswer)
        .catch(() => {}),
    );
    await Promise.all(ended);
  } finally {
    random.mockRestore();
  }
  const delays = warnings.map(({ retryInMs }) => Number(retryInMs)).sort((a, b) => a - b);
  expect(new Set(delays).size).toBe(20);
  expect(delays[0]).toBe(1_000);
  expect(delays.at(-1)).toBeGreaterThan(2_800);
});
