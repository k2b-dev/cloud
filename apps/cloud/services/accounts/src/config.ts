import { appAccess, defineApp } from "@k2b/cloud";
import { decideMailAccess } from "@k2b/cloud/services/notifications/mail-access";
import { NOTIFICATIONS } from "./notifications";

export const app = defineApp({
  id: "accounts",
  access: appAccess.signedIn({
    publicRoutes: ["/api/accounts/openapi.json"],
  }),
  cli: { accounts: { module: "src/cli.ts", references: "src/cli-references" } },
  name: "Accounts",
  icon: "ti ti-users-group",
  description: "Manage account access, groups, and account requests.",
  presentation: {
    baseLocale: "en",
    translations: {
      de: {
        name: "Zugänge",
        description: "Konten, Gruppen, Zugriffe und Kontoanfragen verwalten.",
        widgets: { "admin-queue": { title: "Administrationsaufgaben", description: "Offene Kontoanfragen und bald ablaufende Konten." } },
        adminGroups: { people: "Personen" },
        adminLinks: { "/app/accounts": "Personen" },
      },
    },
  },
  appearance: { accent: "#4f46e5", background: { from: "#6366f1" } },
  basePath: "/app/accounts",
  // Lists, filters and actions change only the content column; the rail and panel stay.
  pageSwap: true,
  baseUrl: "http://app-accounts:3000",
  notifications: decideMailAccess(NOTIFICATIONS, {
    loginLink: true,
    freeIpaWelcome: true,
    localWelcome: false,
    accountRequestDenied: false,
    administrativeMessage: false,
    deviceRevoked: false,
  }),
  nav: {
    href: "/app/accounts",
    match: "/app/accounts",
    section: "more",
    requiresAuth: true,
    requiresRoles: ["user"],
  },
  // The admin bar leads to People here, under Operations; the page stays in this app for every role.
  adminNav: [
    { section: "people", id: "people", label: "People", links: [{ label: "People", href: "/app/accounts", icon: "ti ti-users" }] },
  ],
  widgets: [
    {
      id: "admin-queue",
      path: "/api/accounts/widget/admin-queue",
      title: "Admin queue",
      description: "Pending account requests and accounts that expire soon.",
      sizes: ["small", "medium", "large"],
      defaultSize: "medium",
      suggest: true,
      requiresRoles: ["admin"],
    },
  ],
  openapi: "/api/accounts/openapi.json",
  routes: ["/api/accounts", "/app/accounts", "/public/accounts"],
});

export const { ssr, plugin } = app;
