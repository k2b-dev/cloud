import { i18n } from "@k2b/stdlib";

/** The words of the pages a visitor opens without an account: a shared document and a public form. */
export const publicMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      sharedThroughCloud: "· shared through Cloud",
      sharedBy: ({ name }: { name: string }) => `shared by ${name}`,
      sharedByAlone: ({ name }: { name: string }) => `Shared by ${name}`,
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
      requiredNote: "Required",
      onlyTo: ({ name }: { name: string }) => `Your answers go only to ${name}.`,
      submit: "Send",
      thanks: "Thank you, your answer is in.",
      sendAnother: "Send another answer",
      timeLabel: "Time",
      timePlaceholder: "HH:MM",
      datePlaceholder: "MM/DD/YYYY",
    },
    de: {
      sharedThroughCloud: "· geteilt über Cloud",
      sharedBy: ({ name }) => `geteilt von ${name}`,
      sharedByAlone: ({ name }) => `Geteilt von ${name}`,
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
      requiredNote: "Pflichtfeld",
      onlyTo: ({ name }) => `Deine Angaben gehen nur an ${name}.`,
      submit: "Absenden",
      thanks: "Danke, deine Angaben sind angekommen.",
      sendAnother: "Noch eine Antwort senden",
      timeLabel: "Uhrzeit",
      timePlaceholder: "HH:MM",
      datePlaceholder: "TT.MM.JJJJ",
    },
  },
});

export const resolvePublicMessages = (locale?: string) => publicMessages.resolve(locale ? [locale] : []);
