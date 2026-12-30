import { describe, expect, spyOn, test } from "bun:test";
import { brotliCompressSync, brotliDecompressSync, constants, gunzipSync } from "node:zlib";
import { middleware } from "@k2b/cloud/server";
import { REQUEST_IDLE_TIMEOUT_MAX_SECONDS, REQUEST_IDLE_TIMEOUT_SECONDS, setRequestTimeout } from "@k2b/cloud/server/request-timeout.ts";
import * as services from "@k2b/cloud/services";
import { Hono } from "hono";
import { boundTemplateCardinality, resetTemplateCardinality } from "./path-template";
import { createProxyStats, proxyRequest } from "./proxy";
import { buildRouteTable } from "./trie";

describe("upstream response wait", () => {
  test("a slow app can answer through a real gateway", async () => {
    const app = new Hono().post("/slow", async (c) => {
      await c.req.text();
      setRequestTimeout(c, 30);
      try {
        await Bun.sleep(13_000);
        return c.text("slow app answer");
      } finally {
        setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_SECONDS);
      }
    });
    const upstream = Bun.serve({ port: 0, fetch: app.fetch });
    const telemetry = spyOn(services, "publishRequestTelemetry").mockImplementation(() => {});
    const table = buildRouteTable([{ prefix: "/", appId: "slow", baseUrl: upstream.url.href }]);
    let gateway: ReturnType<typeof Bun.serve> | undefined;
    try {
      gateway = Bun.serve({
        port: 0,
        idleTimeout: REQUEST_IDLE_TIMEOUT_SECONDS,
        fetch: (req, server) => proxyRequest(req, table, createProxyStats(), () => {}, null, server.timeout.bind(server)),
      });
      const response = await fetch(new URL("/slow", gateway.url), {
        method: "POST",
        body: "request body",
        signal: AbortSignal.timeout(25_000),
      });
      expect(response.status).toBe(200);
      expect(await response.text()).toBe("slow app answer");
    } finally {
      await gateway?.stop(true);
      await upstream.stop(true);
      telemetry.mockRestore();
    }
  }, 30_000);

  test.each(["success", "failure", "timeout", "disconnect"])("GET raises before fetch and restores after %s", async (outcome) => {
    const telemetry = spyOn(services, "publishRequestTelemetry").mockImplementation(() => {});
    const controller = new AbortController();
    const req = new Request("http://cloud.test/slow", { signal: controller.signal });
    const calls: (number | string)[] = [];
    const logs: string[] = [];
    const stats = createProxyStats();
    const upstream = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        async (_url: RequestInfo | URL, init?: BunFetchRequestInit) => {
          expect(calls).toEqual([255]);
          expect(calls[0]).toBeGreaterThanOrEqual(REQUEST_IDLE_TIMEOUT_MAX_SECONDS + 10);
          calls.push("fetch");
          expect(init?.timeout).toBe(240_000);
          expect(init?.signal).toBeInstanceOf(AbortSignal);
          expect(init?.signal?.aborted).toBe(false);
          if (outcome === "disconnect") {
            controller.abort();
            expect(init?.signal?.aborted).toBe(true);
          }
          if (outcome === "timeout") throw new DOMException("Upstream timed out", "TimeoutError");
          if (outcome !== "success") throw new Error("upstream failed");
          return new Response("ok");
        },
        { preconnect: fetch.preconnect },
      ),
    );
    try {
      const response = await proxyRequest(
        req,
        buildRouteTable([{ prefix: "/", appId: `timeout-${outcome}`, baseUrl: "http://127.0.0.1:3100" }]),
        stats,
        (message) => logs.push(message),
        null,
        (request, seconds) => {
          expect(request).toBe(req);
          calls.push(seconds);
        },
      );
      expect(response.status).toBe(outcome === "success" ? 200 : outcome === "disconnect" ? 499 : outcome === "timeout" ? 504 : 502);
      expect(calls).toEqual([255, "fetch", 10]);
      if (outcome === "timeout") {
        expect(req.signal.aborted).toBe(false);
        expect(logs).toEqual(["Upstream timed out"]);
        expect(stats.byApp.get("timeout-timeout")?.errors).toBe(1);
        expect(telemetry).toHaveBeenCalledWith(expect.objectContaining({ status: 504, errorKind: "upstream_timeout" }));
      }
      expect(upstream).toHaveBeenCalledTimes(1);
      expect(upstream.mock.calls[0]?.[1]).toMatchObject({ timeout: 240_000 });
    } finally {
      upstream.mockRestore();
      telemetry.mockRestore();
    }
  });

  test.each([
    { disposition: "attachment; filename=a.bin", waits: [255, 10, 240], connection: "close" },
    { disposition: "inline", waits: [255, 10], connection: null },
    { disposition: undefined, waits: [255, 10], connection: null },
  ])("an answer with disposition $disposition leaves the client the limits $waits", async ({ disposition, waits, connection }) => {
    const telemetry = spyOn(services, "publishRequestTelemetry").mockImplementation(() => {});
    const calls: number[] = [];
    const upstream = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        async (_url: RequestInfo | URL, _init?: BunFetchRequestInit) =>
          new Response("content", { headers: new Headers(disposition ? { "Content-Disposition": disposition } : undefined) }),
        { preconnect: fetch.preconnect },
      ),
    );
    try {
      const response = await proxyRequest(
        new Request("http://cloud.test/file"),
        buildRouteTable([{ prefix: "/", appId: "download", baseUrl: "http://127.0.0.1:3100" }]),
        createProxyStats(),
        () => {},
        null,
        (_request, seconds) => void calls.push(seconds),
      );
      expect(await response.text()).toBe("content");
      expect(calls).toEqual([...waits]);
      expect(response.headers.get("Connection")).toBe(connection);
    } finally {
      upstream.mockRestore();
      telemetry.mockRestore();
    }
  });

  test("POST has the normal limit only while the client is expected to send", async () => {
    const telemetry = spyOn(services, "publishRequestTelemetry").mockImplementation(() => {});
    const started = Promise.withResolvers<void>();
    const askedAgain = Promise.withResolvers<void>();
    const bodyController = Promise.withResolvers<ReadableStreamDefaultController<Uint8Array>>();
    const events: (string | number)[] = [];
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("request body"));
        bodyController.resolve(controller);
      },
    });
    const upstream = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        async (_url: RequestInfo | URL, init?: BunFetchRequestInit) => {
          expect(events).toEqual([]);
          expect(init?.timeout).toBe(240_000);
          if (!(init?.body instanceof ReadableStream)) throw new Error("Missing forwarded body");
          events.push("fetch");
          const reader = init.body.getReader();
          expect(new TextDecoder().decode((await reader.read()).value)).toBe("request body");
          events.push("app is busy");
          started.resolve();
          expect((await reader.read()).done).toBe(true);
          events.push("upstream headers");
          return new Response("ok");
        },
        { preconnect: fetch.preconnect },
      ),
    );
    try {
      const response = proxyRequest(
        new Request("http://cloud.test/slow", { method: "POST", body }),
        buildRouteTable([{ prefix: "/", appId: "timeout-body", baseUrl: "http://127.0.0.1:3100" }]),
        createProxyStats(),
        () => {},
        null,
        (_req, seconds) => {
          events.push(seconds);
          if (events.length === 5) askedAgain.resolve();
        },
      );
      await started.promise;
      expect(events.slice(0, 4)).toEqual(["fetch", 10, 255, "app is busy"]);
      // The app asks for more, so it is the turn of the client again.
      await askedAgain.promise;
      events.push("body end");
      (await bodyController.promise).close();
      expect((await response).status).toBe(200);
      expect(events.slice(4)).toEqual([10, "body end", 255, "upstream headers", 10]);
    } finally {
      upstream.mockRestore();
      telemetry.mockRestore();
    }
  });

  test("a body ending after response headers cannot raise the timeout again", async () => {
    const telemetry = spyOn(services, "publishRequestTelemetry").mockImplementation(() => {});
    const bodyController = Promise.withResolvers<ReadableStreamDefaultController<Uint8Array>>();
    const forwarded = Promise.withResolvers<ReadableStream>();
    const events: (string | number)[] = [];
    const body = new ReadableStream<Uint8Array>({ start: (controller) => bodyController.resolve(controller) });
    const upstream = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        async (_url: RequestInfo | URL, init?: BunFetchRequestInit) => {
          expect(init?.timeout).toBe(240_000);
          if (!(init?.body instanceof ReadableStream)) throw new Error("Missing forwarded body");
          forwarded.resolve(init.body);
          events.push("upstream headers");
          return new Response("early answer");
        },
        { preconnect: fetch.preconnect },
      ),
    );
    try {
      const response = await proxyRequest(
        new Request("http://cloud.test/slow", { method: "POST", body }),
        buildRouteTable([{ prefix: "/", appId: "timeout-late-body", baseUrl: "http://127.0.0.1:3100" }]),
        createProxyStats(),
        () => {},
        null,
        (_req, seconds) => events.push(seconds),
      );
      expect(response.status).toBe(200);
      expect(events).toEqual(["upstream headers", 10]);
      events.push("body end");
      (await bodyController.promise).close();
      expect(await new Response(await forwarded.promise).text()).toBe("");
      expect(events).toEqual(["upstream headers", 10, "body end"]);
    } finally {
      upstream.mockRestore();
      telemetry.mockRestore();
    }
  });
});

