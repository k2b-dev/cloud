import { type DateContext, dates } from "@k2b/stdlib";
import type { ShowToast, TimeCalendarTimes } from "@k2b/ui/v2";
import { apiClient } from "@/api/client";
import type { CalendarItem, SpaceItem } from "@/contracts";
import { isDateOnlyDeadline } from "@/presentation/deadline";
import { type Repetition, repetitionOf, sameSeries, seenSeries } from "@/presentation/recurrence";
import type { RetryToast } from "../../../lib/feedback";
import { ChangedMeanwhileError, readSaveError } from "../../../lib/response";
import type { useSpaceMessages } from "../../messages";
import { resolveCompletionClaim } from "../shared/claim/claim";
import { confirmCompletion, setItemCompleted } from "../shared/completion";
import { createOnce } from "../shared/create-once";
import { deleteEvents } from "../shared/delete-events";
import type { ItemFormData } from "../shared/item-form/types";
import type { Answers } from "./answers";
import { isCalendarTask } from "./colors";
import { isOccurrence, openedItem } from "./events";
import { type Current, type Held, type HeldEntries, isEarlierPart, movedAlong, movedWith, rootOf } from "./held";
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

/** What a change of a whole item says about the repetition that the person saw. The server does not compare the excluded dates. */
const expected = (repeats: Repetition | undefined) => repeats && { rrule: repeats.rrule, dtstart: repeats.dtstart };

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
 * Whatever names an event of a series, or the times of an item, also says which repetition the person saw (`held.ts`), so
 * the server refuses it when someone else changed that in between. Changes of one series run one after another, because
 * each of them starts from what the last one left.
 */
