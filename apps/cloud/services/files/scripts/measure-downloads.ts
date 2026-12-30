/** Measures how long a download of 100 MiB takes, and how much memory downloads need whose readers all pause at once. */
import { afterAll, beforeAll, test } from "bun:test";
import { loadavg } from "node:os";
import { storage } from "@k2b/cloud";
import { distinctBytes } from "../../../../../scripts/fixtures/paced-object-store";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { useObjectStorage } from "../src/api/entries.test-fixture";

if (testInfra.database && testInfra.nats && testInfra.valkey && testInfra.s3) {
  const database = await useMigratedDatabase("files_measure_downloads");
  afterAll(() => database.drop());
}
await import("../../../../../scripts/fixtures/authorization-preload");

const MiB = 1024 ** 2;
const SIZE = 100 * MiB;
const RUNS = 9;
const range = { start: 0, endExclusive: SIZE };

suiteFor(
  "s3",
  "database",
  "nats",
  "valkey",
)("Downloads", () => {
  const file = storage.file("measured");
  afterAll(() => file.delete());
  useObjectStorage({ "storage.max_object_bytes": SIZE });
  beforeAll(async () => {
    await file.write(new Blob([distinctBytes(SIZE)]));
  });
  const ways = {
    before: (signal: AbortSignal) => file.stream({ range, signal }),
    now: (signal: AbortSignal) => file.download({ range, signal }),
  };

  test("100 MiB on a fast line, in one request as before and in pieces", async () => {
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: ({ url, signal }) =>
        new Response(ways[url.endsWith("/before") ? "before" : "now"](signal), {
          headers: { "content-length": String(SIZE) },
        }),
    });
    const times: Record<string, number[]> = { before: [], now: [] };
    // One after the other in turn, so that other work on the machine meets both.
    for (let run = 0; run <= RUNS; run++)
      for (const [way, list] of Object.entries(times)) {
        const start = performance.now();
        // Another process reads, as a person's browser does.
        const child = Bun.spawn(["curl", "-s", "-o", "/dev/null", "-w", "%{size_download}", new URL(`/${way}`, server.url).href], {
          stdout: "pipe",
        });
        const size = Number(await new Response(child.stdout).text());
        if (size !== SIZE) throw new Error(`${way}: only ${size} bytes`);
        // The first run warms up.
        if (run > 0) list.push(performance.now() - start);
      }
    for (const [way, list] of Object.entries(times))
      console.log(
        `100 MiB, ${way}: median ${list.toSorted((a, b) => a - b)[RUNS >> 1]?.toFixed(0)} ms (${list.map((ms) => ms.toFixed(0)).join(" / ")}), load ${loadavg()[0]?.toFixed(1)}`,
      );
    await server.stop(true);
  }, 600_000);

  test.each([
    { way: "before", open: ways.before, readers: 14 },
    { way: "now", open: ways.now, readers: 14 },
    { way: "now", open: ways.now, readers: 56 },
  ])(
    "memory of the server while $readers readers pause, $way",
    async ({ way, open, readers }) => {
      const server = Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        idleTimeout: 240,
        fetch: ({ signal }) => new Response(open(signal)),
      });
      const each = (rss: number) => ((rss - before) / readers / MiB).toFixed(2);
      await fetch(server.url).then(async ({ body }) => body?.cancel());
      await Bun.sleep(500);
      Bun.gc(true);
      const before = process.memoryUsage().rss;
      // The readers are another process, so their buffers do not count. Each takes 8 MiB and then nothing more.
      const children = Array.from({ length: readers }, () =>
        Bun.spawn(["bash", "-c", `curl -sN ${server.url.href} | { head -c ${8 * MiB} > /dev/null; sleep 30; }`], {
          stdout: "ignore",
          stderr: "ignore",
        }),
      );
      const samples: string[] = [];
      for (let second = 0; second < 10; second++) {
        await Bun.sleep(1000);
        samples.push(each(process.memoryUsage().rss));
      }
      const { pendingRequests } = server;
      Bun.gc(true);
      await Bun.sleep(500);
      Bun.gc(true);
      console.log(
        `Memory for each of ${pendingRequests} paused downloads, ${way}: ${each(process.memoryUsage().rss)} MiB held; each second before, with what waits to be cleaned up: ${samples.join(" ")}`,
      );
      for (const child of children) child.kill();
      await server.stop(true);
    },
    60_000,
  );
});
