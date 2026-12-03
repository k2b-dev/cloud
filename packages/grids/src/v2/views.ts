import { err, fail, ok, type Result } from "@k2b/stdlib";
import type { Actor, GridsBase, Row } from "../engine/base";
import type { Table } from "../engine/model";
import { tablePage } from "../engine/page";
import { GridsDbError, type Statement } from "../engine/store";
import { pageQueryOf } from "../frontend/v2/views/table-query";
import { VIEW_KINDS, type ViewKind } from "../frontend/v2/views/view-kind";
import {
  canonical,
  configOf,
  displayIssue,
  displayOf,
  type V2Display,
  type V2TableViews,
  type V2View,
  type ViewConfig,
} from "../frontend/v2/views/view-model";
import type { BaseCaller } from "./access";
import { openBase } from "./bases";
import { actorIdOf, people, type V2Person } from "./people";

/**
 * Saved views of a Grids v2 table and how the table shows its records (slice 8). Both live in the base file, so an
 * export takes them along:
 *
 * - a view (`grids_views`) keeps its kind, its filters, its order, its grouping and its columns; Write may change the
 *   views of a table, which everyone with Read sees;
 * - the table's "Darstellung" (`grids_meta`, key `display:<table>`) chooses the record's title, the facts in its head,
 *   what a tile shows and what places a record in a calendar; it is the table's configuration, so it needs Manage. It is
 *   no schema change and applies at once.
 *
 * A write is checked strictly against the table's fields; a read drops what a later schema change took away, so a view
 * always opens.
 */

export type ViewInput = { name: string; kind: ViewKind; config: ViewConfig };

/** Views a table keeps: each is a tab in the table's head, and a head holds a bounded number. */
export const VIEWS_MAX = 50;
const NAME_MAX = 80;
const VIEW_ID = /^[1-9][0-9]{0,15}$/;

// --- the base file -------------------------------------------------------------------------------------------------

const displayKey = (table: string) => `display:${table}`;

/** A table's views and display in one statement. */
export async function readTableViews(base: GridsBase, t: Table): Promise<V2TableViews> {
  const [row] = await base.store.query(
    `SELECT json_object(
      'views', json((SELECT json_group_array(json_object('id', id, 'name', name, 'kind', kind, 'config', json(config)))
        FROM (SELECT id, name, kind, config FROM grids_views WHERE table_name = ? ORDER BY id LIMIT ${VIEWS_MAX}))),
      'display', (SELECT value FROM grids_meta WHERE key = ?)
    ) AS v`,
    [t.name, displayKey(t.name)],
  );
  const read = JSON.parse(String(row?.v ?? "{}")) as {
    views?: { id: number; name: string; kind: ViewKind; config: unknown }[];
    display?: string | null;
  };
  return {
    views: (read.views ?? []).map((view) => ({ id: String(view.id), name: view.name, kind: view.kind, config: configOf(t, view.config) })),
    display: displayOf(t, read.display ? JSON.parse(read.display) : null),
  };
}

/**
 * Statements of Grids' own settings rows in the base, framed like every Grids write: the actor and the schema version
 * they were checked against, so a base being restored or a schema changed meanwhile refuses them.
 * Transitional: the same frame as `GridsBase.write`, until the engine offers it for its own rows (contract with lane GR).
 */
async function settingsWrite(base: GridsBase, actor: Actor, statements: Statement[], now = new Date().toISOString()) {
  const results = await base.store.transaction([
    {
      sql: "INSERT INTO grids_meta (key, value) VALUES ('expect', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      params: [String(base.schema.version)],
    },
    { sql: "UPDATE grids_context SET actor = ?, now = ? WHERE id = 1", params: [actor.id, now] },
    ...statements,
    { sql: "UPDATE grids_context SET actor = NULL, now = NULL WHERE id = 1" },
    { sql: "DELETE FROM grids_meta WHERE key = 'expect'" },
  ]);
  return results.slice(2, -2);
}

