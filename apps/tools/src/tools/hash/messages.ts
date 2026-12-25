import { i18n } from "@k2b/stdlib";

export const hashMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      failed: "Could not calculate the checksums.",
      inputDescription: "The checksums are updated as you type.",
      inputPlaceholder: "Text for the checksum...",
      notCryptographic: "Not cryptographic",
      unavailable:
        "This browser calculates SHA checksums only on a page that is opened with https or on this computer. FNV-1a works everywhere.",
    },
    de: {
      failed: "Die Prüfsummen konnten nicht berechnet werden.",
      inputDescription: "Die Prüfsummen werden während der Eingabe aktualisiert.",
      inputPlaceholder: "Text für die Prüfsumme...",
      notCryptographic: "Nicht kryptografisch",
      unavailable:
        "Dieser Browser berechnet SHA-Prüfsummen nur auf einer Seite, die mit https oder auf diesem Rechner geöffnet ist. FNV-1a geht überall.",
    },
  },
});
