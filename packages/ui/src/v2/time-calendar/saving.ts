import { announce } from "../announce";
import type { Calendar } from "./calendar";
import type { SaveChange } from "./changes";
import { editMessages } from "./edit-messages";
import { readEntry } from "./entries";
import type { TimeCalendarAnswer, TimeCalendarEvent } from "./types";

/** Sends something new to the application. It shows at once, and stays once the application says yes. */
export const createSaving = (calendar: Calendar, save: SaveChange) => {
  return {
    /** Puts a new entry where it will be, and answers with what went wrong. */
    async create(event: TimeCalendarEvent, ask: () => TimeCalendarAnswer): Promise<"saved" | "back" | { failed: string }> {
      let failed = editMessages(calendar.words().locale).notCreated;
      const outcome = await save(event, ask, (message) => {
        failed = message || failed;
      });
      if (outcome === "failed") return { failed };
      if (outcome === "saved") {
        const t = editMessages(calendar.words().locale);
        const entry = readEntry(event, calendar.zone());
        announce(t.created({ title: event.title, when: entry ? calendar.words().when(entry, { year: false }) : "" }));
      }
      return outcome;
    },
  };
};
export type Saving = ReturnType<typeof createSaving>;
