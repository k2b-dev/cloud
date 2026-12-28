import { appAccess, defineApp } from "@k2b/cloud";

/**
 * The new Files, built beside `filesv2` until it replaces it. So far it has an API and no pages, so it has no place in
 * the navigation. `unreleasedWorkspaces` in `scripts/workspace.ts` keeps it out of every release.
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
  baseUrl: "http://app-files:3000",
  openapi: "/api/files/openapi.json",
  routes: ["/api/files", "/public/files"],
});

export const { ssr, plugin } = app;
