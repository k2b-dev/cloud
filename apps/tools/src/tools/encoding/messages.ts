import { i18n } from "@k2b/stdlib";

export const encodingMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      encode: "Encode",
      decode: "Decode",
      inputTextLabel: "Input Text",
      formatInputLabel: ({ format }: { format: string }) => `${format} Input`,
      encodeDescription: "Plain text that will be converted to the selected format.",
      decodeDescription: ({ format }: { format: string }) => `Paste ${format} encoded data to decode back to plain text.`,
      encodePlaceholder: "Text to encode...",
      decodePlaceholder: "Encoded data to decode...",
      formatOutputLabel: ({ format }: { format: string }) => `${format} Output`,
      decodedText: "Decoded Text",
      invalidInput: ({ format }: { format: string }) => `This is not valid ${format}.`,
      notText: "The decoded data is not text.",
    },
    de: {
      encode: "Kodieren",
      decode: "Dekodieren",
      inputTextLabel: "Eingabetext",
      formatInputLabel: ({ format }) => `${format}-Eingabe`,
      encodeDescription: "Klartext, der in das gewählte Format umgewandelt wird.",
      decodeDescription: ({ format }) => `Füge ${format}-kodierte Daten ein, um sie wieder in Klartext umzuwandeln.`,
      encodePlaceholder: "Text zum Kodieren...",
      decodePlaceholder: "Kodierte Daten zum Dekodieren...",
      formatOutputLabel: ({ format }) => `${format}-Ausgabe`,
      decodedText: "Dekodierter Text",
      invalidInput: ({ format }) => `Das ist kein gültiges ${format}.`,
      notText: "Die dekodierten Daten sind kein Text.",
    },
  },
});
