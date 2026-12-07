import { appAccess, defineApp } from "@k2b/cloud";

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
    publicRoutes: ["/api/freeipa/openapi.json"],
  }),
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
  routes: ["/api/freeipa", "/admin/freeipa", "/public/freeipa", "/admin/ipa-hosts"],
});

export const { ssr, plugin } = app;
