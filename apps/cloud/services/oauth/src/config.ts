import { appAccess, defineApp } from "@k2b/cloud";

/**
 * The colour of OAuth: the shell around and its histories carry it. The same colour as `appearance.accent` below, which stays a literal: the
 * shell-gradient check reads it from the source.
 */
export const ACCENT = "#4338ca";

export const app = defineApp({
  id: "oauth",
  // These protocols validate their own credentials and never use Cloud session authority.
  sessionlessRoutes: ["/oauth/register", "/oauth/device_authorization", "/oauth/token", "/oauth/revoke", "/oauth/userinfo"],
  access: appAccess.roles(["admin"], {
    publicRoutes: [
      "/.well-known/openid-configuration",
      "/.well-known/oauth-authorization-server",
      "/.well-known/jwks.json",
      "/oauth/register",
      "/oauth/authorize",
      "/oauth/device_authorization",
      "/oauth/token",
      "/oauth/revoke",
      "/oauth/userinfo",
      "/oauth/logout",
      "/oauth/consent",
      "/oauth/device",
      "/oauth/error",
      "/api/oauth/openapi.json",
    ],
  }),
  cli: { oauth: { module: "src/cli.ts", references: "src/cli-references" } },
  name: "OAuth",
  icon: "ti ti-key",
  description: "Manage OAuth/OIDC clients, redirects, scopes, and secrets.",
  presentation: {
    baseLocale: "en",
    translations: { de: { description: "OAuth/OIDC-Clients, Weiterleitungen, Scopes und Secrets verwalten." } },
  },
  appearance: { accent: "#4338ca", background: { from: "#4f46e5", to: "#8b5cf6", angle: 135 } },
  basePath: "/oauth",
  pageSwap: ["/admin/oauth"],
  baseUrl: "http://app-oauth:3000",
  adminHref: "/admin/oauth",
  openapi: "/api/oauth/openapi.json",
  // OAuth needs RFC-mandated top-level paths (/oauth/authorize, /oauth/token,
  // /.well-known/openid-configuration, /.well-known/jwks.json) plus the
  // platform-standard admin UI + admin API.
  routes: [
    "/oauth",
    "/.well-known/openid-configuration",
    "/.well-known/oauth-authorization-server",
    "/.well-known/jwks.json",
    "/api/oauth",
    "/admin/oauth",
    "/public/oauth",
  ],
});

export const { ssr, plugin } = app;
