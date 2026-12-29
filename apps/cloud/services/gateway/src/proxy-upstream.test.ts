import { describe, expect, spyOn, test } from "bun:test";
import { connect } from "node:net";
import * as services from "@k2b/cloud/services";
import { holdAddress } from "../../../../../scripts/fixtures/held-address";
import { kernelConnections } from "./kernel-connections";
import { createProxyStats, proxyRequest } from "./proxy";
import { onOnePort, openSilentAddress } from "./silent-address.test-fixture";
import { buildRouteTable } from "./trie";

test.each([false, true])("resolves only the registered baseUrl despite request-controlled hosts (public: %s)", async (publicHost) => {
  const resolve = spyOn(Bun.dns, "lookup").mockResolvedValue([{ address: "127.0.0.1", family: 4, ttl: 0 }]);
  const send = spyOn(globalThis, "fetch").mockResolvedValue(new Response("ok"));
  const telemetry = spyOn(services, "publishRequestTelemetry").mockImplementation(() => {});
  const baseUrl = "http://registered.invalid:3000";
  const table = buildRouteTable([{ prefix: "/", appId: "fixture", baseUrl }]);
  try {
    const response = await proxyRequest(
      new Request("https://request.invalid//path-host.invalid/escape?upstream=https://query.invalid", {
        headers: { Host: "header.invalid", "X-Forwarded-Host": "forwarded.invalid" },
      }),
      table,
      createProxyStats(),
      () => {},
      null,
      () => {},
      publicHost ? { appId: "fixture", baseUrl, host: "public.invalid", authority: "public.invalid", scheme: "https" } : undefined,
    );
    expect(response.status).toBe(200);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(resolve).toHaveBeenCalledWith("registered.invalid", { backend: "system", socketType: "tcp" });
    expect(new URL(String(send.mock.calls[0]?.[0])).origin).toBe("http://127.0.0.1:3000");
    expect(new Headers(send.mock.calls[0]?.[1]?.headers).get("Host")).toBe("registered.invalid:3000");
  } finally {
    resolve.mockRestore();
    send.mockRestore();
    telemetry.mockRestore();
  }
});

describe("gateway replica replacement", () => {
  test("distributes requests and switches after a replica stops, including a connect refusal racing DNS", async () => {
    const [first, second] = await onOnePort(
      () => Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("first") }),
      (port) => Bun.serve({ hostname: "127.0.0.2", port, fetch: () => new Response("second") }),
    );
    let stopped: ReturnType<typeof holdAddress> | undefined;
    const firstAddress: Bun.DNSLookup = { address: "127.0.0.1", family: 4, ttl: 0 };
    const secondAddress: Bun.DNSLookup = { address: "127.0.0.2", family: 4, ttl: 0 };
    const resolve = spyOn(Bun.dns, "lookup").mockResolvedValue([firstAddress, secondAddress]);
    const telemetry = spyOn(services, "publishRequestTelemetry").mockImplementation(() => {});
    const stats = createProxyStats();
    const table = buildRouteTable([{ prefix: "/", appId: "replicas", baseUrl: `http://replicas.invalid:${first.port}` }]);
    const gateway = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (req, server) => proxyRequest(req, table, stats, () => {}, null, server.timeout.bind(server)),
    });
    const request = async () => {
      const response = await fetch(gateway.url, { signal: AbortSignal.timeout(2000) });
      expect(response.status).toBe(200);
      return response.text();
    };
    try {
      const answers: string[] = [];
      for (let i = 0; i < 6; i++) answers.push(await request());
      expect(answers.filter((value) => value === "first")).toHaveLength(3);
      expect(answers.filter((value) => value === "second")).toHaveLength(3);
      const port = first.port!;
      await first.stop(true);
      // Keep the number, so no other program can answer at the stopped address.
      stopped = holdAddress("127.0.0.1", port, { reuse: true });
      // The first resolution raced removal: the old address now refuses TCP.
      // A fresh resolution on the one permitted retry contains only the survivor.
      resolve.mockResolvedValueOnce([firstAddress, secondAddress]).mockResolvedValue([secondAddress]);
      for (let i = 0; i < 20; i++) expect(await request()).toBe("second");
      expect(stats.totalRequests).toBe(26);
      expect(stats.byApp.get("replicas")).toMatchObject({ count: 26, errors: 0 });
      expect(resolve).toHaveBeenCalledTimes(27);
    } finally {
      await gateway.stop(true);
      await first.stop(true);
      await second.stop(true);
      stopped?.stop();
      resolve.mockRestore();
      telemetry.mockRestore();
    }
  });
});

