import { Hono } from "hono";
import { registerSsrTestPlugin } from "../../../ui/test/ssr-test-plugin";
import { initializePlatform } from "../start";
import { createSql } from "./clients";

registerSsrTestPlugin({ dev: true, rootDir: process.cwd() });
const { defineApp } = await import("../_internal/define-app");
await initializePlatform({ appId: "pool-admission-test", source: "env" });
const pool = createSql({ max: 1 });
let lease: Awaited<ReturnType<typeof pool.reserve>> | undefined = await pool.reserve();
const release = () => {
  lease?.release();
  lease = undefined;
};
const app = defineApp({
  id: "pool-admission-test",
  name: "Pool admission test",
  icon: "box",
  description: "Request acquisition regression",
  baseUrl: "http://pool-admission.test:3000",
  routes: ["/api/pool-admission", "/app/pool-admission"],
});
const router = new Hono()
  .onError(() => new Response("nested error", { status: 500 }))
  .get("/release", (c) => {
    release();
    return c.text("released");
  })
  .get("*", async (c) => c.json(await pool`SELECT 42 AS answer`));
const started = await app.start({
  fetch: router.fetch,
  lifecycle: {
    stop: async () => {
      release();
      await pool.close({ timeout: 0 });
    },
  },
});
process.on("SIGTERM", release);
const server = Bun.serve({ ...started, port: 0 });
console.log(JSON.stringify({ event: "listening", url: server.url.href }));
