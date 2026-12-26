import { createEffect, on, untrack } from "solid-js";
import { useToast } from "../toast";
import type { Calendar } from "./calendar";
import { readEntry } from "./entries";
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

type Change = {
  readonly next: TimeCalendarEvent;
  readonly values: Values;
  readonly fields: readonly Field[];
  /** What the application may still give because it has not heard of the change yet. */
  readonly old: readonly Values[];
  /** Where the event came from: the application's events, the loaded list of a day, or it is a new one. */
  readonly from: "events" | "list" | "new";
  /** The application's events when it was made. */
  readonly given: readonly TimeCalendarEvent[];
  readonly before: Change | undefined;
  state: "asked" | "saved" | "back";
};

const find = (events: readonly TimeCalendarEvent[], id: string) => events.find((event) => event.id === id);
/** The event as the application gives it now, with the change on it. */
const withChange = (event: TimeCalendarEvent, { next, fields }: Change): TimeCalendarEvent => ({
  ...event,
  ...(fields.includes("times") && { start: next.start, end: next.end, allDay: next.allDay }),
  ...(fields.includes("done") && { done: next.done }),
});

/**
 * Changes that are on their way. A refused one goes back and says why; one that stands stays until the application's own
 * events show it. New events that still hold the old state are no answer: someone else may have changed something else.
 * A newer change of the same event takes the place of an older one.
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
    const event = find(events(), id);
    if (event) return isTold(change, event);
    // The application gives a new event an id of its own, and a list asks for its day anew each time it opens.
    if (change.from === "new") return events() !== change.given;
    return change.from === "events" || calendar.lentEntry(id) === undefined;
  };
  const draw = () => {
    if (latest.size === 0 && untrack(calendar.changed).size === 0) return;
    const shown = new Map<string, TimeCalendarEvent>();
    for (const [id, change] of [...latest]) {
      const event = find(events(), id);
      if (isDone(id, change)) latest.delete(id);
      else if (event) shown.set(id, withChange(event, change));
      // Someone else took it away meanwhile.
      else if (change.from !== "events") shown.set(id, change.next);
    }
    calendar.setChanged(shown);
  };
  createEffect(on([() => calendar.props.events, calendar.window], draw, { defer: true }));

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
      from: event ? "events" : (before?.from ?? (lent ? "list" : "new")),
      given: events(),
      before,
      state: "asked",
    };
    latest.set(id, mine);
    draw();
    try {
      if ((await save()) === false) {
        goBack(id, mine);
        return "back";
      }
      mine.state = "saved";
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
