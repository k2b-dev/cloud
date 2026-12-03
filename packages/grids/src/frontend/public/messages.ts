import { i18n } from "@k2b/stdlib";

/** The words of the pages a visitor opens without an account: a shared document and a public form. */
export const publicMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      noSelection: "No selection",
      sizeLabel: "Size",
      issuedLabel: "Issued",
      validUntilLabel: "Link valid until",
      daysLeft: ({ count }: { count: number }) => `${count} ${i18n.plural(count, "en", { one: "day", other: "days" })} left`,
      untilToday: ({ time }: { time: string }) => `until ${time} today`,
      download: "Download",
      documentGoneTitle: "This link no longer works",
      documentGoneText: "Shared documents stay open only for a while. Ask the person who sent you the link for a new one.",
      formGoneTitle: "This form no longer takes answers",
      formGoneText: "Ask the person who sent you the link whether there is a new one.",
      optional: "optional",
      missingAnswers: ({ count }: { count: number }) => {
        const words = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve"];
        return count === 1 ? "One field still needs an answer." : `${words[count] ?? count} fields still need an answer.`;
      },
      receipt: "Your answers",
      sentToday: ({ time }: { time: string }) => `today, ${time}`,
      sent: ({ title, time }: { title: string; time: string }) => `${title} · sent ${time}`,
      sharedBy: ({ name }: { name: string }) => `Shared by ${name}`,
      onlyTo: ({ name }: { name: string }) => `Your answers go only to ${name}.`,
      submit: "Send",
      notSent: "The form was not sent.",
      notConfirmed: "It is not confirmed that the form arrived.",
      linkedRecord: "Linked record",
      connectionLost: "The connection was lost.",
      retry: "Try again",
      discard: "Discard",
      discarded: "Answers discarded",
      formChanged: "The form was changed, your unconfirmed answers are gone.",
      reloadLoses: "A reload would lose your answers.",
      thanks: "Thank you, your answers have arrived.",
      sendAnother: "Send another answer",
      timeLabel: "Time",
      timePlaceholder: "HH:MM",
      datePlaceholder: "MM/DD/YYYY",
    },
    de: {
      noSelection: "Keine Auswahl",
      sizeLabel: "Größe",
      issuedLabel: "Ausgestellt",
      validUntilLabel: "Link gilt bis",
      daysLeft: ({ count }) => `noch ${count} ${i18n.plural(count, "de", { one: "Tag", other: "Tage" })}`,
      untilToday: ({ time }) => `noch bis ${time}`,
      download: "Herunterladen",
      documentGoneTitle: "Dieser Link gilt nicht mehr",
      documentGoneText:
        "Geteilte Dokumente sind nur eine Zeit lang offen. Frag die Person, die dir den Link geschickt hat, nach einem neuen.",
      formGoneTitle: "Dieses Formular nimmt keine Antworten mehr an",
      formGoneText: "Frag die Person, die dir den Link geschickt hat, ob es ein neues gibt.",
      optional: "optional",
      missingAnswers: ({ count }) => {
        const words = ["", "Ein", "Zwei", "Drei", "Vier", "Fünf", "Sechs", "Sieben", "Acht", "Neun", "Zehn", "Elf", "Zwölf"];
        return count === 1 ? "Ein Feld braucht noch eine Angabe." : `${words[count] ?? count} Felder brauchen noch eine Angabe.`;
      },
      receipt: "Deine Angaben",
      sentToday: ({ time }) => `heute, ${time}`,
      sent: ({ title, time }) => `${title} · gesendet ${time}`,
      sharedBy: ({ name }) => `Geteilt von ${name}`,
      onlyTo: ({ name }) => `Deine Angaben gehen nur an ${name}.`,
      submit: "Absenden",
      notSent: "Das Formular wurde nicht gesendet.",
      notConfirmed: "Ob das Formular angekommen ist, ist nicht bestätigt.",
      linkedRecord: "Verknüpfter Datensatz",
      connectionLost: "Die Verbindung ist abgebrochen.",
      retry: "Erneut versuchen",
      discard: "Verwerfen",
      discarded: "Angaben verworfen",
      formChanged: "Das Formular wurde geändert, deine nicht bestätigten Angaben sind weg.",
      reloadLoses: "Ein Neuladen würde deine Angaben verlieren.",
      thanks: "Danke, deine Angaben sind angekommen.",
      sendAnother: "Noch eine Antwort senden",
      timeLabel: "Uhrzeit",
      timePlaceholder: "HH:MM",
      datePlaceholder: "TT.MM.JJJJ",
    },
  },
});

export const resolvePublicMessages = (locale?: string) => publicMessages.resolve(locale ? [locale] : []);