describe("public share telemetry", () => {
  const token = "abcdefghijklmnopqrstuvwxyzABCDEF";

  test("redacts unmatched share requests", async () => {
    const telemetry = spyOn(services, "publishRequestTelemetry").mockImplementation(() => {});
    try {
      const response = await proxyRequest(
        new Request(`http://cloud.test//share/demo/${token}/?secret=query-secret`),
        buildRouteTable([]),
        createProxyStats(),
        () => {},
        null,
        () => {},
      );
      expect(response.status).toBe(502);
      expect(telemetry).toHaveBeenCalledWith(expect.objectContaining({ pathTemplate: "/share/demo/:token", errorKind: "unmatched_route" }));
      expect(JSON.stringify(telemetry.mock.calls)).not.toContain(token);
      expect(JSON.stringify(telemetry.mock.calls)).not.toContain("query-secret");
    } finally {
      telemetry.mockRestore();
    }
  });

  test("uses the same redacted template in upstream failure logs and telemetry", async () => {
    const telemetry = spyOn(services, "publishRequestTelemetry").mockImplementation(() => {});
    const upstream = spyOn(globalThis, "fetch").mockRejectedValue(
      new Error(`Cannot connect to http://127.0.0.1:3100/share/demo/${token}?secret=query-secret`),
    );
    const entries: Array<{ message: string; metadata?: Record<string, unknown> }> = [];
    try {
      const response = await proxyRequest(
        new Request(`http://cloud.test/share/demo/${token}`),
        buildRouteTable([{ prefix: "/share/demo", appId: "share-failure", baseUrl: "http://127.0.0.1:3100" }]),
        createProxyStats(),
        (message, metadata) => entries.push({ message, metadata }),
        null,
        () => {},
      );
      expect(response.status).toBe(502);
      expect(entries).toHaveLength(1);
      expect(entries[0]?.message).toBe("Upstream unavailable");
      expect(entries[0]?.metadata?.path).toBe("/share/demo/:token");
      expect(telemetry).toHaveBeenCalledWith(
        expect.objectContaining({ pathTemplate: entries[0]?.metadata?.path, status: 502, errorKind: "upstream_unavailable" }),
      );
      expect(JSON.stringify(entries)).not.toContain(token);
      expect(JSON.stringify(entries)).not.toContain("query-secret");
      expect(await response.text()).not.toContain(token);
    } finally {
      upstream.mockRestore();
      telemetry.mockRestore();
    }
  });

  test("redacts an answered request without a route-template header", async () => {
    const telemetry = spyOn(services, "publishRequestTelemetry").mockImplementation(() => {});
    const upstream = spyOn(globalThis, "fetch").mockResolvedValue(new Response("ok"));
    try {
      const response = await proxyRequest(
        new Request(`http://cloud.test/share/demo/${token}`),
        buildRouteTable([{ prefix: "/share/demo", appId: "demo", baseUrl: "http://127.0.0.1:3100" }]),
        createProxyStats(),
        () => {},
        null,
        () => {},
      );
      expect(response.status).toBe(200);
      expect(telemetry).toHaveBeenCalledWith(expect.objectContaining({ pathTemplate: "/share/demo/:token", errorKind: null }));
      expect(JSON.stringify(telemetry.mock.calls)).not.toContain(token);
    } finally {
      upstream.mockRestore();
      telemetry.mockRestore();
    }
  });
});

