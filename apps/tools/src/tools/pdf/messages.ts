import { i18n } from "@k2b/stdlib";
import type { PdfErrorCode, PdfNotice } from "@k2b/stdlib/pdf";
import type { Locale } from "../../site";

export const pdfMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      staysLocal: "Your files stay in this browser",
      add: "Add PDF",
      addFirst: "Add PDF files",
      dropHint: "Drag PDF files here, or choose them.",
      undo: "Undo",
      leave: "Leave page",
      leaveTitle: "Leave this page?",
      leaveText: "Your changes to the pages are lost. The files on your device stay as they are.",
      startOver: "Start over",
      startOverTitle: "Start over",
      startOverText: "The files leave this page, and your changes to the pages are lost. The files on your device stay as they are.",
      save: "Save PDF",
      cancel: "Cancel",
      close: "Close",
      download: "Download",
      gridLabel: "Pages of the new PDF",
      pageName: ({ number, file, page }: { number: number; file: string; page: number }) => `Page ${number}: page ${page} of ${file}`,
      fileNumber: ({ number }: { number: number }) => `File ${number}`,
      pageCount: ({ count }: { count: number }) => i18n.plural(count, "en", { one: `${count} page`, other: `${count} pages` }),
      fileCount: ({ count }: { count: number }) => i18n.plural(count, "en", { one: `${count} file`, other: `${count} files` }),
      filesTitle: "Files",
      moveHint:
        "Choose pages and drag them; on a touch screen, hold a page first. On a keyboard, Alt and an arrow key move them, R turns them.",
      rotateRight: "Turn right",
      rotateLeft: "Turn left",
      earlier: "Move earlier",
      later: "Move later",
      toStart: "Move to the start",
      toEnd: "Move to the end",
      selectAll: "Select all pages",
      clearSelection: "Clear selection",
      noPicture: "No preview",
      moved: ({ count, position }: { count: number; position: number }) =>
        i18n.plural(count, "en", {
          one: `${count} page moved to position ${position}`,
          other: `${count} pages moved to position ${position}`,
        }),
      turned: ({ count }: { count: number }) => i18n.plural(count, "en", { one: `${count} page turned`, other: `${count} pages turned` }),
      dragging: ({ count }: { count: number }) => i18n.plural(count, "en", { one: `${count} page`, other: `${count} pages` }),
      reading: "Reading the file",
      readingProgress: ({ done, total }: { done: number; total: number }) => `Reading file ${done} of ${total}`,
      formTitle: ({ file }: { file: string }) => `${file} has form fields`,
      formText: "A PDF with form fields can only be the first file.",
      formOnlyOne: ({ files }: { files: string }) => `Only one of these files can be used: ${files}.`,
      putFirst: "Put it first",
      leaveOut: "Leave it out",
      twoForms: ({ file, first }: { file: string; first: string }) =>
        `${file} and ${first} both have form fields, so they cannot be put into one PDF.`,
      notAdded: "Not added",
      notPdf: ({ file }: { file: string }) => `${file} is not a PDF file.`,
      remove: ({ file }: { file: string }) => `Remove the notice about ${file}`,
      saveTitle: "Save PDF",
      making: "Making the PDF",
      makingProgress: ({ done, total }: { done: number; total: number }) => `Step ${Math.min(done + 1, total)} of ${total}`,
      nameLabel: "Name of the new PDF",
      nameInvalid: "Enter a file name that ends in .pdf.",
      originalsStay: "The original files stay as they are.",
      nothingLost: "Everything in your files is kept.",
      decideTitle: "Look at this before you save",
      lostTitle: "What the new PDF does not keep",
      saveFailed: "The PDF was not made",
      newPdf: "The new PDF",
      workerFailed: "The PDF could not be processed. Your files are still open; try again.",
      suffixEdited: "edited",
      suffixCombined: "combined",
      downloaded: "PDF downloaded",
    },
    de: {
      staysLocal: "Deine Dateien bleiben in diesem Browser",
      add: "PDF hinzufügen",
      addFirst: "PDF-Dateien hinzufügen",
      dropHint: "Zieh PDF-Dateien hierher oder wähle sie aus.",
      undo: "Rückgängig",
      leave: "Seite verlassen",
      leaveTitle: "Seite verlassen?",
      leaveText: "Deine Änderungen an den Seiten gehen verloren. Die Dateien auf deinem Gerät bleiben, wie sie sind.",
      startOver: "Neu beginnen",
      startOverTitle: "Neu beginnen",
      startOverText:
        "Die Dateien verlassen diese Seite, und deine Änderungen an den Seiten gehen verloren. Die Dateien auf deinem Gerät bleiben, wie sie sind.",
      save: "PDF speichern",
      cancel: "Abbrechen",
      close: "Schließen",
      download: "Herunterladen",
      gridLabel: "Seiten des neuen PDFs",
      pageName: ({ number, file, page }) => `Seite ${number}: Seite ${page} von ${file}`,
      fileNumber: ({ number }) => `Datei ${number}`,
      pageCount: ({ count }) => i18n.plural(count, "de", { one: `${count} Seite`, other: `${count} Seiten` }),
      fileCount: ({ count }) => i18n.plural(count, "de", { one: `${count} Datei`, other: `${count} Dateien` }),
      filesTitle: "Dateien",
      moveHint:
        "Wähle Seiten aus und zieh sie; mit dem Finger erst kurz halten. Mit der Tastatur verschieben Alt und eine Pfeiltaste, R dreht.",
      rotateRight: "Nach rechts drehen",
      rotateLeft: "Nach links drehen",
      earlier: "Nach vorn",
      later: "Nach hinten",
      toStart: "An den Anfang",
      toEnd: "Ans Ende",
      selectAll: "Alle Seiten auswählen",
      clearSelection: "Auswahl aufheben",
      noPicture: "Keine Vorschau",
      moved: ({ count, position }) =>
        i18n.plural(count, "de", {
          one: `${count} Seite an Stelle ${position} verschoben`,
          other: `${count} Seiten an Stelle ${position} verschoben`,
        }),
      turned: ({ count }) => i18n.plural(count, "de", { one: `${count} Seite gedreht`, other: `${count} Seiten gedreht` }),
      dragging: ({ count }) => i18n.plural(count, "de", { one: `${count} Seite`, other: `${count} Seiten` }),
      reading: "Datei wird gelesen",
      readingProgress: ({ done, total }) => `Datei ${done} von ${total} wird gelesen`,
      formTitle: ({ file }) => `${file} hat Formularfelder`,
      formText: "Ein PDF mit Formularfeldern kann nur die erste Datei sein.",
      formOnlyOne: ({ files }) => `Nur eine dieser Dateien kann verwendet werden: ${files}.`,
      putFirst: "An den Anfang stellen",
      leaveOut: "Weglassen",
      twoForms: ({ file, first }) =>
        `${file} und ${first} haben beide Formularfelder und lassen sich deshalb nicht zu einem PDF zusammenfügen.`,
      notAdded: "Nicht hinzugefügt",
      notPdf: ({ file }) => `${file} ist keine PDF-Datei.`,
      remove: ({ file }) => `Hinweis zu ${file} entfernen`,
      saveTitle: "PDF speichern",
      making: "Das PDF wird erstellt",
      makingProgress: ({ done, total }) => `Schritt ${Math.min(done + 1, total)} von ${total}`,
      nameLabel: "Name des neuen PDFs",
      nameInvalid: "Gib einen Dateinamen ein, der auf .pdf endet.",
      originalsStay: "Die Originaldateien bleiben, wie sie sind.",
      nothingLost: "Alles aus deinen Dateien bleibt erhalten.",
      decideTitle: "Das solltest du vor dem Speichern wissen",
      lostTitle: "Was das neue PDF nicht behält",
      saveFailed: "Das PDF wurde nicht erstellt",
      newPdf: "Das neue PDF",
      workerFailed: "Das PDF konnte nicht verarbeitet werden. Deine Dateien sind noch offen; versuche es erneut.",
      suffixEdited: "bearbeitet",
      suffixCombined: "zusammengefügt",
      downloaded: "PDF heruntergeladen",
    },
  },
});

