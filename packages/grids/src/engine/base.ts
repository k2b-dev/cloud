import { Database } from "bun:sqlite";
import { bootstrap, importChecks, metaTables, searchDdl, storedColumns, tableDdl, tableSupport, tableTriggers } from "./ddl";
import { compute, formulaSql } from "./formula";
import { type BaseSchema, type Field, type ListField, readTime, stored, type Table } from "./model";
import { parseSchema } from "./schema";
import { type BaseStore, GridsDbError, type Host, type Statement } from "./store";

export type Actor = { id: string };
export type Row = Record<string, unknown>;
const q = (name: string) => `"${name.replace(/"/g, '""')}"`;
// Stamps come from the transaction context, never from parameters.
const NOW = "(SELECT now FROM grids_context WHERE id = 1)";
const ACTOR = "(SELECT actor FROM grids_context WHERE id = 1)";

/** Grids-side write path: compute formulas exactly, then let the base enforce every rule. */
export class GridsBase {
  constructor(
    readonly store: BaseStore,
    public schema: BaseSchema,
    private readonly clock: () => string,
  ) {}

  static async create(host: Host, name: string, schema: BaseSchema, clock: () => string) {
    const store = await host.create(name);
    await store.transaction(bootstrap(schema));
    return new GridsBase(store, schema, clock);
  }

  table(name: string): Table {
    const t = this.schema.tables.find((x) => x.name === name);
    if (!t) throw new Error(`unknown table ${name}`);
    return t;
  }

  /** Every write runs in one transaction that opens and closes the actor context. */
  async tx(actor: Actor, statements: Statement[]) {
    const results = await this.store.transaction([
      {
        sql: "UPDATE grids_context SET actor = ?, now = ? WHERE id = 1",
        params: [actor.id, this.clock()],
      },
      ...statements,
      { sql: "UPDATE grids_context SET actor = NULL, now = NULL WHERE id = 1" },
    ]);
    return results.slice(1, -1);
  }

  /** Formula fields, list sub-formulas and Summe fields, in field order. */
  computeRow(t: Table, input: Row): Row {
    const row: Row = { ...input };
    for (const f of t.fields) {
      if (f.type === "list") {
        const items = (row[f.name] as Row[] | undefined) ?? [];
        row[f.name] = items.map((item) => computeItem(f.fields, item));
      } else if (f.type === "sum") {
        row[f.name] = safe(((row[f.list] as Row[]) ?? []).reduce((s, item) => s + BigInt(item[f.of] as number), 0n));
      } else if ("formula" in f && f.formula && !readTime(t, f)) {
        row[f.name] = compute(f, row, t.fields as (Field | ListField)[]);
      }
    }
    return row;
  }

  private encode(t: Table, row: Row): Row {
    const out: Row = {};
    for (const [k, v] of Object.entries(row)) {
      const f = t.fields.find((x) => x.name === k);
      if (!f || !stored(t, f)) continue;
      out[k] = jsonField(f) ? JSON.stringify(v) : v;
    }
    return out;
  }

  async insert(actor: Actor, table: string, input: Row): Promise<number> {
    const t = this.table(table);
    checkFields(t, input);
    const row = this.encode(t, this.computeRow(t, input));
    const cols = Object.keys(row);
    const [r] = await this.tx(actor, [
      {
        sql: `INSERT INTO ${q(table)} (${cols.map(q).join(", ")}, created_at, created_by, updated_at, updated_by) VALUES (${cols.map(() => "?").join(", ")}, ${NOW}, ${ACTOR}, ${NOW}, ${ACTOR}) RETURNING id`,
        params: cols.map((c) => row[c] as string | number | null),
        mode: "query",
      },
    ]);
    return r!.data![0]!.id as number;
  }