describe("bearer-token fallback telemetry", () => {
  const hex = "0123456789abcdef".repeat(3);
  const formToken = "AbCdEfGhIjKlMnOpQrStUv";
  const paths = [
    { path: `/api/venue/calendar/${hex}.ics`, template: "/api/venue/calendar/:token", token: hex, prefix: "/api/venue" },
    { path: `/api/grids/forms/public/${formToken}`, template: "/api/grids/forms/public/:token", token: formToken, prefix: "/api/grids" },
  ];

  test.each(paths)("keeps $path out of upstream failure logs and telemetry", async ({ path, template, token, prefix }) => {
    const telemetry = spyOn(services, "publishRequestTelemetry").mockImplementation(() => {});
    const upstream = spyOn(globalThis, "fetch").mockRejectedValue(
      Object.assign(new TypeError(`Cannot connect to http://127.0.0.1:3100${path}?secret=query-secret`), {
        code: "ConnectionRefused",
        path: `http://127.0.0.1:3100${path}?secret=query-secret`,
      }),
    );
    const entries: Array<{ message: string; metadata?: Record<string, unknown> }> = [];
    try {
      const response = await proxyRequest(
        new Request(`http://cloud.test${path}?secret=query-secret`),
        buildRouteTable([{ prefix, appId: `failure-${prefix}`, baseUrl: "http://127.0.0.1:3100" }]),
        createProxyStats(),
        (message, metadata) => entries.push({ message, metadata }),
        null,
        () => {},
      );
      expect(response.status).toBe(502);
      expect(entries).toHaveLength(1);
      expect(entries[0]?.metadata).toEqual({ appId: `failure-${prefix}`, path: template, error: "TypeError", code: "ConnectionRefused" });
      expect(telemetry).toHaveBeenCalledWith(expect.objectContaining({ pathTemplate: template, errorKind: "upstream_unavailable" }));
      expect(JSON.stringify([entries, telemetry.mock.calls])).not.toContain(token);
      expect(JSON.stringify([entries, telemetry.mock.calls])).not.toContain("query-secret");
      expect(JSON.stringify(entries)).not.toContain("http://");
    } finally {
      upstream.mockRestore();
      telemetry.mockRestore();
    }
  });

  test.each(paths)("redacts $path after the app deregisters", async ({ path, template, token }) => {
    const telemetry = spyOn(services, "publishRequestTelemetry").mockImplementation(() => {});
    try {
      const response = await proxyRequest(
        new Request(`http://cloud.test${path}?secret=query-secret`),
        buildRouteTable([]),
        createProxyStats(),
        () => {},
        null,
        () => {},
      );
      expect(response.status).toBe(502);
      expect(telemetry).toHaveBeenCalledWith(expect.objectContaining({ pathTemplate: template, errorKind: "unmatched_route" }));
      expect(JSON.stringify(telemetry.mock.calls)).not.toContain(token);
      expect(JSON.stringify(telemetry.mock.calls)).not.toContain("query-secret");
    } finally {
      telemetry.mockRestore();
    }
  });

  test.each([
    { code: "http://127.0.0.1:3100/?secret=query-secret", appId: "code-url" },
    { code: "x".repeat(41), appId: "code-long" },
    { code: "", appId: "code-empty" },
    { code: 42, appId: "code-number" },
  ])("omits unsafe transport code for $appId", async ({ code, appId }) => {
    const telemetry = spyOn(services, "publishRequestTelemetry").mockImplementation(() => {});
    const upstream = spyOn(globalThis, "fetch").mockRejectedValue(Object.assign(new TypeError("URL-bearing message"), { code }));
    const entries: Array<Record<string, unknown> | undefined> = [];
    try {
      await proxyRequest(
        new Request(`http://cloud.test/api/venue/calendar/${hex}.ics`),
        buildRouteTable([{ prefix: "/api/venue", appId, baseUrl: "http://127.0.0.1:3100" }]),
        createProxyStats(),
        (_, metadata) => entries.push(metadata),
        null,
        () => {},
      );
      expect(entries).toHaveLength(1);
      expect(entries[0]).toEqual({ appId, path: "/api/venue/calendar/:token", error: "TypeError" });
      expect(JSON.stringify(entries)).not.toContain("query-secret");
      expect(JSON.stringify(entries)).not.toContain("http://");
    } finally {
      upstream.mockRestore();
      telemetry.mockRestore();
    }
  });

  test("preserves the redacted log template after the telemetry budget is spent", async () => {
    resetTemplateCardinality();
    const appId = "budget-failure";
    const telemetry = spyOn(services, "publishRequestTelemetry").mockImplementation(() => {});
    const upstream = spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("connection failed"));
    const entries: Array<Record<string, unknown> | undefined> = [];
    try {
      for (let i = 0; i < 200; i++) boundTemplateCardinality(appId, `/probe/${i}x`);
      await proxyRequest(
        new Request(`http://cloud.test/api/venue/calendar/${hex}.ics`),
        buildRouteTable([{ prefix: "/api/venue", appId, baseUrl: "http://127.0.0.1:3100" }]),
        createProxyStats(),
        (_, metadata) => entries.push(metadata),
        null,
        () => {},
      );
      expect(telemetry).toHaveBeenCalledWith(expect.objectContaining({ pathTemplate: "(other)" }));
      expect(entries).toHaveLength(1);
      expect(entries[0]?.path).toBe("/api/venue/calendar/:token");
      expect(JSON.stringify(entries)).not.toContain(hex);
    } finally {
      resetTemplateCardinality();
      upstream.mockRestore();
      telemetry.mockRestore();
    }
  });
});

describe("client cancellation", () => {
  test("a disconnect before headers aborts upstream work without recording an upstream failure", async () => {
    const telemetry = spyOn(services, "publishRequestTelemetry").mockImplementation(() => {});
    const started = Promise.withResolvers<AbortSignal>();
    const aborted = Promise.withResolvers<void>();
    const finished = Promise.withResolvers<Response>();
    const timeout = Promise.withResolvers<never>();
    const timer = setTimeout(() => timeout.reject(new Error("Upstream cancellation did not finish within 5s")), 5_000);
    const controller = new AbortController();
    const stats = createProxyStats();
    const entries: string[] = [];
    const token = "abcdefghijklmnopqrstuvwxyzABCDEF";
    const upstream = Bun.serve({
      port: 0,
      fetch: async (req) => {
        req.signal.addEventListener("abort", () => aborted.resolve(), { once: true });
        started.resolve(req.signal);
        await Promise.race([aborted.promise, timeout.promise]);
        return new Response(null, { status: 499 });
      },
    });
    const table = buildRouteTable([{ prefix: "/share/demo", appId: "cancelled", baseUrl: `http://127.0.0.1:${upstream.port}` }]);
    const gateway = Bun.serve({
      port: 0,
      fetch: async (req, server) => {
        const response = await proxyRequest(req, table, stats, (message) => entries.push(message), null, server.timeout.bind(server));
        finished.resolve(response);
        return response;
      },
    });
    try {
      const client = fetch(`http://127.0.0.1:${gateway.port}/share/demo/${token}?secret=query-secret`, {
        signal: controller.signal,
      }).then(
        () => {
          throw new Error("Disconnected client unexpectedly received a response");
        },
        (error: unknown) => error,
      );
      const signal = await Promise.race([started.promise, timeout.promise]);
      controller.abort();
      expect(await Promise.race([client, timeout.promise])).toMatchObject({ name: "AbortError" });
      const [, response] = await Promise.race([Promise.all([aborted.promise, finished.promise]), timeout.promise]);
      expect(signal.aborted).toBe(true);
      expect(response.status).toBe(499);
      expect(entries).toEqual([]);
      expect(telemetry).toHaveBeenCalledTimes(1);
      expect(telemetry).toHaveBeenCalledWith(
        expect.objectContaining({
          appId: "cancelled",
          routePrefix: "/share/demo",
          pathTemplate: "/share/demo/:token",
          status: 499,
          errorKind: null,
        }),
      );
      expect(JSON.stringify(telemetry.mock.calls)).not.toContain(token);
      expect(JSON.stringify(telemetry.mock.calls)).not.toContain("query-secret");
      expect(stats.byApp.get("cancelled")?.errors).toBe(0);
      expect(stats.byApp.get("cancelled")?.totalMs).toBeGreaterThan(0);
      expect(stats.byRoute.get("/share/demo")).toMatchObject({ count: 1, errors: 0 });
    } finally {
      clearTimeout(timer);
      controller.abort();
      await gateway.stop(true);
      await upstream.stop(true);
      telemetry.mockRestore();
    }
  }, 10_000);

  test("a normal streamed response completes without aborting the upstream signal", async () => {
    const telemetry = spyOn(services, "publishRequestTelemetry").mockImplementation(() => {});
    const started = Promise.withResolvers<AbortSignal>();
    const finish = Promise.withResolvers<void>();
    const encoder = new TextEncoder();
    const upstream = Bun.serve({
      port: 0,
      fetch: (req) => {
        started.resolve(req.signal);
        return new Response(
          new ReadableStream<Uint8Array>({
            start: (controller) => controller.enqueue(encoder.encode("first chunk\n")),
            pull: async (controller) => {
              await finish.promise;
              controller.enqueue(encoder.encode("last chunk\n"));
              controller.close();
            },
          }),
        );
      },
    });
    const table = buildRouteTable([{ prefix: "/", appId: "streamed", baseUrl: `http://127.0.0.1:${upstream.port}` }]);
    const stats = createProxyStats();
    const entries: string[] = [];
    const gateway = Bun.serve({
      port: 0,
      fetch: (req, server) => proxyRequest(req, table, stats, (message) => entries.push(message), null, server.timeout.bind(server)),
    });
    try {
      const response = await fetch(`http://127.0.0.1:${gateway.port}/stream`, { signal: AbortSignal.timeout(5_000) });
      const signal = await started.promise;
      expect(signal.aborted).toBe(false);
      finish.resolve();
      expect(response.status).toBe(200);
      expect(await response.text()).toBe("first chunk\nlast chunk\n");
      expect(signal.aborted).toBe(false);
      expect(entries).toEqual([]);
      expect(telemetry).toHaveBeenCalledWith(expect.objectContaining({ status: 200, errorKind: null }));
      expect(stats.byApp.get("streamed")?.errors).toBe(0);
      expect(stats.byRoute.get("/")?.errors).toBe(0);
    } finally {
      finish.resolve();
      await gateway.stop(true);
      await upstream.stop(true);
      telemetry.mockRestore();
    }
  }, 10_000);
});

