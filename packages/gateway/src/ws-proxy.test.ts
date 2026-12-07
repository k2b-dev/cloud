import { afterEach, describe, expect, test } from "bun:test";
import { buildRouteTable } from "@k2b/cloud/contracts/app-routes";
import { closeProxiedSockets, tryUpgradeWebSocket, websocketHandlers } from "./ws-proxy";

class FakeUpstream extends EventTarget {
  static instances: FakeUpstream[] = [];

  readonly sent: unknown[] = [];
  readonly closes: Array<{ code: number; reason: string }> = [];
  bufferedAmount = 0;
  rejectCloseArguments = false;
  rejectClose = false;

  constructor(
    readonly url: string,
    readonly options?: unknown,
  ) {
    super();
    FakeUpstream.instances.push(this);
  }

  send(data: unknown) {
    this.sent.push(data);
  }

  close(code = 1000, reason = "") {
    if (this.rejectClose) throw new Error("close rejected");
    if (this.rejectCloseArguments && arguments.length) throw new Error("close arguments rejected");
    this.closes.push({ code, reason });
  }

  open() {
    this.dispatchEvent(new Event("open"));
  }

  message(data: string) {
    this.dispatchEvent(new MessageEvent("message", { data }));
  }
}

type GatewaySocket = Parameters<typeof websocketHandlers.open>[0];

const originalWebSocket = globalThis.WebSocket;

const setup = (upgrade = true) => {
  FakeUpstream.instances = [];
  (globalThis as { WebSocket: unknown }).WebSocket = FakeUpstream;
  let data: GatewaySocket["data"] | null = null;
  const response = tryUpgradeWebSocket(
    new Request("http://cloud.test/api/mail/ws", {
      headers: { Upgrade: "websocket", Cookie: "session_token=test", Origin: "http://cloud.test", "X-Forwarded-For": "203.0.113.9" },
    }),
    {
      upgrade: (_request, options) => {
        data = options?.data ?? null;
        return upgrade;
      },
    },
    buildRouteTable([{ prefix: "/api/mail", appId: "mail", baseUrl: "http://mail.test" }]),
    () => undefined,
    { address: "198.51.100.7", forwardedFor: "198.51.100.7" },
  );
  return { response, data: () => data };
};

const clientFor = (data: GatewaySocket["data"], sendStatus = 1, bufferedAmount = 0) => {
  const closes: Array<{ code: number; reason: string }> = [];
  const client = {
    data,
    send: () => sendStatus,
    getBufferedAmount: () => bufferedAmount,
    close: (code = 1000, reason = "") => closes.push({ code, reason }),
  } as unknown as GatewaySocket;
  websocketHandlers.open(client);
  return { client, closes };
};

afterEach(() => {
  (globalThis as { WebSocket: unknown }).WebSocket = originalWebSocket;
  FakeUpstream.instances = [];
});

