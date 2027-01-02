import type { DateContext } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import {
  Bar,
  Button,
  Canvas,
  Empty,
  FilterBar,
  Illustration,
  ListOrder,
  Notice,
  Pane,
  type RowsHandle,
  Text,
  tableOrder,
  useToast,
} from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, type JSX, on, onCleanup, onMount, Show } from "solid-js";
import type { ItemListResult, SpaceDetail, SpaceItem } from "@/contracts";
import { subscribeToDetailSelection } from "../../../lib/detail";
import { useSpaceMessages } from "../../messages";
import { listStateOf, type SpaceListState, type SpaceTableState, spaceListQuery, spaceTableQuery, tableStateOf } from "../filter/query";
import { type FilterState, narrowsItems, parseFilterFromUrl, QueryParams } from "../filter/types";
import ItemList from "../list/ItemList.port";
import { createLeavingItems } from "../shared/leaving";
import ItemsTable from "../table/ItemsTable";
import { useSpacesRouteQuery } from "./route-query";
import { WorkspaceSearch } from "./WorkspaceSearch";
import { subscribeToSpacesDetailStep } from "./workspace-events";

type Props = {
  head: (count: () => number | undefined) => JSX.Element;
  space: SpaceDetail;
  currentView: "list" | "table";
  filter: FilterState;
  initialItemsResult: ItemListResult;
  registerRows: (read: (target: URL) => ItemListResult | undefined) => void;
  itemLinkBaseUrl: string;
  selectedItemId: string;
  dateConfig?: DateContext;
  canWrite: boolean;
  currentUserId: string;
};

/**
 * The list or table of a Space: the filters as statements, the count with the sort and grouping, the rows, and the
 * pages. A filter change loads the rows for the new address first; the address keeps the state for reload and back.
 */
export default function ItemsPane(props: Props) {
  const t = useSpaceMessages();
  // Keep the tabs mounted and focused when only the presentation changes.
  const content = createMemo(
    on(
      () => props.currentView,
      (view) => createItemsContent(props, view),
    ),
  );
  const scrollKey = () => `spaces-${props.currentView}-${props.space.id}`;
  // The pane stays, and with it its scroll position: the other view starts at its top. Back and Forward bring the kept
  // place of a view back after this.
  createEffect(
    on(scrollKey, (key) => document.querySelector(`[data-scroll-preserve="${CSS.escape(key)}"]`)?.scrollTo(0, 0), { defer: true }),
  );
  return (
    <Pane
      head={props.head(() => content().count())}
      label={props.currentView === "table" ? t.table : t.list}
      scrollKey={scrollKey()}
      above={content().above()}
      controls={content().filters()}
    >
      {content().body((list) => (
        <Canvas label={t.list}>
          <ItemList {...list} />
        </Canvas>
      ))}
    </Pane>
  );
}

