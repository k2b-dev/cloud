import { afterEach, describe, expect, test } from "bun:test";
import { APP_ACCESS_REVOKED_EVENT, createLiveWebSocket } from "./live-websocket";

class FakeDocument extends EventTarget {
  visibilityState: DocumentVisibilityState = "visible";

  setVisibility(state: DocumentVisibilityState) {
    this.visibilityState = state;
    this.dispatchEvent(new Event("visibilitychange"));
  }
}

class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readyState = FakeWebSocket.CONNECTING;
  sent: string[] = [];
  closes: Array<{ code: number; reason: string }> = [];
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  send(data: string) {
    this.sent.push(data);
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
    this.closes.push({ code, reason });
    this.onclose?.({ code, reason } as CloseEvent);
  }
}

const originalWindow = globalThis.window;
const originalDocument = globalThis.document;
const originalWebSocket = globalThis.WebSocket;
const originalSetTimeout = globalThis.setTimeout;
const originalClearTimeout = globalThis.clearTimeout;
const originalDateNow = Date.now;

let document: FakeDocument;
let timers: Array<(() => void) | null>;
let timerDelays: number[];
let now: number;

const installBrowser = () => {
  FakeWebSocket.instances = [];
  timers = [];
  timerDelays = [];
  now = 0;
  Date.now = () => now;
  document = new FakeDocument();
  (globalThis as unknown as { window: unknown }).window = Object.assign(new EventTarget(), {
    location: { origin: "http://localhost:3000" },
  });
  (globalThis as unknown as { document: unknown }).document = document;
  (globalThis as unknown as { WebSocket: unknown }).WebSocket = FakeWebSocket;
  globalThis.setTimeout = ((callback: () => void, delay = 0) => {
    timers.push(callback);
    timerDelays.push(delay);
    return timers.length;
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((id: number) => {
    timers[id - 1] = null;
  }) as typeof clearTimeout;
};

const runNextTimer = () => {
  const index = timers.findIndex(Boolean);
  if (index < 0) throw new Error("No pending timer");
  const timer = timers[index];
  timers[index] = null;
  timer?.();
};

const subscribeCursor = (socket: FakeWebSocket): unknown => {
  const message = JSON.parse(socket.sent.at(-1) ?? "{}") as { payload?: { fromCursor?: unknown } };
  return message.payload?.fromCursor;
};

afterEach(() => {
  FakeWebSocket.instances = [];
  (globalThis as unknown as { window: unknown }).window = originalWindow;
  (globalThis as unknown as { document: unknown }).document = originalDocument;
  (globalThis as unknown as { WebSocket: unknown }).WebSocket = originalWebSocket;
  globalThis.setTimeout = originalSetTimeout;
  globalThis.clearTimeout = originalClearTimeout;
  Date.now = originalDateNow;
});

const pendingTimers = () => timers.filter(Boolean).length;
const resumeEvents = ["visible", "online", "focus"] as const;
const resume = (event: (typeof resumeEvents)[number]) => {
  if (event === "visible") document.setVisibility("visible");
  else window.dispatchEvent(new Event(event));
};

/** Drops an open socket while hidden and leaves the retry stuck in CONNECTING. */
const stallReconnect = (statuses: string[] = []) => {
  const connection = createLiveWebSocket<{ cursor: string }>({
    url: "/api/example/ws",
    activity: "always",
    subscribe: (cursor) => ({ type: "subscribe", payload: { fromCursor: cursor } }),
    parse: (raw) => JSON.parse(raw) as { cursor: string },
    onMessage: (message, controls) => controls.markApplied(message.cursor),
    onStatus: (status) => statuses.push(status),
  });
  connection.connect();
  FakeWebSocket.instances[0]!.open();
  FakeWebSocket.instances[0]!.message({ cursor: "7-3" });
  document.setVisibility("hidden");
  FakeWebSocket.instances[0]!.close(1006);
  runNextTimer();
  return connection;
};

describe("createLiveWebSocket", () => {
  test("clears a rejected cursor before the next subscription", () => {
    installBrowser();
    const client = createLiveWebSocket<{ reset: boolean }>({
      url: "/live",
      initialCursor: "expired",
      activity: "always",
      subscribe: (cursor) => ({ cursor }),
      parse: (raw) => JSON.parse(raw),
      onMessage: (_message, controls) => controls.resetCursor(),
    });
    client.connect();
    const first = FakeWebSocket.instances[0]!;
    first.open();
    expect(JSON.parse(first.sent[0]!).cursor).toBe("expired");
    first.message({ reset: true });
    first.close(1006);
    runNextTimer();
    const second = FakeWebSocket.instances[1]!;
    second.open();
    expect(JSON.parse(second.sent[0]!).cursor).toBeNull();
    client.dispose();
  });

  test("can be disposed before browser setup", () => {
    const connection = createLiveWebSocket({
      url: "/api/example/ws",
      subscribe: () => ({ type: "subscribe" }),
      parse: () => null,
      onMessage: () => undefined,
    });

    expect(() => connection.dispose()).not.toThrow();
  });

  test("subscribes once and resumes from the last applied cursor", () => {
    installBrowser();
    const statuses: string[] = [];
    const connection = createLiveWebSocket<{ cursor: string }>({
      url: "/api/example/ws",
      initialCursor: "4-1",
      subscribe: (cursor) => ({ type: "subscribe", payload: { fromCursor: cursor } }),
      parse: (raw) => JSON.parse(raw) as { cursor: string },
      onMessage: (message, controls) => controls.markApplied(message.cursor),
      onStatus: (status) => statuses.push(status),
    });

    connection.connect();
    connection.connect();
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(FakeWebSocket.instances[0]!.url).toBe("ws://localhost:3000/api/example/ws");
    FakeWebSocket.instances[0]!.open();
    expect(subscribeCursor(FakeWebSocket.instances[0]!)).toBe("4-1");

    FakeWebSocket.instances[0]!.message({ cursor: "4-2" });
    FakeWebSocket.instances[0]!.close(1006);
    runNextTimer();
    FakeWebSocket.instances[1]!.open();
    expect(subscribeCursor(FakeWebSocket.instances[1]!)).toBe("4-2");
    expect(statuses).toEqual(["connecting", "open", "reconnecting", "open"]);

    connection.dispose();
    expect(statuses.at(-1)).toBe("closed");
  });

  test("opens additional typed channels through the same socket", () => {
    installBrowser();
    const connection = createLiveWebSocket({
      url: "/api/example/ws",
      subscribe: () => ({ type: "live.subscribe" }),
      parse: () => null,
      onOpen: (controls) => {
        expect(controls.send({ type: "turn.subscribe", payload: { id: "Chat01" } })).toBe(true);
      },
      onMessage: () => undefined,
    });

    connection.connect();
    FakeWebSocket.instances[0]!.open();
    expect(FakeWebSocket.instances[0]!.sent.map((item) => JSON.parse(item))).toEqual([
      { type: "live.subscribe" },
      { type: "turn.subscribe", payload: { id: "Chat01" } },
    ]);
    expect(connection.send({ type: "turn.unsubscribe", payload: { id: "Chat01" } })).toBe(true);
    expect(FakeWebSocket.instances[0]!.sent.map((item) => JSON.parse(item)).at(-1)).toEqual({
      type: "turn.unsubscribe",
      payload: { id: "Chat01" },
    });
    connection.dispose();
  });

  test("does not advance a cursor until the app marks it applied", () => {
    installBrowser();
    const connection = createLiveWebSocket<{ cursor: string }>({
      url: "/api/example/ws",
      subscribe: (cursor) => ({ payload: { fromCursor: cursor } }),
      parse: (raw) => JSON.parse(raw) as { cursor: string },
      onMessage: () => undefined,
    });

    connection.connect();
    FakeWebSocket.instances[0]!.open();
    FakeWebSocket.instances[0]!.message({ cursor: "9-1" });
    FakeWebSocket.instances[0]!.close(1006);
    runNextTimer();
    FakeWebSocket.instances[1]!.open();

    expect(subscribeCursor(FakeWebSocket.instances[1]!)).toBeNull();
    connection.dispose();
  });

  test("keeps backing off while the server answers and then fails", () => {
    installBrowser();
    const connection = createLiveWebSocket<{ type: "error" }>({
      url: "/api/example/ws",
      subscribe: () => ({ type: "subscribe" }),
      parse: (raw) => JSON.parse(raw) as { type: "error" },
      onMessage: () => undefined,
      reconnect: { baseDelayMs: 10, maxDelayMs: 100, jitterMs: 0 },
    });

    connection.connect();
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const socket = FakeWebSocket.instances.at(-1)!;
      socket.open();
      socket.message({ type: "error", payload: { code: "internal_error" } });
      now += 5;
      socket.close(1011, "internal_error");
      runNextTimer();
    }

    expect(timerDelays.filter((delay) => delay !== 10_000)).toEqual([10, 20, 40, 80, 100, 100]);
    connection.dispose();
  });

  test("starts the backoff over once a connection stayed up for the longest delay after its first message", () => {
    installBrowser();
    const connection = createLiveWebSocket<{ type: "ready" }>({
      url: "/api/example/ws",
      subscribe: () => ({ type: "subscribe" }),
      parse: (raw) => JSON.parse(raw) as { type: "ready" },
      onMessage: () => undefined,
      reconnect: { baseDelayMs: 10, maxDelayMs: 100, jitterMs: 0 },
    });

    connection.connect();
    FakeWebSocket.instances[0]!.open();
    FakeWebSocket.instances[0]!.close(1012);
    expect(timerDelays.at(-1)).toBe(10);

    // Open for a long time, but the server never answered.
    runNextTimer();
    FakeWebSocket.instances[1]!.open();
    now += 1_000;
    FakeWebSocket.instances[1]!.close(1012);
    expect(timerDelays.at(-1)).toBe(20);

    runNextTimer();
    FakeWebSocket.instances[2]!.open();
    FakeWebSocket.instances[2]!.message({ type: "ready" });
    now += 99;
    FakeWebSocket.instances[2]!.close(1012);
    expect(timerDelays.at(-1)).toBe(40);

    runNextTimer();
    FakeWebSocket.instances[3]!.open();
    FakeWebSocket.instances[3]!.message({ type: "ready" });
    now += 100;
    FakeWebSocket.instances[3]!.close(1012);
    expect(timerDelays.at(-1)).toBe(10);
    connection.dispose();
  });

  test("pauses hidden tabs and reconnects when they become visible", () => {
    installBrowser();
    const statuses: string[] = [];
    const connection = createLiveWebSocket({
      url: "/api/example/ws",
      subscribe: (cursor) => ({ payload: { fromCursor: cursor } }),
      parse: () => null,
      onMessage: () => undefined,
      onStatus: (status) => statuses.push(status),
    });

    connection.connect();
    FakeWebSocket.instances[0]!.open();
    document.setVisibility("hidden");
    expect(FakeWebSocket.instances[0]!.closes).toEqual([{ code: 1000, reason: "inactive" }]);
    expect(timers.filter(Boolean)).toHaveLength(0);

    document.setVisibility("visible");
    expect(FakeWebSocket.instances).toHaveLength(2);
    expect(statuses).toEqual(["connecting", "open", "paused", "connecting"]);
    connection.dispose();
  });

  test("reports terminal closes once and never reconnects", () => {
    installBrowser();
    const errors: string[] = [];
    const connection = createLiveWebSocket({
      url: "/api/example/ws",
      subscribe: () => ({ type: "subscribe" }),
      parse: () => null,
      onMessage: () => undefined,
      onFatal: (error) => errors.push(error.code),
    });

    connection.connect();
    FakeWebSocket.instances[0]!.open();
    FakeWebSocket.instances[0]!.close(1008, "access_denied");
    document.setVisibility("hidden");
    document.setVisibility("visible");

    expect(errors).toEqual(["access_denied"]);
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(timers.filter(Boolean)).toHaveLength(0);
    connection.dispose();
  });

  test.each(["app_access_denied", "SESSION_EXPIRED", "session_expired", "access_denied"])(
    "only lost app access or an ended session signals shell recovery: %s",
    (reason) => {
      const recovers = reason !== "access_denied";
      installBrowser();
      const events: Event[] = [];
      const errors: string[] = [];
      const listener = (event: Event) => events.push(event);
      window.addEventListener(APP_ACCESS_REVOKED_EVENT, listener);
      const connection = createLiveWebSocket({
        url: "/api/example/ws?view=recent",
        subscribe: () => ({ type: "subscribe" }),
        parse: () => null,
        onMessage: () => undefined,
        onFatal: (error) => errors.push(error.code),
      });
      try {
        connection.connect();
        const socket = FakeWebSocket.instances[0]!;
        socket.open();
        socket.close(1008, reason);
        expect(events).toEqual(recovers ? [expect.objectContaining({ detail: socket.url })] : []);
        expect(errors).toEqual([reason]);
        for (const event of resumeEvents) resume(event);
        expect(FakeWebSocket.instances).toHaveLength(1);
        expect(pendingTimers()).toBe(0);
        connection.dispose();
        socket.close(1008, "app_access_denied");
        expect(events).toHaveLength(recovers ? 1 : 0);
      } finally {
        connection.dispose();
        window.removeEventListener(APP_ACCESS_REVOKED_EVENT, listener);
      }
    },
  );

  test.each([1011, 1012, 1013])("reconnects with backoff after close code %i by default", (code) => {
    installBrowser();
    const errors: string[] = [];
    const statuses: string[] = [];
    const connection = createLiveWebSocket({
      url: "/api/example/ws",
      subscribe: () => ({ type: "subscribe" }),
      parse: () => null,
      onMessage: () => undefined,
      onStatus: (status) => statuses.push(status),
      onFatal: (error) => errors.push(error.code),
    });

    connection.connect();
    FakeWebSocket.instances[0]!.open();
    FakeWebSocket.instances[0]!.close(code, "temporarily_unavailable");
    expect(statuses.at(-1)).toBe("reconnecting");
    runNextTimer();

    expect(errors).toEqual([]);
    expect(FakeWebSocket.instances).toHaveLength(2);
    connection.dispose();
  });

  test("tells a ready handler which cursor the current connection resumed from", () => {
    installBrowser();
    const resumedFrom: Array<string | null> = [];
    const connection = createLiveWebSocket<{ type: "ready" | "event"; cursor: string }>({
      url: "/api/example/ws",
      subscribe: (cursor) => ({ type: "subscribe", payload: { fromCursor: cursor } }),
      parse: (raw) => JSON.parse(raw) as { type: "ready" | "event"; cursor: string },
      onMessage: (message, controls) => {
        if (message.type === "ready") resumedFrom.push(controls.subscribedCursor());
        else controls.markApplied(message.cursor);
      },
    });

    connection.connect();
    FakeWebSocket.instances[0]!.open();
    FakeWebSocket.instances[0]!.message({ type: "ready", cursor: "5-0" });
    FakeWebSocket.instances[0]!.message({ type: "event", cursor: "5-1" });
    // The subscribed cursor stays fixed for the connection while events advance the applied cursor.
    FakeWebSocket.instances[0]!.message({ type: "ready", cursor: "5-1" });
    document.setVisibility("hidden");
    document.setVisibility("visible");
    FakeWebSocket.instances[1]!.open();
    FakeWebSocket.instances[1]!.message({ type: "ready", cursor: "5-1" });

    expect(resumedFrom).toEqual([null, null, "5-1"]);
    connection.dispose();
  });

  test.each([...resumeEvents])("recovers a stalled reconnect on %s and resumes from the applied cursor", (event) => {
    installBrowser();
    const statuses: string[] = [];
    const connection = stallReconnect(statuses);
    const stalled = FakeWebSocket.instances[1]!;
    expect(stalled.readyState).toBe(FakeWebSocket.CONNECTING);

    now = 60_000;
    resume(event);

    expect(stalled.closes).toHaveLength(1);
    expect(FakeWebSocket.instances).toHaveLength(3);
    expect(pendingTimers()).toBe(1);
    FakeWebSocket.instances[2]!.open();
    expect(subscribeCursor(FakeWebSocket.instances[2]!)).toBe("7-3");
    expect(statuses).toEqual(["connecting", "open", "reconnecting", "open"]);
    expect(pendingTimers()).toBe(0);
    connection.dispose();
  });

  test.each([...resumeEvents])("skips the pending backoff on %s and starts the next backoff over", (event) => {
    installBrowser();
    const connection = createLiveWebSocket({
      url: "/api/example/ws",
      activity: "always",
      subscribe: () => ({ type: "subscribe" }),
      parse: () => null,
      onMessage: () => undefined,
      reconnect: { baseDelayMs: 10, maxDelayMs: 1_000, jitterMs: 0 },
    });
    connection.connect();
    for (let attempt = 0; attempt < 4; attempt += 1) {
      FakeWebSocket.instances.at(-1)!.close(1006);
      runNextTimer();
    }
    FakeWebSocket.instances.at(-1)!.close(1006);
    expect(timerDelays.at(-1)).toBe(160);
    if (event === "visible") document.setVisibility("hidden");

    resume(event);
    expect(FakeWebSocket.instances).toHaveLength(6);
    expect(pendingTimers()).toBe(1);
    FakeWebSocket.instances[5]!.open();
    FakeWebSocket.instances[5]!.close(1006);
    expect(timerDelays.at(-1)).toBe(10);
    connection.dispose();
  });

  test("ignores repeated resume events for open, fresh, and recovered connections", () => {
    installBrowser();
    const connection = stallReconnect();
    for (let round = 0; round < 3; round += 1) {
      resume("visible");
      resume("focus");
    }
    expect(FakeWebSocket.instances).toHaveLength(2);
    expect(pendingTimers()).toBe(1);

    now = 60_000;
    for (let round = 0; round < 3; round += 1) {
      resume("visible");
      resume("focus");
    }
    expect(FakeWebSocket.instances).toHaveLength(3);
    expect(pendingTimers()).toBe(1);

    FakeWebSocket.instances[2]!.open();
    now = 120_000;
    for (const event of resumeEvents) resume(event);
    expect(FakeWebSocket.instances).toHaveLength(3);
    expect(FakeWebSocket.instances[2]!.closes).toHaveLength(0);
    expect(pendingTimers()).toBe(0);
    connection.dispose();
  });

  test("replaces a fresh handshake once per network return", () => {
    installBrowser();
    const connection = stallReconnect();
    for (let round = 0; round < 3; round += 1) resume("online");

    expect(FakeWebSocket.instances).toHaveLength(5);
    expect(FakeWebSocket.instances.slice(1, 4).map((socket) => socket.closes.length)).toEqual([1, 1, 1]);
    expect(FakeWebSocket.instances[4]!.readyState).toBe(FakeWebSocket.CONNECTING);
    expect(pendingTimers()).toBe(1);
    connection.dispose();
  });

  test("closes a handshake that misses its deadline and retries", () => {
    installBrowser();
    const statuses: string[] = [];
    const connection = createLiveWebSocket({
      url: "/api/example/ws",
      subscribe: () => ({ type: "subscribe" }),
      parse: () => null,
      onMessage: () => undefined,
      onStatus: (status) => statuses.push(status),
    });
    connection.connect();
    expect(timerDelays).toEqual([10_000]);

    runNextTimer();
    expect(FakeWebSocket.instances[0]!.closes).toHaveLength(1);
    expect(statuses).toEqual(["connecting", "reconnecting"]);
    expect(pendingTimers()).toBe(1);

    runNextTimer();
    expect(FakeWebSocket.instances).toHaveLength(2);
    FakeWebSocket.instances[1]!.open();
    expect(pendingTimers()).toBe(0);
    expect(statuses).toEqual(["connecting", "reconnecting", "open"]);
    connection.dispose();
  });

  test("never reconnects after a terminal close", () => {
    installBrowser();
    const connection = createLiveWebSocket({
      url: "/api/example/ws",
      activity: "always",
      subscribe: () => ({ type: "subscribe" }),
      parse: () => null,
      onMessage: () => undefined,
    });
    connection.connect();
    FakeWebSocket.instances[0]!.open();
    FakeWebSocket.instances[0]!.close(1008, "login_required");
    now = 60_000;
    document.setVisibility("hidden");
    for (const event of resumeEvents) resume(event);
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(pendingTimers()).toBe(0);
  });

  test("lets a closing socket report its terminal close before any resume", () => {
    installBrowser();
    const errors: string[] = [];
    const connection = createLiveWebSocket({
      url: "/api/example/ws",
      activity: "always",
      subscribe: () => ({ type: "subscribe" }),
      parse: () => null,
      onMessage: () => undefined,
      onFatal: (error) => errors.push(error.code),
    });
    connection.connect();
    const socket = FakeWebSocket.instances[0]!;
    socket.open();
    socket.readyState = 2;
    now = 60_000;
    for (const event of resumeEvents) resume(event);
    expect(FakeWebSocket.instances).toHaveLength(1);

    socket.close(1008, "access_denied");
    expect(errors).toEqual(["access_denied"]);
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(pendingTimers()).toBe(0);
    connection.dispose();
  });

  test("never reconnects after disposal, even while a handshake is pending", () => {
    installBrowser();
    const statuses: string[] = [];
    const connection = stallReconnect(statuses);
    connection.dispose();
    expect(FakeWebSocket.instances[1]!.closes).toHaveLength(1);
    expect(pendingTimers()).toBe(0);

    now = 60_000;
    for (const event of resumeEvents) resume(event);
    connection.connect();
    expect(FakeWebSocket.instances).toHaveLength(2);
    expect(pendingTimers()).toBe(0);
    expect(statuses.at(-1)).toBe("closed");
  });
});
