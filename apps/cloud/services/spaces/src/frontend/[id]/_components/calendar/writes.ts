import { type DateContext, dates } from "@k2b/stdlib";
import type { ShowToast, TimeCalendarTimes } from "@k2b/ui/v2";
import { apiClient } from "@/api/client";
import type { CalendarItem, SpaceItem } from "@/contracts";
import { isDateOnlyDeadline } from "@/presentation/deadline";
import { readSaveError } from "../../../lib/response";
import type { useSpaceMessages } from "../../messages";
import { resolveCompletionClaim } from "../shared/claim/claim";
import { confirmCompletion, setItemCompleted } from "../shared/completion";
import type { CreateOnce } from "../shared/create-once";
import { deleteEvents } from "../shared/delete-events";
import { isCalendarTask } from "./colors";
import { isOccurrence, openedItem } from "./events";
import {
  type Current,
  type Held,
  type HeldEntries,
  movedAlong,
  movedWith,
  type Repetition,
  repetitionOf,
  rootOf,
  sameRepetition,
} from "./held";
import type { RecurringScope } from "./RecurringScope";

/** What another item takes over from one it is a copy of. */
const dataOf = (item: SpaceItem) => ({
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
 *
 * A change of times names the repetition the person saw (`held.ts`), so the server refuses it when someone else changed
 * that in between. Changes of one series run one after another, because each of them starts from what the last one left.
 */
export const createCalendarWrites = (params: {
  spaceId: string;
  currentUserId: string;
  dateConfig?: DateContext;
  t: ReturnType<typeof useSpaceMessages>;
  toast: ShowToast;
  held: HeldEntries;
  create: CreateOnce;
  askScope: () => Promise<RecurringScope | null>;
  /** Sends what still waits for "Undo" to go in this series, before the series changes. */
  settleRemovals: (seriesId: string) => void;
  /** Shows a change the server has taken before the entries are read again; `null` takes the entry away. */
  patch: (id: string, change: Partial<CalendarItem> | null) => void;
  /** The server has something else than any read that is under way. */
  outdated: () => void;
  /** Reads the entries again; resolves when they are in, and says itself when that fails. */
  refresh: () => Promise<void>;
}) => {
  const { spaceId, dateConfig, t, held } = params;

  /** Why the server refused. Its words for an entry it does not know are not for people. */
  const refusalOf = async (
    response: Pick<Response, "json" | "status">,
    failed: string,
    unknown: readonly number[] = [404],
  ): Promise<Error> =>
    unknown.includes(response.status)
      ? new Error(t.entryNotFound)
      : readSaveError(response, { changed: { RECURRENCE_CONFLICT: t.repetitionChangedNotMoved }, failed });
  const readItem = async (itemId: string, failure: string): Promise<SpaceItem> => {
    const response = await apiClient[":id"].items[":itemId"].$get({ param: { id: spaceId, itemId } });
    if (!response.ok) throw await refusalOf(response, failure);
    return response.json();
  };
  type Patch = Parameters<(typeof apiClient)[":id"]["items"][":itemId"]["$patch"]>[0]["json"];
  const patchItem = async (itemId: string, json: Patch, failure: string): Promise<SpaceItem> => {
    const response = await apiClient[":id"].items[":itemId"].$patch({ param: { id: spaceId, itemId }, json });
    if (!response.ok) throw await refusalOf(response, failure);
    return response.json();
  };
  /**
   * After a refusal the calendar goes back to what the server has, which someone else may have changed. The change can also
   * be saved and only its answer be lost. So the entries are read first, and nobody goes on from what is out of date.
   */
  const refused = async (error: unknown): Promise<never> => {
    params.outdated();
    await params.refresh();
    throw error;
  };

  const turns = new Map<string, Promise<void>>();
  /** The series that a later one was cut from: both go on in one row. */
  const cutFrom = new Map<string, string>();
  /** Runs what changes one item or series after what was sent for it before; at once when nothing was. */
  const inTurn = <T>(itemId: string, run: () => Promise<T>): Promise<T> => {
    let key = itemId;
    for (let first = cutFrom.get(key); first; first = cutFrom.get(key)) key = first;
    const before = turns.get(key);
    const answer = before ? before.then(run) : run();
    const done = answer.then(
      () => {},
      () => {},
    );
    turns.set(key, done);
    void done.then(() => turns.get(key) === done && turns.delete(key));
    return answer;
  };
  const heldEntry = (id: string): Held => {
    const entry = held.find(id);
    if (!entry) throw new Error(t.entryNotFound);
    return entry;
  };

  /** The series as it is, unless it repeats in another way than the person saw or the event left it: then nothing is saved. */
  const seriesAsSeen = async (now: Current, seriesId: string, repeats: Repetition | undefined): Promise<SpaceItem> => {
    const series = await readItem(seriesId, t.eventLoadFailed);
    const left = !now.follows && (await readItem(now.itemId, t.eventLoadFailed)).recurringEventId !== seriesId;
    if (left || !repeats || !sameRepetition(repeats, repetitionOf(series), dateConfig)) throw new Error(t.repetitionChangedNotMoved);
    return series;
  };

  /** Only this event: it gets an item of its own, or already has one. */
  const changeOccurrence = async (now: Current, seriesId: string, next: TimeCalendarTimes, repeats?: Repetition) => {
    const span = spanOf(next);
    const at = { startsAt: span.startsAt, endsAt: span.endsAt };
    if (!now.follows) {
      await patchItem(now.itemId, { ...span, expectedRecurrence: null }, t.eventUpdateFailed);
      held.saved(new Map(), (entry) => (entry.itemId === now.itemId ? { ...entry, ...at } : entry));
      params.patch(now.itemId, span);
      return;
    }
    const recurrenceId = now.recurrenceId ?? undefined;
    const series = await seriesAsSeen(now, seriesId, repeats);
    const response = await apiClient[":id"].items.$post({
      param: { id: spaceId },
      json: { ...dataOf(series), ...span, recurringEventId: seriesId, recurrenceId },
    });
    // The server answers 400 when the series has no such event any more, or is none.
    if (!response.ok) throw await refusalOf(response, t.eventCreateFailed, [400, 404]);
    const own = await response.json();
    held.saved(new Map(), (entry) =>
      entry.follows && entry.seriesId === seriesId && entry.recurrenceId === now.recurrenceId
        ? { ...entry, ...at, itemId: own.id, follows: false }
        : entry,
    );
  };

  /** This event and the following ones: the server cuts the series and goes on with a new one from here. */
  const changeFollowing = async (now: Current, seriesId: string, next: TimeCalendarTimes, seen: Repetition | undefined) => {
    if (!now.recurrenceId || !now.startsAt || !now.endsAt) throw new Error(t.recurringDataMissing);
    const from = now.recurrenceId;
    const series = await seriesAsSeen(now, seriesId, seen);
    let span = spanOf(next);
    if (!now.follows) {
      // An event that was changed on its own stands beside its date. The series moves as far as the event does.
      const length = Date.parse(series.endsAt ?? now.endsAt) - Date.parse(series.startsAt ?? now.startsAt);
      span = {
        startsAt: movedAlong(from, now.startsAt, next.start, dateConfig),
        endsAt: movedAlong(new Date(Date.parse(from) + length).toISOString(), now.endsAt, next.end, dateConfig),
        allDay: next.allDay,
      };
    }
    const response = await apiClient[":id"].items[":itemId"].recurrence.split.$post({
      param: { id: spaceId, itemId: seriesId },
      json: { recurrenceId: from, ...span },
    });
    // 400: it is no series any more.
    if (!response.ok) throw await refusalOf(response, t.recurringEventUpdateFailed, [400, 404]);
    const later = await response.json();
    const repeats = new Map([[later.id, repetitionOf(later)]]);
    if (later.id !== seriesId) {
      cutFrom.set(later.id, seriesId);
      // The cut gave the events before it an end.
      await readItem(seriesId, "").then(
        (series) => repeats.set(seriesId, repetitionOf(series)),
        () => {},
      );
    }
    held.saved(
      repeats,
      (entry) =>
        entry.seriesId === seriesId && entry.recurrenceId && (later.id === seriesId || Date.parse(entry.recurrenceId) >= Date.parse(from))
          ? { ...movedWith(entry, from, new Date(span.startsAt), dateConfig), seriesId: later.id }
          : entry,
      // From its first event on the whole series moved.
      later.id === seriesId && Date.parse(span.startsAt) !== Date.parse(from) ? seriesId : undefined,
    );
  };

  /** The whole series moves as far as the event did, counted on the clock. */
  const changeWhole = async (now: Current, seriesId: string, next: TimeCalendarTimes, repeats: Repetition | undefined) => {
    const { startsAt, endsAt } = await seriesAsSeen(now, seriesId, repeats);
    if (!now.startsAt || !now.endsAt || !startsAt || !endsAt) throw new Error(t.recurringDataMissing);
    const start = movedAlong(startsAt, now.startsAt, next.start, dateConfig);
    const saved = await patchItem(
      seriesId,
      {
        startsAt: start,
        // Every event is as long as this one was made, also when this was saved before and only the answer was lost. One that
        // was changed on its own has a length of its own, so there only the difference counts.
        endsAt: now.follows
          ? movedAlong(start, next.start.toISOString(), next.end, dateConfig)
          : movedAlong(endsAt, now.endsAt, next.end, dateConfig),
        allDay: next.allDay,
        expectedRecurrence: repeats,
      },
      t.eventUpdateFailed,
    );
    held.saved(
      new Map([[seriesId, repetitionOf(saved)]]),
      (entry) => (entry.seriesId === seriesId ? movedWith(entry, startsAt, new Date(saved.startsAt ?? startsAt), dateConfig) : entry),
      Date.parse(start) === Date.parse(startsAt) ? undefined : seriesId,
    );
  };

  const changeSeries = async (entry: Held, next: TimeCalendarTimes): Promise<boolean> => {
    const { item } = entry;
    const shownId = rootOf(item);
    let read: Repetition | undefined;
    if (held.repeats(entry, shownId) === undefined) {
      // Only an event that was changed on its own is in view. How its series repeats is read before the question opens.
      read = repetitionOf(await readItem(shownId, t.eventLoadFailed).catch(refused));
      if (!read) return refused(new Error(t.repetitionChangedNotMoved));
    }
    const scope = await params.askScope();
    if (!scope) return false;
    if (scope !== "occurrence") params.settleRemovals(shownId);
    return inTurn(shownId, async () => {
      const now = held.current(entry);
      const seriesId = now.seriesId ?? shownId;
      const repeats = held.repeats(entry, seriesId) ?? read;
      if (scope === "occurrence") await changeOccurrence(now, seriesId, next, repeats);
      else {
        if (scope === "future") await changeFollowing(now, seriesId, next, repeats);
        else await changeWhole(now, seriesId, next, repeats);
        // Its item moved along with the series. Its length is its own, so the item gets exactly the times of the drop.
        if (!now.follows) await changeOccurrence(now, seriesId, next);
      }
      params.outdated();
      // Other events of the series moved with it, or this one has another id now: only the server knows them. An event that
      // had an item of its own stands at its new times already.
      const refreshed = params.refresh();
      if (now.follows) await refreshed;
      return true;
    }).catch(refused);
  };

  /** Another time for an entry, or another length. */
  const change = async (id: string, next: TimeCalendarTimes): Promise<boolean> => {
    const entry = heldEntry(id);
    const { item } = entry;
    if (isOccurrence(item)) return changeSeries(entry, next);
    const task = isCalendarTask(item);
    const deadline = deadlineAt(next, dateConfig);
    // A task planned into a time slot keeps its deadline.
    const times = task ? { deadline, startsAt: null, endsAt: null, allDay: false } : spanOf(next);
    await inTurn(item.id, async () => {
      const expectedRecurrence = held.repeats(entry, item.id) ?? null;
      const saved = await patchItem(item.id, { ...times, expectedRecurrence }, task ? t.deadlineUpdateFailed : t.eventTimeUpdateFailed);
      held.saved(new Map([[item.id, repetitionOf(saved)]]));
      params.patch(item.id, task ? { deadline, deadlineAllDay: isDateOnlyDeadline(deadline) } : spanOf(next));
    }).catch(refused);
    void params.refresh();
    return true;
  };

  /**
   * A new item with the entry's fields, at `next` where the calendar dropped it, which then says so itself, or at the time
   * the entry has once everything sent for it before is saved. Of an event in a series the copy is one event, without the
   * series.
   */
  const copy = async (id: string, next?: TimeCalendarTimes): Promise<{ id: string }> => {
    const entry = heldEntry(id);
    const { item } = entry;
    const made = await inTurn(rootOf(item), async () => {
      const { follows, seriesId, itemId, startsAt, endsAt } = held.current(entry);
      const inSeries = follows && seriesId;
      const source = dataOf(await readItem(inSeries ? seriesId : itemId, t.entryCopyFailed));
      const times = next
        ? isCalendarTask(item)
          ? { deadline: deadlineAt(next, dateConfig) }
          : spanOf(next)
        : // The series has the times of its first event.
          inSeries && startsAt && endsAt
          ? { startsAt, endsAt }
          : {};
      const data = { ...source, ...times };
      return params.create(JSON.stringify(data), data, t.entryCopyFailed);
    }).catch(refused);
    if (!next) params.toast(t.entryCopied({ item: item.title }), { status: "ok" });
    await params.refresh();
    return { id: made.id };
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

  /** Deletes an entry, of a series only what the person chose. The page may be closing, so the request outlives it. */
  const remove = (entry: Held, scope: RecurringScope | null): Promise<void> =>
    inTurn(rootOf(entry.item), async () => {
      const now = held.current(entry);
      const seriesId = scope && now.seriesId;
      const removed = await deleteEvents(
        spaceId,
        seriesId ? { seriesId, recurrenceId: now.recurrenceId, scope } : { itemId: now.itemId },
        t.deleteItemFailed,
        { keepalive: true },
      );
      // An event or a series that is gone already is what the person wanted. A date the series does not have is not.
      if (removed === "unknown" && seriesId && scope !== "series") throw new Error(t.entryNotFound);
      if (seriesId && scope === "future" && removed !== "all")
        await readItem(seriesId, "").then(
          (series) => held.saved(new Map([[seriesId, repetitionOf(series)]])),
          () => {},
        );
      params.outdated();
    });

  return { change, copy, check, remove, readItem, patchItem };
};
