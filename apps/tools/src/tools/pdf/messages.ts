import { i18n } from "@k2b/stdlib";
import type { PdfErrorCode, PdfNotice } from "@k2b/stdlib/pdf";
import type { Locale } from "../../site";

export const pdfMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      staysLocal: "Your file stays in this browser",
      open: "Open PDF",
      dropHint: "Drag a PDF here, or choose one.",
      undo: "Undo",
      leave: "Leave page",
      leaveTitle: "Leave this page?",
      replace: "Open the other PDF",
      replaceTitle: "Open another PDF?",
      changesLost: "Your changes to the pages are lost. The file on your device stays as it is.",
      startOver: "Start over",
      startOverTitle: "Start over",
      startOverText: "The file leaves this page, and your changes to the pages are lost. The file on your device stays as it is.",
      save: "Save PDF",
      cancel: "Cancel",
      close: "Close",
      download: "Download",
      gridLabel: "Pages of the new PDF",
      pageName: ({ number, file, page }: { number: number; file: string; page: number }) => `Page ${number}: page ${page} of ${file}`,
      pageCount: ({ count }: { count: number }) => i18n.plural(count, "en", { one: `${count} page`, other: `${count} pages` }),
      fileTitle: "File",
      moveHint:
        "Choose pages and drag them; on a touch screen, hold a page first. On a keyboard, Alt and an arrow key move them, R turns them.",
      rotateRight: "Turn right",
      rotateLeft: "Turn left",
      earlier: "Move earlier",
      later: "Move later",
      toStart: "Move to the start",
      toEnd: "Move to the end",
      selectAll: "Select all pages",
      noPicture: "No preview",
      drawAgain: "Load previews again",
      moved: ({ count, position }: { count: number; position: number }) =>
        i18n.plural(count, "en", {
          one: `${count} page moved to position ${position}`,
          other: `${count} pages moved to position ${position}`,
        }),
      turned: ({ count }: { count: number }) => i18n.plural(count, "en", { one: `${count} page turned`, other: `${count} pages turned` }),
      dragging: ({ count }: { count: number }) => i18n.plural(count, "en", { one: `${count} page`, other: `${count} pages` }),
      reading: "Reading the file",
      notOpened: "Not opened",
      oneAtATime: "This tool opens one PDF at a time. Choose one of the files.",
      notPdf: ({ file }: { file: string }) => `${file} is not a PDF file.`,
      tooBig: ({ file }: { file: string }) => `${file} is too large. A file can have up to 100 MB.`,
      saveTitle: "Save PDF",
      making: "Making the PDF",
      makingProgress: ({ done, total }: { done: number; total: number }) => `Step ${Math.min(done + 1, total)} of ${total}`,
      nameLabel: "Name of the new PDF",
      nameInvalid: "Enter a file name that ends in .pdf.",
      originalStays: "The original file stays as it is.",
      nothingLost: "Everything in your file is kept.",
      decideTitle: "Look at this before you save",
      lostTitle: "What the new PDF does not keep",
      saveFailed: "The PDF was not made",
      workerFailed: ({ file }: { file: string }) => `${file} could not be processed. Try again.`,
      suffixEdited: "edited",
      downloaded: "PDF downloaded",
    },
    de: {
      staysLocal: "Deine Datei bleibt in diesem Browser",
      open: "PDF öffnen",
      dropHint: "Zieh ein PDF hierher oder wähle eines aus.",
      undo: "Rückgängig",
      leave: "Seite verlassen",
      leaveTitle: "Seite verlassen?",
      replace: "Anderes PDF öffnen",
      replaceTitle: "Ein anderes PDF öffnen?",
      changesLost: "Deine Änderungen an den Seiten gehen verloren. Die Datei auf deinem Gerät bleibt, wie sie ist.",
      startOver: "Neu beginnen",
      startOverTitle: "Neu beginnen",
      startOverText:
        "Die Datei verlässt diese Seite, und deine Änderungen an den Seiten gehen verloren. Die Datei auf deinem Gerät bleibt, wie sie ist.",
      save: "PDF speichern",
      cancel: "Abbrechen",
      close: "Schließen",
      download: "Herunterladen",
      gridLabel: "Seiten des neuen PDFs",
      pageName: ({ number, file, page }) => `Seite ${number}: Seite ${page} von ${file}`,
      pageCount: ({ count }) => i18n.plural(count, "de", { one: `${count} Seite`, other: `${count} Seiten` }),
      fileTitle: "Datei",
      moveHint:
        "Wähle Seiten aus und zieh sie; mit dem Finger erst kurz halten. Mit der Tastatur verschieben Alt und eine Pfeiltaste, R dreht.",
      rotateRight: "Nach rechts drehen",
      rotateLeft: "Nach links drehen",
      earlier: "Nach vorn",
      later: "Nach hinten",
      toStart: "An den Anfang",
      toEnd: "Ans Ende",
      selectAll: "Alle Seiten auswählen",
      noPicture: "Keine Vorschau",
      drawAgain: "Vorschauen neu laden",
      moved: ({ count, position }) =>
        i18n.plural(count, "de", {
          one: `${count} Seite an Stelle ${position} verschoben`,
          other: `${count} Seiten an Stelle ${position} verschoben`,
        }),
      turned: ({ count }) => i18n.plural(count, "de", { one: `${count} Seite gedreht`, other: `${count} Seiten gedreht` }),
      dragging: ({ count }) => i18n.plural(count, "de", { one: `${count} Seite`, other: `${count} Seiten` }),
      reading: "Datei wird gelesen",
      notOpened: "Nicht geöffnet",
      oneAtATime: "Hier lässt sich immer nur ein PDF öffnen. Wähle eine der Dateien aus.",
      notPdf: ({ file }) => `${file} ist keine PDF-Datei.`,
      tooBig: ({ file }) => `${file} ist zu groß. Eine Datei darf höchstens 100 MB haben.`,
      saveTitle: "PDF speichern",
      making: "Das PDF wird erstellt",
      makingProgress: ({ done, total }) => `Schritt ${Math.min(done + 1, total)} von ${total}`,
      nameLabel: "Name des neuen PDFs",
      nameInvalid: "Gib einen Dateinamen ein, der auf .pdf endet.",
      originalStays: "Die Originaldatei bleibt, wie sie ist.",
      nothingLost: "Alles aus deiner Datei bleibt erhalten.",
      decideTitle: "Das solltest du vor dem Speichern wissen",
      lostTitle: "Was das neue PDF nicht behält",
      saveFailed: "Das PDF wurde nicht erstellt",
      workerFailed: ({ file }) => `${file} konnte nicht verarbeitet werden. Versuche es erneut.`,
      suffixEdited: "bearbeitet",
      downloaded: "PDF heruntergeladen",
    },
  },
});

