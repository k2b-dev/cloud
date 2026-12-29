import { type AuthContext, auth, clientIp, clientIpBucket, middleware, rateLimit } from "@k2b/cloud/server";
import type { Context } from "hono";
import { Hono } from "hono";
import { handleS3SessionRequest, isValidS3Lease } from "../service/s3-sessions";

/**
 * The upload session URL a browser receives for S3 storage. It speaks Filegate's session protocol; the sealed lease in
 * the path is the only credential, so these routes answer before the role check.
 */
const sessionRoute = (summary: string) => middleware.openapi({ summary: `${summary} (upload lease in the path)`, security: [] });
const answer = (c: Context<AuthContext>) =>
  handleS3SessionRequest(c.req.param("token") ?? "", c.req.raw, undefined, clientIpBucket(clientIp(c)));
/** 20 requests in 60 seconds for each address, for requests without a valid lease. */
const strangers = rateLimit({ keyBy: "ip", limitPerSecond: 20, windowSecs: 60 });
export const s3SessionApi = new Hono<AuthContext>()
  // A large file takes a request for every 8 MiB, and many people share one address. So a request with a valid lease
  // counts against its own upload, in the service. The lease is opened without the database.
  .use("*", (c, next) => (isValidS3Lease(c.req.path.split("/").at(-1) ?? "") ? next() : strangers(c, next)))
  .use("*", auth.requireRole("*"))
  .get("/:token", sessionRoute("Read an upload session's status or its received segments"), answer)
  .put("/:token", sessionRoute("Store one segment of an upload session"), answer)
  .delete("/:token", sessionRoute("End an upload session"), answer);
