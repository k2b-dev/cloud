import { CAPABILITY_RESOURCE_COLORS, ErrorResponseSchema, PrincipalSchema } from "@k2b/cloud/contracts";
import {
  type AuthContext,
  auth,
  getLocale,
  getTimeZone,
  jsonResponse,
  REQUEST_IDLE_TIMEOUT_SECONDS,
  respond,
  setRequestTimeout,
} from "@k2b/cloud/server";
import { logger } from "@k2b/cloud/services";
import { err, fail, ok } from "@k2b/stdlib";
import { Hono } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import {
  BaseAccessEntrySchema,
  baseCaller,
  baseMissing,
  grantBaseAccess,
  listBaseAccess,
  memberBase,
  requireBase,
  revokeBaseAccess,
  updateBaseAccess,
} from "../v2/access";
import { createBase, deleteBase, getBase, isBaseIcon, listBases, restoreBackup, updateBase } from "../v2/bases";
import { BASE_CREATE_MS } from "../v2/create-budget";
import { setGroups } from "../v2/tables";
import { installTemplateCode } from "../v2/templates/code";
import { AVAILABLE_TEMPLATE_IDS, templateSummaries } from "../v2/templates/summaries";
import v2RetentionApi from "./v2-retention";
import v2SqlApi from "./v2-sql";
import v2TablesApi from "./v2-tables";
import { v } from "./validator";

const Level = z.enum(["read", "write", "admin"]);
const PersonSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(["user", "group", "code", "service_account"]),
  avatarHash: z.string().optional(),
});
const GroupSchema = z.object({
  name: z.string().trim().min(1).max(200),
  tables: z.array(z.string().regex(/^[a-z][a-z0-9_]{0,62}$/)).max(200),
});
const BaseSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  icon: z.string(),
  color: z.enum(CAPABILITY_RESOURCE_COLORS),
  permission: Level,
  schemaVersion: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
  tables: z.array(
    z.object({
      id: z.string().uuid().optional(),
      name: z.string(),
      label: z.string(),
      records: z.number(),
      createdSince: z.number().optional(),
      recordName: z.string().optional(),
      unfinalised: z.object({ records: z.number(), since: z.string() }).optional(),
      view: z.enum(["tiles", "calendar"]).optional(),
      changedAt: z.string().nullable(),
      changedBy: PersonSchema.nullable(),
    }),
  ),
  groups: z.array(GroupSchema),
  activity: z.array(
    z.object({
      at: z.string(),
      by: PersonSchema,
      table: z.string(),
      record: z.number(),
      op: z.enum(["insert", "update", "delete"]),
      title: z.string().optional(),
    }),
  ),
});
const BaseListSchema = z.array(BaseSchema.pick({ id: true, name: true, icon: true, color: true, updatedAt: true }));
const GroupsSchema = z.object({ version: z.number().int().min(0), groups: z.array(GroupSchema).max(50) }).strict();
const NameSchema = z.object({ name: z.string().min(1).max(200) });
const CreateSchema = NameSchema.extend({
  template: z.enum(AVAILABLE_TEMPLATE_IDS).optional(),
  examples: z.boolean().optional(),
});
/** Name, icon and colour of a base; each is optional, one is needed. */
const IdentitySchema = z
  .object({
    name: z.string().min(1).max(200).optional(),
    icon: z.string().max(40).refine(isBaseIcon, "An icon comes from Cloud's icon catalogue.").optional(),
    color: z.enum(CAPABILITY_RESOURCE_COLORS).optional(),
  })
  .strict()
  .refine((value) => value.name !== undefined || value.icon !== undefined || value.color !== undefined, "Name a change.");
const Id = z.object({ id: z.string().uuid() });
const AccessId = z.object({ id: z.string().uuid(), accessId: z.string().uuid() });
const errors = {
  400: jsonResponse(ErrorResponseSchema, "Invalid input"),
  403: jsonResponse(ErrorResponseSchema, "Forbidden"),
  404: jsonResponse(ErrorResponseSchema, "Not found"),
};
const BUSY = "With `retryable: true`, another change stopped this one and nothing was saved; send the request again";
const writeErrors = { ...errors, 409: jsonResponse(ErrorResponseSchema, BUSY) };
const grantErrors = {
  ...errors,
  409: jsonResponse(
    ErrorResponseSchema,
    `${BUSY}. \`CONFLICT\` without it: this own account of a person has an entry here that counts; change that entry`,
  ),
};
const lastManagerErrors = {
  ...errors,
  409: jsonResponse(
    ErrorResponseSchema,
    `${BUSY}. \`LAST_MANAGER\`: nobody would manage the base any more; give somebody else Manage first`,
  ),
};

