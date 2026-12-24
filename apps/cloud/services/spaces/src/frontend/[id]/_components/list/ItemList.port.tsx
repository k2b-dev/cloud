import { type DateContext, dates } from "@k2b/stdlib";
import type { ShowToast } from "@k2b/ui/v2";
import { createComputed, createMemo, createSignal, For, onCleanup, onMount, Show, untrack } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import type { ItemGroupBy, SpaceColumn, SpaceItem, SpaceTag } from "@/contracts";
import { createRetryToasts } from "../../../lib/feedback";
import { useSpaceMessages } from "../../messages";
import { keepHeld, type LeavingItems } from "../shared/leaving";
import ItemRow from "./ItemRow.port";
import { getEffectiveSchedule, groupCount, groupItems } from "./item-list-groups";

type ItemListProps = {
  items: SpaceItem[];
  groupCounts?: Record<string, number>;
  columns: SpaceColumn[];
  tags: SpaceTag[];
  spaceId: string;
  selectedItemId?: string;
  groupBy: ItemGroupBy;
  baseUrl: string;
  dateConfig?: DateContext;
  canWrite: boolean;
  currentUserId: string;
  /** Rows the list keeps for a moment after its filters dropped them, such as a task just ticked off. */
  leaving: LeavingItems<SpaceItem>;
  /** The Space's colour, for its events' marks and today's now line (the frame's list); a stored colour only as hex. */
  color?: string | null;
  /** The element that holds the rows, for the focus of a row that leaves. */
  host: () => HTMLElement | undefined;
  /** The pane's toast: a completion the filters hide is confirmed there, with Undo, after its row has gone. */
  toast: ShowToast;
};

/**
 * The items of a Space as rows, one section per group (day, status, priority or tag) with its count from the server,
 * or one list without groups. A row keeps its element while its item stays, so a refresh leaves focus and a running
 * tick alone, and rows the filters just dropped stay a moment where they were.
 */
export default function ItemList(props: ItemListProps) {
  const t = useSpaceMessages();
  // The rows render again with every refresh; their Retry toasts belong to the list, so a refresh cannot close them.
  const retryToast = createRetryToasts(props.toast);
  const isListed = (itemId: string) => props.items.some((item) => item.id === itemId);
  const [rows, setRows] = createStore<SpaceItem[]>([]);
  createComputed(() => {
    const next = props.items;
    const held = props.leaving.held();
    untrack(() => setRows(reconcile(keepHeld(rows, next, held))));
  });
  const grouped = createMemo(() => groupItems(rows, props.groupBy, props.columns, props.tags, props.dateConfig));
  const groups = createMemo(() => grouped().groups.filter((group) => (grouped().itemsByGroup[group.key] ?? []).length > 0));
  // "Now" between today's rows by their time (mockup v6, #4659); it moves on with the minute.
  const [now, setNow] = createSignal(Date.now());
  onMount(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    onCleanup(() => clearInterval(timer));
  });
  const todayKey = () => `date:${dates.formatDateKey(new Date(now()), props.dateConfig)}`;
  /** Where the line stands among the rows: before the first one after now (a date-only task counts as its day's start). */
  const nowAt = (items: SpaceItem[]) => {
    const after = items.findIndex((item) => (Date.parse(getEffectiveSchedule(item) ?? "") || 0) > now());
    return after === -1 ? items.length : after;
  };

  const Rows = (rowsProps: { items: SpaceItem[]; later?: boolean }) => (
    <For each={rowsProps.items}>
      {(item) => (
        <ItemRow
          item={item}
          spaceId={props.spaceId}
          columns={props.columns}
          isSelected={item.id === props.selectedItemId}
          baseUrl={props.baseUrl}
          dateConfig={props.dateConfig}
          canWrite={props.canWrite}
          currentUserId={props.currentUserId}
          agenda={props.groupBy === "deadline" && !rowsProps.later}
          isListed={isListed}
          leaving={props.leaving}
          list={props.host}
          retryToast={retryToast}
          toast={props.toast}
        />
      )}
    </For>
  );

  const nowTime = () => dates.formatTime(new Date(now()), props.dateConfig);
  const NowRow = () => (
    <li class="sl-now" aria-label={`${t.now} ${nowTime()}`}>
      <b aria-hidden="true">{nowTime()}</b>
    </li>
  );

  return (
    // Ported from the approved mockup v6 (frame "list", styles in space-list.port.css): a head per group (title, count,
    // the day quietly), the rows in columns, and today's now line between them. With an item open the people column
    // leaves (the mockup's list beside an item). k2b-ui gap: v2 has no virtualized list yet; a page holds at most 50
    // rows (the list pages on the server).
    <div
      class="sl-port"
      data-port=""
      classList={{ "sl-detail": !!props.selectedItemId }}
      style={{ "--sl-c": props.color && /^#[0-9a-f]{3,8}$/i.test(props.color) ? props.color : undefined }}
    >
      {props.groupBy === "none" ? (
        <ul class="sl-lst" aria-label={t.list}>
          <Rows items={rows} />
        </ul>
      ) : (
        <For each={groups()}>
          {(group) => (
            <section class="sl-grp" aria-label={group.label}>
              <h3 class="sl-gh" classList={{ "sl-bad": group.key === "overdue" }}>
                {group.label}
                <em>{groupCount(group.key, props.groupCounts, props.dateConfig) ?? (grouped().itemsByGroup[group.key] ?? []).length}</em>
                <Show when={group.meta}>{(meta) => <span class="sl-d">{meta()}</span>}</Show>
              </h3>
              {/* the rows of a group are a list, so today's "now" is an entry among them */}
              <ul class="sl-lst" aria-label={group.label}>
                <Show
                  when={props.groupBy === "deadline" && group.key === todayKey()}
                  fallback={<Rows items={grouped().itemsByGroup[group.key] ?? []} later={group.key === "later"} />}
                >
                  {(() => {
                    const items = () => grouped().itemsByGroup[group.key] ?? [];
                    return (
                      <>
                        <Rows items={items().slice(0, nowAt(items()))} />
                        <NowRow />
                        <Rows items={items().slice(nowAt(items()))} />
                      </>
                    );
                  })()}
                </Show>
              </ul>
            </section>
          )}
        </For>
      )}
    </div>
  );
}
