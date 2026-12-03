import { err, fail, ok, type Result } from "@k2b/stdlib";
import type { GridsBase, Row } from "../engine/base";
import type { Table } from "../engine/model";
import { type PageQuery, tablePage, titleField } from "../engine/page";
import { GridsDbError } from "../engine/store";
import type { BaseCaller } from "./access";
import { getBase, openEngine, type V2Base } from "./bases";
import { people, type V2Person } from "./people";
import type { V2RecordPage } from "./records";

/**
 * What the table and record pages of Grids v2 render on the server, each in one read of the base's directory, the
 * caller's permission, the base and the names of the people it shows. The pages' later reads and every write go
 * through the records API (`api/v2-records.ts`), which checks the same permission.
 */

/** A table's page: the base for the frame and the permission, the table's schema, and the first page of its records. */
export type V2TableView = { base: V2Base; table: Table; tables: Table[]; schemaVersion: number; page: V2RecordPage };

/** One write of a record's Verlauf: who, when, what kind. */
/** One write of a record: when, by whom, what, and for a change the columns it changed (as stored, by name). */
export type V2RecordChange = { at: string; by: string; op: "insert" | "update" | "delete"; changed: string[] };

/** Columns every write changes: they say nothing about what a person changed. */
const BOOKKEEPING = ["id", "revision", "created_at", "created_by", "updated_at", "updated_by", "finalised_at", "finalised_by"]
  .map((name) => `'${name}'`)
  .join(", ");

/** A record's page; `record` is null for a new record, which only needs the table. */
export type V2RecordView = {
  base: V2Base;
  table: Table;
  /** Every table of the base, for the targets of references; and the schema version the page was read at. */
  tables: Table[];
  schemaVersion: number;
  record: Row | null;
  /** Titles of the records the record's references point to, by field. */
  titles: Record<string, string>;
  people: Record<string, V2Person>;
  /** The latest writes of the record, newest first, and how many there are in all. */
  history: V2RecordChange[];
  changes: number;
};

/** Writes of a record its page shows; the full Verlauf comes with slice 7. */
const HISTORY = 5;
const RECORD_ID = /^[1-9][0-9]{0,15}$/;
const q = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** A refusal of the base: a query a person can change is 400, anything else that the base cannot answer is 503. */
const refused = (error: unknown): Result<never> => {
  if (!(error instanceof GridsDbError)) throw error;
  if (error.code === "query" || error.code === "search") return fail(err.badInput(error.message));
  if (error.code === "restoring")
    return fail({ code: "BASE_RESTORING", message: "The base is being restored. Try again in a moment.", status: 409 });
  return fail(err.unavailable("The base cannot be read right now."));
};

/** The base (Read, as the frame shows it) and its engine with the table. */
async function opened(
  baseId: string,
  table: string,
  caller: BaseCaller,
): Promise<Result<{ base: V2Base; engine: GridsBase; table: Table }>> {
  const base = await getBase(baseId, caller);
  if (!base.ok) return base;
  const engine = await openEngine(baseId);
  if (!engine.ok) return engine;
  const t = engine.data.schema.tables.find((x) => x.name === table);
  return t ? ok({ base: base.data, engine: engine.data, table: t }) : fail(err.notFound("Table"));
}

const frame = (open: { base: V2Base; engine: GridsBase; table: Table }) => ({
  base: open.base,
  table: open.table,
  tables: open.engine.schema.tables,
  schemaVersion: open.engine.schema.version,
});

/** What a record's page shows from the base alone: everything but the names of the people. */
export type RecordRead = Pick<V2RecordView, "titles" | "history" | "changes"> & { record: Row };

/**
 * A record with what its page shows beside its values, in two reads of the base: the record, then in one statement
 * the titles its references point to, its latest writes from the audit (by its index on table and
 * record) and their count. Null when the table has no such record.
 */
