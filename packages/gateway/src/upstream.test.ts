import { expect, jest, setSystemTime, spyOn, test } from "bun:test";
import { TEST_CA_CERT, TEST_SERVER_CERT, TEST_SERVER_KEY } from "../../cloud/src/server/services/freeipa/test-certificates.test-fixture";
import { fetchUpstream } from "./upstream";

const first: Bun.DNSLookup = { address: "127.0.0.1", family: 4, ttl: 0 };
const second: Bun.DNSLookup = { address: "127.0.0.2", family: 4, ttl: 0 };

test("resolves on every request and rotates over a stable, deduplicated address order", async () => {
  const lookup = spyOn(Bun.dns, "lookup").mockResolvedValue([second, first, first]);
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

test.each(["GET", "HEAD", "OPTIONS", "PUT", "DELETE", "TRACE", "POST", "PATCH"])(
  "%s retries a refused connect at most once only when bodyless and idempotent",
  async (method) => {
    const lookup = spyOn(Bun.dns, "lookup").mockResolvedValueOnce([first]).mockResolvedValue([second]);
    const failure = Object.assign(new TypeError("connect refused"), { code: "ECONNREFUSED" });
    const send = spyOn(globalThis, "fetch").mockRejectedValue(failure);
    const retry = !["POST", "PATCH"].includes(method);
    try {
      await expect(fetchUpstream(new URL("http://replicas.invalid/"), { method }, 0)).rejects.toBe(failure);
      expect(send).toHaveBeenCalledTimes(retry ? 2 : 1);
      expect(lookup).toHaveBeenCalledTimes(retry ? 2 : 1);
    } finally {
      lookup.mockRestore();
      send.mockRestore();
    }
  },
);

test.each(["ECONNRESET", "ETIMEDOUT", "EMFILE", "ENOTFOUND", "TimeoutError"])("does not replay %s", async (code) => {
  const lookup = spyOn(Bun.dns, "lookup").mockResolvedValue([first, second]);
  const error = code === "TimeoutError" ? new DOMException("timeout", code) : Object.assign(new TypeError("failure"), { code });
  const send = spyOn(globalThis, "fetch").mockRejectedValue(error);
  try {
    await expect(fetchUpstream(new URL("http://replicas.invalid/"), {}, 0)).rejects.toBe(error);
    expect(send).toHaveBeenCalledTimes(1);
    expect(lookup).toHaveBeenCalledTimes(1);
  } finally {
    lookup.mockRestore();
    send.mockRestore();
  }
});

test("a streamed PUT is not replayed after a connect failure", async () => {
  const lookup = spyOn(Bun.dns, "lookup").mockResolvedValue([first, second]);
  const error = Object.assign(new TypeError("refused"), { code: "ECONNREFUSED" });
  const send = spyOn(globalThis, "fetch").mockRejectedValue(error);
  try {
    await expect(fetchUpstream(new URL("http://replicas.invalid/"), { method: "PUT", body: new ReadableStream() }, 0)).rejects.toBe(error);
    expect(send).toHaveBeenCalledTimes(1);
  } finally {
    lookup.mockRestore();
    send.mockRestore();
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
  try {
    const rejected = expect(pending).rejects.toThrow();
    await started.promise;
    if (ending === "deadline") jest.advanceTimersByTime(10_000);
    else client.abort();
    await rejected;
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
