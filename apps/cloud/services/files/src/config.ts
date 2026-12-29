import { appAccess, defineApp } from "@k2b/cloud";

/**
 * The new Files, built beside `filesv2` until it replaces it. Only a development stack that starts it shows it.
 * `unreleasedWorkspaces` in `scripts/workspace.ts` keeps it out of every release.
 */
export const app = defineApp({
  id: "files",
  // Every signed-in account at first; an administrator can replace that with a list.
  access: appAccess.grants({
    until: appAccess.signedIn(),
    publicRoutes: ["/api/files/openapi.json"],
  }),
  name: "Files",
  icon: "ti ti-folders",
  description: "Keep files in storages and share them with people and groups.",
  presentation: {
    baseLocale: "en",
    translations: {
      de: { name: "Dateien", description: "Dateien in Ablagen aufbewahren und mit Personen und Gruppen teilen." },
    },
  },
  appearance: { accent: "#1d4ed8", background: { from: "#2563eb", to: "#60a5fa", angle: 135 } },
  basePath: "/app/files",
  pageSwap: ["/app/files"],
  baseUrl: "http://app-files:3000",
  nav: { href: "/app/files", match: "/app/files", section: "primary", requiresAuth: true, requiresRoles: ["user"] },
  openapi: "/api/files/openapi.json",
  routes: ["/api/files", "/app/files", "/public/files"],
});

export const { ssr, plugin } = app;
