import { ErrorResponseSchema } from "@k2b/cloud/contracts";
import { type AuthContext, auth, jsonResponse, respond } from "@k2b/cloud/server";
import type { Result } from "@k2b/stdlib";
import type { Context } from "hono";
import { Hono } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import { PER_GROUP_MAX } from "../engine/page";
import { CHANGES_PAGE_MAX, recordChanges } from "../v2/record-views";
import {
  createRecord,
  deleteRecord,
  getRecord,
  nextRecordNumber,
  type RecordRefusal,
  recordHistory,
  recordPage,
  recordTitles,
  reverseRecord,
  updateRecord,
} from "../v2/records";
import { v } from "./validator";

const name = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/);
const scalar = z.union([z.string().max(10_000), z.number(), z.boolean(), z.null()]);
const FilterSchema = z.union([
  z.object({ field: name, in: z.array(scalar).min(1).max(200) }).strict(),
  z.object({ field: name, contains: z.string().min(1).max(200) }).strict(),
  z
    .object({
      field: name,
      min: z.union([z.number(), z.string().max(40)]).optional(),
      max: z.union([z.number(), z.string().max(40)]).optional(),
    })
    .strict(),
]);
const PageQuerySchema = z
  .object({
    filters: z.array(FilterSchema).max(20).optional(),
    search: z.string().min(1).max(200).optional(),
    sort: z
      .object({ field: name, direction: z.enum(["asc", "desc"]) })
      .strict()
      .optional(),
    group: name.optional(),
    offset: z.number().int().min(0).max(100_000).optional(),
    /** The page after this record of the page before (`cursorOf` in engine/page.ts); records written meanwhile move nothing. */
    after: z
      .object({
        field: name,
        direction: z.enum(["asc", "desc"]),
        groupField: name.optional(),
        sort: scalar,
        group: scalar.optional(),
        id: z.number().int().min(1),
      })
      .strict()
      .optional(),
    /** The page's own bound on a date field (a calendar's week), beside the filters: from (inclusive) until (exclusive). */
    window: z
      .object({ field: name, from: z.string().min(10).max(40), until: z.string().min(10).max(40) })
      .strict()
      .optional(),
    /** With `group`: at most this many records of each group (a board's columns); with `after`, that one group goes on. */
    perGroup: z.number().int().min(1).max(PER_GROUP_MAX).optional(),
    /** With `group`: that one group only (a board's column from its start), beside the filters, not counted with them. */
    inGroup: z.object({ key: scalar }).strict().optional(),
    limit: z.number().int().min(1).max(1000).optional(),
  })
  .strict();
const Values = z.record(name, z.unknown());
const RecordSchema = z.record(z.string(), z.unknown());
const PersonSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(["user", "code", "service_account", "group"]),
  avatarHash: z.string().optional(),
});
const RecordAnswer = z.object({ record: RecordSchema, people: z.record(z.string(), PersonSchema) });
const WrittenAnswer = z.object({ record: RecordSchema });
const HistoryAnswer = z.object({
  entries: z.array(
    z.object({
      id: z.number(),
      at: z.string(),
      by: PersonSchema,
      op: z.enum(["insert", "update", "delete"]),
      action: z.enum(["trash", "restore", "purge"]).optional(),
      before: RecordSchema.nullable(),
      after: RecordSchema.nullable(),
    }),
  ),
  next: z.number().nullable(),
});
const ChangesAnswer = z.object({
  entries: z.array(
    z.object({
      id: z.number(),
      at: z.string(),
      by: z.string(),
      op: z.enum(["insert", "update", "delete"]),
      finalised: z.boolean(),
      changed: z.array(z.string()),
      more: z.number(),
    }),
  ),
  people: z.record(z.string(), PersonSchema),
  next: z.number().nullable(),
});
const Revision = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const UpdateOptions = z
  .object({ finalize: z.boolean().optional(), expectNumber: z.string().min(1).max(64).optional() })
  .strict()
  .refine((value) => value.expectNumber === undefined || value.finalize === true, "expectNumber requires finalize.");
