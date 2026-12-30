import { startPlatform } from "@k2b/cloud/start";

/** Core with its real start and setup, which nothing but the process itself catches, like `server.js` in the image. */
await startPlatform({
  appId: "core",
  source: "env",
  load: async () => {
    const { app } = await import("../src/config");
    const { runCoreSetup } = await import("../src/runtime-helpers");
    return app.start({ fetch: () => new Response("core"), lifecycle: { setup: runCoreSetup } });
  },
});
