import {
  beginNavigation,
  listenPopState,
  navigate,
  type PopStateNavigationEvent,
  refreshCurrentPath,
  replaceUrl,
  swapPage,
} from "@k2b/ssr/nav";
import { FilterBar, type FilterBarViews, ListOrder, useLocale, useToast } from "@k2b/ui/v2";
import type { SavedListView, ViewStore } from "@k2b/ui/v2/list-query";
import { createMemo, createSignal, onCleanup, onMount } from "solid-js";
import type { Row } from "../../../engine/base";
import type { Table } from "../../../engine/model";
import { cursorOf, PAGE_MAX, type PageCursor, type PageQuery } from "../../../engine/page";
import GridsV2Frame from "../_frame/GridsV2Frame";
import type { BaseLink } from "../bases/api";
import CalendarScreen from "../calendar/CalendarScreen";
import type { CalendarEntry } from "../calendar/calendar-model";
import type { Base } from "../model";
import { v2Paths } from "../paths";
import type { ViewTable } from "../record-values";
import { pageQueryOf, type TableListState, tableQuery } from "../table/query";
import type { BoardScreenProps } from "../tiles/BoardScreen.port";
import TilesScreen from "../tiles/TilesScreen";
import type { TileRecord } from "../tiles/tiles-model";
import { ViewsApiError, viewsApi } from "./api";
import {
  type Board,
  type BoardCard,
  type BoardColumn,
  boardOf,
  COLUMN_CARDS,
  cardOf,
  columnQuery,
  deepened,
  lengthsOf,
  moved,
  returned,
  sumText,
  withMore,
} from "./board";
import { viewMessages } from "./messages";
import ViewBar, { ColumnsMenu } from "./ViewBar";
import { viewAddress } from "./view-address";
import { kindMenu, unavailableKinds, type ViewKind, type ViewSummary } from "./view-kind";
import type { V2Display } from "./view-model";
import { entryOf, legendOf, movedValues, type RecordsContext, tileOf } from "./view-records";
import { weekOf, weekWindow } from "./week";

export type ViewScreenProps = {
  base: Base;
  /** The bases the person may open, for the switcher (`GridsV2Frame`). */
  bases: readonly BaseLink[];
  table: Table;
  /** The table as its list query reads it, the same on the server and here (`table/query.ts`). */
  shown: ViewTable;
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
  /** Tiles in columns of a choice (`group=<choice>`): the board's first cards of every column. */
  board?: { board: Board; matching: number; total: number };
  calendar?: {
    week: string;
    now: string;
    timeZone: string;
    entries: CalendarEntry[];
    /** More entries begin in the week than the first request holds: how many, and where the next ones begin. */
    more?: { matching: number; next: PageCursor };
  };
};