  /** SELECT with Summe über Verweis from the side table and read-time formulas as integer SQL. */
  selectSql(table: string): string {
    const t = this.table(table);
    const refsums = t.fields.filter((f) => f.type === "refsum");
    const col = (name: string) => (refsums.some((f) => f.name === name) ? `s.${q(name)}` : `r.${q(name)}`);
    const extra = [
      ...refsums.map((f) => `s.${q(f.name)} AS ${q(f.name)}`),
      ...t.fields.filter((f) => readTime(t, f)).map((f) => `${formulaSql(f, t.fields as (Field | ListField)[], col)} AS ${q(f.name)}`),
    ];
    const join = refsums.length ? ` LEFT JOIN ${q(`grids_sums_${table}`)} s ON s.id = r.id` : "";
    return `SELECT r.*${extra.map((e) => `, ${e}`).join("")} FROM ${q(table)} r${join}`;
  }

  async get(table: string, id: number): Promise<Row | null> {
    const [row] = await this.store.query(`${this.selectSql(table)} WHERE r.id = ?`, [id]);
    if (!row) return null;
    const t = this.table(table);
    for (const f of t.fields) if (jsonField(f)) row[f.name] = JSON.parse(row[f.name] as string);
    return row;
  }

  /**
   * Change fields; with { finalize: true } the same statement also finalises.
   * Options are a separate argument, so no field name is reserved. expectNumber
   * lets a Code page render a document with the number it will get: if another
   * record took that number first, nothing changes and the call fails with
   * "number_changed".
   */
  async update(actor: Actor, table: string, id: number, patch: Row, opts: { finalize?: boolean; expectNumber?: string } = {}) {
    const t = this.table(table);
    checkFields(t, patch);
    const current = await this.get(table, id);
    if (!current) throw new GridsDbError("not found", "not_found");
    const userFields = Object.fromEntries(t.fields.filter((f) => stored(t, f)).map((f) => [f.name, current[f.name]]));
    const before = this.encode(t, this.computeRow(t, userFields));
    const row = this.encode(t, this.computeRow(t, { ...userFields, ...patch }));
    const seq = t.rules.finalise?.sequenceField;
    // Write only the patched fields and what they compute, so a concurrent writer's other fields survive.
    const cols = Object.keys(row).filter((c) => c !== seq && (c in patch || row[c] !== before[c]));
    const set = cols.map((c) => `${q(c)} = ?`);
    const params: (string | number | null)[] = cols.map((c) => row[c] as string | number | null);
    let where = "id = ?";
    const whereParams: (string | number)[] = [id];
    if (opts.finalize) {
      if (!seq) throw new GridsDbError("table cannot be finalised", "finalise");
      const next = `(SELECT prefix || printf('%0' || width || 'd', next) FROM grids_sequences WHERE name = '${table}.${seq}')`;
      set.push("state = 'final'", `${q(seq)} = ${next}`, `finalised_by = ${ACTOR}`, `finalised_at = ${NOW}`);
      if (opts.expectNumber !== undefined) {
        where += ` AND ${next} = ?`;
        whereParams.push(opts.expectNumber);
      }
    }
    const [r] = await this.tx(actor, [
      {
        sql: `UPDATE ${q(table)} SET ${[...set, `updated_at = ${NOW}`, `updated_by = ${ACTOR}`].join(", ")} WHERE ${where} RETURNING id`,
        params: [...params, ...whereParams],
        mode: "query",
      },
    ]);
    if (!r!.data!.length) throw new GridsDbError("the next number changed", "number_changed");
  }

  /** The number a finalise would take now. */
  async nextNumber(table: string): Promise<string> {
    const seq = this.table(table).rules.finalise!.sequenceField;
    const [r] = await this.store.query("SELECT prefix || printf('%0' || width || 'd', next) AS n FROM grids_sequences WHERE name = ?", [
      `${table}.${seq}`,
    ]);
    return r!.n as string;
  }

  async delete(actor: Actor, table: string, id: number) {
    await this.tx(actor, [{ sql: `DELETE FROM ${q(table)} WHERE id = ?`, params: [id] }]);
  }

  /** Shorthand for update(…, { finalize: true }). */
  finalise(actor: Actor, table: string, id: number, patch: Row = {}, opts: { expectNumber?: string } = {}) {
    return this.update(actor, table, id, patch, { ...opts, finalize: true });
  }

