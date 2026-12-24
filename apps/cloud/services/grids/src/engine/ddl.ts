import { auditErasureDdl, auditNoUpdate } from "./audit-erasure-ddl";
import { fileHashSql, fileIndexes, fileTables, fileTableTriggers, invalidFileNameSql, objectFileTables } from "./files";
import { conditionSql, formulaSql } from "./formula";
import { type BaseSchema, type Field, type ListField, stored, type Table } from "./model";
import { noOverlapCode, noOverlapIndexes, noOverlapTriggers, overlapInvalidIds } from "./no-overlap";
import { either } from "./schema-sql";
import type { Statement } from "./store";
import { beginTableLifetime, tableLifetimeDdl } from "./table-lifetimes";
import { DELETION_ID, restoreAllowed, tombstone, trashTables } from "./trash";
import { uniqueRuleIndexes, uniqueRuleTriggers } from "./unique-rules";

/** Running numbers are never deleted by a write; only a schema change removing their table drops them (trusted). */
export const SEQUENCES_KEEP =
  "CREATE TRIGGER grids_sequences_keep BEFORE DELETE ON grids_sequences BEGIN SELECT RAISE(ABORT, 'grids:sequence'); END";

/**
 * Everything Grids needs lives in the base file. rsql reserves "_" names, so
 * Grids reserves "grids_" and never lets a table or field start with it.
 */
/**
 * A restore puts a base's backup in place as a new generation and keeps the old one as the backup. Right before the
 * directory switches to the new generation, the old one is retired: every write to it is refused in its own
 * transaction from then on, so nothing lands in it after the backup it becomes. Restoring a retired copy clears the
 * mark in the new generation.
 */
export function retiredGuard(ifNotExists = "") {
  return `CREATE TRIGGER ${ifNotExists}grids_context_retired BEFORE UPDATE ON grids_context WHEN NEW.actor IS NOT NULL AND EXISTS (SELECT 1 FROM grids_meta WHERE key = 'retired') BEGIN SELECT RAISE(ABORT, 'grids:restoring'); END`;
}

/**
 * A write names the schema version it was computed against (`expect`); after a schema change it no longer fits. Bases
 * made before the guard existed get it when they are opened (`IF NOT EXISTS `).
 */
export function schemaGuard(ifNotExists = "") {
  return `CREATE TRIGGER ${ifNotExists}grids_context_schema BEFORE UPDATE ON grids_context WHEN NEW.actor IS NOT NULL AND EXISTS (SELECT 1 FROM grids_meta WHERE key = 'expect') AND (SELECT value FROM grids_meta WHERE key = 'expect') IS NOT CAST(json_extract((SELECT value FROM grids_meta WHERE key = 'schema'), '$.version') AS TEXT) BEGIN SELECT RAISE(ABORT, 'grids:schema_changed'); END`;
}

/** Restores continue the audit identity above the retired generation, including when their backup has older rows. */
export const AUDIT_ID = `(SELECT max(coalesce((SELECT max(id) FROM grids_audit), 0),
  coalesce((SELECT CAST(value AS INTEGER) FROM grids_meta WHERE key = 'audit_floor'), 0)) + 1)`;

