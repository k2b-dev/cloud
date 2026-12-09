import { cloudAvatarSource } from "@k2b/cloud/account/ui";
import { registerContextAwareCommand } from "@k2b/cloud/browser/commands";
import { type DateContext, dates } from "@k2b/stdlib";
import {
  type DndBuildIntentContext,
  type DndDraggableSnapshot,
  type DndDroppableSnapshot,
  dnd,
  mutation as mutations,
  query,
} from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import { Avatar, announce, Button, Chip, Menu, Tools, useToast } from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show, untrack } from "solid-js";
import { apiClient } from "@/api/client";
import {
  INACTIVE_ITEM_DAYS,
  type ItemListResult,
  type SpaceColumn,
  type SpaceItem,
  type SpaceItemTemplate,
  type SpaceTag,
  type SpaceVirtualColumnKind,
  type SpaceWormhole,
  type WormholeTransferResult,
} from "@/contracts";
import { hexColor } from "@/frontend/lib/color";
import { deadlineDayKey, formatDeadline, formatDueDay } from "@/presentation/deadline";
import { isTaskOverdue } from "@/task-overdue";
import { spaceCommandMessages } from "../../../../commands";
import { getDetailItemFromUrl, shouldHandleDetailClick, subscribeToDetailSelection } from "../../../lib/detail";
import { readResponseError } from "../../../lib/response";
import { useSpaceMessages } from "../../messages";
import { defaultFilter, type FilterState, hasActiveFilters } from "../filter/types";
import { itemFaces, itemPeople } from "../list/ItemRow";
import { type ClaimFields, claimTask, isOwnClaim, releaseTask, resolveCompletionClaim, resolveTransferClaim } from "../shared/claim/claim";
import { confirmCompletion, setItemCompleted } from "../shared/completion";
import { createMenuColumns, createMenuEntries } from "../shared/create-menu";
import { isInactiveTask } from "../shared/item-activity";
import { createItemController } from "../sidebar/create-item";
import {
  invalidateSpacesData,
  requestSpacesRouteNavigation,
  subscribeToSpacesDataInvalidation,
  subscribeToSpacesDetailStep,
} from "../workspace/workspace-events";
import { canTransferThroughWormhole, showWormholeTransferToast, transferThroughWormhole } from "../wormhole-transfer";
import { Tinted } from "./board-colour.port";
import { boardVirtualKinds, kanbanBucketFilter, urgencyOrder } from "./bucket-filter";
import { shouldReloadKanbanColumn } from "./live-scope";
import type { KanbanBucketInitial } from "./types";

type Props = {
  spaceId: string;
  baseUrl: string;
  columns: SpaceColumn[];
  tags: SpaceTag[];
  templates?: SpaceItemTemplate[];
  selectedItemId?: string;
  initialBuckets: KanbanBucketInitial[];
  /** The board filter from the URL, with public IDs; it narrows every column the same way. */
  filter: FilterState;
  /** Column keys this person folded into narrow strips. */
  folded: ReadonlySet<string>;
  onToggleFolded: (bucketKey: string) => void;
  pageSize: number;
  dateConfig?: DateContext;
  canWrite: boolean;
  currentUserId: string;
  wormholes: SpaceWormhole[];
};

type DragMeta = {
  itemId: string;
};

type DropMeta =
  | { kind: "item"; bucketKey: string; index: number }
  | { kind: "column"; bucketKey: string }
  | { kind: "wormhole"; wormholeId: string };

type DropIntent =
  | {
      kind: "column";
      bucketKey: string;
      rawInsertIndex: number;
      /** Gap in the rendered column (which still shows the dragged card) where the card lands; null when the drop changes nothing. */
      indicatorIndex: number | null;
    }
  | { kind: "wormhole"; wormholeId: string };

/** Where the card lands, named by the card the user saw next to it; the server picks the rank from the whole column. */
type MovePosition = { afterItemId?: string; beforeItemId?: string };

type MoveContext = {
  previousBuckets: KanbanBucketInitial[];
  /** Set when the card lands in an open status but an automatic column still gathers it: it shows there, with the new status. */
  gatheredBy: SpaceVirtualColumnKind | null;
  targetLabel: string;
  sourceBucketKey: string;
  targetBucketKey: string;
  targetColumnId: string;
  position: MovePosition;
  targetIndex: number;
  /** Sent only when the drop completes or reopens the item; a move that keeps the state needs no claim. */
  completion: ({ completed: boolean } & ClaimFields) | null;
};

/** Where a dragged column header lands: before the board column at this index, or at the end. */
type ColumnIntent = { index: number };

type TransferContext = {
  previousBuckets: KanbanBucketInitial[];
};

/** A column page; the first page of a filtered column also carries the column's unfiltered size. */
type KanbanPage = ItemListResult & { unfilteredTotal?: number };

const boardScrollMemory = new Map<string, { left: number; top: number }>();

/** A finger held this long on a card picks it up. */
const CARD_HOLD_MS = 300;
/** Movement that starts a drag; before the hold it makes the press a swipe that scrolls. */
const CARD_DRAG_DISTANCE = 6;

const virtualColumnIcon = { blocked: "ti-lock", overdue: "ti-alert-triangle" } as const;

/**
 * When a card's item happens, in the deadline's words so every card of a board says a day alike: an event's day and
 * hours ("Thu, Oct 15, 14:00–15:00", or its day and "All day"), or a task's deadline. Urgent and high priority stand
 * beside it as a word; low and medium say nothing a card needs and stay in the detail.
 */
const cardWhen = (entry: SpaceItem, dateConfig: DateContext | undefined, allDay: string) => {
  if (entry.startsAt && entry.endsAt) {
    if (entry.allDay) return `${formatDeadline(deadlineDayKey(entry.startsAt, dateConfig), dateConfig)}, ${allDay}`;
    return `${formatDeadline(entry.startsAt, dateConfig)}–${dates.formatTime(entry.endsAt, dateConfig)}`;
  }
  // a task's due date names its day only (design QA 01.12.: "Mon, Nov 30"); the time stands in the item's detail
  return entry.deadline ? formatDueDay(entry.deadline, dateConfig) : undefined;
};

/** A card's people as faces: whoever works on it first, then the others assigned, as the list's rows show them. */
const cardPeople = (item: SpaceItem) =>
  itemFaces(item).map((face) => ({
    name: face.name,
    image: face.userId && face.avatarHash ? cloudAvatarSource(face.userId, face.avatarHash) : undefined,
  }));

const buildItemUrl = (baseUrl: string, itemId: string) => {
  const sep = baseUrl.includes("?") ? "&" : "?";
  return `${baseUrl}${sep}item=${itemId}`;
};

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/**
 * Names the loaded card the moved card lands after, or before at the top of a column. The server
 * places it next to that card, so unloaded cards of a paged column cannot tie with or pass it.
 */
const movePosition = (items: SpaceItem[], insertIndex: number): MovePosition => {
  const after = items[insertIndex - 1];
  if (after) return { afterItemId: after.id };
  const before = items[insertIndex];
  return before ? { beforeItemId: before.id } : {};
};

/** Moves a card in or out of a column's counts; a card that matched the filter counts in both. */
const shiftTotals = (bucket: KanbanBucketInitial, delta: number) => ({
  total: Math.max(bucket.total + delta, 0),
  ...(bucket.unfilteredTotal === undefined ? {} : { unfilteredTotal: Math.max(bucket.unfilteredTotal + delta, 0) }),
});

/**
 * Kanban board with SSR-initialized buckets, drag/drop reordering and explicit per-column "load more".
 */
