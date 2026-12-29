import { i18n } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";

/**
 * What the form says after somebody else changed the series, and about the changed events that a save kept. It is apart
 * from the other words of the form, because the Spaces part of the phone loads those as well and never shows these.
 */
export const seriesMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      keptSeriesEvents: ({ count }: { count: number }) =>
        count === 1 ? "One changed event stays as a single event." : `${count} changed events stay as single events.`,
      /**
       * The form shows the event as it is by now; `moved` is a series that repeats as before from another start, and
       * `start` is the new start of a series that has one. `repetition` and `time` are what the person had set. It says
       * nothing about events that were changed on their own: the form does not know what happened to them.
       */
      repetitionLoaded: ({
        change,
        start,
        repetition,
        time,
      }: {
        change: "removed" | "changed" | "moved";
        start?: string;
        repetition?: string;
        time?: string;
      }) =>
        `${
          change === "removed"
            ? "Someone removed the repetition."
            : change === "moved"
              ? "Someone changed when this event starts."
              : "Someone changed how this event repeats."
        }${start ? ` It now starts on ${start}.` : ""} The form shows the event as it is now.${
          repetition && time
            ? ` You had set “${repetition}” and “${time}”.`
            : repetition || time
              ? ` You had set “${repetition || time}”.`
              : ""
        }`,
      noRepetition: "No repetition",
      repetitionNotLoaded:
        "Someone changed when this event starts or how it repeats, and the event as it is now could not be loaded. Retry only loads it. Your text stays.",
      eventGone: "This event no longer exists. You can still copy your text from here.",
      eventIsTask: "This event is a task by now. You can still copy your text from here, then open the task.",
    },
    de: {
      keptSeriesEvents: ({ count }) =>
        count === 1
          ? "Ein geänderter Termin bleibt als einzelner Termin stehen."
          : `${count} geänderte Termine bleiben als einzelne Termine stehen.`,
      repetitionLoaded: ({ change, start, repetition, time }) =>
        `${
          change === "removed"
            ? "Jemand hat die Wiederholung entfernt."
            : change === "moved"
              ? "Jemand hat den Beginn des Termins geändert."
              : "Jemand hat die Wiederholung geändert."
        }${start ? ` Er beginnt jetzt am ${start}.` : ""} Das Formular zeigt den Termin, wie er jetzt ist.${
          repetition && time
            ? ` Du hattest „${repetition}“ und „${time}“ eingestellt.`
            : repetition || time
              ? ` Du hattest „${repetition || time}“ eingestellt.`
              : ""
        }`,
      noRepetition: "Keine Wiederholung",
      repetitionNotLoaded:
        "Jemand hat den Beginn oder die Wiederholung geändert, und der jetzige Termin konnte nicht geladen werden. Erneut versuchen lädt ihn nur. Dein Text bleibt.",
      eventGone: "Diesen Termin gibt es nicht mehr. Du kannst deinen Text hier noch kopieren.",
      eventIsTask: "Dieser Termin ist jetzt eine Aufgabe. Du kannst deinen Text hier noch kopieren und dann die Aufgabe öffnen.",
    },
  },
});

export const useSeriesMessages = () => seriesMessages.resolve([useLocale()()]).t;