const metadata = (payload: readonly string[]): string[] => [
  `CREATE TABLE grids_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT`,
  // One row. Each Grids transaction sets the actor first and clears it last, so
  // triggers know who writes and a write without an actor is refused.
  `CREATE TABLE grids_context (id INTEGER PRIMARY KEY CHECK (id = 1), actor TEXT, now TEXT) STRICT`,
  `INSERT INTO grids_context (id) VALUES (1)`,
  `CREATE TABLE grids_sequences (name TEXT PRIMARY KEY, prefix TEXT NOT NULL, width INTEGER NOT NULL, next INTEGER NOT NULL CHECK (next >= 1)) STRICT`,
  `CREATE TABLE grids_migrations (version INTEGER PRIMARY KEY, at TEXT NOT NULL, actor TEXT NOT NULL, steps TEXT NOT NULL CHECK (json_valid(steps)), report TEXT NOT NULL CHECK (json_valid(report))) STRICT`,
  `CREATE TABLE grids_views (id INTEGER PRIMARY KEY CHECK (id > 0), table_name TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('table','tiles','calendar')), config TEXT NOT NULL CHECK (json_valid(config)), UNIQUE (table_name, name)) STRICT`,
  `CREATE TABLE grids_audit (id INTEGER PRIMARY KEY CHECK (id > 0), at TEXT NOT NULL, actor TEXT NOT NULL, table_name TEXT NOT NULL, row_id INTEGER NOT NULL, op TEXT NOT NULL CHECK (op IN ('insert','update','delete')), before TEXT, after TEXT) STRICT`,
  `CREATE INDEX grids_audit_row ON grids_audit (table_name, row_id, id)`,
  // A schema change writes its record first, with a recount taken inside the same transaction.
  `CREATE TRIGGER grids_migrations_recheck BEFORE INSERT ON grids_migrations WHEN json_extract(NEW.report, '$.recheck.blocked') > 0 BEGIN SELECT RAISE(ABORT, 'grids:blocked'); END`,
  `CREATE TRIGGER grids_migrations_values BEFORE INSERT ON grids_migrations WHEN json_extract(NEW.report, '$.recheck.failed') > 0 BEGIN SELECT RAISE(ABORT, 'grids:conversion'); END`,
  `CREATE TRIGGER grids_migrations_rows BEFORE UPDATE ON grids_migrations WHEN json_extract(NEW.report, '$.recheck.rows') > 0 BEGIN SELECT RAISE(ABORT, 'grids:schema_rows'); END`,
  `CREATE TRIGGER grids_audit_no_replace BEFORE INSERT ON grids_audit WHEN NEW.id > 0 AND EXISTS (SELECT 1 FROM grids_audit WHERE id = NEW.id) BEGIN SELECT RAISE(ABORT, 'grids:audit_append_only'); END`,
  `CREATE TRIGGER grids_sequences_insert BEFORE INSERT ON grids_sequences WHEN EXISTS (SELECT 1 FROM grids_sequences WHERE name = NEW.name) BEGIN SELECT RAISE(ABORT, 'grids:sequence'); END`,
  `CREATE TRIGGER grids_sequences_advance BEFORE UPDATE ON grids_sequences WHEN NEW.name IS NOT OLD.name OR NEW.prefix IS NOT OLD.prefix OR NEW.width IS NOT OLD.width OR NEW.next IS NOT OLD.next + 1 BEGIN SELECT RAISE(ABORT, 'grids:sequence'); END`,
  SEQUENCES_KEEP,
  ...auditErasureDdl.map((sql) => sql.replace("IF NOT EXISTS ", "")),
  auditNoUpdate,
  `CREATE TRIGGER grids_audit_no_delete BEFORE DELETE ON grids_audit BEGIN SELECT RAISE(ABORT, 'grids:audit_append_only'); END`,
  schemaGuard(),
  retiredGuard(),
  ...payload,
  ...trashTables(AUDIT_ID),
  ...tableLifetimeDdl,
];
export const metaTables = metadata(fileTables);

const q = (name: string) => `"${name.replace(/"/g, '""')}"`;
const lit = (text: string) => `'${text.replace(/'/g, "''")}'`;
const ctx = (col: string) => `(SELECT ${col} FROM grids_context WHERE id = 1)`;

/** A restore reserves every retired record ID, including tables absent from the restored file. */
export const recordIdFloor = (table: string) =>
  `max(coalesce((SELECT max(row_id) FROM grids_audit WHERE table_name = ${lit(table)}), 0), coalesce((SELECT CAST(value AS INTEGER) FROM grids_meta WHERE key = 'record_floor'), 0))`;

/**
 * Caller SQL may choose a new ID, but never a historical one. For an omitted ID SQLite exposes -1 here; its
 * automatic choice is max(live IDs) + 1. Refuse when that would reuse a retired ID, before any insert side effect.
 */
export function recordIdGuard(table: string, ifNotExists = "") {
  const live = `(SELECT coalesce(max(id), 0) FROM ${q(table)})`;
  return `CREATE TRIGGER ${ifNotExists}${q(`grids_${table}_record_id`)} BEFORE INSERT ON ${q(table)} WHEN
    ((NEW.id > 0 AND NEW.id <= ${recordIdFloor(table)} AND NOT EXISTS (SELECT 1 FROM ${q(table)} WHERE id = NEW.id)) OR
    (NEW.id = -1 AND (${live} < ${recordIdFloor(table)} OR ${live} = 9223372036854775807))) AND NOT ${restoreAllowed(table)}
    BEGIN SELECT RAISE(ABORT, 'grids:record_id'); END`;
}

/** Columns every table has. `revision` counts writes, so a write based on an older read is refused. */
export const systemColumns = ["id", "created_at", "created_by", "updated_at", "updated_by", "revision"];
export const finaliseColumns = ["state", "finalised_at", "finalised_by"];

/**
 * Column definition: the STRICT type, a reference and the defaults a list needs; nothing else. Every rule a field
 * carries (required, length, minimum, options, formula, ...) is a generated trigger (`rowRules`), and uniqueness an
 * index, because SQLite can change a column constraint only by rebuilding the table, which rsql refuses for a table
 * other tables point to. Triggers and indexes are recreated on every schema change.
 */
