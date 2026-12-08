import { CAPABILITY_RESOURCE_COLORS, ErrorResponseSchema } from "@k2b/cloud/contracts";
import { type AuthContext, auth, jsonResponse, respond } from "@k2b/cloud/server";
import { Hono } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import { STORED_TABLE_FIELDS_MAX, TableRulesSchema } from "../engine/schema";
import {
  addTable,
  changeFields,
  changeRules,
  FORMULA_EXAMPLES,
  previewFields,
  previewRules,
  removeTable,
  renameTable,
  tableConfig,
  tableRules,
} from "../v2/tables";
import v2FilesApi from "./v2-files";
import v2RecordsApi from "./v2-records";
import v2ViewsApi from "./v2-views";
import { v } from "./validator";

/** The fields of a table as the v2 screens edit them (`frontend/v2/model.ts`); names are labels, not identifiers. */
const id = z.string().min(1).max(100);
const label = z.string().trim().min(1).max(200);
const scale = z.number().int().min(0).max(12);
const currency = z.string().regex(/^[A-Z]{3}$/);
const rounding = z.enum(["half-up", "half-even", "toward-zero"]);
const expression = z.string().max(2000);
const options = z.array(z.string().min(1).max(200)).min(1).max(500);
const column = { id, name: label, required: z.boolean().optional() };
/** What a formula gives: the engine computes formulas only as money or decimal. */
const FormulaResultSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("money"), currency, scale }).strict(),
  z.object({ type: z.literal("decimal"), scale }).strict(),
]);
const ColumnSchema = z.discriminatedUnion("type", [
  z.object({ ...column, type: z.literal("text"), maxLength: z.number().int().min(1).max(1_000_000).optional() }).strict(),
  z.object({ ...column, type: z.literal("integer") }).strict(),
  z.object({ ...column, type: z.literal("decimal"), scale, unit: z.string().max(20).optional() }).strict(),
  z.object({ ...column, type: z.literal("money"), currency, scale }).strict(),
  z.object({ ...column, type: z.literal("select"), options }).strict(),
  z
    .object({
      ...column,
      type: z.literal("formula"),
      expression,
      result: FormulaResultSchema,
      rounding,
    })
    .strict(),
]);
const field = column;
const FieldSchema = z.discriminatedUnion("type", [
  z.object({ ...field, type: z.literal("text"), maxLength: z.number().int().min(1).max(1_000_000).optional() }).strict(),
  z.object({ ...field, type: z.literal("longtext") }).strict(),
  z.object({ ...field, type: z.literal("boolean") }).strict(),
  z
    .object({
      ...field,
      type: z.literal("select"),
      options,
      default: z.string().max(200).optional(),
      // a choice's colour of the platform palette, by choice (the engine refuses one for a choice the field lacks)
      colors: z.record(z.string().min(1).max(200), z.enum(CAPABILITY_RESOURCE_COLORS)).optional(),
    })
    .strict(),
  z.object({ ...field, type: z.literal("integer") }).strict(),
  z.object({ ...field, type: z.literal("decimal"), scale, unit: z.string().max(20).optional() }).strict(),
  z.object({ ...field, type: z.literal("money"), currency, scale: scale.optional() }).strict(),
  z.object({ ...field, type: z.literal("sequence"), format: z.string().min(1).max(52) }).strict(),
  z.object({ ...field, type: z.literal("date"), time: z.boolean().optional() }).strict(),
  z.object({ ...field, type: z.literal("reference"), table: label }).strict(),
  z.object({ ...field, type: z.literal("person"), multiple: z.boolean().optional() }).strict(),
  z.object({ ...field, type: z.literal("app"), app: z.string().min(1).max(63) }).strict(),
  z.object({ ...field, type: z.literal("file") }).strict(),
  z
    .object({
      ...field,
      type: z.literal("list"),
      columns: z.array(ColumnSchema).min(1).max(64),
      maxItems: z.number().int().min(1).max(10_000),
      search: z.string().max(200).optional(),
    })
    .strict(),
  z.object({ ...field, type: z.literal("formula"), expression, result: FormulaResultSchema, rounding }).strict(),
  z.object({ ...field, type: z.literal("sum"), from: label, of: label }).strict(),
]);
const Version = z.number().int().min(0);
/** A change of a table's fields as the screens send it: every field the v2 model knows passes (`v2-tables.test.ts`). */
export const FieldsChangeSchema = z
  .object({ version: Version, fields: z.array(FieldSchema).max(STORED_TABLE_FIELDS_MAX), clearFailing: z.boolean().optional() })
  .strict();
