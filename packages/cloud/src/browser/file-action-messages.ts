import { i18n } from "@k2b/stdlib";

// The action and native file picker are available on first paint. The two file dialogs load the rest of their words with their code.
export const fileActionMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      addFiles: "Add files",
      loadingWindow: "Loading the files…",
      cancel: "Cancel",
      tooLargeTogether: ({ limit }: { limit: string }) => `Too large together, up to ${limit}`,
      tooMany: ({ count }: { count: number }) => i18n.plural(count, "en", { one: "At most 1 file", other: `At most ${count} files` }),
      fileTooLarge: ({ name, limit }: { name: string; limit: string }) => `“${name}” is too large, up to ${limit}`,
      saveTo: ({ app }: { app: string }) => `Save to ${app}`,
      saveToAny: "Save to…",
      saveNamedTo: ({ name, app }: { name: string; app: string }) => `Save ${name} to ${app}`,
      saveNamedToAny: ({ name }: { name: string }) => `Save ${name} to…`,
      saveAllTo: ({ app }: { app: string }) => `Save all to ${app}`,
      saveAllToAny: "Save all to…",
      savedOne: ({ name, app }: { name: string; app: string }) => `Saved ${name} to ${app}`,
      savedMany: ({ count, total, app }: { count: number; total: number; app: string }) =>
        count === total ? `Saved ${count} files to ${app}` : `Saved ${count} of ${total} files to ${app}`,
      showIn: ({ app }: { app: string }) => `Show in ${app}`,
    },
    de: {
      addFiles: "Dateien hinzufügen",
      loadingWindow: "Dateien werden geladen …",
      cancel: "Abbrechen",
      tooLargeTogether: ({ limit }) => `Zusammen zu groß, höchstens ${limit}`,
      tooMany: ({ count }) => i18n.plural(count, "de", { one: "Höchstens 1 Datei", other: `Höchstens ${count} Dateien` }),
      fileTooLarge: ({ name, limit }) => `„${name}“ ist zu groß, höchstens ${limit}`,
      saveTo: ({ app }) => `In ${app} speichern`,
      saveToAny: "Speichern in …",
      saveNamedTo: ({ name, app }) => `${name} in ${app} speichern`,
      saveNamedToAny: ({ name }) => `${name} speichern in …`,
      saveAllTo: ({ app }) => `Alle in ${app} speichern`,
      saveAllToAny: "Alle speichern in …",
      savedOne: ({ name, app }) => `${name} in ${app} gespeichert`,
      savedMany: ({ count, total, app }) =>
        count === total ? `${count} Dateien in ${app} gespeichert` : `${count} von ${total} Dateien in ${app} gespeichert`,
      showIn: ({ app }) => `In ${app} zeigen`,
    },
  },
});
