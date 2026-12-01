import type { DateContext } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import { Canvas, FilterBar, ListOrder, Notice, Pane } from "@k2b/ui/v2";
import { createMemo, createSignal, type JSX, Show } from "solid-js";
import type { SpaceDetail, SpaceWormhole } from "@/contracts";
import { useSpaceMessages } from "../../messages";
import { boardStateOf, type SpaceBoardState, spaceBoardQuery } from "../filter/query";
import { boardFilter, type FilterState } from "../filter/types";
import { KANBAN_PAGE_SIZE } from "../kanban/bucket-filter";
import KanbanBoard from "../kanban/KanbanBoard.port";
import type { KanbanBucketInitial } from "../kanban/types";
import { writeSpaceSettings } from "../settings/SpaceSettingsStore";
import { useSpacesRouteQuery } from "./route-query";

type Props = {
  /** The Space's head: the pane's toolbar joins it as one block. */
  head: JSX.Element;
  /** Hands the head its search: it writes `q` into the address of this view and loads it. */
  onSearchReady?: (run: (text: string) => void) => void;
  space: SpaceDetail;
  filter: FilterState;
  baseUrl: string;
  wormholes: SpaceWormhole[];
  initialBuckets: KanbanBucketInitial[];
  /**
   * Board column keys this person folded away in this browser, read from the settings cookie for SSR; none means no
   * choice yet, and the done columns stand folded (spaces-v2-mockup v6).
   */
  foldedColumns?: string[];
  selectedItemId: string;
  dateConfig?: DateContext;
  canWrite: boolean;
  currentUserId: string;
};

/**
 * The board of a Space: the board's filters as statements and the count above it, and the board itself, which
 * draws, drags and moves on its own (pointer, touch and keyboard). Columns fold per person in this browser.
 */
export default function BoardPane(props: Props) {
  const t = useSpaceMessages();
  const locale = useLocale();
  const query = createMemo(() => spaceBoardQuery(locale(), props.space));
  const view = useSpacesRouteQuery({
    initialSource: props.baseUrl,
    initialData: { buckets: props.initialBuckets, wormholes: props.wormholes },
    currentView: "kanban",
    read: (snapshot) => (snapshot.kind === "kanban" ? { buckets: snapshot.buckets, wormholes: snapshot.wormholes } : null),
    // Columns refresh their own pages on view changes; the snapshot reloads for wormholes and filter changes.
    domains: ["wormholes"],
  });
  /** A view chosen in the address (`view=kanban`) stays the view of every change. */
  const chosenView = () => new URL(view.current().source, "http://spaces.local").searchParams.get("view") ?? undefined;
  const state = () => boardStateOf(view.filter(), props.space, chosenView());
  const base = (): SpaceBoardState => ({ ...query().reset(), ...(chosenView() ? { view: chosenView() } : {}) });
  const change = (next: SpaceBoardState) => {
    const current = new URL(window.location.href);
    const params = query().serialize(next, current.search);
    view.open(`${current.pathname}${params.size ? `?${params}` : ""}`);
  };
  props.onSearchReady?.((text) => change({ ...state(), search: text || undefined }));
  // The server drops tags the Space no longer has, so the board's own column requests must not send them either.
  const appliedFilter = (filter: FilterState) => {
    const board = boardFilter(filter);
    return { ...board, tagIds: board.tagIds.filter((tagId) => props.space.tags.some((tag) => tag.id === tagId)) };
  };
  // The server and the first browser render derive the same set from the same props.
  const [folded, setFolded] = createSignal(
    new Set(
      props.foldedColumns ?? props.initialBuckets.filter((bucket) => bucket.kind === "column" && bucket.isDone).map((bucket) => bucket.key),
    ),
  );
  const toggleFolded = (bucketKey: string) => {
    const next = new Set(folded());
    if (!next.delete(bucketKey)) next.add(bucketKey);
    // Keys of deleted columns are dropped here, so the cookie only holds columns the board still has.
    const boardKeys = new Set(view.current().buckets.map((bucket) => bucket.key));
    const stored = [...next].filter((key) => boardKeys.has(key));
    setFolded(new Set(stored));
    writeSpaceSettings(props.space.id, { foldedColumns: stored });
  };
  // The open items, as the Space counts them in the sidebar ("41 open"): each once, under a filter the filtered ones. The
  // automatic columns gather theirs out of the status columns (bucket-filter.ts: Blocked, then Overdue), so every column
  // counts but the done ones.
  const open = () =>
    view.current().buckets.reduce((sum, bucket) => sum + (bucket.kind === "column" && bucket.isDone ? 0 : bucket.total), 0);
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);

  return (
    <Pane
      head={props.head}
      label={t.kanban}
      // The one row under the head (rule 9): the filters, then the count at its end; the board's order is its columns.
      // k2b-ui gap: the bar has no loading mark yet; while a change loads, the columns stay until the new ones arrive.
      status={
        <FilterBar
          query={query()}
          state={state()}
          onChange={change}
          base={base()}
          icons={{ assignedTo: "user", priority: "flag", deadline: "calendar-due", tags: "tag", activity: "activity" }}
          results={view.failedElsewhere() ? undefined : t.openCount({ count: number(open()) })}
          end={<ListOrder query={query()} state={state()} onChange={change} />}
        />
      }
    >
      {/* A failed load stands once, red, at the head of the board; columns of another address leave instead of passing for its result. */}
      <Show when={view.error()}>
        {(error) => (
          <Notice tone="bad" actions={[{ label: t.retry, icon: "refresh", onClick: () => void view.refresh() }]}>
            {error().message}
          </Notice>
        )}
      </Show>
      {/* The board is the rest of the pane and scrolls inside its own columns. k2b-ui gap: columns page with "Load
          more" and are not virtualized yet. */}
      <Canvas label={t.kanban} height="fill">
        <Show when={!view.failedElsewhere() && view.current()} keyed>
          {(current) => (
            <KanbanBoard
              spaceId={props.space.id}
              baseUrl={current.source}
              columns={props.space.columns}
              tags={props.space.tags}
              templates={props.space.templates}
              selectedItemId={props.selectedItemId}
              initialBuckets={current.buckets}
              filter={appliedFilter(view.filter())}
              folded={folded()}
              onToggleFolded={toggleFolded}
              pageSize={KANBAN_PAGE_SIZE}
              dateConfig={props.dateConfig}
              canWrite={props.canWrite}
              currentUserId={props.currentUserId}
              wormholes={current.wormholes}
            />
          )}
        </Show>
      </Canvas>
    </Pane>
  );
}