export function columnDef(f: Field, table: Table): string | null {
  if (!stored(table, f)) return null;
  const c = q(f.name);
  switch (f.type) {
    case "integer":
    case "decimal":
    case "money":
    case "boolean":
      return `${c} INTEGER`;
    case "sum":
      return `${c} INTEGER NOT NULL DEFAULT 0`;
    case "reference":
      return `${c} INTEGER REFERENCES ${q(f.table)} (id) DEFERRABLE INITIALLY DEFERRED`;
    case "person":
      return f.multiple ? `${c} TEXT NOT NULL DEFAULT '[]'` : `${c} TEXT`;
    case "list":
      return `${c} TEXT NOT NULL DEFAULT '[]'`;
    case "refsum":
      return null;
    default:
      return `${c} TEXT`;
  }
}

/** A JSON array in a column; anything else is no list. */
const jsonArray = (x: string) => `(CASE WHEN json_valid(${x}) THEN json_type(${x}) = 'array' ELSE 0 END)`;

/**
 * Every rule of a row as `bad`, an expression true when the row breaks it, with the code the write is refused
 * with. Triggers raise them (`row` = NEW) and import counts them over stored rows (`row` = r), from the same text.
 * As with CHECK, a rule whose expression is NULL (an empty field) does not refuse the row.
 */
export function rowRules(t: Table, row: string, state?: "draft"): { code: string; bad: string; listRow?: string }[] {
  const col = (name: string) => (name === "state" && state === "draft" ? "'draft'" : `${row}.${q(name)}`);
  const out: { code: string; bad: string; listRow?: string }[] = [];
  for (const f of t.fields) {
    if (!stored(t, f)) continue;
    const first = out.length;
    const c = col(f.name);
    if (f.required) out.push({ code: "required", bad: `${c} IS NULL` });
    switch (f.type) {
      case "text":
        if (f.maxLength) out.push({ code: "check", bad: `length(${c}) > ${f.maxLength}` });
        break;
      case "integer":
        if (f.min !== undefined) out.push({ code: "check", bad: `${c} < ${f.min}` });
        break;
      case "decimal":
        if (f.min !== undefined) out.push({ code: "check", bad: `${c} < ${scaled(f.min, f.scale)}` });
        break;
      case "date":
        out.push({
          code: "check",
          bad: f.time
            ? `${c} IS NOT NULL AND ${c} IS NOT strftime('%Y-%m-%dT%H:%M:%SZ', ${c})`
            : `${c} IS NOT NULL AND ${c} IS NOT date(${c})`,
        });
        break;
      case "boolean":
        out.push({ code: "check", bad: `${c} NOT IN (0, 1)` });
        break;
      case "select":
        out.push({ code: "check", bad: `${c} IS NOT NULL AND ${c} NOT IN (${f.options.map(lit).join(", ")})` });
        break;
      case "person":
        out.push(
          f.multiple
            ? { code: `person_${f.name}`, bad: `CASE WHEN ${jsonArray(c)} THEN ${personListBad(f.name, row)} ELSE 1 END` }
            : { code: "check", bad: `${c} IS NOT NULL AND NOT ${personOk(c)}` },
        );
        break;
      case "list":
        out.push({
          code: `list_${f.name}`,
          bad: `CASE WHEN ${jsonArray(c)} AND json_array_length(${c}) <= ${f.maxItems} THEN EXISTS (SELECT 1 FROM json_each(${c}) j WHERE ${listElementBad(f)}) ELSE 1 END`,
          listRow: `CASE WHEN ${jsonArray(c)} AND json_array_length(${c}) <= ${f.maxItems} THEN (SELECT min(CAST(j.key AS INTEGER)) + 1 FROM json_each(${c}) j WHERE ${listElementBad(f)}) END`,
        });
        break;
    }
    // Same-row formulas compiled to integer SQL: the stored value must equal the formula on every write path.
    if (f.type !== "list") {
      const expr = formulaSql(f, t.fields as (Field | ListField)[], col);
      if (expr) out.push({ code: "check", bad: `${c} IS NOT ${expr}` });
    }
    for (let at = first; at < out.length; at++) out[at]!.code += `:field_${f.name}`;
  }
  for (const rule of t.rules.checks ?? []) {
    const fields = new Set<string>();
    const check = conditionSql(rule.when, t.fields, (name) => {
      fields.add(name);
      return col(name);
    });
    out.push({ code: `check:rule_${rule.name}${[...fields].map((name) => `:fields_${name}`).join("")}`, bad: `NOT ${check}` });
  }
  const fin = t.rules.finalise;
  if (fin) {
    const seq = col(fin.sequenceField);
    const [state, by, at] = [col("state"), col("finalised_by"), col("finalised_at")];
    out.push({
      code: "check",
      bad: `${state} NOT IN ('draft', 'final') OR NOT ((${state} = 'final' AND ${seq} IS NOT NULL AND ${by} IS NOT NULL AND ${at} IS NOT NULL) OR (${state} = 'draft' AND ${seq} IS NULL AND ${by} IS NULL AND ${at} IS NULL))`,
    });
  }
  return out;
}

