import { type AuthContext, getLocale, respond } from "@k2b/cloud/server";
import { ok } from "@k2b/stdlib";
import { Hono } from "hono";
import { gatewayOpsMessages } from "../../messages";
import { getMetricsSnapshot } from "./service";

export const metricsApiRoutes = new Hono<AuthContext>()
  .get("/snapshot", async (c) => {
    const snapshot = await getMetricsSnapshot();
    return respond(
      c,
      ok({
        generatedAt: snapshot.generatedAt,
        series: snapshot.series,
        collectors: snapshot.collectors,
      }),
    );
  })
  // An older `cld` still calls this path and shows the sentence, which names the command that took its place.
  .all("/tokens/*", (c) => c.json({ message: gatewayOpsMessages.resolve([getLocale(c)]).t.metricsTokensReplaced }, 410));

export type MetricsApiType = typeof metricsApiRoutes;