  /** Correction of a finalised record: a new record that copies the inputs, flips the declared input and points back. */
  async reverse(actor: Actor, table: string, id: number, patch: Row = {}): Promise<number> {
    const t = this.table(table);
    const rule = t.rules.reversal!;
    const original = await this.get(table, id);
    if (!original) throw new GridsDbError("not found", "not_found");
    const inputs: Row = {};
    for (const f of t.fields)
      if (stored(t, f) && f.type !== "sequence" && f.type !== "sum" && !("formula" in f && f.formula)) inputs[f.name] = original[f.name];
    // Declared plain number fields (e.g. USt, Brutto) are negated; computed ones follow the inverted list.
    for (const n of rule.negate) if (typeof inputs[n] === "number") inputs[n] = -(inputs[n] as number);
    const { list, column } = rule.invert;
    inputs[list] = (original[list] as Row[]).map((l) => ({ ...l, [column]: -(l[column] as number) }));
    return this.insert(actor, table, { ...inputs, reverses_id: id, ...patch });
  }

  async list(_actor: Actor, table: string, opts: { search?: string } = {}) {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (opts.search) {
      where.push(`id IN (SELECT rowid FROM ${q(`${table}_search`)} WHERE ${q(`${table}_search`)} MATCH ?)`);
      params.push(opts.search);
    }
    return this.store.query(
      `${this.selectSql(table)}${where.length ? ` WHERE ${where.map((w) => w.replace(/^(created_by|id) /, "r.$1 ")).join(" AND ")}` : ""} ORDER BY r.id`,
      params,
    );
  }

  async audit(table: string, id: number) {
    return this.store.query(`SELECT * FROM grids_audit WHERE table_name = ? AND row_id = ? ORDER BY id`, [table, id]);
  }
}

/** Only declared fields may be written; names starting with grids_ or _ are never fields. */
function checkFields(t: Table, row: Row) {
  for (const k of Object.keys(row))
    if (k.startsWith("_") || k.startsWith("grids_") || !t.fields.some((f) => f.name === k))
      throw new GridsDbError(`unknown field ${k}`, "field");
}

const jsonField = (f: Field | undefined) => !!f && (f.type === "list" || (f.type === "person" && !!f.multiple));

/** Display name for a stored person id. Deleted people and groups stay as ids and read as deleted. */
export function personLabel(id: string, directory: Map<string, string>): string {
  return directory.get(id) ?? (id.startsWith("group:") ? "Gelöschte Gruppe" : "Gelöschte Person");
}

function computeItem(fields: ListField[], input: Row): Row {
  const item: Row = { ...input };
  for (const f of fields) if ("formula" in f && f.formula) item[f.name] = compute(f, item, fields);
  return item;
}

function safe(v: bigint): number {
  if (v > BigInt(Number.MAX_SAFE_INTEGER) || v < -BigInt(Number.MAX_SAFE_INTEGER))
    throw new GridsDbError("sum exceeds safe integer range", "range");
  return Number(v);
}

// ---------- Versioned schema change with dry run and backup ----------

export type ChangeType = { op: "change_type"; table: string; field: string; to: Extract<Field, { type: "decimal" | "integer" }> };
export type DryRun = {
  step: ChangeType;
  rows: number;
  converted: number;
  empty: number;
  failed: { id: number; value: unknown }[];
  blocked: string | null;
  destructive: boolean;
  sql: string[];
};

/**
 * text -> scaled integer as one SQL expression, so dry run and apply cannot disagree.
 * A value whose digits do not fit 15 places after scaling is invalid, never clamped.
 */
