import { websocket } from "hono/bun";
import apiRoutes from "./api";
import { gridsCapabilities } from "./capabilities";
import { app } from "./config";
import { migrate } from "./migrate";
import { gridsRouter } from "./router";
import { gridsRuntime } from "./runtime";
import { gridsService } from "./service";

const result = await app.start({
  capabilities: gridsCapabilities,
  fetch: gridsRouter.fetch,
  openapi: apiRoutes,
  lifecycle: {
    setup: async () => {
      await migrate();
    },
    start: gridsRuntime.start,
    stop: gridsRuntime.stop,
  },
});

export default { ...result, websocket };

export type { ApiType } from "./api";
// The old Grids service stays exported until its code is deleted; the repository rule asks for it while src/service exists.
export { gridsService as service };
