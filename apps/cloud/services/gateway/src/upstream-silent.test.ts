import { afterAll, beforeAll, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { connect } from "node:net";
import { holdAddress } from "../../../../../scripts/fixtures/held-address";
import { kernelConnections } from "./kernel-connections";
import { onOnePort, openSilentAddress } from "./silent-address.test-fixture";
import { fetchUpstream } from "./upstream";

// These tests wait for the kernel's own timers, up to 3.6 s, so a loaded machine needs more than Bun's 5 s.
setDefaultTimeout(15_000);

const OTHER = "127.0.0.1";
const FIRST = "127.0.0.2";
/** Longer than two looks of the gateway at a waiting request (after 1.5 and 2.5 s). */
const PAST_TWO_LOOKS_MS = 2_800;

/** Each test names its own host, so no address that one test remembers reaches another. */
const answers = new Map<string, string[]>();
const target = (name: string, port: number, addresses = [FIRST, OTHER]) => {
  answers.set(`${name}.invalid`, addresses);
  return new URL(`http://${name}.invalid:${port}/`);
};
const ready = (port = 0) => {
  const requests: string[] = [];
  const server = Bun.serve({
    hostname: OTHER,
    port,
    fetch: (req) => {
      requests.push(req.method);
      return new Response("other");
    },
  });
  return { port: server.port!, requests, stop: () => server.stop(true) };
};
/** Sends a request that is still waiting after both looks, then lets the person leave. */
const expectWaiting = async (url: URL, init: BunFetchRequestInit = {}) => {
  const person = new AbortController();
  const outcome = fetchUpstream(url, { ...init, keepalive: false, signal: person.signal }, 0).then(
    (response) => `answered ${response.status}`,
    (error: unknown) => (person.signal.aborted ? "left" : error),
  );
  expect(await Promise.race([outcome, Bun.sleep(PAST_TWO_LOOKS_MS).then(() => "waiting")])).toBe("waiting");
  person.abort();
  expect(await outcome).toBe("left");
};

describe.skipIf(process.platform !== "linux")("a request that waits for a connection or for an answer", () => {
  let lookup: ReturnType<typeof spyOn<typeof Bun.dns, "lookup">>;
  beforeAll(() => {
    lookup = spyOn(Bun.dns, "lookup").mockImplementation(async (hostname) =>
      (answers.get(hostname) ?? []).map((address) => ({ address, family: 4, ttl: 0 })),
    );
  });
  afterAll(() => lookup.mockRestore());

  test("only GET and HEAD without a body leave a silent address, and only for another one", async () => {
    const [other, silent] = await onOnePort(ready, (port) => openSilentAddress(FIRST, port));
    try {
      await Promise.all([
        ...["POST", "PUT", "PATCH", "DELETE", "OPTIONS"].map((method) =>
          expectWaiting(target(`empty-${method.toLowerCase()}`, other.port), { method }),
        ),
        ...["POST", "PUT"].map((method) => expectWaiting(target(`body-${method.toLowerCase()}`, other.port), { method, body: "payload" })),
        expectWaiting(target("single", other.port, [FIRST])),
      ]);
      expect(other.requests).toEqual([]);
      expect(await (await fetchUpstream(target("reading", other.port), { keepalive: false }, 0)).text()).toBe("other");
      expect(other.requests).toEqual(["GET"]);
    } finally {
      silent.close();
      await other.stop();
    }
  });

  test("an attempt that starts late is still recognized", async () => {
    const [other, silent] = await onOnePort(ready, (port) => openSilentAddress(FIRST, port));
    const original = globalThis.fetch;
    // A loaded gateway may open the connection only after its first look.
    const send = spyOn(globalThis, "fetch").mockImplementationOnce(
      Object.assign(
        async (url: string | URL | Request, init?: BunFetchRequestInit) => {
          // fixed wait: the late start is what this test is about; it has to pass the first look at 1.5 s
          await Bun.sleep(1_600);
          return original(url, init);
        },
        { preconnect: original.preconnect },
      ),
    );
    try {
      const response = await fetchUpstream(target("late", other.port), { keepalive: false }, 0);
      expect(await response.text()).toBe("other");
      expect(other.requests).toEqual(["GET"]);
    } finally {
      send.mockRestore();
      silent.close();
      await other.stop();
    }
  });

  test("a request in the full queue of a busy app is not sent again", async () => {
    const [other, busy] = await onOnePort(ready, (port) => openSilentAddress(FIRST, port, { room: true }));
    const waiting = expectWaiting(target("busy", other.port));
    // The request took the last place, so every new connection stays silent, also a probe.
    const deadline = performance.now() + 1_000;
    while (!(await kernelConnections(FIRST, other.port))?.established && performance.now() < deadline) await Bun.sleep(5);
    let probed = false;
    const probe = connect(other.port, FIRST, () => {
      probed = true;
    }).on("error", () => {});
    try {
      await waiting;
      expect(probed).toBe(false);
      expect(other.requests).toEqual([]);
    } finally {
      probe.destroy();
      busy.close();
      await other.stop();
    }
  });

  test.each([
    { name: "blocks its process", work: "const end = performance.now() + 2800; while (performance.now() < end);" },
    { name: "waits for something", work: "await Bun.sleep(2800);" },
    { name: "stops listening and finishes", work: "server.stop(); await Bun.sleep(2800);" },
  ])("an app that accepts the request and then $name gets it once", async ({ name, work }) => {
    const script = `const server = Bun.serve({ hostname: "${FIRST}", port: 0, idleTimeout: 0, fetch: async () => {
      console.log("request"); ${work} return new Response("slow"); } }); console.log("listening", server.port);`;
    const startApp = async () => {
      const app = Bun.spawn([process.execPath, "-e", script], { stdout: "pipe", stderr: "inherit" });
      const output: string[] = [];
      const listening = Promise.withResolvers<number>();
      const read = (async () => {
        for await (const chunk of app.stdout.pipeThrough(new TextDecoderStream())) {
          output.push(chunk);
          const port = /listening (\d+)/.exec(output.join(""))?.[1];
          if (port) listening.resolve(Number(port));
        }
        listening.reject(new Error("The app ended before it listened"));
      })();
      const stop = async () => {
        app.kill();
        await app.exited;
      };
      return { port: await listening.promise, output, read, stop };
    };
    const [app, other] = await onOnePort(startApp, ready);
    try {
      const response = await fetchUpstream(target(`slow-${name.replaceAll(" ", "-")}`, other.port), { keepalive: false }, 0);
      expect(await response.text()).toBe("slow");
      expect(other.requests).toEqual([]);
      await app.stop();
      await app.read;
      expect(app.output.join("").match(/request/g)).toHaveLength(1);
    } finally {
      await app.stop();
      await other.stop();
    }
  });

  test("a person who leaves ends the attempt at the silent address at once", async () => {
    const [other, silent] = await onOnePort(ready, (port) => openSilentAddress(FIRST, port));
    const person = new AbortController();
    const outcome = fetchUpstream(target("leaving", other.port), { keepalive: false, signal: person.signal }, 0).catch(
      (error: unknown) => error,
    );
    try {
      const started = performance.now();
      while (!(await kernelConnections(FIRST, other.port))?.connecting && performance.now() - started < 1_000) await Bun.sleep(5);
      expect(await kernelConnections(FIRST, other.port)).toMatchObject({ established: false, connecting: true });
      person.abort();
      expect(await outcome).toBe(person.signal.reason);
      const deadline = performance.now() + 1_000;
      while ((await kernelConnections(FIRST, other.port))?.connecting && performance.now() < deadline) await Bun.sleep(5);
      expect(await kernelConnections(FIRST, other.port)).toEqual({ established: false, connecting: false, unanswered: false });
      // fixed wait: nothing may happen any more, also past the moment at which the gateway would have looked.
      await Bun.sleep(1_700);
      expect(other.requests).toEqual([]);
    } finally {
      silent.close();
      await other.stop();
    }
  });

  test("the request goes back to the silent address when every other one refuses", async () => {
    // The number on the other address stays held and unused, so it refuses.
    const [other, silent] = await onOnePort(
      () => holdAddress(OTHER),
      (port) => openSilentAddress(FIRST, port),
    );
    const send = spyOn(globalThis, "fetch");
    try {
      await expectWaiting(target("only-refusals", other.port));
      expect(send.mock.calls.map(([url]) => new URL(String(url)).hostname)).toEqual([FIRST, OTHER, FIRST]);
    } finally {
      send.mockRestore();
      silent.close();
      other.stop();
    }
  });
});
