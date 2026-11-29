import type { DateContext } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import { Bar, Button, Empty, FilterBar, ListOrder, Menu, Notice, Pane, Text } from "@k2b/ui/v2";
import { createMemo, createSignal, type JSX, onCleanup, onMount, Show } from "solid-js";
import type { ItemGroupBy, ItemListResult, SpaceDetail, SpaceItem } from "@/contracts";
import { subscribeToDetailSelection } from "../../../lib/detail";
import { useSpaceMessages } from "../../messages";
import { listStateOf, type SpaceListState, spaceListQuery } from "../filter/query";
import { type FilterState, hasActiveFilters, QueryParams } from "../filter/types";
import ItemList from "../list/ItemList";
import { createLeavingItems } from "../shared/leaving";
import ItemsTable from "../table/ItemsTable";
import { useSpacesRouteQuery } from "./route-query";
import { subscribeToSpacesDetailStep } from "./workspace-events";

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

const GROUPS = ["deadline", "column", "priority", "tag", "none"] as const satisfies readonly ItemGroupBy[];

/**
 * The list or table of a Space: the filters as statements, the count with the sort and grouping, the rows, and the
 * pages. A filter change loads the rows for the new address first; the address keeps the state for reload and back.
 */
export default function ItemsPane(props: Props) {
  const t = useSpaceMessages();
  const locale = useLocale();
  const query = createMemo(() => spaceListQuery(locale(), props.space));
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
  const state = () => listStateOf(filter(), props.space, chosenView());
  const base = (): SpaceListState => ({ ...query().reset(), ...(chosenView() ? { view: chosenView() } : {}) });
  const result = () => view.current().itemsResult;
  const [selectedItemId, setSelectedItemId] = createSignal(props.selectedItemId);
  /** Rows a tick just took out of the list stay a moment, so the list does not empty under the pointer. */
  const leaving = createLeavingItems<SpaceItem>();
  const pane = () => document.querySelector<HTMLElement>(`[data-k2-workspace] [data-k2-part="Pane"]:not([data-detail])`) ?? undefined;

  /** The address of the shown view with other parameters, always on page 1 unless a page is named. */
  const hrefWith = (next: { state?: SpaceListState; page?: number; group?: ItemGroupBy }) => {
    const current = new URL(window.location.href);
    const params = query().serialize(next.state ?? state(), current.search);
    params.delete(QueryParams.PAGE);
    if (next.page && next.page > 1) params.set(QueryParams.PAGE, String(next.page));
    if (next.group !== undefined) {
      if (next.group === "deadline") params.delete(QueryParams.GROUP_BY);
      else params.set(QueryParams.GROUP_BY, next.group);
    }
    return `${current.pathname}${params.size ? `?${params}` : ""}`;
  };
  const change = (next: SpaceListState) => view.open(hrefWith({ state: next }));
  props.onSearchReady?.((text) => change({ ...state(), search: text || undefined }));
  const groupLabel = (group: ItemGroupBy) =>
    ({ deadline: t.schedule, column: t.status, priority: t.priority, tag: t.tag, none: t.none })[group];
  const groupedBy = (group: ItemGroupBy) =>
    ({ deadline: t.groupedByDay, column: t.groupedByStatus, priority: t.groupedByPriority, tag: t.groupedByTag, none: t.groupedByNone })[
      group
    ];

  onMount(() => {
    onCleanup(subscribeToDetailSelection(({ itemId }) => setSelectedItemId(itemId ?? "")));
    // J and K step through the rows the pane shows, in their order.
    onCleanup(
      subscribeToSpacesDetailStep(() =>
        [...(pane()?.querySelectorAll<HTMLAnchorElement>('a[href*="item="]') ?? [])].filter((link) =>
          link.closest('[data-k2-part="Row"], tr'),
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

  const empty = () => result().items.length === 0 && leaving.held().size === 0;
  const total = () => result().total;
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);
  const page = () => result().page;
  const pages = () => result().totalPages;

  return (
    <Pane
      head={props.head}
      label={props.currentView === "table" ? t.table : t.list}
      scrollKey={`spaces-${props.currentView}-${props.space.id}`}
      // The one row under the head (rule 9): the filters, then the count, the order and the grouping at its end.
      // k2b-ui gap: the bar has no loading mark yet; while a change loads, the rows stay until the new ones arrive.
      status={
        <FilterBar
          query={query()}
          state={state()}
          onChange={change}
          base={base()}
          icons={{
            type: "category",
            status: "circle-check",
            columns: "layout-kanban",
            assignedTo: "user",
            priority: "flag",
            deadline: "calendar-due",
            tags: "tag",
            activity: "activity",
          }}
          // In the default scope the count says what it counts: the open items ("41 open"); another status counts items.
          results={
            view.failedElsewhere()
              ? undefined
              : state().filters.status === "active"
                ? t.openCount({ count: number(total()) })
                : t.itemCount({ count: total() })
          }
          end={
            <>
              <ListOrder query={query()} state={state()} onChange={change} />
              <Show when={props.currentView === "list"}>
                {/* k2b-ui gap (DP2): ListOrder group param name, default grouping, head words. A list query has no
                    default grouping; the Space groups by day unless the address says otherwise, so its own menu
                    stands here (and, with the bar's end, leaves on the phone). It says the grouping in words, as the
                    order does ("By day", mockup v6). */}
                <Menu
                  icon="stack-2"
                  items={[
                    {
                      title: t.groupBy,
                      choice: filter().groupBy,
                      onChoose: (value) => {
                        const group = GROUPS.find((entry) => entry === value);
                        if (group) view.open(hrefWith({ group }));
                      },
                      items: GROUPS.map((group) => ({ label: groupLabel(group), value: group })),
                    },
                  ]}
                >
                  {groupedBy(filter().groupBy)}
                </Menu>
              </Show>
            </>
          }
        />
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
                action={{ label: t.clearFiltersButton, icon: "filter-off", onClick: () => change(base()) }}
              />
            ) : (
              // The page's one "New task" (head, and the floating button on the phone) creates the first task; a second one
              // here would say the same twice (design review 26.11.).
              // k2b-ui gap: Empty stands at the text edge; an empty list with nothing else on the page wants it centred.
              <Empty icon="checkbox" text={props.canWrite ? t.noItemsWritableDescription : t.noItemsReadonlyDescription} />
            )
          }
        >
          <Show
            when={props.currentView === "table"}
            fallback={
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
              />
            }
          >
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
                  <Button icon="chevron-left" disabled={page() <= 1} onClick={() => view.open(hrefWith({ page: page() - 1 }))}>
                    {t.previousPage}
                  </Button>
                  <Button forward disabled={page() >= pages()} onClick={() => view.open(hrefWith({ page: page() + 1 }))}>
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
