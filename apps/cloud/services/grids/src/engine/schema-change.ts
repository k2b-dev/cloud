import { type Actor, type GridsBase, textToScaled } from "./base";
import {
  AUDIT_ID,
  columnDef,
  retiredGuard,
  reversalBad,
  rowRules,
  SEQUENCES_KEEP,
  searchDdl,
  searchExpr,
  storedColumns,
  tableDdl,
  tableIndexes,
  tableTriggers,
} from "./ddl";
import { conditionRefs, formulaSql } from "./formula";
import { type BaseSchema, type Field, type ListField, scaleOf, stored, type Table } from "./model";
import { overlapInvalidIds } from "./no-overlap";
import { checkSchemaGrowth, checkTypeChangeCapacity, parseSchema } from "./schema";
import {
  allSql,
  checkSchemaStatements,
  checkSchemaTransaction,
  either,
  SQL_TRANSACTION_STATEMENTS,
  schemaBatches,
  sumSql,
} from "./schema-sql";
import { type BaseStore, GridsDbError, type Statement } from "./store";
import { beginTableLifetime } from "./table-lifetimes";
import { type RemovedValues, trashWithout } from "./trash";
import { uniqueRuleDuplicates } from "./unique-rules";

const q = (name: string) => `"${name.replace(/"/g, '""')}"`;
const literal = (value: string) => `'${value.replace(/'/g, "''")}'`;
const NOW = "(SELECT now FROM grids_context WHERE id = 1)";
const ACTOR = "(SELECT actor FROM grids_context WHERE id = 1)";

/** What one schema change does, table by table. */
export type SchemaStep =
  | { kind: "add_table" | "remove_table" | "edit_table" | "edit_rules"; table: string }
  | { kind: "add_field" | "remove_field" | "change_type" | "edit_field"; table: string; field: string }
  /** The whole base went back to its backup from before version `before`. */
  | { kind: "restore"; before: number };

/** What a schema change would do to the stored records, read before anything changes. */
export type SchemaPreview = {
  version: number;
  steps: SchemaStep[];
  /** Removing a field or table or changing a type loses data: a backup is taken first. */
  destructive: boolean;
  /** Finalised records whose values the change would touch: the change cannot be made. */
  blocked: { table: string; field?: string; finalised: number }[];
  /** Tables must keep their trash until it has been restored or explicitly purged. */
  trashed: { table: string; records: number }[];
  /** Retargeted references still held by trashed records block the change. */
  trashReferences: { table: string; field: string; records: number }[];
  /** Existing IDs absent from a retargeted reference’s new table. */
  references: { table: string; field: string; target: string; missing: number }[];
  /** A text field that becomes a number: how many values convert, and the first that do not. */
  conversions: {
    table: string;
    field: string;
    convertible: number;
    empty: number;
    failingCount: number;
    failing: { id: number; value: unknown }[];
  }[];
  /** Records that would break the new rules (required, options, length, minimum, table rules). */
  violations: { table: string; rows: number; ids: number[] }[];
  /** Fields or compound keys that become unique while values repeat. */
  duplicates: { table: string; field?: string; values: number; rule?: string; fields?: string[] }[];
};

type Plan = {
  next: BaseSchema;
  steps: SchemaStep[];
  destructive: boolean;
  /** Fields whose finalised values the change would touch (removed, retyped, newly computed). */
  touches: { table: string; field?: string }[];
  /** Type changes text → number. */
  retypes: { table: string; field: string; to: Extract<Field, { type: "integer" | "decimal" }> }[];
  retargets: { table: string; field: string; target: string }[];
  /** Tables whose rows are rechecked against the new rules. */
  recheck: Table[];
  statements: Statement[];
};

const fieldsOf = (t: Table | undefined) => new Map((t?.fields ?? []).map((f) => [f.name, f]));

/**
 * Numbers are stored as integers scaled to their places, money in its currency: a field or list column that keeps its
 * type but changes its places or its currency would give every stored value another meaning. Such a change waits for
 * a conversion of its own; this names what it touches ("" for the field, ".column" for a list column), or null.
 */
function placesChanged(prev: Field | ListField, next: Field | ListField): string | null {
  if (prev.type !== next.type) return null;
  if ((prev.type === "decimal" || prev.type === "money") && scaleOf(prev) !== scaleOf(next)) return "";
  if (prev.type === "money" && next.type === "money" && prev.currency !== next.currency) return "";
  if (prev.type === "list" && next.type === "list")
    for (const column of next.fields) {
      const before = prev.fields.find((x) => x.name === column.name);
      if (before && (before.type !== column.type || placesChanged(before, column) !== null)) return `.${column.name}`;
    }
  return null;
}

/** List columns a change takes away: their values in every stored list go with them. */
const removedColumns = (prev: Field, next: Field) =>
  prev.type === "list" && next.type === "list" ? prev.fields.filter((x) => !next.fields.some((y) => y.name === x.name)) : [];
const computed = (t: Table, f: Field) => f.type === "sum" || f.type === "refsum" || ("formula" in f && !!f.formula && stored(t, f));
const sameShape = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Text → number conversion of one field, valid only where the new field's own rules hold too. */
const conversion = (field: string, to: Extract<Field, { type: "integer" | "decimal" }>) => {
  const { valid, value } = textToScaled(q(field), to.type === "decimal" ? to.scale : 0);
  const rules = [valid];
  if (to.required) rules.push(`(${value}) IS NOT NULL`);
  return { ok: allSql(rules), value };
};

/**
 * Plan a change from the stored schema to `requested`. Rules, uniqueness and search are generated objects: those
 * that differ are dropped and created again. Tables whose columns change lose all their triggers for the change, so
 * conversions and backfills run without stamps, locks or audit; finalised values they would touch block the change.
 */
