import { createInterface } from "node:readline";
import { sql } from "@k2b/cloud";
import { initializePlatform } from "@k2b/cloud/start";

/** One replica of Core: the real start with the whole setup, held at a barrier so that two of them begin together. */
await initializePlatform({ appId: "core", source: "env" });
const { app } = await import("../src/config");
const { runCoreSetup } = await import("../src/runtime-helpers");
const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
const command = async () => {
  if ((await lines.next()).done) throw new Error("The test closed the barrier");
};
const report = (event: string, details = {}) =>
  console.log(JSON.stringify({ event, at: performance.timeOrigin + performance.now(), ...details }));
report("armed");
await command();
try {
  await app.start({
    fetch: () => new Response("core"),
    lifecycle: {
      setup: async () => {
        report("setup-start");
        await runCoreSetup();
        report("setup-end");
      },
    },
  });
  report("ready");
  await command();
  process.kill(process.pid, "SIGTERM");
} catch (error) {
  report("failed", { message: error instanceof Error ? error.message : String(error) });
  await sql.close();
  process.exit(1);
}
