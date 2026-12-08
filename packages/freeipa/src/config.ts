import { appAccess, defineApp } from "@k2b/cloud";
import { NOTIFICATIONS } from "./notifications";

/**
 * The colour of the host mirror: the shell around and its own figures carry it. The same colour as `appearance.accent` below, which stays a literal: the
 * shell-gradient check reads it from the source.
 */
export const ACCENT = "#7e22ce";

export const app = defineApp({
  id: "freeipa",
  // Writes the FreeIPA account source; Core accepts it only once the operator made this application the owner.
  platformPermissions: ["accounts:source"],
  access: appAccess.roles(["admin"], {
    // Account requests are open to everyone, with and without an account, and a person's own FreeIPA account to its
    // owner; the routes check who may do what. The account page itself is open to every signed-in person.
    publicRoutes: [
      "/api/freeipa/openapi.json",
      "/api/freeipa/requests/public",
      "/api/freeipa/requests/confirm",
      "/api/freeipa/requests/mine",
      "/share/freeipa/request",
      "/share/freeipa/request/confirm",
      "/api/freeipa/me",
      "/api/freeipa/me/*",
      "/api/freeipa/groups",
      "/api/freeipa/groups/*",
      "/app/freeipa/me",
    ],
  }),
  notifications: NOTIFICATIONS,
  settings: {
    "freeipa.account_requests": {
      kind: "boolean",
      default: false,
      label: "Accept account requests",
      description:
        "People ask for a FreeIPA account, with or without a Cloud account; administrators approve each request. Takes effect once this application manages the FreeIPA accounts.",
      presentation: {
        translations: {
          de: {
            label: "Kontoanträge annehmen",
            description:
              "Personen beantragen ein FreeIPA-Konto, mit oder ohne Cloud-Konto; die Administration genehmigt jeden Antrag. Wirkt, sobald diese Anwendung die FreeIPA-Konten verwaltet.",
          },
        },
      },
    },
    "freeipa.self_extend": {
      kind: "boolean",
      default: true,
      label: "People extend their account",
      description:
        "People with an expiring FreeIPA account extend it themselves on their account page, by the account term from today. Takes effect once this application manages the FreeIPA accounts.",
      presentation: {
        translations: {
          de: {
            label: "Personen verlängern ihr Konto",
            description:
              "Personen mit einem ablaufenden FreeIPA-Konto verlängern es selbst auf ihrer Kontoseite, um die Kontolaufzeit ab heute. Wirkt, sobald diese Anwendung die FreeIPA-Konten verwaltet.",
          },
        },
      },
    },
  },
  cli: { freeipa: { module: "src/cli.ts", references: "src/cli-references" } },
  name: "FreeIPA",
  icon: "ti ti-server",
  description: "Manage FreeIPA hosts, hostgroups, and mirrored host membership data.",
  presentation: {
    baseLocale: "en",
    translations: {
      de: {
        description: "FreeIPA-Hosts, Hostgruppen und gespiegelte Mitgliedschaften verwalten.",
        widgets: { sync: { title: "FreeIPA-Hosts", description: "Ob jeder gespiegelte Host einer Hostgruppe angehört." } },
      },
    },
  },
  appearance: { accent: "#7e22ce", background: { from: "#9333ea", to: "#7e22ce", angle: 135 } },
  basePath: "/admin/freeipa",
  baseUrl: "http://app-freeipa:3000",
  adminHref: "/admin/freeipa",
  widgets: [
    {
      id: "sync",
      path: "/api/freeipa/widget/sync",
      title: "FreeIPA hosts",
      description: "Whether every mirrored host belongs to a hostgroup.",
      sizes: ["small", "medium"],
      defaultSize: "medium",
      requiresRoles: ["admin"],
    },
  ],
  openapi: "/api/freeipa/openapi.json",
  // /admin/ipa-hosts: pages of the earlier Hosts application redirect here.
  routes: ["/api/freeipa", "/admin/freeipa", "/app/freeipa", "/share/freeipa", "/public/freeipa", "/admin/ipa-hosts"],
});

export const { ssr, plugin } = app;