/** Every code of `PdfError` has its sentence; a code without one fails the typecheck. */
export const errorTexts: Record<Locale, Record<PdfErrorCode, (file: string) => string>> = {
  en: {
    DAMAGED: (file) =>
      `${file} is damaged or cut off, so it cannot be changed. Opening it in a PDF viewer and printing it to a new PDF often helps.`,
    PASSWORD_REQUIRED: (file) => `${file} opens only with a password. Save a copy without the password, then add that.`,
    RESTRICTED: (file) => `${file} is protected against changes with an owner password.`,
    UNSUPPORTED: (file) => `${file} is built by a form program or protected in a way that cannot be read here.`,
    TOO_LARGE: (file) => `${file} is too large. All files together can be up to 100 MB.`,
    TOO_MANY_PAGES: (file) => `${file} has too many pages. All files together can have up to 5000.`,
    FORM_NOT_FIRST: (file) => `${file} has form fields, so it can only be the first file.`,
    SEVERAL_FORMS: (file) => `${file} and another file both have form fields, so they cannot be put into one PDF.`,
    INVALID_INPUT: (file) => `${file} could not be processed.`,
    ABORTED: (file) => `${file}: cancelled.`,
    UNAVAILABLE: (file) => `${file} could not be processed because the PDF library is missing.`,
  },
  de: {
    DAMAGED: (file) =>
      `${file} ist beschädigt oder unvollständig und lässt sich nicht ändern. Oft hilft es, sie in einem PDF-Programm zu öffnen und in ein neues PDF zu drucken.`,
    PASSWORD_REQUIRED: (file) => `${file} lässt sich nur mit Passwort öffnen. Speichere eine Kopie ohne Passwort und füge diese hinzu.`,
    RESTRICTED: (file) => `${file} ist mit einem Besitzerpasswort gegen Änderungen geschützt.`,
    UNSUPPORTED: (file) =>
      `${file} wird von einem Formularprogramm aufgebaut oder ist so geschützt, dass sie hier nicht gelesen werden kann.`,
    TOO_LARGE: (file) => `${file} ist zu groß. Alle Dateien zusammen dürfen höchstens 100 MB haben.`,
    TOO_MANY_PAGES: (file) => `${file} hat zu viele Seiten. Alle Dateien zusammen dürfen höchstens 5000 haben.`,
    FORM_NOT_FIRST: (file) => `${file} hat Formularfelder und kann deshalb nur die erste Datei sein.`,
    SEVERAL_FORMS: (file) =>
      `${file} und eine weitere Datei haben beide Formularfelder und lassen sich deshalb nicht zu einem PDF zusammenfügen.`,
    INVALID_INPUT: (file) => `${file} konnte nicht verarbeitet werden.`,
    ABORTED: (file) => `${file}: abgebrochen.`,
    UNAVAILABLE: (file) => `${file} konnte nicht verarbeitet werden, weil die PDF-Bibliothek fehlt.`,
  },
};

