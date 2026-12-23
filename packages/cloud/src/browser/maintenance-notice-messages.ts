import { i18n } from "@k2b/stdlib";

/** The app's name; without one the notice says "This app", never its id. */
type Name = { name?: string };

/** What an open page says while the Cloud is in maintenance or one app restarts. Wording follows the gateway's page. */
export const maintenanceNoticeMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      maintenance: "Maintenance in progress",
      maintenanceKeeps: "You can save again after the maintenance.",
      maintenanceBlocked: "Maintenance in progress. This works again once maintenance is over.",
      maintenanceEnded: "Maintenance finished",
      appUpdating: ({ name }: Name) => `${name ?? "This app"} is being updated`,
      appUpdatingKeeps: "You can save again once the update is finished.",
      appUpdatingBlocked: ({ name }: Name) => `${name ?? "This app"} is being updated. This works again once the update is finished.`,
      appUpdated: "Update finished",
      appDown: ({ name }: Name) => `${name ?? "This app"} is not available right now`,
      appDownKeeps: ({ name }: Name) => `You can save again once ${name ?? "this app"} is available.`,
      appDownBlocked: ({ name }: Name) =>
        `${name ?? "This app"} is not available right now. This works again once ${name ?? "this app"} is available.`,
      appBack: ({ name }: Name) => `${name ?? "This app"} is available`,
      continue: "You can save again.",
      bypass: "Only you see the Cloud.",
      bypassEnded: "Everyone sees the Cloud again.",
      end: "End maintenance",
      ending: "Ending maintenance …",
      endFailed: "Maintenance is still on. Try again.",
    },
    de: {
      maintenance: "Wartungsmodus aktiv",
      maintenanceKeeps: "Speichern ist nach der Wartung möglich.",
      maintenanceBlocked: "Wartungsmodus aktiv. Das geht wieder, sobald die Wartung beendet ist.",
      maintenanceEnded: "Wartung beendet",
      appUpdating: ({ name }: Name) => `${name ?? "Diese App"} wird gerade aktualisiert`,
      appUpdatingKeeps: "Speichern ist nach der Aktualisierung möglich.",
      appUpdatingBlocked: ({ name }: Name) =>
        `${name ?? "Diese App"} wird gerade aktualisiert. Das geht wieder, sobald die Aktualisierung abgeschlossen ist.`,
      appUpdated: "Aktualisierung abgeschlossen",
      appDown: ({ name }: Name) => `${name ?? "Diese App"} ist gerade nicht erreichbar`,
      appDownKeeps: ({ name }: Name) => `Speichern ist möglich, sobald ${name ?? "diese App"} verfügbar ist.`,
      appDownBlocked: ({ name }: Name) =>
        `${name ?? "Diese App"} ist gerade nicht erreichbar. Das geht wieder, sobald ${name ?? "diese App"} verfügbar ist.`,
      appBack: ({ name }: Name) => `${name ?? "Diese App"} ist verfügbar`,
      continue: "Speichern ist wieder möglich.",
      bypass: "Die Cloud ist nur in diesem Browser sichtbar.",
      bypassEnded: "Alle sehen die Cloud wieder.",
      end: "Wartung beenden",
      ending: "Wartung wird beendet …",
      endFailed: "Die Wartung läuft noch. Bitte erneut versuchen.",
    },
  },
});

export type MaintenanceNoticeMessages = ReturnType<(typeof maintenanceNoticeMessages)["resolve"]>["t"];
