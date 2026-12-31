import { defineApp, sql } from "@k2b/cloud";
import { initializePlatform } from "@k2b/cloud/start";
import { z } from "zod";
import { prepareBedAccess } from "./bed-access";
import { EXAMPLE_APP_VERSIONS, exampleApp } from "./definition";
import { exampleRoutes } from "./routes";

/** The process of the example app. `startExampleApp()` runs it; it starts like every other app. */
const { id, version, meaning, port } = z
  .object({ id: z.string(), version: z.enum(EXAMPLE_APP_VERSIONS), meaning: z.number(), port: z.number() })
  .parse(JSON.parse(process.argv[2] ?? "{}"));

await initializePlatform({ appId: id, source: "env" });
const example = exampleApp(version, {
  id,
  meaning,
  transaction: async (write) => {
    await sql.begin(async (tx) => {
      // Whoever changes something in the greenhouse waits for the change before.
      if (version === "full") await tx`SELECT 1 FROM greenhouse_beds WHERE app_id = ${id} FOR UPDATE`;
      await write(tx);
    });
  },
});
if (version === "full")
  await prepareBedAccess(
    sql,
    id,
    example.garden.beds.map((bed) => bed.id),
  );
const app = defineApp({ ...example.options, baseUrl: `http://127.0.0.1:${port}` });
const server = await app.start({
  port,
  capabilities: example.capabilities,
  fetch: exampleRoutes(example).fetch,
});
Bun.serve({ ...server, hostname: "127.0.0.1" });
