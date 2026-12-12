import { afterEach, beforeEach, describe, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import { query } from "@k2b/stdlib/solid";
import { createRoot, createSignal } from "solid-js";
import { isServer } from "solid-js/web";
import { type LiveOptions, live } from "./live-solid";

class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 3;
  static instances: FakeWebSocket[] = [];
  readyState = FakeWebSocket.CONNECTING;
  sent: Record<string, unknown>[] = [];
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }
  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.(new Event("open"));
  }
  message(data: unknown) {
    this.onmessage?.({ data: JSON.stringify(data) } as MessageEvent);
  }
  close(code = 1000, reason = "") {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code, reason } as CloseEvent);
  }
}

const originals = {
  window: globalThis.window,
  document: globalThis.document,
  WebSocket: globalThis.WebSocket,
  setTimeout: globalThis.setTimeout,
};
let timers: { run: () => void; delay: number }[];
/** Roots a failed test left open: their subscriptions would keep the shared socket of the next test. */
const roots: (() => void)[] = [];

beforeEach(() => {
  setSystemTime(new Date("2026-12-08T12:00:00Z"));
  spyOn(Math, "random").mockReturnValue(0);
  FakeWebSocket.instances = [];
  timers = [];
  (globalThis as unknown as { window: unknown }).window = Object.assign(new EventTarget(), {
    location: { origin: "http://localhost:3000" },
  });
  (globalThis as unknown as { document: unknown }).document = Object.assign(new EventTarget(), { visibilityState: "visible" });
  (globalThis as unknown as { WebSocket: unknown }).WebSocket = FakeWebSocket;
  globalThis.setTimeout = ((run: () => void, delay = 0) => timers.push({ run, delay })) as unknown as typeof setTimeout;
});

afterEach(() => {
  for (const dispose of roots.splice(0)) dispose();
  setSystemTime();
  mock.restore();
  (globalThis as unknown as { window: unknown }).window = originals.window;
  (globalThis as unknown as { document: unknown }).document = originals.document;
  (globalThis as unknown as { WebSocket: unknown }).WebSocket = originals.WebSocket;
  globalThis.setTimeout = originals.setTimeout;
});

/** Runs the pending timers below ten seconds once, as if they elapsed (the socket's reconnect). */
const elapse = async () => {
  await Bun.sleep(1);
  for (const timer of timers.filter((candidate) => candidate.delay < 10_000)) {
    timers.splice(timers.indexOf(timer), 1);
    timer.run();
  }
  await Bun.sleep(1);
};

const socket = (index = 0) => FakeWebSocket.instances[index] as FakeWebSocket;
const subs = (index = 0) => socket(index).sent.filter((frame) => frame.t === "sub");

/** A read like `query.create()`: each invalidation is logged and resolves when released. */
const read = (log: string[]) => {
  const pending: (() => void)[] = [];
  return {
    invalidate: () => {
      log.push("invalidate");
      return new Promise<void>((resolve) => pending.push(resolve));
    },
    release: async () => {
      for (const resolve of pending.splice(0)) resolve();
      await Bun.sleep(1);
    },
  };
};

const follow = (options: Partial<LiveOptions<number>> & Pick<LiveOptions<number>, "cursor">) =>
  createRoot((dispose) => {
    roots.push(dispose);
    const updates = live.create<number>({
      url: "/api/app/live",
      channel: "item",
      scope: () => ({ item: "a" }),
      parse: (data) => {
        if (typeof data !== "number") throw new Error("invalid");
        return data;
      },
      refresh: [],
      ...options,
    } as LiveOptions<number>);
    return { updates, dispose };
  });

