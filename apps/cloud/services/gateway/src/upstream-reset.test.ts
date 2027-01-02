import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { connect, createServer, type Socket } from "node:net";
import * as services from "@k2b/cloud/services";
import { bind } from "../../../../../scripts/fixtures/held-address";
import { kernelConnections } from "./kernel-connections";
import { createProxyStats, proxyRequest } from "./proxy";
import { onOnePort } from "./silent-address.test-fixture";
import { buildRouteTable } from "./trie";

const FIRST = "127.0.0.2";
const OTHER = "127.0.0.1";

/** What DNS says for each name, one answer per lookup; the last one stays. Every test has a name of its own. */
const answers = new Map<string, Array<() => Promise<string[]>>>();
const lists =
  (...addresses: string[]) =>
  async () =>
    addresses;

/** A replica that answers, and every request that arrived at it. */
const replica = () => {
  const requests: string[] = [];
  const server = Bun.serve({
    hostname: OTHER,
    port: 0,
    fetch: (req) => {
      requests.push(`${req.method} ${new URL(req.url).pathname}`);
      return new Response("other");
    },
  });
  return { port: server.port!, requests, stop: () => server.stop(true) };
};

/**
 * A replica that reads a request and then closes its connection without an
 * answer. `before` runs in between and says what happens to its listener.
 */
const resetting = (hostname: string, port: number, before: (stopListening: () => void) => unknown) => {
  const requests: string[] = [];
  const connections: Array<{ received: number }> = [];
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    const connection = { received: 0 };
    connections.push(connection);
    sockets.add(socket);
    socket.on("error", () => {});
    socket.once("data", async (data) => {
      connection.received += data.length;
      requests.push(data.toString().split(" HTTP/")[0]!);
      await before(() => server.close());
      socket.destroy();
    });
  });
  const stop = () => {
    for (const socket of sockets) socket.destroy();
    server.close();
  };
  return new Promise<{ port: number; requests: string[]; connections: typeof connections; stop: () => void }>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, hostname, () => resolve({ port: (server.address() as { port: number }).port, requests, connections, stop }));
  });
};

const until = async (what: () => Promise<boolean> | boolean) => {
  const deadline = performance.now() + 2_000;
  while (!(await what())) {
    if (performance.now() > deadline) throw new Error("It did not happen");
    await Bun.sleep(2);
  }
};

/** One request through the gateway, with what it then counted. */
const send = (name: string, port: number, { method = "GET", body, signal }: RequestInit = {}) => {
  const appId = `reset-${name}`;
  const stats = createProxyStats();
  const response = proxyRequest(
    new Request("http://cloud.test/page", { method, body, signal }),
    buildRouteTable([{ prefix: "/", appId, baseUrl: `http://${name}.invalid:${port}` }]),
    stats,
    () => {},
    null,
    () => {},
  );
  return { response, errors: () => stats.byApp.get(appId)!.errors };
};
const expectClosed = async (response: Response) => {
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ code: "upstream_connection_closed" });
};

