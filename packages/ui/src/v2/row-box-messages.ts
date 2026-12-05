import { i18n } from "@k2b/stdlib";
import { useLocale } from "../intl/locale";

/** The words of RowBox. They live apart from the shared catalog, so a page without it carries none of them. */
const rowBoxMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      row: "Row",
      add: ({ name }: { name: string }) => `Add ${name}`,
      removed: ({ name }: { name: string }) => `${name} removed`,
      empty: "No rows yet.",
      actions: ({ name }: { name: string }) => `More actions, ${name}`,
      moveUp: "Move up",
      moveDown: "Move down",
      remove: "Remove",
      grip: "Drag, or Alt+↑/↓",
      place: ({ name, total }: { name: string; total: number }) => `${name} of ${total}`,
    },
    de: {
      row: "Zeile",
      add: ({ name }) => `${name} hinzufügen`,
      removed: ({ name }) => `${name} entfernt`,
      empty: "Noch keine Zeile.",
      actions: ({ name }) => `Weitere Aktionen, ${name}`,
      moveUp: "Nach oben",
      moveDown: "Nach unten",
      remove: "Entfernen",
      grip: "Ziehen oder Alt+↑/↓",
      place: ({ name, total }) => `${name} von ${total}`,
    },
  },
});

export type RowBoxMessages = ReturnType<(typeof rowBoxMessages)["resolve"]>["t"];

export const useRowBoxMessages = (): (() => RowBoxMessages) => {
  const locale = useLocale();
  return () => rowBoxMessages.resolve([locale()]).t;
};

export const checkRowBoxMessages = () => rowBoxMessages.check();
