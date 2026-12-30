import { batch, createEffect, on, onCleanup, untrack } from "solid-js";
import { useToast } from "../toast";
import type { Calendar } from "./calendar";
import { keyOfDay } from "./days";
import { type Entry, readEntry } from "./entries";
import { entryMessages } from "./entry-messages";
import type { TimeCalendarAnswer, TimeCalendarEvent } from "./types";

/** Another place for a change on its way, which turned out only when it had its turn. Its place in the order stays. */
export type PutElsewhere = (place: Pick<TimeCalendarEvent, "start" | "end" | "allDay">) => void;
/**
 * Shows a change at once and keeps it until the application has answered. `failed` says why it did not, instead of a
 * message, and `listed` is the event before the change, for one that only the list of a day had.
 */
export type SaveChange = (
  next: TimeCalendarEvent,
  save: (put: PutElsewhere) => TimeCalendarAnswer,
  failed?: (message: string | undefined) => void,
  listed?: TimeCalendarEvent,
) => Promise<"saved" | "back" | "failed">;

/** What someone can change here, to compare. Everything else of an event always is what the application gives. */
type Values = { readonly times: string; readonly done: boolean };
type Field = keyof Values;
const FIELDS: readonly Field[] = ["times", "done"];

/**
 * How long a new entry, and one that only the list of a day had, waits for the application's own event after the answer,
 * once other events have come. Then the application shows it in another way or not at all, such as behind a filter.
 */
const OWN_EVENT = 30_000;

type Change = {
  next: TimeCalendarEvent;
  values: Values;
  readonly fields: readonly Field[];
  /** What the application may still give because it has not heard of the change yet. */
  readonly old: readonly Values[];
  /** The calendar made this event up: nobody has given it yet. */
  readonly isNew: boolean;
  /** Only the list of a day had the event when it was moved. The calendar shows it at its new place until the application gives it. */
  readonly isLent: boolean;
  /** The application's events when it was made, and their ids. */
  readonly given: readonly TimeCalendarEvent[];
  readonly known: ReadonlySet<string>;
  readonly before: Change | undefined;
  state: "asked" | "saved" | "back";
  /** The last request for a day when it was saved. Every later one is answered by someone who knows of the change. */
  savedAt: number;
  /** When it was saved. */
  savedTime: number;
  /** The id that the application gave a new entry, if its answer said so. */
  own?: string;
};

const find = (events: readonly TimeCalendarEvent[], id: string) => events.find((event) => event.id === id);
/** The event as the application gives it now, with the change on it. */
const withChange = (event: TimeCalendarEvent, { next, fields }: Change): TimeCalendarEvent => ({
  ...event,
  ...(fields.includes("times") && { start: next.start, end: next.end, allDay: next.allDay }),
  ...(fields.includes("done") && { done: next.done }),
});

/** The id in the answer to a new entry. */
const ownId = (answer: unknown): string | undefined =>
  typeof answer === "object" && answer !== null && "id" in answer && typeof answer.id === "string" ? answer.id : undefined;
const titleOf = ({ title }: Entry) => title.trim().toLowerCase();
/** The application's event for a new entry, while no answer names it: it has another id, but the same title and times. */
export const isSameEntry = (made: Entry, given: Entry): boolean =>
  titleOf(given) === titleOf(made) && given.from === made.from && given.to === made.to && given.allDay === made.allDay;
/** The same where the application changed something about it, such as "Copy of …" or a rounded time. */
const isLikeEntry = (made: Entry, given: Entry): boolean =>
  titleOf(made) !== "" && titleOf(given).includes(titleOf(made)) && given.first === made.first;

/**
 * Changes that are on their way. Each lives by itself, neither in the application's events nor in the answer of a list, and
 * lies on whichever of them shows the event. A refused one goes back and says why. One that stands stays until the
 * application's own events show it: new events that still hold the old state are no answer, because someone else may have
 * changed something else. It also ends with the first answer of `loadDay` that was asked for after it was saved. From then
 * on the answer counts, also when it says something else. A newer change of the same event takes the place of an older one.
 *
 * An event that only the list of a day had stands in the calendar once it was moved, because that list has closed and the
 * application may not give the event for a long time. An answer that shows it in its new place is no reason to take it away
 * again: only the application's own event is, or a word that it is somewhere else or gone.
 */