if (isServer) test.skip("requires browser conditions and solid-dom-preload", () => {});
else
  describe("live.create", () => {
    test("status walks from connecting through catching-up to live, back to connecting on a drop, and ends failed", async () => {
      const log: string[] = [];
      const query = read(log);
      const { updates, dispose } = follow({ cursor: "s6t.app.1", refresh: [query] });
      expect(updates.status()).toBe("connecting");
      socket().open();
      expect(subs()).toEqual([{ t: "sub", id: "1", channel: "item", scope: { item: "a" }, after: "s6t.app.1" }]);
      socket().message({ t: "ready", id: "1", cursor: "s6t.app.1" });
      expect(updates.status()).toBe("live");
      socket().message({ t: "event", id: "1", cursor: "s6t.app.2", data: 2 });
      expect(updates.status()).toBe("catching-up");
      await Bun.sleep(1);
      expect(log).toEqual(["invalidate"]);
      await query.release();
      expect(updates.status()).toBe("live");

      socket().close(1012, "restart");
      expect(updates.status()).toBe("connecting");
      await elapse();
      socket(1).open();
      socket(1).message({ t: "ready", id: "1", cursor: "s6t.app.2" });
      expect(updates.status()).toBe("live");
      socket(1).close(1008, "access_denied");
      expect(updates.status()).toBe("failed");
      dispose();
    });

    test("a revoked subscription ends with status revoked and tells the page", () => {
      const codes: string[] = [];
      const { updates, dispose } = follow({ cursor: "s6t.app.1", revoked: (code) => codes.push(code) });
      socket().open();
      socket().message({ t: "ready", id: "1", cursor: "s6t.app.1" });
      socket().message({ t: "revoked", id: "1", code: "not_found" });
      expect(updates.status()).toBe("revoked");
      expect(codes).toEqual(["not_found"]);
      updates.retry();
      expect(subs()).toHaveLength(1);
      dispose();
    });

    test("the cursor moves only after apply and the refresh reads resolved", async () => {
      const log: string[] = [];
      const query = read(log);
      const { updates, dispose } = follow({
        cursor: "s6t.app.1",
        refresh: [query],
        apply: async (events) => {
          log.push(`apply:${events.map((event) => event.data).join(",")}`);
        },
      });
      socket().open();
      socket().message({ t: "ready", id: "1", cursor: "s6t.app.1" });
      socket().message({ t: "event", id: "1", cursor: "s6t.app.2", data: 2 });
      await Bun.sleep(1);
      expect(log).toEqual(["apply:2", "invalidate"]);

      // the read has not resolved: a reconnect resumes before the event
      socket().close(1012, "restart");
      await elapse();
      socket(1).open();
      expect(subs(1).at(-1)?.after).toBe("s6t.app.1");
      await query.release();
      socket(1).message({ t: "ready", id: "1", cursor: "s6t.app.2" });
      expect(updates.status()).toBe("live");
      socket(1).close(1012, "restart");
      await elapse();
      socket(2).open();
      expect(subs(2).at(-1)?.after).toBe("s6t.app.2");
      dispose();
    });

    test("retry after failed subscribes again from the last applied cursor", async () => {
      const { updates, dispose } = follow({ cursor: "s6t.app.1", apply: async () => {}, resync: async () => {} });
      socket().open();
      socket().message({ t: "ready", id: "1", cursor: "s6t.app.1" });
      socket().message({ t: "event", id: "1", cursor: "s6t.app.5", data: 5 });
      await Bun.sleep(1);
      updates.retry();
      expect(FakeWebSocket.instances).toHaveLength(1);
      socket().close(1008, "access_denied");
      expect(updates.status()).toBe("failed");
      updates.retry();
      expect(updates.status()).toBe("connecting");
      socket(1).open();
      expect(subs(1)).toEqual([{ t: "sub", id: "1", channel: "item", scope: { item: "a" }, after: "s6t.app.5" }]);
      dispose();
    });

    test("without a cursor, each scope subscribes from the current position and reads once after confirmation", async () => {
      const log: string[] = [];
      const query = read(log);
      const [item, setItem] = createSignal("a");
      const { updates, dispose } = follow({ cursor: null, scope: () => ({ item: item() }), refresh: [query] });
      socket().open();
      expect(subs()).toEqual([{ t: "sub", id: "1", channel: "item", scope: { item: "a" } }]);
      expect(log).toEqual([]);
      socket().message({ t: "ready", id: "1", cursor: "s6t.app.3" });
      await Bun.sleep(1);
      expect(log).toEqual(["invalidate"]);
      expect(updates.status()).toBe("catching-up");
      await query.release();
      expect(updates.status()).toBe("live");
      socket().message({ t: "progress", cursor: "s6t.app.4" });
      expect(log).toEqual(["invalidate"]);

      setItem("b");
      // one socket for the page: the new scope subscribes before the old one leaves
      expect(FakeWebSocket.instances).toHaveLength(1);
      expect(socket().sent.slice(-2)).toEqual([
        { t: "sub", id: "2", channel: "item", scope: { item: "b" } },
        { t: "unsub", id: "1" },
      ]);
      expect(updates.status()).toBe("connecting");
      socket().message({ t: "ready", id: "2", cursor: "s6t.app.4" });
      await Bun.sleep(1);
      expect(log).toEqual(["invalidate", "invalidate"]);
      await query.release();
      expect(updates.status()).toBe("live");
      dispose();
    });

    test("an event during the covering read waits for it, so the read cannot overwrite what the event shows", async () => {
      const log: string[] = [];
      let release = () => {};
      const { updates } = follow({
        cursor: null,
        apply: async (events) => {
          log.push(`apply:${events.map((event) => event.data).join(",")}`);
        },
        resync: () => {
          log.push("resync");
          return new Promise<void>((resolve) => (release = resolve));
        },
      });
      socket().open();
      socket().message({ t: "ready", id: "1", cursor: "s6t.app.3" });
      await Bun.sleep(1);
      expect(log).toEqual(["resync"]);
      socket().message({ t: "event", id: "1", cursor: "s6t.app.4", data: 4 });
      await Bun.sleep(1);
      expect(log).toEqual(["resync"]);
      expect(updates.status()).toBe("catching-up");
      release();
      await Bun.sleep(1);
      expect(log).toEqual(["resync", "apply:4"]);
      expect(updates.status()).toBe("live");
    });

    test("a server resync during the covering read runs after it, not beside it", async () => {
      const log: string[] = [];
      const pending: (() => void)[] = [];
      const { updates } = follow({
        cursor: null,
        apply: async () => {},
        resync: () => {
          log.push(`resync:${pending.length}`);
          return new Promise<void>((resolve) => pending.push(resolve));
        },
      });
      socket().open();
      socket().message({ t: "ready", id: "1", cursor: "s6t.app.3" });
      await Bun.sleep(1);
      socket().message({ t: "resync", id: "1", cursor: "s6t.app.5" });
      await Bun.sleep(1);
      expect(log).toEqual(["resync:0"]);
      pending[0]?.();
      await Bun.sleep(1);
      expect(log).toEqual(["resync:0", "resync:1"]);
      expect(updates.status()).toBe("catching-up");
      pending[1]?.();
      await Bun.sleep(1);
      expect(updates.status()).toBe("live");
    });

    test("a covering read that fails is retried like apply", async () => {
      let calls = 0;
      const { updates } = follow({
        cursor: null,
        refresh: [
          {
            invalidate: async () => {
              calls++;
              if (calls === 1) throw new Error("read failed");
            },
          },
        ],
      });
      socket().open();
      socket().message({ t: "ready", id: "1", cursor: "s6t.app.3" });
      await Bun.sleep(1);
      expect(calls).toBe(1);
      expect(updates.status()).toBe("catching-up");
      expect(timers.map((timer) => timer.delay)).toContain(1_000);
      await elapse();
      expect(calls).toBe(2);
      expect(updates.status()).toBe("live");
    });

    test("a covering read that keeps failing ends the subscription as failed; retry reads again", async () => {
      let failing = true;
      let calls = 0;
      const { updates } = follow({
        cursor: null,
        refresh: [
          {
            invalidate: async () => {
              calls++;
              if (failing) throw new Error("read failed");
            },
          },
        ],
      });
      socket().open();
      socket().message({ t: "ready", id: "1", cursor: "s6t.app.3" });
      for (const _delay of [1_000, 3_000, 9_000]) await elapse();
      await Bun.sleep(1);
      expect(calls).toBe(4);
      expect(updates.status()).toBe("failed");
      expect(socket().sent.at(-1)).toEqual({ t: "unsub", id: "1" });
      failing = false;
      updates.retry();
      socket(1).open();
      socket(1).message({ t: "ready", id: "1", cursor: "s6t.app.3" });
      await Bun.sleep(1);
      expect(calls).toBe(5);
      expect(updates.status()).toBe("live");
    });

    test("disposal unsubscribes, aborts running work and runs nothing after it, not even the refresh reads", async () => {
      const log: string[] = [];
      const query = read(log);
      let signal: AbortSignal | undefined;
      let release = () => {};
      const { updates, dispose } = follow({
        cursor: "s6t.app.1",
        refresh: [query],
        apply: (_events, abortSignal) => {
          signal = abortSignal;
          log.push("apply");
          return new Promise<void>((resolve) => (release = resolve));
        },
        resync: async () => {
          log.push("resync");
        },
        revoked: () => log.push("revoked"),
      });
      socket().open();
      socket().message({ t: "ready", id: "1", cursor: "s6t.app.1" });
      socket().message({ t: "event", id: "1", cursor: "s6t.app.2", data: 2 });
      socket().message({ t: "event", id: "1", cursor: "s6t.app.3", data: "broken" });
      await Bun.sleep(1);
      expect(log).toEqual(["apply"]);
      const status = updates.status();
      dispose();
      expect(signal?.aborted).toBe(true);
      expect(socket().readyState).toBe(FakeWebSocket.CLOSED);
      // an apply that ignores its signal resolves late: its refresh reads stay unread
      release();
      await Bun.sleep(1);
      expect(log).toEqual(["apply"]);
      expect(updates.status()).toBe(status);
    });

    test("another scope while apply runs aborts it; its late end reads nothing and moves neither status nor cursor", async () => {
      const log: string[] = [];
      const query = read(log);
      const [item, setItem] = createSignal("a");
      const signals: AbortSignal[] = [];
      const releases: (() => void)[] = [];
      const { updates } = follow({
        cursor: "s6t.app.1",
        scope: () => ({ item: item() }),
        refresh: [query],
        apply: (_events, signal) => {
          signals.push(signal);
          return new Promise<void>((resolve) => releases.push(resolve));
        },
        resync: async () => {},
      });
      socket().open();
      socket().message({ t: "ready", id: "1", cursor: "s6t.app.1" });
      socket().message({ t: "event", id: "1", cursor: "s6t.app.2", data: 2 });
      await Bun.sleep(1);
      setItem("b");
      expect(signals[0]?.aborted).toBe(true);
      expect(socket().sent.slice(-2)).toEqual([
        { t: "sub", id: "2", channel: "item", scope: { item: "b" }, after: "s6t.app.1" },
        { t: "unsub", id: "1" },
      ]);
      socket().message({ t: "ready", id: "2", cursor: "s6t.app.2" });
      expect(updates.status()).toBe("live");
      releases[0]?.();
      await Bun.sleep(1);
      expect(log).toEqual([]);
      expect(updates.status()).toBe("live");
      // back to the first scope: it resumes from its page cursor, as the aborted batch never applied
      setItem("a");
      expect(socket().sent.at(-2)).toEqual({ t: "sub", id: "3", channel: "item", scope: { item: "a" }, after: "s6t.app.1" });
    });

    test("a new cursor subscribes again from it", () => {
      const [cursor, setCursor] = createSignal<string | null>("s6t.app.1");
      const { updates } = follow({ cursor, apply: async () => {}, resync: async () => {} });
      socket().open();
      socket().message({ t: "ready", id: "1", cursor: "s6t.app.1" });
      setCursor("s6t.app.9");
      expect(socket().sent.slice(-2)).toEqual([
        { t: "sub", id: "2", channel: "item", scope: { item: "a" }, after: "s6t.app.9" },
        { t: "unsub", id: "1" },
      ]);
      expect(updates.status()).toBe("connecting");
    });

    test("retry does nothing while the subscription has not failed", () => {
      const { updates } = follow({ cursor: "s6t.app.1", apply: async () => {}, resync: async () => {} });
      socket().open();
      socket().message({ t: "ready", id: "1", cursor: "s6t.app.1" });
      updates.retry();
      expect(subs()).toHaveLength(1);
      expect(socket().sent.filter((frame) => frame.t === "unsub")).toEqual([]);
      expect(updates.status()).toBe("live");
    });

    test("starts off when disabled, before any effect ran, as the server renders it", () => {
      const first = createRoot((dispose) => {
        roots.push(dispose);
        const updates = live.create({
          url: "/api/app/live",
          channel: "item",
          scope: () => ({}),
          cursor: null,
          parse: Number,
          refresh: [],
          enabled: () => false,
        });
        return updates.status();
      });
      expect(first).toBe("off");
    });

    test("subscribes nothing while disabled and resumes after the last applied batch when enabled again", async () => {
      const [enabled, setEnabled] = createSignal(false);
      const { updates, dispose } = follow({ cursor: "s6t.app.1", enabled, apply: async () => {}, resync: async () => {} });
      expect(updates.status()).toBe("off");
      expect(FakeWebSocket.instances).toHaveLength(0);
      setEnabled(true);
      expect(updates.status()).toBe("connecting");
      socket().open();
      socket().message({ t: "ready", id: "1", cursor: "s6t.app.1" });
      socket().message({ t: "event", id: "1", cursor: "s6t.app.2", data: 2 });
      await Bun.sleep(1);
      setEnabled(false);
      expect(updates.status()).toBe("off");
      setEnabled(true);
      socket(1).open();
      expect(subs(1)).toEqual([{ t: "sub", id: "1", channel: "item", scope: { item: "a" }, after: "s6t.app.2" }]);
      dispose();
    });

    test("a refresh read that its query's new source replaces counts as covered, not as a failure", async () => {
      const [filter, setFilter] = createSignal("all");
      const loads: { source: string; resolve: (value: string) => void }[] = [];
      const { updates, list } = createRoot((dispose) => {
        roots.push(dispose);
        const list = query.create({
          source: filter,
          initial: { source: "all", data: "all:0" },
          load: (source) => new Promise<string>((resolve) => loads.push({ source, resolve })),
        });
        const updates = live.create({
          url: "/api/app/live",
          channel: "item",
          scope: () => ({ item: "a" }),
          cursor: "s6t.app.1",
          parse: Number,
          refresh: [list],
        });
        return { updates, list };
      });
      socket().open();
      socket().message({ t: "ready", id: "1", cursor: "s6t.app.1" });
      socket().message({ t: "event", id: "1", cursor: "s6t.app.2", data: 2 });
      await Bun.sleep(1);
      expect(loads.map((load) => load.source)).toEqual(["all"]);
      // the person picks another filter while the live read runs: the query drops it and reads the new source
      setFilter("mine");
      await Bun.sleep(1);
      expect(loads.map((load) => load.source)).toEqual(["all", "mine"]);
      expect(updates.status()).toBe("live");
      expect(timers.map((timer) => timer.delay)).not.toContain(1_000);
      loads[1]?.resolve("mine:1");
      await Bun.sleep(1);
      expect(list.data()).toBe("mine:1");
      // the cursor moved past the event: a reconnect resumes after it
      socket().close(1012, "restart");
      await elapse();
      socket(1).open();
      expect(subs(1).at(-1)?.after).toBe("s6t.app.2");
    });

    test("a refresh read that fails otherwise is still retried", async () => {
      let calls = 0;
      const { updates } = follow({
        cursor: "s6t.app.1",
        refresh: [
          {
            invalidate: async () => {
              calls++;
              if (calls === 1) throw new Error("read failed");
            },
          },
        ],
      });
      socket().open();
      socket().message({ t: "ready", id: "1", cursor: "s6t.app.1" });
      socket().message({ t: "event", id: "1", cursor: "s6t.app.2", data: 2 });
      await Bun.sleep(1);
      expect(updates.status()).toBe("catching-up");
      expect(timers.map((timer) => timer.delay)).toContain(1_000);
      await elapse();
      expect(calls).toBe(2);
      expect(updates.status()).toBe("live");
    });

    test("needs a Solid owner", () => {
      expect(() =>
        live.create({ url: "/api/app/live", channel: "item", scope: () => ({}), cursor: null, parse: Number, refresh: [] }),
      ).toThrow("needs a Solid owner");
    });
  });
