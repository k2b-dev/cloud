import { i18n } from "@k2b/stdlib";
import { useLocale } from "../intl/locale";

/** The words of the v2 form controls (tags, image, colour, rating), resolved from the inherited render locale. */
const controlMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      amountIncoming: "incoming",
      amountOutgoing: "outgoing",
      removeValue: ({ label }: { label: string }) => `Remove ${label}`,
      done: "Done",
      chooseOne: "Choose at least one option.",
      notAnAddress: ({ text }: { text: string }) => `“${text}” is not an e-mail address.`,
      tooManyAddresses: ({ max, left }: { max: number; left: number }) =>
        `This field takes ${max} addresses at most; ${left === 1 ? "1 was" : `${left} were`} not added.`,
      tooManyValues: ({ max, left }: { max: number; left: number }) =>
        `This field takes ${max} values at most; ${left === 1 ? "1 was" : `${left} were`} not added.`,
      addressesAdded: ({ count }: { count: number }) => (count === 1 ? "1 address added." : `${count} addresses added.`),
      addressesRemoved: ({ count }: { count: number }) => (count === 1 ? "1 address removed." : `${count} addresses removed.`),
      chooseImage: "Choose image",
      changeImage: "Change image",
      removeImage: "Remove image",
      noImage: "No image",
      imageFailed: "The image could not be read. Choose another one.",
      pickColor: "Pick a colour",
      customColor: "Custom colour",
      noColor: "No colour",
      colorArea: "Saturation and brightness",
      hue: "Hue",
      colorCode: "Colour code",
      color: ({ value }: { value: string }) => `Colour ${value}`,
      /** A colour of the named data palette (palette.ts). */
      dataColor: ({ color }: { color: string }) =>
        ({
          blue: "Blue",
          emerald: "Emerald",
          violet: "Violet",
          orange: "Orange",
          red: "Red",
          amber: "Amber",
          zinc: "Grey",
          cyan: "Cyan",
          rose: "Rose",
        })[color] ?? color,
      hueValue: ({ degrees }: { degrees: number }) => `${degrees} degrees`,
      areaValue: ({ saturation, brightness }: { saturation: number; brightness: number }) =>
        `Saturation ${saturation} %, brightness ${brightness} %`,
      imageChosen: "Image chosen",
      stars: ({ value, max }: { value: string; max: number }) => `${value} of ${max} stars`,
      listFailed: "The list could not be loaded. Press again to try once more.",
      clearText: "Clear",
      removeChoice: ({ label }: { label: string }) => `Remove: ${label}`,
      valueRemoved: ({ label }: { label: string }) => `${label} removed`,
      valueAdded: ({ label }: { label: string }) => `${label} added`,
      chosenCount: ({ count }: { count: number }) => `${count} selected`,
      nothingFound: "Nothing found",
      pickerFailed: "Not loaded.",
      optionsFailed: "Could not be loaded.",
      firstOnly: ({ count }: { count: number }) => `Only the first ${count}. A more exact search shows others.`,
      typeMore: ({ count }: { count: number }) => (count === 1 ? "Type to search" : `Type at least ${count} characters`),
    },
    de: {
      amountIncoming: "eingehend",
      amountOutgoing: "ausgehend",
      removeValue: ({ label }: { label: string }) => `${label} entfernen`,
      done: "Fertig",
      chooseOne: "Mindestens eine Option auswählen.",
      notAnAddress: ({ text }: { text: string }) => `„${text}“ ist keine E-Mail-Adresse.`,
      tooManyAddresses: ({ max, left }: { max: number; left: number }) =>
        `Dieses Feld nimmt höchstens ${max} Adressen; ${left === 1 ? "1 wurde" : `${left} wurden`} nicht übernommen.`,
      tooManyValues: ({ max, left }: { max: number; left: number }) =>
        `Dieses Feld nimmt höchstens ${max} Werte; ${left === 1 ? "1 wurde" : `${left} wurden`} nicht übernommen.`,
      addressesAdded: ({ count }: { count: number }) => (count === 1 ? "1 Adresse hinzugefügt." : `${count} Adressen hinzugefügt.`),
      addressesRemoved: ({ count }: { count: number }) => (count === 1 ? "1 Adresse entfernt." : `${count} Adressen entfernt.`),
      chooseImage: "Bild wählen",
      changeImage: "Bild ändern",
      removeImage: "Bild entfernen",
      noImage: "Kein Bild",
      imageFailed: "Das Bild ließ sich nicht lesen. Ein anderes Bild auswählen.",
      pickColor: "Farbe wählen",
      customColor: "Eigene Farbe",
      noColor: "Keine Farbe",
      colorArea: "Sättigung und Helligkeit",
      hue: "Farbton",
      colorCode: "Farbcode",
      color: ({ value }: { value: string }) => `Farbe ${value}`,
      dataColor: ({ color }: { color: string }) =>
        ({
          blue: "Blau",
          emerald: "Smaragd",
          violet: "Violett",
          orange: "Orange",
          red: "Rot",
          amber: "Bernstein",
          zinc: "Grau",
          cyan: "Cyan",
          rose: "Rosa",
        })[color] ?? color,
      hueValue: ({ degrees }: { degrees: number }) => `${degrees} Grad`,
      areaValue: ({ saturation, brightness }: { saturation: number; brightness: number }) =>
        `Sättigung ${saturation} %, Helligkeit ${brightness} %`,
      imageChosen: "Bild gewählt",
      stars: ({ value, max }: { value: string; max: number }) => `${value} von ${max} Sternen`,
      listFailed: "Die Liste konnte nicht geladen werden. Zum erneuten Laden noch einmal drücken.",
      clearText: "Leeren",
      removeChoice: ({ label }: { label: string }) => `Entfernen: ${label}`,
      valueRemoved: ({ label }: { label: string }) => `${label} entfernt`,
      valueAdded: ({ label }: { label: string }) => `${label} hinzugefügt`,
      chosenCount: ({ count }: { count: number }) => `${count} ausgewählt`,
      nothingFound: "Nichts gefunden",
      pickerFailed: "Nicht geladen.",
      optionsFailed: "Laden fehlgeschlagen.",
      firstOnly: ({ count }: { count: number }) => `Nur die ersten ${count}. Genauer suchen zeigt andere.`,
      typeMore: ({ count }: { count: number }) => (count === 1 ? "Zum Suchen tippen" : `Mindestens ${count} Zeichen eingeben`),
    },
  },
});

export type ControlMessages = ReturnType<(typeof controlMessages)["resolve"]>["t"];

export const useControlMessages = (): (() => ControlMessages) => {
  const locale = useLocale();
  return () => controlMessages.resolve([locale()]).t;
};

export const checkControlMessages = () => controlMessages.check();