function textToScaled(col: string, scale: number): { valid: string; value: string } {
  const n = `replace(trim(${col}), ',', '.')`;
  const m = `ltrim(${n}, '-')`;
  const dot = `instr(${m}, '.')`;
  const zeros = "0".repeat(scale);
  const valid = `(${col} IS NULL OR trim(${col}) = '' OR (${m} GLOB '[0-9]*' AND ${m} NOT GLOB '*[^0-9.]*' AND (CASE WHEN ${dot} = 0 THEN length(${m}) ELSE ${dot} - 1 END) + ${scale} <= 15 AND length(${n}) - length(${m}) <= 1 AND (${dot} = 0 OR (length(${m}) - ${dot} BETWEEN 1 AND ${scale} AND instr(substr(${m}, ${dot} + 1), '.') = 0))))`;
  const digits = `CASE WHEN ${dot} = 0 THEN ${m} || '${zeros}' ELSE substr(${m}, 1, ${dot} - 1) || substr(substr(${m}, ${dot} + 1) || '${zeros}', 1, ${scale}) END`;
  const value = `CASE WHEN ${col} IS NULL OR trim(${col}) = '' THEN NULL ELSE (CASE WHEN substr(${n}, 1, 1) = '-' THEN -1 ELSE 1 END) * CAST(${digits} AS INTEGER) END`;
  return { valid, value };
}

/** Dry-run reads use a query-mode transaction: rsql's read route rejects SELECTs that call replace() (keyword filter). */
const read = async (base: GridsBase, sql: string) => (await base.store.transaction([{ sql, mode: "query" }]))[0]!.data ?? [];

export async function dryRun(base: GridsBase, step: ChangeType): Promise<DryRun> {
  const t = base.table(step.table);
  const from = t.fields.find((f) => f.name === step.field);
  if (!from || from.type !== "text") throw new Error("proof supports text -> decimal/integer");
  const scale = step.to.type === "decimal" ? step.to.scale : 0;
  const col = q(step.field);
  const { valid, value } = textToScaled(col, scale);
  const [stats] = await read(
    base,
    `SELECT count(*) AS rows, sum(${col} IS NULL OR trim(${col}) = '') AS empty, sum(NOT ${valid}) AS failed FROM ${q(step.table)}`,
  );
  const failed = (await read(base, `SELECT id, ${col} AS value FROM ${q(step.table)} WHERE NOT ${valid} ORDER BY id LIMIT 20`)) as {
    id: number;
    value: unknown;
  }[];
  // A change never touches finalised data: any finalised row with a value blocks the step.
  let blocked: string | null = null;
  if (t.rules.finalise) {
    const [f] = await read(base, `SELECT count(*) AS n FROM ${q(step.table)} WHERE state = 'final' AND ${col} IS NOT NULL`);
    if ((f!.n as number) > 0) blocked = `${f!.n} finalisierte Datensätze enthalten Werte in ${step.field}`;
  }
  const rows = stats!.rows as number;
  const empty = (stats!.empty as number) ?? 0;
  return {
    step,
    rows,
    empty,
    failed,
    converted: rows - empty - ((stats!.failed as number) ?? 0),
    blocked,
    destructive: true,
    sql: changeStatements(base, step, value).map((s) => s.sql),
  };
}

function changeStatements(base: GridsBase, step: ChangeType, value: string): Statement[] {
  const t = base.table(step.table);
  const next: Table = { ...t, fields: t.fields.map((f) => (f.name === step.field ? { ...step.to, name: f.name, label: f.label } : f)) };
  const nextSchema: BaseSchema = { ...base.schema, tables: base.schema.tables.map((x) => (x.name === t.name ? next : x)) };
  const tmp = q(`${step.field}__v${base.schema.version + 1}`);
  const T = q(step.table);
  return [
    // Triggers reference columns, so they are dropped and regenerated from the new schema.
    ...tableTriggers(t, base.schema).map((tr) => ({ sql: `DROP TRIGGER ${q(tr.name)}` })),
    { sql: `ALTER TABLE ${T} ADD COLUMN ${tmp} INTEGER` },
    { sql: `UPDATE ${T} SET ${tmp} = ${value}` },
    { sql: `ALTER TABLE ${T} DROP COLUMN ${q(step.field)}` },
    { sql: `ALTER TABLE ${T} RENAME COLUMN ${tmp} TO ${q(step.field)}` },
    ...tableTriggers(next, nextSchema).map((tr) => ({ sql: tr.sql })),
  ];
}

