import { err, fail, ok, type Result } from "@k2b/stdlib";
import type { GridsBase, Row } from "../engine/base";
import type { Table } from "../engine/model";
import { type PageQuery, tablePage, titleSql } from "../engine/page";
import { GridsDbError } from "../engine/store";
import { namingOf, type RecordNaming } from "../frontend/v2/views/view-model";
import type { BaseCaller } from "./access";
import { getBase, openBase, openEngine, type V2Base } from "./bases";
import { people, type V2Person } from "./people";
import type { V2RecordPage } from "./records";
import { displayKey } from "./views";

/**
 * What the table and record pages of Grids v2 render on the server, each in one read of the base's directory, the
 * caller's permission, the base and the names of the people it shows. The pages' later reads and every write go
 * through the records API (`api/v2-records.ts`), which checks the same permission.
 */

/** A table's page: the base for the frame and the permission, the table's schema, and the first page of its records. */
export type V2TableView = { base: V2Base; table: Table; tables: Table[]; schemaVersion: number; page: V2RecordPage };

/**
 * One write of a record as its Verlauf shows it, never with its stored values: its audit id (the cursor), when, by
 * whom, what kind, whether it finalised the record, and for a change the columns it changed (at most `CHANGED_SHOWN`
 * by name, `more` counts the rest). What kind of write it was never depends on that cap. Small and bounded whatever
 * the record's size.
 */
export type V2RecordChange = {
  id: number;
  at: string;
  by: string;
  op: "insert" | "update" | "delete";
  finalised: boolean;
  changed: string[];
  more: number;
};

/** How many changed columns a write names; the others it counts ("und 12 weitere"). */
export const CHANGED_SHOWN = 8;
/** How many writes one page of the whole Verlauf holds at most. */
export const CHANGES_PAGE_MAX = 100;

/** Columns every write changes, and the state, which says `finalised`: they say nothing about what a person changed. */
const BOOKKEEPING = ["id", "revision", "created_at", "created_by", "updated_at", "updated_by", "state", "finalised_at", "finalised_by"]
  .map((name) => `'${name}'`)
  .join(", ");
/** The columns a write changed, as a JSON array, compared in the base from its stored values before and after. */
const CHANGED = `(CASE WHEN event_meta IS NOT NULL THEN json_extract(event_meta,'$.changed') ELSE (SELECT json_group_array(a.key) FROM json_each(after) a WHERE a.key NOT IN (${BOOKKEEPING}) AND a.value IS NOT (SELECT b.value FROM json_each(before) b WHERE b.key = a.key)) END)`;
/** A write as its summary: the values stay in the base, only names and a count leave it. */
const SUMMARY = `json_object('id', id, 'at', at, 'by', actor, 'op', op,
  'finalised', CASE WHEN CASE WHEN event_meta IS NOT NULL THEN json_extract(event_meta,'$.finalised') ELSE op = 'update' AND json_extract(before, '$.state') IS NOT json_extract(after, '$.state') END THEN json('true') ELSE json('false') END,
  'changed', CASE WHEN op = 'update' THEN json((SELECT json_group_array(value) FROM json_each(${CHANGED}) WHERE key < ${CHANGED_SHOWN})) ELSE json('[]') END,
  'more', CASE WHEN op = 'update' THEN max(0, json_array_length(${CHANGED}) - ${CHANGED_SHOWN}) ELSE 0 END)`;

/**
 * The summaries of a record's writes, newest first, before an exclusive cursor: one part of a statement, its values
 * bound where it stands (the record page's latest writes, and a page of the whole Verlauf).
 */
const changesPart = (bind: (value: string | number) => string, table: string, id: number, page: { before?: number; limit: number }) =>
  `json((SELECT json_group_array(${SUMMARY}) FROM (SELECT id, at, actor, op, before, after,
    (SELECT value FROM grids_meta WHERE key='audit_event:'||grids_audit.id) AS event_meta
    FROM grids_audit WHERE table_name = ${bind(table)} AND row_id = ${bind(id)}${page.before === undefined ? "" : ` AND id < ${bind(page.before)}`} ORDER BY id DESC LIMIT ${bind(page.limit)})))`;

/** A page of a record's whole Verlauf as summaries, newest first; `next` is the cursor of the following page. */
export async function readChanges(
  engine: GridsBase,
  table: string,
  id: number,
  page: { before?: number; limit: number },
): Promise<{ entries: V2RecordChange[]; next: number | null }> {
  const params: (string | number)[] = [];
  const bind = (value: string | number) => {
    params.push(value);
    return "?";
  };
  const [raw] = (await engine.store.query(`SELECT ${changesPart(bind, table, id, page)} AS page`, params)).map((r) => r.page);
  const entries = JSON.parse(String(raw ?? "[]")) as V2RecordChange[];
  return { entries, next: entries.length === page.limit ? entries.at(-1)!.id : null };
}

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
  /** The field the table's display names its records by (`V2Display.title`); null without a stored one. */
  titleField: string | null;
  /** The fields the display shows beside the record's name (`V2Display.facts`); null while none is chosen. */
  factFields: string[] | null;
  people: Record<string, V2Person>;
  /** The latest writes of the record, newest first, and how many there are in all. */
  history: V2RecordChange[];
  changes: number;
};