export function planSchemaChange(current: BaseSchema, requested: BaseSchema): Plan {
  const next = parseSchema({ ...requested, version: current.version + 1 });
  checkSchemaGrowth(next, current);
  const before = new Map(current.tables.map((t) => [t.name, t]));
  const after = new Map(next.tables.map((t) => [t.name, t]));
  const steps: SchemaStep[] = [];
  const touches: Plan["touches"] = [];
  const retypes: Plan["retypes"] = [];
  const recheck: Table[] = [];
  const structural = new Set<string>();
  const retargets: Plan["retargets"] = [];
  const ddl: Statement[] = [];
  const refsumFills: Statement[] = [];
  const backfill: Statement[] = [];
  const removedValues: RemovedValues[] = [];
  let destructive = false;

  for (const [name, old] of before) {
    if (after.has(name)) continue;
    if (next.tables.some((t) => t.fields.some((f) => (f.type === "reference" || f.type === "refsum") && f.table === name)))
      throw new GridsDbError(`${name} is still referenced`, "schema");
    if (current.tables.some((t) => t.name !== name && t.fields.some((f) => f.type === "reference" && f.table === name)))
      throw new GridsDbError(`remove the fields that point to ${name} first`, "schema");
    steps.push({ kind: "remove_table", table: name });
    structural.add(name);
    touches.push({ table: name });
    destructive = true;
    if (old.fields.some((f) => f.type === "refsum")) ddl.push({ sql: `DROP TABLE ${q(`grids_sums_${name}`)}` });
    ddl.push(
      { sql: `UPDATE grids_table_lifetimes SET last_audit_id = ${AUDIT_ID} - 1 WHERE name = ? AND last_audit_id IS NULL`, params: [name] },
      { sql: `DROP TABLE ${q(name)}` },
      // The table's running numbers go with it. Finalised records block the removal above, so these numbers name
      // nothing issued; the guard against deleting them steps aside for this one statement of the change.
      { sql: "DROP TRIGGER grids_sequences_keep" },
      { sql: "DELETE FROM grids_sequences WHERE name LIKE ? ESCAPE '\\'", params: [`${name.replace(/_/g, "\\_")}.%`] },
      { sql: SEQUENCES_KEEP },
      { sql: "DELETE FROM grids_views WHERE table_name = ?", params: [name] },
      { sql: "DELETE FROM grids_meta WHERE key = 'display:' || ?", params: [name] },
    );
  }

  for (const [name, t] of after) {
    const old = before.get(name);
    if (!old) {
      steps.push({ kind: "add_table", table: name });
      structural.add(name);
      ddl.push(beginTableLifetime(name, AUDIT_ID), { sql: tableDdl(t) });
      const refsums = t.fields.filter((f) => f.type === "refsum");
      if (refsums.length)
        ddl.push({
          sql: `CREATE TABLE ${q(`grids_sums_${name}`)} (id INTEGER PRIMARY KEY, ${refsums.map((f) => `${q(f.name)} INTEGER NOT NULL DEFAULT 0`).join(", ")}) STRICT`,
        });
      if (t.rules.finalise) ddl.push(sequenceRow(t));
      continue;
    }
    const was = fieldsOf(old);
    const is = fieldsOf(t);
    const T = q(name);
    let columns = storedColumns(old).length;
    const gone: RemovedValues = { table: name, fields: [], columns: [] };
    for (const [fname, f] of was) {
      if (is.has(fname)) continue;
      if (f.type === "reference") throw new GridsDbError(`removing the reference field ${fname} is not available yet`, "schema");
      steps.push({ kind: "remove_field", table: name, field: fname });
      structural.add(name);
      touches.push({ table: name, field: fname });
      destructive = true;
      if (f.type === "refsum") ddl.push(...dropSideColumn(old, t, fname));
      else if (stored(old, f)) {
        ddl.push({ sql: `ALTER TABLE ${T} DROP COLUMN ${q(fname)}` });
        gone.fields.push(fname);
        columns--;
      }
    }
    for (const [fname, f] of is) {
      const prev = was.get(fname);
      if (!prev) {
        steps.push({ kind: "add_field", table: name, field: fname });
        structural.add(name);
        if (f.type === "refsum") {
          const side = addSideColumn(old, t, f);
          ddl.push(...side.ddl);
          refsumFills.push(side.fill);
        } else if (stored(t, f)) {
          columns++;
          ddl.push({ sql: `ALTER TABLE ${T} ADD COLUMN ${columnDef(f, t)}` });
          if (computed(t, f)) {
            touches.push({ table: name, field: fname });
            backfill.push(backfillOf(t, f));
          }
        }
        continue;
      }
      if (prev.type !== f.type) {
        checkTypeChangeCapacity(old, columns);
        if (prev.type !== "text" || (f.type !== "integer" && f.type !== "decimal"))
          throw new GridsDbError(`changing ${fname} from ${prev.type} to ${f.type} is not available yet`, "schema");
        if (
          prev.unique ||
          old.rules.unique?.some((rule) => rule.fields.includes(fname) || (rule.when && conditionRefs(rule.when).includes(fname)))
        )
          throw new GridsDbError(`${fname} is unique; it cannot change its type`, "schema");
        if (old.rules.noOverlap?.some((rule) => rule.when && conditionRefs(rule.when).includes(fname)))
          throw new GridsDbError(`${fname} is used by an overlap condition; disable the rule before changing its type`, "schema");
        steps.push({ kind: "change_type", table: name, field: fname });
        structural.add(name);
        touches.push({ table: name, field: fname });
        retypes.push({ table: name, field: fname, to: f });
        destructive = true;
        const tmp = q(`${fname}__v${next.version}`);
        const conv = conversion(fname, f);
        ddl.push(
          { sql: `ALTER TABLE ${T} ADD COLUMN ${tmp} INTEGER` },
          {
            sql: `UPDATE ${T} SET ${tmp} = CASE WHEN ${conv.ok} THEN ${conv.value} END, revision = revision + 1 WHERE ${q(fname)} IS NOT NULL`,
          },
          {
            sql: `INSERT INTO grids_audit (id, at, actor, table_name, row_id, op, before, after) SELECT (${AUDIT_ID} - 1 + row_number() OVER (ORDER BY id)), ${NOW}, ${ACTOR}, ?, id, 'update', json_object(?, ${q(fname)}), json_object(?, ${tmp}) FROM ${T} WHERE ${q(fname)} IS NOT NULL`,
            params: [name, fname, fname],
          },
          { sql: `ALTER TABLE ${T} DROP COLUMN ${q(fname)}` },
          { sql: `ALTER TABLE ${T} RENAME COLUMN ${tmp} TO ${q(fname)}` },
        );
        continue;
      }
      if (!sameShape(prev, f)) {
        const places = placesChanged(prev, f);
        if (places !== null) throw new GridsDbError(`changing the places of ${fname}${places} is not available yet`, "schema");
        if (computed(t, f) && !sameShape({ ...prev, label: undefined }, { ...f, label: undefined }))
          throw new GridsDbError(`changing how ${fname} is computed is not available yet`, "schema");
        if (prev.type === "reference" && f.type === "reference" && prev.table !== f.table) {
          checkTypeChangeCapacity(old, columns);
          structural.add(name);
          retargets.push({ table: name, field: fname, target: f.table });
          touches.push({ table: name, field: fname });
          destructive = true;
          // Swap the column, not the table: inbound references keep their target. Deferred foreign keys
          // validate every copied ID against the new target at commit; no value is silently cleared.
          const temporary = "grids_reference_swap";
          ddl.push(
            { sql: `ALTER TABLE ${T} ADD COLUMN ${columnDef({ ...f, name: temporary }, t)}` },
            { sql: `UPDATE ${T} SET ${q(temporary)} = ${q(fname)}` },
            { sql: `ALTER TABLE ${T} DROP COLUMN ${q(fname)}` },
            { sql: `ALTER TABLE ${T} RENAME COLUMN ${q(temporary)} TO ${q(fname)}` },
          );
        }
        // A removed list column loses data like a removed field: a backup first, and finalised lists block it.
        const removed = removedColumns(prev, f);
        if (removed.length) {
          destructive = true;
          structural.add(name);
          touches.push({ table: name, field: fname });
          ddl.push({
            sql: `UPDATE ${T} SET ${q(fname)} = (SELECT json_group_array(json_remove(j.value, ${removed.map(() => "?").join(", ")})) FROM json_each(${T}.${q(fname)}) j) WHERE ${q(fname)} <> '[]'`,
            params: removed.map((column) => `$.${column.name}`),
          });
          gone.columns.push({ list: fname, names: removed.map((column) => column.name) });
        }
        steps.push({ kind: "edit_field", table: name, field: fname });
      }
    }
    if (gone.fields.length || gone.columns.length) removedValues.push(gone);
    if (old.rules.finalise && !t.rules.finalise) throw new GridsDbError(`${name} cannot stop being finalisable yet`, "schema");
    if (old.rules.finalise && t.rules.finalise && old.rules.finalise.sequenceField !== t.rules.finalise.sequenceField)
      throw new GridsDbError(`${name} cannot change its finalisation number field`, "schema");
    if (!old.rules.finalise && t.rules.finalise) {
      structural.add(name);
      ddl.push(
        { sql: `ALTER TABLE ${T} ADD COLUMN state TEXT NOT NULL DEFAULT 'draft'` },
        { sql: `ALTER TABLE ${T} ADD COLUMN finalised_at TEXT` },
        { sql: `ALTER TABLE ${T} ADD COLUMN finalised_by TEXT` },
        sequenceRow(t),
      );
    }
    if (!sameShape(old.rules, t.rules)) steps.push({ kind: "edit_rules", table: name });
    if (!sameShape({ ...old, fields: [], rules: {} }, { ...t, fields: [], rules: {} }) || !sameShape([...was.keys()], [...is.keys()]))
      steps.push({ kind: "edit_table", table: name });
    if (!sameShape(old.fields, t.fields) || !sameShape(old.rules, t.rules)) recheck.push(t);
  }

  // Generated objects: drop what differs or goes, create what differs or comes.
  const drops: Statement[] = [];
  // Search tables before indexes before triggers: rsql compiles a trigger body when it is created.
  const searches: Statement[] = [];
  const indexes: Statement[] = [];
  const triggers: Statement[] = [];
  for (const name of new Set([...before.keys(), ...after.keys()])) {
    const old = before.get(name);
    const now = after.get(name);
    const triggersBefore = new Map((old ? tableTriggers(old, current) : []).map((x) => [x.name, x.sql]));
    const triggersAfter = new Map((now ? tableTriggers(now, next) : []).map((x) => [x.name, x.sql]));
    const all = structural.has(name);
    for (const [trigger, sql] of triggersBefore)
      if (all || triggersAfter.get(trigger) !== sql) drops.push({ sql: `DROP TRIGGER ${q(trigger)}` });
    for (const [trigger, sql] of triggersAfter) if (all || triggersBefore.get(trigger) !== sql) triggers.push({ sql });
    const indexName = (sql: string) => /INDEX "([^"]+)"/.exec(sql)![1]!;
    const indexesBefore = new Map((old ? tableIndexes(old) : []).map((sql) => [indexName(sql), sql]));
    const indexesAfter = new Map((now ? tableIndexes(now) : []).map((sql) => [indexName(sql), sql]));
    // Only indexes naming a swapped column must step aside for DROP COLUMN.
    const swapped = (sql: string) => retargets.some((r) => r.table === name && sql.slice(sql.indexOf(" (")).includes(q(r.field)));
    for (const [index, sql] of indexesBefore)
      if ((swapped(sql) || indexesAfter.get(index) !== sql) && now) drops.push({ sql: `DROP INDEX ${q(index)}` });
    for (const [index, sql] of indexesAfter) if (swapped(sql) || indexesBefore.get(index) !== sql) indexes.push({ sql });
    const searchBefore = old ? searchDdl(old) : null;
    const searchAfter = now ? searchDdl(now) : null;
    const searchChanged =
      searchBefore !== searchAfter || JSON.stringify(old && searchExpr(old)?.("r")) !== JSON.stringify(now && searchExpr(now)?.("r"));
    if (searchChanged || all) {
      if (searchBefore) drops.push({ sql: `DROP TABLE ${q(`${name}_search`)}` });
      if (searchAfter && now) {
        searches.push({ sql: searchAfter });
        searches.push({ sql: `INSERT INTO ${q(`${name}_search`)} (rowid, body) SELECT r.id, ${searchExpr(now)!("r")} FROM ${q(name)} r` });
      }
    }
  }
  // Keep refsum fills ahead of other backfills, as when they ran within the DDL phase.
  const statements = [...drops, ...ddl, ...trashWithout(removedValues), ...refsumFills, ...backfill, ...searches, ...indexes, ...triggers];
  checkSchemaStatements(statements);
  const plan = { next, steps, destructive, touches, retypes, retargets, recheck, statements };
  const scaffold = schemaScaffold(plan);
  if (statements.length + scaffold.before.length + scaffold.after.length > SQL_TRANSACTION_STATEMENTS)
    throw new GridsDbError("too many changes for one step; save them in parts", "schema");
  return plan;
}

