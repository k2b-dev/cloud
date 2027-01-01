import { createNavigation, replaceUrl } from "@k2b/ssr/nav";
import { mutation, query as queries } from "@k2b/stdlib/solid";
import {
  Bar,
  Button,
  Canvas,
  ColumnMenu,
  Dialog,
  Empty,
  Failed,
  FilterBar,
  Illustration,
  Input,
  ListOrder,
  Loading,
  Pane,
  Table,
  type TableLayoutValue,
  Tabs,
  tableFilters,
  tableOrder,
  useLocale,
  useToast,
} from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, on, onMount, Show, untrack } from "solid-js";
import { isServer } from "solid-js/web";
import type { Row } from "../../../engine/base";
import { cursorOf, PAGE_MAX, type PageCursor } from "../../../engine/page";
import type { V2RecordPage } from "../../../v2/records";
import GridsV2Frame from "../_frame/GridsV2Frame";
import type { BaseLink } from "../bases/api";
import type { Base } from "../model";
import { v2Paths } from "../paths";
import { labelOf, type ValueWords, type ViewTable, valueText } from "../record-values";
import { RecordsApiError, recordsApi } from "../records-api";
import { recordsMessages } from "../records-messages";
import KindSwitch from "../views/KindSwitch";
import { viewMessages } from "../views/messages";
import { viewAddress, viewParams } from "../views/view-address";
import { kindIcon, kindMenu, unavailableKinds, type ViewKind, type ViewSummary } from "../views/view-kind";
import { nameOf, pageQueryOf, type TableListState, tableQuery } from "./query";
import { createRecordColumns } from "./record-columns";
import type { CellWrite } from "./record-editor";

export type TableScreenProps = {
  base: Base;
  /** The bases the person may open, for the switcher (`GridsV2Frame`). */
  bases: readonly BaseLink[];
  table: ViewTable;
  /** The field the table's display names its records by (`V2Display.title`); null while nobody chose one. */
  titleField?: string | null;
  layout?: { key: string; initial?: TableLayoutValue };
  /** The list state the server parsed from the address. */
  state: TableListState;
  /** The first page the server rendered for it. */
  page: V2RecordPage;
  /** The day the page was read (`YYYY-MM-DD`): days of its year stand without their year. */
  today: string;
  /** The viewer's time zone, for moments. */
  timeZone: string;
  /** The live cursor taken before the server read; without one the page does not follow the base. */
  liveCursor?: string;
  /**
   * The saved view the page opened (slice 8): the table's views as tabs, the open one, and its own query, which
   * "Zurücksetzen" returns to. Without it the table has one tab for all its records.
   */
  views?: { tabs: ViewSummary[]; open: string; query: string; calendar: boolean };
};

/**
 * A page of records with where the next one begins (`next`, the keyset cursor after its last row) while records follow
 * it, as the page itself says (`more`). `index` is its place among the pages and `limit` how many records it asked
 * for (the default page without one), so reading the pages again asks as many. `shown` names the list state it
 * answers, so the table keeps its place under it.
 */
type LoadedPage = V2RecordPage & { next: PageCursor | null; shown: string; sort: TableListState["sort"]; index: number; limit?: number };
type PageStep = { after: PageCursor; index: number };
/**
 * How many rows the table had loaded, kept in the history entry with the place it names (`restoreKey`): a reload or
 * Back reads them again in one request after the server's first page, and the body comes back to its offset then.
 */
type Held = { key: string; rows: number };
const HELD = "gridsTable";
const heldOf = (): Held | undefined => {
  const held: unknown = (history.state as Record<string, unknown> | null)?.[HELD];
  return typeof held === "object" &&
    held !== null &&
    "key" in held &&
    "rows" in held &&
    typeof held.key === "string" &&
    Number.isSafeInteger(held.rows)
    ? { key: held.key, rows: held.rows as number }
    : undefined;
};

/** The URL names the view, filters and order. The first page comes from the server.
 * A single infinite query also supplies the pages following it and refreshes after edits. */
