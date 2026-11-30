import { i18n } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui/v2";

/** The words of the visitor pages of a share: a download link, an upload inbox, its password and a dead link. */
export const publicMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      sharedThrough: "· shared through Cloud",
      downloadSentence: "Files shared with you to download",
      inboxSentence: "Upload files here. They go straight to the person who shared this link and never replace a file of the same name.",
      goneTitle: "This link no longer works",
      goneText: "The share has expired or was ended. Ask the person who sent you the link for a new one.",
      validUntil: "Link valid until",
      noEnd: "No end date",
      daysLeft: ({ count }: { count: number }) => (count === 1 ? "1 day left" : `${count} days left`),
      untilToday: ({ time }: { time: string }) => `until ${time} today`,
      contents: "Contents",
      contentsValue: ({ folders, files }: { folders: number; files: number }) =>
        [folders ? (folders === 1 ? "1 folder" : `${folders} folders`) : "", files ? (files === 1 ? "1 file" : `${files} files`) : ""]
          .filter(Boolean)
          .join(" · ") || "Empty",
      perFile: "Per file",
      inTotal: "In total",
      downloadAll: "Download all as ZIP",
      download: "Download",
      downloadNotPrepared: "The download could not be prepared.",
      downloadFile: (name: string) => `Download ${name}`,
      openFolder: (name: string) => `Open ${name}`,
      back: "Back",
      empty: "This folder is empty.",
      chooseFiles: "Choose files",
      orDrop: "or drop them anywhere on this page",
      dropHere: "Drop to upload",
      yourUploads: "Uploaded by you",
      dismiss: "Dismiss",
      tooLarge: (names: readonly string[]) =>
        names.length === 1
          ? `“${names[0]}” is larger than the limit per file and was not uploaded.`
          : `${names.length} files are larger than the limit per file and were not uploaded.`,
    },
    de: {
      sharedThrough: "· geteilt über Cloud",
      downloadSentence: "Dateien, die mit dir geteilt wurden",
      inboxSentence:
        "Lade hier Dateien hoch. Sie landen direkt bei der Person, die den Link geteilt hat, und ersetzen nie eine Datei mit gleichem Namen.",
      goneTitle: "Dieser Link gilt nicht mehr",
      goneText: "Die Freigabe ist abgelaufen oder wurde beendet. Frag die Person, die dir den Link geschickt hat, nach einem neuen.",
      validUntil: "Link gilt bis",
      noEnd: "Ohne Ablaufdatum",
      daysLeft: ({ count }: { count: number }) => (count === 1 ? "noch 1 Tag" : `noch ${count} Tage`),
      untilToday: ({ time }: { time: string }) => `noch bis ${time}`,
      contents: "Inhalt",
      contentsValue: ({ folders, files }: { folders: number; files: number }) =>
        [folders ? (folders === 1 ? "1 Ordner" : `${folders} Ordner`) : "", files ? (files === 1 ? "1 Datei" : `${files} Dateien`) : ""]
          .filter(Boolean)
          .join(" · ") || "Leer",
      perFile: "Pro Datei",
      inTotal: "Insgesamt",
      downloadAll: "Alles als ZIP",
      download: "Herunterladen",
      downloadNotPrepared: "Der Download konnte nicht vorbereitet werden.",
      downloadFile: (name: string) => `${name} herunterladen`,
      openFolder: (name: string) => `${name} öffnen`,
      back: "Zurück",
      empty: "Dieser Ordner ist leer.",
      chooseFiles: "Dateien auswählen",
      orDrop: "oder irgendwo auf diese Seite ziehen",
      dropHere: "Zum Hochladen loslassen",
      yourUploads: "Von dir hochgeladen",
      dismiss: "Ausblenden",
      tooLarge: (names: readonly string[]) =>
        names.length === 1
          ? `„${names[0]}“ ist größer als das Limit pro Datei und wurde nicht hochgeladen.`
          : `${names.length} Dateien sind größer als das Limit pro Datei und wurden nicht hochgeladen.`,
    },
  },
});

export const usePublicMessages = () => {
  const locale = useLocale();
  return () => publicMessages.resolve([locale()]).t;
};