const sequenceRow = (t: Table): Statement => {
  const f = t.fields.find((x) => x.name === t.rules.finalise!.sequenceField) as Extract<Field, { type: "sequence" }>;
  return {
    sql: "INSERT INTO grids_sequences (name, prefix, width, next) VALUES (?, ?, ?, 1)",
    params: [`${t.name}.${f.name}`, f.prefix, f.width],
  };
};

/** A computed field added to existing rows gets its values in SQL; triggers are down for the change. */
function backfillOf(t: Table, f: Field): Statement {
  const T = q(t.name);
  if (f.type === "sum")
    return {
      sql: `UPDATE ${T} SET ${q(f.name)} = coalesce((SELECT sum(json_extract(j.value, ?)) FROM json_each(${T}.${q(f.list)}) j), 0)`,
      params: [`$.${f.of}`],
    };
  const expr = formulaSql(f, t.fields as (Field | ListField)[], (name) => `${T}.${q(name)}`);
  if (!expr) throw new GridsDbError(`${f.name} is computed only by Grids and can be added to an empty table only`, "schema_empty");
  return { sql: `UPDATE ${T} SET ${q(f.name)} = ${expr}` };
}

const sideTable = (t: Table) => q(`grids_sums_${t.name}`);
function addSideColumn(old: Table, t: Table, f: Extract<Field, { type: "refsum" }>): { ddl: Statement[]; fill: Statement } {
  // The source table can be added later in this change: fill only after all DDL has run.
  const fill = {
    sql: `UPDATE ${sideTable(t)} SET ${q(f.name)} = coalesce((SELECT sum(c.${q(f.of)}) FROM ${q(f.table)} c WHERE c.${q(f.ref)} = ${sideTable(t)}.id), 0)`,
  };
  if (old.fields.some((x) => x.type === "refsum"))
    return { ddl: [{ sql: `ALTER TABLE ${sideTable(t)} ADD COLUMN ${q(f.name)} INTEGER NOT NULL DEFAULT 0` }], fill };
  return {
    ddl: [
      { sql: `CREATE TABLE ${sideTable(t)} (id INTEGER PRIMARY KEY, ${q(f.name)} INTEGER NOT NULL DEFAULT 0) STRICT` },
      { sql: `INSERT INTO ${sideTable(t)} (id) SELECT id FROM ${q(t.name)}` },
    ],
    fill,
  };
}
function dropSideColumn(old: Table, t: Table, field: string): Statement[] {
  return t.fields.some((x) => x.type === "refsum")
    ? [{ sql: `ALTER TABLE ${sideTable(old)} DROP COLUMN ${q(field)}` }]
    : [{ sql: `DROP TABLE ${sideTable(old)}` }];
}