describe.skipIf(process.platform !== "linux")("a replica that resets a connection", () => {
  let lookup: ReturnType<typeof spyOn<typeof Bun.dns, "lookup">>;
  let telemetry: ReturnType<typeof spyOn<typeof services, "publishRequestTelemetry">>;
  beforeAll(() => {
    lookup = spyOn(Bun.dns, "lookup").mockImplementation(async (hostname) => {
      const answer = answers.get(hostname)!;
      const addresses = await (answer.length > 1 ? answer.shift()! : answer[0]!)();
      return addresses.map((address) => ({ address, family: 4, ttl: 0 }));
    });
    telemetry = spyOn(services, "publishRequestTelemetry").mockImplementation(() => {});
  });
  afterAll(() => {
    lookup.mockRestore();
    telemetry.mockRestore();
  });
  const resolves = (name: string, ...each: Array<() => Promise<string[]>>) =>
    answers.set(`${name}.invalid`, each.length ? each : [lists(FIRST, OTHER)]);

  /** A listener that never takes its connections and stops once the gateway's is there. */
  const stopBeforeAccept = async (port: number) => {
    const listener = bind(FIRST, port);
    listener.listen(5);
    return {
      port: listener.port,
      stop: () => listener.close(),
      reset: async () => {
        await until(async () => !!(await kernelConnections(FIRST, port))?.established);
        listener.close();
      },
    };
  };

  test.each(["GET", "HEAD"])("before it took the connection: another replica gets the %s, once", async (method) => {
    const name = `not-taken-${method.toLowerCase()}`;
    resolves(name);
    const [other, first] = await onOnePort(replica, stopBeforeAccept);
    try {
      telemetry.mockClear();
      const request = send(name, other.port, { method });
      await first.reset();
      const response = await request.response;
      expect(response.status).toBe(200);
      expect(await response.text()).toBe(method === "HEAD" ? "" : "other");
      expect(other.requests).toEqual([`${method} /page`]);
      // A request that another replica answered is one request, and no failure.
      expect(request.errors()).toBe(0);
      expect(telemetry).toHaveBeenCalledTimes(1);
      expect(telemetry).toHaveBeenCalledWith(expect.objectContaining({ status: 200, errorKind: null }));
    } finally {
      await other.stop();
    }
  });

  test("after it took the connection and before it read a request: another replica gets the GET, once", async () => {
    resolves("taken");
    let taken = 0;
    const [other, first] = await onOnePort(replica, (port) => {
      const server = createServer({ pauseOnConnect: true }, (socket) => {
        taken++;
        server.close();
        socket.destroy();
      });
      return new Promise<typeof server>((resolve, reject) => {
        server.once("error", reject).listen(port, FIRST, () => resolve(server));
      });
    });
    try {
      const request = send("taken", other.port);
      const response = await request.response;
      expect(await response.text()).toBe("other");
      expect(taken).toBe(1);
      expect(other.requests).toEqual(["GET /page"]);
      expect(request.errors()).toBe(0);
    } finally {
      first.close();
      await other.stop();
    }
  });

  test("while it goes on listening: it got the request once and nobody gets it again", async () => {
    resolves("listening");
    const [other, first] = await onOnePort(replica, (port) => resetting(FIRST, port, () => {}));
    try {
      const request = send("listening", other.port);
      await expectClosed(await request.response);
      expect(first.requests).toEqual(["GET /page"]);
      expect(other.requests).toEqual([]);
      expect(request.errors()).toBe(1);
      // The second connection is the gateway's question, closed without a byte.
      await until(() => first.connections.length === 2);
      expect(first.connections[1]).toEqual({ received: 0 });
    } finally {
      first.stop();
      await other.stop();
    }
  });

  test("while it leaves the next connection without an answer: nothing is proven", async () => {
    resolves("silent");
    let filler: Socket | undefined;
    const [other, first] = await onOnePort(replica, (port) => {
      const listener = bind(FIRST, port);
      listener.listen(0);
      return { port, listener };
    });
    try {
      const request = send("silent", other.port);
      await until(async () => !!(await kernelConnections(FIRST, other.port))?.established);
      const close = first.listener.accept();
      // The queue holds one connection, so the gateway's question stays without an answer.
      await new Promise<void>((resolve, reject) => {
        filler = connect(other.port, FIRST, () => resolve()).on("error", reject);
      });
      close();
      await expectClosed(await request.response);
      expect(other.requests).toEqual([]);
    } finally {
      filler?.destroy();
      first.listener.close();
      await other.stop();
    }
  });

  test("more than a second after the request was sent: it stays with that replica", async () => {
    resolves("late");
    const [other, first] = await onOnePort(replica, (port) =>
      resetting(FIRST, port, async (stopListening) => {
        // fixed wait: the age of the request is what this test is about
        await Bun.sleep(1_100);
        stopListening();
      }),
    );
    try {
      await expectClosed(await send("late", other.port).response);
      expect(first.requests).toEqual(["GET /page"]);
      expect(other.requests).toEqual([]);
      expect(first.connections).toHaveLength(1);
    } finally {
      first.stop();
      await other.stop();
    }
  });

  test.each(["POST", "PUT", "PATCH", "DELETE", "OPTIONS"])("never sends a %s again", async (method) => {
    const name = `changing-${method.toLowerCase()}`;
    resolves(name);
    const [other, first] = await onOnePort(replica, (port) => resetting(FIRST, port, (stopListening) => stopListening()));
    try {
      await expectClosed(await send(name, other.port, { method, body: method === "OPTIONS" ? undefined : "change" }).response);
      expect(first.requests).toEqual([`${method} /page`]);
      expect(other.requests).toEqual([]);
    } finally {
      first.stop();
      await other.stop();
    }
  });

  test("sends it again once: a second replica that stops the same way gets the last try", async () => {
    resolves("twice", lists(FIRST, OTHER, "127.0.0.3"));
    const stopping = (stopListening: () => void) => stopListening();
    const [third, [first, second]] = await onOnePort(
      () => {
        const requests: string[] = [];
        const server = Bun.serve({
          hostname: "127.0.0.3",
          port: 0,
          fetch: (req) => {
            requests.push(req.method);
            return new Response("third");
          },
        });
        return { port: server.port!, requests, stop: () => server.stop(true) };
      },
      async (port) => [await resetting(FIRST, port, stopping), await resetting(OTHER, port, stopping)] as const,
    );
    try {
      await expectClosed(await send("twice", third.port).response);
      expect(first.requests).toEqual(["GET /page"]);
      expect(second.requests).toEqual(["GET /page"]);
      expect(third.requests).toEqual([]);
    } finally {
      first.stop();
      second.stop();
      await third.stop();
    }
  });

  test.each([
    { name: "one-address", answer: lists(FIRST) },
    {
      name: "name-gone",
      answer: async () => {
        throw Object.assign(new Error("gone"), { code: "ENOTFOUND" });
      },
    },
  ])("answers as before when DNS knows no other address ($name)", async ({ name, answer }) => {
    resolves(name, lists(FIRST), answer);
    const [other, first] = await onOnePort(replica, (port) => resetting(FIRST, port, (stopListening) => stopListening()));
    try {
      await expectClosed(await send(name, other.port).response);
      expect(first.requests).toEqual(["GET /page"]);
      expect(other.requests).toEqual([]);
    } finally {
      first.stop();
      await other.stop();
    }
  });

  test("sends nothing for a person who left while the gateway looked for the other replica", async () => {
    const looking = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<string[]>();
    resolves("left", lists(FIRST, OTHER), () => {
      looking.resolve();
      return answer.promise;
    });
    const [other, first] = await onOnePort(replica, (port) => resetting(FIRST, port, (stopListening) => stopListening()));
    const person = new AbortController();
    try {
      const request = send("left", other.port, { signal: person.signal });
      await looking.promise;
      person.abort();
      expect((await request.response).status).toBe(499);
      answer.resolve([OTHER]);
      // fixed wait: nothing may arrive any more, also after DNS has answered.
      await Bun.sleep(100);
      expect(first.requests).toEqual(["GET /page"]);
      expect(other.requests).toEqual([]);
    } finally {
      first.stop();
      await other.stop();
    }
  });
});
