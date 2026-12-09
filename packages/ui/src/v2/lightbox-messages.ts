import { i18n } from "@k2b/stdlib";
import { useLocale } from "../intl/locale";

/** The words of the Lightbox's shell, for a frame that could not load; resolved from the inherited render locale. */
const lightboxShellMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: { failed: "The preview could not be opened.", close: "Close" },
    de: { failed: "Die Vorschau ließ sich nicht öffnen.", close: "Schließen" },
  },
});

export type LightboxShellMessages = ReturnType<(typeof lightboxShellMessages)["resolve"]>["t"];

export const useLightboxShellMessages = (): (() => LightboxShellMessages) => {
  const locale = useLocale();
  return () => lightboxShellMessages.resolve([locale()]).t;
};

export const checkLightboxShellMessages = () => lightboxShellMessages.check();