const TableNameSchema = z.object({ version: Version, name: label, recordName: z.string().trim().max(200).nullish() }).strict();
/** A change of a table's rules as the screens send it (also the test fixture's request check). */
export const RulesChangeSchema = z.object({ version: Version, rules: TableRulesSchema }).strict();
const RulesConfigSchema = z.object({ id: z.string(), schemaVersion: z.number(), rules: TableRulesSchema });

const StepKind = z.enum([
  "add_table",
  "remove_table",
  "edit_table",
  "edit_rules",
  "add_field",
  "remove_field",
  "change_type",
  "edit_field",
  "restore",
]);
const TableConfigSchema = z.object({
  id: z.string(),
  name: z.string(),
  recordName: z.string().nullable(),
  schemaVersion: z.number(),
  records: z.number(),
  finalised: z.number().nullable(),
  baseSize: z.number(),
  rules: z.number(),
  fields: z.array(FieldSchema),
  versions: z.array(
    z.object({
      version: z.number(),
      at: z.string(),
      by: z.object({ id: z.string(), name: z.string() }),
      steps: z.array(
        z.object({ kind: StepKind, field: z.object({ id: z.string(), name: z.string() }).optional(), before: z.number().optional() }),
      ),
      backup: z.boolean(),
    }),
  ),
  // newest stored rows of each list column that multiplies two others, by `list/column`, as plain decimals
  examples: z.record(
    z.string(),
    z.object({
      expression: z.string(),
      factors: z.tuple([z.string(), z.string()]),
      pairs: z.array(z.tuple([z.string(), z.string()])).max(FORMULA_EXAMPLES),
    }),
  ),
});
const PreviewSchema = z.object({
  issues: z.array(
    z.object({
      field: z.string(),
      column: z.string().optional(),
      code: z.enum(["name", "expression", "table", "sum", "format", "app"]),
      message: z.string(),
    }),
  ),
  preview: z
    .object({
      version: z.number(),
      steps: z.array(z.object({ kind: StepKind, table: z.string(), field: z.string().optional() })),
      destructive: z.boolean(),
      blocked: z.array(z.object({ table: z.string(), field: z.string().optional(), finalised: z.number() })),
      trashed: z.array(z.object({ table: z.string(), records: z.number() })),
      trashReferences: z.array(z.object({ table: z.string(), field: z.string(), records: z.number() })),
      references: z.array(z.object({ table: z.string(), field: z.string(), target: z.string(), missing: z.number() })),
      conversions: z.array(
        z.object({
          table: z.string(),
          field: z.string(),
          convertible: z.number(),
          empty: z.number(),
          failingCount: z.number(),
          failing: z.array(z.object({ id: z.number(), value: z.unknown() })),
        }),
      ),
      violations: z.array(z.object({ table: z.string(), rows: z.number(), ids: z.array(z.number()) })),
      duplicates: z.array(
        z.object({
          table: z.string(),
          field: z.string().optional(),
          values: z.number(),
          rule: z.string().optional(),
          fields: z.array(z.string()).optional(),
        }),
      ),
    })
    .nullable(),
});
const BaseParam = z.object({ id: z.string().uuid() });
const TableParam = z.object({ id: z.string().uuid(), table: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/) });
const errors = {
  400: jsonResponse(ErrorResponseSchema, "Invalid input, or a field the engine cannot build"),
  403: jsonResponse(ErrorResponseSchema, "Needs Manage"),
  404: jsonResponse(ErrorResponseSchema, "Not found, or Grids v2 is switched off"),
  409: jsonResponse(
    ErrorResponseSchema,
    "The schema changed meanwhile, stored records or preservation holds refuse the change, or BASE_BACKUP_CAPACITY means kept copies fill the backup budget; a Cloud administrator can review copies and holds",
  ),
  503: jsonResponse(ErrorResponseSchema, "The base or the schema Hold guard is unavailable"),
};

/**
 * Tables and their fields in a Grids v2 base, mounted at `/api/grids/v2/bases/:id/tables` behind the bases router's
 * switch. Reading needs Read; every change needs Manage and names the schema version it is based on.
 */
