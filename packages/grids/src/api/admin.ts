import { AccessEntrySchema, ErrorResponseSchema, GrantAccessSchema, PermissionLevelSchema } from "@k2b/cloud/contracts";
import { type AuthContext, auth, getLocale, jsonResponse, respond } from "@k2b/cloud/server";
import { Hono, type MiddlewareHandler } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import { ShortIdSchema } from "../contracts";
import { gridsService } from "../service";
import { projectPublicIds, resolvePublicId } from "../service/public-resources";
import { getRecordEventDeliveryFailure } from "../service/record-event-delivery-failures";
import { getBaseBackupUsage } from "../v2/bases";
import { validateAccessLevelForResource } from "./access";
import { apiMessages } from "./messages";
import { currentActorUserId, gateAt } from "./permissions";
import { v } from "./validator";

const ScopedAccessEntrySchema = AccessEntrySchema.extend({
  resourceType: z.enum(["base", "customApp"]),
  resourceId: ShortIdSchema,
  resourceName: z.string(),
  tableId: ShortIdSchema.nullable(),
  tableName: z.string().nullable(),
});
const ScopedAccessListSchema = z.array(ScopedAccessEntrySchema);
const UpdateLevelSchema = z.object({ permission: PermissionLevelSchema });

type AdminApiDeps = {
  requireAdmin?: MiddlewareHandler<AuthContext>;
  resolvePublicId?: typeof resolvePublicId;
  projectPublicIds?: typeof projectPublicIds;
  getRecordEventFailure?: typeof getRecordEventDeliveryFailure;
};

