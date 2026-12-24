import { type AuthContext, auth, getLocale, getTimeZone, hasPermission } from "@k2b/cloud/server";
import { Layout } from "@k2b/cloud/ssr";
import type { Context } from "hono";
import { ssr } from "../../../config";
import type { GridsBase, Row } from "../../../engine/base";
import type { Table } from "../../../engine/model";
import { cursorOf, PAGE_MAX, type PageCursor, tablePage } from "../../../engine/page";
import type { BaseCaller } from "../../../v2/access";
import { baseCaller } from "../../../v2/access";
import { getBase, openEngine, type V2Base } from "../../../v2/bases";
import { people } from "../../../v2/people";
import { gridsPageContext, tableIdentity } from "../../../v2/resource-context";
import { readTableViews } from "../../../v2/views";
import type { BaseLink } from "../bases/api";
import { frameBase } from "../bases/frame-base";
import { basesMessages } from "../bases/messages";
import { switcherOf } from "../bases/page";
import { dayOf } from "../calendar/calendar-model";
import type { Base } from "../model";
import { type ViewTable, viewTable } from "../record-values";
import { pageQueryOf, type TableListState, type TableQuery, tableQuery } from "../table/query";
import { boardOf, COLUMN_CARDS } from "./board";
import { viewMessages } from "./messages";
import ViewScreen from "./ViewScreen.island";
import { ART } from "./view-address";
import { VIEW_KINDS, type ViewKind, type ViewSummary } from "./view-kind";
import type { V2Display, V2View } from "./view-model";
import { entryOf, type RecordsContext, tileOf } from "./view-records";
import { weekOf, weekWindow } from "./week";

/**
 * A table's address in Grids v2 (`/:baseId/:tableId`) opens one of its views: the saved view the address names
 * (`?view=<id>`), else the table's first, else the whole table. `art` shows the view as another kind for a while
 * (`art=kacheln`). The table page (lane GR-UI) asks `resolveView` first and hands a view of tiles or a calendar to
 * `viewScreen`; it renders a view of the table kind itself from the same answer.
 */