export async function applyChange(base: GridsBase, actor: Actor, step: ChangeType, opts: { backupName: string }) {
  const report = await dryRun(base, step);
  if (report.blocked) throw new GridsDbError(report.blocked, "blocked");
  if (report.failed.length) throw new GridsDbError(`${report.failed.length} Werte lassen sich nicht umwandeln`, "conversion");
  // Destructive step: consistent copy first. Restore = swap the copy back in.
  const backup = await base.store.duplicate(opts.backupName);
  const t = base.table(step.table);
  const nextSchema: BaseSchema = {
    version: base.schema.version + 1,
    tables: base.schema.tables.map((x) =>
      x.name === t.name
        ? { ...x, fields: x.fields.map((f) => (f.name === step.field ? { ...step.to, name: f.name, label: f.label } : f)) }
        : x,
    ),
  };
  const col = q(step.field);
  const { valid, value } = textToScaled(col, step.to.type === "decimal" ? step.to.scale : 0);
  // The preview ran outside this transaction. Recount under the writer lock: a record finalised
  // or a value changed since then aborts the change (trigger grids_migrations_recheck) before any row moves.
  const finalised = t.rules.finalise ? `(SELECT count(*) FROM ${q(step.table)} WHERE state = 'final' AND ${col} IS NOT NULL)` : "0";
  await base.tx(actor, [
    {
      sql: `INSERT INTO grids_migrations (version, at, actor, steps, report) VALUES (?, (SELECT now FROM grids_context), ?, ?, json_set(?, '$.recheck', json_object('blocked', ${finalised}, 'failed', (SELECT count(*) FROM ${q(step.table)} WHERE NOT ${valid}))))`,
      params: [nextSchema.version, actor.id, JSON.stringify([step]), JSON.stringify({ ...report, sql: undefined, backup: backup.name })],
    },
    ...changeStatements(base, step, value),
    { sql: `UPDATE grids_meta SET value = ? WHERE key = 'schema'`, params: [JSON.stringify(nextSchema)] },
  ]);
  base.schema = nextSchema;
  return { report, backup };
}

// ---------- Export and import ----------

