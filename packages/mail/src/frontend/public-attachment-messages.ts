import { i18n } from "@k2b/stdlib";

export const publicAttachmentMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      title: "Download attachment",
      attachment: "Protected attachment",
      fromMail: "Attachment of an email",
      instructions: "Enter the password you got from the sender.",
      password: "Password",
      unlock: "Unlock download",
      invalidPassword: "The password is wrong, or the link no longer works.",
      ready: "Unlocked. The download starts in a moment.",
      download: "Download",
      readyHint: "Nothing happens? Then tap “Download”.",
      goneTitle: "This link no longer works",
      goneText: "The link to this attachment has expired or was withdrawn. Ask the person who sent you the email for a new one.",
      limitedTitle: "Too many tries",
      limitedText: "Wait a few minutes, then try the password again.",
    },
    de: {
      title: "Anhang herunterladen",
      attachment: "Geschützter Anhang",
      fromMail: "Anhang einer E-Mail",
      instructions: "Gib das Passwort ein, das du vom Absender bekommen hast.",
      password: "Passwort",
      unlock: "Download freigeben",
      invalidPassword: "Das Passwort stimmt nicht, oder der Link gilt nicht mehr.",
      ready: "Freigegeben. Der Download startet gleich.",
      download: "Herunterladen",
      readyHint: "Startet nichts? Dann tippe auf „Herunterladen“.",
      goneTitle: "Dieser Link gilt nicht mehr",
      goneText:
        "Der Link zu diesem Anhang ist abgelaufen, oder er wurde zurückgezogen. Frag die Person, die dir die E-Mail geschickt hat, nach einem neuen.",
      limitedTitle: "Zu viele Versuche",
      limitedText: "Warte ein paar Minuten und versuch das Passwort dann noch einmal.",
    },
  },
});
