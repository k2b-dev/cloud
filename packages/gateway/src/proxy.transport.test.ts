import { describe, expect, jest, spyOn, test } from "bun:test";
import { createServer } from "node:http";
import * as services from "@k2b/cloud/services";
import { createProxyStats, type ProxyAvailability, proxyRequest } from "./proxy";
import { buildRouteTable } from "./trie";

describe("upstream delivery", () => {
  // Closing an accepted request on command exercises Bun's retry path without
  // waiting for Bun.serve's native (coarse, not fake-clock driven) idle timer.
  test.each([
    ...["GET", "HEAD", "OPTIONS", "PUT", "DELETE", "TRACE", "POST"].map((method) => ({ method, body: undefined })),
    { method: "PUT", body: "streamed body" },
    { method: "POST", body: "streamed body" },
  ])("$method (body: $body) is delivered once when a warm upstream closes before headers", async ({ method, body }) => {
    let runs = 0;
    const upstream = createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        if (req.url === "/warm") res.end("warm");
        else {
          runs++;
          req.socket.destroy();
        }
      });
    });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    const address = upstream.address();
    if (!address || typeof address === "string") throw new Error("Missing upstream port");
    const table = buildRouteTable([{ prefix: "/", appId: `delivery-${method}`, baseUrl: `http://127.0.0.1:${address.port}` }]);
    const telemetry = spyOn(services, "publishRequestTelemetry").mockImplementation(() => {});
    const availability: ProxyAvailability = {
      vanishedOwner: () => null,
      answer: () => new Response("unavailable", { status: 503 }),
      upstreamFailed: () => {},
      upstreamAnswered: () => {},
    };
    const failed = spyOn(availability, "upstreamFailed");
    const stats = createProxyStats();
    const gateway = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (req, server) => proxyRequest(req, table, stats, () => {}, null, server.timeout.bind(server), undefined, availability),
    });
    try {
      // Seed Bun's shared pool directly as well: the fixed proxy's bodyless
      // requests must bypass even a socket pooled by another caller.
      await (await fetch(new URL("/warm", gateway.url), { method: "POST", body: "warm", keepalive: false })).text();
      await (await fetch(`http://127.0.0.1:${address.port}/warm`)).text();
      const response = await fetch(new URL("/close", gateway.url), { method, body, keepalive: false });
      await response.text();
      expect(runs).toBe(1);
      expect(response.status).toBe(503);
      expect(failed).not.toHaveBeenCalled();
      expect(telemetry).toHaveBeenLastCalledWith(expect.objectContaining({ method, status: 503, errorKind: "upstream_connection_closed" }));
      expect(stats.totalRequests).toBe(2);
      expect(stats.byRoute.get("/")).toMatchObject({ count: 2, errors: 1 });
      expect(stats.byApp.get(`delivery-${method}`)?.errors).toBe(1);
    } finally {
      await gateway.stop(true);
      upstream.closeAllConnections();
      await new Promise<void>((resolve) => upstream.close(() => resolve()));
      telemetry.mockRestore();
    }
  });

  test("streamed request bodies keep upstream connections reusable", async () => {
    const peers = new Set<number>();
    const upstream = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req, server) {
        peers.add(server.requestIP(req)!.port);
        return new Response(await req.text());
      },
    });
    const table = buildRouteTable([{ prefix: "/", appId: "body-reuse", baseUrl: upstream.url.href }]);
    const telemetry = spyOn(services, "publishRequestTelemetry").mockImplementation(() => {});
    try {
      for (let i = 0; i < 3; i++) {
        const response = await proxyRequest(
          new Request("http://cloud.test/", { method: "PUT", body: "request body" }),
          table,
          createProxyStats(),
          () => {},
          null,
          () => {},
        );
        expect(await response.text()).toBe("request body");
      }
      expect(peers.size).toBe(1);
    } finally {
      await upstream.stop(true);
      telemetry.mockRestore();
    }
  });

  test("closing a response after its first chunk fails the stream without replay", async () => {
    let runs = 0;
    let closeUpstream = () => {};
    const upstream = createServer((req, res) => {
      if (req.url === "/warm") return res.end("warm");
      runs++;
      res.setHeader("Content-Length", "100");
      res.write("first");
      closeUpstream = () => res.destroy();
    });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    const address = upstream.address();
    if (!address || typeof address === "string") throw new Error("Missing upstream port");
    const table = buildRouteTable([{ prefix: "/", appId: "partial-stream", baseUrl: `http://127.0.0.1:${address.port}` }]);
    const telemetry = spyOn(services, "publishRequestTelemetry").mockImplementation(() => {});
    const gateway = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (req, server) => proxyRequest(req, table, createProxyStats(), () => {}, null, server.timeout.bind(server)),
    });
    try {
      await (await fetch(`http://127.0.0.1:${address.port}/warm`)).text();
      const response = await fetch(gateway.url, { keepalive: false });
      expect(response.status).toBe(200);
      const reader = response.body!.getReader();
      expect(new TextDecoder().decode((await reader.read()).value)).toBe("first");
      closeUpstream();
      await expect(reader.read()).rejects.toThrow();
      expect(runs).toBe(1);
      // Headers already went to the client: a later body failure cannot
      // replace this status or the existing header-time telemetry event.
      expect(telemetry).toHaveBeenLastCalledWith(expect.objectContaining({ status: 200, errorKind: null }));
    } finally {
      await gateway.stop(true);
      upstream.closeAllConnections();
      await new Promise<void>((resolve) => upstream.close(() => resolve()));
      telemetry.mockRestore();
    }
  });
});