export default function TableScreen(props: TableScreenProps) {
  const locale = useLocale();
  const t = () => recordsMessages.resolve([locale()]).t;
  const k = () => viewMessages.resolve([locale()]).t;
  const toast = useToast();
  const listQuery = createMemo(() => tableQuery(props.base.id, props.table, locale(), props.page.titles));
  const [state, setState] = createSignal(props.state);
  const [selected, setSelected] = createSignal<readonly string[]>([]);
  const [writeDenied, setWriteDenied] = createSignal(false);
  // Never present an obsolete revision as current after losing access or saving without a fresh page.
  const [unavailable, setUnavailable] = createSignal<"denied" | "saved">();
  const canWrite = () => props.table.canWrite && !writeDenied() && !unavailable();
  const hideRecords = () => {
    setUnavailable("denied");
    setSelected([]);
  };
  const shownOf = (source: TableListState) => listQuery().serialize(source).toString();
  /** The place of the table's rows under a list state: its base, its table and the state, so no other list shares it. */
  const placeOf = (shown: string) => `grids-table:${props.base.id}:${props.table.id}:${shown}`;
  /** A page as loaded: the next page begins after its last row, while records follow it. */
  const loaded = (source: TableListState, page: V2RecordPage, index: number, limit?: number): LoadedPage => {
    const last = page.rows.at(-1);
    const next = last && page.more ? cursorOf(pageQueryOf(props.table, source), last) : null;
    return { ...page, next, shown: shownOf(source), sort: source.sort, index, ...(limit === undefined ? {} : { limit }) };
  };
  /** The rows a reload or Back reads again, while it does: the body waits with its offset until they stand. */
  const [wanted, setWanted] = createSignal<number>();
  const tablePath = v2Paths.table(props.base.id, props.table.id);
  // the kind the open saved view was made with; the table shows it as a table while the address says `art=tabelle`
  const savedKind = (): ViewKind => props.views?.tabs.find((view) => view.id === props.views?.open)?.kind ?? "table";
  /** Every link of the page keeps the open view, its own state (`stand=eigen`) and the kind it shows. */
  const href = (next: TableListState, kind: ViewKind = "table") =>
    viewAddress(listQuery(), next, { path: tablePath, view: props.views?.open, savedKind: savedKind(), kind });
  // "Zurücksetzen" returns to the open view's own query, and keeps naming the view
  const base = (): TableListState =>
    props.views?.open
      ? { ...listQuery().parse(props.views.query).state, view: props.views.open }
      : listQuery().parse(new URLSearchParams()).state;

  // A new order or grouping keeps the same selection. A search or filter changes its scope.
  const scope = (source: TableListState) => {
    const params = listQuery().serialize(source);
    params.delete("sort");
    params.delete("group");
    return params.toString();
  };
  const navigation = createNavigation({
    source: state,
    setSource: (next) => {
      if (scope(next) !== scope(state())) setSelected([]);
      setState(next);
    },
    href,
    ready: (): boolean => !records.stale() && first().shown === shownOf(state()),
    error: (): Error | null => records.error(),
  });
  const records = queries.createInfinite<TableListState, LoadedPage, PageStep>({
    source: state,
    enabled: () => !navigation.failed(),
    // the next page after the last row of the one before (keyset): records written in between move nothing
    loadPage: async (source, { cursor, abortSignal, cause }): Promise<LoadedPage> => {
      const index = cursor?.index ?? 0;
      // a next page reads the default page, or at once the rows a reload or Back reads again; a page read again (a
      // refresh, a live change) asks as many as it did
      const limit =
        cause.type === "load-more"
          ? untrack(() => (wanted() === undefined ? undefined : Math.min(PAGE_MAX, wanted()! - rows().length)))
          : cause.type === "source"
            ? undefined
            : untrack(pages)[index]?.limit;
      const query = { ...pageQueryOf(props.table, source), ...(cursor ? { after: cursor.after } : {}), ...(limit ? { limit } : {}) };
      try {
        const page = await recordsApi.page(props.base.id, props.table.id, query, abortSignal);
        return loaded(source, page, index, limit);
      } catch (error) {
        if (!abortSignal.aborted && error instanceof RecordsApiError && [401, 403, 404].includes(error.status)) hideRecords();
        throw error;
      }
    },
    getNextCursor: (page) => (page.next ? { after: page.next, index: page.index + 1 } : null),
    initial: { source: props.state, pages: [loaded(props.state, props.page, 0)] },
    isSameSource: (left, right) => shownOf(left) === shownOf(right),
  });
  const pages = () => records.pages();
  const first = () => pages()[0] ?? loaded(props.state, props.page, 0);
  // A refresh publishes all its pages together. Never unhide the previous rows while later pages are still pending.
  createEffect(
    on(
      () => pages()[0],
      (page) => {
        if (page) setUnavailable(undefined);
      },
      { defer: true },
    ),
  );
  // a record that moved between two pages (its order changed) shows once, where it was first read
  const rows = createMemo(() => {
    if (unavailable()) return [];
    const seen = new Set<unknown>();
    return pages().flatMap((page) => page.rows.filter((row) => !seen.has(row.id) && seen.add(row.id)));
  });
  const restoreKey = () => placeOf(first().shown);
  /** After a reload or Back: the rows the history entry of `shown` held, when more than its first page. */
  const readBack = (shown: string) => {
    const held = heldOf();
    if (held && held.key === placeOf(shown) && held.rows > 0) setWanted(held.rows);
  };
  if (!isServer) readBack(first().shown);
  // once the list state's first page stands: the rows it held, after it, in requests of at most `PAGE_MAX` one after
  // the other (one for up to that many), until they stand or none follow; then the body comes back. A failed request
  // or one that brought nothing ends it: the table shows what it has and offers a retry on failure.
  createEffect(() => {
    const target = wanted();
    if (target === undefined || records.loading() || records.loadingMore() || first().shown !== shownOf(state())) return;
    untrack(() => {
      if (records.error() || rows().length >= target || !pages().at(-1)?.next) return setWanted(undefined);
      const before = rows().length;
      void records.loadMore().then(() => {
        if (untrack(rows).length === before) setWanted(undefined);
      });
    });
  });
  // the history entry keeps how many rows the list holds now, beside the place the body keeps under the same key
  createEffect(() => {
    const held: Held = { key: restoreKey(), rows: rows().length };
    if (isServer || wanted() !== undefined) return;
    untrack(() => {
      const now = heldOf();
      if (now?.key !== held.key || now.rows !== held.rows) history.replaceState({ ...(history.state ?? {}), [HELD]: held }, "");
    });
  });
  const words = createMemo<ValueWords>(() => ({
    locale: locale(),
    yes: t().yes,
    no: t().no,
    rows: t().rowCount,
    deletedPerson: t().deletedPerson,
    deletedGroup: t().deletedGroup,
    timeZone: props.timeZone,
    // every page names the records and people of its own rows
    titles: pages().reduce<Record<string, Record<string, string>>>((all, page) => {
      for (const [field, titles] of Object.entries(page.titles)) all[field] = { ...all[field], ...titles };
      return all;
    }, {}),
    people: Object.assign({}, ...pages().map((page) => page.people)),
  }));
  const number = (value: number) => value.toLocaleString(locale());
  const change = (next: TableListState) => navigation.navigate(next, { replace: true });
  const search = (text: string) => {
    const next = listQuery().set(state(), "q", text.trim());
    if (next) change(next);
  };
  const clearFilters = () => ({ ...state(), filters: {}, search: undefined });
  /** The records of this address could not be read: whether the table is empty is not known then. */
  const unread = () => navigation.failed()?.error ?? records.error();
  const retry = () => {
    const failure = navigation.failed();
    if (failure) failure.retry();
    else void records.refresh();
  };
  const failure = () => <Failed text={t().loadFailed} onRetry={retry} />;
  navigation.follow((url) => {
    if (url.pathname !== tablePath) return;
    const open = props.views?.open;
    const next = { ...listQuery().parse(url.searchParams).state, ...(open ? { view: open } : {}) };
    readBack(shownOf(next));
    return next;
  });
  onMount(() => {
    // an address that named only the view now holds its state (`stand=eigen`), so a filter removed later reloads so
    const open = props.views?.open;
    const own = new URLSearchParams(location.search);
    if (open && own.get("stand") !== "eigen") {
      const held = listQuery().serialize({ ...state(), view: open }, own);
      held.set("stand", "eigen");
      replaceUrl(`?${held.toString()}${location.hash}`);
    }
  });

  const recordHref = (id: number) => v2Paths.record(props.base.id, props.table.id, String(id));
  const order = tableOrder({
    query: listQuery(),
    state: () => ({ ...state(), sort: first().sort }),
    pending: () => {
      const shown = first().sort;
      const next = state().sort;
      if (records.refreshing() && (next.field !== shown.field || next.direction !== shown.direction)) return next;
    },
    href,
    onChange: change,
  });
  const filters = tableFilters({ query: listQuery(), state, onChange: change });
  const grouped = createMemo(() => (state().group === undefined ? undefined : nameOf(state().group!)));
  const reversals = createMemo(() => Object.assign({}, ...pages().map((page) => page.reversals)));
  const readOnly = (row: Row) =>
    !canWrite() ? t().needsWrite : row.state === "final" ? t().lockedWords : records.error() ? t().loadFailed : undefined;

  // Write denial leaves the records readable. A missing record can also mean the base is no longer visible.
  const lostAccess = (error: RecordsApiError) => {
    if (error.status === 403) {
      setWriteDenied(true);
      setSelected([]);
      return t().needsWrite;
    }
    if (error.status === 401 || error.status === 404) {
      hideRecords();
      void records.refresh();
      return t().loadFailed;
    }
  };

  // A PATCH contains just this field and the revision at editor open. Read the canonical
  // pages again to pick up server formulas, group sums and changes to order or membership.
  const save: CellWrite = async (row, field, value, signal) => {
    const id = String(row.id);
    if (!canWrite()) return { kind: "blocked", message: t().needsWrite };
    try {
      await recordsApi.update(props.base.id, props.table.id, id, Number(row.revision), { [field.name]: value }, undefined, signal);
    } catch (error) {
      if (signal.aborted) throw error;
      if (error instanceof RecordsApiError) {
        const denied = lostAccess(error);
        if (denied) return { kind: "blocked", message: denied };
        if (error.code === "RECORD_CHANGED" || error.code === "LOCKED" || error.code === "FINAL_RECORD") {
          await records.refresh();
          if (error.code !== "RECORD_CHANGED") return { kind: "blocked", message: t().lockedWords };
          // The editor describes a refreshed row. If the read failed it only has the old snapshot.
          const latest = rows().find((current) => String(current.id) === id);
          const current =
            error.current && latest?.revision === row.revision ? valueText(field, error.current[field.name], words()) || "–" : undefined;
          return { kind: "conflict", message: current ? t().cellConflict + " " + t().currentValue({ value: current }) : t().cellConflict };
        }
        if (error.code === "SCHEMA_CHANGED") return { kind: "blocked", message: t().schemaChanged };
        if (error.code === "BASE_RESTORING") return { kind: "retry", message: t().restoring };
        if (error.status === 400) {
          const label = { field: labelOf(field) };
          const check =
            error.code === "CHECK" && props.table.checks.find((c) => c.message === error.message || error.message.includes(c.name));
          const message =
            error.code === "REQUIRED"
              ? t().requiredMissing(label)
              : error.code === "UNIQUE"
                ? t().notUnique(label)
                : (check && check.message) || t().valueRefused(label);
          return { kind: "invalid", message };
        }
      }
      // A lost response cannot be replayed. Keep the draft and require a fresh read.
      void records.refresh();
      throw error;
    }
    if (signal.aborted) return;
    await records.refresh();
    if (records.error()) {
      if (!unavailable()) setUnavailable("saved");
      return;
    }
    if (!rows().some((current) => String(current.id) === id)) {
      setSelected((keys) => keys.filter((key) => key !== id));
      toast(t().savedOutside, { status: "ok" });
    }
  };
  const columns = createRecordColumns({
    table: props.table,
    titleField: props.titleField ?? null,
    sample: props.page.rows,
    layout: props.layout,
    today: props.today,
    get t() {
      return t();
    },
    get words() {
      return words();
    },
    get groups() {
      return first().groups;
    },
    get grouped() {
      return grouped();
    },
    get reversals() {
      return reversals();
    },
    order: order.by,
    save,
  });
  const remove = mutation.create<void, { row: Row; title: string }, { id: string; title: string }>({
    onBefore: async ({ row, title }, { cancel }) => {
      if (
        !(await Dialog.confirm({
          title: t().deleteQuestion({ name: title }),
          description: t().deleteDetail,
          confirm: t().deleteRecord,
          danger: true,
        }))
      )
        return cancel();
      return { id: String(row.id), title };
    },
    mutation: ({ row }) => recordsApi.remove(props.base.id, props.table.id, String(row.id), row.revision as number),
    onSuccess: (_done, context) => {
      setSelected((keys) => keys.filter((key) => key !== context?.id));
      toast(t().deleted({ name: context?.title ?? "" }), { status: "ok" });
      void records.refresh();
    },
    onError: (error) => {
      const denied = error instanceof RecordsApiError ? lostAccess(error) : undefined;
      const changed = error instanceof RecordsApiError && error.code === "RECORD_CHANGED";
      if (changed) void records.refresh();
      toast(denied ?? (changed ? t().changedBeforeDelete : t().deleteFailed), { status: "bad" });
    },
  });
  const deleteAction = (row: Row) =>
    readOnly(row)
      ? undefined
      : {
          icon: "trash",
          label: t().deleteRecord + ": " + columns.title(row),
          danger: true,
          disabled: remove.loading(),
          onClick: () => void remove.mutate({ row, title: columns.title(row) }),
        };
  const filtered = () => first().matching !== first().total;
  const count = () => (filtered() ? `${number(first().matching)} ${t().ofTotal({ total: number(first().total) })}` : first().total);
  const newRecord = () => v2Paths.record(props.base.id, props.table.id, "neu");
  const kinds = {
    kind: "table",
    unavailable: props.views ? unavailableKinds(props.views.calendar) : (["tiles", "calendar"] as const),
    href: (kind: ViewKind) => href(state(), kind),
  } as const;
  const kindLabels = () => ({ group: k().kindGroup, table: k().kindTable, tiles: k().kindTiles, calendar: k().kindCalendar });
  // the kind switch leaves the head on the phone: the other kinds wait in the phone bar's "…", as in tiles and calendar
  const menu = () => {
    const items = kindMenu({ ...kinds, labels: kindLabels() });
    return items.length > 0 ? { label: k().tableMenu({ table: props.table.name }), items } : undefined;
  };
  return (
    <Show
      when={!unavailable()}
      fallback={
        <Pane label={t().loadFailed}>
          <Show when={!records.loading() && !records.refreshing()} fallback={<Loading />}>
            <Failed text={unavailable() === "saved" ? t().savedReload : t().loadFailed} onRetry={retry} />
          </Show>
        </Pane>
      }
    >
      <GridsV2Frame
        base={props.base}
        bases={props.bases}
        current={props.table.id}
        live={
          // invalidate settles only with a new snapshot, so the live client acknowledges what the page shows
          props.liveCursor === undefined
            ? undefined
            : { cursor: props.liveCursor, records: props.table.id, refresh: () => records.invalidate() }
        }
        primary={canWrite() ? { label: props.table.recordName, icon: "plus", href: newRecord() } : undefined}
        menu={menu()}
      >
        <Pane
          label={props.table.name}
          scrollKey={`grids-table-${props.base.id}-${props.table.id}`}
          // the views and the filters are one head block of the pane: one line under it, none between them
          head={
            <Bar
              start={
                // the table's saved views (slice 8); without one, one tab for all its records
                <Tabs
                  label={t().views}
                  items={
                    props.views?.tabs.length
                      ? props.views.tabs.map((view) => ({
                          label: view.name,
                          icon: kindIcon[view.kind],
                          ...(view.id === props.views?.open ? { count: count() } : view.count === undefined ? {} : { count: view.count }),
                          href: view.id ? `${tablePath}?view=${view.id}` : tablePath,
                          current: view.id === props.views?.open,
                        }))
                      : [{ label: t().all, icon: "table", count: count(), href: tablePath, current: true }]
                  }
                />
              }
              end={
                <>
                  {/* a table is set up on a computer: on the phone its settings are not offered */}
                  <Button
                    variant="ghost"
                    icon="settings"
                    label={t().configureTable}
                    href={v2Paths.config(props.base.id, props.table.id)}
                    wideOnly
                  />
                  <Show when={canWrite()}>
                    <Button variant="primary" icon="plus" href={newRecord()} floats>
                      {props.table.recordName}
                    </Button>
                  </Show>
                </>
              }
            />
          }
          status={
            <FilterBar
              history="manual"
              query={listQuery()}
              state={state()}
              base={base()}
              onChange={change}
              search={
                props.table.search ? (
                  <Input
                    type="search"
                    name="q"
                    icon="search"
                    label={t().search}
                    placeholder={t().search}
                    value={state().search ?? ""}
                    send={{
                      action: tablePath,
                      params: viewParams(
                        listQuery(),
                        { ...state(), search: undefined },
                        { view: props.views?.open, savedKind: savedKind(), kind: "table" },
                      ),
                      onSearch: search,
                      clearOnEscape: true,
                    }}
                  />
                ) : undefined
              }
              end={
                <>
                  <ListOrder history="manual" query={listQuery()} state={state()} onChange={change} icons />
                  <ColumnMenu layout={columns.layout} />
                  {/* the kind of the view (mockup `.kindsw`), the same part as the tiles and calendar views */}
                  <Canvas label={k().kindGroup}>
                    <KindSwitch kind={kinds.kind} unavailable={kinds.unavailable} href={kinds.href} labels={kindLabels()} />
                  </Canvas>
                </>
              }
            />
          }
          above={<Show when={unread() && rows().length > 0}>{failure()}</Show>}
        >
          <Show when={unread() && rows().length === 0}>{failure()}</Show>
          <Show
            when={rows().length > 0}
            fallback={
              <Show when={!unread()}>
                <Show
                  when={filtered()}
                  fallback={
                    <Empty
                      fill
                      illustration={<Illustration name="welcome" />}
                      text={t().noRecords({ table: props.table.name })}
                      inlineAction={canWrite() ? { label: props.table.recordName, href: newRecord() } : undefined}
                    />
                  }
                >
                  <Empty
                    fill
                    illustration={<Illustration name="filter" />}
                    text={t().noneForFilters({ table: props.table.name })}
                    inlineAction={{
                      label: t().resetFilters,
                      href: href(clearFilters()),
                      onNavigate: () => {
                        change(clearFilters());
                      },
                    }}
                  />
                </Show>
              </Show>
            }
          >
            <Table<Row>
              label={props.table.name}
              columns={columns.layout}
              filters={filters}
              rows={rows()}
              rowKey={(row) => String(row.id)}
              virtual={{ restoreKey: restoreKey() }}
              paging={records}
              open={(row) => ({ href: recordHref(Number(row.id)) })}
              readOnlyReason={readOnly}
              phone={columns.phone}
              group={grouped() ? columns.group : undefined}
              select={
                canWrite()
                  ? {
                      selected: selected(),
                      onChange: setSelected,
                      all: t().selectAll,
                      row: (row) => t().selectRow({ name: columns.title(row) }),
                    }
                  : undefined
              }
              rowAction={[
                (row) => ({
                  icon: "arrow-right",
                  label: t().open + ": " + columns.title(row),
                  href: recordHref(Number(row.id)),
                }),
                ...(canWrite() ? [deleteAction] : []),
              ]}
            />
          </Show>
        </Pane>
      </GridsV2Frame>
    </Show>
  );
}