export async function readRecord(engine: GridsBase, t: Table, id: number): Promise<RecordRead | null> {
  const row = await engine.get(t.name, id);
  if (!row) return null;
  const params: (string | number)[] = [];
  const bind = (value: string | number) => {
    params.push(value);
    return "?";
  };
  // each part binds its values where it stands in the statement, so the parameters keep the statement's order
  const titles = () =>
    t.fields.flatMap((f) => {
      if (f.type !== "reference" || typeof row[f.name] !== "number") return [];
      const target = engine.schema.tables.find((x) => x.name === f.table);
      // the original a reversal cancels is named by its number, also where a text field comes first
      const title = f.name === "reverses_id" && target?.rules.finalise ? target.rules.finalise.sequenceField : target && titleField(target);
      return title ? [`'${f.name}', (SELECT ${q(title)} FROM ${q(f.table)} WHERE id = ${bind(row[f.name] as number)})`] : [];
    });
  const table = t.name;
  const sql = `SELECT json_object(
    'history', json((SELECT json_group_array(json_object('at', at, 'by', actor, 'op', op, 'changed', CASE WHEN op = 'update' THEN json((SELECT json_group_array(a.key) FROM json_each(after) a WHERE a.key NOT IN (${BOOKKEEPING}) AND a.value IS NOT (SELECT b.value FROM json_each(before) b WHERE b.key = a.key))) ELSE json('[]') END)) FROM (SELECT at, actor, op, before, after FROM grids_audit WHERE table_name = ${bind(table)} AND row_id = ${bind(id)} ORDER BY id DESC LIMIT ${bind(HISTORY)}))),
    'changes', (SELECT count(*) FROM grids_audit WHERE table_name = ${bind(table)} AND row_id = ${bind(id)}),
    'titles', json_object(${titles().join(", ")})
  ) AS view`;
  const [raw] = (await engine.store.query(sql, params)).map((r) => r.view);
  const view = JSON.parse(String(raw)) as {
    history: V2RecordChange[];
    changes: number;
    titles: Record<string, string | null>;
  };
  return {
    record: row,
    titles: Object.fromEntries(Object.entries(view.titles).filter((entry): entry is [string, string] => typeof entry[1] === "string")),
    history: view.history,
    changes: Number(view.changes),
  };
}

/** Person ids a record or page names: its person fields and who made, changed and finalised it. */
export const personIds = (t: Table, rows: Row[], more: string[] = []) => {
  const ids = new Set(more);
  const add = (value: unknown) => {
    if (typeof value === "string" && /^(account|service_account|group):/.test(value)) ids.add(value);
  };
  for (const row of rows) {
    for (const name of ["created_by", "updated_by", "finalised_by"]) add(row[name]);
    for (const f of t.fields)
      if (f.type === "person") for (const value of Array.isArray(row[f.name]) ? (row[f.name] as unknown[]) : [row[f.name]]) add(value);
  }
  return ids;
};

/**
 * A table's first page. `queryOf` builds the page's query from the table (a page reads its filters from the address
 * by the table's fields), with the base's schema version.
 */
export const tableView = async (
  baseId: string,
  table: string,
  queryOf: (table: Table, schemaVersion: number) => PageQuery,
  caller: BaseCaller,
): Promise<Result<V2TableView>> => {
  const open = await opened(baseId, table, caller);
  if (!open.ok) return open;
  try {
    const page = await tablePage(open.data.engine, table, queryOf(open.data.table, open.data.engine.schema.version));
    const named = await people(personIds(open.data.table, page.rows));
    return ok({ ...frame(open.data), page: { ...page, people: Object.fromEntries(named) } });
  } catch (error) {
    return refused(error);
  }
};

/** A record's page, or a new record's (`record` null), for a caller who may read the base. */
export const recordView = async (
  baseId: string,
  table: string,
  record: string | null,
  caller: BaseCaller,
): Promise<Result<V2RecordView>> => {
  if (record !== null && !RECORD_ID.test(record)) return fail(err.notFound("Record"));
  const open = await opened(baseId, table, caller);
  if (!open.ok) return open;
  const { engine, table: t } = open.data;
  if (record === null) return ok({ ...frame(open.data), record: null, titles: {}, people: {}, history: [], changes: 0 });
  try {
    const read = await readRecord(engine, t, Number(record));
    if (!read) return fail(err.notFound("Record"));
    const named = await people(
      personIds(
        t,
        [read.record],
        read.history.map((change) => change.by),
      ),
    );
    return ok({ ...frame(open.data), ...read, people: Object.fromEntries(named) });
  } catch (error) {
    return refused(error);
  }
};