describe("transport failure classification", () => {
  test("Code's header deadline answers 504 without a real four-minute wait", async () => {
    jest.useFakeTimers();
    // Do not leave a future timestamp in the proxy's process-wide log throttle
    // when the fake clock advances and real time is restored after this test.
    const now = spyOn(Date, "now").mockReturnValue(0);
    const telemetry = spyOn(services, "publishRequestTelemetry").mockImplementation(() => {});
    const started = Promise.withResolvers<void>();
    const upstream = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        (_url: RequestInfo | URL, init?: BunFetchRequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
            started.resolve();
          }),
        { preconnect: fetch.preconnect },
      ),
    );
    try {
      const pending = proxyRequest(
        new Request("http://cloud.test/code/report"),
        buildRouteTable([{ prefix: "/code", appId: "core", baseUrl: "http://upstream" }]),
        createProxyStats(),
        () => {},
        null,
        () => {},
      );
      await started.promise;
      jest.advanceTimersByTime(240_000);
      expect((await pending).status).toBe(504);
      expect(telemetry).toHaveBeenCalledWith(expect.objectContaining({ status: 504, errorKind: "upstream_timeout" }));
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      now.mockRestore();
      jest.useRealTimers();
      upstream.mockRestore();
      telemetry.mockRestore();
    }
  });

  test.each([
    { code: "ECONNRESET", status: 503, kind: "upstream_connection_closed", unavailable: false },
    { code: "ETIMEDOUT", status: 504, kind: "upstream_timeout", unavailable: false },
    { code: "ECONNREFUSED", status: 503, kind: "upstream_unavailable", unavailable: true },
    { code: "ENOTFOUND", status: 503, kind: "upstream_unavailable", unavailable: true },
  ])("$code produces $kind without inventing app health", async ({ code, status, kind, unavailable }) => {
    const telemetry = spyOn(services, "publishRequestTelemetry").mockImplementation(() => {});
    const upstream = spyOn(globalThis, "fetch").mockRejectedValue(Object.assign(new TypeError("redacted"), { code }));
    const availability: ProxyAvailability = {
      vanishedOwner: () => null,
      answer: () => new Response("unavailable", { status: 503 }),
      upstreamFailed: () => {},
      upstreamAnswered: () => {},
    };
    const failed = spyOn(availability, "upstreamFailed");
    const answered = spyOn(availability, "upstreamAnswered");
    try {
      const response = await proxyRequest(
        new Request("http://cloud.test/"),
        buildRouteTable([{ prefix: "/", appId: `transport-${code}`, baseUrl: "http://upstream" }]),
        createProxyStats(),
        () => {},
        null,
        () => {},
        undefined,
        availability,
      );
      expect(response.status).toBe(status);
      expect(failed).toHaveBeenCalledTimes(unavailable ? 1 : 0);
      expect(answered).not.toHaveBeenCalled();
      expect(telemetry).toHaveBeenCalledWith(expect.objectContaining({ status, errorKind: kind }));
    } finally {
      upstream.mockRestore();
      telemetry.mockRestore();
    }
  });
});
