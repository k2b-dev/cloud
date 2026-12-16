import { i18n } from "@k2b/stdlib";
import { useLocale } from "../intl/locale";

const mapViewMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      mapLabel: "Map",
      summary: ({ count }: { count: number }) => `Map with ${count} ${count === 1 ? "place" : "places"}`,
      pins: "Places on the map",
      zoomIn: "Zoom in",
      zoomOut: "Zoom out",
      locate: "Show my location",
      loading: "Loading map …",
      error: "Map image did not load. The pins stay.",
      errorShort: "Map image did not load",
      retry: "Try again",
      reload: "Reload page",
      noWebgl: "This browser cannot show the map image. The pins stay.",
      noWebglShort: "No map image in this browser",
      ownLocation: "Your location",
      canvasTitle: "Map. Arrow keys move it.",
      gestureWindows: "Use Ctrl + scroll to zoom the map",
      gestureMac: "Use ⌘ + scroll to zoom the map",
      gestureMobile: "Use two fingers to move the map",
    },
    de: {
      mapLabel: "Karte",
      summary: ({ count }) => `Karte mit ${count} ${count === 1 ? "Ort" : "Orten"}`,
      pins: "Orte auf der Karte",
      zoomIn: "Vergrößern",
      zoomOut: "Verkleinern",
      locate: "Ich bin hier",
      loading: "Karte lädt …",
      error: "Kartenbild nicht geladen, die Pins bleiben.",
      errorShort: "Kartenbild nicht geladen",
      retry: "Erneut versuchen",
      reload: "Seite neu laden",
      noWebgl: "Dieser Browser kann das Kartenbild nicht zeigen, die Pins bleiben.",
      noWebglShort: "Kein Kartenbild in diesem Browser",
      ownLocation: "Eigener Standort",
      canvasTitle: "Karte. Pfeiltasten verschieben sie.",
      gestureWindows: "Strg + Scrollen zoomt die Karte",
      gestureMac: "⌘ + Scrollen zoomt die Karte",
      gestureMobile: "Mit zwei Fingern verschieben",
    },
  },
});
export const useMapViewMessages = () => {
  const locale = useLocale();
  return () => mapViewMessages.resolve([locale()]).t;
};
export const checkMapViewMessages = () => mapViewMessages.check();
