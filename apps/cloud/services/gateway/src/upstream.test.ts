import { expect, jest, setSystemTime, spyOn, test } from "bun:test";
import { type AddressInfo, createServer } from "node:net";
import { TEST_CA_CERT, TEST_SERVER_CERT, TEST_SERVER_KEY } from "@k2b/cloud/server/services/freeipa/test-certificates.test-fixture";
import { holdAddress } from "../../../../../scripts/fixtures/held-address";
import { onOnePort } from "./silent-address.test-fixture";
import { fetchUpstream } from "./upstream";

const first: Bun.DNSLookup = { address: "127.0.0.1", family: 4, ttl: 0 };
const second: Bun.DNSLookup = { address: "127.0.0.2", family: 4, ttl: 0 };

test("resolves on every request and rotates over a resolver's deduplicated address order", async () => {
  const lookup = spyOn(Bun.dns, "lookup").mockResolvedValue([first, second, first]);
  const send = spyOn(globalThis, "fetch").mockResolvedValue(new Response("ok"));
  const target = new URL("http://replicas.invalid:3000/path?query=kept");
  try {
    for (let i = 0; i < 4; i++) await fetchUpstream(target, { headers: { Host: target.host } }, i);
    expect(lookup).toHaveBeenCalledTimes(4);
    expect(lookup).toHaveBeenCalledWith("replicas.invalid", { backend: "system", socketType: "tcp" });
    expect(send.mock.calls.map(([url]) => url)).toEqual([
      "http://127.0.0.1:3000/path?query=kept",
      "http://127.0.0.2:3000/path?query=kept",
      "http://127.0.0.1:3000/path?query=kept",
      "http://127.0.0.2:3000/path?query=kept",
    ]);
    expect(target.hostname).toBe("replicas.invalid");
    for (const [, init] of send.mock.calls) expect(new Headers(init?.headers).get("Host")).toBe(target.host);
  } finally {
    lookup.mockRestore();
    send.mockRestore();
  }
});

test.each([4, 6])("keeps the resolver preferred IPv%s family for non-replayable requests", async (family) => {
  const ipv6: Bun.DNSLookup = { address: "::1", family: 6, ttl: 0 };
  const answers = family === 4 ? [second, ipv6, first] : [ipv6, first, second];
  const lookup = spyOn(Bun.dns, "lookup").mockResolvedValue(answers);
  const send = spyOn(globalThis, "fetch").mockResolvedValue(new Response("ok"));
  try {
    for (let i = 0; i < 4; i++) await fetchUpstream(new URL("http://replicas.invalid/"), { method: "POST" }, i);
    expect(send.mock.calls.map(([url]) => url)).toEqual(
      family === 4 ? ["http://127.0.0.2/", "http://127.0.0.1/", "http://127.0.0.2/", "http://127.0.0.1/"] : Array(4).fill("http://[::1]/"),
    );
  } finally {
    lookup.mockRestore();
    send.mockRestore();
  }
});

test("concurrent requests share only an in-progress lookup, with independent cancellation", async () => {
  const answer = Promise.withResolvers<Bun.DNSLookup[]>();
  const lookup = spyOn(Bun.dns, "lookup").mockReturnValueOnce(answer.promise).mockResolvedValue([first]);
  const send = spyOn(globalThis, "fetch").mockResolvedValue(new Response("ok"));
  const client = new AbortController();
  const cancelled = fetchUpstream(new URL("http://replicas.invalid/"), { signal: client.signal }, 0).catch((error: unknown) => error);
  const requests = Array.from({ length: 16 }, (_, index) => fetchUpstream(new URL("http://replicas.invalid/"), {}, index));
  try {
    expect(lookup).toHaveBeenCalledTimes(1);
    client.abort();
    expect(await cancelled).toBeInstanceOf(DOMException);
    answer.resolve([first, second]);
    await Promise.all(requests);
    expect(send).toHaveBeenCalledTimes(16);
    await fetchUpstream(new URL("http://replicas.invalid/"), {}, 0);
    expect(lookup).toHaveBeenCalledTimes(2);
  } finally {
    answer.resolve([first]);
    await Promise.allSettled(requests);
    lookup.mockRestore();
    send.mockRestore();
  }
});

