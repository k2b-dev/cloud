import { appAccess, defineApp } from "@k2b/cloud";

/**
 * The colour of the host mirror: the shell around and its own figures carry it. The same colour as `appearance.accent` below, which stays a literal: the
 * shell-gradient check reads it from the source.
 */
export const ACCENT = "#7e22ce";

export const app = defineApp({
  id: "ipa-hosts",
  access: appAccess.roles(["admin"], {
    publicRoutes: ["/api/ipa-hosts/openapi.json"],
  }),
  cli: { "ipa-hosts": { module: "src/cli.ts", references: "src/cli-references" } },
  name: "Hosts",
  icon: "ti ti-server",
  description: "Manage FreeIPA hosts, hostgroups, and mirrored host membership data.",
  presentation: {
    baseLocale: "en",
    translations: {
      de: {
        description: "FreeIPA-Hosts, Hostgruppen und gespiegelte Mitgliedschaften verwalten.",
        widgets: { sync: { title: "IPA-Hosts", description: "Ob jeder gespiegelte Host einer Hostgruppe angehört." } },
      },
    },
  },
  appearance: { accent: "#7e22ce", background: { from: "#9333ea", to: "#7e22ce", angle: 135 } },
  basePath: "/admin/ipa-hosts",
  pageSwap: ["/admin/ipa-hosts"],
  baseUrl: "http://app-ipa-hosts:3000",
  adminHref: "/admin/ipa-hosts",
  widgets: [
    {
      id: "sync",
      path: "/api/ipa-hosts/widget/sync",
      title: "IPA hosts",
      description: "Whether every mirrored host belongs to a hostgroup.",
      sizes: ["small", "medium"],
      defaultSize: "medium",
      requiresRoles: ["admin"],
    },
  ],
  openapi: "/api/ipa-hosts/openapi.json",
  routes: ["/api/ipa-hosts", "/admin/ipa-hosts", "/public/ipa-hosts"],
});

export const { ssr, plugin } = app;
