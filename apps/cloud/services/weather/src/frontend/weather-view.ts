import type { GeoProvenance } from "@k2b/cloud/contracts";
import { weatherUiService } from "@k2b/cloud/services/weather/ui";
import type { WeatherDataPayload } from "../contracts";
import { type WeatherMessages, weatherConditionLabel } from "../messages";
import { formatDegrees } from "./degrees";
import { isNight } from "./sun";
import { type WeatherTone, weatherTone } from "./weather-scale";

/** A saved location in the sidebar: its symbol and temperature come from its current weather, if any. */
export type WeatherPlace = { id: string; name: string; state: string | null; icon: string; temperature: string | null };

/**
 * `degrees` and `rainChance` are the plain numbers behind the words, for the day's curve and its rain bars; `tone` is
 * the colour of the sign, `night` whether the sun is down at the place in that hour.
 */
export type WeatherHour = {
  time: string;
  icon: string;
  tone: WeatherTone;
  condition: string;
  temperature: string;
  degrees: number;
  night: boolean;
  rain: string;
  rainChance: number | null;
};
/** `low` and `high` are the plain numbers behind `lowText` and `highText`, for the week's bars on one scale. */
export type WeatherDay = {
  day: string;
  icon: string;
  tone: WeatherTone;
  condition: string;
  range: string;
  low: number;
  high: number;
  lowText: string;
  highText: string;
  rain: string;
  rainChance: number | null;
  sunshine: string;
};

/** One thing that stands out today: rain that becomes likely, or strong gusts. */
export type WeatherAlert = { kind: "rain" | "gusts"; text: string };

/** The weather of the open location, every value already in the reader's words and numbers. */
export type WeatherNow = {
  icon: string;
  tone: WeatherTone;
  condition: string;
  temperature: string;
  /** The plain number behind `temperature`, for its colour. */
  degrees: number;
  station: string;
  humidity: string;
  clouds: string;
  wind: string;
  rain: string;
  pressure: string;
  dewPoint: string;
  visibility: string;
  sunshine: string;
  /** Today's lowest and highest temperature from the daily forecast; null without one. */
  today: { low: string; high: string } | null;
  /**
   * What stands out in the next hours, each one short statement with its kind (the sign it stands with): rain likely
   * from an hour on, strong gusts. Empty on an ordinary day, so the hero stays quiet.
   */
  alerts: WeatherAlert[];
  hourly: WeatherHour[];
  daily: WeatherDay[];
};

export type WeatherOpen = { id: string; name: string; state: string | null; lat: number; lon: number; geoapify: boolean };

/** A place the geo search found. */
export type GeoResult = { name: string; lat: number; lon: number; country?: string; state?: string; provenance: GeoProvenance };

const TIME_ZONE = "Europe/Berlin";
/** From this chance on an hour counts as rainy: more likely than not. */
const RAIN_LIKELY = 50;
/** Gusts from this speed on stand out: the lowest gust level the DWD warns about (Windböen, 50 km/h). */
const GUSTS_NOTABLE = 50;

const calendarDate = (value: Date): string => {
  const parts = new Intl.DateTimeFormat("en", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(
    value,
  );
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((entry) => entry.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
};

const nextDate = (date: string): string => {
  const next = new Date(`${date}T12:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString().slice(0, 10);
};

/** Formats numbers, dates and words of one request; the server hands the screen only text. */
export const weatherFormat = (locale: string, t: WeatherMessages, now: Date) => {
  const number = (value: number, digits = 0) => new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(value);
  const percent = (value: number) => new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 }).format(value / 100);
  const degrees = (value: number) => formatDegrees(locale, value);
  const missing = "–";
  const today = calendarDate(now);
  const day = (date: string) =>
    date === today
      ? t.today
      : date === nextDate(today)
        ? t.tomorrow
        : new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${date}T12:00:00Z`));
  const hour = (timestamp: string, first: boolean) =>
    first
      ? t.now
      : new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", timeZone: TIME_ZONE }).format(new Date(timestamp));

  const place = (
    location: { id: string; name: string; state: string | null },
    data: WeatherDataPayload | null | undefined,
  ): WeatherPlace => ({
    id: location.id,
    name: location.name,
    state: location.state,
    icon: data ? weatherUiService.getTablerIcon(data.current.icon) : "map-pin",
    temperature: data ? degrees(data.current.temperature) : null,
  });

  /** The weather of a place; its latitude and longitude say which hours lie in the dark. */
  const weather = (data: WeatherDataPayload, place: { lat: number; lon: number }): WeatherNow => {
    const { current } = data;
    const firstDay = data.daily[0];
    const rainy = data.hourly.findIndex((entry) => (entry.precipitationProbability ?? 0) >= RAIN_LIKELY);
    const rainHour = data.hourly[rainy];
    const alerts: WeatherAlert[] = [
      ...(rainHour
        ? [
            {
              kind: "rain" as const,
              text: t.rainFrom({
                time: hour(rainHour.timestamp, rainy === 0),
                chance: percent(rainHour.precipitationProbability ?? 0),
              }),
            },
          ]
        : []),
      ...(current.windGust != null && current.windGust >= GUSTS_NOTABLE
        ? [{ kind: "gusts" as const, text: t.gustsUpTo({ speed: `${number(current.windGust)} km/h` }) }]
        : []),
    ];
    return {
      icon: weatherUiService.getTablerIcon(current.icon),
      tone: weatherTone(current.icon),
      condition: weatherConditionLabel(current.icon, t),
      temperature: degrees(current.temperature),
      degrees: current.temperature,
      station: current.stationName,
      humidity: current.humidity == null ? missing : percent(current.humidity),
      clouds: percent(current.cloudCover),
      wind: `${number(current.windSpeed)} km/h`,
      rain: `${number(current.precipitation, 1)} mm`,
      pressure: current.pressure == null ? missing : `${number(current.pressure)} hPa`,
      dewPoint: current.dewPoint == null ? missing : degrees(current.dewPoint),
      visibility: current.visibility == null ? missing : `${number(current.visibility / 1000, 1)} km`,
      sunshine: current.sunshine == null ? missing : `${number(current.sunshine)} min`,
      today: firstDay ? { low: degrees(firstDay.tempMin), high: degrees(firstDay.tempMax) } : null,
      alerts,
      hourly: data.hourly.map((entry, index) => ({
        time: hour(entry.timestamp, index === 0),
        icon: weatherUiService.getTablerIcon(entry.icon),
        tone: weatherTone(entry.icon),
        condition: weatherConditionLabel(entry.icon, t),
        temperature: degrees(entry.temperature),
        degrees: entry.temperature,
        // the sun says when it is dark: the forecast names night only for clear and partly cloudy hours
        night: isNight(place.lat, place.lon, new Date(entry.timestamp)),
        rain: entry.precipitationProbability ? percent(entry.precipitationProbability) : missing,
        rainChance: entry.precipitationProbability || null,
      })),
      daily: data.daily.map((entry) => ({
        day: day(entry.date),
        icon: weatherUiService.getTablerIcon(entry.icon),
        tone: weatherTone(entry.icon),
        condition: weatherConditionLabel(entry.icon, t),
        range: `${degrees(entry.tempMin)} / ${degrees(entry.tempMax)}`,
        low: entry.tempMin,
        high: entry.tempMax,
        lowText: degrees(entry.tempMin),
        highText: degrees(entry.tempMax),
        rain: entry.precipitationProbability ? percent(entry.precipitationProbability) : missing,
        rainChance: entry.precipitationProbability || null,
        sunshine: `${number(entry.sunshine / 60, 1)} h`,
      })),
    };
  };

  return { place, weather };
};
