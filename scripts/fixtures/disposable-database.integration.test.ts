import { expect } from "bun:test";
import { connect, createServer, type Socket } from "node:net";
import { testFor, testInfra } from "../../scripts/fixtures/test-infra";

// DROP DATABASE waits until every connection of the server has answered it, also one that is still signing in. A pool
// opens all its connections with its first statement, so a drop on a pool of several waited for its own connections.
testFor("database")(
  "dropping a test database opens no connection that it could wait for",
  async () => {
    const target = new URL(testInfra.database!);
    const sockets = new Set<Socket>();
    let dropping = false;
    let connections = 0;
    const proxy = createServer((client) => {
      const server = connect(Number(target.port || 5432), target.hostname);
      for (const socket of [client, server]) sockets.add(socket.on("error", () => {}));
      client.on("close", () => server.destroy());
      server.on("close", () => client.destroy());
      client.pipe(server);
      // Once the drop begins, only its first connection hears what the server asks at the sign-in. The others stay in it.
      if (dropping) connections += 1;
      if (connections <= 1) server.pipe(client);
    });
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
    const address = proxy.address();
    if (address === null || typeof address === "string") throw new Error("the proxy has no port");
    const through = new URL(target);
    through.hostname = "127.0.0.1";
    through.port = String(address.port);
    const child = Bun.spawn(
      [
        process.execPath,
        "--no-env-file",
        "--eval",
        `const { createDisposableDatabase } = await import(${JSON.stringify(`${import.meta.dir}/test-infra.ts`)});
const database = await createDisposableDatabase("drop_alone");
console.log("created");
for await (const _ of console) break;
await database.drop();
console.log("dropped");
process.exit(0);`,
      ],
      {
        env: { PATH: process.env.PATH, BUN_OPTIONS: "--no-env-file", CLOUD_TEST_DATABASE_URL: through.toString() },
        stdin: "pipe",
        stdout: "pipe",
        stderr: "inherit",
      },
    );
    // Ends a drop that waits for good, so the test reports it instead of running out of its own time.
    const limit = setTimeout(() => child.kill(), 15_000);
    try {
      let output = "";
      for await (const chunk of child.stdout.pipeThrough(new TextDecoderStream())) {
        output += chunk;
        if (dropping || !output.includes("created")) continue;
        dropping = true;
        child.stdin.write("\n");
        await child.stdin.end();
      }
      expect(output).toBe("created\ndropped\n");
      expect(connections).toBe(1);
    } finally {
      clearTimeout(limit);
      child.kill();
      await child.exited;
      for (const socket of sockets) socket.destroy();
      proxy.close();
    }
  },
  30_000,
);