const PageAnswer = z.object({
  rows: z.array(RecordSchema),
  total: z.number(),
  matching: z.number(),
  /** Whether records follow after the page's last one: the next page continues `after` it. */
  more: z.boolean(),
  groups: z.array(z.object({ key: z.unknown(), count: z.number(), sums: z.record(z.string(), z.number()) })),
  titles: z.record(z.string(), z.record(z.string(), z.string())),
  /** The number on the other side of a finalised reversal, by record id (see `Page.reversals`). */
  reversals: z.record(z.string(), z.string()),
  people: z.record(z.string(), PersonSchema),
});
const TitlesAnswer = z.object({
  items: z.array(z.object({ id: z.number(), title: z.union([z.string(), z.number(), z.null()]) })),
});
const TableParam = z.object({ id: z.string().uuid(), table: name });
const RecordParam = TableParam.extend({ record: z.string().max(16) });
const RecordErrorSchema = ErrorResponseSchema.extend({
  details: z
    .object({
      rule: name.optional(),
      field: name.optional(),
      fields: z.array(name).min(1).max(64).optional(),
      row: z.number().int().min(1).max(1_000_000).optional(),
    })
    .optional(),
});
const errors = {
  400: jsonResponse(
    RecordErrorSchema,
    "A rule refused the values, with its configured message and available rule, referenced fields, field or list-row details",
  ),
  403: jsonResponse(ErrorResponseSchema, "Needs Write"),
  404: jsonResponse(ErrorResponseSchema, "Not found, or Grids v2 is switched off"),
  409: jsonResponse(
    RecordErrorSchema.extend({ current: RecordSchema.optional() }),
    "The record or schema changed, the base is being restored, or an immutable final record refused deletion (FINAL_RECORD)",
  ),
};

/** Preserve current records and structured rule details at the HTTP boundary. */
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

const caller = (c: Context<AuthContext>) => ({ actor: c.get("actor"), accessSubject: c.get("accessSubject") });

/**
 * Records of a Grids v2 table, mounted at `/api/grids/v2/bases/:id/tables/:table/records` behind the bases router's
 * switch. Reading needs Read, changing records Write; a change names the revision it was made from.
 */
