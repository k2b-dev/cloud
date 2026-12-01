import { i18n } from "@k2b/stdlib";

export const corePageMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      help: "Help",
      helpUnavailable: "Help is not currently available.",
      helpTitle: ({ appName }: { appName: string }) => `${appName} help`,
      terms: "Terms of Service",
      privacy: "Privacy Policy",
      imprint: "Imprint",
      legalNotConfigured: ({ title }: { title: string }) =>
        `The ${title} has not been published yet. The operators of this Cloud can tell you more; the imprint names them.`,
    },
    de: {
      help: "Hilfe",
      helpUnavailable: "Die Hilfe ist derzeit nicht verfügbar.",
      helpTitle: ({ appName }) => `${appName}-Hilfe`,
      terms: "Nutzungsbedingungen",
      privacy: "Datenschutzerklärung",
      imprint: "Impressum",
      legalNotConfigured: ({ title }) =>
        `Die Seite „${title}“ ist noch nicht veröffentlicht. Die Betreiber dieser Cloud geben dir Auskunft; das Impressum nennt sie.`,
    },
  },
});
