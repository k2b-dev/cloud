import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { ok } from "@k2b/stdlib";
import { z } from "zod";
import { registerSsrTestPlugin } from "../../../ui/test/ssr-test-plugin";
import { initializePlatform } from "../start";

// A real application against real services, while the test holds its NATS connection back.
// Its start hook, the last one before it registers, waits until the test writes a line, and so does its setup if asked.
const id = process.env.STALL_APP_ID ?? "registry-stall";
const report = (event: string, details = {}) => console.log(JSON.stringify({ event, ...details }));
const lines = createInterface({ input: Readable.from(Bun.stdin.stream()) })[Symbol.asyncIterator]();

registerSsrTestPlugin({ dev: true, rootDir: process.cwd() });
const { defineApp } = await import("./define-app");
const { defineCapabilities } = await import("../contracts/capabilities");
await initializePlatform({ appId: id, source: "env" });
const app = defineApp({
  id,
  name: "Registry stall",
  icon: "box",
  description: "Start and work while the registry does not answer",
  baseUrl: `http://${id}.test:3000`,
  routes: [`/api/${id}`],
});
const started = await app.start({
  fetch: () => new Response("application"),
  capabilities: defineCapabilities({
    protocolVersion: 2,
    types: { item: { title: "Item", description: "One test item.", reader: "get" } },
    queries: {
      get: {
        title: "Get item",
        description: "Loads one item by its stable id.",
        input: z.object({ id: z.string().max(100).describe("Stable item id.") }).strict(),
        data: z.object({ id: z.string() }).strict(),
        openWorld: false,
        run: async (input) => ok({ data: { id: input.id }, refs: [{ type: `${id}.item`, id: input.id }] }),
      },
    },
  }),
  lifecycle: {
    setup: async () => {
      if (!process.env.STALL_IN_SETUP) return;
      report("in-setup");
      await lines.next();
    },
    start: async () => {
      report("before-registration");
      await lines.next();
    },
  },
});
const server = Bun.serve({ ...started, port: 0 });
report("listening", { url: server.url.href });