export const createCalendarWrites = (params: {
  spaceId: string;
  currentUserId: string;
  dateConfig?: DateContext;
  t: ReturnType<typeof useSpaceMessages>;
  toast: ShowToast;
  retryToast: RetryToast;
  held: HeldEntries;
  answers: Answers;
  askScope: () => Promise<RecurringScope | null>;
  /** Sends what still waits for "Undo" to go in this series, before the series changes. */
  settleRemovals: (seriesId: string) => void;
  /** Shows a change the server has taken before the entries are read again. */
  patch: (itemId: string, change: Partial<CalendarItem>) => void;
  /** The server has something else than any read that is under way. */
  outdated: () => void;
  /** Reads the entries again; resolves when they are in, and says itself when that fails. */
  refresh: () => Promise<void>;
}) => {
  const { spaceId, dateConfig, t, held } = params;
  const show = (id: string, change: Partial<CalendarItem>) => held.show(id, (itemId) => params.patch(itemId, change));

  /** Why the server refused. Its words for an entry it does not know are not for people. */
  const refusalOf = async (
    response: Pick<Response, "json" | "status">,
    failed: string,
    unknown: readonly number[] = [404],
  ): Promise<Error> =>
    unknown.includes(response.status)
      ? new Error(t.entryNotFound)
      : readSaveError(response, { changed: { RECURRENCE_CONFLICT: t.repetitionChangedNotMoved }, failed });
  const changedMeanwhile = () => new ChangedMeanwhileError(t.repetitionChangedNotMoved, "RECURRENCE_CONFLICT");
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

  /** What was sent last for each item or series. Resolves with the reason when it was a move of a series that failed. */
  const turns = new Map<string, Promise<unknown>>();
  /** The series that a later one was cut from: both go on in one row. */
  const cutFrom = new Map<string, string>();
  /**
   * Runs what changes one item or series after what was sent for it before; at once when nothing was. A move of a series
   * was made on top of the one before it, so it fails with that one.
   */
  const inTurn = <T>(itemId: string, run: () => Promise<T>, kind?: "move"): Promise<T> => {
    let key = itemId;
    for (let first = cutFrom.get(key); first; first = cutFrom.get(key)) key = first;
    const before = turns.get(key);
    const answer = before
      ? before.then((failed) => {
          if (failed && kind === "move") throw failed;
          return run();
        })
      : run();
    const done = answer.then(
      () => undefined,
      (error: unknown) => (kind === "move" ? error : undefined),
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
    const own = now.follows ? undefined : await readItem(now.itemId, t.eventLoadFailed);
    // The date that an event of its own stands for goes along with its series.
    const left = own && (own.recurringEventId !== seriesId || Date.parse(own.recurrenceId ?? "") !== Date.parse(now.recurrenceId ?? ""));
    if (left || !repeats || !sameSeries(repeats, repetitionOf(series), dateConfig)) throw changedMeanwhile();
    return series;
  };

  /** How the earlier part of a series repeats after this person cut it. Nothing when someone else went on from there. */
  const earlierPart = async (seriesId: string, before: Repetition): Promise<Repetition | undefined> => {
    const now = await readItem(seriesId, "").then(repetitionOf, () => undefined);
    return now && isEarlierPart(before, now, dateConfig) ? now : undefined;
  };

  /** Only this event: it gets an item of its own, or already has one. */
  const changeOccurrence = async (
    id: string,
    now: Current,
    seriesId: string,
    next: TimeCalendarTimes,
    isLate: () => boolean,
    repeats?: Repetition,
  ) => {
    const span = spanOf(next);
    const at = { startsAt: span.startsAt, endsAt: span.endsAt };
    if (!now.follows) {
      await patchItem(now.itemId, { ...span, expectedRecurrence: null }, t.eventUpdateFailed);
      held.saved(new Map(), (entry) => (entry.itemId === now.itemId ? { ...entry, ...at } : entry));
      show(id, span);
      return;
    }
    const recurrenceId = now.recurrenceId ?? undefined;
    const series = await seriesAsSeen(now, seriesId, repeats);
    const response = await apiClient[":id"].items.$post({
      param: { id: spaceId },
      json: { ...dataOf(series), ...span, recurringEventId: seriesId, recurrenceId, expectedRecurrence: seenSeries(repeats) },
    });
    // The server answers 400 when the series has no such event any more, or is none.
    if (!response.ok) throw await refusalOf(response, t.eventCreateFailed, [400, 404]);
    const own = await response.json();
    if (isLate()) return;
    held.alone(own.id, id);
    held.saved(new Map(), (entry) =>
      entry.follows && entry.seriesId === seriesId && entry.recurrenceId === now.recurrenceId
        ? { ...entry, ...at, itemId: own.id, follows: false }
        : entry,
    );
    show(id, span);
  };

  /** This event and the following ones: the server cuts the series and goes on with a new one from here. */
  const changeFollowing = async (
    id: string,
    now: Current,
    seriesId: string,
    next: TimeCalendarTimes,
    seen: Repetition | undefined,
    isLate: () => boolean,
  ) => {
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
      json: { recurrenceId: from, ...span, expectedRecurrence: seenSeries(seen) },
    });
    // 400: it is no series any more.
    if (!response.ok) throw await refusalOf(response, t.recurringEventUpdateFailed, [400, 404]);
    const later = await response.json();
    const repeats = new Map<string, Repetition>([[later.id, repetitionOf(later)]]);
    if (later.id !== seriesId) {
      cutFrom.set(later.id, seriesId);
      // The cut gave the events before it an end.
      const earlier = await earlierPart(seriesId, repetitionOf(series));
      if (earlier) repeats.set(seriesId, earlier);
    }
    // A read that began before the server had it brings the old times.
    params.outdated();
    if (isLate()) return;
    held.moved(series, from, later);
    const { rrule } = later.recurrence ?? series.recurrence ?? { rrule: "" };
    held.saved(repeats, (entry) =>
      entry.seriesId === seriesId && entry.recurrenceId && (later.id === seriesId || Date.parse(entry.recurrenceId) >= Date.parse(from))
        ? { ...movedWith(entry, from, new Date(span.startsAt), rrule, dateConfig), seriesId: later.id }
        : entry,
    );
    if (now.follows) show(id, spanOf(next));
  };

  /** The whole series moves as far as the event did, counted on the clock. */
  const changeWhole = async (
    id: string,
    now: Current,
    seriesId: string,
    next: TimeCalendarTimes,
    repeats: Repetition | undefined,
    isLate: () => boolean,
  ) => {
    const series = await seriesAsSeen(now, seriesId, repeats);
    const { startsAt, endsAt } = series;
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
        expectedRecurrence: expected(repeats),
      },
      t.eventUpdateFailed,
    );
    params.outdated();
    if (isLate()) return;
    held.moved(series, startsAt, saved);
    const { rrule } = saved.recurrence ?? series.recurrence ?? { rrule: "" };
    held.saved(new Map([[seriesId, repetitionOf(saved)]]), (entry) =>
      entry.seriesId === seriesId ? movedWith(entry, startsAt, new Date(saved.startsAt ?? startsAt), rrule, dateConfig) : entry,
    );
    if (now.follows) show(id, spanOf(next));
  };

  /**
   * How the series of an event repeats when only events that were changed on their own are in view, so the calendar does
   * not know it. The read starts here, when the person takes the event, and the question opens meanwhile. After a failure
   * the next call reads again. Nothing when the calendar knows it.
   */
  const unseenRepetition = (entry: Held): (() => Promise<Repetition | undefined>) => {
    const seriesId = rootOf(entry.item);
    const load = async (): Promise<Repetition | undefined> => {
      if (held.repeats(entry, seriesId) !== undefined) return undefined;
      const read = repetitionOf(await readItem(seriesId, t.eventLoadFailed));
      const { itemId, recurrenceId } = held.current(entry);
      const own = await readItem(itemId, t.eventLoadFailed);
      // The date that the event stands for goes along with its series, so another one says that the series was moved.
      if (!read || Date.parse(own.recurrenceId ?? "") !== Date.parse(recurrenceId ?? "")) throw changedMeanwhile();
      return read;
    };
    let reading: Promise<Repetition | undefined> | undefined;
    const read = () => {
      reading ??= load().catch((error: unknown) => {
        reading = undefined;
        throw error;
      });
      return reading;
    };
    // Who asks for it says what became of it.
    void read().catch(() => {});
    return read;
  };

  const changeSeries = async (id: string, entry: Held, next: TimeCalendarTimes): Promise<boolean> => {
    const { item } = entry;
    const shownId = rootOf(item);
    const unseen = unseenRepetition(entry);
    const scope = await params.askScope();
    if (!scope) return false;
    if (scope !== "occurrence") params.settleRemovals(shownId);
    const send = async (isLate: () => boolean) => {
      const now = held.current(entry);
      const seriesId = now.seriesId ?? shownId;
      // Only this one: an event that the calendar has without its series has an item of its own.
      const repeats = held.repeats(entry, seriesId) ?? (scope === "occurrence" ? undefined : await unseen());
      if (scope === "occurrence") await changeOccurrence(id, now, seriesId, next, isLate, repeats);
      else {
        if (scope === "future") await changeFollowing(id, now, seriesId, next, repeats, isLate);
        else await changeWhole(id, now, seriesId, next, repeats, isLate);
        // Its item moved along with the series. Its length is its own, so the item gets exactly the times of the drop.
        if (!now.follows) await changeOccurrence(id, now, seriesId, next, isLate);
      }
      params.outdated();
    };
    await inTurn(shownId, () => params.answers.send(send), "move").catch(refused);
    // Where the other events of the series are now, only the server knows. This one stands at its new times already.
    void params.refresh();
    return true;
  };

  /** Another time for an entry, or another length. */
  const change = async (id: string, next: TimeCalendarTimes): Promise<boolean> => {
    const entry = heldEntry(id);
    const { item } = entry;
    if (isOccurrence(item)) return changeSeries(id, entry, next);
    const task = isCalendarTask(item);
    const deadline = deadlineAt(next, dateConfig);
    // A task planned into a time slot keeps its deadline.
    const times = task ? { deadline, startsAt: null, endsAt: null, allDay: false } : spanOf(next);
    await inTurn(item.id, async () => {
      const expectedRecurrence = expected(held.repeats(entry, item.id)) ?? null;
      const saved = await patchItem(item.id, { ...times, expectedRecurrence }, task ? t.deadlineUpdateFailed : t.eventTimeUpdateFailed);
      held.saved(new Map([[item.id, repetitionOf(saved)]]));
      show(id, task ? { deadline, deadlineAllDay: isDateOnlyDeadline(deadline) } : spanOf(next));
    }).catch(refused);
    void params.refresh();
    return true;
  };

  /**
   * A new item with the entry's fields, at `next` where the calendar dropped it, or at the time the entry has once
   * everything sent for it before is saved. Of an event in a series the copy is one event, without the series. Every
   * copy is one of its own; only "Try again" in the message about a failure is another try for the same one.
   */
  const copy = async (id: string, next?: TimeCalendarTimes): Promise<{ id: string } | false> => {
    const entry = heldEntry(id);
    const { item } = entry;
    const create = createOnce(spaceId, t);
    let data: ItemFormData | undefined;
    const read = async (): Promise<ItemFormData> => {
      const { follows, seriesId, itemId, startsAt, endsAt } = held.current(entry);
      const inSeries = follows && seriesId;
      const source = dataOf(await readItem(inSeries ? seriesId : itemId, t.entryCopyFailed));
      if (next) return { ...source, ...(isCalendarTask(item) ? { deadline: deadlineAt(next, dateConfig) } : spanOf(next)) };
      // The series has the times of its first event.
      return { ...source, ...(inSeries && startsAt && endsAt && { startsAt, endsAt }) };
    };
    const attempt = async (says: boolean): Promise<{ id: string } | false> => {
      try {
        const made = await inTurn(rootOf(item), async () => {
          data ??= await read();
          return create(data, t.entryCopyFailed);
        }).catch(refused);
        if (says) params.toast(t.entryCopied({ item: item.title }), { status: "ok" });
        await params.refresh();
        return { id: made.id };
      } catch (error) {
        const reason = error instanceof Error ? error.message : t.entryCopyFailed;
        params.retryToast(reason, () => void attempt(true));
        return false;
      }
    };
    // The calendar says itself what it dropped.
    return attempt(next === undefined);
  };

  /**
   * Checks a task off or opens it again. The reader's own claim goes with it; someone else's is taken over only after a
   * question. The toast confirms it and offers Undo.
   */
  const check = async (id: string, item: CalendarItem, completed: boolean): Promise<boolean> => {
    const { itemId } = openedItem(item);
    const previous = await readItem(itemId, t.updateFailed).catch(refused);
    const claim = await resolveCompletionClaim(previous.claim, params.currentUserId, completed, t);
    if (!claim) return false;
    const changed = await setItemCompleted({ spaceId, itemId, completed, ...claim }, t.updateFailed).catch(refused);
    show(id, { completedAt: changed.completedAt });
    confirmCompletion({ spaceId, previous, changed, currentUserId: params.currentUserId }, t, params.toast);
    void params.refresh();
    return true;
  };

  /** What was sent to be deleted before. Its answer can be lost, and then it is gone at the next try. */
  const tried = new WeakSet<Held>();
  /**
   * Deletes an entry, of a series only what the person chose. The page may be closing, so the request outlives it.
   * `unseen` says how the series repeats when the calendar does not know it.
   */
  const remove = (entry: Held, scope: RecurringScope | null, unseen?: () => Promise<Repetition | undefined>): Promise<void> =>
    inTurn(rootOf(entry.item), async () => {
      const now = held.current(entry);
      if (scope !== "series" && held.isMoved(entry)) throw changedMeanwhile();
      // An event with an item of its own goes by that, whatever became of its date.
      const seriesId = scope === "occurrence" && !now.follows ? null : scope && now.seriesId;
      const seen = seriesId && scope !== "series" ? (held.repeats(entry, seriesId) ?? (await unseen?.())) : undefined;
      if (seriesId && scope !== "series" && !seen) throw changedMeanwhile();
      const isRetry = tried.has(entry);
      tried.add(entry);
      const removed = await deleteEvents(
        spaceId,
        seriesId && scope ? { seriesId, recurrenceId: now.recurrenceId, scope, seen } : { itemId: now.itemId },
        { failed: t.deleteItemFailed, changed: t.repetitionChangedNotMoved },
        { keepalive: true },
      );
      // An event or a series that is gone already is what the person wanted. A date the series does not have is not.
      if (removed === "unknown" && seriesId && scope !== "series" && !isRetry) throw new Error(t.entryNotFound);
      if (seriesId && scope === "future" && removed !== "all") {
        const earlier = await earlierPart(seriesId, seen ?? null);
        if (earlier) held.saved(new Map([[seriesId, earlier]]));
      }
      params.outdated();
    });

  return { change, copy, check, remove, unseenRepetition, readItem, patchItem };
};