/** Import never trusts executable schema from a file: Grids rebuilds DDL and triggers from metadata. */
export async function importBase(host: Host, name: string, file: Uint8Array, clock: () => string): Promise<GridsBase> {
  const src = Database.deserialize(file, { readonly: true });
  src.run("PRAGMA trusted_schema = OFF");
  // Read rows only from real tables: a view or virtual table of the same name could run the file's own SQL.
  const isTable = (name: string) =>
    (src.query("SELECT type FROM sqlite_schema WHERE name = ?").get(name) as { type: string } | null)?.type === "table";
  if (!isTable("grids_meta")) throw new GridsDbError("grids_meta is not a table", "import");
  const meta = Object.fromEntries(
    (src.query("SELECT key, value FROM grids_meta").all() as { key: string; value: string }[]).map((r) => [r.key, r.value]),
  );
  if (meta.format !== "1") throw new GridsDbError("unknown base format", "import");
  const schema = parseSchema(JSON.parse(meta.schema ?? "null"));
  const out = new Database(":memory:");
  out.run("PRAGMA foreign_keys = OFF");
  const tx = out.transaction(() => {
    // Plain tables first, data second, triggers last: copied rows keep ids, stamps and final state.
    for (const sql of metaTables.filter((s) => !s.startsWith("CREATE TRIGGER") && !s.startsWith("INSERT"))) out.run(sql);
    for (const t of schema.tables) {
      out.run(tableDdl(t));
      for (const sql of tableSupport(t)) out.run(sql);
    }
    const copy = (table: string, cols: string[]) => {
      if (!isTable(table)) throw new GridsDbError(`${table} is not a table`, "import");
      const sel = src.query(`SELECT ${cols.map(q).join(", ")} FROM ${q(table)}`);
      const ins = out.query(`INSERT INTO ${q(table)} (${cols.map(q).join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`);
      for (const r of sel.values()) ins.run(...(r as (string | number | null)[]));
    };
    copy("grids_meta", ["key", "value"]);
    copy("grids_context", ["id"]);
    copy("grids_sequences", ["name", "prefix", "width", "next"]);
    copy("grids_migrations", ["version", "at", "actor", "steps", "report"]);
    copy("grids_views", ["id", "table_name", "name", "kind", "config"]);
    copy("grids_audit", ["id", "at", "actor", "table_name", "row_id", "op", "before", "after"]);
    for (const t of schema.tables) copy(t.name, storedColumns(t));
    // The copied rows bypassed the insert and finalise triggers: check what those triggers enforce.
    for (const t of schema.tables)
      for (const c of importChecks(t))
        if ((out.query(c.sql).get() as { n: number }).n) throw new GridsDbError(`imported rows break ${c.name}`, "import");
    // Derived data is rebuilt, never copied: Summe über Verweis from the child rows.
    for (const t of schema.tables) {
      const refsums = t.fields.filter((f): f is Extract<Field, { type: "refsum" }> => f.type === "refsum");
      if (!refsums.length) continue;
      out.run(
        `INSERT INTO ${q(`grids_sums_${t.name}`)} (id, ${refsums.map((f) => q(f.name)).join(", ")}) SELECT p.id, ${refsums.map((f) => `coalesce((SELECT sum(c.${q(f.of)}) FROM ${q(f.table)} c WHERE c.${q(f.ref)} = p.id), 0)`).join(", ")} FROM ${q(t.name)} p`,
      );
    }
    for (const sql of metaTables.filter((s) => s.startsWith("CREATE TRIGGER"))) out.run(sql);
    for (const t of schema.tables) {
      const fts = searchDdl(t);
      if (fts) out.run(fts);
      for (const tr of tableTriggers(t, schema)) out.run(tr.sql);
    }
  });
  tx();
  out.run("PRAGMA foreign_keys = ON");
  const fk = out.query("PRAGMA foreign_key_check").all();
  if (fk.length) throw new GridsDbError("broken references in import", "import");
  const imported = new GridsBase(await host.importFile(name, new Uint8Array(out.serialize())), schema, clock);
  await reindexSearch(imported);
  await verify(imported);
  return imported;
}

/** Rebuild FTS rows for imported data (no triggers fired during the copy). */
async function reindexSearch(base: GridsBase) {
  for (const t of base.schema.tables) {
    if (!searchDdl(t)) continue;
    const ins = tableTriggers(t, base.schema).find((x) => x.name.endsWith("_fts_ins"))!;
    const body = /VALUES \(NEW\.id, (.*)\); END$/.exec(ins.sql)![1]!.replaceAll("NEW.", "r.");
    await base.store.transaction([{ sql: `INSERT INTO ${q(`${t.name}_search`)} (rowid, body) SELECT r.id, ${body} FROM ${q(t.name)} r` }]);
  }
}

/** Integrity check: Summe fields equal their lists, Summe über Verweis equals a fresh recount. */
export async function verify(base: GridsBase) {
  for (const t of base.schema.tables)
    for (const f of t.fields)
      if (f.type === "refsum") {
        const [r] = await base.store.query(
          `SELECT count(*) AS n FROM ${q(t.name)} p LEFT JOIN ${q(`grids_sums_${t.name}`)} s ON s.id = p.id WHERE s.${q(f.name)} IS NOT coalesce((SELECT sum(c.${q(f.of)}) FROM ${q(f.table)} c WHERE c.${q(f.ref)} = p.id), 0)`,
        );
        if ((r!.n as number) > 0) throw new GridsDbError(`${t.name}.${f.name} does not match its rows`, "sum");
      } else if (f.type === "sum") {
        const [r] = await base.store.query(
          `SELECT count(*) AS n FROM ${q(t.name)} r WHERE r.${q(f.name)} IS NOT coalesce((SELECT sum(json_extract(j.value, '$.${f.of}')) FROM json_each(r.${q(f.list)}) j), 0)`,
        );
        if ((r!.n as number) > 0) throw new GridsDbError(`${t.name}.${f.name} does not match its list`, "import");
      }
}
