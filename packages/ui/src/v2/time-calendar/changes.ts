import { batch, createEffect, on, untrack } from "solid-js";
import { useToast } from "../toast";
import type { Calendar } from "./calendar";
import { readEntry } from "./entries";
import { entryMessages } from "./entry-messages";
import type { TimeCalendarAnswer, TimeCalendarEvent } from "./types";

/** Shows a change at once and keeps it until the application has answered. */
export type SaveChange = (next: TimeCalendarEvent, save: () => TimeCalendarAnswer) => Promise<"saved" | "back" | "failed">;

/** What someone can change here, to compare. Everything else of an event always is what the application gives. */
type Values = { readonly times: string; readonly done: boolean };
type Field = keyof Values;
const FIELDS: readonly Field[] = ["times", "done"];

type Change = {
  readonly next: TimeCalendarEvent;
  readonly values: Values;
  readonly fields: readonly Field[];
  /** What the application may still give because it has not heard of the change yet. */
  readonly old: readonly Values[];
  /** Nobody has given this event yet: it was only made here. */
  readonly isNew: boolean;
  /** The application's events when it was made. */
  readonly given: readonly TimeCalendarEvent[];
  readonly before: Change | undefined;
  state: "asked" | "saved" | "back";
  /** The last request for a day when it was saved. Every later one is answered by someone who knows of the change. */
  savedAt: number;
};

const find = (events: readonly TimeCalendarEvent[], id: string) => events.find((event) => event.id === id);
/** The event as the application gives it now, with the change on it. */
const withChange = (event: TimeCalendarEvent, { next, fields }: Change): TimeCalendarEvent => ({
  ...event,
  ...(fields.includes("times") && { start: next.start, end: next.end, allDay: next.allDay }),
  ...(fields.includes("done") && { done: next.done }),
});

/**
 * Changes that are on their way. Each lives by itself, neither in the application's events nor in the answer of a list, and
 * lies on whichever of them shows the event. A refused one goes back and says why. One that stands stays until the
 * application's own events show it: new events that still hold the old state are no answer, because someone else may have
 * changed something else. It also ends with the first answer of `loadDay` that was asked for after it was saved. From then
 * on the answer counts, also when it says something else. A newer change of the same event takes the place of an older one.
 */
export const createChanges = (calendar: Calendar): SaveChange => {
  const show = useToast();
  const latest = new Map<string, Change>();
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
  const isDone = (id: string, change: Change): boolean => {
    if (change.state !== "saved") return false;
    const said = untrack(calendar.lent.said);
    const isNewer = said.call > change.savedAt;
    const event = find(events(), id);
    if (event) {
      const answer = isNewer ? said.events.get(id) : undefined;
      // An answer that shows the change says nothing about events that do not have it yet.
      return isTold(change, event) || (!!answer && !change.fields.every((field) => valuesOf(answer)[field] === change.values[field]));
    }
    // The application gives a new event an id of its own.
    if (change.isNew) return events() !== change.given;
    // The answer to a list that shows can still be one from before the change. The next list asks anew.
    return isNewer || untrack(calendar.window)?.kind !== "day";
  };
  const draw = () => {
    if (latest.size === 0 && untrack(calendar.changed).size === 0 && untrack(calendar.changedRest).size === 0) return;
    const [shown, rest] = [new Map<string, TimeCalendarEvent>(), new Map<string, TimeCalendarEvent>()];
    const said = untrack(calendar.lent.said).events;
    for (const [id, change] of [...latest]) {
      const [event, answer] = [find(events(), id), said.get(id)];
      if (isDone(id, change)) latest.delete(id);
      else if (event) shown.set(id, withChange(event, change));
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
  return async (next, save) => {
    const { id } = next;
    const event = find(events(), id);
    const before = latest.get(id);
    const rest = untrack(calendar.lent.rest).get(id)?.event;
    const shown = untrack(calendar.index).get(id)?.event ?? rest ?? event;
    const values = valuesOf(next);
    const was = shown && valuesOf(shown);
    const mine: Change = {
      next,
      values,
      // What an earlier one changed still belongs to it.
      fields: FIELDS.filter((field) => values[field] !== was?.[field] || before?.fields.includes(field)),
      old: [...(was ? [was] : []), ...(event ? [valuesOf(event)] : []), ...(before?.old ?? [])],
      isNew: !event && !rest && (before?.isNew ?? true),
      given: events(),
      before,
      state: "asked",
      savedAt: 0,
    };
    latest.set(id, mine);
    draw();
    try {
      if ((await save()) === false) {
        goBack(id, mine);
        return "back";
      }
      mine.state = "saved";
      mine.savedAt = calendar.asked();
      draw();
      return "saved";
    } catch (error) {
      goBack(id, mine);
      show((error instanceof Error && error.message) || entryMessages(calendar.words().locale).notSaved, { status: "bad" });
      return "failed";
    }
  };
};