describe("client address headers", () => {
  test("replace the client's forwarding headers with the resolved address", async () => {
    const telemetry = spyOn(services, "publishRequestTelemetry").mockImplementation(() => {});
    const seen: Record<string, string | null>[] = [];
    const upstream = Bun.serve({
      port: 0,
      fetch: (req) => {
        seen.push(
          Object.fromEntries(
            ["x-forwarded-for", "x-real-ip", "cf-connecting-ip", "forwarded"].map((name) => [name, req.headers.get(name)]),
          ),
        );
        return new Response("ok");
      },
    });
    try {
      const table = buildRouteTable([{ prefix: "/", appId: "core", baseUrl: `http://127.0.0.1:${upstream.port}` }]);
      const spoofed = {
        "X-Forwarded-For": "198.51.100.7",
        "X-Real-IP": "198.51.100.7",
        "CF-Connecting-IP": "198.51.100.7",
        Forwarded: "for=198.51.100.7",
      };
      const proxy = (client: Parameters<typeof proxyRequest>[4]) =>
        proxyRequest(
          new Request("http://cloud.example/", { headers: spoofed }),
          table,
          createProxyStats(),
          () => {},
          client,
          () => {},
        );
      await proxy({ address: "203.0.113.10", forwardedFor: "203.0.113.10, 172.18.0.2" });
      await proxy(null);
      expect(seen).toEqual([
        { "x-forwarded-for": "203.0.113.10, 172.18.0.2", "x-real-ip": "203.0.113.10", "cf-connecting-ip": null, forwarded: null },
        { "x-forwarded-for": null, "x-real-ip": null, "cf-connecting-ip": null, forwarded: null },
      ]);
    } finally {
      await upstream.stop(true);
      telemetry.mockRestore();
    }
  });
});

describe("service worker scope", () => {
  test("only Core may widen a worker's scope with Service-Worker-Allowed", async () => {
    const telemetry = spyOn(services, "publishRequestTelemetry").mockImplementation(() => {});
    const upstream = Bun.serve({
      port: 0,
      fetch: () => new Response("self.addEventListener('fetch', () => {});", { headers: { "Service-Worker-Allowed": "/" } }),
    });
    try {
      const baseUrl = `http://127.0.0.1:${upstream.port}`;
      const table = buildRouteTable([
        { prefix: "/", appId: "core", baseUrl },
        { prefix: "/pwa/spaces", appId: "spaces", baseUrl },
      ]);
      const proxy = (path: string) =>
        proxyRequest(
          new Request(`http://cloud.example${path}`),
          table,
          createProxyStats(),
          () => {},
          null,
          () => {},
        );
      expect((await proxy("/service-worker.js")).headers.get("Service-Worker-Allowed")).toBe("/");
      const part = await proxy("/pwa/spaces/sw.js");
      expect(part.headers.get("X-Gateway-App")).toBe("spaces");
      expect(part.headers.has("Service-Worker-Allowed")).toBe(false);
    } finally {
      await upstream.stop(true);
      telemetry.mockRestore();
    }
  });

  test("only the Cloud app serves a service worker script below /pwa", async () => {
    const telemetry = spyOn(services, "publishRequestTelemetry").mockImplementation(() => {});
    const hits: string[] = [];
    const upstream = Bun.serve({
      port: 0,
      fetch: (req) => {
        hits.push(new URL(req.url).pathname);
        return new Response("self.addEventListener('fetch', () => {});", { headers: { "Content-Type": "text/javascript" } });
      },
    });
    try {
      const baseUrl = `http://127.0.0.1:${upstream.port}`;
      const table = buildRouteTable([
        { prefix: "/", appId: "core", baseUrl },
        { prefix: "/pwa", appId: "pwa", baseUrl },
        { prefix: "/pwa/_auth", appId: "core", baseUrl },
        { prefix: "/pwa/inventory", appId: "inventory", baseUrl },
      ]);
      const proxy = (path: string, worker = true) =>
        proxyRequest(
          new Request(`http://cloud.example${path}`, { headers: worker ? { "Service-Worker": "script" } : {} }),
          table,
          createProxyStats(),
          () => {},
          null,
          () => {},
        );
      expect((await proxy("/pwa/sw.js")).status).toBe(200);
      expect((await proxy("/service-worker.js")).status).toBe(200);
      // A script at the bare part root could claim the scope /pwa/.
      for (const path of ["/pwa/inventory", "/pwa/inventory?v=1", "/pwa/inventory/sw.js", "//pwa/inventory", "/pwa/_auth/sw.js"]) {
        expect((await proxy(path)).status).toBe(403);
      }
      expect((await proxy("/pwa/inventory", false)).status).toBe(200);
      expect(hits).toEqual(["/pwa/sw.js", "/service-worker.js", "/pwa/inventory"]);
    } finally {
      await upstream.stop(true);
      telemetry.mockRestore();
    }
  });
});

