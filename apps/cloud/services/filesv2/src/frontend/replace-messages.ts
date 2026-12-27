import { i18n } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";

type Counts = { there: number; total: number };
const enWords = ["three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
const deWords = ["drei", "vier", "fünf", "sechs", "sieben", "acht", "neun", "zehn", "elf", "zwölf"];
const enKept = (n: number) =>
  n === 1
    ? "The existing one stays as it is."
    : n === 2
      ? "The two existing ones stay as they are."
      : `The ${n} existing ones stay as they are.`;
const deKept = (n: number) =>
  n === 1
    ? "Die vorhandene bleibt, wie sie ist."
    : n === 2
      ? "Die beiden vorhandenen bleiben, wie sie sind."
      : `Die ${n} vorhandenen bleiben, wie sie sind.`;
const enReplaced = (n: number) =>
  n === 1 ? "The existing one is replaced." : n === 2 ? "The two existing ones are replaced." : `The ${n} existing ones are replaced.`;
const deReplaced = (n: number) =>
  n === 1 ? "Die vorhandene wird ersetzt." : n === 2 ? "Die beiden vorhandenen werden ersetzt." : `Die ${n} vorhandenen werden ersetzt.`;

/** The words of the question about names that exist already. What happens to the old content follows the storage. */
export const replaceMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      oneThere: (name: string) => `“${name}” is already here`,
      allThere: ({ total }: Counts) => (total === 2 ? "Both files are already here" : `All ${total} files are already here`),
      someThere: ({ there, total }: Counts) => `${there} of the ${total} files ${there === 1 ? "is" : "are"} already here`,
      others: (n: number) => (n === 1 ? "1 other" : `${n} others`),
      question: "What should be uploaded?",
      onlyNew: (n: number) => (n === 1 ? "Only the new one" : `Only the ${n} new ones`),
      kept: enKept,
      all: (n: number) => (n === 2 ? "Both" : `All ${enWords[n - 3] ?? n}`),
      replaced: ({ count, versioned }: { count: number; versioned: boolean }) =>
        `${enReplaced(count)} ${count === 1 ? "Its" : "Their"} old content ${versioned ? "usually stays as a version" : "is gone afterwards"}.`,
      uploadCount: (n: number) => (n === 1 ? "Upload 1 file" : `Upload ${n} files`),
      cancel: "Cancel",
      skip: "Skip",
      replace: "Replace",
      replaceQuestion: ({ count, versioned }: { count: number; versioned: boolean }) =>
        `${count === 1 ? "Replace the existing file? Its" : "Replace the existing files? Their"} old content ${versioned ? "usually stays as a version" : "is gone afterwards"}.`,
    },
    de: {
      oneThere: (name: string) => `„${name}“ gibt es hier schon`,
      allThere: ({ total }: Counts) => (total === 2 ? "Beide Dateien gibt es hier schon" : `Alle ${total} Dateien gibt es hier schon`),
      someThere: ({ there, total }: Counts) => `${there} der ${total} Dateien gibt es hier schon`,
      others: (n: number) => (n === 1 ? "1 weitere" : `${n} weitere`),
      question: "Was soll hochgeladen werden?",
      onlyNew: (n: number) => (n === 1 ? "Nur die neue" : `Nur die ${n} neuen`),
      kept: deKept,
      all: (n: number) => (n === 2 ? "Beide" : `Alle ${deWords[n - 3] ?? n}`),
      replaced: ({ count, versioned }: { count: number; versioned: boolean }) =>
        `${deReplaced(count)} Ihr alter Stand ${versioned ? "bleibt meist als Version" : "ist danach weg"}.`,
      uploadCount: (n: number) => (n === 1 ? "1 Datei hochladen" : `${n} Dateien hochladen`),
      cancel: "Abbrechen",
      skip: "Überspringen",
      replace: "Ersetzen",
      replaceQuestion: ({ count, versioned }: { count: number; versioned: boolean }) =>
        `${count === 1 ? "Vorhandene Datei ersetzen?" : "Vorhandene Dateien ersetzen?"} Ihr alter Stand ${versioned ? "bleibt meist als Version" : "ist danach weg"}.`,
    },
  },
});

export const useReplaceMessages = () => {
  const locale = useLocale();
  return () => replaceMessages.resolve([locale()]).t;
};