function createItemsContent(props: Props, currentView: Props["currentView"]) {
  const t = useSpaceMessages();
  const locale = useLocale();
  // The list groups (by day unless the address says otherwise); the table has no groups, so its order stands alone.
  const listQuery = createMemo(() => spaceListQuery(locale(), props.space));
  const tableQuery = createMemo(() => spaceTableQuery(locale(), props.space));
  const isTable = currentView === "table";
  const view = useSpacesRouteQuery({
    initialSource: props.itemLinkBaseUrl,
    initialData: { itemsResult: props.initialItemsResult },
    currentView,
    nextPage: isTable ? ({ itemsResult: page }) => (page.page < page.totalPages ? page.page + 1 : null) : undefined,
    read: (snapshot) => (snapshot.kind === "list" && snapshot.currentView === currentView ? { itemsResult: snapshot.itemsResult } : null),
    domains: ["view"],
  });
  const filter = () => view.filter();
  /** A view chosen in the address (`view=table`) stays the view of every change. */
  const chosenView = () => new URL(view.current().source, "http://spaces.local").searchParams.get("view") ?? undefined;
  const listState = () => listStateOf(filter(), props.space, chosenView());
  const tableState = () => tableStateOf(filter(), props.space, chosenView());
  const viewOf = () => (chosenView() ? { view: chosenView() } : {});
  const listBase = (): SpaceListState => ({ ...listQuery().reset(), ...viewOf() });
  const tableBase = (): SpaceTableState => ({ ...tableQuery().reset(), ...viewOf() });
  const result = () => view.current().itemsResult;
  const tableRows = createMemo(() => {
    const items = new Map<string, SpaceItem>();
    const pages = new Map<string, number>();
    if (isTable)
      for (const { itemsResult: page } of view.pages()) {
        for (const row of page.items) {
          items.set(row.id, row);
          pages.set(row.id, page.page);
        }
      }
    return { items: [...items.values()], pages };
  });
  let handle: RowsHandle | undefined;
  const rowsHandle = (next: RowsHandle) => {
    handle = next;
  };
  // The server pages a grouped list in a different order. Only ungrouped rows with the same
  // filters, sort and page are identical to the table, and stale rows must be read again.
  props.registerRows((target) => {
    if (view.busy() || view.error() || view.source() !== view.current().source) return;
    const from = filter();
    const to = parseFilterFromUrl(target);
    if ((isTable ? to : from).groupBy !== "none") return;
    if (JSON.stringify({ ...from, groupBy: "none" }) !== JSON.stringify({ ...to, groupBy: "none" })) return;
    return result();
  });
  const [selectedItemId, setSelectedItemId] = createSignal(props.selectedItemId);
  /** Rows a tick just took out of the list stay a moment, so the list does not empty under the pointer. */
  const leaving = createLeavingItems<SpaceItem>();
  // The page's toast: a ticked task the filters hide is confirmed there with Undo, after its row has gone.
  const toast = useToast();
  const pane = () => document.querySelector<HTMLElement>(`[data-k2-workspace] [data-k2-part="Pane"]:not([data-detail])`) ?? undefined;

  /** The address of the shown view with other parameters, always on page 1 unless a page is named. */
  const hrefOf = (params: URLSearchParams, page?: number) => {
    params.delete(QueryParams.PAGE);
    if (page && page > 1) params.set(QueryParams.PAGE, String(page));
    return `${window.location.pathname}${params.size ? `?${params}` : ""}`;
  };
  /** The shown state's address, as the list or the table writes it. */
  const params = () =>
    isTable ? tableQuery().serialize(tableState(), window.location.search) : listQuery().serialize(listState(), window.location.search);
  const changeList = (next: SpaceListState) => view.open(hrefOf(listQuery().serialize(next, window.location.search)));
  const changeTable = (next: SpaceTableState) => view.open(hrefOf(tableQuery().serialize(next, window.location.search)));
  const pendingSort = createMemo(() => {
    if (!isTable || !view.busy() || view.source() === view.current().source) return;
    const shown = tableState().sort;
    const next = tableStateOf(view.requestedFilter(), props.space, chosenView()).sort;
    if (next.field !== shown.field || next.direction !== shown.direction) return next;
  });
  const loading = () => view.busy() && !pendingSort();
  const order = tableOrder({
    query: tableQuery(),
    state: tableState,
    pending: pendingSort,
    href: (next) => {
      const url = new URL(view.current().source, "http://spaces.local");
      const params = tableQuery().serialize(next, url.searchParams);
      params.delete(QueryParams.PAGE);
      return url.pathname + (params.size ? "?" + params : "");
    },
    onChange: changeTable,
  });
  const clearFilters = () => (isTable ? changeTable(tableBase()) : changeList(listBase()));
  const icons = {
    type: "category",
    status: "circle-check",
    columns: "layout-kanban",
    assignedTo: "user",
    priority: "flag",
    deadline: "calendar-due",
    tags: "tag",
    activity: "activity",
  } as const;

  onMount(() => {
    onCleanup(subscribeToDetailSelection(({ itemId }) => setSelectedItemId(itemId ?? "")));
    // J and K step through the rows the pane shows, in their order.
    onCleanup(
      subscribeToSpacesDetailStep(
        isTable
          ? {
              rows: () => (view.failedElsewhere() ? [] : tableRows().items),
              reveal: (id) => handle?.reveal(id),
              focused: () => pane()?.querySelector("[data-virtual-index] :focus") != null,
            }
          : () => [...(pane()?.querySelectorAll<HTMLAnchorElement>('a[href*="item="]') ?? [])].filter((link) => link.closest(".sl-it")),
      ),
    );
    // Moving the pointer over the list, maybe towards the next task, keeps rows that left in place a while longer.
    const postpone = (event: PointerEvent) => {
      if (event.pointerType === "mouse" && event.target instanceof Node && pane()?.contains(event.target)) leaving.postpone();
    };
    document.addEventListener("pointermove", postpone);
    onCleanup(() => document.removeEventListener("pointermove", postpone));
  });

  // The detail can cover the whole table on a phone. Keep stepping possible even when no scrollport is visible.
  createEffect(() => {
    if (!isTable || !selectedItemId() || !view.paging.hasMore() || view.paging.error() || view.busy()) return;
    if (tableRows().items.at(-1)?.id === selectedItemId()) void view.paging.loadMore();
  });

  const empty = () => result().items.length === 0 && leaving.held().size === 0;
  const total = () => result().total;
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);
  const page = () => result().page;
  // In the default scope the count says what it counts: the open items ("41 open"); another status counts items.
  const results = () =>
    view.failedElsewhere()
      ? undefined
      : listState().filters.status === "active"
        ? t.openCount({ count: number(total()) })
        : t.itemCount({ count: total() });
  const pages = () => result().totalPages;

  return {
    count: () => (loading() || view.error() ? undefined : total()),
    filters: () => (
      // The list orders and groups by menu. The table sorts from the head, or from the view sheet on a phone.
      <Show
        when={isTable}
        fallback={
          <FilterBar
            statements="below"
            history="manual"
            search={<WorkspaceSearch source={view.source()} open={view.open} />}
            resultsState={view.error() ? "error" : view.busy() ? "loading" : undefined}
            query={listQuery()}
            state={listState()}
            onChange={changeList}
            base={listBase()}
            icons={icons}
            results={results()}
            end={<ListOrder history="manual" query={listQuery()} state={listState()} onChange={changeList} />}
          />
        }
      >
        <FilterBar
          statements="below"
          history="manual"
          search={<WorkspaceSearch source={view.source()} open={view.open} />}
          resultsState={view.error() ? "error" : loading() ? "loading" : undefined}
          query={tableQuery()}
          state={tableState()}
          onChange={changeTable}
          base={tableBase()}
          icons={icons}
          results={results()}
        />
      </Show>
    ),
    // A failed load stands once, red, at the head of the pane; rows of another address leave instead of passing for its result.
    above: () => (
      <>
        <Show when={view.error()}>
          {(error) => (
            <Notice tone="bad" actions={[{ label: t.retry, icon: "refresh", onClick: () => void view.refresh() }]}>
              {error().message}
            </Notice>
          )}
        </Show>
        <Show when={isTable && !view.failedElsewhere() && page() > 1 && !empty()}>
          <Bar
            start={
              <Button icon="arrow-up" onClick={() => view.open(hrefOf(params()))}>
                {t.fromStart}
              </Button>
            }
          />
        </Show>
      </>
    ),
    body: (List: typeof ItemList) => (
      <>
        <Show when={!view.failedElsewhere()}>
          <Show
            when={!empty()}
            fallback={
              // A later page emptied while the ones before it still hold items: the way back to them, not "nothing here".
              total() > 0 ? (
                <Empty
                  fill
                  illustration={<Illustration name="missing" />}
                  text={`${t.pageEmpty}.`}
                  inlineAction={{ label: t.fromStart, onClick: () => view.open(hrefOf(params())) }}
                />
              ) : narrowsItems(filter()) ? (
                <Empty
                  fill
                  illustration={<Illustration name="search" />}
                  text={`${t.noMatchingItems}.`}
                  inlineAction={{ label: t.clearFiltersButton, onClick: clearFilters }}
                />
              ) : (
                // The page's one "New task" (head, and the floating button on the phone) creates the first task; a second one
                // here would say the same twice (design review 26.11.). The default scope reads open items only, so a Space
                // whose work is all done says that nothing is open, not that nothing was ever there.
                <Empty
                  fill
                  illustration={<Illustration name="welcome" />}
                  text={`${filter().status === "all" ? t.noItemsYet : t.noOpenItems}.`}
                />
              )
            }
          >
            {/* The list is ported from the approved mockup (space-list.port.css): its drawing stands in the pane's Canvas. */}
            <Show when={!isTable}>
              <List
                items={result().items}
                groupCounts={result().groupCounts}
                columns={props.space.columns}
                tags={props.space.tags}
                spaceId={props.space.id}
                selectedItemId={selectedItemId()}
                groupBy={filter().groupBy}
                baseUrl={view.current().source}
                dateConfig={props.dateConfig}
                canWrite={props.canWrite}
                currentUserId={props.currentUserId}
                leaving={leaving}
                host={pane}
                color={props.space.color}
                toast={toast}
              />
            </Show>
            <Show when={isTable}>
              <ItemsTable
                sortBy={order.by}
                spaceId={props.space.id}
                items={tableRows().items}
                pageOf={(id) => tableRows().pages.get(id)}
                paging={view.paging}
                rowsHandle={rowsHandle}
                columns={props.space.columns}
                selectedItemId={selectedItemId()}
                baseUrl={view.current().source}
                dateConfig={props.dateConfig}
                color={props.space.color}
              />
            </Show>
            <Show when={!isTable && pages() > 1}>
              <Bar
                start={<Text type="meta">{t.pageOf({ page: number(page()), pages: number(pages()) })}</Text>}
                end={
                  <>
                    <Button icon="chevron-left" disabled={page() <= 1} onClick={() => view.open(hrefOf(params(), page() - 1))}>
                      {t.previousPage}
                    </Button>
                    <Button forward disabled={page() >= pages()} onClick={() => view.open(hrefOf(params(), page() + 1))}>
                      {t.nextPage}
                    </Button>
                  </>
                }
              />
            </Show>
          </Show>
        </Show>
      </>
    ),
  };
}
