import { CAPABILITY_RESOURCE_COLORS } from "@k2b/cloud/contracts";
import { z } from "zod";
import { finaliseColumns, searchDdl, storedColumns, systemColumns, tableSupport, tableTriggers } from "./ddl";
import { checkFileCollectionGrowth } from "./files";
import { conditionSql, FormulaError, formulaRefs } from "./formula";
import { type BaseSchema, type Condition, type Field, type Formula, type ListField, stored, type Table } from "./model";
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
const decimalText = z.string().regex(/^-?\d{1,15}(\.\d{1,12})?$/);
const label = z.string().max(200);
/** Reserve the actual system/finalise columns and the scratch column used by a type conversion. */
const RSQL_COLUMN_MAX = 256;
const TYPE_CHANGE_COLUMNS = 1;
export const TABLE_FIELDS_MAX = RSQL_COLUMN_MAX - systemColumns.length - finaliseColumns.length - TYPE_CHANGE_COLUMNS;
/** Transport ceiling also admits edits that shrink an older, wider table. Growth is checked against its stored schema. */
export const STORED_TABLE_FIELDS_MAX = RSQL_COLUMN_MAX - systemColumns.length;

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

/** Bound a rule tree before the recursive decoder runs, using the engine's 8-level, 64-node budget. */
const boundedCondition = z
  .unknown()
  .superRefine((input, ctx) => {
    const pending = [{ node: input, depth: 1 }];
    let nodes = 0;
    while (pending.length) {
      const { node, depth } = pending.pop()!;
      if (++nodes > MAX_NODES || depth > MAX_DEPTH) {
        ctx.addIssue({ code: "custom", message: "A rule has at most 8 levels and 64 nodes." });
        return;
      }
      if (!node || typeof node !== "object") continue;
      const children: unknown[] = [];
      for (const key of ["cond", "then", "else", "arg"]) if (key in node) children.push(Reflect.get(node, key));
      if ("args" in node && Array.isArray(node.args)) {
        if (node.args.length > MAX_NODES) {
          ctx.addIssue({ code: "custom", message: "A rule has at most 8 levels and 64 nodes." });
          return;
        }
        children.push(...node.args);
      }
      for (const child of children) pending.push({ node: child, depth: depth + 1 });
    }
  })
  .pipe(condition);

/** The same typed rule contract for imported schemas and the table rules API; never raw SQL. */
export const TableRulesSchema = z
  .object({
    finalise: z
      .object({ sequenceField: name, requires: z.array(name).max(500).optional() })
      .strict()
      .optional(),
    reversal: z
      .object({ negate: z.array(name).min(1).max(500), invert: z.object({ list: name, column: name }).strict() })
      .strict()
      .optional(),
    checks: z
      .array(z.object({ name, when: boundedCondition, message: z.string().max(500) }).strict())
      .max(100)
      .optional(),
    noOverlap: z
      .array(
        z
          .object({ name, reference: name, start: name, end: name, when: boundedCondition.optional(), message: z.string().max(500) })
          .strict(),
      )
      .max(100)
      .optional(),
    unique: z
      .array(
        z
          .object({
            name,
            fields: z.array(name).min(1).max(STORED_TABLE_FIELDS_MAX),
            when: boundedCondition.optional(),
            message: z.string().max(500),
          })
          .strict(),
      )
      .max(100)
      .optional(),
    search: z.array(name).max(500).optional(),
  })
  .strict();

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
const dateField = z.object({ ...base, type: z.literal("date"), time: z.boolean().optional() }).strict();
const option = z.string().min(1).max(200);
const listSelectField = z.object({ ...base, type: z.literal("select"), options: z.array(option).min(1).max(500) }).strict();
// what an option shows in: a colour of the platform palette, by option (no colour of its own); a list's choice column
// shows plain words, so its options carry none
const selectField = listSelectField.extend({ colors: z.record(option, z.enum(CAPABILITY_RESOURCE_COLORS)).optional() }).strict();
const listField = z.union([textField, integerField, decimalField, moneyField, listSelectField]);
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
  z.object({ ...base, type: z.literal("longtext") }).strict(),
  z.object({ ...base, type: z.literal("boolean") }).strict(),
  z.object({ ...base, type: z.literal("app"), app: z.string().regex(/^[a-z][a-z0-9-]{0,62}$/) }).strict(),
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
    record: label.optional(),
    fields: z.array(field),
    rules: TableRulesSchema,
  })
  .strict();
