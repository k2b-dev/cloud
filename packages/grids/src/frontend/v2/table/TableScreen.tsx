import { mutation, query as queries } from "@k2b/stdlib/solid";
import { Bar, Button, Canvas, Dialog, FilterBar, ListOrder, Menu, Notice, Pane, Tabs, useLocale, useToast } from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, onCleanup, onMount, Show, untrack } from "solid-js";
import { isServer } from "solid-js/web";
import type { Row } from "../../../engine/base";
import { cursorOf, PAGE_MAX, type PageCursor } from "../../../engine/page";
import type { V2RecordPage } from "../../../v2/records";
import GridsV2Frame from "../_frame/GridsV2Frame";
import type { Base } from "../model";
import { v2Paths } from "../paths";
import type { ValueWords, ViewTable } from "../record-values";
import { RecordsApiError, recordsApi } from "../records-api";
import { recordsMessages } from "../records-messages";
import KindSwitch from "../views/KindSwitch";
import { viewMessages } from "../views/messages";
import { viewAddress } from "../views/view-address";
import { kindIcon, kindMenu, unavailableKinds, type ViewKind, type ViewSummary } from "../views/view-kind";
import { nameOf, pageQueryOf, type TableListState, tableQuery } from "./query";
import RecordsTable from "./RecordsTable.port";

