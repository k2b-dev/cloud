import type { DateContext } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import { Bar, Button, Canvas, Empty, FilterBar, ListOrder, Notice, Pane, Text, useToast } from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, type JSX, onCleanup, onMount, Show } from "solid-js";
import type { ItemListResult, SpaceDetail, SpaceItem } from "@/contracts";
import { subscribeToDetailSelection } from "../../../lib/detail";
import { useSpaceMessages } from "../../messages";
import { listStateOf, type SpaceListState, type SpaceTableState, spaceListQuery, spaceTableQuery, tableStateOf } from "../filter/query";
import { type FilterState, hasActiveFilters, QueryParams } from "../filter/types";
import ItemList from "../list/ItemList.port";
import { createLeavingItems } from "../shared/leaving";
import ItemsTable from "../table/ItemsTable";
import { useSpacesRouteQuery } from "./route-query";
import { announceSpacesDetailPositions, subscribeToSpacesDetailStep } from "./workspace-events";

type Props = {
  /** The Space's head: the pane's toolbar joins it as one block. */
  head: JSX.Element;
  /** Hands the head its search: it writes `q` into the address of this view and loads it. */
  onSearchReady?: (run: (text: string) => void) => void;
  space: SpaceDetail;
  currentView: "list" | "table";
  filter: FilterState;
  initialItemsResult: ItemListResult;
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
  const locale = useLocale();
  // The list groups (by day unless the address says otherwise); the table has no groups, so its order stands alone.
  const listQuery = createMemo(() => spaceListQuery(locale(), props.space));
  const tableQuery = createMemo(() => spaceTableQuery(locale(), props.space));
  const isTable = () => props.currentView === "table";
  const view = useSpacesRouteQuery({
    initialSource: props.itemLinkBaseUrl,
    initialData: { itemsResult: props.initialItemsResult },
    currentView: props.currentView,
    read: (snapshot) =>
      snapshot.kind === "list" && snapshot.currentView === props.currentView ? { itemsResult: snapshot.itemsResult } : null,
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
    isTable() ? tableQuery().serialize(tableState(), window.location.search) : listQuery().serialize(listState(), window.location.search);
  const changeList = (next: SpaceListState) => view.open(hrefOf(listQuery().serialize(next, window.location.search)));
  const changeTable = (next: SpaceTableState) => view.open(hrefOf(tableQuery().serialize(next, window.location.search)));
  props.onSearchReady?.((text) =>
    isTable() ? changeTable({ ...tableState(), search: text || undefined }) : changeList({ ...listState(), search: text || undefined }),
  );
  const clearFilters = () => (isTable() ? changeTable(tableBase()) : changeList(listBase()));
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
      subscribeToSpacesDetailStep(() =>
        [...(pane()?.querySelectorAll<HTMLAnchorElement>('a[href*="item="]') ?? [])].filter((link) =>
          link.closest('[data-k2-part="Row"], tr, .sl-it'),
        ),
      ),
    );
    // Moving the pointer over the list, maybe towards the next task, keeps rows that left in place a while longer.
    const postpone = (event: PointerEvent) => {
      if (event.pointerType === "mouse" && event.target instanceof Node && pane()?.contains(event.target)) leaving.postpone();
    };
    document.addEventListener("pointermove", postpone);
    onCleanup(() => document.removeEventListener("pointermove", postpone));
  });

  // An open item's head says where it stands among the rows ("4 of 12"): once changed rows are drawn, it asks again.
  createEffect(() => {
    result();
    leaving.held();
    const frame = requestAnimationFrame(announceSpacesDetailPositions);
    onCleanup(() => cancelAnimationFrame(frame));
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

  return (
    <Pane
      head={props.head}
      label={props.currentView === "table" ? t.table : t.list}
      scrollKey={`spaces-${props.currentView}-${props.space.id}`}
      // The one row under the head (rule 9): the filters, then the count, the order and the grouping at its end.
      // k2b-ui gap: the bar has no loading mark yet; while a change loads, the rows stay until the new ones arrive.
      status={
        // The list's order and grouping are its ListOrder (#4671): "Due ↑" and "By day" in words, as quiet as the
        // count; the table's order stands alone.
        <Show
          when={isTable()}
          fallback={
            <FilterBar
              query={listQuery()}
              state={listState()}
              onChange={changeList}
              base={listBase()}
              icons={icons}
              results={results()}
              end={<ListOrder query={listQuery()} state={listState()} onChange={changeList} />}
            />
          }
        >
          <FilterBar
            query={tableQuery()}
            state={tableState()}
            onChange={changeTable}
            base={tableBase()}
            icons={icons}
            results={results()}
            end={<ListOrder query={tableQuery()} state={tableState()} onChange={changeTable} />}
          />
        </Show>
      }
    >
      {/* A failed load stands once, red, at the head of the rows; rows of another address leave instead of passing for its result. */}
      <Show when={view.error()}>
        {(error) => (
          <Notice tone="bad" actions={[{ label: t.retry, icon: "refresh", onClick: () => void view.refresh() }]}>
            {error().message}
          </Notice>
        )}
      </Show>
      <Show when={!view.failedElsewhere()}>
        <Show
          when={!empty()}
          fallback={
            hasActiveFilters(filter()) ? (
              <Empty
                icon="filter-off"
                text={t.noMatchingItemsDescription}
                action={{ label: t.clearFiltersButton, icon: "filter-off", onClick: clearFilters }}
              />
            ) : (
              // The page's one "New task" (head, and the floating button on the phone) creates the first task; a second one
              // here would say the same twice (design review 26.11.).
              // k2b-ui gap: Empty stands at the text edge; an empty list with nothing else on the page wants it centred.
              <Empty icon="checkbox" text={props.canWrite ? t.noItemsWritableDescription : t.noItemsReadonlyDescription} />
            )
          }
        >
          {/* The list is ported from the approved mockup (space-list.port.css): its drawing stands in the pane's Canvas. */}
          <Show when={props.currentView !== "table"}>
            <Canvas label={t.list}>
              <ItemList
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
            </Canvas>
          </Show>
          <Show when={props.currentView === "table"}>
            <ItemsTable
              items={result().items}
              columns={props.space.columns}
              selectedItemId={selectedItemId()}
              baseUrl={view.current().source}
              dateConfig={props.dateConfig}
              color={props.space.color}
            />
          </Show>
          <Show when={pages() > 1}>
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
    </Pane>
  );
}
