import { CAPABILITY_RESOURCE_COLORS, ErrorResponseSchema } from "@k2b/cloud/contracts";
import { type AuthContext, auth, jsonResponse, respond } from "@k2b/cloud/server";
import type { Result } from "@k2b/stdlib";
import { type Context, Hono } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import { baseCaller } from "../v2/access";
import { getTrashedBase, purgeBase, restoreTrashedBase } from "../v2/bases";
import { getTrashedRecord, listTrashedRecords, purgeRecord, type RecordRefusal, restoreRecord } from "../v2/records";
import { trashBasesPage } from "../v2/trash-views";
import { v } from "./validator";

const Person = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(["user", "group", "code", "service_account"]),
  avatarHash: z.string().optional(),
});
const Row = z.record(z.string(), z.unknown());
const Deletion = z.object({ deletionId: z.string().uuid(), deletedAt: z.string().datetime({ offset: true }), deletedBy: z.string() });
const Base = z.object({
  id: z.string().uuid(),
  name: z.string(),
  icon: z.string(),
  color: z.enum(CAPABILITY_RESOURCE_COLORS),
  updatedAt: z.string(),
});
const TrashedBase = z.object({
  base: Base,
  deletion: Deletion,
  permission: z.enum(["read", "write", "admin"]),
  purgeStartedAt: z.string().nullable(),
});
const TrashedRecord = z.object({
  record: Row,
  deletion: Deletion,
  people: z.record(z.string(), Person),
  purgeStartedAt: z.string().nullable(),
});
const Page = z.object({ after: z.string().max(512).optional(), limit: z.coerce.number().int().min(1).max(1000).optional() }).strict();
const Id = z.object({ id: z.string().uuid() });
const Table = Id.extend({ table: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/) });
const Record = Table.extend({ record: z.string().regex(/^[1-9][0-9]{0,15}$/) });
const Revision = z.object({ revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER) }).strict();
const BaseVersion = z.object({ deletionId: z.string().uuid() }).strict();
const errors = {
  400: jsonResponse(ErrorResponseSchema, "Invalid input or current rules refuse restoration"),
  401: jsonResponse(ErrorResponseSchema, "Authentication required"),
  403: jsonResponse(ErrorResponseSchema, "Read to list, Write to restore a draft, Manage for bases and permanent deletion"),
  404: jsonResponse(ErrorResponseSchema, "Not visible, not in trash, or preview disabled"),
  409: jsonResponse(
    ErrorResponseSchema.extend({ current: Row.optional(), details: z.record(z.string(), z.unknown()).optional() }),
    "Restore and permanent deletion: the revision or deletionId changed. Restore: permanent deletion has already started. Permanent deletion: a Hold or the retention period protects the entry, or, for a base, `PURGE_PENDING` (retry the same deletionId). Drafts: the base is being restored or the table's fields changed. With `retryable: true`, another change stopped this one and nothing was saved; send the request again. The routes that read trashed bases never answer this",
  ),
  503: jsonResponse(ErrorResponseSchema, "Storage or hold/retention guard unavailable; permanent deletion is refused without a guard"),
};
const info = (summary: string, schema: z.ZodType) =>
  describeRoute({ tags: ["Grids:Trash"], summary, responses: { 200: jsonResponse(schema, "Result"), ...errors } });
const caller = (c: Context<AuthContext>) => baseCaller(auth.getAuthority(c));
/** Preserve rule messages and conflict snapshots just as the normal record API does. */
const answer = <T>(c: Context<AuthContext>, result: Result<T, RecordRefusal>) =>
  !result.ok && (result.error.current || result.error.details)
    ? c.json(
        {
          message: result.error.message,
          code: result.error.code,
          ...(result.error.current ? { current: result.error.current } : {}),
          ...(result.error.details ? { details: result.error.details } : {}),
        },
        result.error.status,
      )
    : respond(c, result);

/** Dedicated explicit trash readers; ordinary base/record reads remain active-only. */
const v2TrashApi = new Hono<AuthContext>()
  .use(auth.requireRole("authenticated"))
  .get(
    "/bases",
    info(
      "List visible trashed bases (Read), using an exclusive cursor",
      z.object({ entries: z.array(TrashedBase), next: z.string().nullable(), people: z.record(z.string(), Person) }),
    ),
    v("query", Page),
    async (c) => respond(c, await trashBasesPage(caller(c), c.req.valid("query"))),
  )
  .get("/bases/:id", info("Read a trashed base (Read)", TrashedBase), v("param", Id), async (c) =>
    respond(c, await getTrashedBase(c.req.valid("param").id, caller(c))),
  )
  .post(
    "/bases/:id/restore",
    info("Restore a trashed base, distinct from backup restore (Manage)", Base.passthrough()),
    v("param", Id),
    v("json", BaseVersion),
    async (c) => respond(c, await restoreTrashedBase(c.req.valid("param").id, c.req.valid("json"), caller(c))),
  )
  .delete(
    "/bases/:id",
    info("Permanently delete a trashed base (Manage); retry PURGE_PENDING with the same deletionId", z.null()),
    v("param", Id),
    v("query", BaseVersion),
    async (c) => respond(c, await purgeBase(c.req.valid("param").id, c.req.valid("query"), caller(c))),
  )
  .get(
    "/bases/:id/tables/:table/records",
    info(
      "List trashed drafts in a base's selected table (Read), paginated",
      z.object({
        entries: z.array(TrashedRecord),
        next: z.string().nullable(),
        total: z.number().int().min(0).max(1000).describe("Count across all pages, capped at the platform pagination limit (1000)"),
        totalCapped: z.boolean().describe("True when more drafts exist than the reported total"),
      }),
    ),
    v("param", Table),
    v("query", Page),
    async (c) => {
      const { id, table } = c.req.valid("param");
      return answer(c, await listTrashedRecords(id, table, c.req.valid("query"), caller(c)));
    },
  )
  .get("/bases/:id/tables/:table/records/:record", info("Read a trashed draft (Read)", TrashedRecord), v("param", Record), async (c) => {
    const { id, table, record } = c.req.valid("param");
    return answer(c, await getTrashedRecord(id, table, record, caller(c)));
  })
  .post(
    "/bases/:id/tables/:table/records/:record/restore",
    info("Restore a draft after checking current rules (Write)", z.object({ record: Row })),
    v("param", Record),
    v("json", Revision),
    async (c) => {
      const { id, table, record } = c.req.valid("param");
      return answer(c, await restoreRecord(id, table, record, c.req.valid("json"), caller(c)));
    },
  )
  .delete(
    "/bases/:id/tables/:table/records/:record",
    info("Remove a draft from trash (Manage); historical audit images and backups remain", z.null()),
    v("param", Record),
    v("query", z.object({ revision: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER) }).strict()),
    async (c) => {
      const { id, table, record } = c.req.valid("param");
      return answer(c, await purgeRecord(id, table, record, c.req.valid("query"), caller(c)));
    },
  );

export default v2TrashApi;