export const createAdminApi = (deps: AdminApiDeps = {}) => {
  const requireAdmin = deps.requireAdmin ?? auth.requireRole("admin");
  const resolve = deps.resolvePublicId ?? resolvePublicId;
  const project = deps.projectPublicIds ?? projectPublicIds;

  const resolveBase = async (publicId: string): Promise<string | null> => {
    const parsed = ShortIdSchema.safeParse(publicId);
    return parsed.success ? resolve("base", parsed.data) : null;
  };

  const toPublicScopedEntries = async (entries: Awaited<ReturnType<typeof gridsService.access.listForBaseTree>>) => {
    const baseIds = entries.filter((entry) => entry.resourceType === "base").map((entry) => entry.resourceId);
    const customAppIds = entries.filter((entry) => entry.resourceType === "customApp").map((entry) => entry.resourceId);
    const tableIds = entries.flatMap((entry) => (entry.tableId ? [entry.tableId] : []));
    const [bases, customApps, tables] = await Promise.all([
      project("base", baseIds),
      project("customApp", customAppIds),
      project("table", tableIds),
    ]);
    return entries.map((entry) => {
      const resourceId = (entry.resourceType === "base" ? bases : customApps).get(entry.resourceId);
      const tableId = entry.tableId ? tables.get(entry.tableId) : null;
      if (!resourceId || (entry.tableId && !tableId)) throw new Error(`Cannot project access resource ${entry.resourceId}`);
      return { ...entry, resourceId, tableId };
    });
  };

  return new Hono<AuthContext>()
    .use(requireAdmin)
    .get(
      "/v2/bases/:baseId/backup-usage",
      describeRoute({
        tags: ["Grids:Admin"],
        summary: "Inspect retained Grids v2 base copies and storage as a Cloud administrator",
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
          403: jsonResponse(ErrorResponseSchema, "Cloud administrator required"),
          404: jsonResponse(ErrorResponseSchema, "Base not found"),
          409: jsonResponse(ErrorResponseSchema, "Base is busy; retry inspection"),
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
    )
    .get(
      "/bases/:baseId/record-event-failures",
      describeRoute({
        tags: ["Grids:Admin"],
        summary: "List retained record event failures as platform admin",
        responses: {
          200: jsonResponse(
            z.object({
              items: z.array(
                z.object({
                  id: z.string().uuid(),
                  consumerGroup: z.string(),
                  eventId: z.string(),
                  error: z.string(),
                  attempts: z.number().int(),
                  status: z.enum(["retrying", "dead"]),
                  deadAt: z.string().nullable(),
                }),
              ),
              nextOffset: z.number().int().nullable(),
            }),
            "Bounded failure page without retained event payloads",
          ),
          403: jsonResponse(ErrorResponseSchema, "Platform admin required"),
          404: jsonResponse(ErrorResponseSchema, "Base not found"),
        },
      }),
      v("param", z.object({ baseId: ShortIdSchema })),
      v(
        "query",
        z
          .object({
            offset: z.coerce
              .number()
              .int()
              .min(0)
              .max(Number.MAX_SAFE_INTEGER - 101)
              .default(0),
          })
          .strict(),
      ),
      async (c) => {
        const baseId = await resolveBase(c.req.valid("param").baseId);
        if (!baseId || !(await gridsService.base.get(baseId))) return c.json({ message: apiMessages(c).baseNotFound }, 404);
        const { offset } = c.req.valid("query");
        const failures = await gridsService.workflow.runtime.listRecordEventFailures(baseId, 101, offset);
        return c.json({
          items: failures.slice(0, 100).map(({ baseId: _baseId, payload: _payload, ...failure }) => failure),
          nextOffset: failures.length > 100 ? offset + 100 : null,
        });
      },
    )
    .post(
      "/bases/:baseId/record-event-failures/:failureId/replay",
      describeRoute({
        tags: ["Grids:Admin"],
        summary: "Replay a retained stopped record event as platform admin",
        responses: {
          202: jsonResponse(z.object({ accepted: z.literal(true) }), "Replay accepted"),
          400: jsonResponse(ErrorResponseSchema, "Invalid input"),
          403: jsonResponse(ErrorResponseSchema, "Admin access required"),
          404: jsonResponse(ErrorResponseSchema, "Base or retained event not found"),
          409: jsonResponse(ErrorResponseSchema, "Event is still retrying or cannot be replayed"),
        },
      }),
      v("param", z.object({ baseId: ShortIdSchema, failureId: z.string().uuid() })),
      v("json", z.object({}).strict()),
      async (c) => {
        const baseId = await resolveBase(c.req.valid("param").baseId);
        if (!baseId || !(await gridsService.base.get(baseId))) return c.json({ message: apiMessages(c).baseNotFound }, 404);
        const failureId = c.req.valid("param").failureId;
        const failure = await (deps.getRecordEventFailure ?? getRecordEventDeliveryFailure)(baseId, failureId);
        if (!failure) return c.json({ message: apiMessages(c).recordEventFailureNotFound }, 404);
        if (failure.status !== "dead" || !(await gridsService.workflow.runtime.replayRecordEventFailure(baseId, failureId))) {
          return c.json({ message: apiMessages(c).recordEventReplayUnavailable }, 409);
        }
        return c.json({ accepted: true as const }, 202);
      },
    )

    .get(
      "/bases/:baseId/access",
      describeRoute({
        tags: ["Grids:Admin"],
        summary: "List base and Grids App ACL entries as platform admin",
        responses: {
          200: jsonResponse(ScopedAccessListSchema, "Entries"),
          404: jsonResponse(ErrorResponseSchema, "Not found"),
        },
      }),
      async (c) => {
        const baseId = await resolveBase(c.req.param("baseId")!);
        if (!baseId) return c.json({ message: apiMessages(c).baseNotFound }, 404);
        const base = await gridsService.base.get(baseId);
        if (!base) return c.json({ message: apiMessages(c).baseNotFound }, 404);
        const access = await gateAt(c, { baseId }, "read");
        return c.json(await toPublicScopedEntries(await gridsService.access.listForBaseTree(baseId, access.ok ? access.data : "none")));
      },
    )

    .post(
      "/bases/:baseId/access",
      describeRoute({
        tags: ["Grids:Admin"],
        summary: "Grant base access as platform admin",
        responses: {
          201: jsonResponse(AccessEntrySchema, "Created"),
          404: jsonResponse(ErrorResponseSchema, "Not found"),
        },
      }),
      v("json", GrantAccessSchema),
      async (c) => {
        const baseId = await resolveBase(c.req.param("baseId")!);
        if (!baseId) return c.json({ message: apiMessages(c).baseNotFound }, 404);
        const base = await gridsService.base.get(baseId);
        if (!base) return c.json({ message: apiMessages(c).baseNotFound }, 404);
        const result = await gridsService.access.grant({
          resourceType: "base",
          resourceId: baseId,
          actorId: currentActorUserId(c),
          locale: getLocale(c),
          ...c.req.valid("json"),
        });
        if (!result.ok) return respond(c, () => Promise.resolve(result));
        const access = await gateAt(c, { baseId }, "read");
        const created = (await gridsService.access.listForBase(baseId, access.ok ? access.data : "none")).find(
          (entry) => entry.id === result.data.accessId,
        );
        if (!created) return c.json({ message: apiMessages(c).createdAccessEntryNotFound }, 500);
        return c.json(created, 201);
      },
    )

    .patch(
      "/bases/:baseId/access/:accessId",
      describeRoute({
        tags: ["Grids:Admin"],
        summary: "Update base access as platform admin",
        responses: {
          204: { description: "OK" },
          404: jsonResponse(ErrorResponseSchema, "Not found"),
          409: jsonResponse(ErrorResponseSchema, "The base would be left without a manager"),
        },
      }),
      v("json", UpdateLevelSchema),
      async (c) => {
        const baseId = await resolveBase(c.req.param("baseId")!);
        if (!baseId) return c.json({ message: apiMessages(c).baseNotFound }, 404);
        const accessId = c.req.param("accessId")!;
        const binding = await gridsService.access.resolveBinding(accessId);
        if (!binding || binding.baseId !== baseId) {
          return c.json({ message: apiMessages(c).accessEntryNotFound }, 404);
        }
        const { permission } = c.req.valid("json");
        const validationError = validateAccessLevelForResource(binding.resourceType, permission);
        if (validationError) return c.json({ message: validationError }, 400);
        const result = await gridsService.access.updateLevel(accessId, permission, currentActorUserId(c), undefined, getLocale(c));
        if (!result.ok) return respond(c, result);
        return c.body(null, 204);
      },
    )

    .delete(
      "/bases/:baseId/access/:accessId",
      describeRoute({
        tags: ["Grids:Admin"],
        summary: "Revoke base access as platform admin",
        responses: {
          204: { description: "Revoked" },
          404: jsonResponse(ErrorResponseSchema, "Not found"),
          409: jsonResponse(ErrorResponseSchema, "The base would be left without a manager"),
        },
      }),
      async (c) => {
        const baseId = await resolveBase(c.req.param("baseId")!);
        if (!baseId) return c.json({ message: apiMessages(c).baseNotFound }, 404);
        const accessId = c.req.param("accessId")!;
        const binding = await gridsService.access.resolveBinding(accessId);
        if (!binding || binding.baseId !== baseId) {
          return c.json({ message: apiMessages(c).accessEntryNotFound }, 404);
        }
        const result = await gridsService.access.revoke(accessId, currentActorUserId(c), undefined, getLocale(c));
        if (!result.ok) return respond(c, result);
        return c.body(null, 204);
      },
    )

    .delete(
      "/bases/:baseId",
      describeRoute({
        tags: ["Grids:Admin"],
        summary: "Delete a base as platform admin",
        responses: {
          204: { description: "Deleted" },
          404: jsonResponse(ErrorResponseSchema, "Not found"),
        },
      }),
      async (c) => {
        const baseId = await resolveBase(c.req.param("baseId")!);
        if (!baseId) return c.json({ message: apiMessages(c).baseNotFound }, 404);
        const base = await gridsService.base.get(baseId);
        if (!base) return c.json({ message: apiMessages(c).baseNotFound }, 404);
        const result = await gridsService.base.remove(baseId, currentActorUserId(c), getLocale(c));
        if (!result.ok) return c.json({ message: result.error.message }, result.error.status);
        return c.body(null, 204);
      },
    );
};

export default createAdminApi();
