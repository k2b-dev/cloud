import { i18n } from "@k2b/stdlib";

/**
 * Human-facing messages for the document-to-Markdown feature. The API and the
 * island share the same wording for shared limits; stable error `code` values
 * are never translated.
 */
export const documentMarkdownMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      extractionFailed: "The document could not be extracted.",
      uploadMultipart: "Upload one document as multipart form data.",
      contentLengthRequired: "A valid Content-Length header is required.",
      documentTooLarge: "The document exceeds the 20 MB limit.",
      conversionBusy: "Document conversion is busy. Try again in a moment.",
      filenameTooLong: "The filename must not exceed 255 characters.",
      signInToConvert: "Sign in to convert documents.",
      tooManyConversions: "Too many conversions. Wait a moment and try again.",
      conversionFailed: "The document could not be converted.",
      unexpectedResult: "The server returned an unexpected result.",
      convertingDocument: "Converting document…",
      dropTitle: "Drop a document or choose a file",
      dropAriaLabel: "Choose a document to convert to Markdown",
      dropToConvert: "Drop to convert the document to Markdown",
      busyDropTitle: ({ filename }: { filename: string }) => `${filename} was not converted`,
      busyDrop: "A conversion is running. Cancel it to convert another document.",
      unsupportedDrop: "Only documents are converted: PDF, Word, RTF, OpenDocument, PowerPoint, Excel, CSV and EPUB.",
      onlyFirstTitle: ({ filename }: { filename: string }) => `Only ${filename} is converted`,
      onlyFirst: ({ count }: { count: number }) =>
        count === 1
          ? "1 more document was not converted. Drop or choose one document at a time."
          : `${count} more documents were not converted. Drop or choose one document at a time.`,
      hide: "Hide",
      convertingFile: ({ filename }: { filename: string }) => `Converting ${filename}…`,
      cancel: "Cancel",
      conversionFailedTitle: "Conversion failed",
      previewTitle: "Markdown preview",
      sourceTitle: "Markdown",
      renderedTitle: "How it reads",
      previewDescription: "Choose one supported document to extract its readable text as plain Markdown.",
      copyMarkdown: "Copy",
      downloadMd: "Download .md",
      truncatedTitle: "Preview shortened",
      truncatedBody: "The extracted Markdown reached the 1 MB output limit. Download and preview contain the same shortened result.",
      extractedFromAria: ({ filename }: { filename: string }) => `Plain Markdown extracted from ${filename}`,
      chooseDocument: "Choose document",
      copied: "Copied",
      copyFailed: "Not copied",
      resultFacts: ({ format, input, output }: { format: string; input: string; output: string }) =>
        `${format} · ${input} → ${output} Markdown · nothing stored`,
      lines: ({ count }: { count: number }) => (count === 1 ? "1 line" : `${count} lines`),
      converted: ({ filename }: { filename: string }) => `${filename} converted`,
      aboutDocuments:
        "PDF, Word, PowerPoint, spreadsheets, RTF, EPUB, or CSV · Maximum document size: 20 MB. The document is sent to this Cloud server for conversion. Neither the upload nor the Markdown result is stored.",
    },
    de: {
      extractionFailed: "Das Dokument konnte nicht ausgelesen werden.",
      uploadMultipart: "Lade ein Dokument als Multipart-Formulardaten hoch.",
      contentLengthRequired: "Ein gültiger Content-Length-Header ist erforderlich.",
      documentTooLarge: "Das Dokument überschreitet das Limit von 20 MB.",
      conversionBusy: "Der Dokumentkonverter ist ausgelastet. Versuche es gleich erneut.",
      filenameTooLong: "Der Dateiname darf höchstens 255 Zeichen lang sein.",
      signInToConvert: "Melde dich an, um Dokumente zu konvertieren.",
      tooManyConversions: "Derzeit laufen zu viele Konvertierungen. Versuche es gleich erneut.",
      conversionFailed: "Das Dokument konnte nicht konvertiert werden.",
      unexpectedResult: "Der Server hat ein unerwartetes Ergebnis zurückgegeben.",
      convertingDocument: "Dokument wird konvertiert…",
      dropTitle: "Dokument hier ablegen oder Datei auswählen",
      dropAriaLabel: "Dokument für die Konvertierung zu Markdown auswählen",
      dropToConvert: "Ablegen, um das Dokument in Markdown umzuwandeln",
      busyDropTitle: ({ filename }) => `${filename} wurde nicht umgewandelt`,
      busyDrop: "Eine Umwandlung läuft. Brich sie ab, um ein anderes Dokument umzuwandeln.",
      unsupportedDrop: "Umgewandelt werden nur Dokumente: PDF, Word, RTF, OpenDocument, PowerPoint, Excel, CSV und EPUB.",
      onlyFirstTitle: ({ filename }) => `Nur ${filename} wird umgewandelt`,
      onlyFirst: ({ count }) =>
        count === 1
          ? "Ein weiteres Dokument wurde nicht umgewandelt. Lege oder wähle immer nur ein Dokument."
          : `${count} weitere Dokumente wurden nicht umgewandelt. Lege oder wähle immer nur ein Dokument.`,
      hide: "Ausblenden",
      convertingFile: ({ filename }) => `${filename} wird konvertiert…`,
      cancel: "Abbrechen",
      conversionFailedTitle: "Konvertierung fehlgeschlagen",
      previewTitle: "Markdown-Vorschau",
      sourceTitle: "Markdown",
      renderedTitle: "So liest es sich",
      previewDescription: "Wähle ein unterstütztes Dokument aus. Der lesbare Text wird als reines Markdown extrahiert.",
      copyMarkdown: "Kopieren",
      downloadMd: ".md laden",
      truncatedTitle: "Vorschau gekürzt",
      truncatedBody: "Das extrahierte Markdown hat das Limit von 1 MB erreicht. Vorschau und Download enthalten dieselbe gekürzte Ausgabe.",
      extractedFromAria: ({ filename }) => `Reines Markdown, extrahiert aus ${filename}`,
      chooseDocument: "Dokument wählen",
      copied: "Kopiert",
      copyFailed: "Nicht kopiert",
      resultFacts: ({ format, input, output }) => `${format} · ${input} → ${output} Markdown · nichts gespeichert`,
      lines: ({ count }) => (count === 1 ? "1 Zeile" : `${count} Zeilen`),
      converted: ({ filename }) => `${filename} umgewandelt`,
      aboutDocuments:
        "PDF, Word, PowerPoint, Tabellen, RTF, EPUB oder CSV · Maximale Dokumentgröße: 20 MB. Das Dokument wird zur Konvertierung an diesen Cloud-Server gesendet. Das Werkzeug speichert weder den Upload noch das Markdown-Ergebnis.",
    },
  },
});

export type DocumentMarkdownMessages = ReturnType<typeof documentMarkdownMessages.resolve>["t"];
