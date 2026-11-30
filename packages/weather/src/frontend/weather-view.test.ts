import { describe, expect, test } from "bun:test";
import type { WeatherDataPayload } from "../contracts";
import { weatherMessages } from "../messages";
import { weatherFormat } from "./weather-view";

// An invented afternoon: the hero's facts come only from the forecast the provider gave.
const now = new Date("2026-11-26T13:30:00.000Z");
const hourly = (chances: (number | null)[]): WeatherDataPayload["hourly"] =>
  chances.map((chance, index) => ({
    timestamp: new Date(Date.UTC(2026, 10, 26, 13 + index)).toISOString(),
    temperature: 8 - index * 0.5,
    icon: "cloudy",
    precipitation: 0,
    precipitationProbability: chance,
    windSpeed: 10,
    cloudCover: 80,
  }));
const data = (overrides: { chances?: (number | null)[]; gust?: number | null; daily?: boolean } = {}): WeatherDataPayload => ({
  current: {
    temperature: 8.4,
    icon: "cloudy",
    cloudCover: 85,
    windSpeed: 17,
    windGust: overrides.gust ?? null,
    windDirection: 220,
    humidity: 78,
    precipitation: 0,
    pressure: 1009,
    visibility: 18_500,
    dewPoint: 4.8,
    sunshine: 0,
    stationName: "Ulm-Mähringen",
    timestamp: now.toISOString(),
  },
  hourly: hourly(overrides.chances ?? [0, 10, 30, 60, 80]),
  daily:
    overrides.daily === false
      ? []
      : [{ date: "2026-11-26", icon: "rain", tempMin: 2.9, tempMax: 9.1, precipitation: 3.2, precipitationProbability: 80, sunshine: 24 }],
});

/** Ulm, where the invented afternoon happens. */
const ULM = { lat: 48.4, lon: 9.99 };
const plain = (alerts: { kind: string; text: string }[]) =>
  alerts.map(({ kind, text }) => `${kind}: ${text.replace(/[\u00a0\u202f]/g, " ")}`);

describe("the weather of a location in the reader's words", () => {
  const { t } = weatherMessages.resolve(["de"]);
  const format = weatherFormat("de", t, now);

  test("says from which hour rain is more likely than not, and today's low and high", () => {
    const weather = format.weather(data(), ULM);
    expect(plain(weather.alerts)).toEqual(["rain: Regen ab 17:00 · 60 %"]);
    expect(weather.today).toEqual({ low: "2,9°", high: "9,1°" });
    expect(weather.hourly.map((hour) => hour.rainChance)).toEqual([null, 10, 30, 60, 80]);
    expect(weather.hourly[0]).toMatchObject({ time: "Jetzt", degrees: 8, rain: "–" });
  });

  test("carries the numbers and kinds behind the words: a day's low and high, a sign's tone, the night", () => {
    const rainy = data();
    // a rainy evening: the provider sends no night sign for rain, the sun sets in Ulm about 15:30 UTC in late November
    rainy.hourly[4]!.icon = "rain";
    const weather = format.weather(rainy, ULM);
    expect(weather).toMatchObject({ tone: "plain", degrees: 8.4 });
    expect(weather.daily[0]).toMatchObject({ tone: "rain", low: 2.9, high: 9.1, lowText: "2,9°", highText: "9,1°" });
    // 13:00 … 17:00 UTC: day until 15:00, night from 16:00, the rainy hour included
    expect(weather.hourly.map((hour) => hour.night)).toEqual([false, false, false, true, true]);
  });

  test("stays quiet on an ordinary day without a daily forecast", () => {
    const weather = format.weather(data({ chances: [0, 20, 40, null], gust: 49, daily: false }), ULM);
    expect(weather.alerts).toEqual([]);
    expect(weather.today).toBeNull();
  });

  test("names rain that is likely now and gusts from the DWD's lowest warning level", () => {
    expect(plain(format.weather(data({ chances: [50, 90], gust: 50 }), ULM).alerts)).toEqual([
      "rain: Regen ab Jetzt · 50 %",
      "gusts: Böen bis 50 km/h",
    ]);
  });
});