/** Writes of a record its page shows; "Alle N" pages through the rest (`recordChanges`). */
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
  const engine = await openEngine(base.data.id);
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
export type RecordRead = Pick<V2RecordView, "titles" | "titleField" | "factFields" | "history" | "changes"> & { record: Row };

/** How the table's display names a record that does not exist yet. */
export const readNaming = async (engine: GridsBase, t: Table): Promise<RecordNaming> => {
  const [row] = await engine.store.query("SELECT value FROM grids_meta WHERE key = ?", [displayKey(t.name)]);
  return namingOf(t, row ? JSON.parse(String(row.value)) : null);
};

/**
 * A record with what its page shows beside its values, in two reads of the base: the record, then in one statement
 * the titles its references point to, its table's display (`namingOf`), its latest writes from the audit (by
 * its index on table and record) and their count. Null when the table has no such record.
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
      // the original a reversal cancels is named by its number, also where a text field comes first; any other record by
      // its title, a text cut to what a title holds (`titleSql`), so long titles never fill the answer
      const title =
        f.name === "reverses_id" && target?.rules.finalise ? q(target.rules.finalise.sequenceField) : target && titleSql(target, q);
      return title ? [`'${f.name}', (SELECT ${title} FROM ${q(f.table)} WHERE id = ${bind(row[f.name] as number)})`] : [];
    });
  const table = t.name;
  const sql = `SELECT json_object(
    'history', ${changesPart(bind, table, id, { limit: HISTORY })},
    'changes', (SELECT count(*) FROM grids_audit WHERE table_name = ${bind(table)} AND row_id = ${bind(id)}),
    'titles', json_object(${titles().join(", ")}),
    'display', (SELECT json(value) FROM grids_meta WHERE key = ${bind(displayKey(table))})
  ) AS view`;
  const [raw] = (await engine.store.query(sql, params)).map((r) => r.view);
  const view = JSON.parse(String(raw)) as {
    history: V2RecordChange[];
    changes: number;
    titles: Record<string, string | null>;
    display: unknown;
  };
  return {
    record: row,
    titles: Object.fromEntries(Object.entries(view.titles).filter((entry): entry is [string, string] => typeof entry[1] === "string")),
    ...namingOf(t, view.display),
    history: view.history,
    changes: Number(view.changes),
  };
}

/** A page of a record's whole Verlauf: summaries, the names of who wrote them, and the cursor of the next page. */
export type V2RecordChanges = { entries: V2RecordChange[]; people: Record<string, V2Person>; next: number | null };

/**
 * A page of a record's whole Verlauf, newest first, before the exclusive cursor `before`: summaries only, never the
 * stored values, so a page stays small whatever the record holds. Read on the base is required; it stays readable
 * after the record is deleted. The base opens without its home (`getBase` reads the latest activity with its titles,
 * which may be large); one name lookup covers the page.
 */
export const recordChanges = async (
  baseId: string,
  table: string,
  record: string,
  query: { before?: number; limit?: number },
  caller: BaseCaller,
): Promise<Result<V2RecordChanges>> => {
  if (!RECORD_ID.test(record)) return fail(err.notFound("Record"));
  const limit = query.limit ?? 50;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > CHANGES_PAGE_MAX)
    return fail(err.badInput(`limit is 1 to ${CHANGES_PAGE_MAX}.`));
  if (query.before !== undefined && (!Number.isSafeInteger(query.before) || query.before < 1))
    return fail(err.badInput("before is a write's id."));
  const engine = await openBase(baseId, caller, "read");
  if (!engine.ok) return engine;
  if (!engine.data.schema.tables.some((t) => t.name === table)) return fail(err.notFound("Table"));
  try {
    const page = await readChanges(engine.data, table, Number(record), {
      limit,
      ...(query.before === undefined ? {} : { before: query.before }),
    });
    const named = await people(page.entries.map((entry) => entry.by));
    return ok({ ...page, people: Object.fromEntries(named) });
  } catch (error) {
    return refused(error);
  }
};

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
  try {
    if (record === null)
      return ok({ ...frame(open.data), ...(await readNaming(engine, t)), record: null, titles: {}, people: {}, history: [], changes: 0 });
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