const read = async (base: GridsBase, sql: string, params: Statement["params"] = []) =>
  (await base.store.transaction([{ sql, params, mode: "query" }]))[0]!.data ?? [];

/** Count finalised records with a value in each touched field (or at all, for a removed table). */
const finalisedTouches = (current: BaseSchema, plan: Plan) =>
  plan.touches
    .map((touch) => {
      const t = current.tables.find((x) => x.name === touch.table) ?? plan.next.tables.find((x) => x.name === touch.table)!;
      if (!t.rules.finalise || !current.tables.some((x) => x.name === t.name)) return null;
      const existing = touch.field ? current.tables.find((x) => x.name === t.name)!.fields.find((f) => f.name === touch.field) : undefined;
      // A new computed field writes every row; an existing one only rows that hold a value.
      const value = touch.field && existing && stored(t, existing) ? ` AND ${q(touch.field)} IS NOT NULL` : "";
      return { touch, sql: `(SELECT count(*) FROM ${q(t.name)} WHERE state = 'final'${value})` };
    })
    .filter((x) => x !== null);

/** Rules of the new table that the stored rows can already be checked against (fields that exist with that type). */
function changedOverlap(current: Table, next: Table): NonNullable<Table["rules"]["noOverlap"]> {
  return (next.rules.noOverlap ?? []).filter(
    (rule) =>
      !current.rules.noOverlap?.some((before) => sameShape(before, rule)) ||
      [rule.start, rule.end].some((name) => {
        const before = current.fields.find((field) => field.name === name),
          after = next.fields.find((field) => field.name === name);
        return before?.type === "date" && after?.type === "date" && !!before.time !== !!after.time;
      }),
  );
}
function checkableNow(current: Table, next: Table): Table {
  const was = fieldsOf(current);
  const fields = next.fields.filter((f) => was.get(f.name)?.type === f.type && stored(current, was.get(f.name)!));
  const names = new Set(fields.map((f) => f.name));
  const checks = (next.rules.checks ?? []).filter((c) =>
    conditionRefs(c.when).every((name) => names.has(name) || (name === "state" && !!next.rules.finalise)),
  );
  const finalise =
    next.rules.finalise && names.has(next.rules.finalise.sequenceField)
      ? { ...next.rules.finalise, requires: next.rules.finalise.requires?.filter((name) => names.has(name)) }
      : undefined;
  const rev = next.rules.reversal;
  const reversal =
    rev && names.has("reverses_id") && names.has(rev.invert.list) && rev.negate.every((name) => names.has(name)) ? rev : undefined;
  const noOverlap = changedOverlap(current, next).filter((rule) =>
    [rule.reference, rule.start, rule.end, ...(rule.when ? conditionRefs(rule.when) : [])].every(
      (name) => names.has(name) || (name === "state" && !!current.rules.finalise),
    ),
  );
  return { ...next, fields, rules: { checks, finalise, reversal, noOverlap } };
}
const violationSql = (t: Table, draft = false) => {
  // Before the first finalisation rule, state and finalisation stamps have no physical columns yet.
  const checkable = draft ? { ...t, rules: { ...t.rules, finalise: undefined } } : t;
  const bad = rowRules(checkable, "r", draft ? "draft" : undefined).map((rule) => rule.bad);
  const overlaps = (t.rules.noOverlap ?? []).map((rule) => overlapInvalidIds(t, rule));
  for (const sql of overlaps) bad.push(`r.id IN (${sql})`);
  if (draft && t.rules.finalise) bad.push(`r.${q(t.rules.finalise.sequenceField)} IS NOT NULL`);
  const required = draft ? [] : (t.rules.finalise?.requires ?? []);
  if (required.length) bad.push(`r.state = 'final' AND ${either(required.map((name) => `r.${q(name)} IS NULL`))}`);
  if (t.rules.reversal) bad.push(draft ? "r.reverses_id IS NOT NULL" : reversalBad(t, "r"));
  return either(bad);
};

