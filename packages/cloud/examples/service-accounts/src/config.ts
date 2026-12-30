import { appAccess, defineApp } from "@k2b/cloud";

export const APP_ID = "notice-boards";

export const app = defineApp({
  id: APP_ID,
  name: "Notice boards",
  icon: "ti ti-pinned",
  description: "Boards with one notice each, which people and programs write.",
  basePath: "/app/notice-boards",
  // The operator supplies this service name on the Cloud private network.
  baseUrl: "http://notice-boards:3000",
  // Cloud adds the routes for service accounts below the first prefix.
  routes: ["/api/notice-boards", "/app/notice-boards", "/public/notice-boards"],
  presentation: {
    baseLocale: "en",
    translations: { de: { name: "Aushänge", description: "Bretter mit je einem Aushang, den Menschen und Programme schreiben." } },
  },
  appearance: { accent: "#0f766e" },
  access: appAccess.signedIn(),
  nav: { href: "/app/notice-boards", match: "/app/notice-boards", section: "more", requiresAuth: true },
});
export const { ssr, plugin } = app;
