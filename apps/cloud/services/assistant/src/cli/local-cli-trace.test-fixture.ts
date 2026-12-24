import { afterAll, mock, test as nativeTest, onTestFinished } from "bun:test";
import * as fs from "node:fs/promises";

const originalFs = { ...fs };
const LIMIT = 128;

// A restored module mock is still process-wide. Only our private child suites
// may replace the filesystem exports; never install this in the package run.
const replaceFs = (factory: () => object) => {
  if (process.env.ASSISTANT_LOCAL_CLI_CHILD === "1") mock.module("node:fs/promises", factory);
  else throw new Error("ASSISTANT_CLI_TRACE_REQUIRES_CHILD: run this diagnostic in its private test process");
};

const createTrace = (scope: string) => {
  const started = performance.now();
  const entries: Array<{ atMs: number; phase: string; event: string }> = [];
  const pending = new Set<string>();
  let restore: (() => void) | undefined;
  let dropped = 0;
  let failed = false;
  let finished = false;
  let handleId = 0;
  const record = (phase: string, event: string) => {
    if (finished) return;
    if (entries.length === LIMIT) {
      entries.shift();
      dropped++;
    }
    entries.push({ atMs: Math.round((performance.now() - started) * 10) / 10, phase, event });
  };
  const phase = async <T>(name: string, work: () => T | Promise<T>): Promise<T> => {
    record(name, "start");
    try {
      const result = await work();
      record(name, "end");
      return result;
    } catch (error) {
      record(name, "reject");
      throw error;
    }
  };
  const boundary = async <T>(name: string, work: () => T | Promise<T>): Promise<T> => {
    pending.add(name);
    try {
      return await phase(name, work);
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      pending.delete(name);
    }
  };
  const wrap = (name: string, operation: Function) =>
    function (this: unknown, ...args: unknown[]) {
      return phase(name, () => Reflect.apply(operation, this, args));
    };
  const open = async (...args: Parameters<typeof fs.open>) => {
    const handle = await phase(`fs.open(${args[1]})`, () => originalFs.open(...args));
    const id = ++handleId;
    // Handles belong to these tests; retaining one undo closure per handle would
    // make diagnostic bookkeeping grow even though the event buffer is bounded.
    for (const name of ["sync", "writeFile", "close", "stat"] as const) {
      const original = handle[name];
      Object.assign(handle, { [name]: wrap(`handle#${id}.${name}`, original) });
    }
    return handle;
  };
  const install = () => {
    const observed = { ...originalFs, open };
    for (const name of [
      "mkdtemp",
      "mkdir",
      "chmod",
      "rm",
      "readFile",
      "writeFile",
      "readdir",
      "realpath",
      "lstat",
      "stat",
      "rename",
      "link",
      "unlink",
    ] as const)
      Object.assign(observed, { [name]: wrap(`fs.${name}`, originalFs[name]) });
    // Plain forwarding functions allow the suites' own spyOn(open)/failure injections.
    replaceFs(() => observed);
    const reader = ReadableStreamDefaultReader.prototype;
    const read = reader.read;
    Object.assign(reader, { read: wrap("stream.read", read) });
    restore = () => {
      reader.read = read;
      replaceFs(() => originalFs);
    };
  };
  const finish = () => {
    if (finished) return;
    if (failed || pending.size)
      console.error(`[assistant-cli-trace] ${JSON.stringify({ scope, dropped, pending: [...pending], entries })}`);
    finished = true;
    restore?.();
  };
  return { phase, boundary, install, finish };
};

/** Diagnostic only: real filesystem calls and durability barriers are all forwarded. */
export const traceLocalCliTests = (scope: string) => {
  let current = createTrace(scope);
  const receivers = new WeakMap<object, Function>();
  const registration = <T extends Function>(fn: T): T => {
    const proxy = new Proxy(fn, {
      get(target, key) {
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? registration(value) : value;
      },
      apply(target, receiver, args) {
        const result = Reflect.apply(
          target,
          receivers.get(receiver) ?? receiver,
          args.map((value) => {
            if (typeof value !== "function") return value;
            const callback = function (this: unknown, ...values: unknown[]) {
              return current.boundary("body", () => Reflect.apply(value, this, values));
            };
            Object.defineProperty(callback, "length", { value: value.length });
            return callback;
          }),
        );
        return typeof result === "function" ? registration(result) : result;
      },
    });
    receivers.set(proxy, fn);
    return proxy;
  };
  // Bun skips onTestFinished after a cleanup timeout. Flush before the next test or at EOF.
  afterAll(() => current.finish());
  return {
    test: registration(nativeTest),
    setup: async (work: () => Promise<void>) => {
      current.finish();
      const trace = createTrace(scope);
      current = trace;
      onTestFinished(() => trace.finish());
      trace.install();
      await trace.boundary("setup", work);
    },
    cleanup: (work: () => Promise<void>) => current.boundary("cleanup", work),
    phase: <T>(name: string, work: () => T | Promise<T>) => current.phase(name, work),
  };
};
