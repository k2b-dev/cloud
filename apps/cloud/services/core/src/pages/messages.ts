import { i18n } from "@k2b/stdlib";

export const corePageMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      terms: "Terms of Service",
      privacy: "Privacy Policy",
      imprint: "Imprint",
      legalNotConfigured: ({ title }: { title: string }) =>
        `The ${title} has not been published yet. The operators of this Cloud can tell you more; the imprint names them.`,
    },
    de: {
      terms: "Nutzungsbedingungen",
      privacy: "Datenschutzerklärung",
      imprint: "Impressum",
      legalNotConfigured: ({ title }) =>
        `Die Seite „${title}“ ist noch nicht veröffentlicht. Die Betreiber dieser Cloud geben dir Auskunft; das Impressum nennt sie.`,
    },
  },
});
