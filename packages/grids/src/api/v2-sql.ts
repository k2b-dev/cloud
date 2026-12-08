import { ErrorResponseSchema } from "@k2b/cloud/contracts";
import {
  type AuthContext,
  auth,
  jsonResponse,
  REQUEST_IDLE_TIMEOUT_MAX_SECONDS,
  REQUEST_IDLE_TIMEOUT_SECONDS,
  respond,
  setRequestTimeout,
} from "@k2b/cloud/server";
import type { Context, MiddlewareHandler } from "hono";
import { Hono } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import { getQuerySettings } from "../service/query-settings";
import { GRIDS_RSQL_BUDGETS } from "../v2/platform-store";
import {
  bytesOf,
  changeSaved,
  deleteSaved,
  listRuns,
  listSaved,
  runSql,
  SAVED_NAME_MAX,
  SQL_CHECK_MS,
  SQL_MAX_BYTES,
  saveSql,
} from "../v2/sql";
import { queryAdmissionMiddleware } from "./query-admission";
import { v } from "./validator";

const BaseParam = z.object({ id: z.string().uuid() });
const SavedParam = BaseParam.extend({ saved: z.string().uuid() });
const SqlText = z.string().refine((text) => bytesOf(text) <= SQL_MAX_BYTES, `A query has at most ${SQL_MAX_BYTES} bytes`);
const After = z.object({ after: z.coerce.number().int().min(0).max(1_000).default(0) });
const Problem = z.object({
  code: z.enum([
    "empty",
    "too_long",
    "read_only",
    "one_statement",
    "internal",
    "unknown_table",
    "unknown_column",
    "unknown_function",
    "ambiguous_column",
    "syntax",
    "row_too_large",
    "timeout",
    "too_complex",
    "sql",
  ]),
  name: z.string().optional(),
  line: z.number().int().optional(),
  column: z.number().int().optional(),
  suggestion: z.string().optional(),
  detail: z.string().optional(),
});
const Outcome = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.literal("rows"),
    columns: z.array(
      z.object({
        name: z.string(),
        type: z.enum(["INTEGER", "REAL", "TEXT"]).nullable(),
        scale: z.number().int().optional(),
        currency: z.string().optional(),
      }),
    ),
    rows: z.array(z.array(z.unknown())),
    bytes: z.number().int(),
    ms: z.number().int(),
    truncated: z.enum(["bytes", "time"]).nullable(),
  }),
  z.object({ outcome: z.literal("error"), problem: Problem, ms: z.number().int() }),
]);
const Summary = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.literal("rows"),
    rows: z.number().int(),
    ms: z.number().int(),
    bytes: z.number().int(),
    truncated: z.enum(["bytes", "time"]).nullable(),
  }),
  z.object({ outcome: z.literal("error"), code: Problem.shape.code, line: z.number().int().optional(), ms: z.number().int() }),
]);
const Run = z.object({ id: z.string(), sql: z.string(), at: z.string(), summary: Summary });
const Saved = z.object({ id: z.string(), name: z.string(), sql: z.string(), rows: z.number().int().nullable(), updatedAt: z.string() });
const List = <T extends z.ZodTypeAny>(item: T) =>
  z.object({ items: z.array(item), total: z.number().int(), next: z.number().int().nullable() });
const SavedName = z.string().trim().min(1).max(SAVED_NAME_MAX);
const Rows = z.number().int().min(0).nullable();
const errors = {
  400: jsonResponse(ErrorResponseSchema, "A saved query needs a name and a text within their limits"),
  404: jsonResponse(ErrorResponseSchema, "Not found, or Grids v2 is switched off"),
  409: jsonResponse(ErrorResponseSchema, "The base is being restored, or the person keeps 100 saved queries in it"),
  503: jsonResponse(ErrorResponseSchema, "The base or the query capacity is busy right now"),
};

const caller = (c: Context<AuthContext>) => ({ actor: c.get("actor"), accessSubject: c.get("accessSubject") });

/**
 * A run answers only at its end: the request stays open through the wait for the query capacity, the check and the
 * 30 s of the run, then gets the default idle timeout back.
 */
