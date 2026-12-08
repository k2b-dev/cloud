import { afterAll, afterEach, beforeAll, describe, expect, it, mock, spyOn } from "bun:test";
import { createComputed, createRoot, createSignal } from "solid-js";
import { testRoot } from "../_test-helpers";
import * as pageRestore from "./page-restore";
import { type QueryCause, type QueryResult, query } from "./query";

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return { promise, resolve, reject };
};

const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

const expectAbort = async (promise: Promise<unknown>) => {
  try {
    await promise;
    throw new Error("Expected promise to reject");
  } catch (error) {
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).name).toBe("AbortError");
  }
};

const defineBrowserQueryTests = () => {
  describe("query back/forward cache restore", () => {
    const target = new EventTarget();
    const addEventListener = mock(target.addEventListener.bind(target));
    const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    const cleanups: Array<() => void> = [];
    class PageTransitionEvent extends Event {
      readonly persisted: boolean;
      constructor(type: string, options: { persisted: boolean }) {
        super(type);
        this.persisted = options.persisted;
      }
    }
    const restore = (persisted = true) => target.dispatchEvent(new PageTransitionEvent("pageshow", { persisted }));
    const root: typeof testRoot = (fn) => {
      const owner = testRoot(fn);
      cleanups.push(owner.dispose);
      return owner;
    };
    beforeAll(() => Object.defineProperty(globalThis, "window", { configurable: true, value: { addEventListener } }));
    afterEach(() => {
      for (const dispose of cleanups.splice(0)) dispose();
    });
    afterAll(() => {
      if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
      else Reflect.deleteProperty(globalThis, "window");
    });

    it("aborts a never-settling first load and restarts with the same cause", async () => {
      const calls: Array<{ abortSignal: AbortSignal; cause: QueryCause<void> }> = [];
      const second = deferred<string>();
      const { result } = root(() =>
        query.create({
          source: () => "/items",
          load: (_source, context) => {
            calls.push(context);
            return calls.length === 1 ? new Promise<string>(() => {}) : second.promise;
          },
        }),
      );
      await flush();
      restore();
      expect(calls).toHaveLength(2);
      expect(addEventListener).toHaveBeenCalledTimes(1);
      expect(calls[0]!.abortSignal.aborted).toBe(true);
      expect(calls[1]!.cause).toEqual({ type: "source", invalidations: [] });
      expect(result.loading()).toBe(true);
      second.resolve("restored");
      await flush();
      expect(result.data()).toBe("restored");
      expect(result.loading()).toBe(false);
    });

    it("keeps refresh state continuous and its promise attached to the restarted load", async () => {
      const loads = [deferred<string>(), deferred<string>()];
      let calls = 0;
      const states: Array<[boolean, boolean]> = [];
      const { result } = root(() => {
        const current = query.create({
          source: () => "/items",
          initial: { source: "/items", data: "last good" },
          load: (_source, { cause }) => {
            expect(cause.type).toBe("refresh");
            return loads[calls++]!.promise;
          },
        });
        createComputed(() => states.push([current.loading(), current.refreshing()]));
        return current;
      });
      let settled = false;
      const refresh = result.refresh().then(() => {
        settled = true;
      });
      states.length = 0;
      restore();
      expect(calls).toBe(2);
      expect(result.data()).toBe("last good");
      expect(result.refreshing()).toBe(true);
      expect(states.every(([loading, refreshing]) => !loading && refreshing)).toBe(true);
      loads[0]!.resolve("late");
      await flush();
      expect(settled).toBe(false);
      expect(result.data()).toBe("last good");
      loads[1]!.resolve("restored");
      await refresh;
      expect(result.data()).toBe("restored");
      expect(result.refreshing()).toBe(false);
    });

    it.each([false, true])("carries pending invalidations into the restart (failure: %s)", async (fails) => {
      const loads = [deferred<string>(), deferred<string>()];
      const causes: QueryCause<string>[] = [];
      const { result } = root(() =>
        query.create<string, string, string>({
          source: () => "/items",
          initial: { source: "/items", data: "last good" },
          load: (_source, { cause }) => {
            causes.push(cause);
            return loads[causes.length - 1]!.promise;
          },
        }),
      );
      const first = result.invalidate("first");
      await flush();
      const second = result.invalidate("second");
      let outcome: unknown = "pending";
      const invalidations = Promise.all([first, second]).then(
        () => {
          outcome = result.data();
        },
        (error: unknown) => {
          outcome = error;
        },
      );
      restore();
      expect(causes).toEqual([
        { type: "invalidate", invalidations: ["first"] },
        { type: "invalidate", invalidations: ["first", "second"] },
      ]);
      await flush();
      expect(outcome).toBe("pending");
      const failure = new Error("restored load failed");
      if (fails) loads[1]!.reject(failure);
      else loads[1]!.resolve("restored snapshot");
      await invalidations;
      expect(outcome).toBe(fails ? failure : "restored snapshot");
      // The restarted snapshot already covers the queued invalidation.
      await flush();
      expect(causes).toHaveLength(2);
    });

    it("cancels loadMore without restarting it, retains pages, and accepts a later loadMore", async () => {
      const loads = [deferred<{ next: string | null }>(), deferred<{ next: string | null }>()];
      const signals: AbortSignal[] = [];
      const initialPage = { next: "next" };
      const { result } = root(() =>
        query.createInfinite<string, { next: string | null }, string>({
          source: () => "/items",
          initial: { source: "/items", pages: [initialPage] },
          loadPage: (_source, { abortSignal }) => {
            signals.push(abortSignal);
            return loads[signals.length - 1]!.promise;
          },
          getNextCursor: (page) => page.next,
        }),
      );
      const more = result.loadMore();
      restore();
      expect(signals[0]!.aborted).toBe(true);
      expect(result.loadingMore()).toBe(false);
      await more;
      expect(signals).toHaveLength(1);
      expect(result.pages()).toEqual([initialPage]);
      loads[0]!.resolve({ next: "late" });
      await flush();
      expect(result.pages()).toEqual([initialPage]);
      const next = result.loadMore();
      loads[1]!.resolve({ next: null });
      await next;
      expect(result.pages()).toEqual([initialPage, { next: null }]);
    });

    it("restarts an infinite canonical rebuild and commits the complete page chain", async () => {
      const old = deferred<{ next: string | null }>();
      const signals: AbortSignal[] = [];
      const cursors: Array<string | undefined> = [];
      const { result } = root(() =>
        query.createInfinite<string, { next: string | null }, string>({
          source: () => "/items",
          initial: { source: "/items", pages: [{ next: "old" }, { next: null }] },
          loadPage: (_source, { cursor, abortSignal }) => {
            signals.push(abortSignal);
            cursors.push(cursor);
            return signals.length === 1 ? old.promise : Promise.resolve({ next: cursor ? null : "new" });
          },
          getNextCursor: (page) => page.next,
        }),
      );
      const refresh = result.refresh();
      restore();
      expect(signals[0]!.aborted).toBe(true);
      expect(result.refreshing()).toBe(true);
      await refresh;
      expect(cursors).toEqual([undefined, undefined, "new"]);
      expect(result.pages()).toEqual([{ next: "new" }, { next: null }]);
      expect(addEventListener).toHaveBeenCalledTimes(1);
    });

    it("restores every owner even when one consumer throws", async () => {
      const failure = new Error("consumer failed on restore");
      let throwOnRead = false;
      const first = mock(() => new Promise<string>(() => {}));
      const second = mock(() => new Promise<string>(() => {}));
      root(() => {
        const current = query.create({ source: () => "/first", load: first });
        createComputed(() => {
          current.loading();
          if (throwOnRead) throw failure;
        });
      });
      root(() => query.create({ source: () => "/second", load: second }));
      await flush();
      const report = spyOn(globalThis, "reportError").mockImplementation(() => {});
      try {
        throwOnRead = true;
        restore();
        expect(first).toHaveBeenCalledTimes(2);
        expect(second).toHaveBeenCalledTimes(2);
        expect(report).toHaveBeenCalledWith(failure);
      } finally {
        report.mockRestore();
      }
    });

    it("preserves a refresh started by the old signal's abort listener", async () => {
      let nextRefresh: Promise<void> | undefined;
      const loads = [deferred<string>(), deferred<string>()];
      let calls = 0;
      const { result } = root(() =>
        query.create({
          source: () => "/items",
          load: (_source, { abortSignal }) => {
            const index = calls++;
            if (index === 0)
              abortSignal.addEventListener(
                "abort",
                () => {
                  nextRefresh = result.refresh();
                },
                { once: true },
              );
            return loads[index]!.promise;
          },
        }),
      );
      await flush();
      restore();
      expect(calls).toBe(2);
      expect(result.loading()).toBe(true);
      expect(nextRefresh).toBeDefined();
      loads[1]!.resolve("new refresh");
      await nextRefresh;
      expect(result.data()).toBe("new refresh");
    });

    it("does not start a load after an abort listener disposes its owner", async () => {
      const load = mock((_source: string, { abortSignal }: { abortSignal: AbortSignal }) => {
        abortSignal.addEventListener("abort", () => dispose(), { once: true });
        return new Promise<string>(() => {});
      });
      const { dispose } = root(() => query.create({ source: () => "/items", load }));
      await flush();
      restore();
      expect(load).toHaveBeenCalledTimes(1);
    });

    it("honors an explicit abort from the old signal's abort listener", async () => {
      const load = mock((_source: string, { abortSignal }: { abortSignal: AbortSignal }) => {
        abortSignal.addEventListener("abort", () => result.abort(), { once: true });
        return new Promise<string>(() => {});
      });
      const { result } = root(() => query.create({ source: () => "/items", load }));
      await flush();
      restore();
      expect(load).toHaveBeenCalledTimes(1);
      expect(result.loading()).toBe(false);
    });

    it.each(["refresh", "loadMore"] as const)("keeps %s work started during another owner's restore", async (operation) => {
      let startLater = () => {};
      root(() =>
        query.create({
          source: () => "/first",
          load: (_source, { abortSignal }) => {
            abortSignal.addEventListener("abort", () => startLater(), { once: true });
            return new Promise<string>(() => {});
          },
        }),
      );
      const signals: AbortSignal[] = [];
      const { result: later } = root(() =>
        query.createInfinite<string, { next: string | null }, string>({
          source: () => "/later",
          initial: { source: "/later", pages: [{ next: "next" }] },
          loadPage: (_source, { abortSignal }) => {
            signals.push(abortSignal);
            return new Promise<{ next: string | null }>(() => {});
          },
          getNextCursor: (page) => page.next,
        }),
      );
      await flush();
      startLater = () => {
        void later[operation]();
      };
      restore();
      expect(signals).toHaveLength(1);
      expect(signals[0]!.aborted).toBe(false);
      expect(operation === "refresh" ? later.refreshing() : later.loadingMore()).toBe(true);
      startLater = () => {};
    });

    it("unregisters its restore callback on owner cleanup", () => {
      const register = pageRestore.onPageRestore;
      const remove = mock(() => {});
      const spy = spyOn(pageRestore, "onPageRestore").mockImplementation((callback) => {
        const cleanup = register(callback);
        return () => {
          cleanup();
          remove();
        };
      });
      try {
        const { dispose } = root(() => query.create({ source: () => "/items", load: async () => "loaded" }));
        expect(spy).toHaveBeenCalledTimes(1);
        dispose();
        expect(remove).toHaveBeenCalledTimes(1);
      } finally {
        spy.mockRestore();
      }
    });

    it("keeps a paused in-flight query paused on restore, then resumes once enabled", async () => {
      const [enabled, setEnabled] = createSignal(true);
      const load = mock(() => new Promise<string>(() => {}));
      root(() => query.create({ source: () => "/items", enabled, load }));
      await flush();
      setEnabled(false);
      restore();
      await flush();
      expect(load).toHaveBeenCalledTimes(1);
      setEnabled(true);
      await flush();
      expect(load).toHaveBeenCalledTimes(2);
    });

    it("ignores AbortError from the old request while the restarted refresh is pending", async () => {
      const loads = [deferred<string>(), deferred<string>()];
      let calls = 0;
      const { result } = root(() =>
        query.create({
          source: () => "/items",
          initial: { source: "/items", data: "last good" },
          load: (_source, { abortSignal }) => {
            const load = loads[calls++]!;
            abortSignal.addEventListener("abort", () => load.reject(new DOMException("Aborted", "AbortError")), { once: true });
            return load.promise;
          },
        }),
      );
      let settled = false;
      const refresh = result.refresh().then(() => {
        settled = true;
      });
      restore();
      await flush();
      expect(result.error()).toBeNull();
      expect(result.refreshing()).toBe(true);
      expect(settled).toBe(false);
      loads[1]!.resolve("restored");
      await refresh;
      expect(result.data()).toBe("restored");
    });

    it.each(["idle", "paused", "disposed", "ordinary"] as const)("does nothing for query/event state %s", async (kind) => {
      const load = mock(() => new Promise<string>(() => {}));
      const { result, dispose } = root(() =>
        query.create({
          source: () => "/items",
          enabled: () => kind !== "paused",
          initial: kind === "idle" ? { source: "/items", data: "initial" } : undefined,
          load,
        }),
      );
      await flush();
      if (kind === "disposed") dispose();
      const before = load.mock.calls.length;
      restore(kind !== "ordinary");
      await flush();
      expect(load).toHaveBeenCalledTimes(before);
      if (kind === "ordinary") expect(result.loading()).toBe(true);
    });
  });
  describe("query.create", () => {
    it("requires a reactive owner", () => {
      expect(() =>
        query.create({
          source: () => "/items",
          load: async () => "loaded",
        }),
      ).toThrow("reactive owner");
    });

    it("uses matching initial data without loading", async () => {
      const load = mock(async () => "loaded");
      const { result, dispose } = testRoot(() =>
        query.create({
          source: () => "/items",
          initial: { source: "/items", data: "initial" },
          load,
        }),
      );

      await flush();

      expect(result.data()).toBe("initial");
      expect(result.loading()).toBe(false);
      expect(load).not.toHaveBeenCalled();
      dispose();
    });

    it("does not subscribe a surrounding computation to its source or enabled state", async () => {
      const [source, setSource] = createSignal("/a");
      const [enabled, setEnabled] = createSignal(true);
      const loaded: string[] = [];
      let outerRuns = 0;
      let current!: QueryResult<string>;
      const dispose = createRoot((disposeRoot) => {
        createComputed(() => {
          outerRuns++;
          current = query.create({
            source,
            enabled,
            load: async (value) => {
              loaded.push(value);
              return value;
            },
          });
        });
        return disposeRoot;
      });
      await flush();

      setSource("/b");
      await flush();
      setEnabled(false);
      setEnabled(true);
      await flush();

      expect(outerRuns).toBe(1);
      expect(loaded).toEqual(["/a", "/b"]);
      expect(current.data()).toBe("/b");
      dispose();
    });

    it("loads automatically without initial data", async () => {
      const load = deferred<string>();
      const { result, dispose } = testRoot(() =>
        query.create({
          source: () => "/items",
          load: () => load.promise,
        }),
      );

      expect(result.loading()).toBe(true);
      await flush();
      load.resolve("loaded");
      await flush();

      expect(result.data()).toBe("loaded");
      expect(result.loading()).toBe(false);
      dispose();
    });

    it("ignores initial data for another source", async () => {
      const { result, dispose } = testRoot(() =>
        query.create({
          source: () => "/archive",
          initial: { source: "/inbox", data: "inbox" },
          load: async (source) => source,
        }),
      );

      await flush();

      expect(result.data()).toBe("/archive");
      dispose();
    });

    it("supports semantic initial source equality", async () => {
      const load = mock(async () => "loaded");
      const { result, dispose } = testRoot(() =>
        query.create({
          source: () => ({ id: "items" }),
          initial: { source: { id: "items" }, data: "initial" },
          isSameSource: (left, right) => left.id === right.id,
          load,
        }),
      );

      await flush();

      expect(result.data()).toBe("initial");
      expect(load).not.toHaveBeenCalled();
      dispose();
    });

    it("aborts the old source and ignores its late result", async () => {
      const [source, setSource] = createSignal("first");
      const loads = new Map<string, ReturnType<typeof deferred<string>>>();
      const signals = new Map<string, AbortSignal>();
      const { result, dispose } = testRoot(() =>
        query.create({
          source,
          load: (value, { abortSignal }) => {
            const load = deferred<string>();
            loads.set(value, load);
            signals.set(value, abortSignal);
            return load.promise;
          },
        }),
      );

      await flush();
      setSource("second");
      await flush();

      expect(signals.get("first")?.aborted).toBe(true);
      loads.get("first")?.resolve("stale");
      loads.get("second")?.resolve("fresh");
      await flush();

      expect(result.data()).toBe("fresh");
      expect(result.error()).toBeNull();
      dispose();
    });

    it("ignores a late error from the old source", async () => {
      const [source, setSource] = createSignal("first");
      const loads = new Map<string, ReturnType<typeof deferred<string>>>();
      const { result, dispose } = testRoot(() =>
        query.create({
          source,
          load: (value) => {
            const load = deferred<string>();
            loads.set(value, load);
            return load.promise;
          },
        }),
      );

      await flush();
      setSource("second");
      await flush();
      loads.get("second")?.resolve("fresh");
      await flush();
      loads.get("first")?.reject(new Error("stale failure"));
      await flush();

      expect(result.data()).toBe("fresh");
      expect(result.error()).toBeNull();
      expect(result.loading()).toBe(false);
      dispose();
    });

    it("uses the latest semantically equal source on refresh", async () => {
      type Source = { key: string; token: string };
      const [source, setSource] = createSignal<Source>({
        key: "items",
        token: "old",
      });
      const seen: Source[] = [];
      const { result, dispose } = testRoot(() =>
        query.create({
          source,
          initial: { source: source(), data: "initial" },
          isSameSource: (left, right) => left.key === right.key,
          load: async (value) => {
            seen.push(value);
            return value.token;
          },
        }),
      );

      setSource({ key: "items", token: "new" });
      await flush();
      expect(seen).toEqual([]);

      await result.refresh();
      expect(seen).toEqual([{ key: "items", token: "new" }]);
      expect(result.data()).toBe("new");
      dispose();
    });

    it("keeps last-good data during refresh and after failure", async () => {
      const refresh = deferred<string>();
      const { result, dispose } = testRoot(() =>
        query.create({
          source: () => "/items",
          initial: { source: "/items", data: "initial" },
          load: () => refresh.promise,
        }),
      );

      const done = result.refresh();
      expect(result.data()).toBe("initial");
      expect(result.refreshing()).toBe(true);
      refresh.reject("failed");
      await done;

      expect(result.data()).toBe("initial");
      expect(result.error()?.message).toBe("failed");
      expect(result.stale()).toBe(true);
      dispose();
    });

    it("does not expose aborts as query errors", async () => {
      const { result, dispose } = testRoot(() =>
        query.create({
          source: () => "/items",
          load: (_source, { abortSignal }) =>
            new Promise<string>((_resolve, reject) => {
              abortSignal.addEventListener("abort", () => {
                const error = new Error("aborted");
                error.name = "AbortError";
                reject(error);
              });
            }),
        }),
      );

      await flush();
      result.abort();
      await flush();

      expect(result.loading()).toBe(false);
      expect(result.error()).toBeNull();
      dispose();
    });

    it("coalesces invalidations before their load starts", async () => {
      const causes: QueryCause<string>[] = [];
      const invalidationLoad = deferred<string>();
      const { result, dispose } = testRoot(() =>
        query.create<string, string, string>({
          source: () => "/items",
          initial: { source: "/items", data: "initial" },
          load: (_source, { cause }) => {
            causes.push(cause);
            return invalidationLoad.promise;
          },
        }),
      );

      let firstDone = false;
      let secondDone = false;
      const first = result.invalidate("first").then(() => {
        firstDone = true;
      });
      const second = result.invalidate("second").then(() => {
        secondDone = true;
      });
      await flush();

      expect(causes).toEqual([{ type: "invalidate", invalidations: ["first", "second"] }]);
      expect(firstDone).toBe(false);
      expect(secondDone).toBe(false);

      invalidationLoad.resolve("fresh");
      await Promise.all([first, second]);
      expect(result.data()).toBe("fresh");
      expect(result.stale()).toBe(false);
      dispose();
    });

    it("allows invalidate without metadata by default", async () => {
      const { result, dispose } = testRoot(() =>
        query.create({
          source: () => "/items",
          initial: { source: "/items", data: "initial" },
          load: async () => "fresh",
        }),
      );

      await result.invalidate();

      expect(result.data()).toBe("fresh");
      dispose();
    });

    it("runs one follow-up load for invalidations received in flight", async () => {
      const loads = [deferred<string>(), deferred<string>()];
      const causes: QueryCause<string>[] = [];
      let calls = 0;
      const { result, dispose } = testRoot(() =>
        query.create<string, string, string>({
          source: () => "/items",
          initial: { source: "/items", data: "initial" },
          load: (_source, { cause }) => {
            causes.push(cause);
            return loads[calls++]!.promise;
          },
        }),
      );

      let firstDone = false;
      let secondDone = false;
      const first = result.invalidate("first").then(() => {
        firstDone = true;
      });
      await flush();
      const second = result.invalidate("second").then(() => {
        secondDone = true;
      });
      const third = result.invalidate("third");
      loads[0]!.resolve("first snapshot");
      await first;
      await flush();

      expect(firstDone).toBe(true);
      expect(secondDone).toBe(false);
      expect(calls).toBe(2);
      expect(causes[1]).toEqual({
        type: "invalidate",
        invalidations: ["second", "third"],
      });

      loads[1]!.resolve("second snapshot");
      await Promise.all([second, third]);
      expect(result.data()).toBe("second snapshot");
      dispose();
    });

    it("rejects covered invalidations when their load fails", async () => {
      const { result, dispose } = testRoot(() =>
        query.create<string, string, string>({
          source: () => "/items",
          initial: { source: "/items", data: "initial" },
          load: async () => {
            throw new Error("offline");
          },
        }),
      );

      await expect(result.invalidate("event")).rejects.toThrow("offline");
      expect(result.data()).toBe("initial");
      expect(result.stale()).toBe(true);
      dispose();
    });

    it("rejects old invalidations on source change", async () => {
      const [source, setSource] = createSignal("first");
      const loads = new Map<string, ReturnType<typeof deferred<string>>>();
      const { result, dispose } = testRoot(() =>
        query.create<string, string, string>({
          source,
          initial: { source: "first", data: "initial" },
          load: (value) => {
            const load = deferred<string>();
            loads.set(value, load);
            return load.promise;
          },
        }),
      );

      const invalidation = result.invalidate("event");
      await flush();
      setSource("second");
      await expectAbort(invalidation);
      loads.get("second")?.resolve("second data");
      await flush();

      expect(result.data()).toBe("second data");
      dispose();
    });

    it("holds invalidations while paused and loads once on resume", async () => {
      const [enabled, setEnabled] = createSignal(false);
      const load = mock(async () => "fresh");
      const { result, dispose } = testRoot(() =>
        query.create<string, string, string>({
          source: () => "/items",
          initial: { source: "/items", data: "initial" },
          enabled,
          load,
        }),
      );

      const first = result.invalidate("first");
      const second = result.invalidate("second");
      await flush();
      expect(load).not.toHaveBeenCalled();

      setEnabled(true);
      await Promise.all([first, second]);
      expect(load).toHaveBeenCalledTimes(1);
      dispose();
    });

    it("loads automatically when an initially disabled query is enabled", async () => {
      const [enabled, setEnabled] = createSignal(false);
      const load = mock(async () => "loaded");
      const { result, dispose } = testRoot(() => query.create({ source: () => "/items", enabled, load }));

      await flush();
      expect(load).not.toHaveBeenCalled();
      setEnabled(true);
      await flush();

      expect(load).toHaveBeenCalledTimes(1);
      expect(result.data()).toBe("loaded");
      dispose();
    });

    it("sets up one stable subscription and cleans it up once", async () => {
      const [source, setSource] = createSignal("first");
      const cleanup = mock(() => {});
      const subscribe = mock(() => cleanup);
      const { dispose } = testRoot(() =>
        query.create({
          source,
          initial: { source: "first", data: "initial" },
          load: async (value) => value,
          subscribe,
        }),
      );

      setSource("second");
      await flush();
      expect(subscribe).toHaveBeenCalledTimes(1);

      dispose();
      dispose();
      expect(cleanup).toHaveBeenCalledTimes(1);
    });

    it("rejects pending invalidations on disposal", async () => {
      const load = deferred<string>();
      const { result, dispose } = testRoot(() =>
        query.create<string, string, string>({
          source: () => "/items",
          initial: { source: "/items", data: "initial" },
          load: () => load.promise,
        }),
      );

      const invalidation = result.invalidate("event");
      await flush();
      dispose();

      await expectAbort(invalidation);
    });

    it("coalesces parallel refresh calls", async () => {
      const load = deferred<string>();
      const { result, dispose } = testRoot(() =>
        query.create({
          source: () => "/items",
          initial: { source: "/items", data: "initial" },
          load: () => load.promise,
        }),
      );

      const first = result.refresh();
      const second = result.refresh();
      expect(first).toBe(second);

      load.resolve("fresh");
      await first;
      expect(result.data()).toBe("fresh");
      dispose();
    });

    it("carries invalidations into a superseding refresh", async () => {
      const loads = [deferred<string>(), deferred<string>()];
      const causes: QueryCause<string>[] = [];
      const signals: AbortSignal[] = [];
      let calls = 0;
      const { result, dispose } = testRoot(() =>
        query.create<string, string, string>({
          source: () => "/items",
          initial: { source: "/items", data: "initial" },
          load: (_source, { abortSignal, cause }) => {
            signals.push(abortSignal);
            causes.push(cause);
            return loads[calls++]!.promise;
          },
        }),
      );

      const invalidation = result.invalidate("event");
      await flush();
      const refresh = result.refresh();

      expect(signals[0]?.aborted).toBe(true);
      expect(causes[1]).toEqual({
        type: "refresh",
        invalidations: ["event"],
      });

      loads[1]!.resolve("fresh");
      await Promise.all([invalidation, refresh]);
      expect(result.data()).toBe("fresh");
      dispose();
    });

    it("starts no load when the old request's abort listener disposes the owner", async () => {
      let calls = 0;
      let disposeOwner = () => {};
      const { result, dispose } = testRoot(() =>
        query.create<string, string>({
          source: () => "/items",
          load: (_source, { abortSignal }) => {
            calls++;
            abortSignal.addEventListener("abort", () => disposeOwner(), { once: true });
            return new Promise<string>(() => {});
          },
        }),
      );
      disposeOwner = dispose;
      await flush();
      expect(calls).toBe(1);

      // resolves: disposal ends the refresh
      await result.refresh();
      await flush();

      expect(calls).toBe(1);
      expect(result.loading()).toBe(false);
    });

    it("does not load with a request that a pause ended as it started, and loads when it resumes", async () => {
      const [enabled, setEnabled] = createSignal(true);
      const signals: AbortSignal[] = [];
      const loads = [deferred<string>(), deferred<string>()];
      const { result, dispose } = testRoot(() =>
        query.create<string, string, string>({
          source: () => "/items",
          initial: { source: "/items", data: "initial" },
          enabled,
          load: (_source, { abortSignal }) => {
            signals.push(abortSignal);
            return loads[signals.length - 1]!.promise;
          },
        }),
      );
      const invalidation = result.invalidate("event");
      await flush();
      expect(signals).toHaveLength(1);
      // superseding the load pauses the query while the refresh is starting
      signals[0]!.addEventListener("abort", () => setEnabled(false), { once: true });

      const refresh = result.refresh();
      await flush();
      expect(signals).toHaveLength(1);
      expect(result.refreshing()).toBe(false);

      setEnabled(true);
      await flush();
      expect(signals).toHaveLength(2);
      expect(signals[1]!.aborted).toBe(false);
      loads[1]!.resolve("fresh");
      await Promise.all([invalidation, refresh]);
      expect(result.data()).toBe("fresh");
      dispose();
    });
  });

  type Page = {
    items: string[];
    nextCursor: string | null;
  };

  describe("query.createInfinite", () => {
    it("uses matching initial pages without loading", async () => {
      const loadPage = mock(async (): Promise<Page> => ({ items: [], nextCursor: null }));
      const initialPage = { items: ["initial"], nextCursor: "next" };
      const { result, dispose } = testRoot(() =>
        query.createInfinite<string, Page, string>({
          source: () => "/items",
          initial: { source: "/items", pages: [initialPage] },
          loadPage,
          getNextCursor: (page) => page.nextCursor,
        }),
      );

      await flush();

      expect(result.pages()).toEqual([initialPage]);
      expect(result.hasMore()).toBe(true);
      expect(loadPage).not.toHaveBeenCalled();
      dispose();
    });

    it("does not inspect pages from a mismatched initial source", async () => {
      const getNextCursor = mock((page: Page) => {
        if (page.items.includes("stale")) {
          throw new Error("stale page touched");
        }
        return page.nextCursor;
      });
      const { result, dispose } = testRoot(() =>
        query.createInfinite<string, Page, string>({
          source: () => "new",
          initial: {
            source: "old",
            pages: [{ items: ["stale"], nextCursor: "stale-next" }],
          },
          loadPage: async () => ({ items: ["fresh"], nextCursor: null }),
          getNextCursor,
        }),
      );

      await flush();

      expect(getNextCursor).toHaveBeenCalledTimes(1);
      expect(getNextCursor).toHaveBeenCalledWith({
        items: ["fresh"],
        nextCursor: null,
      });
      expect(result.pages()).toEqual([{ items: ["fresh"], nextCursor: null }]);
      dispose();
    });

    it("loads the first page automatically without initial pages", async () => {
      const { result, dispose } = testRoot(() =>
        query.createInfinite<string, Page, string>({
          source: () => "/items",
          loadPage: async (_source, { cursor }) => ({
            items: [cursor ?? "first"],
            nextCursor: null,
          }),
          getNextCursor: (page) => page.nextCursor,
        }),
      );

      await flush();

      expect(result.pages()).toEqual([{ items: ["first"], nextCursor: null }]);
      expect(result.loading()).toBe(false);
      dispose();
    });

    it("reads its initial pages without subscribing a surrounding computation", async () => {
      const [initialPages, setInitialPages] = createSignal<Page[]>([{ items: ["first"], nextCursor: null }]);
      let outerRuns = 0;
      const dispose = createRoot((disposeRoot) => {
        createComputed(() => {
          outerRuns++;
          query.createInfinite<string, Page, string>({
            source: () => "/items",
            initial: {
              source: "/items",
              get pages() {
                return initialPages();
              },
            },
            loadPage: async () => ({ items: ["loaded"], nextCursor: null }),
            getNextCursor: (page) => page.nextCursor,
          });
        });
        return disposeRoot;
      });
      await flush();

      setInitialPages([]);
      await flush();

      expect(outerRuns).toBe(1);
      dispose();
    });

    it("loads the first page when the initial data has no pages", async () => {
      const cursors: Array<string | undefined> = [];
      const { result, dispose } = testRoot(() =>
        query.createInfinite<string, Page, string>({
          source: () => "/items",
          initial: { source: "/items", pages: [] },
          loadPage: async (_source, { cursor }) => {
            cursors.push(cursor);
            return { items: ["first"], nextCursor: "cursor-2" };
          },
          getNextCursor: (page) => page.nextCursor,
        }),
      );

      expect(result.loading()).toBe(true);
      await flush();

      expect(cursors).toEqual([undefined]);
      expect(result.pages()).toEqual([{ items: ["first"], nextCursor: "cursor-2" }]);
      expect(result.hasMore()).toBe(true);
      dispose();
    });

    it("loads and appends the next page", async () => {
      const cursors: Array<string | undefined> = [];
      const { result, dispose } = testRoot(() =>
        query.createInfinite<string, Page, string>({
          source: () => "/items",
          initial: {
            source: "/items",
            pages: [{ items: ["first"], nextCursor: "cursor-2" }],
          },
          loadPage: async (_source, { cursor }) => {
            cursors.push(cursor);
            return { items: ["second"], nextCursor: null };
          },
          getNextCursor: (page) => page.nextCursor,
        }),
      );

      await result.loadMore();

      expect(cursors).toEqual(["cursor-2"]);
      expect(result.pages().flatMap((page) => page.items)).toEqual(["first", "second"]);
      expect(result.hasMore()).toBe(false);
      dispose();
    });

    it("coalesces parallel loadMore calls", async () => {
      const load = deferred<Page>();
      let calls = 0;
      const { result, dispose } = testRoot(() =>
        query.createInfinite<string, Page, string>({
          source: () => "/items",
          initial: {
            source: "/items",
            pages: [{ items: ["first"], nextCursor: "cursor-2" }],
          },
          loadPage: () => {
            calls++;
            return load.promise;
          },
          getNextCursor: (page) => page.nextCursor,
        }),
      );

      const first = result.loadMore();
      const second = result.loadMore();
      expect(first).toBe(second);
      expect(calls).toBe(1);

      load.resolve({ items: ["second"], nextCursor: null });
      await first;
      expect(result.pages()).toHaveLength(2);
      dispose();
    });

    it("starts one request when a computation reacts to loadMore clearing the error", async () => {
      let calls = 0;
      let armed = false;
      const { result, dispose } = testRoot(() => {
        const items = query.createInfinite<string, Page, string>({
          source: () => "/items",
          initial: { source: "/items", pages: [{ items: ["first"], nextCursor: "cursor-2" }] },
          loadPage: async () => {
            calls++;
            if (calls === 1) throw new Error("load more failed");
            return { items: ["second"], nextCursor: null };
          },
          getNextCursor: (page) => page.nextCursor,
        });
        // A prefetch that loads whenever the list is idle without an error.
        createComputed(() => {
          const idle = items.error() === null && !items.loadingMore() && items.hasMore();
          if (armed && idle) void items.loadMore();
        });
        return items;
      });

      await result.loadMore();
      expect(result.error()?.message).toBe("load more failed");
      armed = true;

      await result.loadMore();
      await flush();

      expect(calls).toBe(2);
      expect(result.pages().flatMap((page) => page.items)).toEqual(["first", "second"]);
      expect(result.error()).toBeNull();
      dispose();
    });

    it("keeps pages when loadMore fails", async () => {
      const initialPage: Page = { items: ["first"], nextCursor: "cursor-2" };
      const { result, dispose } = testRoot(() =>
        query.createInfinite<string, Page, string>({
          source: () => "/items",
          initial: { source: "/items", pages: [initialPage] },
          loadPage: async () => {
            throw new Error("load more failed");
          },
          getNextCursor: (page) => page.nextCursor,
        }),
      );

      await result.loadMore();

      expect(result.pages()).toEqual([initialPage]);
      expect(result.error()?.message).toBe("load more failed");
      dispose();
    });

    it("fails a loaded page that repeats its cursor instead of loading it again", async () => {
      const initialPage: Page = { items: ["first"], nextCursor: "cursor-2" };
      const cursors: Array<string | undefined> = [];
      const { result, dispose } = testRoot(() =>
        query.createInfinite<string, Page, string>({
          source: () => "/items",
          initial: { source: "/items", pages: [initialPage] },
          loadPage: async (_source, { cursor }) => {
            cursors.push(cursor);
            return { items: ["first again"], nextCursor: "cursor-2" };
          },
          getNextCursor: (page) => page.nextCursor,
        }),
      );

      await result.loadMore();

      expect(cursors).toEqual(["cursor-2"]);
      expect(result.pages()).toEqual([initialPage]);
      expect(result.error()?.message).toBe("Infinite query page did not advance its cursor");
      expect(result.loadingMore()).toBe(false);
      dispose();
    });

    it("keeps empty pages whose cursor advances", async () => {
      let calls = 0;
      const { result, dispose } = testRoot(() =>
        query.createInfinite<string, Page, string>({
          source: () => "/items",
          initial: { source: "/items", pages: [{ items: [], nextCursor: "cursor-1" }] },
          loadPage: async () => {
            calls++;
            return { items: [], nextCursor: calls < 2 ? `cursor-${calls + 1}` : null };
          },
          getNextCursor: (page) => page.nextCursor,
        }),
      );

      await result.loadMore();
      await result.loadMore();
      await result.loadMore();

      expect(calls).toBe(2);
      expect(result.pages()).toHaveLength(3);
      expect(result.hasMore()).toBe(false);
      expect(result.error()).toBeNull();
      dispose();
    });

    it("rebuilds the loaded page count atomically on invalidation", async () => {
      const first = deferred<Page>();
      const second = deferred<Page>();
      const cursors: Array<string | undefined> = [];
      const initialPages = [
        { items: ["old-1"], nextCursor: "old-2" },
        { items: ["old-2"], nextCursor: "old-3" },
      ];
      let calls = 0;
      const { result, dispose } = testRoot(() =>
        query.createInfinite<string, Page, string, string>({
          source: () => "/items",
          initial: { source: "/items", pages: initialPages },
          loadPage: (_source, { cursor }) => {
            cursors.push(cursor);
            return [first, second][calls++]!.promise;
          },
          getNextCursor: (page) => page.nextCursor,
        }),
      );

      const invalidation = result.invalidate("event");
      await flush();
      first.resolve({ items: ["new-1"], nextCursor: "new-2" });
      await flush();

      expect(result.pages()).toEqual(initialPages);
      second.resolve({ items: ["new-2"], nextCursor: "new-3" });
      await invalidation;

      expect(cursors).toEqual([undefined, "new-2"]);
      expect(result.pages().flatMap((page) => page.items)).toEqual(["new-1", "new-2"]);
      dispose();
    });

    /** A list served two to a page after the last entry of the page before, as a server pages by key. */
    const keyedList = (rows: string[]) => {
      const cursors: Array<string | undefined> = [];
      const loadPage = async (_source: string, { cursor }: { cursor?: string }): Promise<Page> => {
        cursors.push(cursor);
        const start = cursor === undefined ? 0 : rows.indexOf(cursor) + 1;
        const items = rows.slice(start, start + 2);
        return { items, nextCursor: start + 2 < rows.length ? items.at(-1)! : null };
      };
      return { rows, cursors, loadPage };
    };
    /** An entry is "id" or "id@sortKey": "c@2" is entry "c" after it moved (its sort key changed). */
    const idOf = (item: string) => item.split("@")[0]!;
    const sortKeyOf = (item: string) => item.split("@")[1] ?? "";
    /**
     * The held pages without the entries the fresh pages hold, while the fresh pages reach them: the bridge's last entry
     * stands, unmoved (the same ID and sort key), in one of them.
     */
    const keepAfter = (fresh: readonly Page[], held: readonly Page[], joined: boolean) => {
      const last = fresh.at(-1)!.items.at(-1)!;
      const unmoved = (item: string) => idOf(item) === idOf(last) && sortKeyOf(item) === sortKeyOf(last);
      if (!joined && !held.some((page) => page.items.some(unmoved))) return null;
      const shown = new Set(fresh.flatMap((page) => page.items.map(idOf)));
      return held.map((page) => ({ ...page, items: page.items.filter((item) => !shown.has(idOf(item))) }));
    };
    const heldPages = [
      { items: ["a", "b"], nextCursor: "b" },
      { items: ["c", "d"], nextCursor: "d" },
      { items: ["e", "f"], nextCursor: "f" },
    ];
    const keptQuery = (list: ReturnType<typeof keyedList>) =>
      testRoot(() =>
        query.createInfinite<string, Page, string, string>({
          source: () => "/items",
          initial: { source: "/items", pages: heldPages },
          loadPage: list.loadPage,
          getNextCursor: (page) => page.nextCursor,
          keepPages: keepAfter,
        }),
      );

    it("with keepPages, a refresh whose first page ends where it did loads only that page", async () => {
      const list = keyedList(["a", "b", "c", "d", "e", "f", "g"]);
      const { result, dispose } = keptQuery(list);

      await result.invalidate("event");
      await result.refresh();

      // one request per refresh, whatever number of pages the query holds
      expect(list.cursors).toEqual([undefined, undefined]);
      expect(result.pages().flatMap((page) => page.items)).toEqual(["a", "b", "c", "d", "e", "f"]);
      await result.loadMore();
      // the next page continues after the last page held
      expect(list.cursors.at(-1)).toBe("f");
      expect(result.pages().flatMap((page) => page.items)).toEqual(["a", "b", "c", "d", "e", "f", "g"]);
      dispose();
    });

    it("with keepPages, an entry on top loads a bridge page, so the entry at the pages' seam stays", async () => {
      const list = keyedList(["new", "a", "b", "c", "d", "e", "f", "g"]);
      const { result, dispose } = keptQuery(list);

      await result.invalidate("event");

      // the first page now ends at "a": the bridge brings "b" and "c", and the held pages keep the rest
      expect(list.cursors).toEqual([undefined, "a"]);
      expect(result.pages().flatMap((page) => page.items)).toEqual(["new", "a", "b", "c", "d", "e", "f"]);
      await result.loadMore();
      expect(list.cursors.at(-1)).toBe("f");
      expect(
        result
          .pages()
          .flatMap((page) => page.items)
          .at(-1),
      ).toBe("g");
      dispose();
    });

    it("with keepPages, an entry that moves up from a later page stands once", async () => {
      const list = keyedList(["d", "a", "b", "c", "e", "f", "g"]);
      const { result, dispose } = keptQuery(list);

      await result.invalidate("event");

      expect(list.cursors).toEqual([undefined, "a"]);
      expect(result.pages().flatMap((page) => page.items)).toEqual(["d", "a", "b", "c", "e", "f"]);
      dispose();
    });

    it("with keepPages, fresh pages that do not reach the held ones drop them", async () => {
      const list = keyedList(["n1", "n2", "n3", "n4", "a", "b", "c", "d", "e", "f"]);
      const { result, dispose } = keptQuery(list);

      await result.invalidate("event");

      expect(list.cursors).toEqual([undefined, "n2"]);
      expect(result.pages().flatMap((page) => page.items)).toEqual(["n1", "n2", "n3", "n4"]);
      await result.loadMore();
      // the list goes on after the bridge, with no entry left out
      expect(list.cursors.at(-1)).toBe("n4");
      expect(result.pages().flatMap((page) => page.items)).toEqual(["n1", "n2", "n3", "n4", "a", "b"]);
      dispose();
    });

    // An entry that went from page one moves every later entry up by one: the bridge ends on the first entry of the third
    // held page, which still stands where it stood, so all held pages stay (the list does not shrink far down).
    it("with keepPages, an entry that went from page one keeps every held page", async () => {
      const list = keyedList(["b", "c", "d", "e", "f", "g", "h", "i"]);
      const { result, dispose } = testRoot(() =>
        query.createInfinite<string, Page, string, string>({
          source: () => "/items",
          initial: { source: "/items", pages: [...heldPages, { items: ["g", "h"], nextCursor: "h" }] },
          loadPage: list.loadPage,
          getNextCursor: (page) => page.nextCursor,
          keepPages: keepAfter,
        }),
      );

      await result.invalidate("event");

      expect(list.cursors).toEqual([undefined, "c"]);
      expect(result.pages()).toHaveLength(5);
      expect(result.pages().flatMap((page) => page.items)).toEqual(["b", "c", "d", "e", "f", "g", "h"]);
      await result.loadMore();
      expect(list.cursors.at(-1)).toBe("h");
      dispose();
    });

    // More new entries than a page, and an entry of a held page moved up to the bridge's last place: it stands in a held
    // page by its ID, but with another sort key, so it says nothing about where the old first page ends. A check by ID
    // alone would keep the held pages and leave "a" and "b" out.
    it("with keepPages, an entry that moved up to the bridge's end drops the held pages", async () => {
      const list = keyedList(["n1", "n2", "n3", "c@2", "a", "b", "d", "e", "f", "g"]);
      const { result, dispose } = keptQuery(list);

      await result.invalidate("event");

      expect(list.cursors).toEqual([undefined, "n2"]);
      expect(result.pages().flatMap((page) => page.items)).toEqual(["n1", "n2", "n3", "c@2"]);
      await result.loadMore();
      // "a" and "b" of the old first page come next
      expect(list.cursors.at(-1)).toBe("c@2");
      expect(result.pages().flatMap((page) => page.items)).toEqual(["n1", "n2", "n3", "c@2", "a", "b"]);
      dispose();
    });

    // More entries than a page come in, and one entry of a held page moves up into the bridge: the bridge still ends
    // inside the old first page, so the held pages do not join it, whatever entry of theirs the bridge holds.
    it("with keepPages, a burst on top with an entry that moved up from a held page drops the held pages", async () => {
      const list = keyedList(["d", "n1", "n2", "a", "b", "c", "e", "f", "g"]);
      const { result, dispose } = keptQuery(list);

      await result.invalidate("event");

      expect(list.cursors).toEqual([undefined, "n1"]);
      expect(result.pages().flatMap((page) => page.items)).toEqual(["d", "n1", "n2", "a"]);
      await result.loadMore();
      // "b" of the old first page comes next, not "e" of a held page
      expect(list.cursors.at(-1)).toBe("a");
      expect(result.pages().flatMap((page) => page.items)).toEqual(["d", "n1", "n2", "a", "b", "c"]);
      dispose();
    });

    it("with keepPages, exactly a page of new entries joins the held pages through the bridge", async () => {
      const list = keyedList(["n1", "n2", "a", "b", "c", "d", "e", "f", "g"]);
      const { result, dispose } = keptQuery(list);

      await result.invalidate("event");

      // the bridge is the old first page and ends at its cursor: the held pages follow it
      expect(list.cursors).toEqual([undefined, "n2"]);
      expect(result.pages().flatMap((page) => page.items)).toEqual(["n1", "n2", "a", "b", "c", "d", "e", "f"]);
      await result.loadMore();
      expect(list.cursors.at(-1)).toBe("f");
      dispose();
    });

    it("with keepPages, the query goes on after the last page kept", async () => {
      const list = keyedList(["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"]);
      const { result, dispose } = testRoot(() =>
        query.createInfinite<string, Page, string, string>({
          source: () => "/items",
          initial: { source: "/items", pages: [...heldPages, { items: ["g", "h"], nextCursor: "h" }] },
          loadPage: list.loadPage,
          getNextCursor: (page) => page.nextCursor,
          keepPages: (_fresh, held) => [held[0]!],
        }),
      );

      await result.invalidate("event");

      expect(result.pages().flatMap((page) => page.items)).toEqual(["a", "b", "c", "d"]);
      await result.loadMore();
      expect(list.cursors.at(-1)).toBe("d");
      expect(result.pages().flatMap((page) => page.items)).toEqual(["a", "b", "c", "d", "e", "f"]);
      dispose();
    });

    it("with keepPages, a first page that ends the list drops the later pages", async () => {
      const { result, dispose } = testRoot(() =>
        query.createInfinite<string, Page, string, string>({
          source: () => "/items",
          initial: {
            source: "/items",
            pages: [
              { items: ["a"], nextCursor: "2" },
              { items: ["b"], nextCursor: null },
            ],
          },
          loadPage: async () => ({ items: ["only"], nextCursor: null }),
          getNextCursor: (page) => page.nextCursor,
          keepPages: (_fresh, held) => held,
        }),
      );

      await result.invalidate("event");

      expect(result.pages()).toEqual([{ items: ["only"], nextCursor: null }]);
      expect(result.hasMore()).toBe(false);
      dispose();
    });

    it("accepts an early terminal cursor during rebuild", async () => {
      const { result, dispose } = testRoot(() =>
        query.createInfinite<string, Page, string, string>({
          source: () => "/items",
          initial: {
            source: "/items",
            pages: [
              { items: ["old-1"], nextCursor: "old-2" },
              { items: ["old-2"], nextCursor: "old-3" },
            ],
          },
          loadPage: async () => ({ items: ["only"], nextCursor: null }),
          getNextCursor: (page) => page.nextCursor,
        }),
      );

      await result.invalidate("event");

      expect(result.pages()).toEqual([{ items: ["only"], nextCursor: null }]);
      expect(result.hasMore()).toBe(false);
      dispose();
    });

    it("fails a rebuild whose page repeats its cursor and keeps the old chain", async () => {
      const initialPages = [
        { items: ["old-1"], nextCursor: "old-2" },
        { items: ["old-2"], nextCursor: "old-3" },
        { items: ["old-3"], nextCursor: "old-4" },
      ];
      const cursors: Array<string | undefined> = [];
      const { result, dispose } = testRoot(() =>
        query.createInfinite<string, Page, string, string>({
          source: () => "/items",
          initial: { source: "/items", pages: initialPages },
          loadPage: async (_source, { cursor }) => {
            cursors.push(cursor);
            return { items: ["same"], nextCursor: "same" };
          },
          getNextCursor: (page) => page.nextCursor,
        }),
      );

      await expect(result.invalidate("event")).rejects.toThrow("Infinite query page did not advance its cursor");

      expect(cursors).toEqual([undefined, "same"]);
      expect(result.pages()).toEqual(initialPages);
      expect(result.error()?.message).toBe("Infinite query page did not advance its cursor");
      expect(result.stale()).toBe(true);
      dispose();
    });

    it("keeps the complete old page chain when rebuild fails", async () => {
      const initialPages = [
        { items: ["old-1"], nextCursor: "old-2" },
        { items: ["old-2"], nextCursor: null },
      ];
      const { result, dispose } = testRoot(() =>
        query.createInfinite<string, Page, string, string>({
          source: () => "/items",
          initial: { source: "/items", pages: initialPages },
          loadPage: async () => {
            throw new Error("rebuild failed");
          },
          getNextCursor: (page) => page.nextCursor,
        }),
      );

      await expect(result.invalidate("event")).rejects.toThrow("rebuild failed");

      expect(result.pages()).toEqual(initialPages);
      expect(result.stale()).toBe(true);
      dispose();
    });

    it("runs one follow-up rebuild for invalidation received in flight", async () => {
      const loads = [deferred<Page>(), deferred<Page>()];
      let calls = 0;
      const { result, dispose } = testRoot(() =>
        query.createInfinite<string, Page, string, string>({
          source: () => "/items",
          initial: {
            source: "/items",
            pages: [{ items: ["old"], nextCursor: null }],
          },
          loadPage: () => loads[calls++]!.promise,
          getNextCursor: (page) => page.nextCursor,
        }),
      );

      const first = result.invalidate("first");
      await flush();
      const second = result.invalidate("second");
      loads[0]!.resolve({ items: ["snapshot-1"], nextCursor: null });
      await first;
      await flush();
      expect(calls).toBe(2);

      loads[1]!.resolve({ items: ["snapshot-2"], nextCursor: null });
      await second;
      expect(result.pages()[0]?.items).toEqual(["snapshot-2"]);
      dispose();
    });

    it("supersedes a concurrent loadMore with a canonical rebuild", async () => {
      const loadMore = deferred<Page>();
      const rebuild = deferred<Page>();
      const signals: AbortSignal[] = [];
      let calls = 0;
      const { result, dispose } = testRoot(() =>
        query.createInfinite<string, Page, string, string>({
          source: () => "/items",
          initial: {
            source: "/items",
            pages: [{ items: ["old"], nextCursor: "more" }],
          },
          loadPage: (_source, { abortSignal }) => {
            signals.push(abortSignal);
            return [loadMore, rebuild][calls++]!.promise;
          },
          getNextCursor: (page) => page.nextCursor,
        }),
      );

      const more = result.loadMore();
      const invalidation = result.invalidate("event");
      await flush();
      expect(signals[0]?.aborted).toBe(true);

      loadMore.resolve({ items: ["stale append"], nextCursor: null });
      rebuild.resolve({ items: ["rebuilt"], nextCursor: null });
      await Promise.all([more, invalidation]);

      expect(result.pages()).toEqual([{ items: ["rebuilt"], nextCursor: null }]);
      dispose();
    });

    it("keeps old pages until a new source commits", async () => {
      const [source, setSource] = createSignal("first");
      const nextSource = deferred<Page>();
      const initialPages: Page[] = [
        { items: ["old-1"], nextCursor: "old-2" },
        { items: ["old-2"], nextCursor: null },
      ];
      let calls = 0;
      const { result, dispose } = testRoot(() =>
        query.createInfinite<string, Page, string>({
          source,
          initial: { source: "first", pages: initialPages },
          loadPage: () => {
            calls++;
            return nextSource.promise;
          },
          getNextCursor: (page) => page.nextCursor,
        }),
      );

      setSource("second");
      await flush();
      expect(result.pages()).toEqual(initialPages);
      expect(result.refreshing()).toBe(true);

      nextSource.resolve({ items: ["new"], nextCursor: "new-2" });
      await flush();
      expect(calls).toBe(1);
      expect(result.pages()).toEqual([{ items: ["new"], nextCursor: "new-2" }]);
      dispose();
    });

    it("ignores a late loadMore result after a source change", async () => {
      const [source, setSource] = createSignal("first");
      const loadMore = deferred<Page>();
      const nextSource = deferred<Page>();
      const initialPage: Page = { items: ["old"], nextCursor: "more" };
      let calls = 0;
      const { result, dispose } = testRoot(() =>
        query.createInfinite<string, Page, string>({
          source,
          initial: { source: "first", pages: [initialPage] },
          loadPage: () => [loadMore, nextSource][calls++]!.promise,
          getNextCursor: (page) => page.nextCursor,
        }),
      );

      const more = result.loadMore();
      setSource("second");
      await flush();
      loadMore.resolve({ items: ["stale append"], nextCursor: null });
      nextSource.resolve({ items: ["fresh"], nextCursor: null });
      await Promise.all([more, flush()]);

      expect(result.pages()).toEqual([{ items: ["fresh"], nextCursor: null }]);
      expect(result.error()).toBeNull();
      dispose();
    });

    it("aborts an active loadMore when paused", async () => {
      const [enabled, setEnabled] = createSignal(true);
      const load = deferred<Page>();
      let signal: AbortSignal | undefined;
      const initialPage: Page = { items: ["first"], nextCursor: "next" };
      const { result, dispose } = testRoot(() =>
        query.createInfinite<string, Page, string>({
          source: () => "/items",
          initial: { source: "/items", pages: [initialPage] },
          enabled,
          loadPage: (_source, context) => {
            signal = context.abortSignal;
            return load.promise;
          },
          getNextCursor: (page) => page.nextCursor,
        }),
      );

      const more = result.loadMore();
      setEnabled(false);
      await flush();
      await more;

      expect(signal?.aborted).toBe(true);
      expect(result.loadingMore()).toBe(false);
      expect(result.pages()).toEqual([initialPage]);
      dispose();
    });

    it("aborts loadMore when source changes while paused", async () => {
      const [source, setSource] = createSignal("first");
      const [enabled, setEnabled] = createSignal(true);
      const load = deferred<Page>();
      let signal: AbortSignal | undefined;
      const initialPage: Page = { items: ["first"], nextCursor: "next" };
      const { result, dispose } = testRoot(() =>
        query.createInfinite<string, Page, string>({
          source,
          initial: { source: "first", pages: [initialPage] },
          enabled,
          loadPage: (_source, context) => {
            signal = context.abortSignal;
            return load.promise;
          },
          getNextCursor: (page) => page.nextCursor,
        }),
      );

      const more = result.loadMore();
      setSource("second");
      setEnabled(false);
      await flush();
      await more;

      expect(signal?.aborted).toBe(true);
      expect(result.loadingMore()).toBe(false);
      expect(result.pages()).toEqual([initialPage]);
      dispose();
    });

    it("keeps pagination and invalidation cursor types separate", async () => {
      type Invalidation = { eventCursor: number };
      const { result, dispose } = testRoot(() =>
        query.createInfinite<string, Page, string, Invalidation>({
          source: () => "/items",
          initial: {
            source: "/items",
            pages: [{ items: ["initial"], nextCursor: null }],
          },
          loadPage: async (_source, { cursor, cause }) => {
            const paginationCursor: string | undefined = cursor;
            const eventCursor: number | undefined = cause.type === "invalidate" ? cause.invalidations[0]?.eventCursor : undefined;
            return {
              items: [`${paginationCursor ?? "first"}:${eventCursor ?? 0}`],
              nextCursor: null,
            };
          },
          getNextCursor: (page) => page.nextCursor,
        }),
      );

      await result.invalidate({ eventCursor: 42 });
      expect(result.pages()[0]?.items).toEqual(["first:42"]);
      dispose();
    });

    it("aborts an active loadMore", async () => {
      const load = deferred<Page>();
      let signal: AbortSignal | undefined;
      const initialPage: Page = { items: ["first"], nextCursor: "next" };
      const { result, dispose } = testRoot(() =>
        query.createInfinite<string, Page, string>({
          source: () => "/items",
          initial: { source: "/items", pages: [initialPage] },
          loadPage: (_source, context) => {
            signal = context.abortSignal;
            return load.promise;
          },
          getNextCursor: (page) => page.nextCursor,
        }),
      );

      const more = result.loadMore();
      result.abort();
      await more;

      expect(signal?.aborted).toBe(true);
      expect(result.loadingMore()).toBe(false);
      expect(result.pages()).toEqual([initialPage]);
      dispose();
    });
  });
};

if (process.env.STDLIB_QUERY_BROWSER_TESTS === "1") {
  defineBrowserQueryTests();
} else {
  describe("query browser suite", () => {
    it("passes with SolidJS browser conditions", async () => {
      const child = Bun.spawn([process.execPath, "test", "--conditions=browser", import.meta.path], {
        cwd: process.cwd(),
        env: {
          ...process.env,
          STDLIB_QUERY_BROWSER_TESTS: "1",
        },
        stdout: "pipe",
        stderr: "pipe",
      });
      const [exitCode, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      if (exitCode !== 0) {
        throw new Error(`Query browser tests failed:\n${stdout}\n${stderr}`);
      }
    });
  });
}