const codeInstallFailed = (baseId: string, error: unknown) => {
  logger("grids:template-code").warn("Code installation failed; base kept", {
    baseId,
    code:
      error && typeof error === "object" && "code" in error && typeof error.code === "string"
        ? error.code
        : error instanceof Error
          ? error.name
          : "unknown",
    error,
  });
  return false;
};

/**
 * Grids v2 bases, mounted at `/api/grids/bases`.
 */
const v2BasesApi = new Hono<AuthContext>()
  .use(auth.requireRole("authenticated"))
  .get(
    "/",
    describeRoute({
      tags: ["Grids:Base"],
      summary: "List the bases the caller may read",
      responses: { 200: jsonResponse(BaseListSchema, "Bases, oldest first"), ...errors },
    }),
    v("query", z.object({ limit: z.coerce.number().int().min(1).max(1000).optional(), after: z.string().uuid().optional() })),
    async (c) => {
      const query = c.req.valid("query");
      return respond(c, await listBases(baseCaller(auth.getAuthority(c)), query));
    },
  )
  .post(
    "/",
    describeRoute({
      tags: ["Grids:Base"],
      summary: "Create a blank base or install a template, optionally with examples; the caller manages it",
      responses: {
        200: jsonResponse(BaseSchema, "The new base"),
        503: jsonResponse(ErrorResponseSchema, "Installation failed; try again"),
        ...writeErrors,
      },
    }),
    v("json", CreateSchema),
    async (c) => {
      const input = c.req.valid("json");
      // Allow the installation deadline and the final response read; keep the shared socket's ordinary timeout afterwards.
      if (input.template) setRequestTimeout(c, BASE_CREATE_MS / 1000);
      const started = performance.now();
      try {
        const created = await createBase(
          input,
          { ...baseCaller(auth.getAuthority(c)), locale: getLocale(c), timeZone: getTimeZone(c) },
          { signal: c.req.raw.signal },
        );
        // The base and its manager grant must exist before Core can authorize the owner.
        if (created.ok && input.template && templateSummaries(getLocale(c)).find((summary) => summary.id === input.template)?.code) {
          // Keep the ordinary idle budget for delivering the already-created base's response.
          const remaining = Math.floor(BASE_CREATE_MS - REQUEST_IDLE_TIMEOUT_SECONDS * 1000 - (performance.now() - started));
          if (remaining > 0) {
            const signal = AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(remaining)]);
            await installTemplateCode(c, created.data.id, created.data.name, signal).catch((error) =>
              codeInstallFailed(created.data.id, error),
            );
          } else codeInstallFailed(created.data.id, new DOMException("No request budget remains for Code installation", "TimeoutError"));
        }
        return respond(c, created);
      } finally {
        if (input.template) setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_SECONDS);
      }
    },
  )
  .post(
    "/:id/template-code",
    auth.requireOAuthScope("write", "admin"),
    describeRoute({
      tags: ["Grids:Base"],
      summary: "Retry installing stored inactive Code for the base",
      responses: {
        200: jsonResponse(z.object({ installed: z.literal(true) }), "Code saved; approval and activation remain explicit"),
        503: jsonResponse(ErrorResponseSchema, "Code was not saved; base and existing Code were kept"),
        ...errors,
      },
    }),
    v("param", Id),
    async (c) => {
      const base = await getBase(c.req.valid("param").id, baseCaller(auth.getAuthority(c)));
      if (!base.ok) return respond(c, base);
      if (base.data.permission !== "admin") return respond(c, fail(err.forbidden("Manage required.")));
      setRequestTimeout(c, BASE_CREATE_MS / 1000);
      try {
        const signal = AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(BASE_CREATE_MS - REQUEST_IDLE_TIMEOUT_SECONDS * 1000)]);
        const installed = await installTemplateCode(c, base.data.id, base.data.name, signal).catch((error) =>
          codeInstallFailed(base.data.id, error),
        );
        return installed
          ? c.json({ installed: true as const })
          : respond(c, fail(err.unavailable("Code could not be installed. Existing Code was kept.")));
      } finally {
        setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_SECONDS);
      }
    },
  )
  .get(
    "/:id",
    describeRoute({
      tags: ["Grids:Base"],
      summary: "Read one base with its tables; `since` adds how many records each table gained since then",
      responses: { 200: jsonResponse(BaseSchema, "The base"), ...errors },
    }),
    v("param", Id),
    v("query", z.object({ since: z.string().datetime({ offset: true }).optional() })),
    async (c) => respond(c, await getBase(c.req.valid("param").id, baseCaller(auth.getAuthority(c)), c.req.valid("query"))),
  )
  .patch(
    "/:id",
    describeRoute({
      tags: ["Grids:Base"],
      summary: "Change a base's name, icon or colour (Manage)",
      responses: { 200: jsonResponse(BaseSchema, "The base"), ...writeErrors },
    }),
    v("param", Id),
    v("json", IdentitySchema),
    async (c) => respond(c, await updateBase(c.req.valid("param").id, c.req.valid("json"), baseCaller(auth.getAuthority(c)))),
  )
  .delete(
    "/:id",
    describeRoute({
      tags: ["Grids:Base"],
      summary: "Move a base and its records to the trash (Manage)",
      responses: { 200: jsonResponse(z.null(), "Moved to trash"), ...writeErrors },
    }),
    v("param", Id),
    async (c) => respond(c, await deleteBase(c.req.valid("param").id, baseCaller(auth.getAuthority(c)))),
  )
  .put(
    "/:id/groups",
    describeRoute({
      tags: ["Grids:Base"],
      summary: "Replace the table groups of the base's navigation (Manage)",
      responses: {
        200: jsonResponse(z.object({ schemaVersion: z.number(), groups: z.array(GroupSchema) }), "The groups"),
        ...errors,
        409: jsonResponse(
          ErrorResponseSchema,
          "The schema changed meanwhile; read it again. With `retryable`, another change stopped this one and nothing was saved; send it again",
        ),
      },
    }),
    v("param", Id),
    v("json", GroupsSchema),
    async (c) => respond(c, await setGroups(c.req.valid("param").id, c.req.valid("json"), baseCaller(auth.getAuthority(c)))),
  )
  .post(
    "/:id/restore",
    describeRoute({
      tags: ["Grids:Base"],
      summary: "Bring back the newest schema backup after checking holds and destruction state (Manage)",
      responses: {
        200: jsonResponse(z.object({ schemaVersion: z.number() }), "The base's version after the restore"),
        ...errors,
        409: jsonResponse(
          ErrorResponseSchema,
          "Changed version, Hold, destruction state, BASE_STORAGE_QUOTA or another change in the way (`retryable`); resolve the reason and retry",
        ),
      },
    }),
    v("param", Id),
    v("json", z.object({ version: z.number().int().min(0), before: z.number().int().min(1) }).strict()),
    async (c) => respond(c, await restoreBackup(c.req.valid("param").id, c.req.valid("json"), baseCaller(auth.getAuthority(c)))),
  )
  .get(
    "/:id/access",
    describeRoute({
      tags: ["Grids:Base"],
      summary: "Who has access; everyone with access of their own may read it",
      responses: { 200: jsonResponse(z.array(BaseAccessEntrySchema), "Grants"), ...errors },
    }),
    v("param", Id),
    async (c) => {
      const caller = baseCaller(auth.getAuthority(c));
      const { id } = c.req.valid("param");
      const access = await requireBase(id, caller, "read", undefined, memberBase);
      if (!access?.id) return respond(c, baseMissing(getLocale(c)));
      return respond(c, ok(await listBaseAccess(access.id, undefined, getLocale(c))));
    },
  )
  .post(
    "/:id/access",
    describeRoute({
      tags: ["Grids:Base"],
      summary: "Grant access (Manage)",
      responses: { 200: jsonResponse(BaseAccessEntrySchema, "The grant"), ...grantErrors },
    }),
    v("param", Id),
    v("json", z.object({ principal: PrincipalSchema, permission: Level })),
    async (c) => {
      const body = c.req.valid("json");
      return respond(
        c,
        await grantBaseAccess({
          baseId: c.req.valid("param").id,
          principal: body.principal,
          permission: body.permission,
          caller: { ...baseCaller(auth.getAuthority(c)), locale: getLocale(c) },
        }),
      );
    },
  )
  .patch(
    "/:id/access/:accessId",
    describeRoute({
      tags: ["Grids:Base"],
      summary: "Change a grant (Manage)",
      responses: { 200: jsonResponse(z.null(), "Changed"), ...lastManagerErrors },
    }),
    v("param", AccessId),
    v("json", z.object({ permission: Level })),
    async (c) => {
      const { id, accessId } = c.req.valid("param");
      return respond(
        c,
        await updateBaseAccess({
          baseId: id,
          accessId,
          permission: c.req.valid("json").permission,
          caller: { ...baseCaller(auth.getAuthority(c)), locale: getLocale(c) },
        }),
      );
    },
  )
  .delete(
    "/:id/access/:accessId",
    describeRoute({
      tags: ["Grids:Base"],
      summary: "Revoke a grant (Manage)",
      responses: { 200: jsonResponse(z.null(), "Revoked"), ...lastManagerErrors },
    }),
    v("param", AccessId),
    async (c) => {
      const { id, accessId } = c.req.valid("param");
      return respond(
        c,
        await revokeBaseAccess({
          baseId: id,
          accessId,
          caller: { ...baseCaller(auth.getAuthority(c)), locale: getLocale(c) },
        }),
      );
    },
  )
  .route("/:id/retention", v2RetentionApi)
  .route("/:id/tables", v2TablesApi)
  .route("/:id/sql", v2SqlApi);

export default v2BasesApi;
