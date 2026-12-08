import { i18n } from "@k2b/stdlib";

/** Display text for Core's administrator safeguards; transport codes remain unchanged. */
const messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      LAST_ADMIN: "Keep an active administrator without an expiry date and with a working sign-in method.",
      ADMIN_REMOVE_FIRST: "Remove administrator authority through its owner before changing this account or its directory scope.",
      ADMIN_SCOPE_UNCERTAIN: "Cloud cannot verify the administrators' directory scope. Complete a successful FreeIPA sync and try again.",
      ADMIN_PREVIEW_CHANGED: "The administrator list changed. Review the current list before confirming.",
      ADMIN_SOURCE_MANAGED:
        "This account's source manages administrator authority. Change it through that source or turn off its administrator switch.",
      ADMIN_UPGRADE_PENDING: "Administrator changes are available six minutes after the upgrade. Please wait and try again.",
    },
    de: {
      LAST_ADMIN: "Mindestens ein aktiver Administrator ohne Ablaufdatum und mit funktionierendem Anmeldeweg muss erhalten bleiben.",
      ADMIN_REMOVE_FIRST:
        "Entferne zuerst das Admin-Recht über die zuständige Quelle, bevor du dieses Konto oder seinen Verzeichnisbereich änderst.",
      ADMIN_SCOPE_UNCERTAIN:
        "Cloud kann den Verzeichnisbereich der Administratoren nicht prüfen. Führe einen erfolgreichen vollständigen FreeIPA-Abgleich durch und versuche es erneut.",
      ADMIN_PREVIEW_CHANGED: "Die Admin-Liste hat sich geändert. Prüfe die aktuelle Liste vor dem Bestätigen.",
      ADMIN_SOURCE_MANAGED: "Die Kontoquelle bestimmt das Admin-Recht. Ändere es dort oder schalte den Admin-Schalter der Quelle aus.",
      ADMIN_UPGRADE_PENDING: "Admin-Änderungen sind sechs Minuten nach dem Update möglich. Warte bitte und versuche es erneut.",
    },
  },
});

export const adminAuthorityErrorMessage = (code: string | undefined, locale?: string | null): string | undefined =>
  Object.entries(messages.resolve(locale ? [locale] : []).t).find(([key]) => key === code)?.[1];
