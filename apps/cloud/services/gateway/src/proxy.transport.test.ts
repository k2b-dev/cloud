import { describe, expect, jest, spyOn, test } from "bun:test";
import { createServer } from "node:http";
import { createConnection } from "node:net";
import { REQUEST_IDLE_TIMEOUT_MAX_SECONDS, REQUEST_IDLE_TIMEOUT_SECONDS } from "@k2b/cloud/server/request-timeout.ts";
import * as services from "@k2b/cloud/services";
import { pausing, readAtPace } from "../../../../../scripts/fixtures/slow-reader";
import { createProxyStats, type ProxyAvailability, proxyRequest } from "./proxy";
import { buildRouteTable } from "./trie";

describe("upstream delivery", () => {
  // Closing an accepted request on command exercises Bun's retry path without
  // waiting for Bun.serve's native (coarse, not fake-clock driven) idle timer.
  test.each([
    ...["GET", "HEAD", "OPTIONS", "PUT", "DELETE", "TRACE", "POST", "PATCH"].map((method) => ({ method, body: undefined })),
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
      isLive: () => true,
      isUnknownApp: () => false,
      requestFailed: (_req, _appId, status) => new Response(null, { status }),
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

  test("a reader that pauses for longer than the idle limit gets the whole download", async () => {
    const content = new Uint8Array(24 * 1024 ** 2).fill(7);
    const app = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: REQUEST_IDLE_TIMEOUT_SECONDS,
      fetch(req, server) {
        server.timeout(req, REQUEST_IDLE_TIMEOUT_MAX_SECONDS);
        return new Response(new Blob([content]).stream(), {
          headers: { "Content-Disposition": "attachment", "Cache-Control": "no-transform" },
        });
      },
    });
    const table = buildRouteTable([{ prefix: "/", appId: "download", baseUrl: app.url.href }]);
    const telemetry = spyOn(services, "publishRequestTelemetry").mockImplementation(() => {});
    const gateway = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: REQUEST_IDLE_TIMEOUT_SECONDS,
      fetch: (req, server) => proxyRequest(req, table, createProxyStats(), () => {}, null, server.timeout.bind(server)),
    });
    try {
      // fixed wait: the idle timer of Bun is native and coarse, so the pause has to be longer than its ten seconds.
      const arrived = await readAtPace(gateway.url, {}, pausing(1024 ** 2, 20_000));
      expect({ size: arrived.byteLength, same: Bun.hash(arrived) === Bun.hash(content) }).toEqual({ size: content.byteLength, same: true });
    } finally {
      await gateway.stop(true);
      await app.stop(true);
      telemetry.mockRestore();
    }
  }, 40_000);

  test("an upload is not cut off while the app is busy with the first bytes for longer than the idle limit", async () => {
    const content = new Uint8Array(24 * 1024 ** 2).fill(7);
    const app = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: REQUEST_IDLE_TIMEOUT_SECONDS,
      async fetch(req, server) {
        server.timeout(req, REQUEST_IDLE_TIMEOUT_MAX_SECONDS);
        let size = 0;
        for await (const part of req.body ?? []) {
          // fixed wait: the idle timer of Bun is native and coarse, so the app has to be busy for longer than its ten seconds.
          if (size === 0) await Bun.sleep(20_000);
          size += part.byteLength;
        }
        return new Response(String(size));
      },
    });
    const table = buildRouteTable([{ prefix: "/", appId: "upload", baseUrl: app.url.href }]);
    const telemetry = spyOn(services, "publishRequestTelemetry").mockImplementation(() => {});
    const gateway = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: REQUEST_IDLE_TIMEOUT_SECONDS,
      fetch: (req, server) => proxyRequest(req, table, createProxyStats(), () => {}, null, server.timeout.bind(server)),
    });
    try {
      const response = await fetch(gateway.url, { method: "POST", body: content });
      expect({ status: response.status, size: await response.text() }).toEqual({ status: 200, size: String(content.byteLength) });
    } finally {
      await gateway.stop(true);
      await app.stop(true);
      telemetry.mockRestore();
    }
  }, 40_000);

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
  test("the JavaScript deadline returns a 504 through real gateway and upstream sockets", async () => {
    jest.useFakeTimers();
    const now = spyOn(Date, "now").mockReturnValue(0);
    const telemetry = spyOn(services, "publishRequestTelemetry").mockImplementation(() => {});
    const started = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<Response>();
    const upstream = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: 0,
      fetch: () => {
        started.resolve();
        return answer.promise;
      },
    });
    const table = buildRouteTable([{ prefix: "/app/files", appId: "files", baseUrl: upstream.url.href }]);
    const gateway = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (req, server) => proxyRequest(req, table, createProxyStats(), () => {}, null, server.timeout.bind(server)),
    });
    try {
      const pending = fetch(new URL("/app/files/report", gateway.url), { keepalive: false });
      await started.promise;
      jest.advanceTimersByTime(240_000);
      const response = await pending;
      expect(response.status).toBe(504);
      expect(response.headers.get("Content-Type")).toBe("application/problem+json");
      expect(response.headers.get("X-Cloud-Unavailable")).toBeNull();
      expect(response.headers.get("Retry-After")).toBeNull();
      expect(await response.json()).toMatchObject({ status: 504, code: "upstream_timeout", appId: "files" });
      expect(telemetry).toHaveBeenLastCalledWith(expect.objectContaining({ status: 504, errorKind: "upstream_timeout" }));
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      answer.resolve(new Response("cleanup"));
      await gateway.stop(true);
      await upstream.stop(true);
      now.mockRestore();
      jest.useRealTimers();
      telemetry.mockRestore();
    }
  });

  test.each([
    { path: "/code/report", appId: "core", prefix: "/code" },
    { path: "/app/files/report", appId: "files", prefix: "/app/files" },
  ])("$appId header deadline answers 504 without a real four-minute wait", async ({ path, appId, prefix }) => {
    jest.useFakeTimers();
    const now = spyOn(Date, "now").mockReturnValue(0);
    const telemetry = spyOn(services, "publishRequestTelemetry").mockImplementation(() => {});
    const started = Promise.withResolvers<void>();
    const response = Promise.withResolvers<Response>();
    let signal: AbortSignal | undefined;
    const upstream = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        (_url: RequestInfo | URL, init?: BunFetchRequestInit) => {
          signal = init?.signal ?? undefined;
          signal?.addEventListener("abort", () => response.reject(signal?.reason), { once: true });
          started.resolve();
          return response.promise;
        },
        { preconnect: fetch.preconnect },
      ),
    );
    let pending: Promise<Response> | undefined;
    try {
      pending = proxyRequest(
        new Request(`http://cloud.test${path}`),
        buildRouteTable([{ prefix, appId, baseUrl: "http://127.0.0.1:3100" }]),
        createProxyStats(),
        () => {},
        null,
        () => {},
      );
      await started.promise;
      jest.advanceTimersByTime(239_999);
      expect(signal?.aborted).toBe(false);
      jest.advanceTimersByTime(1);
      expect(signal?.aborted).toBe(true);
      const answer = await pending;
      expect(answer.status).toBe(504);
      expect(answer.headers.get("Content-Type")).toBe("application/problem+json");
      expect(answer.headers.get("X-Cloud-Unavailable")).toBeNull();
      expect(answer.headers.get("Retry-After")).toBeNull();
      expect(await answer.json()).toMatchObject({ status: 504, code: "upstream_timeout", appId });
      expect(telemetry).toHaveBeenCalledWith(expect.objectContaining({ status: 504, errorKind: "upstream_timeout" }));
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      response.resolve(new Response("cleanup"));
      await pending;
      now.mockRestore();
      jest.useRealTimers();
      upstream.mockRestore();
      telemetry.mockRestore();
    }
  });

  test.each(["files", "core"])("%s starts its header deadline after the upload, then clears it on answer", async (appId) => {
    jest.useFakeTimers();
    const now = spyOn(Date, "now").mockReturnValue(0);
    const telemetry = spyOn(services, "publishRequestTelemetry").mockImplementation(() => {});
    const started = Promise.withResolvers<void>();
    const uploaded = Promise.withResolvers<void>();
    const headers = Promise.withResolvers<Response>();
    const controller = Promise.withResolvers<ReadableStreamDefaultController<Uint8Array>>();
    const body = new ReadableStream<Uint8Array>({ start: (value) => controller.resolve(value) });
    let uploadClosed = false;
    let signal: AbortSignal | undefined;
    const upstream = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        async (_url: RequestInfo | URL, init?: BunFetchRequestInit) => {
          signal = init?.signal ?? undefined;
          signal?.addEventListener("abort", () => headers.reject(signal?.reason), { once: true });
          started.resolve();
          if (!(init?.body instanceof ReadableStream)) throw new Error("Missing upload");
          expect(await new Response(init.body).text()).toBe("upload");
          uploaded.resolve();
          return headers.promise;
        },
        { preconnect: fetch.preconnect },
      ),
    );
    const pending = proxyRequest(
      new Request(`http://cloud.test/${appId === "core" ? "code" : "app/files"}/upload`, { method: "POST", body }),
      buildRouteTable([{ prefix: "/", appId, baseUrl: "http://127.0.0.1:3100" }]),
      createProxyStats(),
      () => {},
      null,
      () => {},
    );
    try {
      await started.promise;
      expect(jest.getTimerCount()).toBe(appId === "core" ? 1 : 0);
      jest.advanceTimersByTime(appId === "core" ? 239_999 : 300_000);
      expect(signal?.aborted).toBe(false);
      const upload = await controller.promise;
      upload.enqueue(new TextEncoder().encode("upload"));
      upload.close();
      uploadClosed = true;
      await uploaded.promise;
      expect(jest.getTimerCount()).toBe(1);
      jest.advanceTimersByTime(239_999);
      expect(signal?.aborted).toBe(false);
      headers.resolve(new Response("ok"));
      expect((await pending).status).toBe(200);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      if (!uploadClosed) (await controller.promise).close();
      headers.resolve(new Response("cleanup"));
      await pending;
      now.mockRestore();
      jest.useRealTimers();
      upstream.mockRestore();
      telemetry.mockRestore();
    }
  });

  test.each(["client disconnect", "ECONNRESET", "stalled upload"])("%s clears all gateway phase timers", async (failure) => {
    jest.useFakeTimers();
    const now = spyOn(Date, "now").mockReturnValue(0);
    const telemetry = spyOn(services, "publishRequestTelemetry").mockImplementation(() => {});
    const started = Promise.withResolvers<void>();
    const response = Promise.withResolvers<Response>();
    const client = new AbortController();
    const uploadController = Promise.withResolvers<ReadableStreamDefaultController<Uint8Array>>();
    const body =
      failure === "stalled upload" ? new ReadableStream<Uint8Array>({ start: (value) => uploadController.resolve(value) }) : undefined;
    let signal: AbortSignal | undefined;
    const upstream = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        (_url: RequestInfo | URL, init?: BunFetchRequestInit) => {
          signal = init?.signal ?? undefined;
          signal?.addEventListener("abort", () => response.reject(signal?.reason), { once: true });
          started.resolve();
          return response.promise;
        },
        { preconnect: fetch.preconnect },
      ),
    );
    const pending = proxyRequest(
      new Request("http://cloud.test/code/report", { method: body ? "POST" : "GET", body, signal: client.signal }),
      buildRouteTable([{ prefix: "/code", appId: "core", baseUrl: "http://127.0.0.1:3100" }]),
      createProxyStats(),
      () => {},
      null,
      () => {},
    );
    try {
      await started.promise;
      if (failure === "stalled upload") {
        jest.advanceTimersByTime(239_999);
        expect(signal?.aborted).toBe(false);
        jest.advanceTimersByTime(1);
        expect(signal?.aborted).toBe(true);
      } else {
        expect(jest.getTimerCount()).toBe(1);
        if (failure === "client disconnect") client.abort();
        else response.reject(Object.assign(new TypeError("closed"), { code: "ECONNRESET" }));
      }
      expect((await pending).status).toBe(failure === "client disconnect" ? 499 : failure === "ECONNRESET" ? 503 : 504);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      response.resolve(new Response("cleanup"));
      await pending;
      if (body) (await uploadController.promise).close();
      now.mockRestore();
      jest.useRealTimers();
      upstream.mockRestore();
      telemetry.mockRestore();
    }
  });

  test.each([
    { origin: "peer", code: "ECONNRESET", status: 503, kind: "upstream_connection_closed", unavailable: false },
    { origin: "Bun socket timer", code: "TimeoutError", elapsed: 300_000, status: 504, kind: "upstream_timeout", unavailable: false },
    { origin: "kernel", code: "ETIMEDOUT", elapsed: 127_000, status: 503, kind: "upstream_unavailable", unavailable: true },
    { origin: "kernel", code: "ETIMEDOUT", elapsed: 240_000, status: 503, kind: "upstream_unavailable", unavailable: true },
    { origin: "local", code: "EADDRNOTAVAIL", status: 503, kind: "gateway_resource_exhausted", unavailable: false },
    { origin: "local", code: "EMFILE", status: 503, kind: "gateway_resource_exhausted", unavailable: false },
    { origin: "local", code: "ENFILE", status: 503, kind: "gateway_resource_exhausted", unavailable: false },
    { origin: "kernel", code: "ECONNREFUSED", status: 503, kind: "upstream_unavailable", unavailable: true },
    { origin: "DNS", code: "ENOTFOUND", status: 503, kind: "upstream_unavailable", unavailable: true },
  ])(
    "$origin $code after $elapsed ms produces $kind without inventing app health",
    async ({ code, elapsed = 0, status, kind, unavailable }) => {
      let clock = 0;
      const now = spyOn(performance, "now").mockImplementation(() => clock);
      const telemetry = spyOn(services, "publishRequestTelemetry").mockImplementation(() => {});
      const upstream = spyOn(globalThis, "fetch").mockImplementation(
        Object.assign(
          async () => {
            clock = elapsed;
            if (code === "TimeoutError") throw new DOMException("Socket idle timeout", "TimeoutError");
            throw Object.assign(new TypeError("redacted"), { code });
          },
          { preconnect: fetch.preconnect },
        ),
      );
      const availability: ProxyAvailability = {
        vanishedOwner: () => null,
        isLive: () => true,
        isUnknownApp: () => false,
        requestFailed: (_req, _appId, status) => new Response(null, { status }),
        answer: () => new Response("unavailable", { status: 503 }),
        upstreamFailed: () => {},
        upstreamAnswered: () => {},
      };
      const failed = spyOn(availability, "upstreamFailed");
      const answered = spyOn(availability, "upstreamAnswered");
      try {
        const response = await proxyRequest(
          new Request("http://cloud.test/"),
          buildRouteTable([{ prefix: "/", appId: `transport-${code}`, baseUrl: "http://127.0.0.1:3100" }]),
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
        now.mockRestore();
        upstream.mockRestore();
        telemetry.mockRestore();
      }
    },
  );
});

