/**
 * Preload of `scripts/run-tests.ts`, given in `BUN_OPTIONS` so that a `bun test` which a test starts itself times its
 * tests too. It wraps `test` only to read a passing test's time, name and limit. Every other process that inherits the
 * variable is left alone, and so is a run with a test database: there `test-work.ts` watches the tests, and this
 * preload never stands beside it.
 */
import * as bunTest from "bun:test";
import { recordTestTime, rememberDefaultTimeout, rowName, testLimit, testTimesEnv } from "./test-times";

const native = { ...bunTest };

type Kind = "test" | "describe";
type Callback = (...args: unknown[]) => unknown;

/** The `describe` labels of the callback that is being collected. */
let group: readonly string[] = [];

const timed = (callback: Callback, label: string, options: unknown, outer: readonly string[]) => {
  const wrapped = function (this: unknown, ...args: unknown[]) {
    const started = performance.now();
    const record = () => {
      const name = args.length > 0 ? rowName(label, args) : label;
      recordTestTime([...outer, name].join(" > "), performance.now() - started, testLimit(options));
    };
    const result = Reflect.apply(callback, this, args);
    if (!(result instanceof Promise)) {
      record();
      return result;
    }
    return result.then((value: unknown) => {
      record();
      return value;
    });
  };
  // Bun uses arity to distinguish done callbacks and parameterized tests.
  Object.defineProperty(wrapped, "length", { value: callback.length });
  return wrapped;
};

/** Collects the tests of a `describe` callback under its label. */
const collect = (callback: Callback, label: string, outer: readonly string[]) => {
  const wrapped = function (this: unknown, ...args: unknown[]) {
    const before = group;
    group = [...outer, args.length > 0 ? rowName(label, args) : label];
    try {
      return Reflect.apply(callback, this, args);
    } finally {
      group = before;
    }
  };
  Object.defineProperty(wrapped, "length", { value: callback.length });
  return wrapped;
};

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
          if (!named || index === 0 || typeof value !== "function") return value;
          return kind === "describe" ? collect(value, label, group) : timed(value, label, options, group);
        }),
      );
      // each/if/skipIf return another registration function.
      return typeof result === "function" ? registration(result, kind) : result;
    },
  });
  registrations.set(fn, wrapped);
  originals.set(wrapped, fn);
  return wrapped;
};

if (process.env[testTimesEnv] && !process.env.CLOUD_TEST_DATABASE_URL && /\.(test|spec)\.[tj]sx?$/.test(Bun.main)) {
  native.mock.module("bun:test", () => ({
    ...native,
    test: registration(native.test, "test"),
    it: registration(native.it, "test"),
    describe: registration(native.describe, "describe"),
    setDefaultTimeout: (ms: number) => {
      rememberDefaultTimeout(ms);
      native.setDefaultTimeout(ms);
    },
  }));
}
