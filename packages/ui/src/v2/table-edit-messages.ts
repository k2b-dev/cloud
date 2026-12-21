import { i18n } from "@k2b/stdlib";
import { useLocale } from "../intl/locale";

const catalog = /* @__PURE__ */ i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      edit: ({ field }: { field: string }) => `Edit ${field}`,
      row: "Edit row",
      fields: "Editable fields",
      hint: "Double-click or press Enter to edit",
      readOnly: "Read only",
      empty: "Empty",
      invalidStoredNumber: "The stored number cannot be edited exactly.",
      invalidNumber: "Enter a number without thousands separators.",
      invalidScale: ({ places }: { places: number }) =>
        places === 0 ? "Enter a whole number." : places === 1 ? "Use at most one decimal place." : `Use at most ${places} decimal places.`,
      outOfRange: "The amount is too large to save exactly.",
      invalidDate: "Choose a valid date.",
      invalidOption: "Choose an available option.",
      conflict: "This row has changed. Your draft was not saved.",
      notSaved: "The change was not saved.",
      current: ({ value }: { value: string }) => `Current value: ${value}`,
      unknown: "The result is unknown. Reload the row before editing again.",
      leave: "Save or discard this draft first.",
      discard: "Discard",
      save: "Save",
      loading: "Loading editor…",
      failed: "Could not load the editor.",
      saving: "Saving…",
      retry: "Try again",
      copy: "Copy draft",
      copied: "Draft copied.",
      copyFailed: "Copy failed. Select and copy the draft in the field.",
    },
    de: {
      edit: ({ field }) => `${field} bearbeiten`,
      row: "Zeile bearbeiten",
      fields: "Bearbeitbare Felder",
      hint: "Doppelklick oder Enter zum Bearbeiten",
      readOnly: "Schreibgeschützt",
      empty: "Leer",
      invalidStoredNumber: "Der gespeicherte Wert lässt sich nicht exakt bearbeiten.",
      invalidNumber: "Gib eine Zahl ohne Tausendertrennzeichen ein.",
      invalidScale: ({ places }) =>
        places === 0
          ? "Gib eine ganze Zahl ein."
          : places === 1
            ? "Höchstens eine Nachkommastelle."
            : `Höchstens ${places} Nachkommastellen.`,
      outOfRange: "Der Wert ist zu groß, um ihn exakt zu speichern.",
      invalidDate: "Wähle ein gültiges Datum.",
      invalidOption: "Wähle eine verfügbare Option.",
      conflict: "Diese Zeile wurde inzwischen geändert. Dein Entwurf wurde nicht gespeichert.",
      notSaved: "Die Änderung wurde nicht gespeichert.",
      current: ({ value }) => `Aktueller Wert: ${value}`,
      unknown: "Der Speicherausgang ist unklar. Lade die Zeile vor der nächsten Änderung neu.",
      leave: "Erst den Entwurf speichern oder verwerfen.",
      discard: "Verwerfen",
      save: "Speichern",
      loading: "Editor wird geladen…",
      failed: "Der Editor konnte nicht geladen werden.",
      saving: "Wird gespeichert …",
      retry: "Erneut versuchen",
      copy: "Entwurf kopieren",
      copied: "Entwurf kopiert.",
      copyFailed: "Kopieren fehlgeschlagen. Markiere und kopiere den Entwurf im Feld.",
    },
  },
});

export function useEditMessages() {
  const locale = useLocale();
  return () => catalog.resolve([locale()]).t;
}