describe("gateway WebSocket proxy", () => {
  test.each(["ConnectionRefused", "ENOTFOUND", "ECONNRESET", "http://upstream/?secret=query-secret", "x".repeat(41), 42])(
    "logs only safe transport code %s from a WebSocket constructor failure",
    (code) => {
      const token = "abcdefghijklmnopqrstuvwxyzABCDEF";
      Reflect.set(
        globalThis,
        "WebSocket",
        class {
          constructor(url: string) {
            throw Object.assign(new TypeError(`Cannot connect to ${url}`), { code, path: url });
          }
        },
      );
      const entries: Array<{ message: string; metadata?: Record<string, unknown> }> = [];
      const response = tryUpgradeWebSocket(
        new Request(`http://cloud.test/share/demo/${token}?secret=query-secret`),
        { upgrade: () => true },
        buildRouteTable([{ prefix: "/share/demo", appId: "demo", baseUrl: "http://upstream" }]),
        (message, metadata) => entries.push({ message, metadata }),
      );
      expect(response?.status).toBe(502);
      expect(entries).toHaveLength(1);
      const expected = { appId: "demo", path: "/share/demo/:token", error: "TypeError" };
      expect(entries[0]?.metadata).toEqual(
        typeof code === "string" && /^[A-Za-z0-9_]{1,40}$/.test(code) ? { ...expected, code } : expected,
      );
      expect(JSON.stringify(entries)).not.toContain("http://");
      expect(JSON.stringify(entries)).not.toContain(token);
      expect(JSON.stringify(entries)).not.toContain("query-secret");
    },
  );

  test("a client path never moves the socket or its credentials to another host", () => {
    (globalThis as { WebSocket: unknown }).WebSocket = FakeUpstream;
    const table = buildRouteTable([{ prefix: "/", appId: "core", baseUrl: "http://core.test:3000" }]);
    const cases: [sent: string, forwarded: string][] = [
      ["//evil.example/ws?a=1", "ws://core.test:3000/evil.example/ws?a=1"],
      ["///evil.example/ws", "ws://core.test:3000/evil.example/ws"],
      ["/\\evil.example/ws", "ws://core.test:3000/evil.example/ws"],
      ["/.//evil.example/ws", "ws://core.test:3000/evil.example/ws"],
      ["/%2F%2Fevil.example/ws", "ws://core.test:3000/%2F%2Fevil.example/ws"],
      ["/%5Cevil.example/ws", "ws://core.test:3000/%5Cevil.example/ws"],
      ["/api/notebooks//ws?doc=a%2Fb", "ws://core.test:3000/api/notebooks//ws?doc=a%2Fb"],
    ];
    for (const [sent] of cases) {
      tryUpgradeWebSocket(
        new Request(`http://cloud.test${sent}`, { headers: { Upgrade: "websocket", Cookie: "session_token=secret" } }),
        { upgrade: () => true },
        table,
        () => undefined,
      );
    }
    expect(FakeUpstream.instances.map((upstream) => upstream.url)).toEqual(cases.map(([, forwarded]) => forwarded));
  });

  test("forwards the resolved client address instead of the client's own headers", () => {
    FakeUpstream.instances = [];
    (globalThis as { WebSocket: unknown }).WebSocket = FakeUpstream;
    const table = buildRouteTable([{ prefix: "/api/mail", appId: "mail", baseUrl: "http://mail.test" }]);
    const upgrade = (client: Parameters<typeof tryUpgradeWebSocket>[4]) =>
      tryUpgradeWebSocket(
        new Request("http://cloud.test/api/mail/ws", {
          headers: { Upgrade: "websocket", "X-Forwarded-For": "198.51.100.7", "X-Real-IP": "198.51.100.7" },
        }),
        { upgrade: () => true },
        table,
        () => undefined,
        client,
      );
    upgrade({ address: "203.0.113.10", forwardedFor: "203.0.113.10, 172.18.0.2" });
    upgrade(null);
    const headers = FakeUpstream.instances.map((upstream) => (upstream.options as { headers: Record<string, string> }).headers);
    expect(headers[0]).toMatchObject({ "X-Forwarded-For": "203.0.113.10, 172.18.0.2", "X-Real-IP": "203.0.113.10" });
    expect(headers[1]).not.toHaveProperty("X-Forwarded-For");
    expect(headers[1]).not.toHaveProperty("X-Real-IP");
  });

  test("forwards the credentials, the browser's origin, and the resolved client address to the application", () => {
    setup();
    expect(FakeUpstream.instances[0]!.options).toEqual({
      headers: {
        Cookie: "session_token=test",
        Origin: "http://cloud.test",
        "X-Forwarded-Host": "cloud.test",
        "X-Forwarded-Proto": "http",
        "X-Forwarded-For": "198.51.100.7",
        "X-Real-IP": "198.51.100.7",
      },
    });
  });

  test.each([
    [1005, 1000],
    [1006, 1012],
    [1015, 1012],
  ])("maps reserved close code %s to %s and ignores repeated callbacks", (code, expected) => {
    const connection = setup();
    const data = connection.data();
    if (!data) throw new Error("Gateway upgrade data missing");
    const { client, closes } = clientFor(data);
    websocketHandlers.message(client, "queued");
    websocketHandlers.close(client, code, "disconnected");
    websocketHandlers.close(client, code, "duplicate");
    expect(data.state.pending).toEqual([]);
    expect(data.state.pendingBytes).toBe(0);
    expect(FakeUpstream.instances[0]!.closes).toEqual([{ code: expected, reason: "disconnected" }]);
    expect(closes).toEqual([{ code: expected, reason: "disconnected" }]);
  });

  test("still closes both sides if upstream close arguments are rejected", () => {
    const connection = setup();
    const data = connection.data();
    if (!data) throw new Error("Gateway upgrade data missing");
    const { client, closes } = clientFor(data);
    FakeUpstream.instances[0]!.rejectCloseArguments = true;
    websocketHandlers.close(client, 1006, "disconnected");
    expect(FakeUpstream.instances[0]!.closes).toEqual([{ code: 1000, reason: "" }]);
    expect(closes).toEqual([{ code: 1012, reason: "disconnected" }]);
  });

  test("still closes the client if both upstream close attempts throw", () => {
    const connection = setup();
    const data = connection.data();
    if (!data) throw new Error("Gateway upgrade data missing");
    const { client, closes } = clientFor(data);
    FakeUpstream.instances[0]!.rejectClose = true;
    expect(() => websocketHandlers.close(client, 1006, "disconnected")).not.toThrow();
    expect(closes).toEqual([{ code: 1012, reason: "disconnected" }]);
  });

  test("bounds frames queued before the upstream opens", () => {
    const connection = setup();
    expect(connection.response).toBeUndefined();
    const data = connection.data();
    if (!data) throw new Error("Gateway upgrade data missing");
    const { client, closes } = clientFor(data);

    for (let index = 0; index < 33; index++) websocketHandlers.message(client, "x");

    expect(closes).toEqual([{ code: 1013, reason: "proxy pending queue full" }]);
    expect(FakeUpstream.instances[0]!.closes).toEqual([{ code: 1013, reason: "proxy pending queue full" }]);
  });

  test("bounds bytes queued before the upstream opens", () => {
    const connection = setup();
    const data = connection.data();
    if (!data) throw new Error("Gateway upgrade data missing");
    const { client, closes } = clientFor(data);

    websocketHandlers.message(client, Buffer.alloc(1024 * 1024 + 1));

    expect(closes).toEqual([{ code: 1013, reason: "proxy pending queue full" }]);
    expect(FakeUpstream.instances[0]!.closes).toEqual([{ code: 1013, reason: "proxy pending queue full" }]);
  });

  test("flushes queued frames in order when the upstream opens", () => {
    const connection = setup();
    const data = connection.data();
    if (!data) throw new Error("Gateway upgrade data missing");
    const { client, closes } = clientFor(data);

    websocketHandlers.message(client, "first");
    websocketHandlers.message(client, "second");
    FakeUpstream.instances[0]!.open();

    expect(FakeUpstream.instances[0]!.sent).toEqual(["first", "second"]);
    expect(closes).toEqual([]);
  });

  test("keeps an open proxy when Bun reports zero for a delivered frame", () => {
    const connection = setup();
    const data = connection.data();
    if (!data) throw new Error("Gateway upgrade data missing");
    const { closes } = clientFor(data, 0);
    FakeUpstream.instances[0]!.open();
    FakeUpstream.instances[0]!.message("mail event");

    expect(closes).toEqual([]);
    expect(FakeUpstream.instances[0]!.closes).toEqual([]);
  });

  test("closes both sides when the browser buffer exceeds its bound", () => {
    const connection = setup();
    const data = connection.data();
    if (!data) throw new Error("Gateway upgrade data missing");
    const { closes } = clientFor(data, -1, 4 * 1024 * 1024 + 1);
    FakeUpstream.instances[0]!.open();
    FakeUpstream.instances[0]!.message("mail event");

    expect(closes).toEqual([{ code: 1013, reason: "proxy backpressure" }]);
    expect(FakeUpstream.instances[0]!.closes).toEqual([{ code: 1013, reason: "proxy backpressure" }]);
  });

  test("closes the upstream when the browser upgrade fails", () => {
    const connection = setup(false);

    expect(connection.response?.status).toBe(500);
    expect(FakeUpstream.instances[0]!.closes).toEqual([{ code: 1011, reason: "upgrade failed" }]);
  });
});

test("maintenance closes every open proxied socket once with 1012, and closed sockets are forgotten", () => {
  // Earlier tests in this file may leave sockets open in the shared module set.
  closeProxiedSockets(1000, "reset");
  const first = setup();
  const second = setup();
  const a = clientFor(first.data()!);
  const b = clientFor(second.data()!);
  expect(closeProxiedSockets(1012, "maintenance")).toBe(2);
  expect(a.closes).toEqual([{ code: 1012, reason: "maintenance" }]);
  expect(b.closes).toEqual([{ code: 1012, reason: "maintenance" }]);
  expect(closeProxiedSockets(1012, "maintenance")).toBe(0);
});
