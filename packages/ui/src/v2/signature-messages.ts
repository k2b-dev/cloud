import { i18n } from "@k2b/stdlib";
import { useLocale } from "../intl/locale";

const messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      title: "Signature",
      sign: "Sign",
      edit: "Edit signature",
      remove: "Remove signature",
      preview: "Your signature",
      type: "Type your name",
      editName: "Edit name",
      name: "Full name",
      apply: "Use name",
      area: "Sign anywhere with a finger or pen",
      guide: "Sign here",
      undo: "Undo last stroke",
      clear: "Clear drawing",
      undone: "Last stroke removed.",
      cleared: "Drawing cleared.",
      tap: "Please draw a line.",
      cancelled: "Drawing interrupted. Please start again.",
      failed: "Could not open. Tap again to retry.",
    },
    de: {
      title: "Unterschrift",
      sign: "Unterschreiben",
      edit: "Unterschrift bearbeiten",
      remove: "Unterschrift entfernen",
      preview: "Ihre Unterschrift",
      type: "Namen eintippen",
      editName: "Namen bearbeiten",
      name: "Vollständiger Name",
      apply: "Namen übernehmen",
      area: "Überall mit dem Finger oder Stift unterschreiben",
      guide: "Hier unterschreiben",
      undo: "Letzten Strich rückgängig machen",
      clear: "Zeichenfläche leeren",
      undone: "Letzter Strich entfernt.",
      cleared: "Zeichnung gelöscht.",
      tap: "Bitte eine Linie zeichnen.",
      cancelled: "Zeichnung unterbrochen. Bitte neu ansetzen.",
      failed: "Öffnen fehlgeschlagen. Zum Wiederholen erneut tippen.",
    },
  },
});
export function useSigningMessages() {
  const locale = useLocale();
  return () => messages.resolve([locale()]).t;
}