/** One JSON-list element's violations, evaluated over json_each, shared by validation and its error position. */
function listElementBad(list: { fields: ListField[] }): string {
  const at = (name: string) => `json_extract(j.value, ${lit(`$.${name}`)})`;
  // List-row formulas compiled to integer SQL: a wrong or overflowing value is refused.
  const formulas = list.fields.flatMap((f) => {
    const expr = formulaSql(f, list.fields, at);
    return expr ? [`${at(f.name)} IS NOT ${expr}`] : [];
  });
  const bad = [
    ...formulas,
    ...list.fields.map((f) => {
      const v = `json_extract(j.value, ${lit(`$.${f.name}`)})`;
      const t = `json_type(j.value, ${lit(`$.${f.name}`)})`;
      const req = f.required ? `${t} IS NULL OR ` : `${t} IS NOT NULL AND `;
      const typed =
        f.type === "text"
          ? `${t} IS NOT 'text'${f.maxLength ? ` OR length(${v}) > ${f.maxLength}` : ""}${f.required ? ` OR ${v} = ''` : ""}`
          : f.type === "select"
            ? `${v} NOT IN (${f.options.map(lit).join(", ")})`
            : `${t} IS NOT 'integer'`;
      return `(${req}(${typed}))`;
    }),
  ];
  return `CASE WHEN j.type IS NOT 'object' THEN 1 ELSE ${either(bad)} END`;
}

const personOk = (x: string) =>
  `((${x} GLOB 'account:?*' OR ${x} GLOB 'group:?*') AND length(${x}) <= 80 AND substr(${x}, instr(${x}, ':') + 1) NOT GLOB '*[^A-Za-z0-9_-]*')`;
const personListBad = (name: string, row: string) =>
  `(EXISTS (SELECT 1 FROM json_each(${row}.${q(name)}) j WHERE j.type IS NOT 'text' OR NOT ${personOk("j.value")}) OR (SELECT count(*) FROM json_each(${row}.${q(name)})) <> (SELECT count(DISTINCT value) FROM json_each(${row}.${q(name)})))`;

/** A decimal text at a scale, as the stored integer (the schema guarantees it has at most `scale` places). */
export function scaled(text: string, scale: number): string {
  const [int, frac = ""] = text.replace(/^-/, "").split(".");
  const digits = BigInt(`${int}${frac.padEnd(scale, "0")}`);
  return String(text.startsWith("-") ? -digits : digits);
}

/** A reversal must point at a finalised original that is not itself a reversal, and negate its declared totals. */
export function reversalBad(t: Table, row: string): string {
  const T = q(t.name);
  const bad = [
    `(SELECT state FROM ${T} WHERE id = ${row}.reverses_id) IS NOT 'final'`,
    `(SELECT reverses_id FROM ${T} WHERE id = ${row}.reverses_id) IS NOT NULL`,
    ...t.rules.reversal!.negate.map((f) => `${row}.${q(f)} IS NOT -(SELECT ${q(f)} FROM ${T} WHERE id = ${row}.reverses_id)`),
  ];
  return `${row}.reverses_id IS NOT NULL AND ${either(bad)}`;
}

/**
 * Rows of an imported file never pass through the insert and finalise triggers, so import
 * re-checks what those triggers enforce, with the same expressions. Each query counts violations.
 */
export function importChecks(t: Table): { name: string; sql: string }[] {
  const T = q(t.name);
  const count = (name: string, where: string) => ({ name, sql: `SELECT count(*) AS n FROM ${T} r WHERE ${where}` });
  const out: { name: string; sql: string }[] = [];
  for (const rule of rowRules(t, "r")) out.push(count(`${t.name} ${rule.code}`, rule.bad));
  for (const rule of t.rules.noOverlap ?? [])
    out.push({ name: `${t.name} ${noOverlapCode(rule)}`, sql: `SELECT count(*) AS n FROM (${overlapInvalidIds(t, rule)})` });
  const fin = t.rules.finalise;
  if (fin) {
    const seq = q(fin.sequenceField);
    out.push(
      count(
        `${t.name} finalised`,
        `r.state = 'final' AND ${either(["r.finalised_at IS NULL", ...(fin.requires ?? []).map((x) => `r.${q(x)} IS NULL`)])}`,
      ),
    );
    // Gapless: the finalised numbers are exactly prefix + 1 … next - 1, each once.
    const name = lit(`${t.name}.${fin.sequenceField}`);
    const s = `(SELECT prefix, width, next FROM grids_sequences WHERE name = ${name})`;
    out.push({
      name: `${t.name} numbers`,
      sql: `SELECT (SELECT count(*) FROM ${T} WHERE state = 'final') IS NOT (SELECT next - 1 FROM ${s}) OR EXISTS (SELECT 1 FROM ${T} r, ${s} g WHERE r.state = 'final' AND r.${seq} IS NOT g.prefix || printf('%0' || g.width || 'd', CAST(substr(r.${seq}, length(g.prefix) + 1) AS INTEGER)) OR CAST(substr(r.${seq}, length(g.prefix) + 1) AS INTEGER) NOT BETWEEN 1 AND g.next - 1) AS n`,
    });
  }
  for (const f of t.fields.filter((f) => f.type === "file")) {
    const hash = fileHashSql(`r.${q(f.name)}`);
    out.push(
      count(`${t.name}.${f.name} file`, `(${hash}) IS NOT NULL AND NOT EXISTS (SELECT 1 FROM grids_files WHERE sha256 = (${hash}))`),
      count(`${t.name}.${f.name} filename`, invalidFileNameSql(`r.${q(f.name)}`)),
    );
  }
  if (t.rules.reversal) out.push(count(`${t.name} reversals`, reversalBad(t, "r")));
  return out;
}