test.each([
  { error: Object.assign(new TypeError("closed"), { code: "ECONNRESET" }), code: "upstream_connection_closed", status: 503 },
  { error: new DOMException("Header deadline", "TimeoutError"), code: "upstream_timeout", status: 504 },
  { error: Object.assign(new TypeError("no ports"), { code: "EADDRNOTAVAIL" }), code: "gateway_resource_exhausted", status: 503 },
])("$code without availability preserves the response contract on both hosts", async ({ error, code, status }) => {
  const telemetry = spyOn(services, "publishRequestTelemetry").mockImplementation(() => {});
  const upstream = spyOn(globalThis, "fetch").mockRejectedValue(error);
  const table = buildRouteTable([{ prefix: "/", appId: "files", baseUrl: "http://127.0.0.1:3100" }]);
  try {
    for (const publicHost of [false, true])
      for (const format of ["json", "html"])
        for (const method of ["GET", "HEAD"]) {
          const html = format === "html";
          const response = await proxyRequest(
            new Request("http://cloud.test/report", { method, headers: { Accept: html ? "text/html" : "application/json" } }),
            table,
            createProxyStats(),
            () => {},
            null,
            () => {},
            publicHost
              ? { appId: "files", baseUrl: "http://127.0.0.1:3100", host: "site.test", authority: "site.test", scheme: "https" }
              : undefined,
          );
          expect(response.status).toBe(status);
          expect(response.headers.get("Content-Type")).toBe(html ? "text/html; charset=utf-8" : "application/problem+json");
          expect(response.headers.get("Cache-Control")).toBe("no-store");
          expect(response.headers.get("X-Cloud-Unavailable")).toBeNull();
          expect(response.headers.get("Retry-After")).toBeNull();
          expect(response.headers.get("X-Gateway-App")).toBeNull();
          const body = await response.text();
          if (method === "HEAD") expect(body).toBe("");
          else if (html) {
            expect(body).toContain("Cloud");
            expect(body).toContain(`<h1>${status === 504 ? "Request took too long" : "Request failed"}</h1>`);
            expect(body).not.toContain("<script");
            expect(response.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
            expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
          } else
            expect(JSON.parse(body)).toEqual({
              type: "about:blank",
              title: status === 504 ? "Gateway Timeout" : "Request failed",
              status,
              code,
              appId: "files",
            });
        }
  } finally {
    upstream.mockRestore();
    telemetry.mockRestore();
  }
});

test("bodyless requests ask Bun upstream to close first", async () => {
  const telemetry = spyOn(services, "publishRequestTelemetry").mockImplementation(() => {});
  const upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (req) => Response.json({ connection: req.headers.get("Connection") }),
  });
  try {
    const response = await proxyRequest(
      new Request("http://cloud.test/", { headers: { Connection: "keep-alive" } }),
      buildRouteTable([{ prefix: "/", appId: "close-first", baseUrl: upstream.url.href }]),
      createProxyStats(),
      () => {},
      null,
      () => {},
    );
    expect(await response.json()).toEqual({ connection: "close" });
  } finally {
    await upstream.stop(true);
    telemetry.mockRestore();
  }
});