/**
 * What the change would do, from the stored records, without changing anything. `signal`: the caller is gone (a
 * browser that moved on); no further statement runs and the preview rejects.
 */
export async function previewSchema(base: GridsBase, requested: BaseSchema, signal?: AbortSignal): Promise<SchemaPreview> {
  const ask = (sql: string, params?: Statement["params"]) => {
    signal?.throwIfAborted();
    return read(base, sql, params);
  };
  const plan = planSchemaChange(base.schema, requested);
  const blocked: SchemaPreview["blocked"] = [];
  const trashed: SchemaPreview["trashed"] = [];
  for (const step of plan.steps)
    if (step.kind === "remove_table") {
      const [row] = await ask("SELECT count(*) AS n FROM grids_trash WHERE table_name = ?", [step.table]);
      if (Number(row!.n)) trashed.push({ table: step.table, records: Number(row!.n) });
    }
  const trashReferences: SchemaPreview["trashReferences"] = [];
  const references: SchemaPreview["references"] = [];
  for (const ref of plan.retargets) {
    const [trash] = await ask("SELECT count(*) AS n FROM grids_trash WHERE table_name = ? AND json_extract(record, ?) IS NOT NULL", [
      ref.table,
      `$.${ref.field}`,
    ]);
    if (Number(trash!.n)) trashReferences.push({ table: ref.table, field: ref.field, records: Number(trash!.n) });
    const exists = base.schema.tables.some((t) => t.name === ref.target);
    const [missing] = await ask(
      `SELECT count(*) AS n FROM ${q(ref.table)} r WHERE r.${q(ref.field)} IS NOT NULL${exists ? ` AND NOT EXISTS (SELECT 1 FROM ${q(ref.target)} target WHERE target.id = r.${q(ref.field)})` : ""}`,
    );
    if (Number(missing!.n)) references.push({ ...ref, missing: Number(missing!.n) });
  }
  for (const { touch, sql } of finalisedTouches(base.schema, plan)) {
    const [row] = await ask(`SELECT ${sql} AS n`);
    if ((row!.n as number) > 0) blocked.push({ ...touch, finalised: row!.n as number });
  }
  const conversions: SchemaPreview["conversions"] = [];
  for (const retype of plan.retypes) {
    const col = q(retype.field);
    const conv = conversion(retype.field, retype.to);
    const [stats] = await ask(
      `SELECT count(*) AS rows, sum(${col} IS NULL OR trim(${col}) = '') AS empty, sum(NOT ${conv.ok}) AS failed FROM ${q(retype.table)}`,
    );
    const failing = (await ask(`SELECT id, ${col} AS value FROM ${q(retype.table)} WHERE NOT ${conv.ok} ORDER BY id LIMIT 20`)) as {
      id: number;
      value: unknown;
    }[];
    const rows = (stats!.rows as number) ?? 0;
    const empty = (stats!.empty as number) ?? 0;
    const failingCount = (stats!.failed as number) ?? 0;
    conversions.push({
      table: retype.table,
      field: retype.field,
      convertible: Math.max(0, rows - empty - failingCount),
      empty,
      failingCount,
      failing,
    });
  }
  const violations: SchemaPreview["violations"] = [];
  const duplicates: SchemaPreview["duplicates"] = [];
  for (const t of plan.recheck) {
    const old = base.schema.tables.find((x) => x.name === t.name)!;
    for (const rule of t.rules.unique ?? []) {
      if (old.rules.unique?.some((before) => sameShape(before, rule))) continue;
      // Newly added/converted fields are checked by the index in the schema transaction.
      const refs = rule.when ? conditionRefs(rule.when) : [];
      if ([...rule.fields, ...refs].some((name) => !old.fields.some((f) => f.name === name) && !(name === "state" && old.rules.finalise)))
        continue;
      const [row] = await ask(uniqueRuleDuplicates(t, rule));
      if (Number(row!.n) > 0)
        duplicates.push({
          table: t.name,
          ...(rule.fields.length === 1 ? { field: rule.fields[0]! } : {}),
          fields: rule.fields,
          rule: rule.name,
          values: Number(row!.n),
        });
    }
    const bad = violationSql(checkableNow(old, t), !old.rules.finalise);
    const ids = (await ask(`SELECT r.id FROM ${q(t.name)} r WHERE ${bad} ORDER BY r.id LIMIT 20`)).map((row) => row.id as number);
    if (ids.length) {
      const [count] = await ask(`SELECT count(*) AS n FROM ${q(t.name)} r WHERE ${bad}`);
      violations.push({ table: t.name, rows: count!.n as number, ids });
    }
    for (const f of t.fields) {
      const prev = old.fields.find((x) => x.name === f.name);
      if (!prev && f.required && stored(t, f) && !computed(t, f)) {
        const [count] = await ask(`SELECT count(*) AS n FROM ${q(t.name)}`);
        if ((count!.n as number) > 0) {
          const sample = (await ask(`SELECT id FROM ${q(t.name)} ORDER BY id LIMIT 20`)).map((row) => row.id as number);
          violations.push({ table: t.name, rows: count!.n as number, ids: sample });
        }
      }
      if (
        (f.type === "text" && f.unique && prev?.type === "text" && !prev.unique) ||
        (f.type === "reference" && f.table === t.name && prev?.type === "reference" && prev.table !== t.name)
      ) {
        const [row] = await ask(`SELECT count(*) - count(DISTINCT ${q(f.name)}) AS n FROM ${q(t.name)} WHERE ${q(f.name)} IS NOT NULL`);
        if ((row!.n as number) > 0) duplicates.push({ table: t.name, field: f.name, values: row!.n as number });
      }
    }
  }
  return {
    version: plan.next.version,
    steps: plan.steps,
    destructive: plan.destructive,
    blocked,
    trashed,
    trashReferences,
    references,
    conversions,
    violations,
    duplicates,
  };
}

