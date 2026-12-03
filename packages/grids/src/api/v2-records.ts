import { ErrorResponseSchema } from "@k2b/cloud/contracts";
import { type AuthContext, auth, jsonResponse, respond } from "@k2b/cloud/server";
import type { Result } from "@k2b/stdlib";
import type { Context } from "hono";
import { Hono } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import { createRecord, deleteRecord, getRecord, type RecordRefusal, recordPage, updateRecord } from "../v2/records";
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
    limit: z.number().int().min(1).max(1000).optional(),
  })
  .strict();
const Values = z.record(name, z.unknown());
const RecordSchema = z.record(z.string(), z.unknown());
const PersonSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(["user", "code", "service_account"]),
  avatarHash: z.string().optional(),
});
const RecordAnswer = z.object({ record: RecordSchema, people: z.record(z.string(), PersonSchema) });
const WrittenAnswer = z.object({ record: RecordSchema });
const PageAnswer = z.object({
  rows: z.array(RecordSchema),
  total: z.number(),
  matching: z.number(),
  groups: z.array(z.object({ key: z.unknown(), count: z.number(), sums: z.record(z.string(), z.number()) })),
  titles: z.record(z.string(), z.record(z.string(), z.string())),
  people: z.record(z.string(), PersonSchema),
});
const TableParam = z.object({ id: z.string().uuid(), table: name });
const RecordParam = TableParam.extend({ record: z.string().max(16) });
const errors = {
  400: jsonResponse(ErrorResponseSchema, "A rule refused the values, or the query asks for what the table does not have"),
  403: jsonResponse(ErrorResponseSchema, "Needs Write"),
  404: jsonResponse(ErrorResponseSchema, "Not found, or Grids v2 is switched off"),
  409: jsonResponse(
    ErrorResponseSchema.extend({ current: RecordSchema.optional() }),
    "The record changed (with the record as it is now), the fields changed, or the base is being restored",
  ),
};

/** A refusal that carries the record as it is now answers with it, so a screen can show what changed. */
const answer = <T>(c: Context<AuthContext>, result: Result<T, RecordRefusal>) =>
  !result.ok && result.error.current
    ? c.json({ message: result.error.message, code: result.error.code, current: result.error.current }, 409)
    : respond(c, result);

const caller = (c: Context<AuthContext>) => ({ actor: c.get("actor"), accessSubject: c.get("accessSubject") });

/**
 * Records of a Grids v2 table, mounted at `/api/grids/v2/bases/:id/tables/:table/records` behind the bases router's
 * switch. Reading needs Read, changing records Write; a change names the revision it was made from.
 */
const v2RecordsApi = new Hono<AuthContext>()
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
      summary: "Change fields of a record at the revision the caller saw (Write)",
      responses: { 200: jsonResponse(WrittenAnswer, "The record after the change"), ...errors },
    }),
    v("param", RecordParam),
    v("json", z.object({ revision: z.number().int().min(0), values: Values }).strict()),
    async (c) => {
      const { id, table, record } = c.req.valid("param");
      return answer(c, await updateRecord(id, table, record, c.req.valid("json"), caller(c)));
    },
  )
  .delete(
    "/:record",
    describeRoute({
      tags: ["Grids v2:Record"],
      summary: "Delete a record at the revision the caller saw (Write)",
      responses: { 200: jsonResponse(z.null(), "Deleted"), ...errors },
    }),
    v("param", RecordParam),
    v("query", z.object({ revision: z.coerce.number().int().min(0) })),
    async (c) => {
      const { id, table, record } = c.req.valid("param");
      return answer(c, await deleteRecord(id, table, record, c.req.valid("query"), caller(c)));
    },
  );

export default v2RecordsApi;