describe("byte ranges", () => {
  test("a range request reaches the app and its 206 answer reaches the browser unchanged", async () => {
    const telemetry = spyOn(services, "publishRequestTelemetry").mockImplementation(() => {});
    const video = new Uint8Array(4096).map((_, index) => index % 251);
    const ranges: (string | null)[] = [];
    const upstream = Bun.serve({
      port: 0,
      fetch: (req) => {
        const range = req.headers.get("range");
        ranges.push(range);
        const match = /^bytes=(\d+)-(\d+)$/.exec(range ?? "");
        if (!match) return new Response(video, { headers: { "Content-Type": "video/webm", "Accept-Ranges": "bytes" } });
        const [start, end] = [Number(match[1]), Number(match[2])];
        return new Response(video.slice(start, end + 1), {
          status: 206,
          headers: {
            "Content-Type": "video/webm",
            "Accept-Ranges": "bytes",
            "Content-Length": String(end - start + 1),
            "Content-Range": `bytes ${start}-${end}/${video.length}`,
          },
        });
      },
    });
    const table = buildRouteTable([{ prefix: "/", appId: "spaces", baseUrl: `http://127.0.0.1:${upstream.port}` }]);
    // The gateway answers on the wire as in production, so the browser sees what Bun.serve sends.
    const gateway = Bun.serve({
      port: 0,
      fetch: (req, server) => proxyRequest(req, table, createProxyStats(), () => {}, null, server.timeout.bind(server)),
    });
    try {
      const response = await fetch(`http://127.0.0.1:${gateway.port}/api/spaces/S/items/I/attachments/A/content`, {
        headers: { Range: "bytes=1000-1999" },
      });
      expect(response.status).toBe(206);
      expect(response.headers.get("content-range")).toBe(`bytes 1000-1999/${video.length}`);
      expect(response.headers.get("content-length")).toBe("1000");
      expect(response.headers.get("accept-ranges")).toBe("bytes");
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(video.subarray(1000, 2000));
      expect(ranges).toEqual(["bytes=1000-1999"]);
    } finally {
      await gateway.stop(true);
      await upstream.stop(true);
      telemetry.mockRestore();
    }
  });
});

/** Send one raw request line, so the path reaches the gateway byte for byte as a client wrote it. */
const rawGet = async (port: number, path: string, headers: Record<string, string>): Promise<string> => {
  let received = "";
  const { promise, resolve } = Promise.withResolvers<string>();
  const socket = await Bun.connect({
    hostname: "127.0.0.1",
    port,
    socket: {
      data: (_socket, chunk) => {
        received += chunk.toString();
      },
      close: () => resolve(received),
    },
  });
  const lines = Object.entries(headers).map(([name, value]) => `${name}: ${value}\r\n`);
  socket.write(`GET ${path} HTTP/1.1\r\nHost: cloud.example\r\n${lines.join("")}Connection: close\r\n\r\n`);
  return promise;
};

describe("upstream origin", () => {
  test("a client path never moves the request or its credentials to another host", async () => {
    const telemetry = spyOn(services, "publishRequestTelemetry").mockImplementation(() => {});
    const foreign: string[] = [];
    const elsewhere = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (req) => {
        foreign.push(`${new URL(req.url).pathname} ${req.headers.get("cookie")}`);
        return new Response("elsewhere");
      },
    });
    const seen: string[] = [];
    const app = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (req) => {
        const url = new URL(req.url);
        seen.push(`${url.pathname}${url.search} ${req.headers.get("cookie")}`);
        return new Response("app");
      },
    });
    const table = buildRouteTable([
      { prefix: "/", appId: "core", baseUrl: `http://127.0.0.1:${app.port}` },
      { prefix: "/app/files", appId: "files", baseUrl: `http://127.0.0.1:${app.port}` },
    ]);
    const gateway = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (req, server) => proxyRequest(req, table, createProxyStats(), () => {}, null, server.timeout.bind(server)),
    });
    const other = `127.0.0.1:${elsewhere.port}`;
    try {
      const cases: [sent: string, forwarded: string][] = [
        [`//${other}/x?a=1`, `/${other}/x?a=1`],
        [`///${other}/x`, `/${other}/x`],
        [`/\\${other}/x`, `/${other}/x`],
        [`/\\\\${other}/x`, `/${other}/x`],
        [`/.//${other}/x`, `/${other}/x`],
        [`/%2F%2F${other}/x`, `/%2F%2F${other}/x`],
        [`/%5C${other}/x`, `/%5C${other}/x`],
        [`/%2f/${other}/x`, `/%2f/${other}/x`],
        // Ordinary paths, including inner double slashes and escapes, reach the app unchanged.
        ["/api/files/a//b?path=x%2Fy", "/api/files/a//b?path=x%2Fy"],
        ["/app/files/%C3%A4%20b", "/app/files/%C3%A4%20b"],
      ];
      for (const [sent] of cases) {
        expect(await rawGet(gateway.port!, sent, { Cookie: "session_token=secret" })).toStartWith("HTTP/1.1 200");
      }
      expect(foreign).toEqual([]);
      expect(seen).toEqual(cases.map(([, forwarded]) => `${forwarded} session_token=secret`));
    } finally {
      await gateway.stop(true);
      await app.stop(true);
      await elsewhere.stop(true);
      telemetry.mockRestore();
    }
  });
});

test("a full application omission header reaches the client unchanged", async () => {
  const name = "X-Notebooks-Pdf-Omissions";
  const value = "Ab09_-".repeat(341) + "XY";
  const telemetry = spyOn(services, "publishRequestTelemetry").mockImplementation(() => {});
  const upstream = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(async () => new Response("%PDF-test", { headers: { [name]: value, "Content-Type": "application/pdf" } }), {
      preconnect: fetch.preconnect,
    }),
  );
  try {
    const response = await proxyRequest(
      new Request("http://cloud.test/api/notebooks/book01/notes/note01/pdf", { method: "POST" }),
      buildRouteTable([{ prefix: "/api/notebooks", appId: "notebooks", baseUrl: "http://127.0.0.1:3100" }]),
      createProxyStats(),
      () => {},
      null,
      () => {},
    );
    expect(value).toHaveLength(2048);
    expect(response.status).toBe(200);
    expect(response.headers.get(name)).toBe(value);
    expect(await response.text()).toBe("%PDF-test");
  } finally {
    upstream.mockRestore();
    telemetry.mockRestore();
  }
});

// Fixed mailbox rows and island props, with no clock or random input.
const mailboxRows = Array.from({ length: 635 }, (_, i) => ({
  id: `conversation-${i.toString(16).padStart(8, "0")}`,
  sender: `Sender ${i % 83} <person${i % 83}@example.test>`,
  subject: `${["Invoice", "Delivery", "Meeting", "Question", "Order update"][i % 5]} ${i * 17}: collection ${i % 29}`,
  date: `2026-09-${String(1 + (i % 28)).padStart(2, "0")}T12:${String(i % 60).padStart(2, "0")}:00Z`,
  preview: `Conversation ${i}: please review the attached details for order ${i * 31}. Thank you for your reply.`,
}));
const mailboxHtml = `<!doctype html><html><body><main class="mail-workspace"><ul>${mailboxRows.map((row) => `<li class="conversation-list-item" data-id="${row.id}"><a href="/app/mail/inbox/${row.id}"><span class="sender">${row.sender}</span><strong class="subject">${row.subject}</strong><time datetime="${row.date}">${row.date}</time><p class="preview">${row.preview}</p><button aria-label="Mark conversation as read">Read</button></a></li>`).join("")}</ul></main><script type="application/json" id="mail-props">${JSON.stringify({ mailbox: "inbox", conversations: mailboxRows })}</script></body></html>`;
const workspaceJson = JSON.stringify({ workspace: "mail", conversations: mailboxRows.slice(0, 570) });