type Codes = PdfNotice["code"];
/** Every code of `PdfNotice` has its sentence; a code without one fails the typecheck. `file` names the file it is about. */
type NoticeTexts = { [C in Codes]: (notice: Extract<PdfNotice, { code: C }>, file: string) => string };

const list = (names: readonly string[]) => names.join(", ");

/** What a person notices of each name of the PDF standard that a finding can give. A test compares this with stdlib. */
export const entryWords: Record<Locale, Record<string, string>> = {
  en: {
    Extensions: "the list of additions to the PDF standard",
    PageLayout: "how the pages are laid out at first",
    PageMode: "which side panel is open at first, such as the bookmarks",
    Threads: "the reading paths through articles",
    StructTreeRoot: "the structure for screen readers",
    Metadata: "the title, author, and dates",
    SpiderInfo: "where pages saved from the web came from",
    PieceInfo: "working data of the program that made it",
    Requirements: "what a PDF program must be able to do to show it",
    NeedsRendering: "the instruction to build the pages anew on opening",
    DSS: "the proof that keeps signatures checkable later",
    DPartRoot: "the split of a serial letter into its parts",
    Lang: "the language used to read it aloud",
    MarkInfo: "the mark for screen readers",
    OutputIntents: "the print colors",
    ViewerPreferences: "the settings for viewing and printing",
    "ViewerPreferences.PrintPageRange": "which pages are printed by default",
    AA: "what happens on closing, saving, or printing",
    OpenAction: "what happens when the PDF opens",
    Legal: "the statement about what the PDF does not contain",
    Collection: "the list of files shown first",
    Perms: "the rights that a signature granted",
    Outlines: "a jump to the list of bookmarks",
    Names: "something that looks up entries by name",
    Dests: "a jump to the list of named places",
    PageLabels: "something that uses the page numbering",
    AcroForm: "something that reaches into the form",
    OCProperties: "something that reaches into the layers",
    "OCProperties.Configs": "other saved choices of visible layers",
    "OCProperties.D.Intent": "which layers are shown",
    URI: "links to web addresses that are incomplete",
    "Names.AP": "stored looks of fields that scripts use",
    "Names.Pages": "stored pages that scripts use",
    "Names.Templates": "page templates that scripts use",
    "Names.Renditions": "videos and sounds that scripts play",
    "Names.IDS": "data about where pages of the web came from",
    "Names.URLS": "data about where pages of the web came from",
    "Names.AlternatePresentations": "slide shows",
    "Names.JavaScript": "scripts that run when the PDF opens",
    JavaScript: "scripts",
    Named: "buttons that act on the whole PDF",
    SubmitForm: "a button that sends the form",
    ResetForm: "a button that resets the form",
    ImportData: "a button that fills the form from a file",
  },
  de: {
    Extensions: "die Liste der Erweiterungen des PDF-Standards",
    PageLayout: "wie die Seiten beim Öffnen angeordnet sind",
    PageMode: "welche Seitenleiste beim Öffnen offen ist, etwa die Lesezeichen",
    Threads: "die Lesewege durch Artikel",
    StructTreeRoot: "die Struktur für Vorlesesoftware",
    Metadata: "Titel, Autor und Datumsangaben",
    SpiderInfo: "woher aus dem Web gespeicherte Seiten stammen",
    PieceInfo: "Arbeitsdaten des Programms, das sie erstellt hat",
    Requirements: "was ein PDF-Programm können muss, um sie anzuzeigen",
    NeedsRendering: "die Anweisung, die Seiten beim Öffnen neu aufzubauen",
    DSS: "die Nachweise, mit denen Unterschriften später prüfbar bleiben",
    DPartRoot: "die Aufteilung eines Serienbriefs in seine Teile",
    Lang: "die Sprache zum Vorlesen",
    MarkInfo: "die Kennzeichnung für Vorlesesoftware",
    OutputIntents: "die Druckfarben",
    ViewerPreferences: "die Einstellungen für Anzeige und Druck",
    "ViewerPreferences.PrintPageRange": "welche Seiten standardmäßig gedruckt werden",
    AA: "was beim Schließen, Speichern oder Drucken passiert",
    OpenAction: "was beim Öffnen passiert",
    Legal: "die Angabe, was das PDF nicht enthält",
    Collection: "die Dateiliste, die zuerst erscheint",
    Perms: "die Rechte, die eine Unterschrift gewährt hat",
    Outlines: "ein Sprung in die Lesezeichenliste",
    Names: "etwas, das Einträge über ihren Namen sucht",
    Dests: "ein Sprung in die Liste benannter Stellen",
    PageLabels: "etwas, das die Seitenzahlen verwendet",
    AcroForm: "etwas, das auf das Formular zugreift",
    OCProperties: "etwas, das auf die Ebenen zugreift",
    "OCProperties.Configs": "weitere gespeicherte Ansichten der Ebenen",
    "OCProperties.D.Intent": "welche Ebenen angezeigt werden",
    URI: "unvollständige Links zu Webadressen",
    "Names.AP": "gespeicherte Darstellungen, die Skripte verwenden",
    "Names.Pages": "gespeicherte Seiten, die Skripte verwenden",
    "Names.Templates": "Seitenvorlagen, die Skripte verwenden",
    "Names.Renditions": "Videos und Töne, die Skripte abspielen",
    "Names.IDS": "Angaben, woher Webseiten stammen",
    "Names.URLS": "Angaben, woher Webseiten stammen",
    "Names.AlternatePresentations": "Bildschirmpräsentationen",
    "Names.JavaScript": "Skripte, die beim Öffnen laufen",
    JavaScript: "Skripte",
    Named: "Schaltflächen, die auf das ganze PDF wirken",
    SubmitForm: "eine Schaltfläche, die das Formular versendet",
    ResetForm: "eine Schaltfläche, die das Formular leert",
    ImportData: "eine Schaltfläche, die das Formular aus einer Datei ausfüllt",
  },
};
/** A file can have entries that the standard does not know; their name stays, after words. */
const otherWords: Record<Locale, { page: string; document: string }> = {
  en: { page: "extra data of a page", document: "extra data that only some programs use" },
  de: { page: "Zusatzdaten einer Seite", document: "Zusatzdaten, die nur manche Programme nutzen" },
};
const entry = (locale: Locale, name: string) =>
  `${entryWords[locale][name] ?? otherWords[locale][name.startsWith("Page.") ? "page" : "document"]} (${name})`;