/** Why a view's input does not fit, checked against the table by the same query a page of it runs. */
async function viewIssue(base: GridsBase, t: Table, input: ViewInput): Promise<string | null> {
  const name = input.name.trim();
  if (!name || name.length > NAME_MAX) return `a view's name has 1 to ${NAME_MAX} characters`;
  if (!VIEW_KINDS.includes(input.kind)) return `unknown kind ${String(input.kind)}`;
  const columns = input.config.columns;
  if (columns && (new Set(columns).size !== columns.length || columns.some((c) => !t.fields.some((f) => f.name === c))))
    return "columns name each field of the table at most once";
  const query = canonical(t, input.config.query);
  const issue = query.issues[0];
  if (issue) return `the query cannot hold ${issue.param || "its length"}: ${issue.code}`;
  try {
    // One record is enough to let the engine refuse what it cannot filter, order or group by.
    await tablePage(base, t.name, { ...pageQueryOf(t, query.state), limit: 1 });
  } catch (error) {
    if (error instanceof GridsDbError && (error.code === "query" || error.code === "search")) return error.message;
    throw error;
  }
  return null;
}

/** The settings in their canonical text, so equal settings store equal text. */
const storedConfig = (t: Table, config: ViewConfig) => {
  const query = canonical(t, config.query).text;
  return JSON.stringify({ ...(query ? { query } : {}), ...(config.columns ? { columns: config.columns } : {}) });
};

// --- the service ---------------------------------------------------------------------------------------------------

/** Engine refusals as answers with stable codes. */
function refused(error: unknown): Result<never> {
  if (!(error instanceof GridsDbError)) throw error;
  switch (error.code) {
    case "unique":
      return fail({ code: "VIEW_NAME_TAKEN", message: "The table has a view of that name.", status: 409 });
    case "restoring":
      return fail({ code: "BASE_RESTORING", message: "The base is being restored. Try again in a moment.", status: 409 });
    case "schema_changed":
      return fail({ code: "SCHEMA_CHANGED", message: "The table's fields changed meanwhile. Reload and try again.", status: 409 });
    case "unavailable":
      return fail(err.unavailable("The base cannot be reached right now. Try again."));
    default:
      throw error;
  }
}

async function open(baseId: string, table: string, caller: BaseCaller, need: "read" | "write" | "admin") {
  const opened = await openBase(baseId, caller, need);
  if (!opened.ok) return opened;
  const t = opened.data.schema.tables.find((x) => x.name === table);
  return t ? ok({ base: opened.data, table: t }) : fail(err.notFound("Table"));
}

const actorOf = (caller: BaseCaller): Actor => ({ id: actorIdOf(caller.accessSubject) });

/** A table's views and its display; Read is required. */
export const listViews = async (baseId: string, table: string, caller: BaseCaller): Promise<Result<V2TableViews>> => {
  const opened = await open(baseId, table, caller, "read");
  if (!opened.ok) return opened;
  try {
    return ok(await readTableViews(opened.data.base, opened.data.table));
  } catch (error) {
    return refused(error);
  }
};

/** A new view of the table; Write is required. */
export const createView = async (baseId: string, table: string, input: ViewInput, caller: BaseCaller): Promise<Result<V2View>> => {
  const opened = await open(baseId, table, caller, "write");
  if (!opened.ok) return opened;
  const { base, table: t } = opened.data;
  try {
    const issue = await viewIssue(base, t, input);
    if (issue) return fail(err.badInput(issue));
    const [inserted] = await settingsWrite(base, actorOf(caller), [
      {
        // The bound holds in the statement: two views made at once cannot pass it together.
        sql: `INSERT INTO grids_views (table_name, name, kind, config) SELECT ?, ?, ?, ? WHERE (SELECT count(*) FROM grids_views WHERE table_name = ?) < ${VIEWS_MAX}`,
        params: [t.name, input.name.trim(), input.kind, storedConfig(t, input.config), t.name],
      },
    ]);
    if (!inserted?.changes) return fail({ code: "VIEWS_FULL", message: `A table keeps at most ${VIEWS_MAX} views.`, status: 409 });
    return ok({
      id: String(inserted.lastInsertRowid),
      name: input.name.trim(),
      kind: input.kind,
      config: configOf(t, JSON.parse(storedConfig(t, input.config))),
    });
  } catch (error) {
    return refused(error);
  }
};

/**
 * A change of a view: what it names replaces, what it leaves out stays, also inside the settings (a new query keeps the
 * columns); `columns: null` shows every field again.
 */
export type ViewChange = { name?: string; kind?: ViewKind; config?: { query?: string; columns?: string[] | null } };