/** Preserve the engine's actionable refusals before asking a retention guard about content loss. */
export function assertSchemaPreview(preview: SchemaPreview, opts: { clearFailing?: boolean } = {}): void {
  if (preview.trashed.length || preview.trashReferences.length)
    throw new GridsDbError("Restore or remove affected trashed records before changing this schema.", "trash_schema");
  if (preview.references.length) throw new GridsDbError("existing references are absent from the new target", "reference");
  if (preview.blocked.length) throw new GridsDbError("finalised records hold values this change would touch", "blocked");
  if (!opts.clearFailing && preview.conversions.some((c) => c.failingCount > 0))
    throw new GridsDbError("values cannot be converted", "conversion");
  if (preview.violations.length) throw new GridsDbError("records would break the new rules", "schema_rows");
  if (preview.duplicates.length) throw new GridsDbError("values repeat in a field or combination of fields that becomes unique", "unique");
}

type SchemaWrite = (context: { actor: Actor; at: string; migration: Statement; rows: string }) => Statement;

/** Planning counts the same scaffold that apply uses, including the temporary retarget guard. */
function schemaScaffold(plan: Pick<Plan, "next" | "retargets">): { before: SchemaWrite[]; after: SchemaWrite[] } {
  const before: SchemaWrite[] = [
    ({ actor, at }) => ({ sql: "UPDATE grids_context SET actor = ?, now = ? WHERE id = 1", params: [actor.id, at] }),
    ({ migration }) => migration,
  ];
  if (plan.retargets.length) {
    // Refuse a trash write after preview in the same writer transaction as the schema change.
    before.unshift(() => ({
      sql: `CREATE TRIGGER grids_retarget_trash BEFORE INSERT ON grids_migrations WHEN ${either(plan.retargets.map((r) => `EXISTS (SELECT 1 FROM grids_trash WHERE table_name = ${literal(r.table)} AND json_extract(record, ${literal(`$.${r.field}`)}) IS NOT NULL)`))} BEGIN SELECT RAISE(ABORT, 'grids:trash_schema'); END`,
    }));
    before.push(() => ({ sql: "DROP TRIGGER grids_retarget_trash" }));
  }
  return {
    before,
    after: [
      () => ({ sql: "UPDATE grids_meta SET value = ? WHERE key = 'schema'", params: [JSON.stringify(plan.next)] }),
      ({ rows }) => ({
        sql: `UPDATE grids_migrations SET report = json_set(report, '$.recheck.rows', ${rows}) WHERE version = ?`,
        params: [plan.next.version],
      }),
      () => ({ sql: "UPDATE grids_context SET actor = NULL, now = NULL WHERE id = 1" }),
    ],
  };
}