/** Entries one week shows at most, loaded in steps of one request: the bound of a week's picture. */
export const WEEK_MAX = 2000;
/** Entries one request of a week reads, as the server's first one. */
const WEEK_STEP = 500;
/** Tiles one view shows at most, loaded 48 at a time: the bound a live change reads again. */
export const TILES_MAX = 2000;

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
  // no search field here, so no `q` either: a search that is set must be in sight (`canonical`); tiles group only by a
  // choice, into a board's columns, a calendar not at all (as the server, `resolveView`)
  const list = createMemo(() =>
    tableQuery(props.base.id, props.shown, locale(), {}, { groups: props.kind === "tiles" ? "choices" : false, search: false }),
  );
  // the state names the open view from the first picture on, so every address the filters write keeps it
  const [state, setState] = createSignal<TableListState>({
    ...list().parse(props.query).state,
    ...(props.view ? { view: props.view } : {}),
  });
  const [tiles, setTiles] = createSignal(props.tiles?.records ?? []);
  const [matching, setMatching] = createSignal(props.tiles?.matching ?? props.board?.matching ?? 0);
  const [total, setTotal] = createSignal(props.tiles?.total ?? props.board?.total);
  // the board while the state groups the tiles by a choice; plain tiles once a state without one was read
  const [board, setBoard] = createSignal(props.board?.board);
  const [marked, setMarked] = createSignal<string>();
  const [columnsLoading, setColumnsLoading] = createSignal<ReadonlySet<string>>(new Set());
  /** Cards whose change runs: one change a card at a time, so an undo never meets another of the same card. */
  const [moving, setMoving] = createSignal<ReadonlySet<string>>(new Set());
  const [next, setNext] = createSignal(props.tiles?.next);
  // the filters' records could not be read: the tiles and their count belong to a state that no longer shows, so they
  // give way to the failure and its retry until a read of the state that shows succeeds
  const [failed, setFailed] = createSignal<string>();
  // a read of a whole state runs (not a next page): after a failure its placeholders stand in place of the failure
  const [reading, setReading] = createSignal(false);
  let committed = state();
  let active: Promise<void> | undefined;
  const [entries, setEntries] = createSignal(props.calendar?.entries ?? []);
  const tablePath = v2Paths.table(props.base.id, props.table.name);
  // the view's own state, which "Zurücksetzen" returns to: it names the view, so the address it writes keeps it
  const viewState = (): TableListState => ({ ...list().parse(props.viewQuery).state, ...(props.view ? { view: props.view } : {}) });
  const size = () => props.tiles?.size ?? 48;

  const savedKind = () => props.views.find((view) => view.id === props.view)?.kind ?? "table";
  /**
   * The address of a state of this view: it names the view and holds the whole state (`stand=eigen`), so a reload,
   * back and forward show the same, also with every filter removed; `art` stays while the view shows another kind.
   */
  const address = (next: TableListState, extra: Record<string, string> = {}, kind: ViewKind = props.kind) =>
    viewAddress(list(), next, { path: tablePath, view: props.view, savedKind: savedKind(), kind, extra });
  const viewHref = (id: string) => (id ? `${tablePath}?view=${id}` : tablePath);
  const kindHref = (kind: ViewKind) => address(state(), {}, kind);
  const unavailable = unavailableKinds(props.display.calendar.start !== null);
  /**
   * The views with the counts of the last read, as the server counts them (`viewTabs`): the open one by what it matches,
   * one without a filter and the whole table by all records.
   */
  const views = () =>
    props.views.map((view) => {
      const all = total();
      if (view.count === undefined || all === undefined) return view;
      return { ...view, count: view.id && view.id === props.view ? matching() : all };
    });

  const context = (people: RecordsContext["people"], titles: RecordsContext["titles"]): RecordsContext => ({
    baseId: props.base.id,
    table: props.table,
    display: props.display,
    locale: locale(),
    people,
    titles,
  });

  /**
   * Pages of a query from its start or after a cursor, until `wanted` records are read or none is left, in steps of
   * `step`: one request for a next page, a few for reading again what shows. Failures reach the caller.
   */
  const readPages = async (query: PageQuery, opts: { wanted: number; step: number; after?: PageCursor; signal?: AbortSignal }) => {
    const rows: Row[] = [];
    const people: RecordsContext["people"] = {};
    const titles: RecordsContext["titles"] = {};
    let after = opts.after;
    let matching = 0;
    let total = 0;
    let more = true;
    while (more && rows.length < opts.wanted) {
      const page = await viewsApi.page(
        props.base.id,
        props.table.name,
        { ...query, ...(after ? { after } : {}), limit: Math.min(opts.step, opts.wanted - rows.length) },
        t().loadFailed,
        opts.signal,
      );
      rows.push(...page.rows);
      Object.assign(people, page.people);
      for (const [field, named] of Object.entries(page.titles)) titles[field] = { ...titles[field], ...named };
      matching = page.matching;
      total = page.total;
      const last = page.rows.at(-1);
      after = last ? cursorOf(query, last) : undefined;
      more = last !== undefined && page.rows.length === Math.min(opts.step, opts.wanted - (rows.length - page.rows.length));
    }
    return { rows, matching, total, context: context(people, titles), next: more ? after : undefined };
  };

  // the tiles: a state's first page, the pages after it, and a live change reads again as many as show
  let loading: AbortController | undefined;
  /** The view's life: what still runs when it goes (a read, a column's next cards, a move) is stopped and answers nothing. */
  const life = new AbortController();
  onCleanup(() => {
    life.abort();
    loading?.abort();
  });
  const tilesQuery = (state: TableListState) => ({ ...pageQueryOf(props.shown, state), group: undefined });
  const readTiles = async (state: TableListState, opts: { wanted: number; after?: PageCursor; signal?: AbortSignal }) => {
    if (opts.wanted <= 0) return;
    loading?.abort();
    const controller = new AbortController();
    loading = controller;
    opts.signal?.addEventListener("abort", () => controller.abort());
    const read = await readPages(tilesQuery(state), { ...opts, step: Math.min(opts.wanted, 1000), signal: controller.signal });
    if (controller.signal.aborted) return;
    nextBoard();
    const records = read.rows.map((row) => tileOf(row, read.context));
    setTiles((current) =>
      opts.after ? [...current, ...records.filter((tile) => !current.some((shown) => shown.id === tile.id))] : records,
    );
    setMatching(read.matching);
    setTotal(read.total);
    setNext(read.next);
    setBoard(undefined);
    setFailed(undefined);
  };

  /** The board's query of a state: its columns' first cards, or none for a state that groups by no choice. */
  const boardQuery = (state: TableListState) => {
    const query = pageQueryOf(props.shown, state);
    const choice = props.table.fields.find((field) => field.name === query.group && field.type === "select");
    return props.kind === "tiles" && choice ? { ...query, group: choice.name, perGroup: COLUMN_CARDS, limit: PAGE_MAX } : undefined;
  };
  const without = (field: string) => t().without({ field });
  /**
   * Each board that shows is one generation: a read of the whole board or of the tiles starts the next. A column's next
   * cards and a move's answer belong to the generation they began in; one that comes back to a newer board does not
   * apply there (its cursor or its undo belong to the older one), and a column's read still running is stopped.
   */
  let generation = 0;
  const columnReads = new Set<AbortController>();
  const nextBoard = () => {
    generation++;
    for (const read of columnReads) read.abort();
    columnReads.clear();
    setColumnsLoading(new Set<string>());
  };
  /** Changes the board takes in place (next cards, a move, its answer or its undo): a read of it begun before one is older. */
  let changes = 0;
  /** What still changes the board in place (a column's next cards, a move): a read of the same board waits for it. */
  const running = new Set<Promise<void>>();
  const runs = () => {
    let end = () => {};
    const done = new Promise<void>((resolve) => {
      end = resolve;
    });
    running.add(done);
    return () => {
      running.delete(done);
      end();
    };
  };
  /**
   * A state's board in one request, as the server reads the first one: every column's first cards, counts and sums.
   * `keep`: the same state read again (a live change, a move the board could not undo): each column keeps as many cards
   * as it showed, so what someone loaded with "N weitere" stays. Nothing waits for it: when the board changed in place
   * while it read, or a change of it still runs (next cards, a move), the read is older than the board. It waits for what
   * runs and reads once more from the board as it is then; a second such read leaves the board as it is.
   */
  const readBoard = async (state: TableListState, signal?: AbortSignal, keep = false, tries = 2): Promise<void> => {
    const query = boardQuery(state);
    if (!query) return;
    loading?.abort();
    const controller = new AbortController();
    loading = controller;
    signal?.addEventListener("abort", () => controller.abort());
    const lengths = keep ? lengthsOf(board()) : undefined;
    const began = changes;
    // another state is another board: what still comes for the old one does not belong to it
    if (!keep) nextBoard();
    const page = await viewsApi.page(props.base.id, props.table.name, query, t().loadFailed, controller.signal);
    if (controller.signal.aborted) return;
    const year = new Date().getFullYear();
    let read = boardOf(page, context(page.people, page.titles), query, { without, year, ...(lengths ? { lengths } : {}) });
    // as deep as it showed: each column goes on from where this read left it, before the board that shows is replaced
    if (lengths)
      read = await deepened(read, query, lengths, async (next) => {
        const more = await viewsApi.page(props.base.id, props.table.name, next, t().loadFailed, controller.signal);
        const ctx = context(more.people, more.titles);
        return { cards: more.rows.map((row) => cardOf(row, ctx, query, year)), last: more.rows.at(-1) };
      });
    if (controller.signal.aborted) return;
    if (keep && (changes !== began || running.size > 0)) {
      if (tries <= 1) return;
      // the wait ends with the read too: a newer read, another state or the view gone
      await Promise.race([Promise.all(running), new Promise((stop) => controller.signal.addEventListener("abort", stop, { once: true }))]);
      return controller.signal.aborted ? undefined : readBoard(state, signal, true, tries - 1);
    }
    nextBoard();
    setBoard(read);
    setMatching(page.matching);
    setTotal(page.total);
    setFailed(undefined);
  };
  /** The board read again where it shows (`keep`); a failure is a toast, the board that shows stays. */
  const refreshBoard = () =>
    readBoard(state(), undefined, true).catch((error: unknown) => {
      if (error instanceof DOMException && error.name === "AbortError") return;
      toast(error instanceof Error ? error.message : t().loadFailed, { status: "bad" });
    });
  /** A column's next cards after those it shows ("N weitere"); a failure is a toast, the cards that show stay. */
  const moreIn = async (column: BoardColumn) => {
    const query = boardQuery(state());
    const key = column.key ?? "";
    const read = query && columnQuery(query, column);
    // while another state is read, a column's cursor still belongs to the one that shows
    if (!query || !read || reading() || columnsLoading().has(key)) return;
    const at = generation;
    const controller = new AbortController();
    const stop = () => controller.abort();
    life.signal.addEventListener("abort", stop, { once: true });
    columnReads.add(controller);
    setColumnsLoading((keys) => new Set([...keys, key]));
    const end = runs();
    try {
      const page = await viewsApi.page(props.base.id, props.table.name, read, t().loadFailed, controller.signal);
      if (controller.signal.aborted || at !== generation) return;
      const ctx = context(page.people, page.titles);
      const last = page.rows.at(-1);
      const next = last && page.rows.length === COLUMN_CARDS ? cursorOf(query, last) : undefined;
      const cards = page.rows.map((row) => cardOf(row, ctx, query, new Date().getFullYear()));
      changes++;
      setBoard(
        (shown) =>
          shown && { ...shown, columns: shown.columns.map((entry) => (entry.key === column.key ? withMore(entry, cards, next) : entry)) },
      );
    } catch (error) {
      if (controller.signal.aborted || at !== generation) return;
      toast(error instanceof Error ? error.message : t().loadFailed, { status: "bad" });
    } finally {
      columnReads.delete(controller);
      life.signal.removeEventListener("abort", stop);
      if (at === generation) setColumnsLoading((keys) => new Set([...keys].filter((entry) => entry !== key)));
      end();
    }
  };
  /**
   * A card moved to another column: the record changes through the same service as any edit, at the revision the board
   * read. It stands in its new column at once; a rule's refusal sends it back, marked, with the rule's words and the way
   * to the record, at the place it stood; a change by someone else meanwhile sends it back too, and the board is read
   * again. When the board shows another state since the change began, its answer belongs to an older board: the board
   * is read once more. A card moves once at a time: until its change answers it stays where it went and does not lift.
   * The change runs as long as the view: when it goes, the change is stopped and answers nothing.
   */
  let unmark: ReturnType<typeof setTimeout> | undefined;
  const moveCard = async (card: BoardCard, key: string | null) => {
    const shown = board();
    if (!shown || moving().has(card.id)) return;
    setMoving((ids) => new Set([...ids, card.id]));
    const end = runs();
    const direction = boardQuery(state())?.sort?.direction ?? "desc";
    const label = (at: string | null) => shown.columns.find((column) => column.key === at)?.label ?? "";
    const at = generation;
    clearTimeout(unmark);
    setMarked(undefined);
    changes++;
    setBoard((current) => current && moved(current, card, key, direction));
    try {
      const values = { [shown.field]: key };
      const record = await viewsApi.move(props.base.id, props.table.name, card.id, card.revision, values, t().moveFailed, life.signal);
      if (at !== generation) return void refreshBoard();
      const revision = Number(record.revision);
      changes++;
      setBoard(
        (current) =>
          current && {
            ...current,
            columns: current.columns.map((column) => ({
              ...column,
              cards: column.cards.map((entry) => (entry.id === card.id ? { ...entry, revision } : entry)),
            })),
          },
      );
    } catch (error) {
      // the view went: nothing is left to answer
      if (life.signal.aborted) return;
      const changed = error instanceof ViewsApiError && error.code === "RECORD_CHANGED";
      // every refused move goes back at once, also a newer revision's: a read again only adds what changed elsewhere
      if (at === generation) {
        changes++;
        setBoard((current) => current && returned(current, card, key, direction));
      }
      if (changed || at !== generation) void refreshBoard();
      if (changed) {
        toast(t().changedMeanwhile({ title: card.title }));
        return;
      }
      const reason = error instanceof Error ? error.message : t().moveFailed;
      toast(t().refused({ title: card.title, column: label(card.key), reason }), {
        status: "bad",
        action: { label: t().open, href: card.href },
      });
      setMarked(card.id);
      unmark = setTimeout(() => setMarked(undefined), 8000);
    } finally {
      setMoving((ids) => new Set([...ids].filter((id) => id !== card.id)));
      end();
    }
  };
  onCleanup(() => clearTimeout(unmark));
  /**
   * A load a person asked for, and a newer load replaces it. A failed next page is a toast: the tiles that show still
   * belong to the state. A failed first page is the failure in their place, with its retry.
   */
  const loadMore = async (after: PageCursor | undefined) => {
    if (!after || reading()) return;
    try {
      await readTiles(state(), { wanted: Math.min(size(), TILES_MAX - tiles().length), after });
    } catch (error) {
      if (!life.signal.aborted && !(error instanceof DOMException && error.name === "AbortError"))
        toast(error instanceof Error ? error.message : t().loadFailed, { status: "bad" });
    }
  };

  const change = (target: TableListState, traversal?: PopStateNavigationEvent) => {
    const intent = (traversal?.beginNavigation ?? beginNavigation)();
    const restore = traversal?.deferScrollRestore();
    const next = { ...target, ...(props.view ? { view: props.view } : {}) };
    setState(next);
    setReading(true);
    const pending = boardQuery(next) ? readBoard(next, intent.signal) : readTiles(next, { wanted: size(), signal: intent.signal });
    const read = loading;
    const cancel = () => {
      if (read !== loading || life.signal.aborted) return;
      setState(committed);
      setReading(false);
    };
    intent.signal.addEventListener("abort", cancel, { once: true });
    const settling = pending
      .then(() => {
        if (intent.signal.aborted || life.signal.aborted || read !== loading || read?.signal.aborted) return;
        committed = next;
        if (restore) restore();
        else replaceUrl(address(next));
      })
      .catch((error: unknown) => {
        if (intent.signal.aborted || life.signal.aborted || read !== loading) return;
        if (traversal) replaceUrl(address(committed));
        setFailed(error instanceof Error ? error.message : t().loadFailed);
      })
      .finally(() => {
        intent.signal.removeEventListener("abort", cancel);
        intent.finish();
        if (active === settling) {
          setReading(false);
          active = undefined;
        }
      });
    active = settling;
  };
  onMount(() => {
    // an address that named only the view now holds its state, so a filter changed later reloads as it was left
    const own = new URLSearchParams(location.search);
    if (props.view && own.get("stand") !== "eigen") {
      const held = list().serialize({ ...state(), view: props.view }, own);
      held.set("stand", "eigen");
      navigate(`${tablePath}?${held.toString()}`, { replace: true, scroll: "manual", viewTransition: false });
    }
    if (props.kind === "tiles") onCleanup(listenPopState((event) => change(list().parse(event.url.searchParams).state, event)));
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
  const saved: FilterBarViews = {
    stores: [store],
    ...(current ? { current: { key: current.id, label: current.name, query: props.viewQuery, scope: "app" as const } } : {}),
    onSaved: (view) => void swapPage(viewHref(view.key)),
    onRemoved: () => void swapPage(tablePath),
  };
  const newView = async () => {
    try {
      const made = await viewsApi.create(
        props.base.id,
        props.table.name,
        { name: t().newViewName({ n: props.views.length + 1 }), kind: props.kind, config: { query: list().serialize(state()).toString() } },
        t().saveFailed,
      );
      void swapPage(viewHref(made.id));
    } catch (error) {
      toast(error instanceof Error ? error.message : t().saveFailed, { status: "bad" });
    }
  };

  // the week: the entries after the last one shown ("Weitere laden"), one load at a time and within the week's bound;
  // a live change reads again as many as show, in steps of one request, and replaces them together
  const [weekMatching, setWeekMatching] = createSignal(props.calendar?.more?.matching ?? 0);
  const [weekNext, setWeekNext] = createSignal(props.calendar?.more?.next);
  let weekQueue: Promise<unknown> = Promise.resolve();
  const weekQuery = (): PageQuery | undefined => {
    const calendar = props.calendar;
    const start = props.display.calendar.start;
    if (!calendar || !start) return undefined;
    return {
      ...pageQueryOf(props.shown, state()),
      group: undefined,
      window: weekWindow(props.table, start, weekOf(calendar.week), calendar.timeZone),
      sort: { field: start, direction: "asc" },
    };
  };
  const readWeek = async (opts: { more: boolean; signal?: AbortSignal }) => {
    const query = weekQuery();
    if (!query) return;
    const shown = entries().length;
    const wanted = opts.more ? Math.min(WEEK_STEP, WEEK_MAX - shown) : Math.min(Math.max(shown, WEEK_STEP), WEEK_MAX);
    if (wanted <= 0 || (opts.more && !weekNext())) return;
    const read = await readPages(query, { wanted, step: WEEK_STEP, ...(opts.more ? { after: weekNext() } : {}), signal: opts.signal });
    if (opts.signal?.aborted) return;
    const found = read.rows.flatMap((row) => entryOf(row, read.context) ?? []);
    setEntries((items) => (opts.more ? [...items, ...found.filter((entry) => !items.some((item) => item.id === entry.id))] : found));
    setWeekMatching(read.matching);
    setTotal(read.total);
    setWeekNext(read.next);
  };
  /** One week load at a time: a second "Weitere laden" while one runs waits for it and then reads after it. */
  const loadWeek = (opts: { more: boolean; signal?: AbortSignal }): Promise<void> => {
    const run = weekQueue.then(() => readWeek(opts));
    weekQueue = run.catch(() => undefined);
    return run;
  };
  const loadMoreWeek = () =>
    loadWeek({ more: true }).catch((error: unknown) => toast(error instanceof Error ? error.message : t().loadFailed, { status: "bad" }));

  // a moved entry changes its record's begin and end; a refusal leaves it where it was, with the rule's words
  // with the revision the entry had when it was taken, so a change by someone else meanwhile is refused, not overwritten
  const move = async (id: string, next: { start: Date; end: Date }, revision: number | undefined) => {
    const calendar = props.calendar;
    if (revision === undefined || !calendar || !props.display.calendar.start) return;
    try {
      const values = movedValues(props.table, props.display, next, calendar.timeZone);
      const record = await viewsApi.move(props.base.id, props.table.name, id, revision, values, t().moveFailed);
      // the record as the base wrote it, read as any entry: begin, end and revision come from it
      const moved = entryOf(record, context({}, {}));
      setEntries((items) => items.map((item) => (item.id === id && moved ? { ...moved, title: item.title, meta: item.meta } : item)));
    } catch (error) {
      setEntries((items) => [...items]);
      toast(error instanceof Error ? error.message : t().moveFailed, { status: "bad" });
    }
  };

  const record = props.table.record ?? props.table.label;
  const viewBar = () => <ViewBar views={views()} view={props.view} record={record} paths={paths} />;
  // a calendar has no "+ Filter" in its head; filters that came with the address or the view show all the same, also
  // once the view's own were taken away, with the way back to them
  const filtered = Object.keys(state().filters).length > 0;
  const weekFilters = filtered || Object.keys(viewState().filters).length > 0;
  // the days order a calendar, so its bar offers no sort; the address keeps the one the table and the tiles show
  const unsorted = () => ({ ...list(), sort: { fixed: { ...state().sort, label: "" } } });
  const paths = {
    view: viewHref,
    kind: kindHref,
    settings: v2Paths.config(props.base.id, props.table.name, "darstellung"),
    newRecord: `${tablePath}/neu`,
    ...(props.writable ? { newView: () => void newView() } : {}),
  };
  // the board's data and deeds; TilesScreen draws it in its Canvas, once while there is a board
  const sums = () => context({}, {});
  const boardProps = (): BoardScreenProps | undefined => {
    const shown = board();
    if (!shown) return undefined;
    const field = props.table.fields.find((entry) => entry.name === shown.field);
    return {
      board: shown,
      label: props.table.label,
      field: field ? field.label || field.name : shown.field,
      sum: (column) => sumText(sums(), column.sum),
      direction: boardQuery(state())?.sort?.direction ?? "desc",
      marked: marked(),
      loading: reading() ? new Set(shown.columns.map((column) => column.key ?? "")) : columnsLoading(),
      moving: moving(),
      ...(props.writable
        ? {
            newIn: (column: BoardColumn) =>
              column.key === null ? paths.newRecord : `${paths.newRecord}?${new URLSearchParams({ [shown.field]: column.key })}`,
            onMove: (card: BoardCard, key: string | null) => void moveCard(card, key),
          }
        : {}),
      onMore: (column) => void moreIn(column),
    };
  };
  return (
    <GridsV2Frame
      base={props.base}
      bases={props.bases}
      current={props.table.name}
      primary={{ label: record, icon: "plus", href: paths.newRecord }}
      // the phone's head names the table; the kind switch it lets go waits in the phone bar's "…"
      menu={{
        label: t().tableMenu({ table: props.table.label }),
        items: kindMenu({
          kind: props.kind,
          unavailable,
          labels: { table: t().kindTable, tiles: t().kindTiles, calendar: t().kindCalendar },
          href: kindHref,
        }),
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
              // a failed read reaches the live client, which shows it and does not move on past these changes
              refresh: async (signal, reason) => {
                // A live read of the departing query must never supersede a filter the person just chose.
                while (active && !signal.aborted) await active;
                if (signal.aborted || life.signal.aborted) return;
                if (reason !== "records") await refreshCurrentPath();
                else if (props.kind === "tiles" && boardQuery(state())) await readBoard(state(), signal, true);
                else if (props.kind === "tiles")
                  await readTiles(state(), { wanted: Math.min(Math.max(tiles().length, size()), TILES_MAX), signal });
                else await loadWeek({ more: false, signal });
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
          // count, order and kind at the end of the filters' line, as the table view: a quiet head holds them beside
          // "+ Filter", and set filters take their row with them
          tools={{
            // the count of a state that could not be read is not known
            count: failed() === undefined ? { shown: matching(), total: total() ?? 0 } : undefined,
            kind: "tiles",
            href: kindHref,
            unavailable,
          }}
          columns={<ColumnsMenu query={list()} state={state()} onChange={change} />}
          order={<ListOrder history="manual" sort="icon" query={list()} state={state()} onChange={change} grouping={false} />}
          table={{ name: props.table.label, record, total: total() ?? 0 }}
          view={props.view || "alle"}
          newRecord={props.writable ? paths.newRecord : undefined}
          query={list()}
          state={state()}
          viewState={viewState()}
          onQueryChange={change}
          views={saved}
          tiles={tiles()}
          board={boardProps()}
          failed={(() => {
            const text = failed();
            return text === undefined ? undefined : { text, reading: reading(), onRetry: () => change(state()) };
          })()}
          shown={matching()}
          more={(() => {
            const after = next();
            return after && tiles().length < matching() && tiles().length < TILES_MAX
              ? address(state(), { nach: JSON.stringify(after) })
              : undefined;
          })()}
          onMore={() => void loadMore(next())}
          moreWaits={reading()}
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
          filtered={filtered}
          filters={
            weekFilters ? (
              <FilterBar
                history="manual"
                query={unsorted()}
                state={state()}
                base={viewState()}
                views={saved}
                onChange={(next) => void swapPage(address(next, { woche: props.calendar?.week ?? "" }))}
              />
            ) : undefined
          }
          legend={legendOf(props)}
          more={(() => {
            const left = weekMatching();
            if (left <= entries().length) return undefined;
            const shown = new Intl.NumberFormat(locale()).format(entries().length);
            const all = new Intl.NumberFormat(locale()).format(left);
            return {
              text: t().weekMore({ shown, all }),
              ...(weekNext() && entries().length < WEEK_MAX
                ? { load: { label: t().weekLoadMore, onClick: () => void loadMoreWeek() } }
                : {}),
            };
          })()}
          onMove={props.writable ? (id, next, revision) => void move(id, next, revision) : undefined}
        />
      )}
    </GridsV2Frame>
  );
}
