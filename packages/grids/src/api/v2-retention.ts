import { ErrorResponseSchema } from "@k2b/cloud/contracts";
import { type AuthContext, auth, jsonResponse, respond } from "@k2b/cloud/server";
import { type Context, Hono } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import { baseCaller } from "../v2/access";
import { reviewAuditImages, reviewRetainedCopies } from "../v2/content-destruction";
import { DestructionInputSchema, DestructionSchema } from "../v2/destruction-contracts";
import { cancelDestruction, createDestruction, getDestruction, reconcileDestructionItem, retryDestruction } from "../v2/destruction-jobs";
import { createHold, listHolds, readTableRetention, releaseHold, setRetentionPolicy } from "../v2/retention";
import {
  DestroyRecordsInputSchema,
  ExpiredRecordSchema,
  HoldInputSchema,
  HoldSchema,
  ReleaseHoldInputSchema,
  RetentionPolicyInputSchema,
  RetentionPolicySchema,
  RetentionTableSchema,
  ReviewedRecordSchema,
  SettingsRetentionSchema,
  TableRetentionSchema,
} from "../v2/retention-contracts";
import { destroyReviewedRecords, listExpiredRecords, readSettingsRetention } from "../v2/retention-review";
import { v } from "./validator";

const Id = z.object({ id: z.string().uuid() });
const Page = z
  .object({ after: z.string().min(1).max(512).optional(), limit: z.coerce.number().int().min(1).max(1000).optional() })
  .strict();
const info = (summary: string, schema: z.ZodType) =>
  describeRoute({
    tags: ["Grids:Retention"],
    summary,
    responses: {
      200: jsonResponse(schema, "Result"),
      400: jsonResponse(ErrorResponseSchema, "Invalid table, selection, hold, reason or cursor"),
      401: jsonResponse(ErrorResponseSchema, "Authentication required"),
      403: jsonResponse(ErrorResponseSchema, "Read to list; base Manage to change periods, set/release holds or destroy drafts"),
      404: jsonResponse(ErrorResponseSchema, "Not visible, not found, or preview disabled"),
      409: jsonResponse(
        ErrorResponseSchema,
        "Changed generation, hold ID conflict or PURGE_IN_PROGRESS; restart review, retry the removal or reconcile its job item",
      ),
      503: jsonResponse(ErrorResponseSchema, "Storage or guard unavailable; retry the same selection"),
    },
  });
const caller = (c: Context<AuthContext>) => baseCaller(auth.getAuthority(c));

