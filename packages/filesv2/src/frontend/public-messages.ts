import { i18n } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui/v2";

const enCount = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`);

/** The words of the visitor pages of a share: a download link, an upload inbox, its password and a dead link. */
export const publicMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      sharedThrough: "· shared through Cloud",
      inboxSentence: "Upload files here. They go straight to the person who shared this link and never replace a file of the same name.",
      goneTitle: "This link no longer works",
      goneText: "The share has expired, or it was withdrawn. Ask the person who sent you the link for a new one.",
      unlockLede: "Enter the password you got from the person who sent you the link.",
      passwordHint: "Upper and lower case count.",
      noteFrom: ({ name }: { name: string }) => `Note from ${name}`,
      note: "Note",
      availableUntil: ({ date }: { date: string }) => `available until ${date}`,
      contents: ({ folders, files }: { folders: number; files: number }) =>
        [folders ? enCount(folders, "folder", "folders") : "", files ? enCount(files, "file", "files") : ""].filter(Boolean).join(", ") ||
        "Empty",
      perFile: ({ size }: { size: string }) => `up to ${size} per file`,
      inTotal: ({ size }: { size: string }) => `${size} in total`,
      folder: "Folder",
      downloadAll: "Download all as ZIP",
      download: "Download",
      downloadNotPrepared: "The download could not be prepared.",
      downloadFile: (name: string) => `Download ${name}`,
      preview: "Preview",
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
      inboxSentence:
        "Lade hier Dateien hoch. Sie landen direkt bei der Person, die den Link geteilt hat, und ersetzen nie eine Datei mit gleichem Namen.",
      goneTitle: "Dieser Link gilt nicht mehr",
      goneText:
        "Die Freigabe ist abgelaufen, oder sie wurde zurückgezogen. Frag die Person, die dir den Link geschickt hat, nach einem neuen.",
      unlockLede: "Gib das Passwort ein, das du von der Person bekommen hast, die dir den Link geschickt hat.",
      passwordHint: "Groß- und Kleinschreibung zählt.",
      noteFrom: ({ name }: { name: string }) => `Notiz von ${name}`,
      note: "Notiz",
      availableUntil: ({ date }: { date: string }) => `verfügbar bis ${date}`,
      contents: ({ folders, files }: { folders: number; files: number }) =>
        [folders ? (folders === 1 ? "1 Ordner" : `${folders} Ordner`) : "", files ? (files === 1 ? "1 Datei" : `${files} Dateien`) : ""]
          .filter(Boolean)
          .join(", ") || "Leer",
      perFile: ({ size }: { size: string }) => `bis ${size} pro Datei`,
      inTotal: ({ size }: { size: string }) => `${size} insgesamt`,
      folder: "Ordner",
      downloadAll: "Alles als ZIP",
      download: "Herunterladen",
      downloadNotPrepared: "Der Download konnte nicht vorbereitet werden.",
      downloadFile: (name: string) => `${name} herunterladen`,
      preview: "Vorschau",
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