test("an HTTP failure is returned without trying another replica", async () => {
  const lookup = spyOn(Bun.dns, "lookup").mockResolvedValue([first, second]);
  const response = new Response("failed", { status: 503 });
  const send = spyOn(globalThis, "fetch").mockResolvedValue(response);
  try {
    expect(await fetchUpstream(new URL("http://replicas.invalid/"), {}, 0)).toBe(response);
    expect(send).toHaveBeenCalledTimes(1);
    expect(lookup).toHaveBeenCalledTimes(1);
  } finally {
    lookup.mockRestore();
    send.mockRestore();
  }
});

const third: Bun.DNSLookup = { address: "127.0.0.3", family: 4, ttl: 0 };
const METHODS = ["GET", "HEAD", "OPTIONS", "PUT", "DELETE", "TRACE", "POST", "PATCH"];

test.each(METHODS)("%s tries every other address once after refused connects", async (method) => {
  const lookup = spyOn(Bun.dns, "lookup").mockResolvedValueOnce([first]).mockResolvedValue([first, second, third]);
  const failure = Object.assign(new TypeError("connect refused"), { code: "ECONNREFUSED" });
  const send = spyOn(globalThis, "fetch").mockRejectedValue(failure);
  try {
    await expect(fetchUpstream(new URL(`http://refused-${method.toLowerCase()}.invalid/`), { method }, 0)).rejects.toBe(failure);
    expect(send.mock.calls.map(([url]) => url)).toEqual(["http://127.0.0.1/", "http://127.0.0.2/", "http://127.0.0.3/"]);
    // One fresh lookup covers all further attempts.
    expect(lookup).toHaveBeenCalledTimes(2);
  } finally {
    lookup.mockRestore();
    send.mockRestore();
  }
});

test.each(METHODS)("%s leaves an unreachable host only when bodyless and idempotent", async (method) => {
  const lookup = spyOn(Bun.dns, "lookup").mockResolvedValue([first, second]);
  const failure = Object.assign(new TypeError("unreachable"), { code: "EHOSTUNREACH" });
  const send = spyOn(globalThis, "fetch").mockRejectedValue(failure);
  const retry = !["POST", "PATCH"].includes(method);
  try {
    await expect(fetchUpstream(new URL(`http://unreachable-${method.toLowerCase()}.invalid/`), { method }, 0)).rejects.toBe(failure);
    expect(send).toHaveBeenCalledTimes(retry ? 2 : 1);
    send.mockClear();
    const upload = { method: "PUT", body: "payload" };
    await expect(fetchUpstream(new URL(`http://upload-${method.toLowerCase()}.invalid/`), upload, 0)).rejects.toBe(failure);
    expect(send).toHaveBeenCalledTimes(1);
  } finally {
    lookup.mockRestore();
    send.mockRestore();
  }
});

test.each(["ECONNRESET", "ETIMEDOUT", "EMFILE", "ENOTFOUND", "TimeoutError"])("does not replay %s", async (code) => {
  const lookup = spyOn(Bun.dns, "lookup").mockResolvedValue([first, second]);
  const error = code === "TimeoutError" ? new DOMException("timeout", code) : Object.assign(new TypeError("failure"), { code });
  const send = spyOn(globalThis, "fetch").mockRejectedValue(error);
  // The address still takes connections, so a reset proves nothing.
  const listening = Bun.serve({ hostname: first.address, port: 0, fetch: () => new Response() });
  try {
    await expect(fetchUpstream(new URL(`http://replicas.invalid:${listening.port}/`), {}, 0)).rejects.toBe(error);
    expect(send).toHaveBeenCalledTimes(1);
    expect(lookup).toHaveBeenCalledTimes(1);
  } finally {
    await listening.stop(true);
    lookup.mockRestore();
    send.mockRestore();
  }
});

test("a stream that a failed attempt already locked is not replayed", async () => {
  const lookup = spyOn(Bun.dns, "lookup").mockResolvedValue([first, second]);
  const error = Object.assign(new TypeError("refused"), { code: "ECONNREFUSED" });
  const send = spyOn(globalThis, "fetch").mockRejectedValue(error);
  const body = new ReadableStream();
  body.getReader();
  try {
    await expect(fetchUpstream(new URL("http://locked.invalid/"), { method: "PUT", body }, 0)).rejects.toBe(error);
    expect(send).toHaveBeenCalledTimes(1);
  } finally {
    lookup.mockRestore();
    send.mockRestore();
  }
});

