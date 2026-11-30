import { z } from "zod";
import type { BaseSchema, Condition, Formula } from "./model";
import { GridsDbError } from "./store";

/**
 * The boundary for a base schema from outside: an imported file today, the
 * schema API later. Numbers that end up in generated DDL must be plain integers
 * and names plain identifiers, so nothing in a schema can change the SQL Grids writes.
 */
const name = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/);
const count = z.number().int().min(0).max(1_000_000);
const scale = z.number().int().min(0).max(12);
const rounding = z.enum(["half-up", "half-even", "toward-zero"]);
const decimalText = z.string().regex(/^-?\d{1,18}(\.\d{1,12})?$/);
const label = z.string().max(200);

const formula: z.ZodType<Formula> = z.lazy(() =>
  z.union([
    z.object({ ref: name }).strict(),
    z.object({ const: decimalText }).strict(),
    z.object({ op: z.enum(["add", "sub", "mul", "min", "max"]), args: z.array(formula).min(1).max(32) }).strict(),
    z.object({ op: z.enum(["div", "gt", "eq"]), args: z.tuple([formula, formula]) }).strict(),
    z.object({ op: z.literal("if"), cond: formula, then: formula, else: formula }).strict(),
  ]),
);
const operand = z.union([formula, z.object({ text: z.string().max(500) }).strict()]);
const condition: z.ZodType<Condition> = z.lazy(() =>
  z.union([
    z.object({ op: z.enum(["and", "or"]), args: z.array(condition).min(1).max(32) }).strict(),
    z.object({ op: z.literal("not"), arg: condition }).strict(),
    z.object({ op: z.literal("empty"), ref: name }).strict(),
    z.object({ op: z.literal("draft") }).strict(),
    z.object({ op: z.enum(["eq", "ne", "lt", "lte", "gt", "gte"]), args: z.tuple([operand, operand]) }).strict(),
  ]),
);

const base = { name, label: label.optional(), required: z.boolean().optional() };
const currency = z.string().regex(/^[A-Z]{3}$/);
const textField = z.object({ ...base, type: z.literal("text"), maxLength: count.optional(), unique: z.boolean().optional() }).strict();
const integerField = z.object({ ...base, type: z.literal("integer"), min: z.number().int().optional() }).strict();
const decimalField = z
  .object({
    ...base,
    type: z.literal("decimal"),
    scale,
    unit: label.optional(),
    rounding: rounding.optional(),
    min: decimalText.optional(),
    formula: formula.optional(),
  })
  .strict();
const moneyField = z
  .object({
    ...base,
    type: z.literal("money"),
    currency,
    scale: scale.optional(),
    rounding: rounding.optional(),
    formula: formula.optional(),
  })
  .strict();
const dateField = z.object({ ...base, type: z.literal("date") }).strict();
const selectField = z.object({ ...base, type: z.literal("select"), options: z.array(z.string().min(1).max(200)).min(1).max(500) }).strict();
const listField = z.union([textField, integerField, decimalField, moneyField, selectField]);
const field = z.union([
  textField,
  integerField,
  decimalField,
  moneyField,
  dateField,
  selectField,
  z.object({ ...base, type: z.literal("reference"), table: name }).strict(),
  z.object({ ...base, type: z.literal("person"), multiple: z.boolean().optional() }).strict(),
  z.object({ ...base, type: z.literal("file") }).strict(),
  z.object({ ...base, type: z.literal("sequence"), prefix: z.string().max(40), width: z.number().int().min(1).max(12) }).strict(),
  z
    .object({
      ...base,
      type: z.literal("list"),
      fields: z.array(listField).min(1).max(64),
      maxItems: count,
      search: z.array(name).optional(),
    })
    .strict(),
  z.object({ ...base, type: z.literal("sum"), list: name, of: name, currency: currency.optional(), scale: scale.optional() }).strict(),
  z
    .object({
      ...base,
      type: z.literal("refsum"),
      table: name,
      ref: name,
      of: name,
      currency: currency.optional(),
      scale: scale.optional(),
    })
    .strict(),
]);
const table = z
  .object({
    name: name.refine((n) => !n.startsWith("grids_")),
    label,
    fields: z.array(field).max(500),
    rules: z
      .object({
        finalise: z
          .object({ sequenceField: name, requires: z.array(name).optional() })
          .strict()
          .optional(),
        reversal: z
          .object({ negate: z.array(name), invert: z.object({ list: name, column: name }).strict() })
          .strict()
          .optional(),
        checks: z
          .array(z.object({ name, when: condition, message: z.string().max(500) }).strict())
          .max(100)
          .optional(),
        search: z.array(name).optional(),
      })
      .strict(),
  })
  .strict();
const baseSchema = z.object({ version: z.number().int().min(0), tables: z.array(table).max(200) }).strict();

/** Parse a schema from outside, or refuse it with code "schema". */
export function parseSchema(input: unknown): BaseSchema {
  const parsed = baseSchema.safeParse(input);
  if (!parsed.success) throw new GridsDbError(`invalid schema: ${parsed.error.issues[0]?.message ?? "unknown"}`, "schema");
  return parsed.data;
}