const v2TablesApi = new Hono<AuthContext>()
  .post(
    "/",
    describeRoute({
      tags: ["Grids v2:Table"],
      summary: "Add an empty table (Manage)",
      responses: { 200: jsonResponse(TableConfigSchema, "The new table"), ...errors },
    }),
    v("param", BaseParam),
    v("json", TableNameSchema),
    async (c) => {
      const body = c.req.valid("json");
      return respond(
        c,
        await addTable(
          c.req.valid("param").id,
          { version: body.version, name: body.name, recordName: body.recordName ?? undefined },
          { actor: c.get("actor"), accessSubject: c.get("accessSubject") },
        ),
      );
    },
  )
  .get(
    "/:table",
    describeRoute({
      tags: ["Grids v2:Table"],
      summary: "A table's fields, counts and versions",
      responses: { 200: jsonResponse(TableConfigSchema, "The table"), ...errors },
    }),
    v("param", TableParam),
    async (c) => {
      const { id, table } = c.req.valid("param");
      return respond(c, await tableConfig(id, table, { actor: c.get("actor"), accessSubject: c.get("accessSubject") }));
    },
  )
  .patch(
    "/:table",
    describeRoute({
      tags: ["Grids v2:Table"],
      summary: "Rename a table or what one record is called (Manage)",
      responses: { 200: jsonResponse(TableConfigSchema, "The table"), ...errors },
    }),
    v("param", TableParam),
    v("json", TableNameSchema),
    async (c) => {
      const { id, table } = c.req.valid("param");
      return respond(
        c,
        await renameTable(id, table, c.req.valid("json"), { actor: c.get("actor"), accessSubject: c.get("accessSubject") }),
      );
    },
  )
  .delete(
    "/:table",
    describeRoute({
      tags: ["Grids v2:Table"],
      summary: "Remove a table and its records; the base's backup keeps them until the next destructive change (Manage)",
      responses: { 200: jsonResponse(z.null(), "Removed"), ...errors },
    }),
    v("param", TableParam),
    v("query", z.object({ version: z.coerce.number().int().min(0) })),
    async (c) => {
      const { id, table } = c.req.valid("param");
      return respond(
        c,
        await removeTable(id, table, c.req.valid("query"), { actor: c.get("actor"), accessSubject: c.get("accessSubject") }),
      );
    },
  )
  .post(
    "/:table/fields/preview",
    describeRoute({
      tags: ["Grids v2:Table"],
      summary: "What changing the fields would do to the stored records (Manage)",
      responses: { 200: jsonResponse(PreviewSchema, "Fields that cannot be translated, or the dry run"), ...errors },
    }),
    v("param", TableParam),
    v("json", FieldsChangeSchema),
    async (c) => {
      const { id, table } = c.req.valid("param");
      return respond(
        c,
        await previewFields(id, table, c.req.valid("json"), { actor: c.get("actor"), accessSubject: c.get("accessSubject") }),
      );
    },
  )
  .put(
    "/:table/fields",
    describeRoute({
      tags: ["Grids v2:Table"],
      summary: "Change the fields as one new schema version; a destructive change takes a backup first (Manage)",
      responses: { 200: jsonResponse(TableConfigSchema, "The table after the change"), ...errors },
    }),
    v("param", TableParam),
    v("json", FieldsChangeSchema),
    async (c) => {
      const { id, table } = c.req.valid("param");
      return respond(
        c,
        await changeFields(id, table, c.req.valid("json"), { actor: c.get("actor"), accessSubject: c.get("accessSubject") }),
      );
    },
  )
  .get(
    "/:table/rules",
    describeRoute({
      tags: ["Grids v2:Table"],
      summary: "Read table rules (Read)",
      responses: { 200: jsonResponse(RulesConfigSchema, "The rules and schema version"), ...errors },
    }),
    v("param", TableParam),
    async (c) => {
      const { id, table } = c.req.valid("param");
      return respond(c, await tableRules(id, table, { actor: c.get("actor"), accessSubject: c.get("accessSubject") }));
    },
  )
  .post(
    "/:table/rules/preview",
    auth.readOnly,
    describeRoute({
      tags: ["Grids v2:Table"],
      summary: "Preview table rules against stored records (Manage)",
      responses: { 200: jsonResponse(PreviewSchema.shape.preview.unwrap(), "The schema dry run"), ...errors },
    }),
    v("param", TableParam),
    v("json", RulesChangeSchema),
    async (c) => {
      const { id, table } = c.req.valid("param");
      return respond(
        c,
        await previewRules(
          id,
          table,
          c.req.valid("json"),
          { actor: c.get("actor"), accessSubject: c.get("accessSubject") },
          c.req.raw.signal,
        ),
      );
    },
  )
  .put(
    "/:table/rules",
    describeRoute({
      tags: ["Grids v2:Table"],
      summary: "Save table rules as a new schema version (Manage)",
      responses: { 200: jsonResponse(RulesConfigSchema, "The saved rules and schema version"), ...errors },
    }),
    v("param", TableParam),
    v("json", RulesChangeSchema),
    async (c) => {
      const { id, table } = c.req.valid("param");
      return respond(
        c,
        await changeRules(id, table, c.req.valid("json"), { actor: c.get("actor"), accessSubject: c.get("accessSubject") }),
      );
    },
  )
  .route("/:table/records", v2RecordsApi)
  .route("/:table/files", v2FilesApi)
  .route("/:table", v2ViewsApi);

export default v2TablesApi;
