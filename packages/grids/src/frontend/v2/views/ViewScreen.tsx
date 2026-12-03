import { type FilterBarViews, ListOrder, useLocale, useToast } from "@k2b/ui/v2";
import type { SavedListView, ViewStore } from "@k2b/ui/v2/list-query";
import { createMemo, createSignal, onCleanup, onMount } from "solid-js";
import type { Table } from "../../../engine/model";
import { cursorOf, type PageCursor } from "../../../engine/page";
import GridsV2Frame from "../_frame/GridsV2Frame";
import CalendarScreen from "../calendar/CalendarScreen";
import type { CalendarEntry } from "../calendar/calendar-model";
import type { Base } from "../model";
import { v2Paths } from "../paths";
import TilesScreen from "../tiles/TilesScreen";
import type { TileRecord } from "../tiles/tiles-model";
import { viewsApi } from "./api";
import { viewMessages } from "./messages";
import { pageQueryOf, type TableListState, tableListQuery } from "./table-query";
import ViewBar from "./ViewBar";
import { kindIcon, type ViewKind, type ViewSummary } from "./view-kind";
import type { V2Display } from "./view-model";
import { entryOf, legendOf, movedValues, type RecordsContext, tileOf } from "./view-records";
import { weekOf, weekWindow } from "./week";

export type ViewScreenProps = {
  base: Base;
  table: Table;
  display: V2Display;
  views: ViewSummary[];
  /** The open view's id; empty for the whole table, which has no saved view yet. */
  view: string;
  /** The open view's saved query text, which "Zurücksetzen" returns to. */
  viewQuery: string;
  /** The query text of the address. */
  query: string;
  kind: "tiles" | "calendar";
  /** May change views and records (Write). */
  writable: boolean;
  liveCursor?: string;
  tiles?: { records: TileRecord[]; matching: number; total: number; size: number; next?: PageCursor };
  calendar?: {
    week: string;
    now: string;
    timeZone: string;
    entries: CalendarEntry[];
    /** More entries begin in the week than the first request holds: how many, and where the next ones begin. */
    more?: { matching: number; next: PageCursor };
  };
};

const ART: Record<ViewKind, string> = { table: "tabelle", tiles: "kacheln", calendar: "kalender" };
/** Entries one week shows at most, loaded in steps of one request: the bound of a week's picture. */
export const WEEK_MAX = 2000;
/** Entries one request of a week reads, as the server's first one. */
const WEEK_STEP = 500;

/**
 * A table's view as tiles or as a calendar, on the base's frame with the views' head (slice 8). The server renders the
 * first picture from the table's records; here the filters, the order and "Weitere zeigen" load the next pages, a live
 * change of the base reloads what shows, and a moved calendar entry changes its record (Write), where the table's
 * rules may refuse it.
 */
