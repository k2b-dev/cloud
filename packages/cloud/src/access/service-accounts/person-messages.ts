import { i18n } from "@k2b/stdlib";
import { type ServiceAccountWords, serviceAccountMessages } from "./messages";

/** What a person's own page "Service accounts" says differently from the section of an object, and what only it says. */
const personMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      createMeta: "An account of its own for a program that works for you",
      disabledText: "An administrator has disabled this service account. Only an administrator can enable it. You can delete it.",
      startsNowMeta: "It may do everything you may do.",
      replaceText:
        "The old key stops working at once. The service account keeps its access. An email scheduled with the old key is not sent and goes back to the drafts.",
      deleteKeyText: ({ name }: { name: string }) =>
        `“${name}” can then no longer sign in. The service account stays, and you can create a new key later. An email scheduled with this key is not sent and goes back to the drafts.`,
      removeText:
        "The program loses all access at once, and work in the background with this service account stops. An email scheduled with it is not sent and goes back to the drafts. Its name stays in the history.",
      notManager: "This sign-in cannot change your service accounts. Sign in to Cloud in the browser yourself.",
      gone: "This service account or its key no longer exists.",
      appMissing: "Cloud does not answer at the moment. Try again shortly.",

      ownGroup: "Only where you add them",
      ownerGroup: "May do everything you may do",
      emergency: "The emergency account cannot create service accounts. Sign in with your own account.",
      emptyTitle: "Let programs work for you",
      emptyText:
        "A service account is an account of its own for a program, such as a form or a backup. You decide what it may do and later see what it did.",
      onlyWhereIAdd: "Only where I add it",
      onlyWhereIAddMeta: "Starts empty. You add it like a person, for example to a notebook.",
      allThatIMay: "Everything I may do",
      allThatIMayMeta: "Sees and changes the same as you, everywhere. Only for programs you trust.",
      onlyWhereYouAdd: "Only where you add it",
      allThatYouMay: "Everything you may do",
      accessStays: "Access. It cannot be changed.",
      opensAll: "This key opens everything you may do. Give it only to a program you trust.",
      addNow: "Now add it",
      addNowMeta: "Open a notebook, for example, and there “Access”. Until then the program sees nothing.",
      signInTitle: "Confirm that it is you",
      signInText: "A new service account or key needs a sign-in from the last 10 minutes. What you entered stays here.",
      signIn: "Sign in again",
      draftGone: "The service account you wanted to give a key no longer exists.",
    },
    de: {
      createMeta: "Ein eigenes Konto für ein Programm, das für dich arbeitet",
      disabledText: "Die Administration hat dieses Dienstkonto deaktiviert. Nur sie kann es wieder aktivieren. Löschen kannst du es.",
      startsNowMeta: "Es darf alles, was du darfst.",
      replaceText:
        "Der alte Schlüssel gilt dann sofort nicht mehr. Der Zugriff des Dienstkontos bleibt. Eine E-Mail, die mit dem alten Schlüssel geplant ist, wird nicht gesendet und kommt zurück in die Entwürfe.",
      deleteKeyText: ({ name }: { name: string }) =>
        `„${name}“ kann sich dann nicht mehr anmelden. Das Dienstkonto bleibt, du kannst später einen neuen Schlüssel erzeugen. Eine E-Mail, die mit diesem Schlüssel geplant ist, wird nicht gesendet und kommt zurück in die Entwürfe.`,
      removeText:
        "Das Programm verliert sofort jeden Zugriff, und Arbeit im Hintergrund mit diesem Dienstkonto endet. Eine damit geplante E-Mail wird nicht gesendet und kommt zurück in die Entwürfe. Im Verlauf bleibt der Name stehen.",
      notManager: "Mit dieser Anmeldung kannst du deine Dienstkonten nicht ändern. Melde dich selbst im Browser bei Cloud an.",
      gone: "Dieses Dienstkonto oder seinen Schlüssel gibt es nicht mehr.",
      appMissing: "Cloud antwortet gerade nicht. Versuche es gleich noch einmal.",

      ownGroup: "Nur, wo du sie hinzufügst",
      ownerGroup: "Dürfen alles, was du darfst",
      emergency: "Das Notfallkonto kann keine Dienstkonten anlegen. Melde dich mit deinem eigenen Konto an.",
      emptyTitle: "Lass Programme für dich arbeiten",
      emptyText:
        "Ein Dienstkonto ist ein eigenes Konto für ein Programm, etwa ein Formular oder ein Backup. Du entscheidest, was es darf, und siehst später, was es getan hat.",
      onlyWhereIAdd: "Nur, wo ich es hinzufüge",
      onlyWhereIAddMeta: "Startet leer. Du fügst es hinzu wie eine Person, etwa in einem Notizbuch.",
      allThatIMay: "Alles, was ich darf",
      allThatIMayMeta: "Sieht und ändert überall dasselbe wie du. Nur für Programme, denen du vertraust.",
      onlyWhereYouAdd: "Nur, wo du es hinzufügst",
      allThatYouMay: "Alles, was du darfst",
      accessStays: "Zugriff. Er lässt sich nicht ändern.",
      opensAll: "Dieser Schlüssel öffnet alles, was du darfst. Gib ihn nur einem Programm, dem du vertraust.",
      addNow: "Jetzt noch hinzufügen",
      addNowMeta: "Öffne zum Beispiel ein Notizbuch und dort „Zugriff“. Bis dahin sieht das Programm nichts.",
      signInTitle: "Bestätige, dass du es bist",
      signInText:
        "Für ein neues Dienstkonto oder einen neuen Schlüssel brauchst du eine Anmeldung aus den letzten 10 Minuten. Was du eingegeben hast, bleibt hier stehen.",
      signIn: "Erneut anmelden",
      draftGone: "Das Dienstkonto, für das du einen Schlüssel wolltest, gibt es nicht mehr.",
    },
  },
});

export type PersonAccountWords = ServiceAccountWords & ReturnType<typeof personMessages.resolve>["t"];
export const personAccountWords = (locale: string): PersonAccountWords => ({
  ...serviceAccountMessages.resolve([locale]).t,
  ...personMessages.resolve([locale]).t,
});