/** Mounted under /bases/:id/retention, inheriting authentication. */
const v2RetentionApi = new Hono<AuthContext>()
  .get(
    "/copies",
    info(
      "Review retained copies; current content and the required backup cannot be selected (Manage)",
      z.object({
        generation: z.number(),
        entries: z.array(
          z.object({ object: z.string(), createdAt: z.string().nullable(), complete: z.boolean(), selectable: z.boolean() }),
        ),
        next: z.string().nullable(),
      }),
    ),
    v("param", Id),
    v("query", z.object({ after: z.string().max(512).optional() }).strict()),
    async (c) => respond(c, await reviewRetainedCopies(c.req.valid("param").id, caller(c), c.req.valid("query").after)),
  )
  .get(
    "/audit-images",
    info(
      "Review audit-image identities and superseding events without returning content (Manage)",
      z.object({
        generation: z.number(),
        schemaVersion: z.number(),
        complete: z.boolean(),
        binding: z.string(),
        throughAuditId: z.number(),
        next: z.number().nullable(),
        entries: z.array(
          z.object({
            auditId: z.number(),
            table: z.string(),
            tableId: z.string().nullable(),
            recordId: z.number(),
            at: z.string(),
            operation: z.string(),
            images: z.object({ before: z.boolean(), after: z.boolean() }),
            successor: z.object({ auditId: z.number(), at: z.string(), operation: z.string() }).nullable(),
          }),
        ),
      }),
    ),
    v("param", Id),
    v(
      "query",
      z
        .object({
          after: z.coerce.number().int().nonnegative().optional(),
          throughAuditId: z.coerce.number().int().nonnegative().optional(),
          binding: z.string().max(1_048_576).optional(),
        })
        .strict(),
    ),
    async (c) => respond(c, await reviewAuditImages(c.req.valid("param").id, caller(c), c.req.valid("query"))),
  )
  .post(
    "/jobs",
    info("Queue up to 20 explicitly reviewed row, audit-image or retained-copy targets (Manage)", DestructionSchema),
    v("param", Id),
    v("json", DestructionInputSchema),
    async (c) => respond(c, await createDestruction(c.req.valid("param").id, c.req.valid("json"), caller(c))),
  )
  .get(
    "/jobs/:jobId",
    info("Read the durable per-item destruction result (Manage)", DestructionSchema),
    v("param", Id.extend({ jobId: z.uuid() })),
    async (c) => {
      const { id, jobId } = c.req.valid("param");
      return respond(c, await getDestruction(id, jobId, caller(c)));
    },
  )
  .post(
    "/jobs/:jobId/cancel",
    info("Stop new destruction steps and fence in-flight claims (Manage)", DestructionSchema),
    v("param", Id.extend({ jobId: z.uuid() })),
    async (c) => {
      const { id, jobId } = c.req.valid("param");
      return respond(c, await cancelDestruction(id, jobId, caller(c)));
    },
  )
  .post(
    "/jobs/:jobId/items/:index/reconcile",
    info(
      "Resolve a terminal content item from archive or receipts and required storage completion; no logical destruction (Manage)",
      DestructionSchema,
    ),
    v("param", Id.extend({ jobId: z.uuid(), index: z.coerce.number().int().min(0).max(19) })),
    async (c) => {
      const { id, jobId, index } = c.req.valid("param");
      return respond(c, await reconcileDestructionItem(id, jobId, index, caller(c)));
    },
  )
  .post(
    "/jobs/:jobId/retry",
    info("Retry the exact unfinished selection as its confirming identity (Manage)", DestructionSchema),
    v("param", Id.extend({ jobId: z.uuid() })),
    async (c) => {
      const { id, jobId } = c.req.valid("param");
      return respond(c, await retryDestruction(id, jobId, caller(c)));
    },
  )
  .get(
    "/tables/:table/policy",
    info("Read the current table incarnation and its record retention period (Read)", TableRetentionSchema),
    v("param", Id.extend({ table: RetentionTableSchema })),
    async (c) => {
      const { id, table } = c.req.valid("param");
      return respond(c, await readTableRetention(id, table, caller(c)));
    },
  )
  .put(
    "/tables/:table/policy",
    describeRoute({
      tags: ["Grids:Retention"],
      summary: "Set or clear a table's record retention period (base Manage)",
      description:
        "Supply the current tableId and policy revision (0 before the first policy). minimumDays is 1–36500, or null to clear the period. " +
        "Clearing blocks draft removal; it never means zero days. Periods start at the draft's deletion time, never erase automatically, " +
        "and do not apply to audit images or finalised records. An active hold continues to prevent removal.",
      responses: {
        200: jsonResponse(RetentionPolicySchema.nullable(), "The saved policy; null if an absent policy was left cleared"),
        400: jsonResponse(ErrorResponseSchema, "Invalid period, table identity or revision"),
        401: jsonResponse(ErrorResponseSchema, "Authentication required"),
        403: jsonResponse(ErrorResponseSchema, "Base Manage required"),
        404: jsonResponse(ErrorResponseSchema, "Base or table not visible, missing or in trash; preview disabled"),
        409: jsonResponse(ErrorResponseSchema, "Policy revision or table incarnation changed; read again"),
        503: jsonResponse(ErrorResponseSchema, "Table identity unavailable; no policy was changed"),
      },
    }),
    v("param", Id.extend({ table: RetentionTableSchema })),
    v("json", RetentionPolicyInputSchema),
    async (c) => {
      const { id, table } = c.req.valid("param");
      return respond(c, await setRetentionPolicy(id, table, c.req.valid("json"), caller(c)));
    },
  )
  .get(
    "/holds",
    info(
      "List base and table preservation holds (Read), using an exclusive cursor",
      z.object({ entries: z.array(HoldSchema), next: z.string().nullable() }),
    ),
    v("param", Id),
    v("query", Page.extend({ status: z.enum(["all", "active", "released"]).optional(), tableId: z.string().uuid().optional() })),
    async (c) => respond(c, await listHolds(c.req.valid("param").id, c.req.valid("query"), caller(c))),
  )
  .post(
    "/holds",
    info("Set a preservation hold with a repeatable caller-chosen UUID (base Manage)", HoldSchema),
    v("param", Id),
    v("json", HoldInputSchema),
    async (c) => respond(c, await createHold(c.req.valid("param").id, c.req.valid("json"), caller(c))),
  )
  .delete(
    "/holds/:holdId",
    info("Release a preservation hold, preserving its history (base Manage)", HoldSchema),
    v("param", Id.extend({ holdId: z.string().uuid() })),
    v("json", ReleaseHoldInputSchema),
    async (c) => {
      const { id, holdId } = c.req.valid("param");
      return respond(c, await releaseHold(id, holdId, c.req.valid("json"), caller(c)));
    },
  )
  .get(
    "/summary",
    info(
      "What a base keeps and what holds it, and the count of its drafts past their period (Read), as its settings show them",
      SettingsRetentionSchema,
    ),
    v("param", Id),
    async (c) => respond(c, await readSettingsRetention(c.req.valid("param").id, caller(c))),
  )
  .get(
    "/records",
    info(
      "Review expired draft records across a base (Read); held drafts remain visible",
      z.object({
        generation: z.number().int().nonnegative(),
        entries: z.array(ExpiredRecordSchema),
        next: z.string().nullable(),
        records: z
          .number()
          .int()
          .nonnegative()
          .max(1001)
          .describe("Expired drafts in the whole review, as the first page counted them; 1001 means more than 1,000"),
        held: z.number().int().nonnegative().max(1001).describe("How many of them a hold keeps; 1001 means more than 1,000"),
      }),
    ),
    v("param", Id),
    v("query", Page),
    async (c) => respond(c, await listExpiredRecords(c.req.valid("param").id, c.req.valid("query"), caller(c))),
  )
  .post(
    "/destroy",
    describeRoute({
      tags: ["Grids:Retention"],
      summary: "Remove up to 20 reviewed drafts from trash (base Manage); audit images and backups remain",
      description:
        "Items commit independently and are safely replayable with the same generation, tableId, deletionId and revision. " +
        "HTTP 200 contains each item's outcome. PURGE_HELD, RETENTION_PENDING and RETENTION_POLICY_REQUIRED refuse an item with 409; " +
        "RECORD_CHANGED requires a fresh review. PURGE_GUARD_UNAVAILABLE (503) refuses destruction. " +
        "No new item starts after cancellation, an unexpected item failure or the existing 30-second storage budget; " +
        "unexpected failures are logged and the affected and remaining items return 503 and can be retried.",
      responses: {
        200: jsonResponse(
          z.object({
            entries: z.array(
              ReviewedRecordSchema.extend({
                result: z.discriminatedUnion("ok", [
                  z.object({ ok: z.literal(true) }),
                  z.object({
                    ok: z.literal(false),
                    error: ErrorResponseSchema.extend({ status: z.number() }),
                  }),
                ]),
              }),
            ),
          }),
          "Per-item outcomes; inspect every result",
        ),
        400: jsonResponse(ErrorResponseSchema, "Invalid selection; provide 1–20 reviewed items"),
        401: jsonResponse(ErrorResponseSchema, "Authentication required"),
        403: jsonResponse(ErrorResponseSchema, "Base Manage required"),
        404: jsonResponse(ErrorResponseSchema, "Base not visible or preview disabled"),
      },
    }),
    v("param", Id),
    v("json", DestroyRecordsInputSchema),
    async (c) => respond(c, await destroyReviewedRecords(c.req.valid("param").id, c.req.valid("json"), caller(c), c.req.raw.signal)),
  );

export default v2RetentionApi;