export default function ViewScreen(props: ViewScreenProps) {
  const locale = useLocale();
  const t = () => viewMessages.resolve([locale()]).t;
  const toast = useToast();
  const list = createMemo(() => tableListQuery(props.table, locale(), { groups: false }));
  // the state names the open view from the first picture on, so every address the filters write keeps it
  const [state, setState] = createSignal<TableListState>({
    ...list().parse(props.query).state,
    ...(props.view ? { view: props.view } : {}),
  });
  const [tiles, setTiles] = createSignal(props.tiles?.records ?? []);
  const [matching, setMatching] = createSignal(props.tiles?.matching ?? 0);
  const [next, setNext] = createSignal(props.tiles?.next);
  const [entries, setEntries] = createSignal(props.calendar?.entries ?? []);
  const tablePath = v2Paths.table(props.base.id, props.table.name);
  const viewState = () => list().parse(props.viewQuery).state;
  const size = () => props.tiles?.size ?? 48;

  const savedKind = () => props.views.find((view) => view.id === props.view)?.kind ?? "table";
  /**
   * The address of a state of this view: it names the view and holds the whole state (`stand=eigen`), so a reload,
   * back and forward show the same, also with every filter removed; `art` stays while the view shows another kind.
   */
  const address = (next: TableListState, extra: Record<string, string> = {}, kind: ViewKind = props.kind) => {
    const params = list().serialize({ ...next, ...(props.view ? { view: props.view } : {}) });
    if (props.view) params.set("stand", "eigen");
    if (kind !== savedKind()) params.set("art", ART[kind]);
    for (const [name, value] of Object.entries(extra)) params.set(name, value);
    const text = params.toString();
    return text ? `${tablePath}?${text}` : tablePath;
  };
  const viewHref = (id: string) => (id ? `${tablePath}?view=${id}` : tablePath);
  const kindHref = (kind: ViewKind) => address(state(), {}, kind);

  const context = (people: RecordsContext["people"], titles: RecordsContext["titles"]): RecordsContext => ({
    baseId: props.base.id,
    table: props.table,
    display: props.display,
    locale: locale(),
    people,
    titles,
  });

  // the tiles: a state's first page, then the pages after it
  let loading: AbortController | undefined;
  const load = async (state: TableListState, opts: { limit?: number; after?: PageCursor } = {}) => {
    loading?.abort();
    const controller = new AbortController();
    loading = controller;
    const query = pageQueryOf(props.table, state);
    try {
      const page = await viewsApi.page(
        props.base.id,
        props.table.name,
        { ...query, ...(opts.after ? { after: opts.after } : {}), limit: opts.limit ?? size() },
        t().loadFailed,
        controller.signal,
      );
      const records = page.rows.map((row) => tileOf(row, context(page.people, page.titles)));
      setTiles((current) => (opts.after ? [...current, ...records] : records));
      setMatching(page.matching);
      const last = page.rows.at(-1);
      setNext(last ? cursorOf(query, last) : undefined);
    } catch (error) {
      if (!controller.signal.aborted) toast(error instanceof Error ? error.message : t().loadFailed, { status: "bad" });
    }
  };
  const change = (next: TableListState) => {
    setState({ ...next, ...(props.view ? { view: props.view } : {}) });
    void load(next);
  };
  const order = (next: TableListState) => {
    history.pushState(null, "", address(next));
    change(next);
  };
  onMount(() => {
    // an address that named only the view now holds its state, so a filter changed later reloads as it was left
    const own = new URLSearchParams(location.search);
    if (props.view && own.get("stand") !== "eigen") {
      const held = list().serialize({ ...state(), view: props.view }, own);
      held.set("stand", "eigen");
      history.replaceState(history.state, "", `${tablePath}?${held.toString()}`);
    }
    const back = () => change({ ...list().parse(new URLSearchParams(location.search)).state, ...(props.view ? { view: props.view } : {}) });
    window.addEventListener("popstate", back);
    onCleanup(() => window.removeEventListener("popstate", back));
  });

  // views are saved for everyone with Read; Write may save, rename and remove them
  const store: ViewStore = {
    scope: "app",
    writable: props.writable,
    list: async () => props.views.map((view) => ({ key: view.id, label: view.name, query: view.id === props.view ? props.viewQuery : "" })),
    save: async (view): Promise<SavedListView> => {
      const saved = view.key
        ? await viewsApi.update(
            props.base.id,
            props.table.name,
            view.key,
            { name: view.label, config: { query: view.query } },
            t().saveFailed,
          )
        : await viewsApi.create(
            props.base.id,
            props.table.name,
            { name: view.label, kind: props.kind, config: { query: view.query } },
            t().saveFailed,
          );
      return { key: saved.id, label: saved.name, query: saved.config.query ?? "" };
    },
    remove: (key) => viewsApi.remove(props.base.id, props.table.name, key, t().saveFailed),
  };
  const current = props.views.find((view) => view.id === props.view);
  const views: FilterBarViews = {
    stores: [store],
    ...(current ? { current: { key: current.id, label: current.name, query: props.viewQuery, scope: "app" as const } } : {}),
    onSaved: (view) => location.assign(viewHref(view.key)),
    onRemoved: () => location.assign(tablePath),
  };
  const newView = async () => {
    try {
      const made = await viewsApi.create(
        props.base.id,
        props.table.name,
        { name: t().newViewName({ n: props.views.length + 1 }), kind: props.kind, config: { query: list().serialize(state()).toString() } },
        t().saveFailed,
      );
      location.assign(viewHref(made.id));
    } catch (error) {
      toast(error instanceof Error ? error.message : t().saveFailed, { status: "bad" });
    }
  };

  // the week: its first request again (a live change), or the entries after the last one shown ("Weitere laden")
  const [weekMatching, setWeekMatching] = createSignal(props.calendar?.more?.matching ?? 0);
  const [weekNext, setWeekNext] = createSignal(props.calendar?.more?.next);
  const loadWeek = async (opts: { after?: PageCursor; signal?: AbortSignal }) => {
    const calendar = props.calendar;
    const start = props.display.calendar.start;
    if (!calendar || !start) return;
    const query = {
      ...pageQueryOf(props.table, state()),
      group: undefined,
      window: weekWindow(props.table, start, weekOf(calendar.week), calendar.timeZone),
      sort: { field: start, direction: "asc" as const },
    };
    try {
      const page = await viewsApi.page(
        props.base.id,
        props.table.name,
        { ...query, ...(opts.after ? { after: opts.after } : {}), limit: WEEK_STEP },
        t().loadFailed,
        opts.signal,
      );
      const read = page.rows.flatMap((row) => entryOf(row, context(page.people, page.titles)) ?? []);
      setEntries((items) => (opts.after ? [...items, ...read] : read));
      setWeekMatching(page.matching);
      const last = page.rows.at(-1);
      setWeekNext(last && page.matching > page.rows.length ? cursorOf(query, last) : undefined);
    } catch (error) {
      if (!opts.signal?.aborted) toast(error instanceof Error ? error.message : t().loadFailed, { status: "bad" });
    }
  };

  // a moved entry changes its record's begin and end; a refusal leaves it where it was, with the rule's words
  const move = async (id: string, next: { start: Date; end: Date }) => {
    const entry = entries().find((item) => item.id === id);
    const calendar = props.calendar;
    if (!entry || entry.revision === undefined || !calendar || !props.display.calendar.start) return;
    try {
      const values = movedValues(props.table, props.display, next, calendar.timeZone);
      const record = await viewsApi.move(props.base.id, props.table.name, id, entry.revision, values, t().moveFailed);
      // the record as the base wrote it, read as any entry: begin, end and revision come from it
      const moved = entryOf(record, context({}, {}));
      setEntries((items) => items.map((item) => (item.id === id && moved ? { ...moved, title: item.title, meta: item.meta } : item)));
    } catch (error) {
      setEntries((items) => [...items]);
      toast(error instanceof Error ? error.message : t().moveFailed, { status: "bad" });
    }
  };

  const record = props.table.record ?? props.table.label;
  const viewBar = () => (
    <ViewBar
      views={props.views}
      view={props.view}
      record={record}
      paths={paths}
      {...(props.kind === "tiles"
        ? {
            count: { shown: matching(), total: props.tiles?.total ?? 0 },
            order: <ListOrder query={list()} state={state()} onChange={order} />,
            kind: "tiles" as const,
          }
        : {})}
    />
  );
  const paths = {
    view: viewHref,
    kind: kindHref,
    settings: v2Paths.config(props.base.id, props.table.name, "darstellung"),
    newRecord: `${tablePath}/neu`,
    ...(props.writable ? { newView: () => void newView() } : {}),
  };
  return (
    <GridsV2Frame
      base={props.base}
      current={props.table.name}
      primary={{ label: record, icon: "plus", href: paths.newRecord }}
      // the phone's head names the table; the kind switch it lets go waits in the phone bar's "…" (the settings stay in the head)
      menu={{
        label: t().tableMenu({ table: props.table.label }),
        items: [
          ...(["table", "tiles", "calendar"] as const)
            // the other kinds this table can show
            .filter((kind) => kind !== props.kind && (kind !== "calendar" || props.display.calendar.start))
            .map((kind) => ({
              label: { table: t().kindTable, tiles: t().kindTiles, calendar: t().kindCalendar }[kind],
              icon: kindIcon[kind],
              href: kindHref(kind),
            })),
        ],
      }}
      live={
        props.liveCursor === undefined
          ? undefined
          : {
              cursor: props.liveCursor,
              schemaChanges: true,
              records: props.table.name,
              // a record of the table changed: what shows now, again (the tiles loaded so far, the week); the fields or
              // the base changed: the page again, so the schema it reads is the one the person may see now
              refresh: async (signal, reason) => {
                if (reason !== "records") location.reload();
                else if (props.kind === "tiles") await load(state(), { limit: Math.min(Math.max(tiles().length, size()), 1000) });
                else await loadWeek({ signal });
              },
            }
      }
      // the calendar's head stands across the main column; the tiles' head joins their filters in the pane, one block
      // with one line under it (look rule 30), as the mockup's head
      head={props.kind === "calendar" ? viewBar() : undefined}
    >
      {props.kind === "tiles" ? (
        <TilesScreen
          head={viewBar()}
          table={{ name: props.table.label, record, total: props.tiles?.total ?? 0 }}
          view={props.view || "alle"}
          newRecord={paths.newRecord}
          query={list()}
          state={state()}
          viewState={viewState()}
          onQueryChange={change}
          views={views}
          tiles={tiles()}
          shown={matching()}
          more={(() => {
            const after = next();
            return after && tiles().length < matching() ? address(state(), { nach: JSON.stringify(after) }) : undefined;
          })()}
          onMore={() => void load(state(), { after: next() })}
        />
      ) : (
        <CalendarScreen
          table={{ name: props.table.label }}
          view={props.view || "alle"}
          week={props.calendar?.week ?? ""}
          timeZone={props.calendar?.timeZone ?? "UTC"}
          now={props.calendar?.now ?? ""}
          paths={{ kind: kindHref, week: (day) => address(state(), { woche: day }) }}
          entries={entries()}
          legend={legendOf(props)}
          more={(() => {
            const left = weekMatching();
            if (left <= entries().length) return undefined;
            const shown = new Intl.NumberFormat(locale()).format(entries().length);
            const all = new Intl.NumberFormat(locale()).format(left);
            return {
              text: t().weekMore({ shown, all }),
              ...(weekNext() && entries().length < WEEK_MAX
                ? { load: { label: t().weekLoadMore, onClick: () => void loadWeek({ after: weekNext() }) } }
                : {}),
            };
          })()}
          onMove={props.writable ? (id, next) => void move(id, next) : undefined}
        />
      )}
    </GridsV2Frame>
  );
}
