import { i18n } from "@k2b/stdlib";
import { useLocale } from "../intl/locale";

/**
 * The words of the `UnsavedBar`. They stay out of the shared catalog, so an island without the bar never carries them.
 */
const unsavedMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      region: "Unsaved changes",
      changes: ({ count }: { count: number }) => (count === 1 ? "1 change" : `${count} changes`),
      notSaved: "not saved",
      unsaved: ({ count }: { count: number }) => (count === 1 ? "1 unsaved change" : `${count} unsaved changes`),
      discard: "Discard",
      save: "Save",
      retry: "Try again",
      failed: ({ reason }: { reason: string }) => `Not saved: ${reason}`,
      discardQuestion: ({ count }: { count: number }) => `Discard ${count} changes?`,
      leaveQuestion: "Leave without saving?",
      lost: ({ count }: { count: number }) => (count === 1 ? "1 change will be lost." : `${count} changes will be lost.`),
      leave: "Leave",
    },
    de: {
      region: "Ungespeicherte Änderungen",
      changes: ({ count }: { count: number }) => (count === 1 ? "1 Änderung" : `${count} Änderungen`),
      notSaved: "nicht gespeichert",
      unsaved: ({ count }: { count: number }) => (count === 1 ? "1 ungespeicherte Änderung" : `${count} ungespeicherte Änderungen`),
      discard: "Verwerfen",
      save: "Speichern",
      retry: "Erneut versuchen",
      failed: ({ reason }: { reason: string }) => `Nicht gespeichert: ${reason}`,
      discardQuestion: ({ count }: { count: number }) => `${count} Änderungen verwerfen?`,
      leaveQuestion: "Seite ohne Speichern verlassen?",
      lost: ({ count }: { count: number }) => (count === 1 ? "1 Änderung geht verloren." : `${count} Änderungen gehen verloren.`),
      leave: "Verlassen",
    },
  },
});

export type UnsavedMessages = ReturnType<(typeof unsavedMessages)["resolve"]>["t"];

export const useUnsavedMessages = (): (() => UnsavedMessages) => {
  const locale = useLocale();
  return () => unsavedMessages.resolve([locale()]).t;
};

export const checkUnsavedMessages = () => unsavedMessages.check();
