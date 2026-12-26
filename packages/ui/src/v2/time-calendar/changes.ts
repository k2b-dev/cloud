import { createEffect, on, untrack } from "solid-js";
import { useToast } from "../toast";
import type { Calendar } from "./calendar";
import { sameValue } from "./entries";
import { entryMessages } from "./entry-messages";
import type { TimeCalendarAnswer, TimeCalendarEvent } from "./types";

/** Shows a change at once and keeps it until the application has answered. `failed` says why it did not, instead of a message. */
export type SaveChange = (
  next: TimeCalendarEvent,
  save: () => TimeCalendarAnswer,
  failed?: (message: string | undefined) => void,
) => Promise<"saved" | "back" | "failed">;

const find = (events: readonly TimeCalendarEvent[], id: string) => events.find((event) => event.id === id);

/**
 * Changes that are on their way. A refused one goes back and says why; one that stands stays until the application's own
 * events arrive. A newer change of the same event takes the place of an older one, whose answer then means nothing.
 */
export const createChanges = (calendar: Calendar): SaveChange => {
  const show = useToast();
  const latest = new Map<string, { saved: boolean }>();
  const drop = (id: string) => {
    latest.delete(id);
    const rest = new Map(untrack(calendar.changed));
    rest.delete(id);
    calendar.setChanged(rest);
  };
  createEffect(
    on(
      () => calendar.props.events,
      () => {
        for (const [id, { saved }] of [...latest]) if (saved) drop(id);
      },
      { defer: true },
    ),
  );
  return async (next, save, failed) => {
    const mine = { saved: false };
    const given = untrack(() => calendar.props.events);
    const before = find(given, next.id);
    latest.set(next.id, mine);
    calendar.setChanged(new Map(untrack(calendar.changed)).set(next.id, next));
    try {
      const answer = await save();
      const current = latest.get(next.id) === mine;
      if (answer === false) {
        if (current) drop(next.id);
        return "back";
      }
      mine.saved = true;
      // The application's events came before its answer. Those that only bring what someone else did do not count.
      const { events } = calendar.props;
      if (current && events !== given && !(before && sameValue(find(events, next.id), before))) drop(next.id);
      return "saved";
    } catch (error) {
      if (latest.get(next.id) === mine) drop(next.id);
      const reason = (error instanceof Error && error.message) || undefined;
      if (failed) failed(reason);
      else show(reason ?? entryMessages(calendar.words().locale).notSaved, { status: "bad" });
      return "failed";
    }
  };
};