/** Every code of `PdfError` has its sentence; a code without one fails the typecheck. */
export const errorTexts: Record<Locale, Record<PdfErrorCode, (file: string) => string>> = {
  en: {
    DAMAGED: (file) =>
      `${file} is damaged or cut off, so it cannot be changed. Opening it in a PDF viewer and printing it to a new PDF often helps.`,
    PASSWORD_REQUIRED: (file) => `${file} opens only with a password. Save a copy without the password, then open that.`,
    RESTRICTED: (file) => `${file} is protected against changes with an owner password.`,
    UNSUPPORTED: (file) =>
      `${file} cannot be changed here. It is built by a form program, protected in a way that cannot be read here, or has a form field that might get lost.`,
    TOO_LARGE: (file) =>
      `${file} unpacks to more data than can be processed here, or repeats parts far more often than usual, so it cannot be changed.`,
    TOO_MANY_PAGES: (file) => `${file} has too many pages. A file can have up to 5000.`,
    INVALID_INPUT: (file) => `${file} could not be processed.`,
    ABORTED: (file) => `${file}: cancelled.`,
    UNAVAILABLE: (file) => `${file} could not be processed because the PDF library is missing.`,
  },
  de: {
    DAMAGED: (file) =>
      `${file} ist beschädigt oder unvollständig und lässt sich nicht ändern. Oft hilft es, sie in einem PDF-Programm zu öffnen und in ein neues PDF zu drucken.`,
    PASSWORD_REQUIRED: (file) => `${file} lässt sich nur mit Passwort öffnen. Speichere eine Kopie ohne Passwort und öffne diese.`,
    RESTRICTED: (file) => `${file} ist mit einem Besitzerpasswort gegen Änderungen geschützt.`,
    UNSUPPORTED: (file) =>
      `${file} lässt sich hier nicht ändern. Sie wird von einem Formularprogramm aufgebaut, ist so geschützt, dass sie hier nicht gelesen werden kann, oder hat ein Formularfeld, das verloren gehen könnte.`,
    TOO_LARGE: (file) =>
      `${file} enthält entpackt mehr Daten, als hier verarbeitet werden können, oder wiederholt Teile ungewöhnlich oft, und lässt sich deshalb nicht ändern.`,
    TOO_MANY_PAGES: (file) => `${file} hat zu viele Seiten. Eine Datei darf höchstens 5000 haben.`,
    INVALID_INPUT: (file) => `${file} konnte nicht verarbeitet werden.`,
    ABORTED: (file) => `${file}: abgebrochen.`,
    UNAVAILABLE: (file) => `${file} konnte nicht verarbeitet werden, weil die PDF-Bibliothek fehlt.`,
  },
};

