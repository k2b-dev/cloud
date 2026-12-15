import { i18n } from "@k2b/stdlib";

type Name = { name: string };

/** The words of an owner's page before it has Code (mockup cloud-dev/code-ueberall v4, `emptyPage`). */
export const codeProjectEmptyMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      title: ({ name }: Name) => `No Code for ${name} yet.`,
      create: "Create",
      createWith: ({ name }: Name) => `Create with ${name}`,
      suggestionsLabel: "Suggestions",
      suggestion: ({ text }: { text: string }) => `“${text}”`,
      suggestionCopied: ({ name }: Name) => `Suggestion copied, paste it for ${name}`,
      suggestionCopyFailed: "The suggestion could not be copied.",
      writeYourself: "Rather write it yourself?",
      writeYourselfEnd: "creates a folder with an example.",
      copyCommand: "Copy the whole command",
      commandCopied: "Command copied",
      commandCopyFailed: "The command could not be copied.",
    },
    de: {
      title: ({ name }) => `Noch kein Code für ${name}.`,
      create: "Anlegen",
      createWith: ({ name }) => `Anlegen mit ${name}`,
      suggestionsLabel: "Vorschläge",
      suggestion: ({ text }) => `„${text}“`,
      suggestionCopied: ({ name }) => `Vorschlag kopiert. Jetzt bei ${name} einfügen.`,
      suggestionCopyFailed: "Der Vorschlag ließ sich nicht kopieren.",
      writeYourself: "Lieber selbst schreiben?",
      writeYourselfEnd: "legt einen Ordner mit Beispiel an.",
      copyCommand: "Ganzen Befehl kopieren",
      commandCopied: "Befehl kopiert",
      commandCopyFailed: "Der Befehl ließ sich nicht kopieren.",
    },
  },
});
