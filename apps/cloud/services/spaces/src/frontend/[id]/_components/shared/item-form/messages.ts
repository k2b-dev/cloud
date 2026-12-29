import { i18n } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";

/** The words of the dialogs that create and edit a task or an event. */
export const itemFormMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      eventTitlePlaceholder: "What is it about?",
      taskTitlePlaceholder: "What needs to be done?",
      descriptionPlaceholder: "What should everyone know?",
      time: "Time",
      start: "Start",
      end: "End",
      firstDay: "First day",
      lastDay: "Last day",
      day: "Day",
      duration: "Duration",
      today: "Today",
      tomorrow: "Tomorrow",
      friday: "Friday",
      nextMonday: "Next Monday",
      minutes: ({ count }: { count: number }) => `${count} min`,
      hours: ({ count }: { count: number }) => `${count} h`,
      days: ({ count }: { count: number }) => (count === 1 ? "1 day" : `${count} days`),
      oneWeek: "1 week",
      repeat: "Repeat",
      repeatNever: "Never",
      repeatDaily: "Every day",
      repeatWeekly: "Every week",
      repeatBiweekly: "Every two weeks",
      repeatMonthly: "Every month",
      repeatYearly: "Every year",
      repeatCustom: "Another interval",
      every: "Every",
      unit: "Unit",
      unitDays: "days",
      unitWeeks: "weeks",
      unitMonths: "months",
      unitYears: "years",
      weekdays: "Weekdays",
      ends: "Ends",
      endsOn: "On a day",
      endsAfter: "After a number",
      lastEvent: "Last event",
      number: "Number",
      events: "events",
      placePlaceholder: "Room or address",
      link: "Link",
      planning: "Planning",
      due: "Due",
      estimate: "Estimate",
      estimateUnit: "minutes",
      organize: "Organize",
      noPriority: "No priority",
      assignees: "Assignees",
      eventNeedsTitle: "The event needs a title.",
      taskNeedsTitle: "The task needs a title.",
      eventNeedsStart: "The event needs a start.",
      eventNeedsEnd: "The event needs an end.",
      endBeforeStart: "The end is before the start.",
      endIsStart: "The end is the same as the start.",
      linkInvalid: "The link needs a full address, such as https://example.org.",
      seriesNeedsLastEvent: "Say when the last event is.",
      lastEventBeforeStart: "The last event is before the start.",
      seriesNeedsNumber: "Say how many events there are.",
      needsStatus: "Choose a status.",
      removeSource: ({ label }: { label: string }) => `Remove ${label}`,
      notSaved: ({ reason }: { reason: string }) => `Not saved. ${reason}`,
      noConnection: "No connection.",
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
      eventTitlePlaceholder: "Worum geht es?",
      taskTitlePlaceholder: "Was ist zu tun?",
      descriptionPlaceholder: "Was sollten alle wissen?",
      time: "Zeit",
      start: "Beginn",
      end: "Ende",
      firstDay: "Erster Tag",
      lastDay: "Letzter Tag",
      day: "Tag",
      duration: "Dauer",
      today: "Heute",
      tomorrow: "Morgen",
      friday: "Freitag",
      nextMonday: "Nächsten Montag",
      minutes: ({ count }) => `${count} Min.`,
      hours: ({ count }) => `${count.toLocaleString("de")} Std.`,
      days: ({ count }) => (count === 1 ? "1 Tag" : `${count} Tage`),
      oneWeek: "1 Woche",
      repeat: "Wiederholen",
      repeatNever: "Nie",
      repeatDaily: "Jeden Tag",
      repeatWeekly: "Jede Woche",
      repeatBiweekly: "Alle zwei Wochen",
      repeatMonthly: "Jeden Monat",
      repeatYearly: "Jedes Jahr",
      repeatCustom: "Anderer Abstand",
      every: "Alle",
      unit: "Einheit",
      unitDays: "Tage",
      unitWeeks: "Wochen",
      unitMonths: "Monate",
      unitYears: "Jahre",
      weekdays: "Wochentage",
      ends: "Endet",
      endsOn: "An einem Tag",
      endsAfter: "Nach einer Anzahl",
      lastEvent: "Letzter Termin",
      number: "Anzahl",
      events: "Termine",
      placePlaceholder: "Raum oder Adresse",
      link: "Link",
      planning: "Planung",
      due: "Fällig",
      estimate: "Schätzung",
      estimateUnit: "Minuten",
      organize: "Einordnung",
      noPriority: "Keine Priorität",
      assignees: "Zuständig",
      eventNeedsTitle: "Der Termin braucht einen Titel.",
      taskNeedsTitle: "Die Aufgabe braucht einen Titel.",
      eventNeedsStart: "Der Termin braucht einen Beginn.",
      eventNeedsEnd: "Der Termin braucht ein Ende.",
      endBeforeStart: "Das Ende liegt vor dem Beginn.",
      endIsStart: "Das Ende ist gleich dem Beginn.",
      linkInvalid: "Der Link braucht eine vollständige Adresse, etwa https://example.org.",
      seriesNeedsLastEvent: "Gib an, wann der letzte Termin ist.",
      lastEventBeforeStart: "Der letzte Termin liegt vor dem Beginn.",
      seriesNeedsNumber: "Gib an, wie viele Termine es sind.",
      needsStatus: "Wähle einen Status.",
      removeSource: ({ label }) => `${label} entfernen`,
      notSaved: ({ reason }) => `Nicht gespeichert. ${reason}`,
      noConnection: "Keine Verbindung.",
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

export const useItemFormMessages = () => itemFormMessages.resolve([useLocale()()]).t;