export default function KanbanBoard(props: Props) {
  const locale = useLocale();
  const t = useSpaceMessages();
  const toast = useToast();
  // The page's toaster outlives the board: a new filter or view mounts another one. A failure that arrives after this
  // board is gone shows nothing, and a "Try again" it showed before does nothing once it is gone, so a retry never
  // runs against a board that no longer exists.
  let gone = false;
  onCleanup(() => {
    gone = true;
  });
  /** A deed that failed: its reason, and "Try again", which runs it again while this board stands. */
  const retryToast = (message: string, retry: () => unknown) => {
    if (gone) return;
    toast(message, {
      status: "bad",
      retry: () => {
        if (!gone) return retry();
      },
    });
  };

  const cardMetaId = (itemId: string) => `spaces-kanban-card-meta-${props.spaceId}-${itemId}`;
  // The route mounts a new board for every snapshot, so one board keeps one filter for its lifetime.
  const filter = props.filter;
  const filtered = hasActiveFilters(filter);
  const virtualKinds = boardVirtualKinds(props.initialBuckets);
  // All subscribers receive the same invalidation object; each event gets one parallel probe per column.
  const liveProbes = new WeakMap<object, Promise<(boolean | null)[]>>();
  const probeColumns = (invalidation: object, itemId: string) => {
    let probes = liveProbes.get(invalidation);
    if (!probes) {
      probes = Promise.all(
        props.initialBuckets.map(async (bucket) => {
          try {
            const res = await apiClient[":id"].items.filter.$post({
              param: { id: props.spaceId },
              json: {
                ...kanbanBucketFilter({ bucket, virtualKinds, filter: defaultFilter, page: 1, pageSize: 1 }),
                itemIds: [itemId],
              },
            });
            if (!res.ok) return null;
            return (await res.json()).total > 0;
          } catch {
            return null;
          }
        }),
      );
      liveProbes.set(invalidation, probes);
    }
    return probes;
  };
  const bucketQueries = props.initialBuckets.map((initialBucket, bucketIndex) => {
    const source = `${props.spaceId}:${initialBucket.key}`;
    const initialPage: KanbanPage = {
      items: initialBucket.items,
      page: initialBucket.page,
      pageSize: props.pageSize,
      totalPages: initialBucket.totalPages,
      total: initialBucket.total,
      unfilteredTotal: initialBucket.unfilteredTotal,
    };
    const loadColumnPage = async (pageFilter: FilterState, page: number, pageSize: number, abortSignal: AbortSignal) => {
      const res = await apiClient[":id"].items.filter.$post(
        {
          param: { id: props.spaceId },
          json: kanbanBucketFilter({ bucket: initialBucket, virtualKinds, filter: pageFilter, page, pageSize }),
        },
        { init: { signal: abortSignal } },
      );
      if (!res.ok) throw new Error(await readResponseError(res, t.loadItemsFailed));
      const result = await res.json();
      if (result.page !== page) throw new Error(t.invalidKanbanPage);
      return result;
    };
    const pages = query.createInfinite<string, KanbanPage, number, { cursor: string | null }>({
      source: () => source,
      initial: { source, pages: [initialPage] },
      loadPage: async (_source, { cursor, abortSignal }) => {
        const page = cursor ?? 1;
        if (!filtered || page > 1) return loadColumnPage(filter, page, props.pageSize, abortSignal);
        const [result, unfiltered] = await Promise.all([
          loadColumnPage(filter, page, props.pageSize, abortSignal),
          loadColumnPage(defaultFilter, 1, 1, abortSignal),
        ]);
        return { ...result, unfilteredTotal: unfiltered.total };
      },
      getNextCursor: (page) => (page.page < page.totalPages ? page.page + 1 : null),
      subscribe: ({ invalidate }) =>
        subscribeToSpacesDataInvalidation(["view"], async (invalidation) => {
          if (invalidation.itemId === null) return invalidate(invalidation);
          const loadedPages = pages.pages();
          const probes = await probeColumns(invalidation, invalidation.itemId);
          if (shouldReloadKanbanColumn({ itemId: invalidation.itemId, pages: loadedPages, probe: probes[bucketIndex] ?? null })) {
            await invalidate(invalidation);
          }
        }),
    });
    return { initialBucket, pages };
  });
  const canonicalBuckets = () =>
    bucketQueries.map(({ initialBucket, pages }) => {
      const pageList = pages.pages();
      const lastPage = pageList.at(-1);
      const seen = new Set<string>();
      const items = pageList
        .flatMap((page) => page.items)
        .filter((item) => {
          if (seen.has(item.id)) return false;
          seen.add(item.id);
          return true;
        });
      const unfilteredTotal = pageList[0]?.unfilteredTotal ?? initialBucket.unfilteredTotal;
      return {
        ...initialBucket,
        items,
        page: lastPage?.page ?? initialBucket.page,
        totalPages: lastPage?.totalPages ?? initialBucket.totalPages,
        total: lastPage?.total ?? initialBucket.total,
        ...(unfilteredTotal === undefined ? {} : { unfilteredTotal }),
      };
    });
  const [optimisticBuckets, setOptimisticBuckets] = createSignal<KanbanBucketInitial[] | null>(null);
  // A column order this person just chose; the next snapshot mounts a new board with the stored order.
  const [columnOrder, setColumnOrder] = createSignal<string[] | null>(null);
  const inColumnOrder = (list: KanbanBucketInitial[]) => {
    const order = columnOrder();
    return order ? [...list].sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key)) : list;
  };
  /**
   * A column a confirmed move drew that its reads do not show yet: the card is still missing where it landed, or still
   * there where it left (another filter, a page that moved on). It keeps the drawn column until a read shows the move;
   * every other column shows its reads, also changes of other people (#1388).
   */
  type HeldColumn = { bucket: KanbanBucketInitial; itemId: string; holds: boolean };
  const [heldColumns, setHeldColumns] = createSignal<ReadonlyMap<string, HeldColumn>>(new Map());
  /** Whether a column's read shows the move: the card where it landed, and gone where it left. */
  const showsMove = (read: KanbanBucketInitial, held: Pick<HeldColumn, "itemId" | "holds">) =>
    read.items.some((item) => item.id === held.itemId) === held.holds;
  const shownBuckets = () => {
    const held = heldColumns();
    const read = canonicalBuckets();
    return held.size === 0 ? read : read.map((bucket) => held.get(bucket.key)?.bucket ?? bucket);
  };
  // A read that shows the move releases its column.
  createEffect(() => {
    const held = heldColumns();
    if (held.size === 0) return;
    const reads = canonicalBuckets();
    const still = new Map(
      [...held].filter(([key, column]) => {
        const read = reads.find((bucket) => bucket.key === key);
        return read !== undefined && !showsMove(read, column);
      }),
    );
    if (still.size < held.size) setHeldColumns(still);
  });
  const buckets = () => inColumnOrder(optimisticBuckets() ?? shownBuckets());
  const bucketKeys = createMemo(() => buckets().map((bucket) => bucket.key));
  const setBuckets = (update: KanbanBucketInitial[] | ((current: KanbanBucketInitial[]) => KanbanBucketInitial[])) =>
    setOptimisticBuckets((current) => (typeof update === "function" ? update(current ?? shownBuckets()) : update));
  /** The board shows the columns Spaces holds, none of them drawn. */
  const showReads = () => {
    setHeldColumns(new Map());
    setOptimisticBuckets(null);
  };
  const [movingItemId, setMovingItemId] = createSignal<string | null>(null);
  const [selectedItemId, setSelectedItemId] = createSignal<string | null>(props.selectedItemId ?? null);
  let boardScrollContainer: HTMLDivElement | undefined;
  createEffect(() => {
    setSelectedItemId(props.selectedItemId ?? null);
  });

  const getBucketByKey = (bucketKey: string) => buckets().find((bucket) => bucket.key === bucketKey) ?? null;
  /** Writers see the Wormholes section after the last column, one board gap further right. */
  const showWormholes = () => props.canWrite && props.wormholes.length > 0;
  const getWormholeById = (wormholeId: string) => props.wormholes.find((wormhole) => wormhole.id === wormholeId) ?? null;
  const withViewTransition = (update: () => void) => {
    if (typeof document === "undefined") {
      update();
      return;
    }
    const doc = document as Document & {
      startViewTransition?: (callback: () => void) => { ready?: Promise<unknown>; finished?: Promise<unknown> } | undefined;
    };
    if (!doc.startViewTransition) {
      update();
      return;
    }
    const transition = doc.startViewTransition(() => {
      update();
    });
    // A newer transition skips this one (AbortError), or a hidden page cannot animate (InvalidStateError): then only the
    // animation is lost, `ready` rejects, and the update still runs. Any other error, such as a failing update, stays
    // loud; `finished` rejects only then and is left alone.
    void transition?.ready?.catch((error: unknown) => {
      if (error instanceof DOMException && (error.name === "AbortError" || error.name === "InvalidStateError")) return;
      throw error;
    });
  };
  const boardScrollKey = () => `spaces-kanban-board-${props.spaceId}`;
  const rememberBoardScroll = () => {
    if (!boardScrollContainer) return;
    boardScrollMemory.set(boardScrollKey(), {
      left: boardScrollContainer.scrollLeft,
      top: boardScrollContainer.scrollTop,
    });
  };
  const restoreBoardScroll = (position = boardScrollMemory.get(boardScrollKey())) => {
    if (!boardScrollContainer || !position) return;
    boardScrollContainer.scrollLeft = position.left;
    boardScrollContainer.scrollTop = position.top;
  };
  const withBoardScrollPreserved = (update: () => void) => {
    const position = {
      left: boardScrollContainer?.scrollLeft ?? 0,
      top: boardScrollContainer?.scrollTop ?? 0,
    };
    boardScrollMemory.set(boardScrollKey(), position);
    update();
    requestAnimationFrame(() => {
      restoreBoardScroll(position);
      requestAnimationFrame(() => restoreBoardScroll(position));
    });
  };
  const resolveTargetColumnId = (bucket: KanbanBucketInitial) => {
    return bucket.columnId;
  };

  const findItemLocation = (itemId: string) => {
    for (const bucket of buckets()) {
      const index = bucket.items.findIndex((item) => item.id === itemId);
      if (index >= 0) {
        return {
          bucket,
          index,
          item: bucket.items[index]!,
        };
      }
    }
    return null;
  };

  const resolveMoveTargets = (params: { itemId: string; bucketKey: string }) => {
    const source = findItemLocation(params.itemId);
    const targetBucket = getBucketByKey(params.bucketKey);
    if (!source || !targetBucket) {
      return null;
    }
    return { source, targetBucket };
  };

  const normalizeTargetIndex = (params: {
    sourceBucketKey: string;
    sourceIndex: number;
    targetBucketKey: string;
    targetBucketLength: number;
    rawIndex: number;
  }) => {
    let targetIndex = clamp(params.rawIndex, 0, params.targetBucketLength);
    if (params.sourceBucketKey === params.targetBucketKey && params.sourceIndex < targetIndex) {
      targetIndex -= 1;
    }
    const maxIndex =
      params.sourceBucketKey === params.targetBucketKey ? Math.max(0, params.targetBucketLength - 1) : params.targetBucketLength;
    return clamp(targetIndex, 0, maxIndex);
  };

  const isNoOpMove = (itemId: string, intent: DropIntent) => {
    if (intent.kind !== "column") return false;
    const resolved = resolveMoveTargets({ itemId, bucketKey: intent.bucketKey });
    if (!resolved) return true;
    const targetIndex = normalizeTargetIndex({
      sourceBucketKey: resolved.source.bucket.key,
      sourceIndex: resolved.source.index,
      targetBucketKey: resolved.targetBucket.key,
      targetBucketLength: resolved.targetBucket.items.length,
      rawIndex: intent.rawInsertIndex,
    });
    return resolved.source.bucket.key === resolved.targetBucket.key && resolved.source.index === targetIndex;
  };

  const buildDropIntent = (ctx: DndBuildIntentContext<DragMeta, DropMeta, DropIntent>) => {
    if (!ctx.over) return null;

    if (ctx.over.meta.kind === "wormhole") {
      const source = findItemLocation(ctx.active.meta.itemId);
      if (!source || !canTransferThroughWormhole(source.item)) return null;
      return { kind: "wormhole" as const, wormholeId: ctx.over.meta.wormholeId };
    }

    let rawIndex: number;
    if (ctx.over.meta.kind === "item") {
      rawIndex = ctx.pointer.y <= ctx.over.rect.top + ctx.over.rect.height / 2 ? ctx.over.meta.index : ctx.over.meta.index + 1;
    } else {
      // Pointer is somewhere in the column body; locate insert index from card rects.
      const cards = ctx.over.element.querySelectorAll<HTMLElement>("[data-card-index]");
      rawIndex = cards.length;
      for (let i = 0; i < cards.length; i++) {
        const r = cards[i]!.getBoundingClientRect();
        if (ctx.pointer.y < r.top + r.height / 2) {
          rawIndex = i;
          break;
        }
      }
    }

    return columnDropIntent(ctx.active.meta.itemId, ctx.over.meta.bucketKey, rawIndex);
  };

  /** A card dropped into the gap at `rawIndex` of a column, by the same rules for the pointer and the keyboard. */
  const columnDropIntent = (itemId: string, bucketKey: string, rawIndex: number): DropIntent | null => {
    const resolved = resolveMoveTargets({ itemId, bucketKey });
    if (!resolved) return null;

    if (!resolveTargetColumnId(resolved.targetBucket)) {
      return null;
    }
    // A card from an automatic column over the open status it already has would change nothing.
    if (
      resolved.source.bucket.kind !== "column" &&
      !resolved.targetBucket.isDone &&
      resolved.source.item.columnId === resolved.targetBucket.columnId
    ) {
      return null;
    }

    const targetIndex = normalizeTargetIndex({
      sourceBucketKey: resolved.source.bucket.key,
      sourceIndex: resolved.source.index,
      targetBucketKey: resolved.targetBucket.key,
      targetBucketLength: resolved.targetBucket.items.length,
      rawIndex,
    });
    const unchanged = resolved.source.bucket.key === resolved.targetBucket.key && resolved.source.index === targetIndex;

    return {
      kind: "column" as const,
      bucketKey: resolved.targetBucket.key,
      rawInsertIndex: rawIndex,
      indicatorIndex: unchanged ? null : clamp(rawIndex, 0, resolved.targetBucket.items.length),
    };
  };

  const describeDroppable = (over: DndDroppableSnapshot<DropMeta> | null) => {
    if (!over) return t.noTarget;
    if (over.meta.kind === "wormhole") {
      const target = getWormholeById(over.meta.wormholeId)?.target;
      return target ? t.wormholeTarget({ space: target.spaceName, column: target.columnName }) : t.unavailableWormhole;
    }
    const bucket = getBucketByKey(over.meta.bucketKey);
    if (!bucket) return t.unknownTarget;
    return bucket.kind === "column" ? t.columnTarget({ column: bucket.label }) : t.virtualColumnTarget({ column: bucket.label });
  };

  const describeActiveItem = (active: DndDraggableSnapshot<DragMeta>) => {
    const location = findItemLocation(active.meta.itemId);
    return location?.item.title ?? t.genericItem;
  };

  /** The automatic column under a dragged card that came from elsewhere: it takes no drop and says so. */
  const refusingBucket = (itemId: string, over: DndDroppableSnapshot<DropMeta> | null) => {
    if (!over || over.meta.kind === "wormhole") return null;
    const bucket = getBucketByKey(over.meta.bucketKey);
    if (!bucket || bucket.kind === "column") return null;
    return findItemLocation(itemId)?.bucket.key === bucket.key ? null : bucket;
  };
  const [refusingBucketKey, setRefusingBucketKey] = createSignal<string | null>(null);
  // The controller clears its intent before it announces a drop, so the board keeps the last one.
  let cardIntent: DropIntent | null = null;
  const boardDnd = dnd.create<DragMeta, DropMeta, DropIntent>({
    activationDistance: CARD_DRAG_DISTANCE,
    buildIntent: buildDropIntent,
    onDragStart: () => {
      cardIntent = null;
      cancelKeyboardMove();
      // The drag preview is a copy of the card on the body, outside the page's v2 scope; it takes the scope, so the
      // card's v2 parts (its urgency, its claim) keep their look while it floats.
      document.body.querySelector(':scope > .sp-kc[aria-hidden="true"]')?.classList.add("k2-ui");
    },
    onDragOver: ({ active, over, intent }) => {
      cardIntent = intent;
      setRefusingBucketKey(refusingBucket(active.meta.itemId, over)?.key ?? null);
    },
    onCancel: () => setRefusingBucketKey(null),
    announcements: {
      dragStart: (active) => t.dragPickedUp({ item: describeActiveItem(active) }),
      dragOver: (_active, over) => describeDroppable(over),
      drop: (active, over) => {
        const item = describeActiveItem(active);
        if (cardIntent && !isNoOpMove(active.meta.itemId, cardIntent)) return t.dragDropped({ item, target: describeDroppable(over) });
        const refusing = refusingBucket(active.meta.itemId, over);
        return refusing ? t.dragRefused({ item, column: refusing.label }) : t.dragNotMoved({ item });
      },
      cancel: (active) => t.dragCancelled({ item: describeActiveItem(active) }),
    },
    onDrop: ({ active, intent }) => {
      setRefusingBucketKey(null);
      if (!intent || movingItemId() || moveMutation.loading() || transferMutation.loading()) return;
      if (intent.kind === "wormhole") {
        void dropOnWormhole(active.meta.itemId, intent.wormholeId);
        return;
      }
      if (isNoOpMove(active.meta.itemId, intent)) return;
      void dropCard(active.meta.itemId, intent);
    },
  });

  onMount(() => {
    onCleanup(subscribeToSpacesDetailStep(kanbanCards, (card) => setSelectedItemId(card.dataset.itemId ?? null)));
    requestAnimationFrame(() => restoreBoardScroll());
    boardScrollContainer?.addEventListener("scroll", rememberBoardScroll, { passive: true });
    setSelectedItemId(getDetailItemFromUrl());
    const unsubscribe = subscribeToDetailSelection(({ itemId }) => {
      setSelectedItemId(itemId);
    });
    onCleanup(() => {
      boardScrollContainer?.removeEventListener("scroll", rememberBoardScroll);
      unsubscribe();
    });
  });

  /**
   * Reconciles after a confirmed write: once the refresh has loaded, the board shows the columns as Spaces holds them,
   * so later reloads show too, unless a newer write is under way or confirmed meanwhile: its own refresh releases its
   * columns. A moved card's columns whose reads do not show the move yet stay as drawn (`heldColumns`). A failed
   * refresh says the change was saved and retries the refresh.
   */
  let confirmedWrites = 0;
  const refreshBoard = (failure: string, moved?: { itemId: string; sourceKey: string; landingKey: string }): void => {
    const write = ++confirmedWrites;
    void invalidateSpacesData(["view"])
      .then(() => {
        if (write !== confirmedWrites || movingItemId()) return;
        const drawn = optimisticBuckets();
        if (!drawn) return;
        const held = new Map(heldColumns());
        if (moved) {
          const reads = canonicalBuckets();
          // one expectation per column, the landing last: a move within one column holds the card there
          const expected = new Map([
            [moved.sourceKey, false],
            [moved.landingKey, true],
          ]);
          for (const [key, holds] of expected) {
            const read = reads.find((bucket) => bucket.key === key);
            const bucket = drawn.find((entry) => entry.key === key);
            if (read && bucket && !showsMove(read, { itemId: moved.itemId, holds })) held.set(key, { bucket, itemId: moved.itemId, holds });
          }
        }
        withBoardScrollPreserved(() => {
          setHeldColumns(held);
          setOptimisticBuckets(null);
        });
      })
      .catch(() => retryToast(failure, () => refreshBoard(failure, moved)));
  };
  const refreshWorkspace = (failure: string): void =>
    void invalidateSpacesData().catch(() => retryToast(failure, () => refreshWorkspace(failure)));

  // ---- Column order: people who may change the statuses reorder the board for everyone. ----
  const [columnAnnouncement, setColumnAnnouncement] = createSignal("");
  type ColumnMove = { keys: string[]; movedKey: string };
  const reorderColumnsMutation = mutations.create<void, ColumnMove, ColumnMove & { previous: string[] | null }>({
    onBefore: (move) => {
      const previous = columnOrder();
      setColumnOrder(move.keys);
      return { ...move, previous };
    },
    mutation: async ({ keys }) => {
      const columnIds = keys.map((key) => {
        const bucket = getBucketByKey(key)!;
        return bucket.kind === "column" ? bucket.columnId! : bucket.kind;
      });
      const response = await apiClient[":id"].columns.order.$put({ param: { id: props.spaceId }, json: { columnIds } });
      if (!response.ok) throw new Error(await readResponseError(response, t.reorderStatusesFailed));
    },
    onSuccess: (_result, context) => {
      const bucket = context && getBucketByKey(context.movedKey);
      if (!context || !bucket) return;
      setColumnAnnouncement(
        t.columnMoved({ column: bucket.label, position: context.keys.indexOf(context.movedKey) + 1, count: context.keys.length }),
      );
    },
    onError: (error, context) => {
      setColumnOrder(context?.previous ?? null);
      toast(error.message, { status: "bad" });
    },
  });
  /** Moves a column so it sits before the column now at `insertIndex`, or last. */
  const moveColumn = (key: string, insertIndex: number) => {
    if (!props.canWrite || reorderColumnsMutation.loading()) return;
    const keys = buckets().map((bucket) => bucket.key);
    const from = keys.indexOf(key);
    const to = insertIndex > from ? insertIndex - 1 : insertIndex;
    if (from < 0 || to === from || to < 0 || to >= keys.length) return;
    keys.splice(from, 1);
    keys.splice(to, 0, key);
    void reorderColumnsMutation.mutate({ keys, movedKey: key });
  };
  const bucketLabel = (key: string) => getBucketByKey(key)?.label ?? t.unknownTarget;
  // As for cards: the intent is already cleared when the controller announces the drop.
  let columnIntent: ColumnIntent | null = null;
  const columnDnd = dnd.create<{ bucketKey: string }, { bucketKey: string }, ColumnIntent>({
    isSameIntent: (a, b) => a?.index === b?.index,
    onDragStart: () => {
      columnIntent = null;
    },
    onDragOver: ({ intent }) => {
      columnIntent = intent;
    },
    buildIntent: ({ active, over, pointer }) => {
      if (!over) return null;
      const keys = buckets().map((bucket) => bucket.key);
      const overIndex = keys.indexOf(over.meta.bucketKey);
      const index = pointer.x < over.rect.left + over.rect.width / 2 ? overIndex : overIndex + 1;
      const from = keys.indexOf(active.meta.bucketKey);
      return overIndex < 0 || index === from || index === from + 1 ? null : { index };
    },
    announcements: {
      dragStart: (active) => t.columnPickedUp({ column: bucketLabel(active.meta.bucketKey) }),
      dragOver: (_active, over) => (over ? t.columnTarget({ column: bucketLabel(over.meta.bucketKey) }) : t.noTarget),
      // A real move is announced once it is saved.
      drop: (active): string => (columnIntent ? "" : t.columnMoveCancelled({ column: bucketLabel(active.meta.bucketKey) })),
      cancel: (active) => t.columnMoveCancelled({ column: bucketLabel(active.meta.bucketKey) }),
    },
    onDrop: ({ active, intent }) => {
      if (intent) moveColumn(active.meta.bucketKey, intent.index);
    },
  });
  const columnIndicatorIndex = () => (columnDnd.isDragging() ? (columnDnd.intent()?.index ?? null) : null);
  const focusColumnMenu = (key: string) =>
    requestAnimationFrame(() =>
      boardScrollContainer
        ?.querySelector<HTMLElement>(`[data-spaces-kanban-column-menu="${CSS.escape(key)}"] button`)
        ?.focus({ preventScroll: true }),
    );

  /** The automatic column that shows an item on this board, by the server's rule: Blocked first, then Overdue. */
  const gatheringKind = (item: SpaceItem): SpaceVirtualColumnKind | null => {
    if (item.completedAt) return null;
    if (virtualKinds.has("blocked") && item.activeBlockerCount > 0) return "blocked";
    return virtualKinds.has("overdue") && isTaskOverdue(item, props.dateConfig) ? "overdue" : null;
  };
  /**
   * Where a card joins an automatic column, in the order that column's read gives: Overdue by urgency, then due date
   * (`urgencyOrder`); Blocked by status.
   */
  const gatheredIndex = (bucket: KanbanBucketInitial, card: SpaceItem) => {
    const order = urgencyOrder(props.dateConfig);
    const statusIndex = (id: string) => props.columns.findIndex((column) => column.id === id);
    const status = statusIndex(card.columnId);
    const next = bucket.items.findIndex((item) =>
      bucket.kind === "overdue" ? order(card, item) < 0 : statusIndex(item.columnId) > status,
    );
    return next < 0 ? bucket.items.length : next;
  };

  const moveMutation = mutations.create<SpaceItem, { itemId: string; intent: DropIntent; claim: ClaimFields }, MoveContext>({
    onBefore: ({ itemId, intent, claim }) => {
      if (intent.kind !== "column") throw new Error(t.invalidColumnTarget);
      const previousBuckets = buckets();
      const resolved = resolveMoveTargets({
        itemId,
        bucketKey: intent.bucketKey,
      });
      if (!resolved) throw new Error(t.unresolvedDropTarget);

      const targetIndex = normalizeTargetIndex({
        sourceBucketKey: resolved.source.bucket.key,
        sourceIndex: resolved.source.index,
        targetBucketKey: resolved.targetBucket.key,
        targetBucketLength: resolved.targetBucket.items.length,
        rawIndex: intent.rawInsertIndex,
      });

      const targetColumnId = resolveTargetColumnId(resolved.targetBucket);
      if (!targetColumnId) {
        throw new Error(t.targetColumnUnavailable);
      }

      const targetItemsWithoutSource = resolved.targetBucket.items.filter((item) => item.id !== itemId);
      const targetIndexClamped = clamp(targetIndex, 0, targetItemsWithoutSource.length);
      const changesCompletion = resolved.targetBucket.isDone !== Boolean(resolved.source.item.completedAt);
      const optimisticUpdated: SpaceItem = {
        ...resolved.source.item,
        columnId: targetColumnId,
        completedAt: changesCompletion
          ? resolved.targetBucket.isDone
            ? new Date().toISOString()
            : null
          : resolved.source.item.completedAt,
      };
      // Only completion ends blocked or overdue, so a card that lands in an open status shows under the
      // automatic column that still gathers it: one dragged out of it stays in place, one reopened from a
      // done status goes there.
      const sourceBucket = resolved.source.bucket;
      const gatheredBy = gatheringKind(optimisticUpdated);
      const landing = (gatheredBy && buckets().find((bucket) => bucket.kind === gatheredBy)) || resolved.targetBucket;
      const landingIndex =
        landing.key === resolved.targetBucket.key
          ? targetIndexClamped
          : landing.key === sourceBucket.key
            ? resolved.source.index
            : gatheredIndex(landing, optimisticUpdated);

      withBoardScrollPreserved(() => {
        withViewTransition(() => {
          setBuckets((current) =>
            current.map((bucket) => {
              const hadItem = bucket.items.some((item) => item.id === itemId);
              const nextItems = bucket.items.filter((item) => item.id !== itemId);
              let delta = hadItem ? -1 : 0;

              if (bucket.key === landing.key) {
                nextItems.splice(landingIndex, 0, optimisticUpdated);
                delta += 1;
              }

              return { ...bucket, items: nextItems, ...shiftTotals(bucket, delta) };
            }),
          );
        });
      });

      setMovingItemId(itemId);
      return {
        previousBuckets,
        gatheredBy: landing.key === resolved.targetBucket.key ? null : gatheredBy,
        targetLabel: resolved.targetBucket.label,
        sourceBucketKey: sourceBucket.key,
        targetBucketKey: landing.key,
        targetColumnId,
        // A folded column shows no cards to land next to; without a position the server puts the card at
        // the top of the whole column, above cards an active filter hides.
        position: props.folded.has(resolved.targetBucket.key) ? {} : movePosition(targetItemsWithoutSource, targetIndexClamped),
        targetIndex: landingIndex,
        completion: changesCompletion ? { completed: resolved.targetBucket.isDone, ...claim } : null,
      };
    },
    mutation: async (vars, ctx) => {
      const moveRes = await apiClient[":id"].items[":itemId"].move.$post({
        param: { id: props.spaceId, itemId: vars.itemId },
        json: { columnId: ctx.targetColumnId, ...ctx.position, ...ctx.completion },
      });
      if (!moveRes.ok) {
        throw new Error(await readResponseError(moveRes, t.moveFailed));
      }
      return (await moveRes.json()) as SpaceItem;
    },
    onSuccess: (updated, ctx) => {
      withBoardScrollPreserved(() => {
        // The transition can run its update after the refresh below has loaded and released the board's columns;
        // those already show the move as Spaces stored it, so only columns still drawn take the stored card.
        withViewTransition(() => {
          setOptimisticBuckets((current) => {
            return (
              current &&
              current.map((bucket) => {
                const hadItem = bucket.items.some((item) => item.id === updated.id);
                const nextItems = bucket.items.filter((item) => item.id !== updated.id);
                let delta = hadItem ? -1 : 0;

                if (bucket.key === ctx?.targetBucketKey) {
                  const insertIndex = clamp(ctx.targetIndex, 0, nextItems.length);
                  nextItems.splice(insertIndex, 0, updated);
                  delta += 1;
                }

                return { ...bucket, items: nextItems, ...shiftTotals(bucket, delta) };
              })
            );
          });
        });
      });
      if (ctx?.gatheredBy) {
        toast(
          ctx.gatheredBy === "blocked"
            ? t.movedStaysBlocked({ status: ctx.targetLabel })
            : t.movedStaysOverdue({ status: ctx.targetLabel }),
        );
      }
      refreshBoard(
        t.moveRefreshFailed,
        ctx ? { itemId: updated.id, sourceKey: ctx.sourceBucketKey, landingKey: ctx.targetBucketKey } : undefined,
      );
    },
    onError: (error, ctx) => {
      if (ctx) {
        // Show the columns Spaces holds rather than the board from before the drop: that board can
        // still show a neighbor someone else moved or deleted, and every retry would name it again.
        // The refresh is best effort; the failed move is the error to report.
        withBoardScrollPreserved(() => {
          withViewTransition(showReads);
        });
        void invalidateSpacesData(["view"]).catch(() => undefined);
      }
      toast(error.message, { status: "bad" });
    },
    onAbort: (ctx) => {
      if (ctx?.previousBuckets) setBuckets(ctx.previousBuckets);
    },
    onFinally: () => setMovingItemId(null),
  });

  /**
   * A drop that completes or reopens a task someone else claimed asks once to take the claim over. Declining leaves the
   * card where it was, as after any drop that changes nothing: the board only moves it once the move is under way.
   */
  const dropCard = async (itemId: string, intent: DropIntent, onMove?: () => void) => {
    const resolved = intent.kind === "column" ? resolveMoveTargets({ itemId, bucketKey: intent.bucketKey }) : null;
    const completed = resolved?.targetBucket.isDone ?? false;
    const claim =
      resolved && completed !== Boolean(resolved.source.item.completedAt)
        ? await resolveCompletionClaim(resolved.source.item.claim, props.currentUserId, completed, t)
        : {};
    if (!claim || movingItemId() || moveMutation.loading() || transferMutation.loading()) return;
    onMove?.();
    await moveMutation.mutate({ itemId, intent, claim });
  };

  /** A transfer ends the claim: the holder's own ends without a question, someone else's is taken over after one. */
  const dropOnWormhole = async (itemId: string, wormholeId: string) => {
    const claim = await resolveTransferClaim(findItemLocation(itemId)?.item.claim, props.currentUserId, t);
    if (!claim || movingItemId() || moveMutation.loading() || transferMutation.loading()) return;
    await transferMutation.mutate({ itemId, wormholeId, claim });
  };

  // ---- Touch pick-up: a finger held on a card's body lifts it, as on iPadOS; one that moves first scrolls the board.
  // The board owns the hold: dnd's touch delay is one for the whole controller, so the grip would wait as long, and dnd
  // starts a drag only on movement, which the browser would already take for a scroll. A mouse or pen keeps to the
  // grip, because dnd captures the pointer at the press, and a click on the card would then no longer open it.
  const cardDragDisabled = () => !props.canWrite || moveMutation.loading() || transferMutation.loading();
  const [heldItemId, setHeldItemId] = createSignal<string | null>(null);
  let endCardPress: ((card: HTMLElement) => void) | undefined;
  onMount(() => {
    const board = boardScrollContainer;
    if (!board) return;
    let press: {
      pointerId: number;
      itemId: string;
      link: HTMLAnchorElement;
      startX: number;
      startY: number;
      held: boolean;
    } | null = null;
    let holdTimer: ReturnType<typeof setTimeout> | undefined;
    let suppressNextClick = false;
    const endPress = () => {
      if (press?.held) suppressNextClick = true;
      clearTimeout(holdTimer);
      press?.link.removeAttribute("data-spaces-kanban-touch-press");
      press = null;
      setHeldItemId(null);
      window.removeEventListener("pointermove", movePress, true);
      window.removeEventListener("pointerup", releasePress, true);
      window.removeEventListener("pointercancel", releasePress, true);
    };
    endCardPress = (card) => {
      if (press && card.contains(press.link)) endPress();
    };
    const movePress = (event: PointerEvent) => {
      if (!press || event.pointerId !== press.pointerId || press.held) return;
      if (Math.hypot(event.clientX - press.startX, event.clientY - press.startY) < CARD_DRAG_DISTANCE) return;
      endPress();
      // Clear stdlib's pending press before its shorter touch delay can turn a swipe into a drag.
      if (!boardDnd.isDragging()) boardDnd.cancel();
    };
    const releasePress = (event: PointerEvent) => {
      if (event.pointerId === press?.pointerId) endPress();
    };
    const startPress = (event: PointerEvent) => {
      suppressNextClick = false;
      if (event.pointerType !== "touch" || !event.isPrimary || event.button !== 0 || cardDragDisabled() || boardDnd.isDragging()) return;
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("[data-spaces-kanban-card]") : null;
      const itemId = link?.dataset.itemId;
      if (!link || !board.contains(link) || !itemId) return;
      endPress();
      link.setAttribute("data-spaces-kanban-touch-press", "");
      press = { pointerId: event.pointerId, itemId, link, startX: event.clientX, startY: event.clientY, held: false };
      holdTimer = setTimeout(() => {
        if (!press) return;
        press.held = true;
        setHeldItemId(press.itemId);
      }, CARD_HOLD_MS);
      window.addEventListener("pointermove", movePress, true);
      window.addEventListener("pointerup", releasePress, true);
      window.addEventListener("pointercancel", releasePress, true);
    };
    const preventHeldScroll = (event: TouchEvent) => {
      if (press?.held) event.preventDefault();
    };
    const suppressHeldClick = (event: MouseEvent) => {
      if (!suppressNextClick || event.detail === 0) return;
      event.preventDefault();
      event.stopPropagation();
      suppressNextClick = false;
    };
    const preventTouchMenu = (event: MouseEvent) => {
      if (press) event.preventDefault();
    };
    board.addEventListener("pointerdown", startPress, true);
    // This must exist before the press, when the browser decides whether the gesture may scroll.
    board.addEventListener("touchmove", preventHeldScroll, { passive: false });
    board.addEventListener("click", suppressHeldClick, true);
    board.addEventListener("contextmenu", preventTouchMenu, true);
    onCleanup(() => {
      endPress();
      endCardPress = undefined;
      board.removeEventListener("pointerdown", startPress, true);
      board.removeEventListener("touchmove", preventHeldScroll);
      board.removeEventListener("click", suppressHeldClick, true);
      board.removeEventListener("contextmenu", preventTouchMenu, true);
    });
  });

  // ---- Keyboard move: Space or Enter on a grip picks the card up, the arrow keys move its slot, and the drop goes
  // through the pointer's rules. The board owns it, because the dnd keyboard mode steps through every card on the board.
  /** A card picked up from its grip, and the slot it would take: `position` is its index there once it has moved. */
  type KeyboardMove = { itemId: string; title: string; bucketKey: string; position: number };
  const [keyboardMove, setKeyboardMove] = createSignal<KeyboardMove | null>(null);
  /**
   * A keyboard drop takes the focus to the page: the grip turns into a spinner while the move saves, and the card moves
   * within its column or to another one. The card's grip takes the focus back, or, when the card went into a folded
   * column that shows no cards, that column's strip. The person's next focus change or click ends this, so a later
   * redraw never pulls the focus back.
   */
  /** `handedBack`: where a closing question put the focus instead, which is no place the person chose. */
  let dropFocus: { itemId: string; bucketKey: string; handedBack?: Element } | null = null;
  // The dropped card's own link counts too: a question the drop asked hands the focus back to the card when it closes,
  // and the card is drawn again while the move saves, so its grip still takes the focus after that.
  const isDropFocusTarget = (element: Element, focus: { itemId: string; bucketKey: string }) =>
    element.closest<HTMLElement>("[data-spaces-kanban-grip]")?.dataset.spacesKanbanGrip === focus.itemId ||
    element.closest<HTMLElement>("[data-spaces-kanban-card]")?.dataset.itemId === focus.itemId ||
    element.closest<HTMLElement>("[data-spaces-kanban-fold]")?.dataset.spacesKanbanFold === focus.bucketKey;
  const focusDropTarget = (focus: NonNullable<typeof dropFocus>) =>
    queueMicrotask(() => {
      // Only while focus fell to the page because the dropped card moved or its grip was drawn again.
      const active = document.activeElement;
      const focusLost = !active || active === document.body || active === focus.handedBack;
      if (dropFocus !== focus || !focusLost) return;
      const target =
        boardScrollContainer?.querySelector<HTMLElement>(`[data-spaces-kanban-grip="${CSS.escape(focus.itemId)}"]`) ??
        boardScrollContainer?.querySelector<HTMLElement>(
          `button[data-spaces-kanban-fold="${CSS.escape(focus.bucketKey)}"][aria-expanded="false"]`,
        );
      if (!target) return;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
  const restoreDropFocus = () => {
    if (dropFocus) focusDropTarget(dropFocus);
  };
  // Runs after each redraw that can take the focus: the optimistic move, which can come frames later inside a view
  // transition, the grip returning after the save, and the refresh.
  createEffect(on([buckets, movingItemId], restoreDropFocus));
  onMount(() => {
    const endDropFocus = () => {
      dropFocus = null;
    };
    document.addEventListener("pointerdown", endDropFocus, true);
    onCleanup(() => document.removeEventListener("pointerdown", endDropFocus, true));
  });
  /** The slots a column offers the card: one more than its cards, unless the card already counts among them. */
  const slotCount = (move: KeyboardMove, bucket: KanbanBucketInitial) =>
    bucket.items.length + (bucket.items.some((item) => item.id === move.itemId) ? 0 : 1);
  /** A folded column shows no cards to land between, so it takes the card at the top. */
  const lastPosition = (move: KeyboardMove, bucket: KanbanBucketInitial) =>
    props.folded.has(bucket.key) ? 0 : slotCount(move, bucket) - 1;
  const keyboardIntent = (move: KeyboardMove) => {
    const source = findItemLocation(move.itemId);
    if (!source) return null;
    // The column still shows the card in its old place, so a slot below that place is one gap further down.
    const rawIndex = source.bucket.key === move.bucketKey && move.position > source.index ? move.position + 1 : move.position;
    return columnDropIntent(move.itemId, move.bucketKey, rawIndex);
  };
  /** Where a pointer or keyboard drag would drop the card now; the drop line and the target column show it. Every drop line reads it. */
  const cardDropIntent = createMemo(() => {
    const move = keyboardMove();
    if (move) return keyboardIntent(move);
    return boardDnd.isDragging() ? boardDnd.intent() : null;
  });
  /**
   * `lead`: news that goes before the position in one sentence, such as the pick-up. The page says news that comes close
   * together as its last news only (v2 `announce`), so two calls would lose the first.
   */
  const showKeyboardMove = (move: KeyboardMove, lead?: string) => {
    setKeyboardMove(move);
    const bucket = getBucketByKey(move.bucketKey);
    const position = bucket && t.dragPosition({ column: bucket.label, position: move.position + 1, count: lastPosition(move, bucket) + 1 });
    const news = [lead, position].filter(Boolean).join(". ");
    if (news) announce(news);
    requestAnimationFrame(() =>
      (
        boardScrollContainer?.querySelector("[data-spaces-kanban-drop-indicator]") ??
        boardScrollContainer?.querySelector(`[data-spaces-kanban-column="${CSS.escape(move.bucketKey)}"]`)
      )?.scrollIntoView({ block: "nearest", inline: "nearest" }),
    );
  };
  const cancelKeyboardMove = () => {
    const move = keyboardMove();
    if (!move) return;
    setKeyboardMove(null);
    announce(t.dragCancelled({ item: move.title }));
  };
  // Changed columns, from a refresh or a card that left the board, take the slot's meaning away.
  createEffect(on(buckets, () => untrack(cancelKeyboardMove), { defer: true }));
  const dropKeyboardMove = (move: KeyboardMove) => {
    setKeyboardMove(null);
    const intent = keyboardIntent(move);
    const bucket = getBucketByKey(move.bucketKey);
    if (!intent || !bucket || isNoOpMove(move.itemId, intent)) {
      announce(t.dragNotMoved({ item: move.title }));
      return;
    }
    announce(t.dragDropped({ item: move.title, target: t.columnTarget({ column: bucket.label }) }));
    // Set once the claim question, if any, is answered: a click in it must not end the restore.
    void dropCard(move.itemId, intent, () => {
      dropFocus = { itemId: move.itemId, bucketKey: move.bucketKey };
    });
  };
  const handleGripKeyDown = (event: KeyboardEvent, itemId: string) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const move = keyboardMove();
    const grab = event.key === " " || event.key === "Enter";
    if (!move) {
      if (!grab || event.repeat || movingItemId() || moveMutation.loading() || transferMutation.loading()) return;
      const source = findItemLocation(itemId);
      if (!source) return;
      event.preventDefault();
      event.stopPropagation();
      dropFocus = null;
      showKeyboardMove(
        { itemId, title: source.item.title, bucketKey: source.bucket.key, position: source.index },
        t.dragPickedUp({ item: source.item.title }),
      );
      return;
    }
    if (event.key === "Escape" || grab) {
      // Handled here, so the workspace does not close the detail panel and the grip is not clicked.
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") cancelKeyboardMove();
      else if (!event.repeat) dropKeyboardMove(move);
      return;
    }
    const vertical = event.key === "ArrowUp" || event.key === "ArrowDown";
    if (!vertical && event.key !== "ArrowLeft" && event.key !== "ArrowRight") {
      // Single-key shortcuts such as J and K, which step the detail panel, wait until the card is dropped.
      if (event.key.length === 1) {
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const list = buckets();
    const current = list.find((bucket) => bucket.key === move.bucketKey);
    if (!current) return;
    if (vertical) {
      // An automatic column orders its cards itself; the card stays where it is and says so again.
      if (current.kind !== "column") {
        showKeyboardMove(move);
        return;
      }
      const position = clamp(move.position + (event.key === "ArrowUp" ? -1 : 1), 0, lastPosition(move, current));
      showKeyboardMove({ ...move, position });
      return;
    }
    // Automatic columns take no card from elsewhere, so the slot passes them.
    const offset = event.key === "ArrowLeft" ? -1 : 1;
    let index = list.indexOf(current) + offset;
    while (list[index] && list[index]!.kind !== "column") index += offset;
    const target = list[index];
    if (!target) {
      showKeyboardMove(move);
      return;
    }
    const next = { ...move, bucketKey: target.key };
    showKeyboardMove({ ...next, position: clamp(move.position, 0, lastPosition(next, target)) });
  };

  type Transfer = { itemId: string; wormholeId: string; claim: ClaimFields };
  const transferMutation = mutations.create<WormholeTransferResult, Transfer, TransferContext>({
    onBefore: ({ itemId }) => {
      const source = findItemLocation(itemId);
      if (!source) throw new Error(t.itemUnavailable);
      if (!canTransferThroughWormhole(source.item)) throw new Error(t.recurringWormholeBlocked);
      const previousBuckets = buckets();

      withBoardScrollPreserved(() => {
        withViewTransition(() => {
          setBuckets((current) =>
            current.map((bucket) => {
              const hadItem = bucket.items.some((item) => item.id === itemId);
              return hadItem ? { ...bucket, items: bucket.items.filter((item) => item.id !== itemId), ...shiftTotals(bucket, -1) } : bucket;
            }),
          );
        });
      });
      setMovingItemId(itemId);
      return { previousBuckets };
    },
    mutation: (vars, context) =>
      transferThroughWormhole({
        sourceSpaceId: props.spaceId,
        itemId: vars.itemId,
        wormholeId: vars.wormholeId,
        claim: vars.claim,
        signal: context.abortSignal,
        locale: locale(),
      }),
    onSuccess: (result) => {
      showWormholeTransferToast(result, toast, locale());
      refreshBoard(t.transferRefreshFailed);
      if (selectedItemId() === result.item.id) {
        requestSpacesRouteNavigation(props.baseUrl, { scroll: "preserve" });
      }
    },
    onError: (error, context) => {
      if (context?.previousBuckets) {
        withBoardScrollPreserved(() => {
          withViewTransition(() => setBuckets(context.previousBuckets));
        });
      }
      if (error.name !== "AbortError") toast(error.message, { status: "bad" });
    },
    onAbort: (context) => {
      if (context?.previousBuckets) setBuckets(context.previousBuckets);
    },
    onFinally: () => setMovingItemId(null),
  });

  const currentCard = (item: SpaceItem): SpaceItem => findItemLocation(item.id)?.item ?? item;
  const assignCardMutation = mutations.create<SpaceItem, SpaceItem, { item: SpaceItem }>({
    onBefore: (item) => ({ item }),
    mutation: async (item) => {
      if (item.assignees?.some((assignee) => assignee.kind === "user" && assignee.id === props.currentUserId)) return item;
      const response = await apiClient[":id"].items[":itemId"].$patch({
        param: { id: props.spaceId, itemId: item.id },
        json: { addAssigneeIds: [props.currentUserId] },
      });
      if (!response.ok) throw new Error(await readResponseError(response, t.assignToMeFailed));
      return response.json();
    },
    onSuccess: (item) => {
      const alreadyAssigned = findItemLocation(item.id)?.item.assignees?.some(
        (assignee) => assignee.kind === "user" && assignee.id === props.currentUserId,
      );
      setBuckets((current) =>
        current.map((bucket) => ({
          ...bucket,
          items: bucket.items.map((candidate) => (candidate.id === item.id ? item : candidate)),
        })),
      );
      const refocus = () => focusCard(kanbanCards().find((card) => card.dataset.itemId === item.id));
      queueMicrotask(refocus);
      // The card shows the new avatar; only an assignment that changed nothing needs a visible message. The command
      // came from a shortcut or the palette, so a screen reader is told what the card now shows.
      if (alreadyAssigned) {
        toast(t.alreadyAssignedToYou);
        return;
      }
      announce(t.assignedToYou);
      const refresh = (): void =>
        void invalidateSpacesData()
          .then(refocus)
          .catch(() => retryToast(t.itemRefreshFailed, refresh));
      refresh();
    },
    // Retry starts from the card as the board shows it now, so it cannot drop an assignee added in the meantime.
    onError: (error, context) => retryToast(error.message, () => context && assignCardMutation.mutate(currentCard(context.item))),
  });

  type CardCompletion = { item: SpaceItem; claim: ClaimFields };
  const completeCardMutation = mutations.create<SpaceItem, CardCompletion, CardCompletion>({
    onBefore: (vars) => vars,
    mutation: ({ item, claim }) => setItemCompleted({ spaceId: props.spaceId, itemId: item.id, completed: true, ...claim }, t.updateFailed),
    // The shortcut moves the card away from where the user acted, often out of view, so it is confirmed with Undo.
    onSuccess: (changed, context) => {
      showReads();
      refreshWorkspace(t.listRefreshFailed);
      if (context)
        confirmCompletion({ spaceId: props.spaceId, previous: context.item, changed, currentUserId: props.currentUserId }, t, toast);
    },
    onError: (error, context) =>
      retryToast(error.message, () => context && completeCardMutation.mutate({ ...context, item: currentCard(context.item) })),
  });

  const [claimingItemId, setClaimingItemId] = createSignal<string | null>(null);
  const claimCardMutation = mutations.create<string, SpaceItem>({
    onBefore: (item) => setClaimingItemId(item.id),
    mutation: async (item) => {
      const target = { spaceId: props.spaceId, itemId: item.id };
      if (item.claim) {
        await releaseTask(target, item.claim.id, t);
        return t.claimReleased;
      }
      await claimTask(target, t);
      return t.youAreOnIt;
    },
    onSuccess: (message) => {
      toast(message, { status: "ok" });
      refreshWorkspace(t.itemRefreshFailed);
    },
    onError: (error) => toast(error.message, { status: "bad" }),
    onFinally: () => setClaimingItemId(null),
  });

  const kanbanCards = () =>
    boardScrollContainer ? Array.from(boardScrollContainer.querySelectorAll<HTMLAnchorElement>("[data-spaces-kanban-card]")) : [];

  const focusCard = (card: HTMLAnchorElement | undefined) => {
    if (!card) return;
    card.focus({ preventScroll: true });
    card.scrollIntoView({ block: "nearest", inline: "nearest" });
  };

  const navigationTarget = () => {
    if (document.querySelector("dialog[open]")) return null;
    const target = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!target || !boardScrollContainer?.contains(target) || target.closest("button")) return null;
    return target;
  };

  const navigateCards = (direction: "up" | "down" | "left" | "right") => {
    const target = navigationTarget();
    if (!target) return;
    const cards = kanbanCards();
    const current = target?.closest<HTMLAnchorElement>("[data-spaces-kanban-card]") ?? null;
    if (!current) {
      focusCard(cards[0]);
      return;
    }
    const bucketKey = current.dataset.bucketKey;
    const sameBucket = cards.filter((card) => card.dataset.bucketKey === bucketKey);
    const currentIndex = sameBucket.indexOf(current);
    if (direction === "up" || direction === "down") {
      const offset = direction === "up" ? -1 : 1;
      focusCard(sameBucket[clamp(currentIndex + offset, 0, sameBucket.length - 1)]);
      return;
    }
    const bucketKeys = buckets().map((bucket) => bucket.key);
    const offset = direction === "left" ? -1 : 1;
    let bucketIndex = bucketKeys.indexOf(bucketKey ?? "") + offset;
    while (bucketIndex >= 0 && bucketIndex < bucketKeys.length) {
      const targetBucket = cards.filter((card) => card.dataset.bucketKey === bucketKeys[bucketIndex]);
      if (targetBucket.length > 0) {
        focusCard(targetBucket[clamp(currentIndex, 0, targetBucket.length - 1)]);
        return;
      }
      bucketIndex += offset;
    }
  };

  const [focusedItemId, setFocusedItemId] = createSignal<string>();
  createEffect(() => {
    if (!props.canWrite || selectedItemId()) return;
    const id = focusedItemId();
    const item = id ? findItemLocation(id)?.item : undefined;
    if (!item) return;
    const copy = spaceCommandMessages.resolve([locale()]).t;
    onCleanup(
      registerContextAwareCommand({
        scope: "selection",
        id: `spaces.${item.id}.assign`,
        title: t.assignFocusedItem,
        description: copy.assignDescription({ title: item.title }),
        icon: "ti ti-user-check",
        shortcut: "m",
        action: async () => {
          await assignCardMutation.mutate(item);
        },
      }),
    );
    if (!item.completedAt)
      onCleanup(
        registerContextAwareCommand({
          scope: "selection",
          id: `spaces.${item.id}.complete`,
          title: copy.complete({ title: item.title }),
          description: copy.completeDescription,
          icon: "ti ti-check",
          shortcut: "d",
          action: async () => {
            const claim = await resolveCompletionClaim(item.claim, props.currentUserId, true, t);
            if (claim) await completeCardMutation.mutate({ item, claim });
          },
        }),
      );
  });

  const handleBoardKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.repeat || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], button')) return;

    const key = event.key.toLowerCase();
    const direction = {
      arrowup: "up",
      arrowdown: "down",
      arrowleft: "left",
      arrowright: "right",
    }[key] as "up" | "down" | "left" | "right" | undefined;
    if (direction) {
      event.preventDefault();
      event.stopPropagation();
      navigateCards(direction);
    }
  };

  const bucketQuery = (bucketKey: string) => bucketQueries.find(({ initialBucket }) => initialBucket.key === bucketKey)?.pages;
  const isDropIndicatorVisible = (bucketKey: string, index: number) => {
    const intent = cardDropIntent();
    return intent?.kind === "column" && intent.bucketKey === bucketKey && intent.indicatorIndex === index;
  };
  /** Accent line in the gap where the card lands; `-my-1` cancels the extra `gap-2`, so cards never shift under the pointer. */
  const DropLine = (lineProps: { bucketKey: string; index: number }) => (
    <Show when={isDropIndicatorVisible(lineProps.bucketKey, lineProps.index)}>
      <div aria-hidden="true" data-spaces-kanban-drop-indicator class="pointer-events-none relative -my-1 h-0">
        <div class="absolute inset-x-1 top-0 h-0.5 -translate-y-1/2 rounded-full bg-[var(--ui-app-accent-border)]" />
      </div>
    </Show>
  );
  const isColumnTargetActive = (bucketKey: string) => {
    const intent = cardDropIntent();
    return intent?.kind === "column" && intent.bucketKey === bucketKey;
  };
  const isWormholeTargetActive = (wormholeId: string) => {
    const intent = boardDnd.intent();
    return boardDnd.isDragging() && intent?.kind === "wormhole" && intent.wormholeId === wormholeId;
  };

  const columnOf = (columnId: string) => props.columns.find((column) => column.id === columnId) ?? null;
  const bucketColor = (bucket: KanbanBucketInitial) => hexColor(bucket.color) ?? (bucket.isDone ? "#10b981" : "#6b7280");
  const countText = (bucket: KanbanBucketInitial) =>
    bucket.unfilteredTotal === undefined ? String(bucket.total) : `${bucket.total}/${bucket.unfilteredTotal}`;
  const countLabel = (bucket: KanbanBucketInitial) =>
    bucket.unfilteredTotal === undefined
      ? t.itemCount({ count: bucket.total })
      : t.filteredColumnCount({ shown: bucket.total, total: bucket.unfilteredTotal });
  /** Folding swaps the control under focus for its counterpart, so focus follows it instead of falling to the page. */
  const toggleFolded = (bucketKey: string) => {
    props.onToggleFolded(bucketKey);
    queueMicrotask(() => {
      // A folded column's strip is the button itself; an open column's fold is the v2 Button its place holds.
      const place = boardScrollContainer?.querySelector<HTMLElement>(`[data-spaces-kanban-fold="${CSS.escape(bucketKey)}"]`);
      (place?.matches("button") ? place : place?.querySelector("button"))?.focus({ preventScroll: true });
    });
  };
  /** A column's "+": the head's create menu (blank, the Space's templates), with the new task in this column. */
  const ColumnCreate = (createProps: { columnId: string }) => {
    const controller = createItemController({
      spaceId: props.spaceId,
      columns: props.columns,
      tags: props.tags,
      templates: props.templates,
      dateConfig: props.dateConfig,
      defaultType: "task",
      defaultColumnId: createProps.columnId,
    });
    const column = () => columnOf(createProps.columnId);
    const entries = createMemo(() =>
      createMenuEntries({ kind: "task", templates: props.templates ?? [], columns: true, t, locale: locale(), choose: controller.choose }),
    );
    return (
      <span class="spaces-kanban-column-create sp-ib" data-spaces-kanban-column-create>
        <Menu
          icon="plus"
          label={column() ? t.createMenuInColumn({ column: column()!.name }) : controller.label()}
          disabled={controller.pending()}
          items={entries()}
          columns={createMenuColumns(entries())}
        />
      </span>
    );
  };
  const ColumnCount = (countProps: { bucket: KanbanBucketInitial }) => (
    <em title={countLabel(countProps.bucket)}>
      <span aria-hidden="true">{countText(countProps.bucket)}</span>
      <span class="sr-only">{countLabel(countProps.bucket)}</span>
    </em>
  );

  return (
    // MOCKUP PORT (spaces-v2-mockup v7, frame "kanban", unchanged since v6): the board's markup as the mockup draws it,
    // styled by styles/board.port.css (scope `.sp-board`); its controls are v2 parts (Button, Menu, Chip, toasts), the
    // drag and drop and the keys are the board's own. `data-port`: the v2 measurement treats the board as ported markup.
    <div class="sp-board" data-port="">
      <p id={`spaces-kanban-shortcuts-${props.spaceId}`} class="sr-only">
        {props.canWrite ? t.kanbanKeyboardHelp : t.kanbanKeyboardHelpReadOnly}
      </p>
      <Show when={props.canWrite}>
        <p id={`spaces-kanban-grip-help-${props.spaceId}`} class="sr-only">
          {t.kanbanGripHelp}
        </p>
      </Show>
      <p class="sr-only" aria-live="polite" data-spaces-kanban-column-status>
        {columnAnnouncement()}
      </p>
      <div
        ref={boardScrollContainer}
        tabIndex={0}
        role="region"
        aria-label={t.kanban}
        aria-describedby={`spaces-kanban-shortcuts-${props.spaceId}`}
        onKeyDown={handleBoardKeyDown}
        onFocusIn={(event) => {
          setFocusedItemId(event.target.closest<HTMLElement>("[data-spaces-kanban-card]")?.dataset.itemId);
          if (dropFocus && !isDropFocusTarget(event.target, dropFocus)) {
            // Focus from outside the board is a question the drop asked handing it back as it closes; when the dropped
            // card has already left its place, the question picks the next card, so the dropped card's grip takes it.
            // A focus change inside the board is the person's own and ends the restore.
            if (event.relatedTarget instanceof Node && boardScrollContainer?.contains(event.relatedTarget)) dropFocus = null;
            else {
              dropFocus.handedBack = event.target;
              focusDropTarget(dropFocus);
            }
          }
        }}
        onFocusOut={(event) => {
          // Focus that leaves the board for another control ends the drop's focus restore; a redrawn grip has none.
          if (event.relatedTarget instanceof Node && !boardScrollContainer?.contains(event.relatedTarget)) dropFocus = null;
          // Opening the palette transfers focus into a dialog; keep its explicit card actions.
          queueMicrotask(() => {
            if (
              !boardScrollContainer?.contains(document.activeElement) &&
              !document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')
            ) {
              setFocusedItemId(undefined);
            }
          });
        }}
        class="sp-scroll k2b-detail-trail k2b-quiet-scrollbar"
        data-scroll-preserve={`spaces-kanban-board-${props.spaceId}`}
      >
        <div class="sp-cols">
          <For each={bucketKeys()}>
            {(key, bucketIndex) => {
              const bucket = createMemo<KanbanBucketInitial>((previous) => getBucketByKey(key) ?? previous, getBucketByKey(key)!);
              const itemsById = createMemo(() => new Map(bucket().items.map((item) => [item.id, item])));
              const itemIds = createMemo(() => bucket().items.map((item) => item.id));
              const canDropInBucket = props.canWrite && !!resolveTargetColumnId(bucket());
              const kind = bucket().kind;
              const virtual = kind === "column" ? null : kind;
              // An automatic column stays a droppable, so a card over it can say that it takes no drop.
              const cardDropDisabled = () =>
                !props.canWrite || (!canDropInBucket && !virtual) || moveMutation.loading() || transferMutation.loading();
              const refuseDrop = () => boardDnd.isDragging() && refusingBucketKey() === key;
              /** What "Show n more" loads: the cards of the next page, at most a page. */
              const moreLabel = () =>
                bucket().total > bucket().items.length
                  ? t.showMoreCount({ count: Math.min(bucket().total - bucket().items.length, props.pageSize) })
                  : t.loadMore;
              const registerColumn = (element: HTMLElement, draggable: boolean) => {
                columnDnd.droppable(element, () => ({
                  id: `drop:board-column:${key}`,
                  disabled: !props.canWrite,
                  meta: { bucketKey: key },
                }));
                if (!draggable) return;
                columnDnd.draggable(element, () => ({
                  id: `drag:board-column:${key}`,
                  disabled: !props.canWrite || reorderColumnsMutation.loading(),
                  focusable: false,
                  keyboard: false,
                  handleSelector: "[data-spaces-kanban-column-handle]",
                  meta: { bucketKey: key },
                }));
              };
              /** Accent line where a dragged column lands: centred in the gap beside this column, or on the outer edge of the
               * first and last column where no gap follows, since the board clips anything beyond them. Outside the flow, so
               * nothing moves. */
              const ColumnDropLine = () => (
                <>
                  <Show when={columnIndicatorIndex() === bucketIndex()}>
                    <div
                      aria-hidden="true"
                      data-spaces-kanban-column-drop-indicator
                      class={`pointer-events-none absolute inset-y-1 z-20 w-0.5 rounded-full bg-[var(--ui-app-accent-border)] ${
                        bucketIndex() === 0 ? "left-0" : "left-[calc(var(--spaces-kanban-gap)/-2)] -translate-x-1/2"
                      }`}
                    />
                  </Show>
                  <Show when={bucketIndex() === buckets().length - 1 && columnIndicatorIndex() === buckets().length}>
                    <div
                      aria-hidden="true"
                      data-spaces-kanban-column-drop-indicator
                      class={`pointer-events-none absolute inset-y-1 z-20 w-0.5 rounded-full bg-[var(--ui-app-accent-border)] ${
                        showWormholes() ? "right-[calc(var(--spaces-kanban-gap)/-2)] translate-x-1/2" : "right-0"
                      }`}
                    />
                  </Show>
                </>
              );
              const ColumnMark = () =>
                virtual ? (
                  <i class={`ti ${virtualColumnIcon[virtual]} sp-cicon`} aria-hidden="true" />
                ) : (
                  <Tinted color={bucketColor(bucket())}>
                    <span class="sp-sdot" />
                  </Tinted>
                );

              return (
                <Show
                  when={!props.folded.has(key)}
                  fallback={
                    // A folded column stays a drop target: a card dropped on it lands at the top of the column.
                    <section ref={(element) => registerColumn(element, false)} data-spaces-kanban-column={key} class="sp-foldcol">
                      <ColumnDropLine />
                      <button
                        type="button"
                        ref={(element) => {
                          boardDnd.droppable(element, () => ({
                            id: `drop:column:${key}`,
                            disabled: cardDropDisabled(),
                            meta: { kind: "column", bucketKey: key },
                          }));
                        }}
                        data-spaces-kanban-fold={key}
                        aria-expanded="false"
                        aria-label={t.unfoldColumn({ column: bucket().label, count: countText(bucket()) })}
                        title={t.unfoldColumn({ column: bucket().label, count: countText(bucket()) })}
                        onClick={() => toggleFolded(key)}
                        class="sp-fold"
                        classList={{ "sp-target": isColumnTargetActive(key), "sp-bad": virtual === "overdue" }}
                        data-spaces-kanban-no-drop={refuseDrop() ? "" : undefined}
                      >
                        <ColumnMark />
                        <span class="sp-v" aria-hidden="true">
                          <span class="sp-vn">{bucket().label}</span>
                          {/* a space between name and count, so the strip reads "Done 318" as its name starts */}{" "}
                          <em>{countText(bucket())}</em>
                        </span>
                      </button>
                    </section>
                  }
                >
                  <section
                    ref={(element) => registerColumn(element, true)}
                    data-spaces-kanban-column={key}
                    aria-labelledby={`spaces-kanban-column-${props.spaceId}-${key}`}
                    class="sp-col"
                  >
                    <ColumnDropLine />
                    <header class="sp-colh k2b-progressive-row" classList={{ "sp-bad": virtual === "overdue" }}>
                      {/* The title is the drag handle for people who may reorder the board; others get no affordance. A
                          touch on it still scrolls the board, so a swipe never reorders it for everyone: on touch
                          screens the ⋯ menu moves columns. */}
                      <div
                        data-spaces-kanban-column-handle={props.canWrite ? "" : undefined}
                        class="sp-colhandle"
                        classList={{ "sp-grab": props.canWrite }}
                      >
                        {/* An automatic column explains itself as the pointer's hint (v2 has a hint only for buttons); its
                            name says the same to assistive technology. */}
                        <Show when={virtual} fallback={<ColumnMark />}>
                          {(kind) => (
                            <span class="inline-flex" title={kind() === "blocked" ? t.blockedColumnHelp : t.overdueColumnHelp}>
                              <ColumnMark />
                            </span>
                          )}
                        </Show>
                        <h3 id={`spaces-kanban-column-${props.spaceId}-${key}`} class="sp-cn">
                          {bucket().label}
                          <Show when={virtual}>
                            {(kind) => <span class="sr-only">. {kind() === "blocked" ? t.blockedColumnHelp : t.overdueColumnHelp}</span>}
                          </Show>
                        </h3>
                        <ColumnCount bucket={bucket()} />
                      </div>
                      {/* Quiet until the column is hovered or focused; touch screens always show them. The column's own
                          "+" stands here, not under its cards, so an empty column says one sentence and the head's
                          New task stays the screen's one visible create action. */}
                      <span class="sp-end">
                        {/* The head's deeds stand in v2's small place (`Tools`, 28 px, 44 px to touch), as the mockup draws
                            them at the column's head. Folding waits until the column is hovered or focused; at rest the head
                            shows "+" and "⋯" (mockup v6). k2b-ui gap: a v2 Button has no `aria-expanded` for a disclosure;
                            the folded strip, a button of the port, says "collapsed". */}
                        <Tools>
                          <span class="k2b-progressive-action sp-ib" data-spaces-kanban-fold={key}>
                            <Button
                              variant="ghost"
                              icon="viewport-narrow"
                              label={t.foldColumn({ column: bucket().label })}
                              onClick={() => toggleFolded(key)}
                            />
                          </span>
                          <Show when={props.canWrite && bucket().columnId}>{(columnId) => <ColumnCreate columnId={columnId()} />}</Show>
                          <Show when={props.canWrite}>
                            <span class="sp-ib" data-spaces-kanban-column-menu={key}>
                              <Menu
                                label={t.columnActions({ column: bucket().label })}
                                items={[
                                  {
                                    label: t.moveColumnLeft,
                                    icon: "arrow-left",
                                    disabled: bucketIndex() === 0 || reorderColumnsMutation.loading(),
                                    onClick: () => {
                                      moveColumn(key, bucketIndex() - 1);
                                      focusColumnMenu(key);
                                    },
                                  },
                                  {
                                    label: t.moveColumnRight,
                                    icon: "arrow-right",
                                    disabled: bucketIndex() === buckets().length - 1 || reorderColumnsMutation.loading(),
                                    onClick: () => {
                                      moveColumn(key, bucketIndex() + 2);
                                      focusColumnMenu(key);
                                    },
                                  },
                                ]}
                              />
                            </span>
                          </Show>
                        </Tools>
                      </span>
                    </header>

                    <div class="sp-colbody">
                      <Show when={refuseDrop()}>
                        <div
                          aria-hidden="true"
                          data-spaces-kanban-no-drop
                          class="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-1 rounded-[var(--ui-radius-control)] bg-[color-mix(in_srgb,var(--ui-surface-subtle)_88%,transparent)] text-xs font-medium text-dimmed outline-1 outline-dashed outline-[var(--ui-border-strong)]"
                        >
                          <i class="ti ti-ban text-base" />
                          {t.virtualColumnNoDrop}
                        </div>
                      </Show>
                      <div
                        ref={(element) => {
                          boardDnd.droppable(element, () => ({
                            id: `drop:column:${key}`,
                            disabled: cardDropDisabled(),
                            meta: { kind: "column", bucketKey: key },
                          }));
                        }}
                        // 6 px hold the cards' touch hit areas, which reach past a card's edge; less would let the column
                        // scroll sideways by the difference.
                        class="sp-cards k2b-quiet-scrollbar"
                        classList={{ "sp-target": isColumnTargetActive(key) }}
                        data-scroll-preserve={`spaces-kanban-column-${props.spaceId}-${key}`}
                      >
                        <Show
                          when={bucket().items.length > 0}
                          fallback={
                            <>
                              <DropLine bucketKey={key} index={0} />
                              <p class="spaces-kanban-column-empty px-2.5 py-2">
                                {bucket().unfilteredTotal
                                  ? t.noMatchingItems
                                  : virtual === "blocked"
                                    ? t.blockedColumnHelp
                                    : virtual === "overdue"
                                      ? t.overdueColumnHelp
                                      : t.noItems}
                              </p>
                            </>
                          }
                        >
                          <For each={itemIds()}>
                            {(id, itemIndex) => {
                              const item = createMemo<SpaceItem>((previous) => itemsById().get(id) ?? previous, itemsById().get(id)!);
                              const urgency = () =>
                                item().priority === "urgent" ? t.urgent : item().priority === "high" ? t.high : undefined;
                              const when = () => cardWhen(item(), props.dateConfig, t.allDay);
                              const overdue = () => !item().completedAt && isTaskOverdue(item(), props.dateConfig);
                              const isSelected = () => id === selectedItemId();
                              const firstTag = () => item().tags?.[0];
                              // Per column: a moved card's new element registers before its old one leaves, and an automatic
                              // column shows a card twice.
                              const dragId = `drag:item:${key}:${id}`;
                              const dropId = `drop:item:${key}:${id}`;
                              const isDraggingThis = () => boardDnd.activeId() === dragId;
                              // A keyboard pick-up keeps full opacity, so the focus ring on the grip stays clear.
                              const isPickedUpThis = () => keyboardMove()?.itemId === id;
                              const isMovingThis = () => (moveMutation.loading() || transferMutation.loading()) && movingItemId() === id;

                              return (
                                <>
                                  <DropLine bucketKey={key} index={itemIndex()} />
                                  <article
                                    ref={(element) => {
                                      // Leaving this column (moved, filtered out, deleted) ends a pending or held press.
                                      // A refresh that keeps the card keeps its element and press.
                                      onCleanup(() => endCardPress?.(element));
                                      boardDnd.droppable(element, () => ({
                                        id: dropId,
                                        disabled: cardDropDisabled(),
                                        meta: {
                                          bucketKey: key,
                                          index: itemIndex(),
                                          kind: "item",
                                        },
                                      }));
                                      boardDnd.draggable(element, () => ({
                                        id: dragId,
                                        disabled: cardDragDisabled(),
                                        focusable: false,
                                        keyboard: false,
                                        handleSelector: "[data-dnd-card-handle], [data-spaces-kanban-touch-press]",
                                        meta: { itemId: id },
                                      }));
                                    }}
                                    data-card-index={itemIndex()}
                                    // On touch screens the grip's 44 px area ends 39 px below the card's top and the claim button's
                                    // starts 43 px above its bottom. A card with both is 82 px tall at least, so neither takes the other's taps.
                                    // The card is an object, so it is a rounded surface, always the same neutral one: colour on a
                                    // card stands only in its dots (tag, status, urgency) and in an overdue deadline.
                                    data-spaces-kanban-card-state={
                                      isPickedUpThis() || heldItemId() === id ? "held" : isSelected() ? "selected" : undefined
                                    }
                                    class="sp-kc k2b-progressive-row"
                                    classList={{ "sp-lifted": isDraggingThis(), "sp-write": props.canWrite }}
                                  >
                                    <Show when={props.canWrite}>
                                      <Show
                                        when={isMovingThis()}
                                        fallback={
                                          // The card link's stretched area is positioned, so the handle sits a layer above it. A finger on
                                          // the handle must not scroll the board: the browser would cancel the drag.
                                          // The grip is the port's own button, not a v2 Button: it is a drag handle (the handle the drag
                                          // finds, keys that pick the card up, a description of how) and it travels in the drag preview,
                                          // a copy outside the v2 page (k2b-ui gap: no drag-handle part).
                                          <div class="sp-gripat absolute right-1.5 top-1.5 z-[2] flex">
                                            <button
                                              type="button"
                                              class="sp-grip"
                                              data-dnd-card-handle
                                              data-spaces-kanban-grip={id}
                                              aria-label={t.dragItem({ title: item().title })}
                                              title={t.drag}
                                              aria-describedby={`spaces-kanban-grip-help-${props.spaceId}`}
                                              onClick={(event) => {
                                                event.preventDefault();
                                                event.stopPropagation();
                                              }}
                                              onKeyDown={(event) => handleGripKeyDown(event, id)}
                                              onBlur={() => {
                                                if (keyboardMove()?.itemId === id) cancelKeyboardMove();
                                              }}
                                            >
                                              <i class="ti ti-grip-vertical" aria-hidden="true" />
                                            </button>
                                          </div>
                                        }
                                      >
                                        <div class="pointer-events-none absolute right-1.5 top-1.5 z-[2] inline-flex h-5 w-5 items-center justify-center text-dimmed">
                                          <i class="ti ti-loader-2 animate-spin text-[11px]" />
                                        </div>
                                      </Show>
                                    </Show>
                                    {/* "I'm on it" on a card nobody works on, "Release" on my own; someone else's claim shows
                                        in the people (a card offers no take-over, the item's detail does). */}
                                    <Show
                                      when={
                                        props.canWrite &&
                                        !item().completedAt &&
                                        !item().startsAt &&
                                        !item().endsAt &&
                                        (!item().claim || isOwnClaim(item().claim!, props.currentUserId))
                                      }
                                    >
                                      <span
                                        class="sp-claim"
                                        classList={{ "k2b-progressive-action": !item().claim }}
                                        data-spaces-claim-action={item().claim ? "release" : "claim"}
                                      >
                                        {/* the card's corner is v2's small place (`Tools`): 28 px, 44 px to touch */}
                                        <Tools>
                                          <Button
                                            variant="ghost"
                                            icon={item().claim ? "hand-stop" : "player-play"}
                                            label={item().claim ? t.releaseClaim : t.imOnIt}
                                            busy={claimingItemId() === id}
                                            // busy keeps its focus; only the other cards' buttons wait
                                            disabled={
                                              (claimCardMutation.loading() && claimingItemId() !== id) ||
                                              (!item().claim && item().activeBlockerCount > 0)
                                            }
                                            onClick={() => void claimCardMutation.mutate(item())}
                                          />
                                        </Tools>
                                      </span>
                                    </Show>
                                    <a
                                      data-spaces-kanban-card
                                      data-bucket-key={key}
                                      data-item-id={id}
                                      aria-keyshortcuts={props.canWrite ? "Enter M D" : "Enter"}
                                      aria-describedby={cardMetaId(id)}
                                      href={buildItemUrl(props.baseUrl, id)}
                                      onClick={(event) => {
                                        if (!shouldHandleDetailClick(event, event.currentTarget)) return;
                                        event.preventDefault();
                                        const href = buildItemUrl(props.baseUrl, id);
                                        setSelectedItemId(id);
                                        requestSpacesRouteNavigation(href, { scroll: "preserve" });
                                      }}
                                      // The link spans the whole card through its ::after, which also carries the focus ring; the footer
                                      // lies above it and lets the pointer through to it. On touch screens
                                      // the grip's area reaches 12 px past its box; the text ends before it, so a tap on it opens the item.
                                      class="sp-klink"
                                    >
                                      {/* Two lines at most, so a long title does not make a tall card; the detail shows it whole. */}
                                      <p class="sp-kt" classList={{ "sp-done": !!item().completedAt }}>
                                        {item().title}
                                      </p>
                                    </a>

                                    {/* A sibling of the link: the line of facts describes it, and the claim beside it is a button. */}
                                    <div data-spaces-kanban-card-footer class="sp-km">
                                      {/* The metadata lies outside the link, so it describes the link: a focused card still says its status,
                                          deadline, and people. Facts wrap beside the first-line faces; the overlay claim
                                          button reserves no space. */}
                                      <span id={cardMetaId(id)} class="spaces-kanban-card-facts">
                                        <span class="spaces-kanban-card-text">
                                          <Show when={urgency()}>
                                            {(word) => (
                                              // the mockup's "● Urgent": v2's quiet state chip, its dot and its word in red or amber
                                              <span data-spaces-kanban-card-urgency={item().priority!} class="spaces-kanban-card-fact">
                                                <Chip status={item().priority === "urgent" ? "bad" : "warn"} quiet>
                                                  {word()}
                                                </Chip>
                                              </span>
                                            )}
                                          </Show>
                                          {/* In an automatic column the status is no longer the column, so the card names it. */}
                                          <Show when={virtual && columnOf(item().columnId)}>
                                            {(column) => (
                                              <span
                                                data-spaces-kanban-card-status
                                                class="spaces-kanban-card-status inline-flex max-w-full items-center gap-1 rounded-full px-1.5 text-xs leading-5 text-dimmed"
                                                title={t.cardStatus({ status: column().name })}
                                              >
                                                <span class="sr-only">{t.cardStatus({ status: column().name })}</span>
                                                <span class="truncate" aria-hidden="true">
                                                  {column().name}
                                                </span>
                                              </span>
                                            )}
                                          </Show>
                                          <Show when={virtual === "blocked" && isTaskOverdue(item(), props.dateConfig)}>
                                            <span
                                              data-spaces-kanban-card-overdue
                                              class="spaces-kanban-card-fact inline-flex shrink-0 items-center gap-1 text-xs text-red-700 dark:text-red-300"
                                            >
                                              <i class="ti ti-alert-triangle text-xs" aria-hidden="true" />
                                              {t.overdue}
                                            </span>
                                          </Show>
                                          <Show when={item().createdByWorkload}>
                                            <span
                                              class="spaces-kanban-card-fact spaces-kanban-card-meta inline-flex shrink-0"
                                              title={t.createdByWorkload}
                                            >
                                              <i class="ti ti-code text-xs" role="img" aria-label={t.createdByWorkload} />
                                            </span>
                                          </Show>
                                          <Show when={isInactiveTask(item())}>
                                            <span
                                              class="spaces-kanban-card-fact inline-flex shrink-0 items-center gap-1 text-xs text-amber-800 dark:text-amber-300"
                                              title={t.inactiveFor({ days: INACTIVE_ITEM_DAYS })}
                                            >
                                              <i class="ti ti-clock-pause text-xs" aria-hidden="true" />
                                              {t.inactive}
                                            </span>
                                          </Show>
                                          {/* Date and label wrap as needed; the entire label stays readable. */}
                                          <Show when={when() || firstTag()}>
                                            <span class="spaces-kanban-card-fit">
                                              <Show when={when()}>
                                                {(label) => (
                                                  // Red only when the deadline has passed; a date to come stays in the meta tone.
                                                  <span
                                                    data-spaces-kanban-card-when
                                                    data-overdue={overdue() ? "" : undefined}
                                                    class="spaces-kanban-card-fact spaces-kanban-card-meta inline-flex shrink-0 items-center gap-1 tabular-nums"
                                                  >
                                                    {/* An event says so by its calendar glyph; a task's date stands bare (mockup v6). */}
                                                    <Show when={item().startsAt && item().endsAt}>
                                                      <i class="ti ti-calendar-event shrink-0 text-xs" aria-hidden="true" />
                                                    </Show>
                                                    <span>{label()}</span>
                                                  </span>
                                                )}
                                              </Show>
                                              <Show when={firstTag()}>
                                                {(tag) => (
                                                  // The dot carries the colour; the name stays in neutral text, so it reads at AA contrast for
                                                  // every tag colour in both themes. A long name wraps at whole words.
                                                  <span
                                                    data-spaces-kanban-card-tag
                                                    class="spaces-kanban-card-fact inline-flex min-w-0 items-center gap-1.5"
                                                  >
                                                    <Tinted color={hexColor(tag().color)}>
                                                      <span class="sp-tagdot" aria-hidden="true" />
                                                    </Tinted>
                                                    <span class="spaces-kanban-card-meta min-w-0">{tag().name}</span>
                                                    <Show when={(item().tags?.length ?? 0) > 1}>
                                                      <span class="spaces-kanban-card-meta shrink-0">+{item().tags!.length - 1}</span>
                                                    </Show>
                                                  </span>
                                                )}
                                              </Show>
                                            </span>
                                          </Show>
                                        </span>
                                        {/* The people end the first meta line in full colour, whoever works on it first (mockup v7,
                                            design QA 01.12.); nobody assigned shows as an empty dashed face. The stack's name says who is
                                            on it (k2b-ui gap: a v2 avatar has no ring for the worker). */}
                                        <span class="spaces-kanban-card-people" data-spaces-kanban-card-people>
                                          <Show
                                            when={(item().assignees?.length ?? 0) > 0 || item().claim}
                                            fallback={<span class="spaces-kanban-card-nobody" role="img" aria-label={t.nobodyAssigned} />}
                                          >
                                            <Avatar.Stack
                                              people={cardPeople(item())}
                                              label={itemPeople(item(), t.onIt).join(", ")}
                                              max={2}
                                            />
                                          </Show>
                                        </span>
                                      </span>
                                    </div>
                                    {/* A card shows no reactions and offers none (mockup v7, design QA 01.12.): the item's detail
                                        keeps the whole reactions row. */}
                                  </article>
                                </>
                              );
                            }}
                          </For>
                          <DropLine bucketKey={key} index={bucket().items.length} />
                        </Show>

                        <Show when={bucketQuery(key)?.hasMore()}>
                          {/* The next page, as a quiet link under the cards (mockup v6): it names the cards it loads, at most
                              a page, and its name starts with what it shows, then its column. */}
                          <button
                            type="button"
                            class="sp-colmore"
                            aria-label={t.moreInColumn({ more: moreLabel(), group: bucket().label })}
                            onClick={() => void bucketQuery(key)?.loadMore()}
                            disabled={bucketQuery(key)?.loadingMore()}
                            aria-busy={bucketQuery(key)?.loadingMore() ? "true" : undefined}
                          >
                            {moreLabel()}
                          </button>
                        </Show>

                        <Show when={bucketQuery(key)?.error()}>
                          {(error) => (
                            <button
                              type="button"
                              class="focus-ui mx-1 mb-1 rounded-[var(--ui-radius-control)] px-2 py-1.5 text-left text-xs text-red-600"
                              onClick={() => void bucketQuery(key)?.refresh()}
                            >
                              {error().message} {t.retry}
                            </button>
                          )}
                        </Show>
                      </div>
                    </div>
                  </section>
                </Show>
              );
            }}
          </For>

          {/* Each wormhole is a dashed strip at the board's end, named by its Space and status (mockup v6, "Ideas · Inbox"):
              a card dropped on it moves there. */}
          <Show when={showWormholes()}>
            <For each={props.wormholes}>
              {(wormhole) => (
                <Show when={wormhole.target} keyed>
                  {(target) => {
                    const active = () => isWormholeTargetActive(wormhole.id);
                    const dropLabel = t.moveItemTo({ spaceName: target.spaceName, columnName: target.columnName });
                    return (
                      <section class="sp-wormcol" aria-label={`${t.wormholes}: ${target.spaceName} · ${target.columnName}`}>
                        <Tinted color={hexColor(wormhole.color)}>
                          <div
                            ref={(element) => {
                              boardDnd.droppable(element, () => ({
                                id: `drop:wormhole:${wormhole.id}`,
                                disabled: !props.canWrite || moveMutation.loading() || transferMutation.loading(),
                                meta: { kind: "wormhole", wormholeId: wormhole.id },
                              }));
                            }}
                            class="sp-fold sp-worm"
                            classList={{ "sp-target": active() }}
                            title={`${dropLabel}. ${t.wormholesHelp}`}
                          >
                            <i class="ti ti-arrow-bounce" aria-hidden="true" />
                            <span class="sp-v">
                              <span class="sp-vn">
                                {target.spaceName} · {target.columnName}
                              </span>
                            </span>
                            <span class="sr-only">{active() ? t.releaseToMove : t.dropItemHere}</span>
                          </div>
                        </Tinted>
                      </section>
                    );
                  }}
                </Show>
              )}
            </For>
          </Show>
        </div>
      </div>
    </div>
  );
}