describe.skipIf(process.platform !== "linux")("a replica that accepts no connection and refuses none", () => {
  const silentAddress: Bun.DNSLookup = { address: "127.0.0.2", family: 4, ttl: 0 };
  const readyAddress: Bun.DNSLookup = { address: "127.0.0.1", family: 4, ttl: 0 };

  test("the test address neither connects nor fails", async () => {
    const [holder, silent] = await onOnePort(
      () => Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() }),
      (port) => openSilentAddress("127.0.0.2", port),
    );
    const events: string[] = [];
    const sockets = Array.from({ length: 5 }, () =>
      connect(holder.port!, "127.0.0.2")
        .on("connect", () => events.push("connect"))
        .on("error", () => events.push("error")),
    );
    try {
      // The kernel repeats a connection request after one second, so this address got two and answered none.
      const deadline = performance.now() + 4_000;
      while (!(await kernelConnections("127.0.0.2", holder.port!))?.unanswered && performance.now() < deadline) await Bun.sleep(20);
      expect(await kernelConnections("127.0.0.2", holder.port!)).toEqual({ established: false, connecting: true, unanswered: true });
      expect(events).toEqual([]);
      expect(sockets.map((socket) => socket.connecting)).toEqual(Array(5).fill(true));
    } finally {
      for (const socket of sockets) socket.destroy();
      silent.close();
      await holder.stop(true);
    }
  });

  test("the number of a stopped server stays refused to others, and asking without that number fails", async () => {
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
    const port = server.port!;
    // A served request leaves a closed connection on the number.
    await (await fetch(server.url, { keepalive: false })).text();
    await server.stop(true);
    const held = holdAddress("127.0.0.1", port, { reuse: true });
    try {
      expect(held.port).toBe(port);
      expect(() => Bun.serve({ hostname: "127.0.0.1", port, fetch: () => new Response() })).toThrow();
    } finally {
      held.stop();
    }
    // A stopped Bun server says 0, which would hold some other number.
    expect(() => holdAddress("127.0.0.1", server.port, { reuse: true })).toThrow("got 0");
  });

  test.each(["GET", "HEAD"])("%s is answered by the ready replica", async (method) => {
    const [ready, silent] = await onOnePort(
      () => Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("ready", { headers: { "X-Replica": "ready" } }) }),
      (port) => openSilentAddress("127.0.0.2", port),
    );
    const resolve = spyOn(Bun.dns, "lookup").mockResolvedValue([silentAddress, readyAddress]);
    const telemetry = spyOn(services, "publishRequestTelemetry").mockImplementation(() => {});
    const stats = createProxyStats();
    const table = buildRouteTable([
      { prefix: "/", appId: "replicas", baseUrl: `http://silent-${method.toLowerCase()}.invalid:${ready.port}` },
    ]);
    const gateway = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (req, server) => proxyRequest(req, table, stats, () => {}, null, server.timeout.bind(server)),
    });
    try {
      const response = await fetch(gateway.url, { method, signal: AbortSignal.timeout(4_000) });
      expect(response.status).toBe(200);
      expect(response.headers.get("X-Replica")).toBe("ready");
      expect(await response.text()).toBe(method === "HEAD" ? "" : "ready");
      // One request of a person is one entry, however many addresses it needed.
      expect(stats.byApp.get("replicas")).toMatchObject({ count: 1, errors: 0 });
      expect(telemetry).toHaveBeenCalledTimes(1);
      // The attempt that was given up leaves no half-open connection behind.
      const deadline = performance.now() + 1_000;
      while ((await kernelConnections("127.0.0.2", ready.port!))?.connecting && performance.now() < deadline) await Bun.sleep(5);
      expect(await kernelConnections("127.0.0.2", ready.port!)).toEqual({ established: false, connecting: false, unanswered: false });
      // The silent address is avoided from now on, so these do not wait.
      const started = performance.now();
      for (let i = 0; i < 6; i++) expect((await fetch(gateway.url, { method, signal: AbortSignal.timeout(4_000) })).status).toBe(200);
      expect(performance.now() - started).toBeLessThan(1_000);
    } finally {
      await gateway.stop(true);
      silent.close();
      await ready.stop(true);
      resolve.mockRestore();
      telemetry.mockRestore();
    }
  });
});