/**
 * Apply a schema change in one transaction. The record of the change goes first and carries a recount of the
 * finalised values and conversions under the writer lock; after the change, the stored rows are counted against the
 * new rules. Either count aborts everything. A destructive change takes a backup first. `expectVersion` is the version
 * the caller saw: a change made in between fails with "changed". With `clearFailing`, values a type change cannot
 * convert become empty instead of refusing the change; a required field still refuses through the new rules.
 */
export async function applySchema(
  base: GridsBase,
  actor: Actor,
  requested: BaseSchema,
  opts: {
    expectVersion: number;
    backupName: string;
    clearFailing?: boolean;
    /** Reuse only for the same requested schema while retaining the base lock; commit rechecks still run. */
    preview?: SchemaPreview;
  },
): Promise<{ version: number; preview: SchemaPreview; backup: string | null }> {
  const [stored] = await base.store.query("SELECT value FROM grids_meta WHERE key = 'schema'");
  const current = parseSchema(JSON.parse(String(stored!.value)));
  if (opts.expectVersion !== current.version) throw new GridsDbError("the schema changed since it was read", "changed");
  base.schema = current;
  const plan = planSchemaChange(base.schema, requested);
  const preview = opts.preview ?? (await previewSchema(base, requested));
  if (preview.version !== plan.next.version) throw new GridsDbError("the schema preview is stale", "changed");
  assertSchemaPreview(preview, opts);
  for (const t of plan.next.tables)
    for (const f of t.fields) {
      const old = base.schema.tables.find((x) => x.name === t.name);
      if (old && !old.fields.some((x) => x.name === f.name) && computed(t, f) && f.type !== "sum" && f.type !== "refsum") {
        const [rows] = await read(base, `SELECT count(*) AS n FROM ${q(t.name)}`);
        if ((rows!.n as number) > 0 && !formulaSql(f, t.fields as (Field | ListField)[], q))
          throw new GridsDbError(`${f.name} is computed only by Grids and can be added to an empty table only`, "schema_empty");
      }
    }
  const finalised = sumSql(finalisedTouches(base.schema, plan).map((x) => x.sql));
  const failed = opts.clearFailing
    ? "0"
    : sumSql(plan.retypes.map((r) => `(SELECT count(*) FROM ${q(r.table)} WHERE NOT ${conversion(r.field, r.to).ok})`));
  const rows = sumSql(
    plan.recheck.map((t) => {
      const old = base.schema.tables.find((before) => before.name === t.name)!;
      const checked = { ...t, rules: { ...t.rules, noOverlap: changedOverlap(old, t) } };
      return `(SELECT count(*) FROM ${q(t.name)} r WHERE ${violationSql(checked)})`;
    }),
  );
  const report = (backup: string | null) => JSON.stringify({ steps: plan.steps, backup, destructive: plan.destructive });
  // Memory uses the requested name; rsql prefixes source + '__'; platform prefixes source + ':backup:'.
  // Reserve the longest spelling before copying, so a request-budget refusal creates no backup.
  const reservedBackup = plan.destructive ? `${base.store.name}:backup:${opts.backupName}` : null;
  const migration: Statement = {
    sql: `INSERT INTO grids_migrations (version, at, actor, steps, report) VALUES (?, ${NOW}, ?, ?, json_set(?, '$.recheck', json_object('blocked', ${finalised}, 'failed', ${failed})))`,
    params: [plan.next.version, actor.id, JSON.stringify(plan.steps), report(reservedBackup)],
  };
  const scaffold = schemaScaffold(plan);
  const context = { actor, at: new Date().toISOString(), migration, rows };
  const statements: Statement[] = [
    ...scaffold.before.map((write) => write(context)),
    ...plan.statements,
    ...scaffold.after.map((write) => write(context)),
  ];
  checkSchemaTransaction(statements);
  // The previous backup stays until commit; a failed change never takes its last backup away.
  const backup = plan.destructive ? (await base.store.duplicate(opts.backupName)).name : null;
  migration.params![3] = report(backup);
  // Custom hosts may return a longer name. They own cleanup of that copy if this final preflight refuses it,
  // just as they own copies left by a transaction failure; BaseStore has no copy-deletion operation.
  checkSchemaTransaction(statements);
  try {
    await base.store.transaction(statements);
  } catch (error) {
    // A reply can get lost after the commit: a change that did commit is done. Copies of changes that did not are
    // the store's to clean up (it knows every copy it made), never this function's.
    const committed = await base.store.query("SELECT count(*) AS n FROM grids_migrations WHERE version = ?", [plan.next.version]).then(
      ([row]) => Number(row?.n ?? 0) > 0,
      () => undefined,
    );
    if (committed !== true) throw error;
  }
  base.schema = plan.next;
  return { version: plan.next.version, preview, backup };
}

/**
 * Retires the base for the restore `token`, right before the directory switches to the next generation: from now on
 * every write to it is refused. False when another restore retired it already.
 */
export const retire = async (store: BaseStore, token: string): Promise<boolean> => {
  await store.transaction([
    { sql: retiredGuard("IF NOT EXISTS ") },
    { sql: "INSERT INTO grids_meta (key, value) VALUES ('retired', ?) ON CONFLICT (key) DO NOTHING", params: [token] },
  ]);
  const [row] = await store.query("SELECT value FROM grids_meta WHERE key = 'retired'");
  return row?.value === token;
};

