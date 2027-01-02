import { i18n } from "@k2b/stdlib";

/** The words of a note's properties. The names of the kinds are in `lib/property-messages.ts`. */
export const notePropertyMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      properties: "Properties",
      property: "Property",
      addProperty: "Add property",
      empty: "Empty",
      none: "None",
      unknownAccount: "Unknown account",
      moreNotes: ({ count }: { count: number }) =>
        i18n.plural(count, "en", { one: "1 more note", other: `${count.toLocaleString("en")} more notes` }),
      doneOf: ({ done, total }: { done: number; total: number }) => `${done} of ${total}`,
      fillsItself: "Filled in automatically",
      factDetail: "Cloud fills in this value. It cannot be changed here.",
      findPerson: "Find a person",
      findTag: "Find or add a tag",
      findLink: "Find a note or paste an address",
      newTag: "New",
      newAddress: "Address",
      nothingFound: "Nothing found.",
      searchFailed: "The search failed.",
      changeValue: ({ name }: { name: string }) => `Change ${name}`,
      settings: ({ name }: { name: string }) => `${name}: name and kind`,
      unfit: ({ kind }: { kind: string }) => `Does not fit the kind ${kind}`,
      newProperty: "New property",
      name: "Name",
      kind: "Kind",
      everyNote: "Name and kind apply in every note of this notebook.",
      removeHere: "Remove from this note",
      deleteProperty: "Delete property",
      deleteQuestion: ({ name }: { name: string }) => `Delete “${name}”?`,
      deleteDetail: ({ count }: { count: number }) =>
        count === 0
          ? "No note has a value in it."
          : `${i18n.plural(count, "en", { one: "1 note has", other: `${count.toLocaleString("en")} notes have` })} a value in it. The values stay in the text of the notes. They show again when somebody creates a property with this name later.`,
      kindQuestion: ({ name, kind }: { name: string; kind: string }) => `Change “${name}” to ${kind}?`,
      kindDetail: ({ count, kind }: { count: number; kind: string }) =>
        `${i18n.plural(count, "en", { one: "1 note has", other: `${count.toLocaleString("en")} notes have` })} a value that does not fit the kind ${kind}. Such a value stays as it is and is marked.`,
      factKindDetail: ({ count }: { count: number }) =>
        `${i18n.plural(count, "en", { one: "1 note has", other: `${count.toLocaleString("en")} notes have` })} a value in it. Cloud fills in the property from now on. The old values stay in the text of the notes and no longer show.`,
      changeKind: "Change kind",
      delete: "Delete",
      dateExample: "such as 2027-03-11, tomorrow or +14",
      createFailed: "The property was not created.",
      changeFailed: "The property was not changed.",
      deleteFailed: "The property was not deleted.",
      nameInvalid: ({ count }: { count: number }) => `Enter a name with 1 to ${count} characters.`,
      nameTaken: ({ name }: { name: string }) => `This notebook already has a property “${name}”. Choose another name.`,
      countFailed: "The notes with a value could not be counted, so nothing was changed.",
      tryAgain: "Try again.",
      notSaved: ({ names }: { names: string[] }) =>
        `Not saved, because the note cannot be changed any more: ${names.map((name) => `“${name}”`).join(", ")}.`,
      goneWhileTyping: ({ name }: { name: string }) =>
        `“${name}” was deleted in the meantime. Your value is still saved in the text of the note.`,
      goneTitle: "Property deleted",
      gone: ({ name }: { name: string }) => `“${name}” was deleted in the meantime.`,
    },
    de: {
      properties: "Eigenschaften",
      property: "Eigenschaft",
      addProperty: "Eigenschaft hinzufügen",
      empty: "Leer",
      none: "Keine",
      unknownAccount: "Unbekanntes Konto",
      moreNotes: ({ count }) =>
        i18n.plural(count, "de", { one: "1 weitere Notiz", other: `${count.toLocaleString("de")} weitere Notizen` }),
      doneOf: ({ done, total }) => `${done} von ${total}`,
      fillsItself: "Füllt sich von selbst",
      factDetail: "Cloud trägt diesen Wert ein. Er lässt sich hier nicht ändern.",
      findPerson: "Person suchen",
      findTag: "Tag suchen oder anlegen",
      findLink: "Notiz suchen oder Adresse einfügen",
      newTag: "Neu",
      newAddress: "Adresse",
      nothingFound: "Nichts gefunden.",
      searchFailed: "Die Suche ist fehlgeschlagen.",
      changeValue: ({ name }) => `${name} ändern`,
      settings: ({ name }) => `${name}: Name und Art`,
      unfit: ({ kind }) => `Passt nicht zur Art ${kind}`,
      newProperty: "Neue Eigenschaft",
      name: "Name",
      kind: "Art",
      everyNote: "Name und Art gelten in allen Notizen dieses Notizbuchs.",
      removeHere: "Aus dieser Notiz entfernen",
      deleteProperty: "Eigenschaft löschen",
      deleteQuestion: ({ name }) => `„${name}“ löschen?`,
      deleteDetail: ({ count }) =>
        count === 0
          ? "Keine Notiz hat einen Wert darin."
          : `${i18n.plural(count, "de", { one: "1 Notiz hat", other: `${count.toLocaleString("de")} Notizen haben` })} einen Wert darin. Die Werte bleiben im Text der Notizen. Sie erscheinen wieder, wenn jemand später eine Eigenschaft mit diesem Namen anlegt.`,
      kindQuestion: ({ name, kind }) => `„${name}“ in ${kind} ändern?`,
      kindDetail: ({ count, kind }) =>
        `${i18n.plural(count, "de", { one: "1 Notiz hat", other: `${count.toLocaleString("de")} Notizen haben` })} einen Wert, der nicht zur Art ${kind} passt. Ein solcher Wert bleibt, wie er ist, und wird markiert.`,
      factKindDetail: ({ count }) =>
        `${i18n.plural(count, "de", { one: "1 Notiz hat", other: `${count.toLocaleString("de")} Notizen haben` })} einen Wert darin. Ab jetzt trägt Cloud den Wert ein. Die alten Werte bleiben im Text der Notizen und werden nicht mehr gezeigt.`,
      changeKind: "Art ändern",
      delete: "Löschen",
      dateExample: "z. B. 11.3., morgen oder +14",
      createFailed: "Die Eigenschaft wurde nicht angelegt.",
      changeFailed: "Die Eigenschaft wurde nicht geändert.",
      deleteFailed: "Die Eigenschaft wurde nicht gelöscht.",
      nameInvalid: ({ count }) => `Gib einen Namen mit 1 bis ${count} Zeichen ein.`,
      nameTaken: ({ name }) => `Dieses Notizbuch hat schon eine Eigenschaft „${name}“. Wähle einen anderen Namen.`,
      countFailed: "Die Notizen mit einem Wert ließen sich nicht zählen, deshalb wurde nichts geändert.",
      tryAgain: "Versuche es erneut.",
      notSaved: ({ names }) =>
        `Nicht gespeichert, weil sich die Notiz nicht mehr ändern lässt: ${names.map((name) => `„${name}“`).join(", ")}.`,
      goneWhileTyping: ({ name }) => `„${name}“ wurde inzwischen gelöscht. Dein Wert ist trotzdem im Text der Notiz gespeichert.`,
      goneTitle: "Eigenschaft gelöscht",
      gone: ({ name }) => `„${name}“ wurde inzwischen gelöscht.`,
    },
  },
});