const holdOpen: MiddlewareHandler<AuthContext> = async (c, next) => {
  const { queueTimeoutMs } = await getQuerySettings();
  const seconds = Math.ceil((queueTimeoutMs + SQL_CHECK_MS + GRIDS_RSQL_BUDGETS.statementMs) / 1000) + 5;
  setRequestTimeout(c, Math.min(seconds, REQUEST_IDLE_TIMEOUT_MAX_SECONDS));
  try {
    await next();
  } finally {
    setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_SECONDS);
  }
};

/**
 * The SQL console of a Grids v2 base, mounted at `/api/grids/v2/bases/:id/sql` behind the bases router's switch.
 * Everything needs Read on the base; saved queries and runs belong to the person who made them.
 */
const v2SqlApi = new Hono<AuthContext>()
  .post(
    "/",
    auth.readOnly,
    describeRoute({
      tags: ["Grids v2:SQL"],
      summary: "Run a read-only query over the base's tables (Read)",
      description:
        "Reads one SELECT or WITH query over the base's tables, each a read view with every field under its name. Trash, history, files and Grids' own tables are refused. A run ends after 30 s and returns at most 1 MiB of rows; a longer result is cut and says so. A refused or failing query is an outcome with its place in the text, not an error response.",
      responses: { 200: jsonResponse(Outcome, "The rows, or why the query did not run"), ...errors },
    }),
    v("param", BaseParam),
    v("json", z.object({ sql: SqlText }).strict()),
    holdOpen,
    queryAdmissionMiddleware(),
    async (c) => respond(c, await runSql(c.req.valid("param").id, c.req.valid("json").sql, caller(c), c.req.raw.signal)),
  )
  .get(
    "/runs",
    describeRoute({
      tags: ["Grids v2:SQL"],
      summary: "The caller's last 50 runs in the base, newest first, a page of at most 128 KiB from `after` on",
      responses: { 200: jsonResponse(List(Run), "Runs"), ...errors },
    }),
    v("param", BaseParam),
    v("query", After),
    async (c) => respond(c, await listRuns(c.req.valid("param").id, caller(c), c.req.valid("query").after)),
  )
  .get(
    "/saved",
    describeRoute({
      tags: ["Grids v2:SQL"],
      summary: "The caller's saved queries in the base, the last changed first, a page of at most 128 KiB from `after` on",
      responses: { 200: jsonResponse(List(Saved), "Saved queries"), ...errors },
    }),
    v("param", BaseParam),
    v("query", After),
    async (c) => respond(c, await listSaved(c.req.valid("param").id, caller(c), c.req.valid("query").after)),
  )
  .post(
    "/saved",
    describeRoute({
      tags: ["Grids v2:SQL"],
      summary: "Save a query for the caller (at most 100 per base)",
      responses: { 200: jsonResponse(Saved, "The saved query"), ...errors },
    }),
    v("param", BaseParam),
    v("json", z.object({ name: SavedName, sql: SqlText, rows: Rows.optional() }).strict()),
    async (c) => respond(c, await saveSql(c.req.valid("param").id, c.req.valid("json"), caller(c))),
  )
  .patch(
    "/saved/:saved",
    describeRoute({
      tags: ["Grids v2:SQL"],
      summary: "Rename one of the caller's saved queries or replace its text",
      responses: { 200: jsonResponse(Saved, "The saved query"), ...errors },
    }),
    v("param", SavedParam),
    v("json", z.object({ name: SavedName.optional(), sql: SqlText.optional(), rows: Rows.optional() }).strict()),
    async (c) => {
      const { id, saved } = c.req.valid("param");
      return respond(c, await changeSaved(id, saved, c.req.valid("json"), caller(c)));
    },
  )
  .delete(
    "/saved/:saved",
    describeRoute({
      tags: ["Grids v2:SQL"],
      summary: "Forget one of the caller's saved queries",
      responses: { 200: jsonResponse(z.null(), "Forgotten"), ...errors },
    }),
    v("param", SavedParam),
    async (c) => {
      const { id, saved } = c.req.valid("param");
      return respond(c, await deleteSaved(id, saved, caller(c)));
    },
  );

export default v2SqlApi;
