import { describe, expect, test } from "bun:test";
import { once } from "node:events";
import { type AddressInfo, connect, createServer } from "node:net";
import { kernelConnections } from "./kernel-connections";
import { openSilentAddress } from "./silent-address.test-fixture";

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
    const holder = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
    const port = holder.port!;
    const silent = await openSilentAddress("127.0.0.2", port);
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
});