type Codes = PdfNotice["code"];
/** Every code of `PdfNotice` has its sentence; a code without one fails the typecheck. `file` names the file it is about. */
type NoticeTexts = { [C in Codes]: (notice: Extract<PdfNotice, { code: C }>, file: string) => string };

/** What a person notices of each entry that a finding can name. A test compares this with stdlib. */
export const entryWords: Record<Locale, Record<string, string>> = {
  en: {
    Perms: "the rights that a signature granted",
    DPartRoot: "the split of a serial letter into its parts",
    "ViewerPreferences.PrintPageRange": "which pages are printed by default",
    Private: "working data of another program that pointed to a missing part",
    Outlines: "a jump into the list of bookmarks",
    Names: "something that looks up entries by name",
    PageLabels: "something that uses the page numbering",
    "PageLabels.St": "a number that page numbering cannot start with",
    "PageLabels.S": "a kind of page number that does not exist in PDF files",
    "PageLabels.Nums": "a page number that cannot be read",
  },
  de: {
    Perms: "die Rechte, die eine Unterschrift gewährt hat",
    DPartRoot: "die Aufteilung eines Serienbriefs in seine Teile",
    "ViewerPreferences.PrintPageRange": "welche Seiten standardmäßig gedruckt werden",
    Private: "Arbeitsdaten eines anderen Programms, die auf einen fehlenden Teil zeigten",
    Outlines: "ein Sprung in die Lesezeichenliste",
    Names: "etwas, das Einträge über ihren Namen sucht",
    PageLabels: "etwas, das die Seitenzahlen verwendet",
    "PageLabels.St": "eine Zahl, mit der Seitenzahlen nicht beginnen können",
    "PageLabels.S": "eine Art von Seitenzahlen, die es in PDF-Dateien nicht gibt",
    "PageLabels.Nums": "eine Seitenzahl, die sich nicht lesen lässt",
  },
};
/** A file can have entries that the standard does not know; their name stays, after words. */
const otherWords: Record<Locale, { page: string; document: string }> = {
  en: { page: "extra data of a page", document: "extra data that only some programs use" },
  de: { page: "Zusatzdaten einer Seite", document: "Zusatzdaten, die nur manche Programme nutzen" },
};
const entry = (locale: Locale, name: string) =>
  `${entryWords[locale][name] ?? otherWords[locale][name.startsWith("Page.") ? "page" : "document"]} (${name})`;

