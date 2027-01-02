import { type AuthContext, auth } from "@k2b/cloud/server";
import type { Context } from "hono";
import { canReadMetrics } from "./accounts";
import { getMetricsSnapshot } from "./service";

export const metricsEndpoint = async (c: Context<AuthContext>): Promise<Response> => {
  // This route also answers when nobody is signed in, and only a signed-in request has an authority.
  if (!c.get("actor")) return c.text("Authentication required\n", 401);
  if (!canReadMetrics(auth.getAuthority(c))) return c.text("Insufficient permissions\n", 403);

  const snapshot = await getMetricsSnapshot();
  c.header("Content-Type", "text/plain; version=0.0.4; charset=utf-8");
  c.header("Cache-Control", "no-store");
  return c.body(snapshot.text);
};
