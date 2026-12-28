import { CODE_FILE_LIMITS } from "@k2b/cloud/code";
import { i18n } from "@k2b/stdlib";

const mebibytes = (bytes: number) => bytes / (1024 * 1024);
const file = mebibytes(CODE_FILE_LIMITS.fileBytes);
const run = mebibytes(CODE_FILE_LIMITS.totalBytes);
const count = CODE_FILE_LIMITS.files;

/** Shown in the output of a script. They name a position, never a piece, a cell or a column. */
export const filePiecesMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      closed: "This file no longer accepts pieces. Create the file again.",
      file_bytes: `The file is larger than ${file} MiB, so it was not created. Write less into it, or split it into several files.`,
      run_bytes: `The files of this run are larger than ${run} MiB together, so this file was not created. Split the work into several runs.`,
      run_files: `This run has already created ${count} files. Split the work into several runs.`,
      input: "The file was not created. Check its name and the other options.",
      source: "The pieces or rows must be a list or a generator. Call the generator function, for example rows: rows().",
      piece: "Piece {number} is not text. Yield text only.",
      row: "Row {number} is not a row of plain cells. Use text, numbers, true, false or null.",
      column: "Row {number} has a column that is missing in the header. The first row makes the header, so name all columns in columns.",
      columns: "columns must be a list of column names.",
    },
    de: {
      closed: "Diese Datei nimmt keine Stücke mehr an. Erstelle die Datei neu.",
      file_bytes: `Die Datei ist größer als ${file} MiB und wurde deshalb nicht erstellt. Schreibe weniger hinein oder teile sie auf mehrere Dateien auf.`,
      run_bytes: `Die Dateien dieses Laufs sind zusammen größer als ${run} MiB, deshalb wurde diese Datei nicht erstellt. Teile die Arbeit auf mehrere Läufe auf.`,
      run_files: `Dieser Lauf hat schon ${count} Dateien erstellt. Teile die Arbeit auf mehrere Läufe auf.`,
      input: "Die Datei wurde nicht erstellt. Prüfe den Namen und die anderen Angaben.",
      source: "Die Stücke oder Zeilen müssen eine Liste oder ein Generator sein. Rufe die Generatorfunktion auf, etwa rows: rows().",
      piece: "Stück {number} ist kein Text. Gib nur Text zurück.",
      row: "Zeile {number} besteht nicht aus einfachen Zellen. Erlaubt sind Text, Zahlen, true, false und null.",
      column:
        "Zeile {number} hat eine Spalte, die in der Kopfzeile fehlt. Die erste Zeile legt die Kopfzeile fest. Nenne deshalb alle Spalten in columns.",
      columns: "columns muss eine Liste von Spaltennamen sein.",
    },
  },
});