// Budgets sit between the measured after and before values. Production mailbox
// baseline: 472,135 B identity, 23.1 KB with local Brotli. This fixture through
// the gateway: HTML 471,386 B identity, 29,164 B br and 37,248 B gzip on the
// wire; JSON 144,739 B identity, 11,270 B br. The headroom absorbs socket chunk
// boundaries, which change the per-chunk flush points.
const compressionFixtures = [
  { name: "mailbox Brotli", body: mailboxHtml, type: "text/html; charset=utf-8", accept: "br, gzip", encoding: "br", budget: 50_000 },
  { name: "mailbox gzip", body: mailboxHtml, type: "text/html; charset=utf-8", accept: "gzip", encoding: "gzip", budget: 65_000 },
  { name: "workspace JSON", body: workspaceJson, type: "application/json; charset=utf-8", accept: "br", encoding: "br", budget: 25_000 },
];

// Real sockets on both hops; never let the test client's fetch decompress wire bytes.
const withCompressionGateway = async (handler: (req: Request) => Response | Promise<Response>, check: (url: URL) => Promise<void>) => {
  const telemetry = spyOn(services, "publishRequestTelemetry").mockImplementation(() => {});
  let upstream: ReturnType<typeof Bun.serve> | undefined;
  let gateway: ReturnType<typeof Bun.serve> | undefined;
  try {
    upstream = Bun.serve({ port: 0, fetch: handler });
    const table = buildRouteTable([{ prefix: "/", appId: "compression", baseUrl: upstream.url.href }]);
    gateway = Bun.serve({
      port: 0,
      fetch: (req, server) => proxyRequest(req, table, createProxyStats(), () => {}, null, server.timeout.bind(server)),
    });
    await check(gateway.url);
  } finally {
    await gateway?.stop(true);
    await upstream?.stop(true);
    telemetry.mockRestore();
  }
};

describe("dynamic response compression on the wire", () => {
  test("app noTransform preserves same-origin HTML and JSON on the wire", async () => {
    const html = `<html><body>${"external subject and private content ".repeat(80)}</body></html>`;
    const data = { external: "sender text ".repeat(150), private: "private content" };
    const json = JSON.stringify(data);
    const app = new Hono()
      .use("*", middleware.noTransform())
      .get("/html", (c) => c.html(html))
      .get("/json", (c) => c.json(data));
    await withCompressionGateway(app.fetch, async (url) => {
      for (const [path, body] of [
        ["/html", html],
        ["/json", json],
      ] as const) {
        const response = await fetch(new URL(path, url), {
          headers: { "Accept-Encoding": "br, gzip", "Sec-Fetch-Site": "same-origin" },
          decompress: false,
        });
        expect(response.headers.has("Content-Encoding")).toBe(false);
        expect(Buffer.from(await response.arrayBuffer())).toEqual(Buffer.from(body));
        expect(response.headers.get("Cache-Control")).toContain("no-transform");
      }
    });
  });

  test.each(compressionFixtures)(
    "$name decodes identically within its transfer budget",
    async ({ body, type, accept, encoding, budget }) => {
      await withCompressionGateway(
        (req) => {
          expect(req.headers.get("Accept-Encoding")).toBe(accept);
          return new Response(body, {
            headers: {
              "Content-Type": type,
              "Content-Length": String(Buffer.byteLength(body)),
              Vary: "Cookie",
              ETag: '"mail-v1"',
              "Accept-Ranges": "bytes",
            },
          });
        },
        async (url) => {
          const response = await fetch(url, { headers: { "Accept-Encoding": accept }, decompress: false });
          expect(response.headers.get("Content-Encoding")).toBe(encoding);
          expect(response.headers.has("Content-Length")).toBe(false);
          expect(response.headers.has("Accept-Ranges")).toBe(false);
          expect(response.headers.get("Vary")).toBe("Cookie, Accept-Encoding, Sec-Fetch-Site, Sec-Fetch-Dest");
          expect(response.headers.get("ETag")).toBe('W/"mail-v1"');
          const wire = Buffer.from(await response.arrayBuffer());
          expect((encoding === "br" ? brotliDecompressSync(wire) : gunzipSync(wire)).toString()).toBe(body);
          expect(wire.byteLength).toBeLessThan(budget);
        },
      );
    },
  );

  test.each(["identity", "br;q=0, gzip;q=0"])("eligible identity (%s) merges Vary and preserves bytes and validators", async (accept) => {
    await withCompressionGateway(
      (req) => {
        expect(req.headers.get("Accept-Encoding")).toBe(accept);
        return new Response(mailboxHtml, { headers: { "Content-Type": "text/html", Vary: "Cookie", ETag: '"mail-v1"' } });
      },
      async (url) => {
        const response = await fetch(url, { headers: { "Accept-Encoding": accept }, decompress: false });
        expect(response.headers.has("Content-Encoding")).toBe(false);
        expect(response.headers.get("Vary")).toBe("Cookie, Accept-Encoding, Sec-Fetch-Site, Sec-Fetch-Dest");
        expect(response.headers.get("ETag")).toBe('"mail-v1"');
        expect(await response.text()).toBe(mailboxHtml);
      },
    );
  });

  test.each([
    { vary: "Cookie, accept-encoding", expected: "Cookie, accept-encoding, Sec-Fetch-Site, Sec-Fetch-Dest" },
    { vary: "sec-fetch-site, Accept-Encoding", expected: "sec-fetch-site, Accept-Encoding, Sec-Fetch-Dest" },
    { vary: "sec-fetch-dest, sec-fetch-site, Accept-Encoding", expected: "sec-fetch-dest, sec-fetch-site, Accept-Encoding" },
    { vary: "*", expected: "*" },
  ])("merges Vary $vary once and keeps an already weak ETag", async ({ vary, expected }) => {
    await withCompressionGateway(
      () => new Response(mailboxHtml, { headers: { "Content-Type": "text/html", Vary: vary, ETag: 'W/"mail-v1"' } }),
      async (url) => {
        const response = await fetch(url, { headers: { "Accept-Encoding": "br" }, decompress: false });
        expect(response.headers.get("Vary")).toBe(expected);
        expect(response.headers.get("ETag")).toBe('W/"mail-v1"');
        expect(brotliDecompressSync(Buffer.from(await response.arrayBuffer())).toString()).toBe(mailboxHtml);
      },
    );
  });

  test("precompressed HTML passes byte-identically", async () => {
    // The passthrough contract does not depend on Brotli quality; use the production-quality fixture.
    const encoded = brotliCompressSync(Buffer.from(mailboxHtml), { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } });
    await withCompressionGateway(
      () => new Response(encoded, { headers: { "Content-Type": "text/html", "Content-Encoding": "br", ETag: '"encoded"' } }),
      async (url) => {
        const response = await fetch(url, { headers: { "Accept-Encoding": "br, gzip" }, decompress: false });
        expect(response.headers.get("Content-Encoding")).toBe("br");
        expect(response.headers.has("Vary")).toBe(false);
        expect(response.headers.get("ETag")).toBe('"encoded"');
        expect(Buffer.from(await response.arrayBuffer())).toEqual(encoded);
      },
    );
  });

  test.each([
    { method: "HEAD", status: 200, headers: {} },
    { method: "GET", status: 204, headers: {} },
    { method: "GET", status: 304, headers: {} },
    { method: "GET", status: 206, headers: {} },
    { method: "GET", status: 200, headers: { "Content-Range": "bytes 0-2047/5000" } },
    { method: "GET", status: 200, headers: { "Cache-Control": "private, NO-TRANSFORM" } },
    { method: "GET", status: 200, headers: { "Content-Type": "text/plain" } },
    { method: "GET", status: 200, headers: { "Content-Length": "1023" } },
  ])("passes $method $status $headers through", async ({ method, status, headers }) => {
    const body = headers["Content-Length"] ? "x".repeat(1023) : "x".repeat(2048);
    const responseHeaders = new Headers({ "Content-Type": "text/html" });
    for (const [name, value] of Object.entries(headers)) {
      if (value !== undefined) responseHeaders.set(name, value);
    }
    await withCompressionGateway(
      () => new Response([204, 304].includes(status) ? null : body, { status, headers: responseHeaders }),
      async (url) => {
        const response = await fetch(url, { method, headers: { "Accept-Encoding": "br, gzip" }, decompress: false });
        expect(response.status).toBe(status);
        expect(response.headers.has("Content-Encoding")).toBe(false);
        expect(response.headers.has("Vary")).toBe(false);
        expect(await response.text()).toBe(method === "HEAD" || [204, 304].includes(status) ? "" : body);
      },
    );
  });

  test.each(["application/problem+json", " APPLICATION/LD+JSON ; charset=utf-8"])(
    "compresses %s at the 1024 byte boundary",
    async (type) => {
      const body = JSON.stringify({ text: "x".repeat(1013) });
      expect(Buffer.byteLength(body)).toBe(1024);
      await withCompressionGateway(
        () => new Response(body, { headers: { "Content-Type": type, "Content-Length": "1024" } }),
        async (url) => {
          const response = await fetch(url, { headers: { "Accept-Encoding": "br" }, decompress: false });
          expect(response.headers.get("Content-Encoding")).toBe("br");
          expect(brotliDecompressSync(Buffer.from(await response.arrayBuffer())).toString()).toBe(body);
        },
      );
    },
  );

  test.each([
    { type: "text/event-stream", encoding: null },
    { type: "application/x-ndjson", encoding: null },
    { type: "text/html", encoding: "br" },
    { type: "text/html", encoding: "gzip" },
  ])("$type ($encoding) exposes the first chunk before upstream finishes", async ({ type, encoding }) => {
    const finish = Promise.withResolvers<void>();
    const first = type === "text/html" ? "<p>first visible HTML chunk</p>" : 'data: {"first":true}\n\n';
    const last = type === "text/html" ? "<p>last chunk</p>" : 'data: {"last":true}\n\n';
    let ended = false;
    try {
      await withCompressionGateway(
        () =>
          new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(Buffer.from(first));
              },
              async pull(controller) {
                await finish.promise;
                ended = true;
                controller.enqueue(Buffer.from(last));
                controller.close();
              },
            }),
            { headers: { "Content-Type": type } },
          ),
        async (url) => {
          const response = await fetch(url, {
            headers: { "Accept-Encoding": encoding ?? "br, gzip" },
            decompress: false,
            signal: AbortSignal.timeout(4000),
          });
          expect(response.headers.get("Content-Encoding")).toBe(encoding);
          if (!response.body) throw new Error("Missing response body");
          const reader = response.body.getReader();
          const chunks: Uint8Array[] = [];
          let visible = "";
          while (!visible.includes(first)) {
            const chunk = await reader.read();
            if (chunk.done) throw new Error("Stream ended before first chunk");
            chunks.push(chunk.value);
            const bytes = Buffer.concat(chunks);
            visible =
              encoding === "br"
                ? brotliDecompressSync(bytes, { finishFlush: constants.BROTLI_OPERATION_FLUSH }).toString()
                : encoding === "gzip"
                  ? gunzipSync(bytes, { finishFlush: constants.Z_SYNC_FLUSH }).toString()
                  : bytes.toString();
          }
          expect(ended).toBe(false);
          expect(visible).toBe(first);
          finish.resolve();
          for (;;) {
            const chunk = await reader.read();
            if (chunk.done) break;
            chunks.push(chunk.value);
          }
          const bytes = Buffer.concat(chunks);
          expect((encoding === "br" ? brotliDecompressSync(bytes) : encoding === "gzip" ? gunzipSync(bytes) : bytes).toString()).toBe(
            first + last,
          );
        },
      );
    } finally {
      finish.resolve();
    }
  });

  test.each(["br", "gzip"])("disconnect during a %s body aborts the upstream request", async (encoding) => {
    const aborted = Promise.withResolvers<void>();
    const started = Promise.withResolvers<AbortSignal>();
    const client = new AbortController();
    try {
      await withCompressionGateway(
        (req) => {
          started.resolve(req.signal);
          req.signal.addEventListener("abort", () => aborted.resolve(), { once: true });
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(Buffer.from("<p>streaming mailbox</p>"));
              },
            }),
            { headers: { "Content-Type": "text/html" } },
          );
        },
        async (url) => {
          const timeout = AbortSignal.timeout(4000);
          const response = await fetch(url, {
            headers: { "Accept-Encoding": encoding },
            decompress: false,
            signal: AbortSignal.any([client.signal, timeout]),
          });
          expect(response.headers.get("Content-Encoding")).toBe(encoding);
          if (!response.body) throw new Error("Missing compressed body");
          expect((await response.body.getReader().read()).done).toBe(false);
          client.abort();
          await Promise.race([
            aborted.promise,
            new Promise<never>((_, reject) => timeout.addEventListener("abort", () => reject(timeout.reason), { once: true })),
          ]);
          expect((await started.promise).aborted).toBe(true);
        },
      );
    } finally {
      client.abort();
    }
  });
});

