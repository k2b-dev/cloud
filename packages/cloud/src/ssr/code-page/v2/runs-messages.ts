import { i18n } from "@k2b/stdlib";

type Name = { name: string };
type Time = { time: string };

/**
 * The words of the runs tab on UI v2 (mockup cloud-dev/code-ueberall v4, section "Texte"): the filter, the list by days
 * and the chosen run. The other words of the Code project view stay in `./messages.ts`.
 */
export const codeRunsMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      filterLabel: "Show runs",
      filterAll: "All",
      filterFailed: "Failures",
      addFilter: "Filter",
      filterAutomation: ({ name }: Name) => `Automation: ${name}`,
      removeFilter: "Remove filter",
      resetFilter: "Reset",
      listLabel: "Runs",
      today: "Today",
      yesterday: "Yesterday",
      rowRunning: "running",
      newRun: "New run",
      dayTime: ({ day, time }: { day: string; time: string }) => `${day}, ${time}`,
      runningSince: ({ time }: Time) => `Running since ${time}`,
      cause: ({ trigger, cause }: { trigger: string; cause: string }) => `${trigger}: ${cause}`,
      liveText: "Running now. Calls and log appear here as they happen.",
      doneText: "Done. Everything went as planned.",
      refusedReason: "A call was refused.",
      noneLoadedFailed: "No failures in the loaded runs.",
      noneLoadedAutomation: ({ name }: Name) => `No runs of ${name} in the loaded runs.`,
      cancelledText: "Cancelled.",
      skippedText: "Skipped: it did not start.",
      queuedText: "Waiting to start.",
    },
    de: {
      filterLabel: "Läufe zeigen",
      filterAll: "Alle",
      filterFailed: "Fehler",
      addFilter: "Filter",
      filterAutomation: ({ name }: Name) => `Automation: ${name}`,
      removeFilter: "Filter entfernen",
      resetFilter: "Zurücksetzen",
      listLabel: "Läufe",
      today: "Heute",
      yesterday: "Gestern",
      rowRunning: "läuft",
      newRun: "Neuer Lauf",
      dayTime: ({ day, time }: { day: string; time: string }) => `${day}, ${time}`,
      runningSince: ({ time }: Time) => `Läuft seit ${time}`,
      cause: ({ trigger, cause }: { trigger: string; cause: string }) => `${trigger}: ${cause}`,
      liveText: "Läuft gerade. Aufrufe und Log erscheinen hier, sobald sie passieren.",
      doneText: "Fertig. Alles lief wie vorgesehen.",
      refusedReason: "Ein Aufruf wurde abgelehnt.",
      noneLoadedFailed: "Keine Fehler in den geladenen Läufen.",
      noneLoadedAutomation: ({ name }: Name) => `Keine Läufe von ${name} in den geladenen Läufen.`,
      cancelledText: "Abgebrochen.",
      skippedText: "Übersprungen: Der Lauf hat nicht begonnen.",
      queuedText: "Wartet auf den Start.",
    },
  },
});

export type CodeRunsMessages = ReturnType<(typeof codeRunsMessages)["resolve"]>["t"];
