import { appAccess, defineApp } from "@k2b/cloud";

export const app = defineApp({
  id: "filesv2",
  // These protocols validate their own credentials and never use Cloud session authority.
  sessionlessRoutes: [
    "/api/filesv2/wopi/files/:id",
    "/api/filesv2/wopi/files/:id/contents",
    "/api/filesv2/s3-sessions/:token",
    "/share/filesv2/s/:token",
    "/share/filesv2/s/:token/*",
    "/share/filesv2/inbox/:token",
    "/share/filesv2/inbox/:token/*",
    "/share/filesv2/transfer/:ticket",
  ],
  access: appAccess.signedIn({
    publicRoutes: [
      "/share/filesv2/transfer/:ticket",
      "/share/filesv2/s/:token",
      "/share/filesv2/s/:token/*",
      "/share/filesv2/inbox/:token",
      "/share/filesv2/inbox/:token/*",
      "/api/filesv2/wopi/files/:id",
      "/api/filesv2/wopi/files/:id/contents",
      "/api/filesv2/s3-sessions/:token",
      "/api/filesv2/openapi.json",
    ],
  }),
  cli: { filesv2: { module: "src/cli.ts", references: "src/cli-references" } },
  name: "Files",
  icon: "ti ti-folders",
  description: "Cloud and FreeIPA files with direct downloads.",
  presentation: {
    baseLocale: "en",
    translations: { de: { name: "Dateien", description: "Cloud- und FreeIPA-Dateien mit direkten Downloads." } },
  },
  appearance: { accent: "#1d4ed8", background: { from: "#2563eb", to: "#60a5fa", angle: 135 } },
  basePath: "/app/filesv2",
  pageSwap: ["/app/filesv2", "/admin/filesv2"],
  baseUrl: "http://app-filesv2:3000",
  adminHref: "/admin/filesv2",
  nav: { href: "/app/filesv2", match: "/app/filesv2", section: "primary", requiresAuth: true, requiresRoles: ["user"] },
  openapi: "/api/filesv2/openapi.json",
  routes: ["/api/filesv2", "/app/filesv2", "/admin/filesv2", "/public/filesv2", "/share/filesv2"],
  settings: {
    "filesv2.configuration": {
      adminWrite: "application",
      kind: "secret",
      label: "Files configuration",
      default: "",
      description: "Managed through File administration. Contains the Filegate credential and both area configurations.",
      presentation: {
        translations: {
          de: {
            label: "Dateikonfiguration",
            description: "Wird in der Dateien-Administration verwaltet. Enthält Filegate-Zugang und beide Dateibereiche.",
          },
        },
      },
    },
    "filesv2.versions": {
      adminWrite: "application",
      kind: "string",
      label: "Files versions",
      default: "",
      description: "Managed through File administration. How many versions of a file in object storage stay.",
      presentation: {
        translations: {
          de: {
            label: "Dateiversionen",
            description: "Wird in der Dateien-Administration verwaltet. Wie viele Versionen einer Datei im Objektspeicher bleiben.",
          },
        },
      },
    },
  },
});
export const { ssr, plugin } = app;