const group = z.object({ name: z.string().trim().min(1).max(200), tables: z.array(name).max(200) }).strict();
const baseSchema = z
  .object({ version: z.number().int().min(0), tables: z.array(table).max(200), groups: z.array(group).max(50).optional() })
  .strict();

/** Parse a schema from outside, or refuse it with code "schema". */
export function parseSchema(input: unknown): BaseSchema {
  const parsed = baseSchema.safeParse(input);
  if (!parsed.success) throw new GridsDbError(`invalid schema: ${parsed.error.issues[0]?.message ?? "unknown"}`, "schema");
  const issue = meaningIssue(parsed.data);
  if (issue) throw new GridsDbError(`invalid schema: ${issue}`, "schema");
  return parsed.data;
}

/** Limits guard growth, never opening or restoring a previously accepted schema. */
export function checkSchemaGrowth(next: BaseSchema, current?: BaseSchema): void {
  checkFileCollectionGrowth(next.tables, current?.tables);
  for (const table of next.tables) {
    const old = current?.tables.find((t) => t.name === table.name);
    if (table.fields.length > Math.max(TABLE_FIELDS_MAX, old?.fields.length ?? 0))
      throw new GridsDbError(
        `A table has at most ${TABLE_FIELDS_MAX} fields, including computed fields; ${table.name} cannot grow.`,
        "schema",
      );
    if (
      !old?.rules.finalise &&
      table.rules.finalise &&
      table.fields.length + systemColumns.length + finaliseColumns.length > RSQL_COLUMN_MAX
    )
      throw new GridsDbError(`${table.name} has too many fields to enable finalisation; remove fields first.`, "schema");
  }
}

/** A legacy table can be read and shrunk even when a temporary conversion column no longer fits. */
export function checkTypeChangeCapacity(table: Table, columns = storedColumns(table).length): void {
  if (columns + TYPE_CHANGE_COLUMNS > RSQL_COLUMN_MAX)
    throw new GridsDbError(`${table.name} has no room for a temporary type-conversion column; remove fields first.`, "schema");
}

const reserved = new Set([...systemColumns, "state", "finalised_at", "finalised_by", "rowid", "oid", "_rowid_"]);
const numeric = (f: Field | ListField | undefined) => !!f && ["integer", "decimal", "money", "sum", "refsum"].includes(f.type);
const duplicate = (names: string[]) => names.find((n, i) => names.indexOf(n) !== i);

/**
 * Exact rationals have no size bound of their own (stdlib decimal review): a formula or rule tree
 * is at most 8 levels deep (as Grids formulas today) and 64 nodes large. With constants of at most
 * 27 digits, every exact intermediate stays below about 1,800 digits.
 */
const MAX_DEPTH = 8;
const MAX_NODES = 64;
function treeSize(node: Formula | Condition | { text: string }): { nodes: number; depth: number } {
  const kids: (Formula | Condition | { text: string })[] =
    "ref" in node || "const" in node || "text" in node
      ? []
      : node.op === "if"
        ? [node.cond, node.then, node.else]
        : node.op === "not"
          ? [node.arg]
          : "args" in node
            ? node.args
            : [];
  const sizes = kids.map(treeSize);
  return { nodes: 1 + sizes.reduce((n, s) => n + s.nodes, 0), depth: 1 + Math.max(0, ...sizes.map((s) => s.depth)) };
}
const tooLarge = (node: Formula | Condition) => {
  const { nodes, depth } = treeSize(node);
  return depth > MAX_DEPTH || nodes > MAX_NODES;
};

