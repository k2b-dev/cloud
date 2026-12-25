import { i18n } from "@k2b/stdlib";

export const colorMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      hint: "Edit any field and the other formats update automatically.",
      colorPicker: "Color Picker",
      contrast: "Contrast",
      onWhite: "On white",
      onBlack: "On black",
      ratio: ({ ratio, grade }: { ratio: string; grade: "AAA" | "AA" | null }) => `${ratio} : 1 · ${grade ?? "small text is hard to read"}`,
      hexDescription: "6-digit hex color code",
      rgbDescription: "Red, Green, Blue — each 0–255",
      hslDescription: "Hue 0–360, Saturation 0–100%, Lightness 0–100%",
      invalidHex: "Invalid HEX format",
      invalidRgb: "Invalid RGB format",
      invalidHsl: "Invalid HSL format",
    },
    de: {
      hint: "Ändere ein Feld und die anderen Formate werden automatisch aktualisiert.",
      colorPicker: "Farbauswahl",
      contrast: "Kontrast",
      onWhite: "Auf Weiß",
      onBlack: "Auf Schwarz",
      ratio: ({ ratio, grade }) => `${ratio} : 1 · ${grade ?? "kleiner Text ist schwer lesbar"}`,
      hexDescription: "6-stelliger Hex-Farbcode",
      rgbDescription: "Rot, Grün und Blau, jeweils 0 bis 255",
      hslDescription: "Farbton 0 bis 360, Sättigung und Helligkeit 0 bis 100 %",
      invalidHex: "Gib einen gültigen HEX-Wert an.",
      invalidRgb: "Gib einen gültigen RGB-Wert an.",
      invalidHsl: "Gib einen gültigen HSL-Wert an.",
    },
  },
});