export const noticeTexts: Record<Locale, NoticeTexts> = {
  en: {
    signature_invalidated: (notice, file) =>
      `The signature “${notice.field}” in ${file} will no longer be valid. PDF programs will say that the file was changed.`,
    comment_look_changed: (_, file) => `Text comments in ${file} may look different. Their text stays.`,
    attachments_removed: (notice, file) => `Attached files from ${file} are missing: ${list(notice.files)}.`,
    xfa_removed: (_, file) => `The second description of the form in ${file} (XFA) is gone. The normal form fields stay.`,
    bookmarks_removed: ({ count }, file) =>
      i18n.plural(count, "en", {
        one: `${count} bookmark in ${file} is gone because it leads nowhere in the new PDF.`,
        other: `${count} bookmarks in ${file} are gone because they lead nowhere in the new PDF.`,
      }),
    links_removed: ({ count }, file) =>
      i18n.plural(count, "en", {
        one: `${count} link or button in ${file} no longer does anything.`,
        other: `${count} links or buttons in ${file} no longer do anything.`,
      }),
    destinations_removed: ({ count }, file) =>
      i18n.plural(count, "en", {
        one: `${count} named place in ${file} is gone, so a link to it does not jump there.`,
        other: `${count} named places in ${file} are gone, so a link to them does not jump there.`,
      }),
    tags_removed: (_, file) => `${file} loses its structure for screen readers.`,
    reading_order_unchanged: () => "Screen readers still read the pages in their old order.",
    metadata_removed: (_, file) => `The title, author, and other details of ${file} are not taken over.`,
    document_entry_removed: (notice, file) => `A setting of ${file} is not taken over: ${entry("en", notice.entry)}.`,
    document_entry_shared: (notice, file) =>
      `A setting of ${file} now also applies to the pages of the other files: ${entry("en", notice.entry)}.`,
    standard_unverified: (notice, file) => `${file} says it follows ${notice.standard}. Nobody checks whether the new PDF still does.`,
    multiple_invoices: (notice) =>
      `The new PDF holds more than one electronic invoice (${list(notice.files)}). Do not send it as an invoice.`,
  },
  de: {
    signature_invalidated: (notice, file) =>
      `Die Unterschrift „${notice.field}“ in ${file} wird ungültig. PDF-Programme melden, dass die Datei geändert wurde.`,
    comment_look_changed: (_, file) => `Textkommentare in ${file} sehen eventuell anders aus. Ihr Text bleibt.`,
    attachments_removed: (notice, file) => `Angehängte Dateien aus ${file} fehlen: ${list(notice.files)}.`,
    xfa_removed: (_, file) => `Die zweite Formularbeschreibung in ${file} (XFA) entfällt. Die normalen Formularfelder bleiben.`,
    bookmarks_removed: ({ count }, file) =>
      i18n.plural(count, "de", {
        one: `${count} Lesezeichen in ${file} entfällt, weil es im neuen PDF ins Leere führt.`,
        other: `${count} Lesezeichen in ${file} entfallen, weil sie im neuen PDF ins Leere führen.`,
      }),
    links_removed: ({ count }, file) =>
      i18n.plural(count, "de", {
        one: `${count} Element zum Anklicken (Link oder Schaltfläche) in ${file} tut nichts mehr.`,
        other: `${count} Links oder Schaltflächen in ${file} tun nichts mehr.`,
      }),
    destinations_removed: ({ count }, file) =>
      i18n.plural(count, "de", {
        one: `${count} benannte Stelle in ${file} entfällt; ein Link dorthin springt nicht mehr.`,
        other: `${count} benannte Stellen in ${file} entfallen; ein Link dorthin springt nicht mehr.`,
      }),
    tags_removed: (_, file) => `${file} verliert die Struktur für Vorlesesoftware.`,
    reading_order_unchanged: () => "Vorlesesoftware liest die Seiten noch in der alten Reihenfolge.",
    metadata_removed: (_, file) => `Titel, Autor und weitere Angaben von ${file} werden nicht übernommen.`,
    document_entry_removed: (notice, file) => `Eine Einstellung von ${file} wird nicht übernommen: ${entry("de", notice.entry)}.`,
    document_entry_shared: (notice, file) =>
      `Eine Einstellung von ${file} gilt jetzt auch für die Seiten der anderen Dateien: ${entry("de", notice.entry)}.`,
    standard_unverified: (notice, file) => `${file} gibt an, ${notice.standard} zu erfüllen. Niemand prüft, ob das neue PDF das noch tut.`,
    multiple_invoices: (notice) =>
      `Das neue PDF enthält mehr als eine elektronische Rechnung (${list(notice.files)}). Versende es nicht als Rechnung.`,
  },
};

/** The two findings a person may rather not save with. */
export const standsOut = (code: Codes) => code === "document_entry_shared" || code === "signature_invalidated";

const textOf = <C extends Codes>(locale: Locale, code: C, notice: Extract<PdfNotice, { code: C }>, file: string) =>
  noticeTexts[locale][code](notice, file);

export const noticeText = (locale: Locale, notice: PdfNotice, file: string) => textOf(locale, notice.code, notice, file);