export function tableDdl(t: Table): string {
  const cols = [
    `id INTEGER PRIMARY KEY CHECK (id > 0)`,
    `created_at TEXT NOT NULL`,
    `created_by TEXT NOT NULL`,
    `updated_at TEXT NOT NULL`,
    `updated_by TEXT NOT NULL`,
    `revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0)`,
    ...t.fields.map((f) => columnDef(f, t)).filter((x): x is string => x !== null),
  ];
  if (t.rules.finalise) {
    cols.push(`state TEXT NOT NULL DEFAULT 'draft'`, `finalised_at TEXT`, `finalised_by TEXT`);
  }
  return `CREATE TABLE ${q(t.name)} (\n  ${cols.join(",\n  ")}\n) STRICT`;
}

/** All triggers for one table, derived from metadata. Regenerated on every schema change. */
export function tableTriggers(t: Table, schema: BaseSchema): { name: string; sql: string }[] {
  const T = q(t.name);
  const out: { name: string; sql: string }[] = [];
  const add = (purpose: string, sql: string) =>
    out.push({ name: `grids_${t.name}_${purpose}`, sql: sql.replace("$N", q(`grids_${t.name}_${purpose}`)) });
  const actor = ctx("actor");
  const now = ctx("now");

  out.push({ name: `grids_${t.name}_record_id`, sql: recordIdGuard(t.name) });

  // Who and when: every write path must declare its actor; stamps cannot be forged.
  add(
    "ins_stamp",
    `CREATE TRIGGER $N BEFORE INSERT ON ${T} WHEN ${actor} IS NULL OR NEW.updated_by IS NOT ${actor} OR NEW.updated_at IS NOT ${now} OR ((NEW.created_by IS NOT ${actor} OR NEW.created_at IS NOT ${now}) AND NOT ${restoreAllowed(t.name)}) BEGIN SELECT RAISE(ABORT, 'grids:stamp'); END`,
  );
  add(
    "upd_stamp",
    `CREATE TRIGGER $N BEFORE UPDATE ON ${T} WHEN ${actor} IS NULL OR NEW.id IS NOT OLD.id OR NEW.created_by IS NOT OLD.created_by OR NEW.created_at IS NOT OLD.created_at OR NEW.updated_by IS NOT ${actor} OR NEW.updated_at IS NOT ${now} OR NEW.revision IS NOT OLD.revision + 1 BEGIN SELECT RAISE(ABORT, 'grids:stamp'); END`,
  );
  add("del_actor", `CREATE TRIGGER $N BEFORE DELETE ON ${T} WHEN ${actor} IS NULL BEGIN SELECT RAISE(ABORT, 'grids:stamp'); END`);

  // INSERT OR REPLACE and UPDATE OR REPLACE would delete a conflicting row without its delete triggers
  // (lock, audit). Every conflict is refused before SQLite could resolve it that way.
  const unique = uniqueColumns(t).map(q);
  const same = unique.map((c) => `o.${c} = NEW.${c}`);
  add(
    "uniq_ins",
    `CREATE TRIGGER $N BEFORE INSERT ON ${T} WHEN EXISTS (SELECT 1 FROM ${T} o WHERE ${either(["NEW.id > 0 AND o.id = NEW.id", ...same])}) BEGIN SELECT RAISE(ABORT, 'grids:unique'); END`,
  );
  if (unique.length)
    add(
      "uniq_upd",
      `CREATE TRIGGER $N BEFORE UPDATE ON ${T} WHEN EXISTS (SELECT 1 FROM ${T} o WHERE o.id IS NOT OLD.id AND ${either(same)}) BEGIN SELECT RAISE(ABORT, 'grids:unique'); END`,
    );

  // Every row rule in one insert and one update trigger: the first broken rule names the refusal.
  const rules = rowRules(t, "NEW");
  if (rules.length) {
    const raise = `SELECT CASE ${rules
      .map(
        (r) =>
          `WHEN ${r.bad} THEN RAISE(ABORT, ${lit(`grids:${r.code}`)}${r.listRow ? ` || coalesce(':row_' || (${r.listRow}), '')` : ""})`,
      )
      .join(" ")} END;`;
    add("rules_ins", `CREATE TRIGGER $N BEFORE INSERT ON ${T} BEGIN ${raise} END`);
    add("rules_upd", `CREATE TRIGGER $N BEFORE UPDATE ON ${T} BEGIN ${raise} END`);
  }

  // Summe über Verweis: the parent keeps a side row; child writes move it by the delta.
  const refsums = t.fields.filter((f): f is Extract<Field, { type: "refsum" }> => f.type === "refsum");
  if (refsums.length) {
    const side = q(`grids_sums_${t.name}`);
    add("sums_ins", `CREATE TRIGGER $N AFTER INSERT ON ${T} BEGIN INSERT INTO ${side} (id) VALUES (NEW.id); END`);
    add("sums_del", `CREATE TRIGGER $N AFTER DELETE ON ${T} BEGIN DELETE FROM ${side} WHERE id = OLD.id; END`);
  }
  for (const parent of schema.tables)
    for (const s of parent.fields)
      if (s.type === "refsum" && s.table === t.name) {
        const side = q(`grids_sums_${parent.name}`);
        const col = q(s.name);
        const move = (row: "NEW" | "OLD", sign: string) =>
          `UPDATE ${side} SET ${col} = ${col} ${sign} coalesce(${row}.${q(s.of)}, 0) WHERE id = ${row}.${q(s.ref)};`;
        const p = `${parent.name}_${s.name}`;
        add(`ref_${p}_ins`, `CREATE TRIGGER $N AFTER INSERT ON ${T} BEGIN ${move("NEW", "+")} END`);
        add(`ref_${p}_del`, `CREATE TRIGGER $N AFTER DELETE ON ${T} BEGIN ${move("OLD", "-")} END`);
        add(
          `ref_${p}_upd`,
          `CREATE TRIGGER $N AFTER UPDATE OF ${q(s.of)}, ${q(s.ref)} ON ${T} BEGIN ${move("OLD", "-")} ${move("NEW", "+")} END`,
        );
      }

  // Summe: the stored total always equals the exact integer sum of its list.
  const sums = t.fields.filter((f): f is Extract<Field, { type: "sum" }> => f.type === "sum");
  if (sums.length) {
    const bad = either(
      sums.map(
        (s) =>
          `NEW.${q(s.name)} IS NOT coalesce((SELECT sum(json_extract(j.value, ${lit(`$.${s.of}`)})) FROM json_each(NEW.${q(s.list)}) j), 0)`,
      ),
    );
    add("sum_ins", `CREATE TRIGGER $N BEFORE INSERT ON ${T} WHEN ${bad} BEGIN SELECT RAISE(ABORT, 'grids:sum'); END`);
    add("sum_upd", `CREATE TRIGGER $N BEFORE UPDATE ON ${T} WHEN ${bad} BEGIN SELECT RAISE(ABORT, 'grids:sum'); END`);
  }

  const fin = t.rules.finalise;
  if (fin) {
    const seqName = lit(`${t.name}.${fin.sequenceField}`);
    const seq = q(fin.sequenceField);
    const expected = `(SELECT prefix || printf('%0' || width || 'd', next) FROM grids_sequences WHERE name = ${seqName})`;
    // Finalised records are locked: no update, no delete, on every write path.
    add("lock_upd", `CREATE TRIGGER $N BEFORE UPDATE ON ${T} WHEN OLD.state = 'final' BEGIN SELECT RAISE(ABORT, 'grids:locked'); END`);
    add(
      "lock_del",
      `CREATE TRIGGER $N BEFORE DELETE ON ${T} WHEN OLD.state = 'final' BEGIN SELECT RAISE(ABORT, 'grids:final_record'); END`,
    );
    add(
      "ins_draft",
      `CREATE TRIGGER $N BEFORE INSERT ON ${T} WHEN NEW.state IS NOT 'draft' OR NEW.${seq} IS NOT NULL BEGIN SELECT RAISE(ABORT, 'grids:insert_final'); END`,
    );
    // Finalising takes exactly the next number; the AFTER trigger advances it. No gaps, no reuse.
    add(
      "fin_number",
      `CREATE TRIGGER $N BEFORE UPDATE OF state ON ${T} WHEN OLD.state = 'draft' AND NEW.state = 'final' AND (NEW.${seq} IS NOT ${expected} OR NEW.finalised_by IS NOT ${actor} OR NEW.finalised_at IS NOT ${now}) BEGIN SELECT RAISE(ABORT, 'grids:number'); END`,
    );
    if (fin.requires?.length)
      add(
        "fin_requires",
        `CREATE TRIGGER $N BEFORE UPDATE OF state ON ${T} WHEN OLD.state = 'draft' AND NEW.state = 'final' BEGIN SELECT CASE ${fin.requires.map((r) => `WHEN NEW.${q(r)} IS NULL THEN RAISE(ABORT, ${lit(`grids:required_before_finalise:field_${r}`)})`).join(" ")} END; END`,
      );
    add(
      "fin_advance",
      `CREATE TRIGGER $N AFTER UPDATE OF state ON ${T} WHEN OLD.state = 'draft' AND NEW.state = 'final' BEGIN UPDATE grids_sequences SET next = next + 1 WHERE name = ${seqName}; END`,
    );
  }

  const rev = t.rules.reversal;
  if (rev) {
    add(
      "reversal",
      `CREATE TRIGGER $N BEFORE INSERT ON ${T} WHEN ${reversalBad(t, "NEW")} BEGIN SELECT RAISE(ABORT, 'grids:reversal'); END`,
    );
    add(
      "reversal_fields",
      `CREATE TRIGGER $N BEFORE UPDATE ON ${T} WHEN ${reversalBad(t, "NEW")} BEGIN SELECT RAISE(ABORT, 'grids:reversal'); END`,
    );
    add(
      "reversal_upd",
      `CREATE TRIGGER $N BEFORE UPDATE OF reverses_id ON ${T} WHEN NEW.reverses_id IS NOT OLD.reverses_id BEGIN SELECT RAISE(ABORT, 'grids:reversal'); END`,
    );
  }

  out.push(...fileTableTriggers(t));
  out.push(...noOverlapTriggers(t));
  out.push(...uniqueRuleTriggers(t));

  // Append-only audit with full before/after images, in the same transaction.
  const cols = storedColumns(t);
  const image = (row: "NEW" | "OLD") => `json_object(${cols.map((c) => `${lit(c)}, ${row}.${q(c)}`).join(", ")})`;
  // Trash values retain their logical type even if the current schema later changes that column's type.
  const saved = `json_object(${cols
    .map((c) => {
      const f = t.fields.find((field) => field.name === c);
      const value = `OLD.${q(c)}`;
      return `${lit(c)}, ${f?.type === "list" || (f?.type === "person" && f.multiple) ? `json(${value})` : f?.type === "boolean" ? `CASE WHEN ${value} IS NULL THEN NULL WHEN ${value} = 1 THEN json('true') ELSE json('false') END` : value}`;
    })
    .join(", ")})`;
  const audit = (op: string, before: string, after: string, row: "NEW" | "OLD") =>
    `INSERT INTO grids_audit (id, at, actor, table_name, row_id, op, before, after) VALUES (${AUDIT_ID}, ${now}, ${actor}, ${lit(t.name)}, ${row}.id, '${op}', ${before}, ${after});`;
  const restored = `(SELECT ${tombstone("d")} FROM grids_trash d WHERE d.table_name = ${lit(t.name)} AND d.row_id = NEW.id AND d.deletion_id = (SELECT value FROM grids_meta WHERE key = 'trash_restore'))`;
  add("audit_ins", `CREATE TRIGGER $N AFTER INSERT ON ${T} BEGIN ${audit("insert", restored, image("NEW"), "NEW")} END`);
  add("audit_upd", `CREATE TRIGGER $N AFTER UPDATE ON ${T} BEGIN ${audit("update", image("OLD"), image("NEW"), "NEW")} END`);
  const deleted = `(SELECT ${tombstone("d")} FROM grids_trash d WHERE d.table_name = ${lit(t.name)} AND d.row_id = OLD.id)`;
  add(
    "audit_del",
    `CREATE TRIGGER $N AFTER DELETE ON ${T} BEGIN
    INSERT INTO grids_trash (table_name, row_id, deletion_id, deleted_at, deleted_by, revision, record)
    VALUES (${lit(t.name)}, OLD.id, ${DELETION_ID}, ${now}, ${actor}, OLD.revision + 1, json_set(${saved}, '$.revision', OLD.revision + 1));
    ${audit("delete", image("OLD"), deleted, "OLD")} END`,
  );

  // Search: one contentless FTS5 index per table, fed by triggers, including list text.
  out.push(...searchTriggers(t));
  return out;
}

