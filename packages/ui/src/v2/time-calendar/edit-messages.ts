import { i18n } from "@k2b/stdlib";

/** The words around creating entries, and of the menus. */
const messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      created: ({ title, when }: { title: string; when: string }) => `“${title}” created: ${when}`,
      title: "Title",
      kind: "Kind",
      event: "Event",
      task: "Task",
      moreDetails: "More details",
      create: "Create",
      notCreated: "That was not saved. Please try again.",
      refused: ({ title, reason }: { title: string; reason: string }) => `“${title}” was not created: ${reason}`,
      notAllowed: "Nothing can be created here any more.",
      newOn: ({ kind, day }: { kind: string; day: string }) => `${kind} on ${day}`,
      newAt: ({ kind, time }: { kind: string; time: string }) => `${kind} at ${time}`,
      openDay: "Open day",
      openWeek: "Open week",
      actions: "Actions",
    },
    de: {
      created: ({ title, when }) => `„${title}“ angelegt: ${when}`,
      title: "Titel",
      kind: "Art",
      event: "Termin",
      task: "Aufgabe",
      moreDetails: "Mehr Angaben",
      create: "Anlegen",
      notCreated: "Das wurde nicht gespeichert. Bitte versuche es erneut.",
      refused: ({ title, reason }) => `„${title}“ wurde nicht angelegt: ${reason}`,
      notAllowed: "Hier kann nichts mehr angelegt werden.",
      newOn: ({ kind, day }) => `${kind} am ${day}`,
      newAt: ({ kind, time }) => `${kind} um ${time}`,
      openDay: "Tag öffnen",
      openWeek: "Woche öffnen",
      actions: "Aktionen",
    },
  },
});

export type EditMessages = ReturnType<(typeof messages)["resolve"]>["t"];
export const editMessages = (locale: string): EditMessages => messages.resolve([locale]).t;
export const checkEditMessages = () => messages.check();
