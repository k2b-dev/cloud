import { appAccess, defineApp } from "@k2b/cloud";
// the old Grids' workflow emails; they go with the old Grids code
import { NOTIFICATIONS } from "./notifications";

export const app = defineApp({
  id: "grids",
  // These protocols validate their own credentials and never use Cloud session authority.
  sessionlessRoutes: [
    "/api/grids/forms/public/:token",
    "/api/grids/forms/public/:token/submit",
    "/api/grids/forms/public/:token/relations/:fieldId/lookup",
  ],
  // Resource-bound and roleless service accounts remain eligible.
  access: appAccess.noGuests({
    publicRoutes: [
      "/share/grids/forms/:token",
      "/share/grids/documents/:token",
      "/share/grids/documents/:token/download",
      "/apps/:shortId",
      "/apps/:shortId/:pageId",
      "/api/grids/forms/public/:token",
      "/api/grids/forms/public/:token/submit",
      "/api/grids/forms/public/:token/relations/:fieldId/lookup",
      "/api/grids/apps/runtime/:shortId",
      "/api/grids/apps/runtime/:shortId/*",
      "/api/grids/openapi.json",
    ],
  }),
  cli: { grids: { module: "src/cli.ts", references: "src/cli-references" } },
  name: "Grids",
  icon: "ti ti-table",
  description: "Flexible tables: bases, tables, records and views.",
  presentation: {
    baseLocale: "en",
    translations: { de: { description: "Flexible Tabellen mit Basen, Tabellen, Datensätzen und Ansichten." } },
  },
  appearance: {
    accent: "#008f4c",
    background: {
      from: "#00a651",
      to: "#22c55e",
      angle: 135,
      strength: 28,
    },
  },
  basePath: "/app/grids",
  baseUrl: "http://app-grids:3000",
  notifications: NOTIFICATIONS,
  nav: {
    href: "/app/grids",
    match: "/app/grids",
    section: "primary",
    requiresAuth: true,
    requiresRoles: ["user"],
  },
  settings: {
    "grids.v2_base_bytes": {
      kind: "number",
      label: "Storage per Grids base (bytes)",
      default: 1_073_741_824,
      min: 1_048_576,
      integer: true,
      description: "The rsql storage budget a new Grids base gets. Existing bases keep their budget.",
      presentation: {
        translations: {
          de: {
            label: "Speicher je Grids-Base (Bytes)",
            description: "So viel rsql-Speicher bekommt eine neue Grids-Base. Bestehende Basen behalten ihr Budget.",
          },
        },
      },
    },
    "grids.workflow_concurrency": {
      kind: "number",
      label: "Concurrent workflow runs",
      default: 10,
      min: 1,
      integer: true,
      description: "Shared by executions and dry runs per Grids process. Changes take effect after restarting all Grids instances.",
      presentation: {
        translations: {
          de: {
            label: "Parallele Workflow-Runs",
            description:
              "Gemeinsam für Ausführungen und Testläufe pro Grids-Prozess. Änderungen werden nach Neustart aller Grids-Instanzen wirksam.",
          },
        },
      },
    },
    "grids.query_pool_size": {
      kind: "number",
      label: "Query pool size",
      default: 12,
      min: 1,
      integer: true,
      description: "Per Grids process. Changes take effect after restarting all Grids instances.",
      presentation: {
        translations: {
          de: {
            label: "Abfrage-Poolgröße",
            description: "Pro Grids-Prozess. Änderungen werden nach Neustart aller Grids-Instanzen wirksam.",
          },
        },
      },
    },
    "grids.query_concurrency": {
      kind: "number",
      label: "Concurrent queries (0 = pool size)",
      default: 0,
      min: 0,
      integer: true,
      description: "Limited to the query pool size per Grids process. Changes take effect after restarting all Grids instances.",
      presentation: {
        translations: {
          de: {
            label: "Parallele Abfragen (0 = Poolgröße)",
            description:
              "Auf die Abfrage-Poolgröße pro Grids-Prozess begrenzt. Änderungen werden nach Neustart aller Grids-Instanzen wirksam.",
          },
        },
      },
    },
    "grids.query_queue_limit": {
      kind: "number",
      label: "Queued queries",
      default: 64,
      min: 0,
      integer: true,
      description: "Per Grids process. Changes take effect after restarting all Grids instances.",
      presentation: {
        translations: {
          de: {
            label: "Wartende Abfragen",
            description: "Pro Grids-Prozess. Änderungen werden nach Neustart aller Grids-Instanzen wirksam.",
          },
        },
      },
    },
    "grids.query_queue_timeout_ms": {
      kind: "number",
      label: "Queue wait timeout (ms)",
      default: 1000,
      min: 1,
      integer: true,
      description: "Per Grids process. Changes take effect after restarting all Grids instances.",
      presentation: {
        translations: {
          de: {
            label: "Wartezeit in der Warteschlange (ms)",
            description: "Pro Grids-Prozess. Änderungen werden nach Neustart aller Grids-Instanzen wirksam.",
          },
        },
      },
    },
    "grids.max_file_size_mb": {
      kind: "number",
      label: "Max File Size",
      default: 10,
      description: "Maximum size per uploaded Grids file.",
      presentation: {
        translations: { de: { label: "Maximale Dateigröße", description: "Maximale Größe pro hochgeladener Grids-Datei." } },
      },
    },
  },
  openapi: "/api/grids/openapi.json",
  // `/share/grids` hosts anonymous-friendly pages (public forms etc);
  // `/public/grids` is reserved for this app's generated CSS/assets.
  routes: ["/api/grids", "/app/grids", "/admin/grids", "/share/grids", "/public/grids", "/apps"],
});

export const { ssr, plugin } = app;
