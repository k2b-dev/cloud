import { appAccess, defineApp } from "@k2b/cloud";

/**
 * The colour of Proxy Auth: the shell around and its own figures carry it. The same colour as `appearance.accent` below, which stays a literal: the
 * shell-gradient check reads it from the source.
 */
export const ACCENT = "#334155";

export const app = defineApp({
  id: "proxy-auth",
  access: appAccess.roles(["admin"], {
    publicRoutes: ["/proxy-auth/verify/:clientId", "/api/proxy-auth/openapi.json"],
  }),
  name: "Proxy Auth",
  icon: "ti ti-load-balancer",
  description: "Configure forward-auth clients and verify callback access flows.",
  presentation: {
    baseLocale: "en",
    translations: {
      de: { name: "Proxy-Authentifizierung", description: "Forward-Auth-Clients konfigurieren und Callback-Zugriffe prüfen." },
    },
  },
  appearance: { accent: "#334155", background: { from: "#475569", to: "#4f46e5", angle: 135 } },
  basePath: "/admin/proxy-auth",
  pageSwap: ["/admin/proxy-auth"],
  baseUrl: "http://app-proxy-auth:3000",
  adminHref: "/admin/proxy-auth",
  openapi: "/api/proxy-auth/openapi.json",
  // Top-level `/proxy-auth` for the Traefik forward-auth verify endpoint
  // — the URL must be configurable on the public origin without /api prefix.
  routes: ["/proxy-auth", "/api/proxy-auth", "/admin/proxy-auth", "/public/proxy-auth"],
});

export const { ssr, plugin } = app;
