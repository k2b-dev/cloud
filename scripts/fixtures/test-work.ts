import * as bunTest from "bun:test";
import { recordTestTime, rememberDefaultTimeout, rowName, testLimit, testTimesEnv } from "./test-times";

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

/** The `describe` labels of the callback that is being collected. */
let group: readonly string[] = [];

/** `name` and `options` of the test this callback belongs to. */
type Registered = { name: string; options: unknown; group: readonly string[] };

const timed = (registered: Registered, row: readonly unknown[], started: number) => {
  const name = row.length > 0 ? rowName(registered.name, row) : registered.name;
  recordTestTime([...registered.group, name].join(" > "), performance.now() - started, testLimit(registered.options));
};

const observe = (callback: (...args: unknown[]) => unknown, registered?: Registered) => {
  const wrapped = function (this: unknown, ...args: unknown[]) {
    const work: Work = { finished: false, cancelled: false };
    const started = performance.now();
    const result = Reflect.apply(callback, this, args);
    if (!(result instanceof Promise)) {
      if (registered) timed(registered, args, started);
      return result;
    }
    pending.add(work);
    // An untimed callback keeps its chain: one more step would move when its rejection is seen.
    const settled = registered
      ? result.then((value: unknown) => {
          timed(registered, args, started);
          return value;
        })
      : result;
    return settled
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

/** Collects the tests of a `describe` callback under its label. */
const collect = (callback: (...args: unknown[]) => unknown, name: string, outer: readonly string[]) => {
  const wrapped = function (this: unknown, ...args: unknown[]) {
    const before = group;
    group = [...outer, args.length > 0 ? rowName(name, args) : name];
    try {
      return Reflect.apply(callback, this, args);
    } finally {
      group = before;
    }
  };
  Object.defineProperty(wrapped, "length", { value: callback.length });
  return wrapped;
};

type Kind = "test" | "describe" | "hook";

let timing = false;

const registrations = new WeakMap<Function, Function>();
const originals = new WeakMap<object, Function>();
const registration = <T extends Function>(fn: T, kind: Kind): T => {
  const cached = registrations.get(fn);
  if (cached) return cached as T;
  const wrapped = new Proxy(fn, {
    get(target, key) {
      // Bun's native modifier getters require the original ScopeFunctions object.
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? registration(value, kind) : value;
    },
    apply(target, receiver, args) {
      const [name, , options] = args;
      const named = typeof name === "string" || typeof name === "function";
      // Any other first argument is the table of `each` or the condition of `if`.
      const label = typeof name === "string" ? name : typeof name === "function" ? name.name : "";
      const result = Reflect.apply(
        target,
        originals.get(receiver) ?? receiver,
        args.map((value, index) => {
          if (typeof value !== "function" || (named && index === 0)) return value;
          if (kind === "describe") return collect(value, label, group);
          return observe(value, timing && kind === "test" && named ? { name: label, options, group } : undefined);
        }),
      );
      // each/if/skipIf return another registration function; modifiers such
      // as only/skip are reached through get. Preserve their native receivers.
      return typeof result === "function" ? registration(result, kind) : result;
    },
  });
  registrations.set(fn, wrapped);
  originals.set(wrapped, fn);
  return wrapped;
};

/**
 * Install before files register callbacks; only owned databases enable cancellation. With `CLOUD_TEST_TIMES` it also
 * times the tests (`test-times.ts`).
 */
export const observeTestWork = (): void => {
  if (installed) return;
  installed = true;
  timing = Boolean(process.env[testTimesEnv]);
  const times = timing
    ? {
        describe: registration(native.describe, "describe"),
        setDefaultTimeout: (ms: number) => {
          rememberDefaultTimeout(ms);
          native.setDefaultTimeout(ms);
        },
      }
    : {};
  native.mock.module("bun:test", () => ({
    ...native,
    ...times,
    test: registration(native.test, "test"),
    it: registration(native.it, "test"),
    beforeEach: registration(native.beforeEach, "hook"),
    afterEach: registration(native.afterEach, "hook"),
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
