import { i18n } from "@k2b/stdlib";

export const photoMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      title: "Edit photo",
      dismiss: "OK",
      openPhoto: "Open photo",
      start: "Open a photo, drop it here, or paste it. It stays in your browser.",
      opening: ({ name }: { name: string }) => `Opening ${name}`,
      oneAtATime: "One photo at a time can be edited, so only the first one is opened.",
      unsupported: ({ name }: { name: string }) => `${name} is not a picture that can be opened here.`,
      damaged: ({ name }: { name: string }) => `${name} could not be read. The file is damaged or is not a picture.`,
      tooLarge: ({ name }: { name: string }) => `${name} is too large to edit here. Make it smaller first.`,
      decoderUnavailable: ({ name }: { name: string }) =>
        `The HEIC decoder for ${name} could not be loaded. Reload the page and try again.`,
      editorUnavailable: "The editor could not be loaded. Check the connection and open the photo again.",
      saveCancelled: "No file was chosen, so nothing was saved.",
      saveFailed: "The file could not be written.",
    },
    de: {
      title: "Foto bearbeiten",
      dismiss: "OK",
      openPhoto: "Foto öffnen",
      start: "Öffne ein Foto, ziehe es hierher oder füge es ein. Es bleibt in deinem Browser.",
      opening: ({ name }) => `${name} wird geöffnet`,
      oneAtATime: "Es lässt sich immer nur ein Foto bearbeiten, deshalb wird nur das erste geöffnet.",
      unsupported: ({ name }) => `${name} ist kein Bild, das sich hier öffnen lässt.`,
      damaged: ({ name }) => `${name} konnte nicht gelesen werden. Die Datei ist beschädigt oder kein Bild.`,
      tooLarge: ({ name }) => `${name} ist zu groß, um es hier zu bearbeiten. Verkleinere es zuerst.`,
      decoderUnavailable: ({ name }) =>
        `Der HEIC-Decoder für ${name} konnte nicht geladen werden. Lade die Seite neu und versuche es noch einmal.`,
      editorUnavailable: "Der Editor konnte nicht geladen werden. Prüfe die Verbindung und öffne das Foto erneut.",
      saveCancelled: "Es wurde keine Datei gewählt, deshalb wurde nichts gespeichert.",
      saveFailed: "Die Datei konnte nicht geschrieben werden.",
    },
  },
});