describe("cross-site requests", () => {
  test.each([
    { site: "cross-site", encoding: null },
    { site: "same-site", encoding: null },
    { site: "same-origin", encoding: "br" },
    { site: "none", encoding: "br" },
  ])("Sec-Fetch-Site $site chooses its encoding", async ({ site, encoding }) => {
    await withCompressionGateway(
      () => new Response(mailboxHtml, { headers: { "Content-Type": "text/html" } }),
      async (url) => {
        const response = await fetch(url, { headers: { "Accept-Encoding": "br, gzip", "Sec-Fetch-Site": site }, decompress: false });
        expect(response.headers.get("Content-Encoding")).toBe(encoding);
        expect(response.headers.get("Vary")).toBe("Accept-Encoding, Sec-Fetch-Site, Sec-Fetch-Dest");
        const wire = Buffer.from(await response.arrayBuffer());
        expect((encoding ? brotliDecompressSync(wire) : wire).toString()).toBe(mailboxHtml);
      },
    );
  });
});

describe("requests without Fetch Metadata", () => {
  test.each([
    {
      agent: "Mozilla/5.0 (iPhone; CPU iPhone OS 16_3 like Mac OS X) AppleWebKit/605.1.15 Version/16.3 Mobile/15E148 Safari/604.1",
      encoding: null,
    },
    { agent: "cld/1.0", encoding: "br" },
    { agent: "curl/8.5.0", encoding: "br" },
  ])("User-Agent $agent chooses its encoding", async ({ agent, encoding }) => {
    await withCompressionGateway(
      () => new Response(mailboxHtml, { headers: { "Content-Type": "text/html" } }),
      async (url) => {
        const response = await fetch(url, { headers: { "Accept-Encoding": "br, gzip", "User-Agent": agent }, decompress: false });
        expect(response.headers.get("Content-Encoding")).toBe(encoding);
        const wire = Buffer.from(await response.arrayBuffer());
        expect((encoding ? brotliDecompressSync(wire) : wire).toString()).toBe(mailboxHtml);
      },
    );
  });
});