/** Search triggers are recreated with their derived index on private import copies. */
export function searchTriggers(t: Table): { name: string; sql: string }[] {
  const T = q(t.name);
  const out: { name: string; sql: string }[] = [];
  const add = (purpose: string, sql: string) =>
    out.push({ name: `grids_${t.name}_${purpose}`, sql: sql.replace("$N", q(`grids_${t.name}_${purpose}`)) });
  const search = searchExpr(t);
  if (search) {
    const fts = q(`${t.name}_search`);
    add("fts_ins", `CREATE TRIGGER $N AFTER INSERT ON ${T} BEGIN INSERT INTO ${fts} (rowid, body) VALUES (NEW.id, ${search("NEW")}); END`);
    add(
      "fts_upd",
      `CREATE TRIGGER $N AFTER UPDATE ON ${T} BEGIN DELETE FROM ${fts} WHERE rowid = OLD.id; INSERT INTO ${fts} (rowid, body) VALUES (NEW.id, ${search("NEW")}); END`,
    );
    add("fts_del", `CREATE TRIGGER $N AFTER DELETE ON ${T} BEGIN DELETE FROM ${fts} WHERE rowid = OLD.id; END`);
  }
  return out;
}

export function searchExpr(t: Table): ((row: string) => string) | null {
  const direct = t.rules.search ?? [];
  const lists = t.fields.filter((f): f is Extract<Field, { type: "list" }> => f.type === "list" && !!f.search?.length);
  if (!direct.length && !lists.length) return null;
  return (row) =>
    `concat_ws(' ', ${[
      ...direct.map((c) => `${row}.${q(c)}`),
      ...lists.flatMap((l) =>
        l.search!.map((s) => `(SELECT group_concat(json_extract(j.value, ${lit(`$.${s}`)}), ' ') FROM json_each(${row}.${q(l.name)}) j)`),
      ),
    ].join(", ")})`;
}

