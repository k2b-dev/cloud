import { ErrorResponseSchema } from "@k2b/cloud/contracts";
import { type AuthContext, jsonResponse, respond } from "@k2b/cloud/server";
import { LIST_QUERY_MAX_LENGTH } from "@k2b/ui/v2/list-query";
import type { Context } from "hono";
import { Hono } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import { VIEW_KINDS } from "../frontend/v2/views/view-kind";
import { createView, deleteView, listViews, setDisplay, updateView } from "../v2/views";
import { v } from "./validator";

const name = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/);
/**
 * A view keeps its filters, search, order and grouping as the address text of the table's page
 * (`lagerort=Regal%20B&sort=name.asc`); fields are named by their identifiers with `-` for `_`.
 */
const ConfigSchema = z
  .object({
    query: z.string().max(LIST_QUERY_MAX_LENGTH).optional(),
    columns: z.array(name).max(200).optional(),
  })
  .strict();
const Kind = z.enum(VIEW_KINDS);
const ViewName = z.string().trim().min(1).max(80);
const ViewSchema = z.object({ id: z.string(), name: z.string(), kind: Kind, config: ConfigSchema });
const field = name.nullable();
const DisplaySchema = z
  .object({
    title: field,
    facts: z.array(name).max(3),
    // `sum` came with the board; a client that does not know it yet sends none
    tiles: z.object({ picture: field, fields: z.array(name).max(3), choice: field, sum: field.default(null) }).strict(),
    calendar: z.object({ start: field, end: field, color: field }).strict(),
  })
  .strict();
const TableViewsSchema = z.object({ views: z.array(ViewSchema), display: DisplaySchema });

const TableParam = z.object({ id: z.string().uuid(), table: name });
const ViewParam = TableParam.extend({ view: z.string().max(16) });
const errors = {
  400: jsonResponse(ErrorResponseSchema, "The settings name a field the table does not have, or one of the wrong type"),
  403: jsonResponse(ErrorResponseSchema, "Views need Write, the display needs Manage"),
  404: jsonResponse(ErrorResponseSchema, "Not found, or Grids v2 is switched off"),
  409: jsonResponse(
    ErrorResponseSchema,
    "A view of that name exists, the table keeps no more views, the fields changed, or the base is being restored",
  ),
};

const caller = (c: Context<AuthContext>) => ({ actor: c.get("actor"), accessSubject: c.get("accessSubject") });

/**
 * Saved views of a Grids v2 table and how the table shows its records, mounted at `/api/grids/v2/bases/:id/tables/:table`
 * behind the bases router's switch. Reading needs Read, changing views Write, changing the display Manage.
 */
const v2ViewsApi = new Hono<AuthContext>()
  .get(
    "/views",
    describeRoute({
      tags: ["Grids v2:View"],
      summary: "The table's views and how it shows its records",
      responses: { 200: jsonResponse(TableViewsSchema, "Views and display"), ...errors },
    }),
    v("param", TableParam),
    async (c) => {
      const { id, table } = c.req.valid("param");
      return respond(c, await listViews(id, table, caller(c)));
    },
  )
  .post(
    "/views",
    describeRoute({
      tags: ["Grids v2:View"],
      summary: "Save a new view of the table (Write)",
      responses: { 200: jsonResponse(ViewSchema, "The new view"), ...errors },
    }),
    v("param", TableParam),
    v("json", z.object({ name: ViewName, kind: Kind, config: ConfigSchema }).strict()),
    async (c) => {
      const { id, table } = c.req.valid("param");
      return respond(c, await createView(id, table, c.req.valid("json"), caller(c)));
    },
  )
  .patch(
    "/views/:view",
    describeRoute({
      tags: ["Grids v2:View"],
      summary: "Change a view's name or settings (Write)",
      responses: { 200: jsonResponse(ViewSchema, "The view after the change"), ...errors },
    }),
    v("param", ViewParam),
    v(
      "json",
      z
        .object({
          // a view keeps the kind it was made with; `art` in the address shows it as another
          name: ViewName.optional(),
          // what the change names replaces, the rest stays; `columns: null` shows every field again
          config: ConfigSchema.extend({ columns: z.array(name).max(200).nullable().optional() }).optional(),
        })
        .strict(),
    ),
    async (c) => {
      const { id, table, view } = c.req.valid("param");
      return respond(c, await updateView(id, table, view, c.req.valid("json"), caller(c)));
    },
  )
  .delete(
    "/views/:view",
    describeRoute({
      tags: ["Grids v2:View"],
      summary: "Remove a view; the records stay (Write)",
      responses: { 200: jsonResponse(z.null(), "Removed"), ...errors },
    }),
    v("param", ViewParam),
    async (c) => {
      const { id, table, view } = c.req.valid("param");
      return respond(c, await deleteView(id, table, view, caller(c)));
    },
  )
  .put(
    "/display",
    describeRoute({
      tags: ["Grids v2:View"],
      summary: "Set the record's title and head, the tiles and the calendar of the table (Manage)",
      responses: { 200: jsonResponse(DisplaySchema, "The display"), ...errors },
    }),
    v("param", TableParam),
    v("json", DisplaySchema),
    async (c) => {
      const { id, table } = c.req.valid("param");
      return respond(c, await setDisplay(id, table, c.req.valid("json"), caller(c)));
    },
  );

export default v2ViewsApi;