export const createChanges = (calendar: Calendar): SaveChange => {
  const show = useToast();
  const latest = new Map<string, Change>();
  /** The application's events that took the place of a new entry. Each of them does so once. */
  const taken = new Set<string>();
  const events = () => untrack(() => calendar.props.events);
  const valuesOf = (event: TimeCalendarEvent): Values => {
    const entry = readEntry(event, untrack(calendar.zone));
    return { times: entry ? `${entry.from} ${entry.to} ${entry.allDay}` : "", done: event.done === true };
  };

  /** The application's events show the change, or something else that is newer than what they showed before it. */
  const isTold = ({ values, fields, old }: Change, event: TimeCalendarEvent) => {
    const now = valuesOf(event);
    return fields.every((field) => now[field] === values[field] || !old.some((before) => now[field] === before[field]));
  };
  /** The application's own events for the new entries, by the made-up ids. The one it named counts, else what fits best. */
  const ownEvents = (): ReadonlyMap<string, string> => {
    const own = new Map<string, string>();
    const made = [...latest].filter(([, { isNew }]) => isNew);
    if (made.length === 0) return own;
    const zone = untrack(calendar.zone);
    const used = new Set(taken);
    for (const [id, change] of made) {
      if (change.own === undefined) continue;
      used.add(change.own);
      if (find(events(), change.own)) own.set(id, change.own);
    }
    const fresh = events().flatMap((event) => {
      if (used.has(event.id) || made.every(([, { known }]) => known.has(event.id))) return [];
      return readEntry(event, zone) ?? [];
    });
    for (const fits of [isSameEntry, isLikeEntry]) {
      for (const [id, { next, known, own: named, state }] of made) {
        // Before the answer it can still be someone else's with a similar title, and the new one would vanish.
        const early = fits === isLikeEntry && state !== "saved";
        const entry = early || named !== undefined || own.has(id) ? undefined : readEntry(next, zone);
        const found = entry && fresh.find((given) => !used.has(given.id) && !known.has(given.id) && fits(entry, given));
        if (!found) continue;
        own.set(id, found.id);
        used.add(found.id);
      }
    }
    return own;
  };
  /** The application gives all events of the day on which this one begins. */
  const givesDayOf = ({ first }: Entry): boolean => untrack(() => calendar.isLoaded(first) && !calendar.props.omitted?.[keyOfDay(first)]);
  const isDone = (id: string, change: Change, own: string | undefined): boolean => {
    if (change.state !== "saved") return false;
    const waited = events() !== change.given && calendar.clock.now() - change.savedTime >= OWN_EVENT;
    if (change.isNew) return own !== undefined || waited;
    const said = untrack(calendar.lent.said);
    const isNewer = said.call > change.savedAt;
    const event = find(events(), id);
    const answer = isNewer ? said.events.get(id) : undefined;
    // An answer that shows the change says nothing about events that do not have it yet.
    const isElsewhere = !!answer && !change.fields.every((field) => valuesOf(answer)[field] === change.values[field]);
    if (event) return isTold(change, event) || isElsewhere;
    if (change.isLent) {
      const entry = readEntry(change.next, untrack(calendar.zone));
      if (!entry || isElsewhere) return true;
      const isGone = isNewer && !answer && said.day !== undefined && entry.first <= said.day && entry.until >= said.day;
      return isGone || (waited && givesDayOf(entry));
    }
    // The answer to a list that shows can still be one from before the change. The next list asks anew.
    return isNewer || untrack(calendar.window)?.kind !== "day";
  };
  const draw = () => {
    if (latest.size === 0 && untrack(calendar.changed).size === 0 && untrack(calendar.changedRest).size === 0) return;
    const [shown, rest] = [new Map<string, TimeCalendarEvent>(), new Map<string, TimeCalendarEvent>()];
    const said = untrack(calendar.lent.said).events;
    const owns = ownEvents();
    calendar.setOwnEvents(owns);
    for (const [id, change] of [...latest]) {
      const own = owns.get(id);
      if (isDone(id, change, own)) {
        latest.delete(id);
        if (own !== undefined) taken.add(own);
        continue;
      }
      // The application's own event can be there before its answer.
      if (own !== undefined) continue;
      const [event, answer] = [find(events(), id), said.get(id)];
      if (event) shown.set(id, withChange(event, change));
      else if (change.isLent) shown.set(id, withChange(answer ?? change.next, change));
      else if (answer) rest.set(id, withChange(answer, change));
      else if (change.isNew) shown.set(id, change.next);
      // Everyone else has none at the moment: someone took it away, or the list still asks for it.
    }
    batch(() => {
      calendar.setChanged(shown);
      calendar.setChangedRest(rest);
    });
  };
  createEffect(on([() => calendar.props.events, calendar.window, calendar.lent.said], draw, { defer: true }));
  const waits = new Set<() => void>();
  let gone = false;
  onCleanup(() => {
    gone = true;
    for (const stop of waits) stop();
  });
  /** Looks again when an entry has waited long enough, because no more events may come. */
  const drawLater = () => {
    // The answer can come after the calendar has left the page.
    if (gone) return;
    const stop = calendar.clock.after(OWN_EVENT, () => {
      waits.delete(stop);
      draw();
    });
    waits.add(stop);
  };

  /** Back to the change before this one, unless that one was refused as well. */
  const goBack = (id: string, change: Change) => {
    change.state = "back";
    if (latest.get(id) !== change) return;
    let { before } = change;
    while (before?.state === "back") before = before.before;
    if (before) latest.set(id, before);
    else latest.delete(id);
    draw();
  };
  return async (next, save, failed, listed) => {
    const { id } = next;
    const event = find(events(), id);
    const before = latest.get(id);
    const rest = untrack(calendar.lent.rest).get(id)?.event;
    const shown = untrack(calendar.index).get(id)?.event ?? rest ?? event ?? listed;
    const values = valuesOf(next);
    const was = shown && valuesOf(shown);
    // What an earlier one changed still belongs to it.
    const fields = FIELDS.filter((field) => values[field] !== was?.[field] || before?.fields.includes(field));
    const isNew = calendar.isMade(id);
    const mine: Change = {
      next,
      values,
      fields,
      old: [...(was ? [was] : []), ...(event ? [valuesOf(event)] : []), ...(before?.old ?? [])],
      isNew,
      // One that someone took away meanwhile does not come back with an Undo.
      isLent: !isNew && !event && fields.includes("times") && (listed !== undefined || before?.isLent === true),
      given: events(),
      known: new Set(events().map((given) => given.id)),
      before,
      state: "asked",
      savedAt: 0,
      savedTime: 0,
    };
    latest.set(id, mine);
    draw();
    const put: PutElsewhere = (place) => {
      const { times } = mine.values;
      const later: Change[] = [];
      for (let one = latest.get(id); one && one !== mine; one = one.before) later.unshift(one);
      // A later one that only checked the task off stands where this one does.
      for (const one of [mine, ...later]) {
        if (one.values.times !== times) break;
        one.next = { ...one.next, ...place };
        one.values = valuesOf(one.next);
      }
      draw();
    };
    try {
      const answer = await save(put);
      if (answer === false) {
        goBack(id, mine);
        return "back";
      }
      if (mine.isNew) mine.own = ownId(answer);
      mine.state = "saved";
      mine.savedAt = calendar.asked();
      mine.savedTime = calendar.clock.now();
      if (mine.isNew || mine.isLent) drawLater();
      draw();
      return "saved";
    } catch (error) {
      goBack(id, mine);
      const reason = (error instanceof Error && error.message) || undefined;
      if (failed) failed(reason);
      else show(reason ?? entryMessages(calendar.words().locale).notSaved, { status: "bad" });
      return "failed";
    }
  };
};
