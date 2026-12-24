import { expect, test } from "bun:test";
import { bindView, blocksText, validateBlocks } from "@k2b/cloud/blocks";
import type { DashboardWidgetSize } from "@k2b/cloud/contracts";
import { CURRENT_WEATHER_LIMIT, currentWeatherAnswer, type PlaceWeather, placesFailedAnswer } from "./current-weather-view";

const place = (index: number, change: Partial<PlaceWeather> = {}): PlaceWeather => ({
  id: `Wthr0${index}`,
  name: `Place ${index}`,
  current: { temperature: 14.4, icon: "partly-cloudy-day", windSpeed: 18, humidity: 72, pressure: 1013 },
  ...change,
});
const context = { appId: "weather", appPrefixes: ["/app/weather"] };
const sizes: DashboardWidgetSize[] = ["small", "medium", "large"];
const blocksOf = (answer: ReturnType<typeof currentWeatherAnswer>) => bindView(answer.view!, []).blocks;

test("every answer stands in its tile, in a result and in a search preview", () => {
  for (const size of sizes) {
    const full = Array.from({ length: CURRENT_WEATHER_LIMIT[size] }, (_, index) => place(index));
    const answers = [
      currentWeatherAnswer(full, 9, { locale: "de", size }),
      currentWeatherAnswer(
        full.map((entry) => ({ ...entry, name: "x".repeat(120), current: null })),
        9,
        { locale: "de", size },
      ),
      currentWeatherAnswer([place(1, { name: "y".repeat(120), today: { low: -9, high: 33 } })], 1, { locale: "en", size }),
      currentWeatherAnswer([], 0, { locale: "en", size }),
      placesFailedAnswer("de"),
    ];
    for (const answer of answers) {
      expect(() => validateBlocks(blocksOf(answer), "widget", { ...context, widgetSize: size })).not.toThrow();
      for (const host of ["result", "preview"] as const) expect(() => validateBlocks(blocksOf(answer), host, context)).not.toThrow();
    }
  }
});

test("one place is the temperature with today's range, and large adds wind, humidity and pressure", () => {
  const hamburg = place(1, { name: "Hamburg", today: { low: 9, high: 16 } });
  const foot = (size: DashboardWidgetSize) => {
    const [block] = blocksOf(currentWeatherAnswer([hamburg], 1, { locale: "de", size }));
    return block?.kind === "Figure" ? block.foot : undefined;
  };
  expect(blocksOf(currentWeatherAnswer([hamburg], 3, { locale: "de", size: "small" }))[0]).toMatchObject({
    kind: "Figure",
    icon: "ti ti-cloud",
    value: "14°",
    text: "Teilweise bewölkt",
    range: { min: -15, max: 35, low: 9, high: 16 },
  });
  expect(foot("medium")).toBe("Hamburg · 9° bis 16°");
  expect(foot("large")).toBe("Hamburg · 9° bis 16° · Wind 18 km/h · Luftfeuchte 72\u00a0% · 1.013 hPa");
  // the tile's head shows the weather, and the note how many of the saved places it shows
  expect(currentWeatherAnswer([hamburg], 3, { locale: "de", size: "small" }).widget).toEqual({ note: "1 von 3", icon: "ti ti-cloud" });
  expect(currentWeatherAnswer([hamburg], 1, { locale: "de", size: "large" }).widget).toEqual({ icon: "ti ti-cloud" });
});

test("several places are rows, and one without data says so", () => {
  const answer = currentWeatherAnswer([place(1, { name: "Hamburg" }), place(2, { name: "Kiel", current: null })], 9, {
    locale: "de",
    size: "medium",
  });
  expect(blocksText(blocksOf(answer), { locale: "de" })).toBe("Hamburg · Teilweise bewölkt · 14°C\nKiel · Keine Daten");
  expect(answer.widget).toEqual({ note: "2 von 9" });
});

test("no saved place, no forecast and unreadable places each say it in one line of the reader's language", () => {
  const text = (answer: ReturnType<typeof currentWeatherAnswer>, locale: string) => blocksText(blocksOf(answer), { locale });
  expect(text(currentWeatherAnswer([], 0, { locale: "de", size: "medium" }), "de")).toBe(
    "Noch keine Orte gespeichert. Füge in Wetter einen Ort hinzu, um hier Vorhersagen zu sehen.",
  );
  expect(text(currentWeatherAnswer([], 0, { locale: "en", size: "small" }), "en")).toBe("No saved locations yet.");
  const kiel = [place(1, { name: "Kiel", current: null })];
  expect(text(currentWeatherAnswer(kiel, 1, { locale: "de", size: "small" }), "de")).toBe("Vorhersage nicht verfügbar · Kiel");
  expect(text(currentWeatherAnswer(kiel, 1, { locale: "de", size: "large" }), "de")).toBe(
    "Vorhersage nicht verfügbar. Für Kiel sind derzeit keine Wetterdaten verfügbar.",
  );
  expect(text(placesFailedAnswer("de"), "de")).toContain("Gespeicherte Orte nicht geladen");
});
