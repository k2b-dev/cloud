import type { DashboardWidgetSize, WidgetBlock, WidgetListItem, WidgetResponse } from "@k2b/cloud/contracts";
import { type AuthContext, auth, getLocale, getUserBackedActor, getWidgetRequest } from "@k2b/cloud/server";
import { logger, weatherService } from "@k2b/cloud/services";
import { type Context, Hono } from "hono";
import { type WeatherMessages, weatherConditionLabel, weatherMessages } from "../messages";

const log = logger("weather");

/**
 * Weather widget — the saved locations of the current user, fresh forecast
 * each, as many as the widget's size holds: one in small, two in medium,
 * seven in large.
 *
 * Composition:
 *   - 0 locations → hero with "Add a location" hint
 *   - 1 shown     → hero (big icon + temp + city), in large with pills (wind/humid/hPa)
 *   - 2-7 shown   → list (one row per location with weather icon, temp, condition)
 *
 * Status: 200 always (with appropriate empty-state body), 403 when not signed in.
 */
const LOCATION_LIMIT = { small: 1, medium: 2, large: 7 } as const;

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

const iconFor = (icon: string, t: WeatherMessages) => ({
  ti: ICON_MAP[icon] ?? "ti ti-cloud",
  verbal: weatherConditionLabel(icon, t),
});

export const weatherWidgetUnavailableBody = (locale: string, message?: string): WidgetResponse => {
  const { t } = weatherMessages.resolve([locale]);
  return {
    title: t.appName,
    icon: "ti ti-cloud",
    href: "/app/weather",
    blocks: [
      {
        kind: "status",
        tone: "error",
        title: t.widgetUnavailable,
        message: message ?? t.widgetLocationsFailed,
        icon: "ti ti-alert-circle",
        grow: true,
      },
    ],
  };
};

/** A small widget has room for the empty state's title only; the header leads to Weather, where a place is added. */
export const weatherWidgetEmptyBody = (locale: string, size: DashboardWidgetSize): WidgetResponse => {
  const { t } = weatherMessages.resolve([locale]);
  return {
    title: t.appName,
    icon: "ti ti-cloud",
    href: "/app/weather",
    blocks: [
      {
        kind: "hero",
        icon: "ti ti-map-pin-plus",
        tone: "blue",
        title: t.widgetNoLocations,
        subtitle: size === "small" ? undefined : t.widgetNoLocationsHint,
      },
    ],
  };
};

export const currentWeatherWidgetHandler = async (c: Context<AuthContext>) => {
  const { locale, t } = weatherMessages.resolve([getLocale(c)]);
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  const percent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 });
  const user = getUserBackedActor(c);
  if (!user) return c.body(null, 403);

  let locations: Awaited<ReturnType<typeof weatherService.location.saved.list>>["items"];
  try {
    ({ items: locations } = await weatherService.location.saved.list({ userId: user.id }));
  } catch (error) {
    log.warn("Weather widget locations failed", {
      userId: user.id,
      error: error instanceof Error ? error.message : String(error),
    });
    return c.json(weatherWidgetUnavailableBody(locale));
  }

  const { size } = getWidgetRequest(c);
  if (locations.length === 0) {
    return c.json(weatherWidgetEmptyBody(locale, size));
  }

  const limit = LOCATION_LIMIT[size];
  const capped = locations.slice(0, limit);
  const more = locations.length > limit ? t.widgetCount({ shown: limit, total: locations.length }) : undefined;
  const forecasts = await Promise.all(
    capped.map(async (loc) => {
      try {
        // one place shows today's low and high too: the full forecast (cached like the current weather) holds them
        if (capped.length === 1) {
          const full = await weatherService.forecast.get({ lat: String(loc.lat), lon: String(loc.lon) });
          return { loc, data: full?.current ?? null, today: full?.daily[0] };
        }
        return {
          loc,
          data: await weatherService.forecast.current.get({
            lat: String(loc.lat),
            lon: String(loc.lon),
          }),
          today: undefined,
        };
      } catch (error) {
        log.warn("Weather widget forecast failed", {
          locationId: loc.id,
          error: error instanceof Error ? error.message : String(error),
        });
        return { loc, data: null, today: undefined };
      }
    }),
  );

  // Single location shown → hero, with pills only where the large frame has room.
  if (forecasts.length === 1) {
    const entry = forecasts[0]!;
    if (!entry.data) {
      const body: WidgetResponse = {
        title: t.appName,
        icon: "ti ti-cloud",
        href: "/app/weather",
        meta: more,
        blocks: [
          {
            kind: "hero",
            icon: "ti ti-cloud-off",
            title: t.widgetForecastUnavailable,
            // A small frame names the place only.
            subtitle: size === "small" ? entry.loc.name : t.widgetProviderFailed({ name: entry.loc.name }),
          },
        ],
      };
      return c.json(body);
    }
    const ic = iconFor(entry.data.icon, t);
    const today = entry.today;
    const range = today
      ? t.widgetTodayRange({ name: entry.loc.name, low: number.format(today.tempMin), high: number.format(today.tempMax) })
      : undefined;
    const blocks: WidgetBlock[] = [
      {
        kind: "figure",
        icon: ic.ti,
        value: `${number.format(entry.data.temperature)}°`,
        text: ic.verbal,
        // today's low and high on the one scale of every temperature: blue when freezing, green when mild, amber when hot
        ...(today && range
          ? {
              range: {
                min: -15,
                max: 35,
                low: today.tempMin,
                high: today.tempMax,
                label: range,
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
        foot: range ?? entry.loc.name,
      },
    ];
    if (size === "large") {
      blocks.push({
        kind: "pills",
        pills: [
          { label: t.widgetWind, value: `${number.format(entry.data.windSpeed)} km/h` },
          ...(entry.data.humidity !== null ? [{ label: t.widgetHumidity, value: percent.format(entry.data.humidity / 100) } as const] : []),
          ...(entry.data.pressure !== null ? [{ label: "hPa", value: number.format(entry.data.pressure) } as const] : []),
        ],
      });
    }
    const body: WidgetResponse = {
      title: t.appName,
      icon: ic.ti,
      href: "/app/weather",
      meta: more,
      blocks,
    };
    return c.json(body);
  }

  // Multi-location → one row per saved place, list grows to fill the body.
  const items: WidgetListItem[] = forecasts.map(({ loc, data }) => {
    if (!data) {
      return {
        icon: "ti ti-cloud-off",
        iconTone: "zinc",
        label: loc.name,
        sub: t.widgetNoData,
      };
    }
    const ic = iconFor(data.icon, t);
    return {
      icon: ic.ti,
      iconTone: "blue",
      label: loc.name,
      sub: ic.verbal,
      meta: `${number.format(data.temperature)}°C`,
    };
  });

  const body: WidgetResponse = {
    title: t.appName,
    icon: "ti ti-cloud",
    href: "/app/weather",
    meta: more,
    blocks: [{ kind: "list", items, grow: true }],
  };
  return c.json(body);
};

const app = new Hono<AuthContext>().use(auth.requireRole("*")).get("/current", currentWeatherWidgetHandler);

export default app;