test("Bun honours Connection: close by sending FIN while the client is still open", async () => {
  const upstream = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("ok") });
  const socket = createConnection({ host: "127.0.0.1", port: upstream.port!, allowHalfOpen: true });
  let text = "";
  const ended = new Promise<void>((resolve, reject) => {
    socket.on("data", (part) => {
      text += part.toString();
    });
    socket.once("end", resolve);
    socket.once("error", reject);
  });
  try {
    socket.write("GET / HTTP/1.1\r\nHost: upstream\r\nConnection: close\r\n\r\n");
    await ended;
    expect(text).toContain("200 OK");
    expect(text).toEndWith("ok");
    expect(socket.writableEnded).toBe(false);
  } finally {
    socket.destroy();
    await upstream.stop(true);
  }
});

test("bodyless upstream closes do not close the client-to-gateway connection", async () => {
  const telemetry = spyOn(services, "publishRequestTelemetry").mockImplementation(() => {});
  const peers = new Set<number>();
  const upstream = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("ok") });
  const table = buildRouteTable([{ prefix: "/", appId: "client-reuse", baseUrl: upstream.url.href }]);
  const gateway = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req, server) {
      peers.add(server.requestIP(req)!.port);
      return proxyRequest(req, table, createProxyStats(), () => {}, null, server.timeout.bind(server));
    },
  });
  try {
    for (let i = 0; i < 3; i++) {
      const response = await fetch(gateway.url);
      expect(response.headers.get("Connection")).not.toBe("close");
      expect(await response.text()).toBe("ok");
    }
    expect(peers.size).toBe(1);
  } finally {
    await gateway.stop(true);
    await upstream.stop(true);
    telemetry.mockRestore();
  }
});