/**
 * Lets writes in again on a base whose restore did not switch: its own mark (`token`), or, for whoever holds the
 * base's lock and finds the directory still naming it, any mark a stopped restore left.
 */
export const unretire = (store: BaseStore, token?: string) =>
  store.transaction([
    token === undefined
      ? { sql: "DELETE FROM grids_meta WHERE key IN ('retired', 'restoring')" }
      : { sql: "DELETE FROM grids_meta WHERE key = 'retired' AND value = ?", params: [token] },
  ]);

/**
 * Records a restore in the next generation, before anyone can see it: `version` follows the one the base had before,
 * so a stale screen cannot write over it, and the report names `backup`, the generation it replaces. A copy of a
 * retired generation comes without its mark.
 */
export async function recordRestore(store: BaseStore, actor: Actor, opts: { version: number; before: number; backup: string }) {
  const [stored] = await store.query("SELECT value FROM grids_meta WHERE key = 'schema'");
  if (!stored) throw new GridsDbError("not a Grids base", "not_found");
  const next = { ...parseSchema(JSON.parse(String(stored.value))), version: opts.version };
  const steps: SchemaStep[] = [{ kind: "restore", before: opts.before }];
  await store.transaction([
    { sql: "DELETE FROM grids_meta WHERE key IN ('retired', 'restoring')" },
    { sql: retiredGuard("IF NOT EXISTS ") },
    { sql: "UPDATE grids_context SET actor = ?, now = ? WHERE id = 1", params: [actor.id, new Date().toISOString()] },
    {
      sql: `INSERT INTO grids_migrations (version, at, actor, steps, report) VALUES (?, ${NOW}, ?, ?, ?)`,
      params: [opts.version, actor.id, JSON.stringify(steps), JSON.stringify({ steps, backup: opts.backup, destructive: true })],
    },
    { sql: "UPDATE grids_meta SET value = ? WHERE key = 'schema'", params: [JSON.stringify(next)] },
    { sql: "UPDATE grids_context SET actor = NULL, now = NULL WHERE id = 1" },
  ]);
}

/** One fenced head read: seek each historical table prefix instead of scanning its audit rows. */
export const RESTORE_HEAD_SQL = `WITH RECURSIVE audited_tables(name) AS (
  SELECT min(table_name) FROM grids_audit
  UNION ALL
  SELECT (SELECT min(table_name) FROM grids_audit WHERE table_name > t.name)
  FROM audited_tables t WHERE t.name IS NOT NULL
)
SELECT max(coalesce((SELECT max(id) FROM grids_audit), 0),
  coalesce((SELECT CAST(value AS INTEGER) FROM grids_meta WHERE key = 'audit_floor'), 0)) AS id,
  max(coalesce((SELECT max((SELECT max(row_id) FROM grids_audit WHERE table_name = t.name))
    FROM audited_tables t WHERE t.name IS NOT NULL), 0),
    coalesce((SELECT CAST(value AS INTEGER) FROM grids_meta WHERE key = 'record_floor'), 0)) AS record_id`;

/**
 * The still-private restored copy skips historical delivery and reserves audit and record identities above the
 * retired generation. Reinstall its audit and record-ID triggers: an older backup may predate the floor-aware DDL.
 */
export async function continueAuditAfter(store: BaseStore, floor: number, recordFloor: number): Promise<void> {
  const [row] = await store.query("SELECT value FROM grids_meta WHERE key = 'schema'");
  const schema = parseSchema(JSON.parse(String(row!.value)));
  const statements: Statement[] = [
    {
      sql: "INSERT INTO grids_meta (key, value) VALUES ('audit_floor', ?), ('events_sent', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      params: [String(floor), String(floor)],
    },
    {
      sql: "INSERT INTO grids_meta (key, value) VALUES ('record_floor', ?) ON CONFLICT (key) DO UPDATE SET value = CAST(max(CAST(grids_meta.value AS INTEGER), CAST(excluded.value AS INTEGER)) AS TEXT)",
      params: [String(recordFloor)],
    },
    ...schema.tables.flatMap((table) =>
      tableTriggers(table, schema)
        .filter((trigger) => trigger.sql.includes("INSERT INTO grids_audit") || trigger.name === `grids_${table.name}_record_id`)
        .flatMap((trigger) => [{ sql: `DROP TRIGGER IF EXISTS ${q(trigger.name)}` }, { sql: trigger.sql }]),
    ),
  ];
  // The copy is not visible yet. Partial preparation is safe to discard, and each rsql transaction stays bounded.
  for (const batch of schemaBatches(statements)) await store.transaction(batch);
}

/** The backup the base's newest committed change names: the one copy a base keeps. */
export async function currentBackup(store: BaseStore): Promise<string | null> {
  const [row] = await store.query(
    "SELECT json_extract(report, '$.backup') AS name FROM grids_migrations WHERE json_extract(report, '$.backup') IS NOT NULL ORDER BY version DESC LIMIT 1",
  );
  return typeof row?.name === "string" ? row.name : null;
}

/** The versions of the schema, newest first. */
export async function schemaVersions(base: GridsBase, limit = 50) {
  const rows = await base.store.query("SELECT version, at, actor, steps, report FROM grids_migrations ORDER BY version DESC LIMIT ?", [
    Math.min(Math.max(1, Math.trunc(limit)), 200),
  ]);
  return rows.map((row) => ({
    version: row.version as number,
    at: row.at as string,
    actor: row.actor as string,
    steps: JSON.parse(row.steps as string) as SchemaStep[] | unknown[],
    backup: (JSON.parse(row.report as string) as { backup?: string | null }).backup ?? null,
  }));
}