/** The names of attached files; one that nothing in the PDF names has words in its place. */
const attached = (names: readonly string[], unnamed: string) => names.map((name) => name || unnamed).join(", ");

export const noticeTexts: Record<Locale, NoticeTexts> = {
  en: {
    signature_invalidated: ({ field }, file) =>
      `${field ? `The signature “${field}”` : "A signature"} in ${file} will no longer be valid. PDF programs will say that the file was changed.`,
    attachments_removed: ({ files }, file) => `Attached files from ${file} are missing: ${attached(files, "a file without a name")}.`,
    xfa_removed: (_, file) => `The second description of the form in ${file} (XFA) is gone. The normal form fields stay.`,
    bookmarks_removed: ({ count }, file) =>
      i18n.plural(count, "en", {
        one: `${count} bookmark in ${file} is gone because it leads nowhere in the new PDF.`,
        other: `${count} bookmarks in ${file} are gone because they lead nowhere in the new PDF.`,
      }),
    links_removed: ({ count }, file) =>
      i18n.plural(count, "en", {
        one: `${count} link or button in ${file} led to something that is missing. It now does nothing or less than before.`,
        other: `${count} links or buttons in ${file} led to something that is missing. They now do nothing or less than before.`,
      }),
    destinations_removed: ({ count }, file) =>
      i18n.plural(count, "en", {
        one: `${count} named place in ${file} is gone, so a link to it may no longer lead there.`,
        other: `${count} named places in ${file} are gone, so links to them may no longer lead there.`,
      }),
    reading_order_unchanged: () => "Screen readers still read the pages in their old order.",
    document_entry_removed: (notice, file) => `Not taken over from ${file}: ${entry("en", notice.entry)}.`,
  },
  de: {
    signature_invalidated: ({ field }, file) =>
      `${field ? `Die Unterschrift „${field}“` : "Eine Unterschrift"} in ${file} wird ungültig. PDF-Programme melden, dass die Datei geändert wurde.`,
    attachments_removed: ({ files }, file) => `Angehängte Dateien aus ${file} fehlen: ${attached(files, "eine Datei ohne Namen")}.`,
    xfa_removed: (_, file) => `Die zweite Formularbeschreibung in ${file} (XFA) entfällt. Die normalen Formularfelder bleiben.`,
    bookmarks_removed: ({ count }, file) =>
      i18n.plural(count, "de", {
        one: `${count} Lesezeichen in ${file} entfällt, weil es im neuen PDF ins Leere führt.`,
        other: `${count} Lesezeichen in ${file} entfallen, weil sie im neuen PDF ins Leere führen.`,
      }),
    links_removed: ({ count }, file) =>
      i18n.plural(count, "de", {
        one: `${count} Link oder Schaltfläche in ${file} führte zu etwas, das fehlt, und tut jetzt nichts oder weniger als vorher.`,
        other: `${count} Links oder Schaltflächen in ${file} führten zu etwas, das fehlt, und tun jetzt nichts oder weniger als vorher.`,
      }),
    destinations_removed: ({ count }, file) =>
      i18n.plural(count, "de", {
        one: `${count} benannte Stelle in ${file} entfällt; ein Link dorthin führt eventuell nicht mehr zum Ziel.`,
        other: `${count} benannte Stellen in ${file} entfallen; Links dorthin führen eventuell nicht mehr zum Ziel.`,
      }),
    reading_order_unchanged: () => "Vorlesesoftware liest die Seiten noch in der alten Reihenfolge.",
    document_entry_removed: (notice, file) => `Aus ${file} nicht übernommen: ${entry("de", notice.entry)}.`,
  },
};

/** The finding a person may rather not save with. */
export const standsOut = (code: Codes) => code === "signature_invalidated";

const textOf = <C extends Codes>(locale: Locale, code: C, notice: Extract<PdfNotice, { code: C }>, file: string) =>
  noticeTexts[locale][code](notice, file);

export const noticeText = (locale: Locale, notice: PdfNotice, file: string) => textOf(locale, notice.code, notice, file);
