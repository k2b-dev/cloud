import { i18n } from "@k2b/stdlib";

/** Resolve at the UI boundary with the request locale; transport outcomes stay stable codes. */
export const codeRunMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      failed: "Failed",
      rerun: "Run again",
      succeeded: "Succeeded",
      inactive: "The accepted Code version is no longer active",
      ownerNotFound: "Owner not found",
      admissionRefused: "The current policy or version approval prevents this run",
      mandateMismatch: "The approval of this Code version no longer applies",
      retryExhausted: "Automatic retry limit reached",
      wallClockLimit: "Time limit reached",
      memoryLimit:
        "The script needed more memory than a run has (128 MiB by default). Keep less data at once, for example pass on rows one by one.",
      stalled: "Runner stopped responding",
      resultUnknown: "Call result is unknown. It may have completed.",
      previousScheduleRunning: "Skipped, previous run is still running",
      lost: "Runner disconnected. Review the recorded calls before running again.",
    },
    de: {
      failed: "Fehlgeschlagen",
      rerun: "Erneut ausführen",
      succeeded: "Erfolgreich",
      inactive: "Die angenommene Code-Version ist nicht mehr aktiv",
      ownerNotFound: "Besitzer nicht gefunden",
      admissionRefused: "Die aktuelle Richtlinie oder Versionsfreigabe verhindert diesen Lauf",
      mandateMismatch: "Die Freigabe dieser Code-Version gilt nicht mehr",
      retryExhausted: "Limit für automatische Wiederholungen erreicht",
      wallClockLimit: "Zeitlimit erreicht",
      memoryLimit:
        "Das Skript brauchte mehr Speicher, als ein Lauf hat (standardmäßig 128 MiB). Halte weniger Daten gleichzeitig, gib zum Beispiel Zeilen einzeln weiter.",
      stalled: "Runner antwortet nicht mehr",
      resultUnknown: "Aufrufergebnis ist unbekannt. Der Aufruf könnte abgeschlossen sein.",
      previousScheduleRunning: "Übersprungen, vorheriger Lauf läuft noch",
      lost: "Runner-Verbindung verloren. Prüfe die gespeicherten Aufrufe vor der erneuten Ausführung.",
    },
  },
});
