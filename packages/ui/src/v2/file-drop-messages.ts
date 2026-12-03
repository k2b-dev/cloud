import { i18n } from "@k2b/stdlib";
import { useLocale } from "../intl/locale";

/** The words of `FileDrop` and `FileDropTarget`; out of the shared catalog, so an island without them carries none. */
const fileDropMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      drag: "Drag files here",
      release: "Release to attach",
      or: "or",
      choose: "Choose files",
      failed: "The files could not be loaded.",
    },
    de: {
      drag: "Dateien hierher ziehen",
      release: "Zum Anhängen loslassen",
      or: "oder",
      choose: "Dateien auswählen",
      failed: "Die Dateien konnten nicht geladen werden.",
    },
  },
});

export type FileDropMessages = ReturnType<(typeof fileDropMessages)["resolve"]>["t"];

export const useFileDropMessages = (): (() => FileDropMessages) => {
  const locale = useLocale();
  return () => fileDropMessages.resolve([locale()]).t;
};
