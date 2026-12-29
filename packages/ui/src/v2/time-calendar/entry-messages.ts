import { i18n } from "@k2b/stdlib";

/** The words of an entry, its small card and the list of a day. */
const messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      done: "done",
      overdue: "overdue",
      onlyBusy: "only the time is visible",
      saving: "still being saved",
      repeats: "repeats",
      check: ({ title }: { title: string }) => `Done: ${title}`,
      notSaved: "That was not saved. It is as it was before.",
      week: "Wk",
      weekLong: "Week",
      openWeek: ({ week }: { week: number }) => `Open week ${week}`,
      noEvents: "No events on this day.",
      dayNotLoaded: "The rest of this day did not load.",
    },
    de: {
      done: "erledigt",
      overdue: "überfällig",
      onlyBusy: "nur die Zeit ist sichtbar",
      saving: "wird noch gespeichert",
      repeats: "wiederholt sich",
      check: ({ title }) => `Erledigt: ${title}`,
      notSaved: "Das wurde nicht gespeichert. Es ist wieder wie vorher.",
      week: "KW",
      weekLong: "Kalenderwoche",
      openWeek: ({ week }) => `KW ${week} öffnen`,
      noEvents: "Keine Termine an diesem Tag.",
      dayNotLoaded: "Der Rest dieses Tages wurde nicht geladen.",
    },
  },
});

export type EntryMessages = ReturnType<(typeof messages)["resolve"]>["t"];
export const entryMessages = (locale: string): EntryMessages => messages.resolve([locale]).t;
export const checkEntryMessages = () => messages.check();
