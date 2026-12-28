import { i18n } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";

/** The words of the calendar feed in the settings of a Space. Only the settings load them. */
const calendarFeedMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      icalAddress: "iCal address",
      createCalendarUrl: "Create address",
      createCalendarUrlFailed: "Creating the calendar address failed. Try again.",
      calendarUrlCreated: "Calendar address created",
      regenerateTokenFailed: "Renewing the calendar address failed. The current one still works. Try again.",
      calendarTokenRegenerated: "Calendar address renewed",
      regenerateTokenConfirm:
        "Your current address stops working at once, and every calendar app that uses it needs the new one. Other people's addresses stay as they are.",
      regenerateToken: "Renew your calendar address?",
      calendarFeed: "Calendar feed",
      calendarFeedDescription:
        "Subscribe to scheduled Space items from an external calendar. The address is personal: anyone who has it can read this calendar without signing in, so do not pass it on.",
      noCalendarUrl: "You have no address for the calendar subscription yet.",
      regenerateUrl: "Renew address",
      calendarApps: "Set up in a calendar app",
      thunderbirdInstructions: "New Calendar → On the Network → iCalendar (ICS)",
      googleCalendarInstructions: "Settings → Add calendar → From URL",
      appleCalendarInstructions: "File → New Calendar Subscription",
      outlookInstructions: "Add calendar → Subscribe from web",
    },
    de: {
      icalAddress: "iCal-Adresse",
      createCalendarUrl: "Adresse erstellen",
      createCalendarUrlFailed: "Erstellen der Kalender-Adresse fehlgeschlagen. Versuche es erneut.",
      calendarUrlCreated: "Kalender-Adresse erstellt",
      regenerateTokenFailed: "Erneuern der Kalender-Adresse fehlgeschlagen. Die bisherige gilt weiter. Versuche es erneut.",
      calendarTokenRegenerated: "Kalender-Adresse erneuert",
      regenerateTokenConfirm:
        "Deine bisherige Adresse gilt sofort nicht mehr. Jede Kalender-App, die sie verwendet, braucht die neue. Die Adressen anderer Personen bleiben gültig.",
      regenerateToken: "Deine Kalender-Adresse erneuern?",
      calendarFeed: "Kalender-Abonnement",
      calendarFeedDescription:
        "Zeigt geplante Einträge aus diesem Space in einem externen Kalender an. Die Adresse ist persönlich: Wer sie hat, kann diesen Kalender ohne Anmeldung lesen. Gib sie nicht weiter.",
      noCalendarUrl: "Du hast noch keine Adresse für das Kalender-Abonnement.",
      regenerateUrl: "Adresse erneuern",
      calendarApps: "In Kalender-App einrichten",
      thunderbirdInstructions: "Neuer Kalender → Im Netzwerk → iCalendar (ICS)",
      googleCalendarInstructions: "Einstellungen → Kalender hinzufügen → Per URL",
      appleCalendarInstructions: "Ablage → Neues Kalenderabonnement",
      outlookInstructions: "Kalender hinzufügen → Aus dem Internet abonnieren",
    },
  },
});

export const useCalendarFeedMessages = () => calendarFeedMessages.resolve([useLocale()()]).t;