test("a failed route evicted while in flight is counted when recreated", async () => {
  const telemetry = spyOn(services, "publishRequestTelemetry").mockImplementation(() => {});
  let clock = 1;
  const now = spyOn(Date, "now").mockImplementation(() => clock++);
  const pending = Promise.withResolvers<Response>();
  const upstream = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(async (url: RequestInfo | URL) => (new URL(String(url)).pathname === "/slow" ? pending.promise : new Response("ok")), {
      preconnect: fetch.preconnect,
    }),
  );
  const stats = createProxyStats();
  const table = buildRouteTable(
    Array.from({ length: 501 }, (_, i) => ({
      prefix: i === 0 ? "/slow" : `/route-${i}`,
      appId: "eviction",
      baseUrl: "http://127.0.0.1:3100",
    })),
  );
  const request = (path: string) =>
    proxyRequest(
      new Request(`http://cloud.test${path}`),
      table,
      stats,
      () => {},
      null,
      () => {},
    );
  try {
    const slow = request("/slow");
    for (let i = 1; i <= 500; i++) await (await request(`/route-${i}`)).text();
    expect(stats.byRoute.has("/slow")).toBe(false);
    pending.reject(Object.assign(new Error("closed"), { code: "ECONNRESET" }));
    await slow;
    expect(stats.byRoute.get("/slow")).toMatchObject({ count: 1, errors: 1 });
    expect(stats.byRoute.size).toBe(500);
  } finally {
    now.mockRestore();
    upstream.mockRestore();
    telemetry.mockRestore();
  }
});