const usesDraft = (condition: Condition): boolean =>
  condition.op === "draft" ||
  (condition.op === "not" && usesDraft(condition.arg)) ||
  ((condition.op === "and" || condition.op === "or") && condition.args.some(usesDraft));

/** What shape alone cannot show: names that collide and references that do not resolve. */
function meaningIssue(schema: BaseSchema): string | null {
  const tables = new Map(schema.tables.map((t) => [t.name, t]));
  const dup = duplicate(schema.tables.map((t) => t.name));
  if (dup) return `table ${dup} twice`;
  // SQLite's schema names and catalog: a table named like them could make a qualified name look harmless.
  const sqliteName = schema.tables.find((t) => ["main", "temp"].includes(t.name) || t.name.startsWith("sqlite_"));
  if (sqliteName) return `${sqliteName.name} is a reserved table name`;
  const groups = schema.groups ?? [];
  const dupGroup = duplicate(groups.map((g) => g.name));
  if (dupGroup) return `group ${dupGroup} twice`;
  const grouped = groups.flatMap((g) => g.tables);
  const unknown = grouped.find((n) => !tables.has(n));
  if (unknown) return `a group names the unknown table ${unknown}`;
  const twice = duplicate(grouped);
  if (twice) return `table ${twice} is in two groups`;
  for (const t of schema.tables) {
    const field = (name: string) => t.fields.find((f) => f.name === name);
    const dupField = duplicate(t.fields.map((f) => f.name));
    if (dupField) return `${t.name}.${dupField} twice`;
    for (const f of t.fields) {
      const at = `${t.name}.${f.name}`;
      if (reserved.has(f.name) || f.name.startsWith("grids_")) return `${at} is a reserved name`;
      if (f.type === "reference" && !tables.has(f.table)) return `${at} points to an unknown table`;
      if (f.type === "select" && Object.keys(f.colors ?? {}).some((choice) => !f.options.includes(choice)))
        return `${at} colours a choice it does not offer`;
      if (f.type === "decimal" && f.min !== undefined && f.min.replace("-", "").split(".")[0]!.length + f.scale > 15)
        return `${at} minimum does not fit 15 digits`;
      if (f.type === "decimal" && f.min !== undefined && (f.min.split(".")[1]?.length ?? 0) > f.scale)
        return `${at} minimum has more places than the field`;
      if (f.type === "sum") {
        const list = field(f.list);
        if (list?.type !== "list" || !numeric(list.fields.find((x) => x.name === f.of))) return `${at} sums no number column of a list`;
      }
      if (f.type === "refsum") {
        const child = tables.get(f.table);
        const ref = child?.fields.find((x) => x.name === f.ref);
        if (ref?.type !== "reference" || ref.table !== t.name || !numeric(child?.fields.find((x) => x.name === f.of)))
          return `${at} sums no number of records that point here`;
      }
      if ("formula" in f && f.formula && tooLarge(f.formula)) return `${at} formula is too large`;
      if (f.type === "list" && f.fields.some((x) => "formula" in x && !!x.formula && tooLarge(x.formula)))
        return `${at} formula is too large`;
      if ("formula" in f && f.formula && formulaRefs(f.formula).some((r) => !numeric(field(r))))
        return `${at} uses an unknown or non-number field`;
      if (f.type === "list") {
        const dupSub = duplicate(f.fields.map((x) => x.name));
        if (dupSub) return `${at}.${dupSub} twice`;
        for (const x of f.fields)
          if ("formula" in x && x.formula && formulaRefs(x.formula).some((r) => !numeric(f.fields.find((y) => y.name === r))))
            return `${at}.${x.name} uses an unknown or non-number column`;
        if (f.search?.some((n) => !f.fields.some((x) => x.name === n))) return `${at} searches an unknown column`;
      }
    }
    const fin = t.rules.finalise;
    if (fin) {
      if (field(fin.sequenceField)?.type !== "sequence") return `${t.name} finalises without a number field`;
      if (fin.requires?.some((n) => !field(n))) return `${t.name} requires an unknown field`;
    }
    const rev = t.rules.reversal;
    if (rev) {
      if (!fin) return `${t.name} reverses without finalisation`;
      const back = field("reverses_id");
      if (back?.type !== "reference" || back.table !== t.name) return `${t.name} reverses without reverses_id`;
      if (rev.negate.some((n) => !numeric(field(n)))) return `${t.name} negates an unknown or non-number field`;
      const list = field(rev.invert.list);
      if (list?.type !== "list" || !numeric(list.fields.find((x) => x.name === rev.invert.column)))
        return `${t.name} inverts an unknown column`;
    }
    if (t.rules.search?.some((n) => !field(n))) return `${t.name} searches an unknown field`;
    if ((t.rules.checks ?? []).some((c) => tooLarge(c.when))) return `${t.name} rule is too large`;
    if (!fin && (t.rules.checks ?? []).some((c) => usesDraft(c.when))) return `${t.name} uses a draft condition without finalisation`;
    for (const rule of t.rules.noOverlap ?? []) {
      if (rule.when && !fin && usesDraft(rule.when)) return `${t.name} uses a draft condition without finalisation`;
      if (field(rule.reference)?.type !== "reference") return `${t.name} rule ${rule.name} needs a reference field`;
      const start = field(rule.start),
        end = field(rule.end);
      if (start?.type !== "date" || end?.type !== "date" || rule.start === rule.end || !!start.time !== !!end.time)
        return `${t.name} rule ${rule.name} needs two distinct dates with the same time setting`;
    }
    for (const rule of t.rules.unique ?? []) {
      if (duplicate(rule.fields)) return `${t.name} rule ${rule.name} repeats a field`;
      for (const name of rule.fields) {
        const f = field(name);
        if (!f || !stored(t, f) || ["list", "file", "app", "longtext"].includes(f.type) || (f.type === "person" && f.multiple))
          return `${t.name} rule ${rule.name} needs stored scalar fields: ${name}`;
      }
      if (rule.when && tooLarge(rule.when)) return `${t.name} rule ${rule.name} is too large`;
      if (rule.when && !fin && usesDraft(rule.when)) return `${t.name} uses a draft condition without finalisation`;
    }
    const dupRule = duplicate([...(t.rules.checks ?? []), ...(t.rules.unique ?? []), ...(t.rules.noOverlap ?? [])].map((c) => c.name));
    if (dupRule) return `${t.name} rule ${dupRule} twice`;
    try {
      for (const c of [
        ...(t.rules.checks ?? []),
        ...(t.rules.unique ?? []).filter((c) => c.when),
        ...(t.rules.noOverlap ?? []).filter((c) => c.when),
      ])
        conditionSql(c.when!, t.fields, (name) => {
          const referenced = field(name);
          if (referenced && !stored(t, referenced)) throw new FormulaError(`rule ${c.name} cannot use non-stored field ${name}`);
          return name;
        });
    } catch (e) {
      if (e instanceof FormulaError) return `${t.name}: ${e.message}`;
      throw e;
    }
  }
  // Generated objects (triggers, indexes, side and search tables) must not collide with each other or a table.
  const objects = schema.tables.flatMap((t) => [
    t.name,
    ...tableTriggers(t, schema).map((x) => x.name),
    ...[...tableSupport(t), searchDdl(t) ?? ""].flatMap(
      (sql) => /^CREATE (?:VIRTUAL |UNIQUE )?(?:TABLE|INDEX) "([^"]+)"/.exec(sql)?.[1] ?? [],
    ),
  ]);
  const clash = duplicate(objects);
  return clash ? `generated schema object ${clash} collides; rename the table, field or rule` : null;
}
