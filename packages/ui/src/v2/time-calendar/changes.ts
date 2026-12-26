import { createEffect, on, onCleanup, untrack } from "solid-js";
import { useToast } from "../toast";
import type { Calendar } from "./calendar";
import { type Entry, readEntry } from "./entries";
import { entryMessages } from "./entry-messages";
import type { TimeCalendarAnswer, TimeCalendarEvent } from "./types";

/** Shows a change at once and keeps it until the application has answered. `failed` says why it did not, instead of a message. */
export type SaveChange = (
  next: TimeCalendarEvent,
  save: () => TimeCalendarAnswer,
  failed?: (message: string | undefined) => void,
) => Promise<"saved" | "back" | "failed">;

/** What someone can change here, to compare. Everything else of an event always is what the application gives. */
type Values = { readonly times: string; readonly done: boolean };
type Field = keyof Values;
const FIELDS: readonly Field[] = ["times", "done"];

/**
 * How long a new entry waits for the application's own event after the answer, once other events have come. Then the
 * application shows it in another way or not at all, such as behind a filter.
 */
const OWN_EVENT = 30_000;

type Change = {
  readonly next: TimeCalendarEvent;
  readonly values: Values;
  readonly fields: readonly Field[];
  /** What the application may still give because it has not heard of the change yet. */
  readonly old: readonly Values[];
  /** Where the event came from: the application's events, the loaded list of a day, or the calendar made it up. */
  readonly from: "events" | "list" | "new";
  /** The application's events when it was made, and their ids. */
  readonly given: readonly TimeCalendarEvent[];
  readonly known: ReadonlySet<string>;
  readonly before: Change | undefined;
  state: "asked" | "saved" | "back";
  savedAt: number;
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
 * Changes that are on their way. A refused one goes back and says why; one that stands stays until the application's own
 * events show it. New events that still hold the old state are no answer: someone else may have changed something else.
 * A newer change of the same event takes the place of an older one.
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
    const made = [...latest].filter(([, { from }]) => from === "new");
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
  const isDone = (id: string, change: Change, own: string | undefined): boolean => {
    if (change.state !== "saved") return false;
    if (change.from === "new") {
      return own !== undefined || (events() !== change.given && calendar.clock.now() - change.savedAt >= OWN_EVENT);
    }
    const event = find(events(), id);
    if (event) return isTold(change, event);
    // A list asks for its day anew each time it opens.
    return change.from === "events" || calendar.lentEntry(id) === undefined;
  };
  const draw = () => {
    if (latest.size === 0 && untrack(calendar.changed).size === 0) return;
    const shown = new Map<string, TimeCalendarEvent>();
    const owns = ownEvents();
    calendar.setOwnEvents(owns);
    for (const [id, change] of [...latest]) {
      const event = find(events(), id);
      const own = owns.get(id);
      if (isDone(id, change, own)) {
        latest.delete(id);
        if (own !== undefined) taken.add(own);
        continue;
      }
      // The application's own event can be there before its answer.
      if (own !== undefined) continue;
      if (event) shown.set(id, withChange(event, change));
      // Someone else took it away meanwhile.
      else if (change.from !== "events") shown.set(id, change.next);
    }
    calendar.setChanged(shown);
  };
  createEffect(on([() => calendar.props.events, calendar.window], draw, { defer: true }));
  const waits = new Set<() => void>();
  let gone = false;
  onCleanup(() => {
    gone = true;
    for (const stop of waits) stop();
  });
  /** Looks again when a new entry has waited long enough, because no more events may come. */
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
  return async (next, save, failed) => {
    const { id } = next;
    const event = find(events(), id);
    const before = latest.get(id);
    const lent = calendar.lentEntry(id)?.event;
    const shown = untrack(calendar.index).get(id)?.event ?? lent ?? event;
    const values = valuesOf(next);
    const was = shown && valuesOf(shown);
    const mine: Change = {
      next,
      values,
      // What an earlier one changed still belongs to it.
      fields: FIELDS.filter((field) => values[field] !== was?.[field] || before?.fields.includes(field)),
      old: [...(was ? [was] : []), ...(event ? [valuesOf(event)] : []), ...(before?.old ?? [])],
      from: calendar.isMade(id) ? "new" : event ? "events" : (before?.from ?? (lent ? "list" : "events")),
      given: events(),
      known: new Set(events().map((given) => given.id)),
      before,
      state: "asked",
      savedAt: 0,
    };
    latest.set(id, mine);
    draw();
    try {
      const answer = await save();
      if (answer === false) {
        goBack(id, mine);
        return "back";
      }
      if (mine.from === "new") mine.own = ownId(answer);
      mine.state = "saved";
      mine.savedAt = calendar.clock.now();
      if (mine.from === "new") drawLater();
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