const mergedConfig = (current: ViewConfig, change: ViewChange["config"]): ViewConfig => {
  if (!change) return current;
  const { columns, ...rest } = { ...current, ...change };
  return { ...rest, ...(columns ? { columns } : {}) };
};

/** Changes a view's name, kind or settings; what the change leaves out stays. Write is required. */
export const updateView = async (
  baseId: string,
  table: string,
  view: string,
  change: ViewChange,
  caller: BaseCaller,
): Promise<Result<V2View>> => {
  if (!VIEW_ID.test(view)) return fail(err.notFound("View"));
  const opened = await open(baseId, table, caller, "write");
  if (!opened.ok) return opened;
  const { base, table: t } = opened.data;
  try {
    const current = (await readTableViews(base, t)).views.find((entry) => entry.id === view);
    if (!current) return fail(err.notFound("View"));
    const next: ViewInput = {
      name: change.name ?? current.name,
      kind: change.kind ?? current.kind,
      config: mergedConfig(current.config, change.config),
    };
    const issue = await viewIssue(base, t, next);
    if (issue) return fail(err.badInput(issue));
    const [updated] = await settingsWrite(base, actorOf(caller), [
      {
        sql: "UPDATE grids_views SET name = ?, kind = ?, config = ? WHERE id = ? AND table_name = ?",
        params: [next.name.trim(), next.kind, storedConfig(t, next.config), Number(view), t.name],
      },
    ]);
    if (!updated?.changes) return fail(err.notFound("View"));
    return ok({ id: view, name: next.name.trim(), kind: next.kind, config: configOf(t, JSON.parse(storedConfig(t, next.config))) });
  } catch (error) {
    return refused(error);
  }
};

/** Removes a view; the table's records stay as they are. Write is required. */
export const deleteView = async (baseId: string, table: string, view: string, caller: BaseCaller): Promise<Result<void>> => {
  if (!VIEW_ID.test(view)) return fail(err.notFound("View"));
  const opened = await open(baseId, table, caller, "write");
  if (!opened.ok) return opened;
  try {
    const [deleted] = await settingsWrite(opened.data.base, actorOf(caller), [
      { sql: "DELETE FROM grids_views WHERE id = ? AND table_name = ?", params: [Number(view), opened.data.table.name] },
    ]);
    return deleted?.changes ? ok() : fail(err.notFound("View"));
  } catch (error) {
    return refused(error);
  }
};

/** What the tab "Darstellung" shows: the display, how many views the table has, and its newest record for the preview. */
export type V2DisplayTab = V2TableViews & {
  table: Table;
  sample: { row: Row; titles: Record<string, Record<string, string>> } | null;
  people: Record<string, V2Person>;
};

/** The tab "Darstellung" in one opening of the base; Read is required. */
export const displayTab = async (baseId: string, table: string, caller: BaseCaller): Promise<Result<V2DisplayTab>> => {
  const opened = await open(baseId, table, caller, "read");
  if (!opened.ok) return opened;
  const { base, table: t } = opened.data;
  try {
    const [read, page] = await Promise.all([readTableViews(base, t), tablePage(base, t.name, { limit: 1 })]);
    const row = page.rows[0];
    const ids = row
      ? t.fields.flatMap((f) => (f.type === "person" ? [row[f.name]].flat().filter((id): id is string => typeof id === "string") : []))
      : [];
    return ok({ ...read, table: t, sample: row ? { row, titles: page.titles } : null, people: Object.fromEntries(await people(ids)) });
  } catch (error) {
    return refused(error);
  }
};

/** Sets how the table shows its records; Manage is required, like the rest of the table's configuration. */
export const setDisplay = async (baseId: string, table: string, display: V2Display, caller: BaseCaller): Promise<Result<V2Display>> => {
  const opened = await open(baseId, table, caller, "admin");
  if (!opened.ok) return opened;
  const { base, table: t } = opened.data;
  const issue = displayIssue(t, display);
  if (issue) return fail(err.badInput(issue));
  try {
    await settingsWrite(base, actorOf(caller), [
      {
        sql: "INSERT INTO grids_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        params: [displayKey(t.name), JSON.stringify(display)],
      },
    ]);
    return ok(displayOf(t, display));
  } catch (error) {
    return refused(error);
  }
};