const v2RecordsApi = new Hono<AuthContext>()
  .get(
    "/next-number",
    describeRoute({
      tags: ["Grids v2:Record"],
      summary: "Preview the next finalisation number without reserving it (Write)",
      responses: { 200: jsonResponse(z.object({ number: z.string() }), "The next number"), ...errors },
    }),
    v("param", TableParam),
    async (c) => {
      const { id, table } = c.req.valid("param");
      return answer(c, await nextRecordNumber(id, table, caller(c)));
    },
  )
  .get(
    "/titles",
    describeRoute({
      tags: ["Grids v2:Record"],
      summary: "Records by their titles, as a reference picker offers them: titles cut to 500 characters, in one answer (Read)",
      responses: { 200: jsonResponse(TitlesAnswer, "Records by title, ordered by it; a table without a title, newest first"), ...errors },
    }),
    v("param", TableParam),
    v(
      "query",
      z.object({ search: z.string().min(1).max(200).optional(), limit: z.coerce.number().int().min(1).max(1000).optional() }).strict(),
    ),
    async (c) => {
      const { id, table } = c.req.valid("param");
      return answer(c, await recordTitles(id, table, c.req.valid("query"), caller(c)));
    },
  )
  .get(
    "/:record/history",
    describeRoute({
      tags: ["Grids v2:Record"],
      summary: "Read one page of a record's stored history, also after deletion (Read)",
      responses: {
        200: jsonResponse(
          HistoryAnswer,
          "History, oldest first (`after`) or with `order=newest` newest first (`before`); next is the exclusive cursor for the following page",
        ),
        ...errors,
      },
    }),
    v("param", RecordParam),
    v(
      "query",
      z
        .object({
          order: z.enum(["oldest", "newest"]).optional(),
          after: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
          before: z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional(),
          limit: z.coerce.number().int().min(1).max(1000).optional(),
        })
        .strict(),
    ),
    async (c) => {
      const { id, table, record } = c.req.valid("param");
      return answer(c, await recordHistory(id, table, record, c.req.valid("query"), caller(c)));
    },
  )
  .get(
    "/:record/changes",
    describeRoute({
      tags: ["Grids v2:Record"],
      summary: "Read one page of a record's writes as summaries, newest first, also after deletion (Read)",
      responses: {
        200: jsonResponse(ChangesAnswer, "Summaries without stored values; next is the exclusive cursor (before) of the following page"),
        ...errors,
      },
    }),
    v("param", RecordParam),
    v(
      "query",
      z
        .object({
          before: z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional(),
          limit: z.coerce.number().int().min(1).max(CHANGES_PAGE_MAX).optional(),
        })
        .strict(),
    ),
    async (c) => {
      const { id, table, record } = c.req.valid("param");
      return respond(c, await recordChanges(id, table, record, c.req.valid("query"), caller(c)));
    },
  )
  .post(
    "/:record/reversal",
    describeRoute({
      tags: ["Grids v2:Record"],
      summary: "Create a reversal draft of a finalised record (Write)",
      responses: { 200: jsonResponse(WrittenAnswer, "The new reversal draft"), ...errors },
    }),
    v("param", RecordParam),
    v("json", z.object({ revision: Revision, values: Values.optional() }).strict()),
    async (c) => {
      const { id, table, record } = c.req.valid("param");
      return answer(c, await reverseRecord(id, table, record, c.req.valid("json"), caller(c)));
    },
  )
  .post(
    "/query",
    // A query reads: a read-only credential may send it like a GET.
    auth.readOnly,
    describeRoute({
      tags: ["Grids v2:Record"],
      summary: "A page of records: filtered, ordered, grouped, with each group's count and sums",
      responses: { 200: jsonResponse(PageAnswer, "The page"), ...errors },
    }),
    v("param", TableParam),
    v("json", PageQuerySchema),
    async (c) => {
      const { id, table } = c.req.valid("param");
      return answer(c, await recordPage(id, table, c.req.valid("json"), caller(c)));
    },
  )
  .post(
    "/",
    describeRoute({
      tags: ["Grids v2:Record"],
      summary: "Create a record (Write)",
      responses: { 200: jsonResponse(WrittenAnswer, "The new record"), ...errors },
    }),
    v("param", TableParam),
    v("json", z.object({ values: Values }).strict()),
    async (c) => {
      const { id, table } = c.req.valid("param");
      return answer(c, await createRecord(id, table, c.req.valid("json").values, caller(c)));
    },
  )
  .get(
    "/:record",
    describeRoute({
      tags: ["Grids v2:Record"],
      summary: "Read one record",
      responses: { 200: jsonResponse(RecordAnswer, "The record"), ...errors },
    }),
    v("param", RecordParam),
    async (c) => {
      const { id, table, record } = c.req.valid("param");
      return answer(c, await getRecord(id, table, record, caller(c)));
    },
  )
  .patch(
    "/:record",
    describeRoute({
      tags: ["Grids v2:Record"],
      summary: "Change fields and optionally finalise at the revision the caller saw (Write)",
      responses: { 200: jsonResponse(WrittenAnswer, "The record after the change"), ...errors },
    }),
    v("param", RecordParam),
    v("json", z.object({ revision: Revision, values: Values, options: UpdateOptions.optional() }).strict()),
    async (c) => {
      const { id, table, record } = c.req.valid("param");
      return answer(c, await updateRecord(id, table, record, c.req.valid("json"), caller(c)));
    },
  )
  .delete(
    "/:record",
    describeRoute({
      tags: ["Grids v2:Record"],
      summary: "Move a draft to trash at the revision the caller saw (Write)",
      responses: { 200: jsonResponse(z.null(), "Moved to trash"), ...errors },
    }),
    v("param", RecordParam),
    v("query", z.object({ revision: z.coerce.number().int().min(0) })),
    async (c) => {
      const { id, table, record } = c.req.valid("param");
      return answer(c, await deleteRecord(id, table, record, c.req.valid("query"), caller(c)));
    },
  );

export default v2RecordsApi;