test.each(["PUT", "POST"])("a streamed %s passes two replicas that do not listen yet and arrives complete", async (method) => {
  const bodies: string[] = [];
  const [server, starting] = await onOnePort(
    () =>
      Bun.serve({
        hostname: "127.0.0.3",
        port: 0,
        fetch: async (req) => {
          bodies.push(await req.text());
          return new Response("ok");
        },
      }),
    // Held without listening, so both refuse and no other program can listen there.
    (port) => {
      const one = holdAddress("127.0.0.1", port);
      try {
        return [one, holdAddress("127.0.0.2", port)];
      } catch (error) {
        one.stop();
        throw error;
      }
    },
  );
  const lookup = spyOn(Bun.dns, "lookup").mockResolvedValue([first, second, third]);
  const payload = "x".repeat(300_000);
  const body = new Response(payload).body!.pipeThrough(new TransformStream());
  const target = new URL(`http://starting.invalid:${server.port}/`);
  try {
    const response = await fetchUpstream(target, { method, body, headers: { Host: target.host } }, 0);
    expect(await response.text()).toBe("ok");
    expect(bodies).toEqual([payload]);
  } finally {
    lookup.mockRestore();
    for (const held of starting) held.stop();
    await server.stop(true);
  }
});

test.each(["POST", "PATCH"])("a %s that reached a replica is never delivered twice when its connection breaks", async (method) => {
  // The first request opens the socket that the second one reuses; the replica
  // reads that second request, then stops listening and drops the socket. The
  // gateway must see a reset here. "Refused" would replay a delivered request.
  let delivered = 0;
  let elsewhere = 0;
  const [server, survivor] = await onOnePort(
    async () => {
      const server = createServer((socket) => {
        let requests = 0;
        socket.on("error", () => {});
        socket.on("data", (data) => {
          if (!data.includes("HTTP/1.1")) return;
          if (requests++ === 0) return void socket.write("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok");
          delivered++;
          server.close();
          socket.destroy();
        });
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      return { port: (server.address() as AddressInfo).port, stop: () => server.close() };
    },
    (port) => Bun.serve({ hostname: "127.0.0.2", port, fetch: () => new Response(String(++elsewhere)) }),
  );
  const { port } = server;
  const lookup = spyOn(Bun.dns, "lookup").mockResolvedValue([first, second]);
  const target = new URL(`http://breaking.invalid:${port}/`);
  try {
    expect(await (await fetchUpstream(target, { method: "GET" }, 0)).text()).toBe("ok");
    await expect(fetchUpstream(target, { method, body: "payload" }, 0)).rejects.toMatchObject({ code: "ECONNRESET" });
    expect(delivered).toBe(1);
    expect(elsewhere).toBe(0);
  } finally {
    lookup.mockRestore();
    server.stop();
    await survivor.stop(true);
  }
});

test("an unchanged DNS answer cannot trigger another request to the refused address", async () => {
  const lookup = spyOn(Bun.dns, "lookup").mockResolvedValue([first]);
  const error = Object.assign(new TypeError("refused"), { code: "ECONNREFUSED" });
  const send = spyOn(globalThis, "fetch").mockRejectedValue(error);
  try {
    await expect(fetchUpstream(new URL("http://replicas.invalid/"), {}, 0)).rejects.toBe(error);
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledTimes(1);
  } finally {
    lookup.mockRestore();
    send.mockRestore();
  }
});

test("a recently refused address is avoided while stale DNS still lists it, then expires", async () => {
  jest.useFakeTimers();
  const lookup = spyOn(Bun.dns, "lookup").mockResolvedValue([first, second]);
  const failure = Object.assign(new TypeError("refused"), { code: "ECONNREFUSED" });
  const send = spyOn(globalThis, "fetch").mockRejectedValueOnce(failure).mockResolvedValue(new Response("ok"));
  const target = new URL("http://detaching.invalid/");
  try {
    await fetchUpstream(target, {}, 0);
    // The failed IP is still returned, but would now blackhole a new connection.
    // Even non-replayable requests must pick the other DNS address first.
    for (let i = 0; i < 4; i++) await fetchUpstream(target, { method: "POST" }, i);
    expect(send.mock.calls.map(([url]) => url)).toEqual(["http://127.0.0.1/", ...Array(5).fill("http://127.0.0.2/")]);
    // A one-address service can recover immediately on the same address.
    lookup.mockResolvedValueOnce([first]);
    await fetchUpstream(target, { method: "POST" }, 0);
    expect(send.mock.calls.at(-1)?.[0]).toBe("http://127.0.0.1/");
    jest.advanceTimersByTime(10_000);
    await fetchUpstream(target, { method: "POST" }, 0);
    expect(send.mock.calls.at(-1)?.[0]).toBe("http://127.0.0.1/");
    expect(jest.getTimerCount()).toBe(0);
  } finally {
    jest.advanceTimersByTime(10_000);
    lookup.mockRestore();
    send.mockRestore();
    jest.useRealTimers();
  }
});

test("several starting replicas are avoided together, and tried again when nothing else is left", async () => {
  jest.useFakeTimers();
  const lookup = spyOn(Bun.dns, "lookup").mockResolvedValue([first, second, third]);
  const failure = Object.assign(new TypeError("refused"), { code: "ECONNREFUSED" });
  const listening = new Set(["http://127.0.0.3/"]);
  const send = spyOn(globalThis, "fetch").mockImplementation((async (url: string) => {
    if (!listening.has(url)) throw failure;
    return new Response("ok");
  }) as typeof fetch);
  const target = new URL("http://surge.invalid/");
  const urls = () => send.mock.calls.map(([url]) => String(url));
  try {
    await fetchUpstream(target, { method: "POST" }, 0);
    expect(urls()).toEqual(["http://127.0.0.1/", "http://127.0.0.2/", "http://127.0.0.3/"]);
    send.mockClear();
    for (let i = 0; i < 6; i++) await fetchUpstream(target, { method: "POST" }, i);
    expect(urls()).toEqual(Array(6).fill("http://127.0.0.3/"));
    // The last good replica goes while a started one is still on the list.
    listening.clear();
    listening.add("http://127.0.0.2/");
    send.mockClear();
    await fetchUpstream(target, { method: "POST" }, 0);
    expect(urls()).toEqual(["http://127.0.0.3/", "http://127.0.0.1/", "http://127.0.0.2/"]);
  } finally {
    jest.advanceTimersByTime(10_000);
    lookup.mockRestore();
    send.mockRestore();
    jest.useRealTimers();
  }
});

test.each(["deadline", "disconnect"])("a stalled DNS lookup ends on %s and clears its timer", async (ending) => {
  jest.useFakeTimers();
  const started = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<Bun.DNSLookup[]>();
  const lookup = spyOn(Bun.dns, "lookup").mockImplementation(() => {
    started.resolve();
    return answer.promise;
  });
  const send = spyOn(globalThis, "fetch");
  const client = new AbortController();
  const pending = fetchUpstream(new URL("http://replicas.invalid/"), { signal: client.signal }, 0);
  const outcome = pending.then(
    () => null,
    (error: unknown) => error,
  );
  try {
    await started.promise;
    if (ending === "deadline") jest.advanceTimersByTime(10_000);
    else client.abort();
    expect(await outcome).toBeInstanceOf(DOMException);
    expect(send).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  } finally {
    answer.resolve([first]);
    await pending.catch(() => {});
    lookup.mockRestore();
    send.mockRestore();
    jest.useRealTimers();
  }
});

test("HTTPS preserves the service's TLS identity when connecting to its resolved address", async () => {
  setSystemTime(new Date("2026-12-05T00:00:00Z"));
  const lookup = spyOn(Bun.dns, "lookup").mockResolvedValue([first]);
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    tls: { cert: TEST_SERVER_CERT, key: TEST_SERVER_KEY },
    fetch: (req) => new Response(req.headers.get("Host")),
  });
  const target = new URL(`https://localhost:${server.port}/`);
  try {
    const response = await fetchUpstream(target, { headers: { Host: target.host }, tls: { ca: TEST_CA_CERT }, keepalive: false }, 0);
    expect(await response.text()).toBe(target.host);
    await expect(
      fetchUpstream(new URL(`https://wrong.invalid:${server.port}/`), { tls: { ca: TEST_CA_CERT }, keepalive: false }, 0),
    ).rejects.toThrow();
    await expect(fetchUpstream(target, { keepalive: false }, 0)).rejects.toThrow();
  } finally {
    await server.stop(true);
    lookup.mockRestore();
    setSystemTime();
  }
});