/** Columns that exist in the table, in order. */
/** Columns with a UNIQUE constraint besides id. */
export function uniqueColumns(t: Table): string[] {
  return t.fields
    .filter((f) => f.type === "sequence" || (f.type === "text" && f.unique) || (f.type === "reference" && f.table === t.name))
    .map((f) => f.name);
}

export function storedColumns(t: Table): string[] {
  return [...systemColumns, ...t.fields.filter((f) => stored(t, f)).map((f) => f.name), ...(t.rules.finalise ? finaliseColumns : [])];
}

/**
 * An index for every reference (lookups and sums over references stay fast), a unique index per unique field, and
 * one on `updated_at`, so the latest change of a table is a lookup, not a scan.
 */
export function tableIndexes(t: Table): string[] {
  return [
    ...fileIndexes(t),
    ...noOverlapIndexes(t),
    ...uniqueRuleIndexes(t),
    `CREATE INDEX ${q(`grids_${t.name}_updated_at`)} ON ${q(t.name)} (updated_at)`,
    ...t.fields
      .filter((f) => f.type === "reference" && f.table !== t.name)
      .map((f) => `CREATE INDEX ${q(`grids_${t.name}_${f.name}_ref`)} ON ${q(t.name)} (${q(f.name)})`),
    ...uniqueColumns(t).map((name) => `CREATE UNIQUE INDEX ${q(`grids_${t.name}_${name}_unique`)} ON ${q(t.name)} (${q(name)})`),
  ];
}