export type OpenedView = {
  base: V2Base;
  frame: Base;
  /** The bases the person may open, for the frame's switcher. */
  bases: readonly BaseLink[];
  engine: GridsBase;
  table: Table;
  views: V2View[];
  display: V2Display;
  /** The field someone chose to name the table's records by; null while nobody did. */
  titleField: string | null;
  /** The open saved view; null when the table has none yet. */
  view: V2View | null;
  /** The kind shown: the view's own, or the one `art` asks for. */
  kind: ViewKind;
  /** The table as its pages show it and its list query reads it (`table/query.ts`). */
  shown: ViewTable;
  list: TableQuery;
  /** The list state of the address, or of the view when the address names none. */
  state: TableListState;
  /** The open view's query text, which "Zurücksetzen" returns to. */
  viewQuery: string;
  writable: boolean;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Tiles per page: four rows of a wide screen's twelve columns, and an even number for the phone's two. */
export const TILE_PAGE = 48;
/** Entries of one week a calendar reads per request: the operational bound of one week's request. */
export const WEEK_ENTRIES = 500;
/** Page parameters the views own beside the list query; `stand=eigen` says the address holds the whole state. */
const PAGE_PARAMS = ["view", "art", "woche", "nach", "stand"];

/**
 * The view the address opens, read in one request of the base beside the base itself; null for an address that is
 * no real base (the invented Werkstatt of the screens' previews), a `Response` for a base or table the caller may
 * not see.
 */
export async function resolveView<E extends AuthContext>(c: Context<E>): Promise<OpenedView | Response | null> {
  const baseId = c.req.param("baseId") ?? "";
  if (!UUID.test(baseId)) return null;
  const caller: BaseCaller = baseCaller(auth.getAuthority(c));
  // getBase checks Read; the engine is only used once it did
  const base = await getBase(baseId, caller);
  if (!base.ok) return ssr.error(c, base.error.status);
  const engine = await openEngine(base.data.id);
  if (!engine.ok) return ssr.error(c, engine.error.status);
  const table = engine.data.schema.tables.find((entry) => entry.name === c.req.param("tableId"));
  if (!table) return ssr.error(c, 404);
  const locale = getLocale(c);
  const [{ views, display, titleField }, bases] = await Promise.all([readTableViews(engine.data, table), switcherOf(caller)]);
  const params = new URL(c.req.url).searchParams;
  // a view the address names must be one of this table's; only an address that names none opens the first
  // (an empty `view=` names none of them either)
  const named = params.get("view");
  const view = named !== null ? views.find((entry) => entry.id === named) : (views[0] ?? null);
  if (view === undefined) return ssr.error(c, 404);
  // `art` names one of the three kinds (`ART`); any other word, also one of an object's own names, is no kind, and the
  // view shows as its own, as list parameters the page cannot read are left out
  const art = params.get("art");
  const asked = VIEW_KINDS.find((kind) => ART[kind] === art);
  // a calendar needs a begin; without one the view shows as a table
  const wanted = asked ?? view?.kind ?? "table";
  const kind = wanted === "calendar" && !display.calendar.start ? "table" : wanted;
  const writable = hasPermission(base.data.permission, "write");
  const shown = viewTable(table, engine.data.schema.tables, engine.data.schema.version, writable);
  // Only the table shows a search field. Tiles group by choices, calendars keep their date order.
  const list = tableQuery(
    baseId,
    shown,
    locale,
    {},
    { search: kind === "table", groups: kind === "tiles" ? "choices" : kind !== "calendar" },
  );
  const viewQuery = view?.config.query ?? "";
  // An address that holds the state (`stand=eigen`, or filters of its own) shows it, also emptied; one that names only
  // the view opens the view's query, and the page then writes that query into the address (ViewScreen). The state keeps
  // the open view's key, so the filters' address keeps naming the view.
  const explicit =
    params.get("stand") === "eigen" || [...params.keys()].some((name) => !PAGE_PARAMS.includes(name) && !name.startsWith("_"));
  const parsed = list.parse(explicit ? params : viewQuery).state;
  const state = { ...parsed, view: view?.id };
  return {
    base: base.data,
    frame: frameBase(base.data, basesMessages.resolve([locale]).t.tables),
    bases,
    engine: engine.data,
    table,
    views,
    display,
    titleField,
    view,
    kind,
    list,
    state,
    viewQuery,
    shown,
    writable,
  };
}

/** Person ids a page's rows name in the fields a view shows. */
const personIds = (table: Table, rows: Row[]) =>
  rows.flatMap((row) =>
    table.fields.flatMap((field) =>
      field.type === "person"
        ? (Array.isArray(row[field.name]) ? (row[field.name] as unknown[]) : [row[field.name]]).filter((id) => typeof id === "string")
        : [],
    ),
  ) as string[];

/** The cursor an address names (`nach`), as JSON text; anything else names none. The engine checks its order. */
const cursorParam = (text: string | null): PageCursor | undefined => {
  if (!text) return undefined;
  try {
    const value = JSON.parse(text) as Partial<PageCursor>;
    const scalar = (v: unknown) => v === null || ["string", "number", "boolean"].includes(typeof v);
    if (typeof value.id !== "number" || typeof value.field !== "string" || (value.direction !== "asc" && value.direction !== "desc"))
      return undefined;
    if (!scalar(value.sort) || (value.group !== undefined && !scalar(value.group))) return undefined;
    return {
      field: value.field,
      direction: value.direction,
      ...(typeof value.groupField === "string" ? { groupField: value.groupField, group: value.group ?? null } : {}),
      sort: value.sort ?? null,
      id: value.id,
    };
  } catch {
    return undefined;
  }
};

/** Whether a view's query narrows the records (anything beside its order). */
const filters = (query: string | undefined) => [...new URLSearchParams(query ?? "").keys()].some((name) => name !== "sort");

/**
 * The table's views as tabs, for every kind of view: a view without filters counts the whole table, the open one what it
 * shows; a table without saved views has one tab for all its records (`wholeTable`).
 */
export const viewTabs = (
  opened: Pick<OpenedView, "views" | "view">,
  wholeTable: string,
  counts: { total: number; open?: number },
): ViewSummary[] =>
  opened.views.length
    ? opened.views.map((view) => {
        const count = view.id === opened.view?.id ? counts.open : filters(view.config.query) ? undefined : counts.total;
        return { id: view.id, name: view.name, kind: view.kind, ...(count === undefined ? {} : { count }) };
      })
    : [{ id: "", name: wholeTable, kind: "table", count: counts.total }];

/**
 * A view of tiles or a calendar, from the records of its first page or its week. `liveCursor`: where the base's live
 * changes stand now (`gridsLive.cursor()`), taken by the page before it reads, so no change in between is lost.
 */
export async function viewScreen<E extends AuthContext>(c: Context<E>, opened: OpenedView, liveCursor?: string) {
  const locale = getLocale(c);
  const { t } = viewMessages.resolve([locale]);
  const params = new URL(c.req.url).searchParams;
  const listed = pageQueryOf(opened.shown, opened.state);
  // tiles show groups only as a board's columns, calendars none
  const query = { ...listed, group: undefined };
  const summaries = (counts: { total: number; open?: number }) => viewTabs(opened, t.wholeTable, counts);
  const context = (page: { titles: RecordsContext["titles"] }, named: Map<string, { name: string }>): RecordsContext => ({
    baseId: opened.base.id,
    table: opened.table,
    display: opened.display,
    locale,
    titles: page.titles,
    people: Object.fromEntries(named),
  });
  const common = {
    base: opened.frame,
    bases: opened.bases,
    table: opened.table,
    shown: opened.shown,
    display: opened.display,
    view: opened.view?.id ?? "",
    viewQuery: opened.viewQuery,
    query: opened.list.serialize(opened.state).toString(),
    writable: opened.writable,
    liveCursor,
  };

  // tiles grouped by a choice: a board, every column's first cards with every column's count and sums in one statement
  const columns = opened.table.fields.find((field) => field.name === listed.group && field.type === "select");
  if (opened.kind === "tiles" && columns) {
    const boardQuery = { ...listed, group: columns.name, perGroup: COLUMN_CARDS, limit: PAGE_MAX };
    const page = await tablePage(opened.engine, opened.table.name, boardQuery);
    const named = await people(personIds(opened.table, page.rows));
    const board = boardOf(page, context(page, named), boardQuery, {
      without: (field) => t.without({ field }),
      year: new Date().getFullYear(),
    });
    return () => (
      <Layout
        context={gridsPageContext(opened.base.id, tableIdentity(opened.base, opened.table.name))}
        c={c}
        fullWidth
        ui="v2"
        headTitle="page"
        title={opened.table.label}
      >
        <ViewScreen
          {...common}
          views={summaries({ total: page.total, open: page.matching })}
          kind="tiles"
          board={{ board, matching: page.matching, total: page.total }}
        />
      </Layout>
    );
  }

  if (opened.kind === "tiles") {
    // "Weitere zeigen" in a new tab: the page after the record the address names (`nach`)
    const after = cursorParam(params.get("nach"));
    const page = await tablePage(opened.engine, opened.table.name, { ...query, ...(after ? { after } : {}), limit: TILE_PAGE });
    const named = await people(personIds(opened.table, page.rows));
    const last = page.rows.at(-1);
    const tiles = {
      records: page.rows.map((row) => tileOf(row, context(page, named))),
      matching: page.matching,
      total: page.total,
      size: TILE_PAGE,
      ...(last && page.rows.length === TILE_PAGE ? { next: cursorOf(query, last) } : {}),
    };
    return () => (
      <Layout
        context={gridsPageContext(opened.base.id, tableIdentity(opened.base, opened.table.name))}
        c={c}
        fullWidth
        ui="v2"
        headTitle="page"
        title={opened.table.label}
      >
        <ViewScreen {...common} views={summaries({ total: page.total, open: page.matching })} kind="tiles" tiles={tiles} />
      </Layout>
    );
  }

  // a week: the entries whose begin lies in it, Monday to Sunday in the person's time zone, bounded before the limit;
  // a week with more than one request holds says how many and loads the rest in bounded steps (ViewScreen)
  const timeZone = getTimeZone(c);
  const now = new Date().toISOString();
  const asked = params.get("woche");
  const week = weekOf(asked && /^\d{4}-\d{2}-\d{2}$/.test(asked) ? asked : dayOf(now, timeZone));
  const start = opened.display.calendar.start!;
  const weekQuery = {
    ...query,
    window: weekWindow(opened.table, start, week, timeZone),
    sort: { field: start, direction: "asc" as const },
  };
  const page = await tablePage(opened.engine, opened.table.name, { ...weekQuery, limit: WEEK_ENTRIES });
  const named = await people(personIds(opened.table, page.rows));
  const entries = page.rows.flatMap((row) => entryOf(row, context(page, named)) ?? []);
  const last = page.rows.at(-1);
  const more = last && page.matching > page.rows.length ? { matching: page.matching, next: cursorOf(weekQuery, last) } : undefined;
  return () => (
    <Layout
      context={gridsPageContext(opened.base.id, tableIdentity(opened.base, opened.table.name))}
      c={c}
      fullWidth
      ui="v2"
      headTitle="page"
      title={opened.table.label}
    >
      <ViewScreen
        {...common}
        views={summaries({ total: page.total })}
        kind="calendar"
        calendar={{ week: week.start, now, timeZone, entries, ...(more ? { more } : {}) }}
      />
    </Layout>
  );
}
