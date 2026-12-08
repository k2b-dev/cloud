import { ErrorResponseSchema } from "@k2b/cloud/contracts";
import { type AuthContext, auth, jsonResponse, respond } from "@k2b/cloud/server";
import { Hono, type MiddlewareHandler } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import { getBaseBackupUsage } from "../v2/bases";
import { v } from "./validator";

/** What a Cloud administrator reads about a base without a grant on it, under `/api/grids/admin/v2`. */
export const createV2AdminApi = (deps: { requireAdmin?: MiddlewareHandler<AuthContext> } = {}) =>
  new Hono<AuthContext>().use(deps.requireAdmin ?? auth.requireRole("admin")).get(
    "/bases/:baseId/backup-usage",
    describeRoute({
      tags: ["Grids:Admin"],
      summary: "Inspect retained Grids base copies and storage as a Cloud administrator",
      responses: {
        200: jsonResponse(
          z.object({
            backupCopies: z.number().int().nonnegative(),
            backupCopiesComplete: z.boolean(),
            backupBytes: z.number().nonnegative(),
            backupBytesComplete: z.boolean(),
            activeHolds: z.number().int().nonnegative(),
            maxObjects: z.number().int().positive(),
          }),
          "Bounded copy inventory; incomplete values are lower bounds",
        ),
        400: jsonResponse(ErrorResponseSchema, "Invalid base ID"),
        403: jsonResponse(ErrorResponseSchema, "Cloud administrator required"),
        404: jsonResponse(ErrorResponseSchema, "Base not found"),
        503: jsonResponse(ErrorResponseSchema, "Storage is unavailable"),
      },
    }),
    v("param", z.object({ baseId: z.string().uuid() })),
    async (c) =>
      respond(
        c,
        await getBaseBackupUsage(c.req.valid("param").baseId, {
          actor: c.get("actor"),
          accessSubject: c.get("accessSubject"),
        }),
      ),
  );

export default createV2AdminApi();
