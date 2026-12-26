import { type DateContext, dates } from "@k2b/stdlib";
import type { ShowToast, TimeCalendarTimes } from "@k2b/ui/v2";
import { apiClient } from "@/api/client";
import type { CalendarItem, SpaceItem } from "@/contracts";
import { isDateOnlyDeadline } from "@/presentation/deadline";
import { readResponseError } from "../../../lib/response";
import type { useSpaceMessages } from "../../messages";
import { resolveCompletionClaim } from "../shared/claim/claim";
import { confirmCompletion, setItemCompleted } from "../shared/completion";
import { createSpaceItem } from "../shared/editItem";
import type { ItemFormData } from "../shared/item-form/types";
import { isCalendarTask } from "./colors";
import { isOccurrence, openedItem } from "./events";
import type { RecurringScope } from "./RecurringScope";

/** What another item takes over from one it is a copy of. */
const dataOf = (item: SpaceItem): ItemFormData => ({
  columnId: item.columnId,
  title: item.title,
  description: item.description ?? undefined,
  location: item.location ?? undefined,
  url: item.url ?? undefined,
  startsAt: item.startsAt ?? undefined,
  endsAt: item.endsAt ?? undefined,
  allDay: item.allDay,
  deadline: item.deadline ?? undefined,
  priority: item.priority ?? undefined,
  assigneeIds: item.assignees?.map((assignee) => assignee.id),
  tagIds: item.tags?.map((tag) => tag.id),
});

const shifted = (value: string, milliseconds: number) => new Date(Date.parse(value) + milliseconds).toISOString();
const spanOf = (next: TimeCalendarTimes) => ({
  startsAt: next.start.toISOString(),
  endsAt: next.end.toISOString(),
  allDay: next.allDay,
});

/** A task that moved is due there: on that day, or at that time of it. */
export const deadlineAt = (next: TimeCalendarTimes, dateConfig?: DateContext) =>
  next.allDay ? dates.formatDateKey(next.start, dateConfig) : next.start.toISOString();

/**
 * The changes the calendar of a Space sends. Each resolves once the server has taken it, `false` when the person thought
 * better of it, and rejects with the reason when it was refused. The calendar shows the change in the meantime.
 */
