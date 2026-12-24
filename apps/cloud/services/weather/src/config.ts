import { appAccess, defineApp } from "@k2b/cloud";
import { WEATHER_SETTINGS } from "@k2b/cloud/services/weather/settings";
import { SKILLS } from "./skills";

export const app = defineApp({
  id: "weather",
  // APIs admit roleless service accounts; navigation keeps its narrower audience.
  access: appAccess.signedIn({
    publicRoutes: ["/api/weather/openapi.json"],
  }),
  name: "Weather",
  icon: "ti ti-temperature-celsius",
  description: "Forecasts, saved locations, and weather widgets.",
  presentation: {
    baseLocale: "en",
    translations: {
      de: {
        name: "Wetter",
        description: "Vorhersagen, gespeicherte Orte und Wetter-Widgets.",
      },
    },
  },
  appearance: {
    accent: "#0369a1",
    background: {
      from: "#3b82f6",
      via: "#ffffff",
      to: "#facc15",
      angle: 135,
      strength: 12,
    },
  },
  basePath: "/app/weather",
  pageSwap: ["/app/weather", "/admin/weather"],
  baseUrl: "http://app-weather:3000",
  skills: SKILLS,
  adminHref: "/admin/weather",
  nav: {
    href: "/app/weather",
    match: "/app/weather",
    section: "more",
    requiresAuth: true,
    requiresRoles: ["user"],
  },
  openapi: "/api/weather/openapi.json",
  routes: ["/api/weather", "/app/weather", "/admin/weather", "/public/weather"],
  settings: WEATHER_SETTINGS,
});

export const { ssr, plugin } = app;