export type TableScreenProps = {
  base: Base;
  table: ViewTable;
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
type LoadedPage = V2RecordPage & { next: PageCursor | null; shown: string; index: number; limit?: number };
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

/**
 * A table's view as a table, ported from cloud-dev/grids-v2-neu v19 (part 1): the view as a tab with its count, the
 * table's settings and "+ <Datensatz>" in the head; the filters, the count and the order under it; then the records
 * in their groups with the groups' sums, a box to select each, the deeds of a row under the pointer, and "N weitere"
 * for the next page. The address holds the filters, the order and the grouping; the server renders the first page,
 * later pages and other filters come from the records API (one infinite query), and saved or deleted records of the
 * table read it again while the page follows the base.
 */
export default function TableScreen(props: TableScreenProps) {
  const locale = useLocale();
  const t = () => recordsMessages.resolve([locale()]).t;
  const k = () => viewMessages.resolve([locale()]).t;
  const toast = useToast();
  const listQuery = createMemo(() => tableQuery(props.base.id, props.table, locale(), props.page.titles, { search: false }));
  const [state, setState] = createSignal(props.state);
  const [selected, setSelected] = createSignal<ReadonlySet<number>>(new Set());
  const shownOf = (source: TableListState) => listQuery().serialize(source).toString();
  /** The place of the table's rows under a list state: its base, its table and the state, so no other list shares it. */
  const placeOf = (shown: string) => `grids-table:${props.base.id}:${props.table.id}:${shown}`;
  /** A page as loaded: the next page begins after its last row, while records follow it. */
  const loaded = (source: TableListState, page: V2RecordPage, index: number, limit?: number): LoadedPage => {
    const last = page.rows.at(-1);
    const next = last && page.more ? cursorOf(pageQueryOf(props.table, source), last) : null;
    return { ...page, next, shown: shownOf(source), index, ...(limit === undefined ? {} : { limit }) };
  };
  /** The rows a reload or Back reads again, while it does: the body waits with its offset until they stand. */
  const [wanted, setWanted] = createSignal<number>();
  const records = queries.createInfinite<TableListState, LoadedPage, PageStep>({
    source: state,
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
      return loaded(source, await recordsApi.page(props.base.id, props.table.id, query, abortSignal), index, limit);
    },
    getNextCursor: (page) => (page.next ? { after: page.next, index: page.index + 1 } : null),
    initial: { source: props.state, pages: [loaded(props.state, props.page, 0)] },
    isSameSource: (left, right) => shownOf(left) === shownOf(right),
  });
  const pages = () => records.pages();
  const first = () => pages()[0] ?? loaded(props.state, props.page, 0);
  // a record that moved between two pages (its order changed) shows once, where it was first read
  const rows = createMemo(() => {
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
  // or one that brought nothing ends it: the table shows what it has, with its "N weitere".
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
  const words = (): ValueWords => ({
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
  });
  const number = (value: number) => value.toLocaleString(locale());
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

  // the filters, the order and the grouping live in the address (FilterBar and ListOrder write it): a change loads the
  // first page for it
  const change = (next: TableListState) => apply(next);
  const apply = (next: TableListState) => {
    setSelected(new Set<number>());
    setState(next);
  };
  onMount(() => {
    // an address that named only the view now holds its state (`stand=eigen`), so a filter removed later reloads so
    const open = props.views?.open;
    const own = new URLSearchParams(location.search);
    if (open && own.get("stand") !== "eigen") {
      const held = listQuery().serialize({ ...state(), view: open }, own);
      held.set("stand", "eigen");
      history.replaceState(history.state, "", `${tablePath}?${held.toString()}`);
    }
    const back = () => {
      const next = { ...listQuery().parse(new URLSearchParams(location.search)).state, ...(open ? { view: open } : {}) };
      readBack(shownOf(next));
      apply(next);
    };
    window.addEventListener("popstate", back);
    onCleanup(() => window.removeEventListener("popstate", back));
  });

  // what still matches after the loaded rows, by the latest page, while records follow it
  const more = () => {
    const last = pages().at(-1);
    return last?.next ? Math.max(1, last.matching - rows().length) : 0;
  };
  const select = (id: number, on: boolean) =>
    setSelected((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const remove = mutation.create<void, { row: Row; title: string }, { title: string }>({
    onBefore: async ({ title }, { cancel }) => {
      if (!(await Dialog.confirm({ title: t().deleteQuestion({ name: title }), description: t().deleteDetail, confirm: t().deleteRecord })))
        return cancel();
      return { title };
    },
    mutation: ({ row }) => recordsApi.remove(props.base.id, props.table.id, String(row.id), row.revision as number),
    onSuccess: (_done, context) => {
      toast(t().deleted({ name: context?.title ?? "" }), { status: "ok" });
      void records.refresh();
    },
    onError: (error) =>
      toast(error instanceof RecordsApiError && error.code === "RECORD_CHANGED" ? t().changedBeforeDelete : t().deleteFailed, {
        status: "bad",
      }),
  });
  const filtered = () => first().matching !== first().total;
  const unavailable = (): ViewKind[] => (props.views ? unavailableKinds(props.views.calendar) : ["tiles", "calendar"]);
  const kinds = () => ({ group: k().kindGroup, table: k().kindTable, tiles: k().kindTiles, calendar: k().kindCalendar });
  const newRecord = () => v2Paths.record(props.base.id, props.table.id, "neu");
  return (
    <GridsV2Frame
      base={props.base}
      current={props.table.id}
      menu={
        props.views
          ? {
              label: k().tableMenu({ table: props.table.name }),
              items: kindMenu("table", unavailable(), kinds(), (kind) => href(state(), kind)),
            }
          : undefined
      }
      live={
        // invalidate settles only with a new snapshot, so the live client acknowledges what the page shows
        props.liveCursor === undefined
          ? undefined
          : { cursor: props.liveCursor, records: props.table.id, refresh: () => records.invalidate() }
      }
      primary={props.table.canWrite ? { label: props.table.recordName, icon: "plus", href: newRecord() } : undefined}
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
                        ...(view.id === props.views?.open
                          ? { count: first().matching }
                          : view.count === undefined
                            ? {}
                            : { count: view.count }),
                        href: view.id ? `${tablePath}?view=${view.id}` : tablePath,
                        current: view.id === props.views?.open,
                      }))
                    : [{ label: t().all, icon: "table", count: first().total, href: tablePath, current: true }]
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
                <Show when={props.table.canWrite}>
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
            query={listQuery()}
            state={state()}
            base={base()}
            onChange={change}
            // the count stands in the line's end in the mockup's words ("<b>214</b> Rechnungen"), so no `results` beside it
            end={
              <>
                <Canvas label={t().countOf({ formatted: number(first().matching), table: props.table.name })}>
                  <span class="gv-tool">
                    <span class="gv-count">
                      <Show
                        when={filtered()}
                        fallback={
                          <>
                            <b>{number(first().total)}</b> {props.table.name}
                          </>
                        }
                      >
                        <b>{number(first().matching)}</b> {t().ofTotal({ total: number(first().total) })}
                      </Show>
                    </span>
                    <span class="gv-tsep" aria-hidden="true" />
                    <ListOrder query={listQuery()} state={state()} onChange={change} icons />
                  </span>
                </Canvas>
                {/* the kind of the view (mockup `.kindsw`), the same part as the tiles and calendar views */}
                <Canvas label={k().kindGroup}>
                  <KindSwitch
                    kind="table"
                    // tiles always, a calendar once the table chose a begin (Darstellung)
                    unavailable={unavailable()}
                    href={(kind) => href(state(), kind)}
                    labels={kinds()}
                  />
                </Canvas>
              </>
            }
          />
        }
      >
        <Show when={records.error()}>
          {(error) => (
            <Notice tone="bad" title={error().message || t().loadFailed}>
              <Button onClick={() => void records.refresh()}>{t().retry}</Button>
            </Notice>
          )}
        </Show>
        <Show
          when={rows().length > 0}
          fallback={
            <Canvas label={filtered() ? t().noneForFilters({ table: props.table.name }) : t().noRecords({ table: props.table.name })}>
              <div class="gv-empty">
                <span class="gv-mark gv-m40">
                  <i class={`ti ti-${filtered() ? "filter-off" : "table"}`} aria-hidden="true" />
                </span>
                <Show
                  when={filtered()}
                  fallback={
                    <>
                      <h2>{t().noRecords({ table: props.table.name })}</h2>
                      <Show when={props.table.canWrite}>
                        <span class="gv-ea">
                          <Button variant="primary" icon="plus" href={newRecord()}>
                            {props.table.recordName}
                          </Button>
                        </span>
                      </Show>
                    </>
                  }
                >
                  <h2>{t().noneForFilters({ table: props.table.name })}</h2>
                  <p>{t().fewerFilters}</p>
                  <span class="gv-ea">
                    <Button
                      href={href({ ...state(), filters: {} })}
                      onClick={(event) => {
                        event.preventDefault();
                        history.pushState(null, "", href({ ...state(), filters: {} }));
                        change({ ...state(), filters: {} });
                      }}
                    >
                      {t().resetFilters}
                    </Button>
                  </span>
                </Show>
              </div>
            </Canvas>
          }
        >
          {/* sticky: the column heads hold on the pane's scroll, as the mockup keeps them */}
          <Canvas label={props.table.name} sticky>
            {/* while other filters load, the rows of the last ones stay in place, quiet (no layout shift) */}
            <div class="gv-view" aria-busy={records.loading() ? "true" : undefined}>
              <RecordsTable
                t={t()}
                table={props.table}
                words={words()}
                rows={rows()}
                restoreKey={restoreKey()}
                loading={wanted() !== undefined}
                sample={first().rows}
                groups={first().groups}
                reversals={Object.assign({}, ...pages().map((page) => page.reversals))}
                grouped={state().group === undefined ? undefined : nameOf(state().group!)}
                sorted={nameOf(state().sort.field)}
                descending={state().sort.direction === "desc"}
                today={props.today}
                selected={selected()}
                onSelect={select}
                onSelectAll={(on) => setSelected(on ? new Set(rows().map((row) => row.id as number)) : new Set<number>())}
                recordHref={(id) => v2Paths.record(props.base.id, props.table.id, String(id))}
                actions={(row, title) => {
                  const open = v2Paths.record(props.base.id, props.table.id, String(row.id));
                  const editable = props.table.canWrite && row.state !== "final";
                  return (
                    <>
                      {/* a record not finalised yet: edit and open at the row's end, as the mockup draws them under the pointer */}
                      <Show when={editable}>
                        <span class="gv-act-edit">
                          <Button variant="ghost" icon="pencil" label={`${t().edit}: ${title}`} href={open} />
                        </span>
                      </Show>
                      <Button variant="ghost" icon="arrow-right" label={`${t().open}: ${title}`} href={open} />
                      <Menu
                        label={t().rowActions({ name: title })}
                        items={[
                          { label: t().open, icon: "arrow-right", href: open },
                          ...(editable
                            ? ([
                                "separator",
                                { label: t().deleteRecord, icon: "trash", danger: true, onClick: () => void remove.mutate({ row, title }) },
                              ] as const)
                            : []),
                        ]}
                      />
                    </>
                  );
                }}
                more={
                  more() > 0 ? (
                    <Button variant="text" icon="chevron-down" disabled={records.loadingMore()} onClick={() => void records.loadMore()}>
                      {t().more({ formatted: number(more()) })}
                    </Button>
                  ) : undefined
                }
              />
            </div>
          </Canvas>
        </Show>
      </Pane>
    </GridsV2Frame>
  );
}