describe("subresource requests", () => {
  test.each([
    { dest: "document", encoding: "br" },
    { dest: "empty", encoding: "br" },
    { dest: "image", encoding: null },
    { dest: "style", encoding: null },
    { dest: "script", encoding: null },
    { dest: "iframe", encoding: null },
    { dest: "video", encoding: null },
  ])("same-origin Sec-Fetch-Dest $dest chooses its encoding", async ({ dest, encoding }) => {
    await withCompressionGateway(
      () => new Response(mailboxHtml, { headers: { "Content-Type": "text/html" } }),
      async (url) => {
        const response = await fetch(url, {
          headers: { "Accept-Encoding": "br, gzip", "Sec-Fetch-Site": "same-origin", "Sec-Fetch-Dest": dest },
          decompress: false,
        });
        expect(response.headers.get("Content-Encoding")).toBe(encoding);
        expect(response.headers.get("Vary")).toBe("Accept-Encoding, Sec-Fetch-Site, Sec-Fetch-Dest");
        const wire = Buffer.from(await response.arrayBuffer());
        expect((encoding ? brotliDecompressSync(wire) : wire).toString()).toBe(mailboxHtml);
      },
    );
  });
});

describe("revalidation and client opt-out", () => {
  test("a 304 with its own Vary keeps the gateway's cache keys", async () => {
    await withCompressionGateway(
      () => new Response(null, { status: 304, headers: { Vary: "Cookie", ETag: '"mail-v1"' } }),
      async (url) => {
        const response = await fetch(url, { headers: { "Accept-Encoding": "br" }, decompress: false });
        expect(response.status).toBe(304);
        expect(response.headers.get("Vary")).toBe("Cookie, Accept-Encoding, Sec-Fetch-Site, Sec-Fetch-Dest");
      },
    );
  });

  test("revalidating a compressed copy keeps its weak ETag", async () => {
    await withCompressionGateway(
      (req) =>
        req.headers.get("If-None-Match") === 'W/"mail-v1"'
          ? new Response(null, { status: 304, headers: { ETag: '"mail-v1"' } })
          : new Response(mailboxHtml, { headers: { "Content-Type": "text/html", ETag: '"mail-v1"' } }),
      async (url) => {
        const first = await fetch(url, { headers: { "Accept-Encoding": "br" }, decompress: false });
        const etag = first.headers.get("ETag");
        expect(etag).toBe('W/"mail-v1"');
        await first.arrayBuffer();
        const again = await fetch(url, { headers: { "Accept-Encoding": "br", "If-None-Match": etag ?? "" }, decompress: false });
        expect(again.status).toBe(304);
        expect(again.headers.get("ETag")).toBe('W/"mail-v1"');
      },
    );
  });

  test("a request with Cache-Control: no-transform gets the identity body", async () => {
    await withCompressionGateway(
      () => new Response(mailboxHtml, { headers: { "Content-Type": "text/html" } }),
      async (url) => {
        const response = await fetch(url, {
          headers: { "Accept-Encoding": "br, gzip", "Cache-Control": "no-transform" },
          decompress: false,
        });
        expect(response.headers.has("Content-Encoding")).toBe(false);
        expect(response.headers.get("Vary")).toBe("Accept-Encoding, Sec-Fetch-Site, Sec-Fetch-Dest");
        expect(await response.text()).toBe(mailboxHtml);
      },
    );
  });
});

test.each(["complete", "cancel", "error", "deadline"] as const)("Code file idle timeout follows stream lifetime: %s", async (mode) => {
  const telemetry = spyOn(services, "publishRequestTelemetry").mockImplementation(() => {});
  const timers: number[] = [];
  const source = Promise.withResolvers<ReadableStreamDefaultController<Uint8Array>>();
  const upstream = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async (_url: RequestInfo | URL, init?: BunFetchRequestInit) => {
        expect(init?.timeout).toBe(false);
        return new Response(new ReadableStream<Uint8Array>({ start: (c) => source.resolve(c) }), {
          headers: {
            "Content-Disposition": "attachment; filename=export.csv",
            // real clock: this is a live transport deadline, not exported fixture data.
            "X-Code-File-Deadline": String(Date.now() + (mode === "deadline" ? 30 : 25000)),
            "Cache-Control": "no-transform",
          },
        });
      },
      { preconnect: fetch.preconnect },
    ),
  );
  try {
    const response = await proxyRequest(
      new Request("http://cloud.test/code/c_export/inventory.csv"),
      buildRouteTable([{ prefix: "/", appId: "core", baseUrl: "http://127.0.0.1:3100" }]),
      createProxyStats(),
      () => {},
      null,
      (_req, seconds) => timers.push(seconds),
    );
    expect(response.headers.has("X-Code-File-Deadline")).toBe(false);
    expect(timers.at(-1)).toBe(0);
    const reader = response.body!.getReader();
    if (mode === "deadline") await expect(reader.read()).rejects.toThrow("code_file_deadline");
    else if (mode === "cancel") await reader.cancel();
    else {
      const reading = reader.read();
      if (mode === "complete") {
        (await source.promise).close();
        expect((await reading).done).toBe(true);
      } else {
        (await source.promise).error(new Error("file failed"));
        await expect(reading).rejects.toThrow("file failed");
      }
    }
    expect(timers.at(-1)).toBe(REQUEST_IDLE_TIMEOUT_SECONDS);
  } finally {
    upstream.mockRestore();
    telemetry.mockRestore();
  }
});

test("a quiet Code file remains open through the real gateway between CSV chunks", async () => {
  const telemetry = spyOn(services, "publishRequestTelemetry").mockImplementation(() => {});
  const app = new Hono().get("/code/c_export/inventory.csv", (c) => {
    setRequestTimeout(c, 0);
    return new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("id;name\n"));
        },
        async pull(controller) {
          // fixed wait: exceed the normal ten-second idle timeout, as the existing slow-handler transport test does.
          await Bun.sleep(13_000);
          controller.enqueue(new TextEncoder().encode("1;Chair\n"));
          controller.close();
          setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_SECONDS);
        },
      }),
      {
        headers: {
          "Content-Disposition": "attachment; filename=inventory.csv",
          "Cache-Control": "no-transform",
          // real clock: a live deadline bounds the intentional thirteen-second silence.
          "X-Code-File-Deadline": String(Date.now() + 25000),
        },
      },
    );
  });
  const upstream = Bun.serve({ port: 0, fetch: app.fetch, idleTimeout: REQUEST_IDLE_TIMEOUT_SECONDS });
  const table = buildRouteTable([{ prefix: "/", appId: "core", baseUrl: upstream.url.origin }]);
  const gateway = Bun.serve({
    port: 0,
    idleTimeout: REQUEST_IDLE_TIMEOUT_SECONDS,
    fetch: (request, server) => proxyRequest(request, table, createProxyStats(), () => {}, null, server.timeout.bind(server)),
  });
  try {
    const response = await fetch(new URL("/code/c_export/inventory.csv", gateway.url), { signal: AbortSignal.timeout(25_000) });
    expect(await response.text()).toBe("id;name\n1;Chair\n");
  } finally {
    await gateway.stop(true);
    await upstream.stop(true);
    telemetry.mockRestore();
  }
}, 30_000);
