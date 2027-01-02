import { i18n } from "@k2b/stdlib";

const messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      origin: "Alarm",
      forbidden: "You cannot manage alarms in this chat with this access. Open your own chat with unrestricted access.",
      other_person: "Only the person who set this alarm can change it. You can delete it and set one of your own.",
      not_found: "The chat or alarm is unavailable. Open the chat again.",
      limit: "This chat already has five alarms. Change or delete one first.",
      conflict: "The alarm changed. Open the list again before saving.",
      queue_full: "Too many scheduled messages are waiting in this chat. Wait for one to be sent, or remove one from the queue.",
      invalid: "Check the time, repeat schedule and note. Times must be in the future; repeating alarms end within 30 days.",
      snooze_limit: "Gustav has already postponed this alarm three times. Set a new time yourself if needed.",
    },
    de: {
      origin: "Wecker",
      forbidden:
        "Mit diesem Zugang lassen sich in diesem Chat keine Wecker verwalten. Den eigenen Chat mit uneingeschränktem Zugang öffnen.",
      other_person: "Nur die Person, die diesen Wecker gestellt hat, kann ihn ändern. Löschen und einen eigenen stellen ist möglich.",
      not_found: "Der Chat oder Wecker ist nicht verfügbar. Den Chat erneut öffnen.",
      limit: "Dieser Chat hat schon fünf Wecker. Zuerst einen davon ändern oder löschen.",
      conflict: "Der Wecker wurde geändert. Die Liste vor dem Speichern erneut öffnen.",
      queue_full:
        "In diesem Chat warten schon zu viele geplante Nachrichten. Warten, bis eine gesendet wurde, oder eine aus der Warteschlange entfernen.",
      invalid:
        "Zeit, Wiederholung und Notiz prüfen. Die Zeit muss in der Zukunft liegen. Wiederkehrende Wecker enden innerhalb von 30 Tagen.",
      snooze_limit: "Gustav hat diesen Wecker schon dreimal verschoben. Bei Bedarf selbst eine neue Zeit einstellen.",
    },
  },
});
export const aiWakeupMessages = (locale: string) => messages.resolve([locale]).t;
