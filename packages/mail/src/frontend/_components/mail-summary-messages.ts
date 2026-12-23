import { i18n } from "@k2b/stdlib";

const plural = (count: number, one: string, other: string) => (count === 1 ? one : other);

export const mailSummaryMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      title: "In short",
      edit: "Edit summary",
      why: "How this summary came about",
      newSince: ({ count }: { count: number }) => `${count} new ${plural(count, "message", "messages")} since this version`,
      byPerson: ({ name }: { name: string }) => `Written by ${name}`,
      editedByPerson: "Written by a person",
      byAutomation: "Written by an automation",
      whyAutomation: "Prepared by an automation. Editing or clearing the summary protects your version from automated replacement.",
      whyPerson: "Written by a person. Automations preserve this version.",
      justNow: "just now",
      minutesAgo: ({ minutes }: { minutes: number }) => `${minutes} min ago`,
      hoursAgo: ({ hours }: { hours: number }) => `${hours} h ago`,
    },
    de: {
      title: "Kurz gesagt",
      edit: "Zusammenfassung bearbeiten",
      why: "Wie diese Zusammenfassung entstand",
      newSince: ({ count }: { count: number }) => `${count} neue ${plural(count, "Nachricht", "Nachrichten")} seit dieser Fassung`,
      byPerson: ({ name }: { name: string }) => `Von ${name} geschrieben`,
      editedByPerson: "Von einer Person geschrieben",
      byAutomation: "Von einer Automation geschrieben",
      whyAutomation:
        "Von einer Automation vorbereitet. Wenn du die Zusammenfassung bearbeitest oder leerst, bleibt deine Fassung vor automatischem Überschreiben geschützt.",
      whyPerson: "Von einer Person geschrieben. Automationen lassen diese Fassung unverändert.",
      justNow: "gerade eben",
      minutesAgo: ({ minutes }: { minutes: number }) => `vor ${minutes} Min.`,
      hoursAgo: ({ hours }: { hours: number }) => `vor ${hours} Std.`,
    },
  },
});
