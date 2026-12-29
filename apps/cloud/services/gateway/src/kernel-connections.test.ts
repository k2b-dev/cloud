import { describe, expect, spyOn, test } from "bun:test";
import { once } from "node:events";
import { type AddressInfo, connect, createServer } from "node:net";
import { holdAddress } from "../../../../../scripts/fixtures/held-address";
import { kernelConnections } from "./kernel-connections";
import { onOnePort, openSilentAddress } from "./silent-address.test-fixture";

const serveHolder = () => Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });

describe.skipIf(process.platform !== "linux")("what the kernel says about connections to an address", () => {
  test.each(["127.0.0.1", "::1"])("%s: an open connection, and none after it closed", async (hostname) => {
    const server = createServer((socket) => socket.on("error", () => {}));
    server.listen(0, hostname);
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    try {
      expect(await kernelConnections(hostname, port)).toEqual({ established: false, connecting: false, unanswered: false });
      const client = connect(port, hostname);
      await once(client, "connect");
      expect(await kernelConnections(hostname, port)).toEqual({ established: true, connecting: false, unanswered: false });
      client.destroy();
      await once(client, "close");
      expect(await kernelConnections(hostname, port)).toEqual({ established: false, connecting: false, unanswered: false });
    } finally {
      server.close();
    }
  });

  test("a connection request counts as unanswered after its first repetition", async () => {
    const [holder, silent] = await onOnePort(serveHolder, (port) => openSilentAddress("127.0.0.2", port));
    const port = holder.port!;
    const client = connect(port, "127.0.0.2").on("error", () => {});
    try {
      const started = performance.now();
      while (!(await kernelConnections("127.0.0.2", port))?.unanswered && performance.now() - started < 4_000) await Bun.sleep(20);
      expect(await kernelConnections("127.0.0.2", port)).toEqual({ established: false, connecting: true, unanswered: true });
      expect(performance.now() - started).toBeGreaterThan(800);
      // The same port on another address is another application.
      expect(await kernelConnections("127.0.0.1", port)).toEqual({ established: false, connecting: false, unanswered: false });
    } finally {
      client.destroy();
      silent.close();
      await holder.stop(true);
    }
  });

  test("many requests that ask at the same moment cost one pass through the table, and each gets its own address", async () => {
    // All three numbers are this test's own: any program's connection counts, so nobody else may use them.
    const [server, sameOnOther] = await onOnePort(
      async () => {
        const server = createServer((socket) => socket.on("error", () => {}));
        server.listen(0, "127.0.0.1");
        await once(server, "listening");
        return { port: (server.address() as AddressInfo).port, stop: () => server.close() };
      },
      (port) => holdAddress("127.0.0.2", port),
    );
    const idle = holdAddress("127.0.0.1");
    const { port } = server;
    const client = connect(port, "127.0.0.1");
    await once(client, "connect");
    const split = spyOn(String.prototype, "split");
    const passes = () => split.mock.contexts.filter((text) => String(text).trimStart().startsWith("sl ")).length;
    try {
      const questions = Array.from({ length: 50 }, () => [
        kernelConnections("127.0.0.1", port),
        kernelConnections("127.0.0.2", port),
        kernelConnections("127.0.0.1", idle.port),
      ]);
      for (const answers of await Promise.all(questions.map((group) => Promise.all(group))))
        expect(answers.map((answer) => answer?.established)).toEqual([true, false, false]);
      expect(passes()).toBe(1);
      // Nothing outlives its read: the next question gets a new table.
      await kernelConnections("127.0.0.1", port);
      expect(passes()).toBe(2);
    } finally {
      split.mockRestore();
      client.destroy();
      server.stop();
      sameOnOther.stop();
      idle.stop();
    }
  });

  test("all connections to one address count together", async () => {
    const [holder, busy] = await onOnePort(serveHolder, (port) => openSilentAddress("127.0.0.2", port, { room: true }));
    const port = holder.port!;
    const accepted = connect(port, "127.0.0.2").on("error", () => {});
    await once(accepted, "connect");
    const waiting = connect(port, "127.0.0.2").on("error", () => {});
    try {
      const deadline = performance.now() + 4_000;
      while (!(await kernelConnections("127.0.0.2", port))?.unanswered && performance.now() < deadline) await Bun.sleep(20);
      expect(await kernelConnections("127.0.0.2", port)).toEqual({ established: true, connecting: true, unanswered: true });
    } finally {
      accepted.destroy();
      waiting.destroy();
      busy.close();
      await holder.stop(true);
    }
  });
});
