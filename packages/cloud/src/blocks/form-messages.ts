import { i18n } from "@k2b/stdlib";

/** Cloud's own words of a view's form. They load with the form's code, apart from the words every block needs. */
const formMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      formRequired: "Fill in this field.",
      formType: "Enter a valid value.",
      formPattern: "This doesn't match the expected format.",
      formTooShort: ({ count }: { count: number }) => (count === 1 ? "Enter at least 1 character." : `Enter at least ${count} characters.`),
      formTooLong: ({ count }: { count: number }) => (count === 1 ? "Enter at most 1 character." : `Enter at most ${count} characters.`),
      formTooSmall: ({ value }: { value: string }) => `Enter ${value} or more.`,
      formTooLarge: ({ value }: { value: string }) => `Enter ${value} or less.`,
      formDate: "Enter a valid date.",
      formTooEarly: ({ value }: { value: string }) => `Enter ${value} or later.`,
      formTooLate: ({ value }: { value: string }) => `Enter ${value} or earlier.`,
      formTimeSkipped: ({ time, used }: { time: string; used: string }) =>
        `The clocks go forward on this day, so there is no ${time}. ${used} is used.`,
      formTimeFirst: ({ time }: { time: string }) =>
        `The clocks go back on this day, so ${time} comes twice. This is the first one, before the change.`,
      formTimeSecond: ({ time }: { time: string }) =>
        `The clocks go back on this day, so ${time} comes twice. This is the second one, after the change.`,
      formStep: ({ value }: { value: string }) => `Use steps of ${value}.`,
      formOption: "Choose one of the options.",
      formChanged: "This form has changed. Reload it and try again.",
      formCheck: "Check the marked fields.",
      formSending: "Sending…",
      formSent: "Sent",
      formAnswered: "Entry received",
      formSuperseded: "No longer open. A newer answer replaced this form.",
      formExpired: "This form is no longer open. Reload to fill in a new one.",
      formFailed: "Your entry didn't go through. Try again.",
      formReload: "Reload",
      formDiscardTitle: "Discard your entry?",
      formDiscardDetail: "What you entered in this form is not sent and will be lost.",
      formDiscard: "Discard",
      formUnknown: "It's unclear whether your entry went through. Check in the app before you enter it again.",
    },
    de: {
      formRequired: "Dieses Feld ausfüllen.",
      formType: "Einen gültigen Wert eingeben.",
      formPattern: "Das passt nicht zum erwarteten Format.",
      formTooShort: ({ count }) => `Mindestens ${count} Zeichen eingeben.`,
      formTooLong: ({ count }) => `Höchstens ${count} Zeichen eingeben.`,
      formTooSmall: ({ value }) => `${value} oder mehr eingeben.`,
      formTooLarge: ({ value }) => `${value} oder weniger eingeben.`,
      formDate: "Ein gültiges Datum eingeben.",
      formTooEarly: ({ value }) => `${value} oder später eingeben.`,
      formTooLate: ({ value }) => `${value} oder früher eingeben.`,
      formTimeSkipped: ({ time, used }) => `An diesem Tag wird die Uhr vorgestellt, ${time} gibt es nicht. Es gilt ${used}.`,
      formTimeFirst: ({ time }) =>
        `An diesem Tag wird die Uhr zurückgestellt, ${time} gibt es zweimal. Das hier ist die erste, vor der Umstellung.`,
      formTimeSecond: ({ time }) =>
        `An diesem Tag wird die Uhr zurückgestellt, ${time} gibt es zweimal. Das hier ist die zweite, nach der Umstellung.`,
      formStep: ({ value }) => `Nur Schritte von ${value} sind möglich.`,
      formOption: "Eine der Optionen wählen.",
      formChanged: "Dieses Formular hat sich geändert. Bitte neu laden und erneut versuchen.",
      formCheck: "Bitte die markierten Felder prüfen.",
      formSending: "Wird gesendet …",
      formSent: "Gesendet",
      formAnswered: "Eingabe übernommen",
      formSuperseded: "Nicht mehr offen. Eine neuere Antwort hat dieses Formular ersetzt.",
      formExpired: "Dieses Formular ist nicht mehr offen. Zum erneuten Ausfüllen neu laden.",
      formFailed: "Die Eingabe konnte nicht übernommen werden. Bitte erneut versuchen.",
      formReload: "Neu laden",
      formDiscardTitle: "Eingabe verwerfen?",
      formDiscardDetail: "Die Eingaben in diesem Formular werden nicht gesendet und gehen verloren.",
      formDiscard: "Verwerfen",
      formUnknown: "Unklar, ob die Eingabe angekommen ist. Vor einer erneuten Eingabe in der App prüfen.",
    },
  },
});

export const formWords = (locale: string) => formMessages.resolve([locale]).t;
