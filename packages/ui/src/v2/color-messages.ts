import { i18n } from "@k2b/stdlib";
import { useLocale } from "../intl/locale";

/** One of a few names around the circle, by the nearest direction. */
const nearest = (names: readonly string[], degrees: number) => names[Math.round((degrees * names.length) / 360) % names.length];

/** The words of the picker of a `ColorInput`, which load with it. */
const colorMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      hue: "Hue",
      hueValue: ({ degrees }: { degrees: number }) =>
        `${degrees} degrees, ${nearest(["red", "orange", "yellow", "lime", "green", "turquoise", "cyan", "sky blue", "blue", "violet", "magenta", "pink"], degrees)}`,
      area: "Saturation and brightness",
      areaValue: ({ saturation, brightness }: { saturation: number; brightness: number }) =>
        `Saturation ${saturation} %, brightness ${brightness} %`,
      values: "Colour values",
      showValues: ({ space }: { space: string }) => `Show ${space}`,
      red: "Red",
      green: "Green",
      blue: "Blue",
      saturation: "Saturation",
      lightness: "Lightness",
      opacity: "Opacity",
      percent: ({ value }: { value: number }) => `${value} %`,
      pipette: "Pick from the screen",
      pipetteFailed: "No colour could be picked from the screen.",
      outOfRange: ({ name, max }: { name: string; max: number }) => `${name} goes from 0 to ${max}.`,
      kind: "Solid or gradient",
      solid: "Solid",
      gradient: "Gradient",
      gradientColors: "Colours of the gradient",
      firstColor: "First colour",
      secondColor: "Second colour",
      swapColors: "Swap colours",
      direction: "Direction",
      directionDegrees: "Direction in degrees",
      directionValue: ({ degrees }: { degrees: number }) =>
        `${degrees} degrees, to the ${nearest(["top", "top right", "right", "bottom right", "bottom", "bottom left", "left", "top left"], degrees)}`,
    },
    de: {
      hue: "Farbton",
      hueValue: ({ degrees }: { degrees: number }) =>
        `${degrees} Grad, ${nearest(["Rot", "Orange", "Gelb", "Hellgrün", "Grün", "Türkis", "Cyan", "Himmelblau", "Blau", "Violett", "Magenta", "Pink"], degrees)}`,
      area: "Sättigung und Helligkeit",
      areaValue: ({ saturation, brightness }: { saturation: number; brightness: number }) =>
        `Sättigung ${saturation} %, Helligkeit ${brightness} %`,
      values: "Farbwerte",
      showValues: ({ space }: { space: string }) => `${space} anzeigen`,
      red: "Rot",
      green: "Grün",
      blue: "Blau",
      saturation: "Sättigung",
      lightness: "Helligkeit",
      opacity: "Deckkraft",
      percent: ({ value }: { value: number }) => `${value} %`,
      pipette: "Farbe vom Bildschirm aufnehmen",
      pipetteFailed: "Vom Bildschirm ließ sich keine Farbe aufnehmen.",
      outOfRange: ({ name, max }: { name: string; max: number }) => `${name} geht von 0 bis ${max}.`,
      kind: "Einfarbig oder Verlauf",
      solid: "Einfarbig",
      gradient: "Verlauf",
      gradientColors: "Farben des Verlaufs",
      firstColor: "Erste Farbe",
      secondColor: "Zweite Farbe",
      swapColors: "Farben tauschen",
      direction: "Richtung",
      directionDegrees: "Richtung in Grad",
      directionValue: ({ degrees }: { degrees: number }) =>
        `${degrees} Grad, nach ${nearest(["oben", "rechts oben", "rechts", "rechts unten", "unten", "links unten", "links", "links oben"], degrees)}`,
    },
  },
});

export type ColorMessages = ReturnType<(typeof colorMessages)["resolve"]>["t"];

export const useColorMessages = (): (() => ColorMessages) => {
  const locale = useLocale();
  return () => colorMessages.resolve([locale()]).t;
};

export const checkColorMessages = () => colorMessages.check();
