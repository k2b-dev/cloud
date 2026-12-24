import { type AuthContext, auth, middleware, rateLimit } from "@k2b/cloud/server";
import type { Context } from "hono";
import { Hono } from "hono";
import { handleS3SessionRequest } from "../service/s3-sessions";

/**
 * The upload session URL a browser receives for S3 storage. It speaks Filegate's session protocol; the sealed lease in
 * the path is the only credential, so these routes answer before the role check.
 */
const sessionRoute = (summary: string) => middleware.openapi({ summary: `${summary} (upload lease in the path)`, security: [] });
const answer = (c: Context<AuthContext>) => handleS3SessionRequest(c.req.param("token") ?? "", c.req.raw);
export const s3SessionApi = new Hono<AuthContext>()
  .use("*", rateLimit({ keyBy: "ip", limitPerSecond: 20, windowSecs: 60 }))
  .use("*", auth.requireRole("*"))
  .get("/:token", sessionRoute("Read an upload session's status or its received segments"), answer)
  .put("/:token", sessionRoute("Store one segment of an upload session"), answer)
  .delete("/:token", sessionRoute("End an upload session"), answer);
