import * as bunTest from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describeDatabaseActivity } from "./database-activity";
import { readTestTarget } from "./test-infra-env";

// Bun drops a timed-out callback's promise handler. Catching that promise from
// the side does not stop Bun reporting its late rejection between later tests.
// Keep the cancellation inside the callback boundary instead.
const native = { ...bunTest };
type Work = { finished: boolean; cancelled: boolean };
const pending = new Set<Work>();
let installed = false;

const endedByGuard = (error: unknown): error is Error => {
  if (!(error instanceof Error)) return false;
  const errno = "errno" in error ? error.errno : undefined;
  const code = "code" in error ? error.code : undefined;
  return [errno, code].some(
    (value) =>
      value === "57014" || value === "57P01" || value === "ERR_POSTGRES_CONNECTION_CLOSED" || value === "ERR_POSTGRES_EXPECTED_REQUEST",
  );
};

const observe = (callback: (...args: unknown[]) => unknown) => {
  const wrapped = function (this: unknown, ...args: unknown[]) {
    const work: Work = { finished: false, cancelled: false };
    const result = Reflect.apply(callback, this, args);
    if (!(result instanceof Promise)) return result;
    pending.add(work);
    return result
      .catch((error: unknown) => {
        // Only a callback already abandoned by the runner, followed by our
        // private-database cancellation, may consume the cancellation error.
        if (!work.cancelled || !endedByGuard(error)) throw error;
        console.warn("[test-infra] the guard ended a timed-out callback:", error.message);
      })
      .finally(() => pending.delete(work));
  };
  // Bun uses arity to distinguish done callbacks and parameterized tests.
  Object.defineProperty(wrapped, "length", { value: callback.length });
  return wrapped;
};

const registrations = new WeakMap<Function, Function>();
const originals = new WeakMap<object, Function>();
const registration = <T extends Function>(fn: T): T => {
  const cached = registrations.get(fn);
  if (cached) return cached as T;
  const wrapped = new Proxy(fn, {
    get(target, key) {
      // Bun's native modifier getters require the original ScopeFunctions object.
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? registration(value) : value;
    },
    apply(target, receiver, args) {
      const result = Reflect.apply(
        target,
        originals.get(receiver) ?? receiver,
        args.map((value) => (typeof value === "function" ? observe(value) : value)),
      );
      // each/if/skipIf return another registration function; modifiers such
      // as only/skip are reached through get. Preserve their native receivers.
      return typeof result === "function" ? registration(result) : result;
    },
  });
  registrations.set(fn, wrapped);
  originals.set(wrapped, fn);
  return wrapped;
};

type HookName = "beforeAll" | "beforeEach" | "afterEach" | "afterAll";
type Hook = typeof native.afterAll;

const workspaceRoot = join(import.meta.dir, "../..");

/** Bun's own rule: `setDefaultTimeout()`, else `--timeout`, else 5 s. */
const defaultTimeout = (): number => {
  // `bun test` leaves its own options out of process.argv and process.execArgv. Only Linux tells them.
  const commandLine = "/proc/self/cmdline";
  const argv = existsSync(commandLine) ? readFileSync(commandLine, "utf8").split("\0") : [];
  const index = argv.findLastIndex((arg) => arg === "--timeout" || arg.startsWith("--timeout="));
  const value = index < 0 ? undefined : (argv[index]?.split("=")[1] ?? argv[index + 1]);
  return Number(value) || 5_000;
};
let hookTimeout = defaultTimeout();

const hookLimit = (options: unknown): number => {
  const limit = typeof options === "object" && options !== null && "timeout" in options ? options.timeout : options;
  return typeof limit === "number" ? limit : hookTimeout;
};

/** Where the hook was registered, because Bun reports one that ran out of time only as "(unnamed)". */
const registeredAt = (): string => {
  const frames = new Error().stack?.split("\n").slice(1) ?? [];
  const place = frames
    .map((frame) => /\(?(\/[^()]+:\d+):\d+\)?$/.exec(frame)?.[1])
    .find((path) => path && !path.startsWith(import.meta.path));
  return place ? relative(workspaceRoot, place) : "an unknown place";
};

/**
 * Logs what the database does shortly before a hook runs out of time. Bun ends the process right after the last hook,
 * and the server then drops the statement that held it up, so nobody can look afterwards.
 */
const watch = (name: HookName, place: string, limit: number, callback: Parameters<Hook>[0]) => {
  const watched = function (this: unknown, ...args: unknown[]) {
    const result = Reflect.apply(callback, this, args);
    const database = readTestTarget(process.env, "database");
    if (!(result instanceof Promise) || !database) return result;
    // The snapshot has to be in the log before the limit, also on a busy machine: half of it is left, at most 5 s.
    const after = limit - Math.min(limit / 2, 5_000);
    const timer = setTimeout(async () => {
      const activity = await describeDatabaseActivity(database, Math.max(1, Math.floor((limit - after) / 1_000)));
      console.error(`[test-infra] ${name} at ${place} still runs after ${after / 1_000} s, its limit is ${limit / 1_000} s.\n${activity}`);
    }, after);
    return result.finally(() => clearTimeout(timer));
  };
  // Bun uses arity to distinguish done callbacks.
  Object.defineProperty(watched, "length", { value: callback.length });
  return watched;
};

const hook =
  (name: HookName): Hook =>
  (callback, options) =>
    native[name](watch(name, registeredAt(), hookLimit(options), callback), options);

/** Bun's hooks; before one of them runs out of time, the log says what the database does. */
export const hooks = {
  beforeAll: hook("beforeAll"),
  beforeEach: hook("beforeEach"),
  afterEach: hook("afterEach"),
  afterAll: hook("afterAll"),
};

/** Install before files register callbacks; only owned databases enable cancellation. */
export const observeTestWork = (): void => {
  if (installed) return;
  installed = true;
  native.mock.module("bun:test", () => ({
    ...native,
    test: registration(native.test),
    it: registration(native.it),
    ...hooks,
    beforeEach: registration(hooks.beforeEach),
    afterEach: registration(hooks.afterEach),
    setDefaultTimeout: (milliseconds: number) => {
      hookTimeout = milliseconds;
      native.setDefaultTimeout(milliseconds);
    },
  }));
};

/** Private-database suites run serially: at preload afterEach, pending callbacks timed out. */
export const finishTestWork = (): void => {
  for (const work of pending) work.finished = true;
};

/** Called before issuing cancellation, since the SQL rejection can arrive first. */
export const cancellingTestWork = (): void => {
  for (const work of pending) if (work.finished) work.cancelled = true;
};