/** Indexes of `tableIndexes` and side tables for Summe über Verweis. */
export function tableSupport(t: Table): string[] {
  const out = [...tableIndexes(t)];
  const refsums = t.fields.filter((f) => f.type === "refsum");
  if (refsums.length)
    out.push(
      `CREATE TABLE ${q(`grids_sums_${t.name}`)} (id INTEGER PRIMARY KEY, ${refsums.map((f) => `${q(f.name)} INTEGER NOT NULL DEFAULT 0`).join(", ")}) STRICT`,
    );
  return out;
}

export function searchDdl(t: Table): string | null {
  return searchExpr(t)
    ? `CREATE VIRTUAL TABLE ${q(`${t.name}_search`)} USING fts5(body, content='', contentless_delete=1, tokenize='unicode61 remove_diacritics 2')`
    : null;
}

/** Full bootstrap for a new base: metadata tables, user tables, sequences, triggers, FTS. */
export function bootstrap(schema: BaseSchema, objects = false): Statement[] {
  const s: Statement[] = (objects ? metadata(objectFileTables) : metaTables).map((sql) => ({ sql }));
  for (const t of schema.tables)
    s.push(beginTableLifetime(t.name, AUDIT_ID), { sql: tableDdl(t) }, ...tableSupport(t).map((sql) => ({ sql })));
  for (const t of schema.tables) {
    const fts = searchDdl(t);
    if (fts) s.push({ sql: fts });
    if (t.rules.finalise) {
      const f = t.fields.find((x) => x.name === t.rules.finalise!.sequenceField) as Extract<Field, { type: "sequence" }>;
      s.push({
        sql: `INSERT INTO grids_sequences (name, prefix, width, next) VALUES (?, ?, ?, 1)`,
        params: [`${t.name}.${f.name}`, f.prefix, f.width],
      });
    }
    for (const tr of tableTriggers(t, schema)) s.push({ sql: tr.sql });
  }
  s.push({
    sql: `INSERT INTO grids_meta (key, value) VALUES ('format', '1'), ('files', '${objects ? 4 : 3}'), ('trash', '3'), ('table_lifetimes', '1'), ('schema', ?)`,
    params: [JSON.stringify(schema)],
  });
  return s;
}