export const createCalendarWrites = (params: {
  spaceId: string;
  currentUserId: string;
  dateConfig?: DateContext;
  t: ReturnType<typeof useSpaceMessages>;
  toast: ShowToast;
  askScope: () => Promise<RecurringScope | null>;
  /** Shows a change the server has taken before the entries are read again; `null` takes the entry away. */
  patch: (id: string, change: Partial<CalendarItem> | null) => void;
  /** Reads the entries again; resolves when they are in, and says itself when that fails. */
  refresh: () => Promise<void>;
}) => {
  const { spaceId, dateConfig, t } = params;

  const readItem = async (itemId: string, failure: string): Promise<SpaceItem> => {
    const response = await apiClient[":id"].items[":itemId"].$get({ param: { id: spaceId, itemId } });
    if (!response.ok) throw new Error(await readResponseError(response, failure));
    return response.json();
  };
  type Patch = Parameters<(typeof apiClient)[":id"]["items"][":itemId"]["$patch"]>[0]["json"];
  const patchItem = async (itemId: string, json: Patch, failure: string) => {
    const response = await apiClient[":id"].items[":itemId"].$patch({ param: { id: spaceId, itemId }, json });
    if (!response.ok) throw new Error(await readResponseError(response, failure));
  };
  /** After a refusal the calendar goes back to what the server has, which someone else may have changed. */
  const refused = (error: unknown): never => {
    void params.refresh();
    throw error;
  };

  const changeSeries = async (item: CalendarItem, next: TimeCalendarTimes) => {
    const scope = await params.askScope();
    if (!scope) return false;
    const recurrenceId = item.recurrenceId;
    const seriesId = item.recurringEventId ?? item.id;
    if (!recurrenceId || !item.startsAt || !item.endsAt) throw new Error(t.recurringDataMissing);
    const span = spanOf(next);
    if (scope === "future") {
      const response = await apiClient[":id"].items[":itemId"].recurrence.split.$post({
        param: { id: spaceId, itemId: seriesId },
        json: { recurrenceId, ...span },
      });
      if (!response.ok) throw new Error(await readResponseError(response, t.recurringEventUpdateFailed));
    } else if (scope === "occurrence" && !item.isRecurringInstance) {
      // It was changed on its own before, so it has an item of its own.
      await patchItem(item.id, span, t.eventUpdateFailed);
    } else {
      const series = await readItem(seriesId, t.eventLoadFailed);
      if (scope === "occurrence")
        await createSpaceItem(spaceId, { ...dataOf(series), ...span, recurringEventId: seriesId, recurrenceId }, t.eventCreateFailed);
      else
        await patchItem(
          seriesId,
          {
            startsAt: shifted(series.startsAt ?? item.startsAt, next.start.getTime() - Date.parse(item.startsAt)),
            endsAt: shifted(series.endsAt ?? item.endsAt, next.end.getTime() - Date.parse(item.endsAt)),
            allDay: next.allDay,
          },
          t.eventUpdateFailed,
        );
    }
    // Other events of the series moved with it, or this one has another id now: only the server knows them.
    await params.refresh();
    return true;
  };

  /** Another time for an entry, or another length. */
  const change = async (item: CalendarItem, next: TimeCalendarTimes): Promise<boolean> => {
    if (isOccurrence(item)) return changeSeries(item, next).catch(refused);
    if (isCalendarTask(item)) {
      const deadline = deadlineAt(next, dateConfig);
      await patchItem(item.id, { deadline, startsAt: null, endsAt: null, allDay: false }, t.deadlineUpdateFailed).catch(refused);
      params.patch(item.id, { deadline, deadlineAllDay: isDateOnlyDeadline(deadline) });
    } else {
      // A task planned into a time slot keeps its deadline.
      const span = spanOf(next);
      await patchItem(item.id, span, t.eventTimeUpdateFailed).catch(refused);
      params.patch(item.id, span);
    }
    void params.refresh();
    return true;
  };

  /**
   * A new item with the entry's fields, at `next` where the calendar dropped it, which then says so itself. Of an event in
   * a series the copy is one event, without the series.
   */
  const copy = async (item: CalendarItem, next?: TimeCalendarTimes) => {
    const { itemId } = openedItem(item);
    const source = await readItem(itemId, t.entryCopyFailed);
    const times = next
      ? isCalendarTask(item)
        ? { deadline: deadlineAt(next, dateConfig) }
        : spanOf(next)
      : item.startsAt && item.endsAt
        ? { startsAt: item.startsAt, endsAt: item.endsAt, allDay: item.allDay }
        : {};
    await createSpaceItem(spaceId, { ...dataOf(source), ...times, requestKey: crypto.randomUUID() }, t.entryCopyFailed);
    if (!next) params.toast(t.entryCopied({ item: item.title }), { status: "ok" });
    await params.refresh();
  };

  /**
   * Checks a task off or opens it again. The reader's own claim goes with it; someone else's is taken over only after a
   * question. The toast confirms it and offers Undo.
   */
  const check = async (item: CalendarItem, completed: boolean): Promise<boolean> => {
    const { itemId } = openedItem(item);
    const previous = await readItem(itemId, t.updateFailed).catch(refused);
    const claim = await resolveCompletionClaim(previous.claim, params.currentUserId, completed, t);
    if (!claim) return false;
    const changed = await setItemCompleted({ spaceId, itemId, completed, ...claim }, t.updateFailed).catch(refused);
    params.patch(item.id, { completedAt: changed.completedAt });
    confirmCompletion({ spaceId, previous, changed, currentUserId: params.currentUserId }, t, params.toast);
    void params.refresh();
    return true;
  };

  const remove = async (itemId: string) => {
    const response = await apiClient[":id"].items[":itemId"].$delete({ param: { id: spaceId, itemId } }, { init: { keepalive: true } });
    // Someone else deleted it first.
    if (!response.ok && response.status !== 404) throw new Error(await readResponseError(response, t.deleteItemFailed));
  };

  return { change, copy, check, remove, readItem, patchItem };
};
