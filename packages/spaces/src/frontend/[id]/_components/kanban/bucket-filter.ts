import { type DateContext, dates } from "@k2b/stdlib";
import type { ItemFilter, SpaceItem, SpaceVirtualColumnKind } from "@/contracts";
import { isDateOnlyDeadline } from "@/presentation/deadline";
import type { FilterState } from "../filter/types";
import type { KanbanBucketInitial } from "./types";

/**
 * A board column's page: its first page is what the approved frame shows (spaces-v2-mockup v6, "kanban": Backlog holds 8
 * and shows 5 cards and "Show 3 more"); "Show n more" loads the next page of the same size. The server's first read and
 * the column's paging use it alike, so pages stay aligned.
 */
export const KANBAN_PAGE_SIZE = 5;

const nonEmpty = <T>(values: T[]) => (values.length > 0 ? values : undefined);

/**
 * One board column's page. The board filter only narrows what the URL asks for; the column decides
 * which tasks it holds. A task that an enabled automatic column gathers shows only there: open tasks
 * with unfinished blockers in Blocked, else open tasks past their deadline in Overdue. Done columns
 * keep all their items.
 */
export const kanbanBucketFilter = (params: {
  bucket: Pick<KanbanBucketInitial, "kind" | "columnId" | "isDone">;
  /** The automatic columns the board shows. */
  virtualKinds: ReadonlySet<SpaceVirtualColumnKind>;
  filter: FilterState;
  page: number;
  pageSize: number;
}): ItemFilter => {
  const { bucket, virtualKinds, filter } = params;
  const open = !bucket.isDone;
  const gathered =
    bucket.kind === "blocked"
      ? { blocked: true }
      : bucket.kind === "overdue"
        ? { overdue: true, ...(virtualKinds.has("blocked") ? { blocked: false } : {}) }
        : open
          ? {
              ...(virtualKinds.has("blocked") ? { blocked: false } : {}),
              ...(virtualKinds.has("overdue") ? { overdue: false } : {}),
            }
          : {};
  return {
    ...gathered,
    type: "all",
    status: open ? "active" : "completed",
    activity: filter.activity,
    priority: nonEmpty(filter.priority),
    tagIds: nonEmpty(filter.tagIds),
    columnIds: bucket.kind === "column" && bucket.columnId ? [bucket.columnId] : undefined,
    assignedTo: filter.assignedTo,
    deadlineFilter: filter.deadlineFilter,
    search: filter.search || undefined,
    // Overdue answers which late task matters most: the most urgent first, then the earliest due
    sort: bucket.kind === "overdue" ? "urgency" : "column",
    sortDesc: false,
    groupBy: "none",
    page: params.page,
    pageSize: params.pageSize,
  };
};

/** The automatic columns a board's buckets include. */
export const boardVirtualKinds = (buckets: readonly Pick<KanbanBucketInitial, "kind">[]) =>
  new Set(buckets.flatMap((bucket) => (bucket.kind === "column" ? [] : [bucket.kind])));

const URGENCY = { urgent: 1, high: 2, medium: 3, low: 4 } as const;

/**
 * The order of the Overdue column, as the server's `urgency` sort reads it (service/items.ts): the most urgent first, then
 * the earliest due (an event by its start, a due day from its start in the viewer's time zone), then the manual order.
 * The board places a card it moves into Overdue by it, so its own copy and the server's next read agree.
 */
export const urgencyOrder = (dateConfig?: DateContext) => {
  const timeZone = dateConfig?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const due = (entry: SpaceItem) => {
    if (entry.startsAt && entry.endsAt) return Date.parse(entry.startsAt);
    if (!entry.deadline) return Number.POSITIVE_INFINITY;
    return Date.parse(
      isDateOnlyDeadline(entry.deadline) ? dates.zonedDateTimeToInstant(`${entry.deadline}T00:00`, timeZone) : entry.deadline,
    );
  };
  const urgency = (entry: SpaceItem) => (entry.priority ? URGENCY[entry.priority] : 5);
  return (a: SpaceItem, b: SpaceItem) =>
    urgency(a) - urgency(b) || due(a) - due(b) || Number(a.rank) - Number(b.rank) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
};
