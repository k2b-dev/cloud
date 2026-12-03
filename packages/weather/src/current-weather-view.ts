import type { CapabilityResult, DashboardWidgetSize } from "@k2b/cloud/contracts";
import { type WeatherMessages, weatherConditionLabel, weatherMessages } from "./messages";

/** Saved places the answer shows: one fits the small tile, two the medium one, seven the large one and every other caller. */
export const CURRENT_WEATHER_LIMIT: Readonly<Record<DashboardWidgetSize, number>> = { small: 1, medium: 2, large: 7 };

const ICON_MAP: Record<string, string> = {
  "clear-day": "ti ti-sun",
  "clear-night": "ti ti-moon",
  // the condition says "partly cloudy" in words; Tabler has no outline cloud with a sun or moon
  "partly-cloudy-day": "ti ti-cloud",
  "partly-cloudy-night": "ti ti-cloud",
  cloudy: "ti ti-cloud",
  fog: "ti ti-mist",
  rain: "ti ti-cloud-rain",
  sleet: "ti ti-cloud-rain",
  snow: "ti ti-snowflake",
  wind: "ti ti-wind",
  thunderstorm: "ti ti-bolt",
  hail: "ti ti-cloud-rain",
};

/** One saved place with its weather now; `null` while the provider does not answer. */
export type PlaceWeather = {
  id: string;
  name: string;
  current: { temperature: number; icon: string; windSpeed: number; humidity: number | null; pressure: number | null } | null;
  /** Today's low and high, known when the answer is about one place. */
  today?: { low: number; high: number };
};
type Answer = Pick<CapabilityResult<unknown>, "view" | "widget">;
type Block = NonNullable<Answer["view"]>["blocks"][number];

const signOf = (icon: string): string => ICON_MAP[icon] ?? "ti ti-cloud";
/** A condition begins its own line. */
const lineOf = (words: string, locale: string): string => words.charAt(0).toLocaleUpperCase(locale) + words.slice(1);
const quiet = (words: string): Block => ({ kind: "List", items: [], row: { id: ["id"], title: ["title"] }, empty: words.slice(0, 200) });
const answer = (block: Block, widget: NonNullable<Answer["widget"]> = {}): Answer => ({ view: { version: 1, blocks: [block] }, widget });

/** Without a saved place; a small tile has room for the first sentence only. */
const emptyWords = (t: WeatherMessages, size: DashboardWidgetSize | undefined): string =>
  size === "small" ? `${t.widgetNoLocations}.` : `${t.widgetNoLocations}. ${t.widgetNoLocationsHint}.`;

/** One place: the temperature as the one figure, with today's low and high on the scale of every temperature. */
const onePlace = (place: PlaceWeather, size: DashboardWidgetSize | undefined, locale: string, t: WeatherMessages): Block => {
  if (!place.current)
    return quiet(
      size === "small"
        ? `${t.widgetForecastUnavailable} · ${place.name}`
        : `${t.widgetForecastUnavailable}. ${t.widgetProviderFailed({ name: place.name })}.`,
    );
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  const percent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 });
  const { current, today } = place;
  const range = today
    ? t.widgetTodayRange({ name: place.name, low: number.format(today.low), high: number.format(today.high) })
    : place.name;
  const facts =
    size === "small" || size === "medium"
      ? []
      : [
          `${t.widgetWind} ${number.format(current.windSpeed)} km/h`,
          ...(current.humidity === null ? [] : [`${t.widgetHumidity} ${percent.format(current.humidity / 100)}`]),
          ...(current.pressure === null ? [] : [`${number.format(current.pressure)} hPa`]),
        ];
  return {
    kind: "Figure",
    icon: signOf(current.icon),
    value: `${number.format(current.temperature)}°`,
    text: lineOf(weatherConditionLabel(current.icon, t), locale),
    ...(today
      ? {
          range: {
            min: -15,
            max: 35,
            low: today.low,
            high: today.high,
            label: range.slice(0, 200),
            // blue when freezing, green when mild, amber when hot
            stops: [
              { at: -15, color: "#1d4ed8" },
              { at: 0, color: "#0369a1" },
              { at: 12, color: "#0f766e" },
              { at: 22, color: "#15803d" },
              { at: 35, color: "#b45309" },
            ],
          },
        }
      : {}),
    foot: [range, ...facts].join(" · ").slice(0, 200),
  };
};

/** Saved places as rows: the sign and name, the condition under it and the temperature after it. */
const places = (entries: readonly PlaceWeather[], locale: string, t: WeatherMessages): Block => {
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  return {
    kind: "List",
    items: entries.map(({ id, name, current }) => ({
      id,
      name,
      condition: lineOf(current ? weatherConditionLabel(current.icon, t) : t.widgetNoData, locale),
      ...(current ? { temperature: `${number.format(current.temperature)}°C` } : {}),
      sign: current ? signOf(current.icon) : "ti ti-cloud-off",
    })),
    row: { id: ["id"], title: ["name"], subtitle: ["condition"], meta: ["temperature"], icon: ["sign"] },
  };
};

/** The weather at a person's saved places, as many as the caller has room for; `total` counts all they saved. */
export const currentWeatherAnswer = (
  entries: readonly PlaceWeather[],
  total: number,
  options: { locale: string | undefined; size: DashboardWidgetSize | undefined },
): Answer => {
  const { locale, t } = weatherMessages.resolve(options.locale ? [options.locale] : []);
  if (!entries.length) return answer(quiet(emptyWords(t, options.size)));
  const note = total > entries.length ? { note: t.widgetCount({ shown: entries.length, total }) } : {};
  const only = entries.length === 1 ? entries[0]! : undefined;
  if (!only) return answer(places(entries, locale, t), note);
  return answer(onePlace(only, options.size, locale, t), { ...note, ...(only.current ? { icon: signOf(only.current.icon) } : {}) });
};

/** A tile whose saved places could not be read says so in its own words. */
export const placesFailedAnswer = (locale: string | undefined): Answer => {
  const { t } = weatherMessages.resolve(locale ? [locale] : []);
  return answer({ kind: "Status", items: [{ tone: "error", text: t.widgetLocationsFailed }] });
};
