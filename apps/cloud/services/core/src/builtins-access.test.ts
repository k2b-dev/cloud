import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { AppMeta, Role, User } from "@k2b/cloud/contracts";
import type { RequestAuthority } from "@k2b/cloud/server";
import { appPublicRouteMatcher } from "@k2b/cloud/server/middleware/app-access";
import { canUseApp } from "@k2b/cloud/services";
import { discoverableApps } from "@k2b/cloud/services/app-discovery";
import { buildProjectedUser } from "@k2b/cloud/services/session/user";
import { visibleNavigationApps } from "@k2b/cloud/ssr/app-navigation";
import { factsOfSort } from "../../../../../scripts/fixtures/service-account-facts";
import { httpAppIds } from "../../../../../scripts/workspace";

// The workspace is authoritative: a newly added built-in must make a deliberate
// migration choice here, rather than silently keeping the third-party fallback.
const rules = {
  core: "signedIn",
  accounts: "signedIn",
  "api-docs": "signedIn",
  assistant: "signedIn",
  chat: "signedIn",
  contacts: "noGuests",
  dashboard: "signedIn",
  files: "signedIn",
  filesv2: "signedIn",
  "gateway-ops": "roles",
  grids: "noGuests",
  "ipa-hosts": "roles",
  mail: "noGuests",
  notebooks: "signedIn",
  oauth: "roles",
  "proxy-auth": "roles",
  pulse: "noGuests",
  pwa: "signedIn",
  quotes: "signedIn",
  spaces: "noGuests",
  tools: "signedIn",
  venue: "noGuests",
  weather: "signedIn",
} satisfies Record<string, "signedIn" | "noGuests" | "roles">;
// An administrator can replace the rule of these with a list. The rule above holds for them until then.
const listable = ["files"];
const declared: AppMeta[] = await Promise.all(
  httpAppIds()
    .filter((id) => id !== "gateway")
    .map(async (id) => {
      const definition: { app: { meta: AppMeta } } = await import(`../../${id}/src/config.ts`);
      return definition.app.meta;
    }),
);
const apps = declared.map((app): AppMeta => {
  if (app.access?.kind !== "grants" || !app.access.until) return app;
  return { ...app, access: { ...app.access.until, publicRoutes: app.access.publicRoutes } };
});
const person = (roles: Role[] = ["user"], guest = false, phone = false): RequestAuthority => {
  const projected = buildProjectedUser({
    id: "11111111-1111-4111-8111-111111111111",
    provider: "local",
    profile: guest ? "guest" : "user",
    effective_admin: false,
  });
  const user: User = { ...projected, roles };
  return {
    actor: { kind: "user", user, ...(phone ? { sessionKind: "app" as const } : {}) },
    accessSubject: { type: "user", userId: user.id },
    credentialKind: "session",
    scopes: [],
  };
};
const service = (
  appId: string,
  kind: "standalone" | "resource_bound" | "agent" | "user_delegated",
  limit: string[] | null = ["read"],
  admin = false,
): RequestAuthority => {
  const owner = person(admin ? ["user", "admin"] : ["user"]);
  if (owner.actor.kind !== "user") throw new Error("Expected a user fixture");
  const accountId = "22222222-2222-4222-8222-222222222222";
  const scopes = limit ?? [];
  const delegatedUser = kind === "user_delegated" ? owner.actor.user : null;
  return {
    actor: {
      kind: "service_account",
      scopes,
      ...(limit === null ? { unscoped: true as const } : {}),
      delegatedUser,
      serviceAccount: {
        id: accountId,
        ...factsOfSort(kind, { userId: delegatedUser?.id }),
        name: "Migration test",
        status: "active",
        appId: kind === "resource_bound" ? appId : null,
        resourceType: kind === "resource_bound" ? "fixture" : null,
        resourceId: kind === "resource_bound" ? "fixture" : null,
        createdBy: null,
        createdAt: "2026-10-22T00:00:00.000Z",
      },
    },
    accessSubject: delegatedUser ? { type: "user", userId: delegatedUser.id } : { type: "service_account", serviceAccountId: accountId },
    credentialKind: "api_key",
    scopes,
  };
};
// Concrete paths exercise Hono parameters and wildcard tails, including routes
// whose credentials ordinary Cloud authentication must never consume.
const publicPaths: Record<string, string[]> = {
  core: [
    "/code/c_fixture/",
    "/api/code/pages/provenance",
    "/_internal/apps/bootstrap",
    "/_internal/code/runner/call",
    "/_internal/code/runner/config",
    "/_internal/code/runner/fetch",
    "/_internal/code/runner/bundle",
    "/_internal/code/runner/heartbeat",
    "/_internal/code/runner/complete",
    "/_internal/code/runner/output",
    "/_internal/code/runner/file",
    "/_internal/code/runner/pieces",
    "/_internal/code/runner/job-input",
    "/_internal/code/runner/job-call",
    "/auth/login",
    "/auth/new-password",
    "/auth/password-reset",
    "/auth/continue",
    "/api/auth/login",
    "/api/auth/passkeys/authentication/start",
    "/api/auth/passkeys/authentication/verify",
    "/api/auth/email-login",
    "/api/auth/verify-token",
    "/api/auth/change-expired-password",
    "/api/auth/legal-consent",
    "/api/auth/password-reset/request",
    "/api/auth/password-reset/complete",
    "/api/auth/admin-login",
    "/api/auth/logout",
    "/api/auth/app-approval/v1/info",
    "/api/auth/app-approval/v1/pairings/claim",
    "/api/auth/app-approval/v1/pairings/result",
    "/api/auth/app-approval/v1/device",
    "/api/auth/app-approval/v1/login/start",
    "/api/auth/app-approval/v1/login/status",
    "/api/auth/app-approval/v1/login/complete",
    "/pwa/_auth/pairings/claim",
    "/pwa/_auth/pairings/complete",
    "/pwa/_auth/session/launch",
    "/pwa/_auth/session/renew",
    "/pwa/_auth/session",
    "/.well-known/cloud-session-jwks.json",
    "/.well-known/cloud-invocation-jwks.json",
    "/.well-known/oauth-protected-resource/api/mcp/v1",
    "/api/mcp/v1",
    "/api/capabilities/v1/catalog",
    "/api/capabilities/v1/commands/notebooks/compose",
    "/api/capabilities/v1/queries/notebooks/get",
    "/api/capabilities/v1/actions/notebooks/rename",
    "/api/capabilities/v1/actions/notebooks/rename/review",
    ...["read", "write", "status", "abort"].map((verb) => `/api/capabilities/v1/streams/${verb}`),
    "/api/apps",
    "/api/identity",
    "/api/ai/skills",
    "/api/ai/skills/example",
    "/cli/plugins",
    "/help/apps/notebooks",
    "/help/apps/notebooks/start",
    "/api/search",
    "/api/widgets/v1",
    "/api/widgets/v1/notebooks/recent",
    "/_cloud/app-access/inventory",
    "/open/notebooks.notebook/~fixture",
    "/api/resources/resolve",
    "/api/_internal/ip-country",
    "/api/_internal/geo/v1/autocomplete",
    "/api/_internal/identity/v1/invoke",
    "/api/_internal/identity/v1/invoke-child",
    ...["identity:invoke", "oauth:issue"].map((scope) => `/api/_internal/identity/v1/migration-probe/${scope}`),
    "/api/_internal/ai/code/execute",
    "/api/_internal/identity/v1/mandates/mandate",
    ...["confirm", "policy", "pause", "revoke"].map((verb) => `/api/_internal/identity/v1/mandates/mandate/${verb}`),
    "/api/_internal/identity/v1/oauth/jwks",
    "/api/_internal/identity/v1/oauth/ready",
    "/api/_internal/identity/v1/oauth/token",
    "/api/_internal/identity/v1/oauth/device-approval",
    "/api/ai/openai/v1/models",
    "/api/ai/openai/v1/chat/completions",
    "/cli",
    "/service-worker.js",
    "/legal/terms",
    "/legal/privacy",
    "/impressum",
    "/branding/logo",
    "/branding/favicon",
    ...["pwa-icon-192", "pwa-icon-512", "pwa-icon-maskable-512", "apple-touch-icon"].map((variant) => `/branding/${variant}.png`),
  ],
  "api-docs": ["/app/api-docs", "/api/api-docs/sources"],
  assistant: ["/_internal/assistant/tools/execute"],
  filesv2: [
    "/share/filesv2/transfer/ticket",
    "/share/filesv2/s/token",
    "/share/filesv2/s/token/api",
    "/share/filesv2/s/token/api/unlock",
    "/share/filesv2/s/token/api/download",
    "/share/filesv2/s/token/api/archive",
    "/share/filesv2/inbox/token",
    "/share/filesv2/inbox/token/api",
    "/share/filesv2/inbox/token/api/unlock",
    "/share/filesv2/inbox/token/api/uploads",
    ...["lease", "commit", "abort"].map((verb) => `/share/filesv2/inbox/token/api/uploads/upload/${verb}`),
    "/api/filesv2/wopi/files/file",
    "/api/filesv2/wopi/files/file/contents",
    "/api/filesv2/s3-sessions/token",
  ],
  "gateway-ops": [
    "/metrics",
    "/api/notifications",
    "/api/notifications/summary",
    "/api/notifications/notification",
    "/api/notifications/notification/resend",
  ],
  grids: [
    "/share/grids/forms/token",
    "/share/grids/documents/token",
    "/share/grids/documents/token/download",
    "/apps/published",
    "/apps/published/page",
    "/api/grids/forms/public/token",
    "/api/grids/forms/public/token/submit",
    "/api/grids/forms/public/token/relations/field/lookup",
    "/api/grids/apps/runtime/published",
    "/api/grids/apps/runtime/published/page",
    "/api/grids/apps/runtime/published/page/block/records",
    "/api/grids/apps/runtime/published/page/block/submit",
    "/api/grids/apps/runtime/published/page/block/files/token",
    "/api/grids/apps/runtime/published/sidebar/forms/action/relations/field/lookup",
  ],
  mail: ["/share/mail/attachments/token"],
  oauth: [
    "/.well-known/openid-configuration",
    "/.well-known/oauth-authorization-server",
    "/.well-known/jwks.json",
    ...["register", "authorize", "device_authorization", "token", "revoke", "userinfo", "logout", "consent", "device", "error"].map(
      (path) => `/oauth/${path}`,
    ),
  ],
  "proxy-auth": ["/proxy-auth/verify/client"],
  pulse: ["/api/pulse/ingest", "/app/pulse/public/Token1", "/api/pulse/public/Token1", "/api/pulse/public/Token1/panels/visits"],
  pwa: ["/pwa", "/pwa/", "/pwa/manifest.webmanifest", "/pwa/sw.js"],
  quotes: ["/api/quotes", "/api/quotes/widget/quote"],
  tools: [
    "/tools",
    ...[
      "mailto",
      "qr",
      "encoding",
      "uuid",
      "hash",
      "lorem",
      "color",
      "image-converter",
      "image",
      "encryption",
      "password",
      "speedtest",
      "webhooks",
    ].map((path) => `/tools/${path}`),
    ...["config", "ping", "download", "upload", "cli", "cli.py"].map((path) => `/tools/api/speedtest/${path}`),
    "/tools/api/webhooks/receive/token",
    "/tools/api/webhooks/receive/token/arbitrary/nested/path",
  ],
  venue: [
    "/app/venue/public/venue",
    "/app/venue/public/venue/feedback",
    "/api/venue/public/venue/status",
    "/api/venue/public/venue/feedback",
    "/api/venue/calendar/token",
  ],
};
const protectedPaths: Record<string, string[]> = {
  core: [
    "/code-other/c_fixture/",
    "/api/code/pages/provenance/extra",
    "/api/code/pages/report",
    "/api/code/pages",
    "/api/code/admin/reports/list",
    "/_internal/apps/bootstrap/private",
    "/_internal/code/runner/call/private",
    "/_internal/code/runner/output/private",
    "/_internal/code/runner/file/private",
    "/_internal/code/runner/pieces/private",
    "/me",
    "/admin",
    "/api/auth/pwa/v1/pairings",
    "/api/auth/app-approval/v1/manage/devices",
    "/api/auth/app-approval/v1/manage/pairings/start",
    "/api/auth/app-approval/v1/device/private",
    "/api/auth/app-approval/v1/login/start/private",
    "/pwa/_auth/session/private",
    "/api/admin/identity",
    "/api/ai/tasks",
    "/api/_internal/identity/v1/other",
    "/api/_internal/identity/v1/migration-probe",
    "/api/_internal/identity/v1/migration-probe/identity:invoke/private",
    "/api/_internal/geo/v1/autocomplete/other",
    "/api/_internal/identity/v1/oauth/private",
    "/api/_internal/identity/v1/oauth/jwks/private",
    "/api/capabilities/v1/streams/other",
    "/api/capabilities/v1/catalog/extra",
    "/api/capabilities/v1/queries/notebooks/get/extra",
    "/api/capabilities/v1/actions/notebooks/rename/review/extra",
    "/api/apps/extra",
    "/api/identity/extra",
    "/cli/plugins/private/extra",
    "/help/apps/notebooks/start/extra",
    "/panel/private",
    "/api/search/private",
    "/api/widgets/v1/notebooks/recent/private",
    "/_cloud/app-access/inventory/private",
    "/open/notebooks.notebook/~fixture/private",
    "/api/resources/resolve/private",
  ],
  "api-docs": ["/api/api-docs/private"],
  assistant: [
    "/api/assistant/chat-code",
    "/app/assistant",
    // Retired Studio paths must no longer bypass the application entry policy.
    "/app/assistant/apps/studio/run",
    "/api/assistant/runner/app-assets",
    "/api/assistant/runner/chunks/bridge.js",
    "/api/assistant/runner/studio",
    "/api/assistant/runner/studio/app",
  ],
  filesv2: [
    "/api/filesv2/bases",
    "/api/filesv2/admin/shares",
    "/api/filesv2/wopi/other",
    "/api/filesv2/s3-sessions",
    "/api/filesv2/s3-sessions/token/extra",
    "/share/filesv2/transfer",
    "/share/filesv2/transfer/ticket/extra",
  ],
  "gateway-ops": [
    "/api/gateway/health",
    "/admin/observability/gateway",
    "/metrics/other",
    "/api/notifications/pending-system/count",
    "/api/notifications/pending-system/send-all",
  ],
  grids: ["/api/grids/bases", "/api/grids/forms/private", "/api/grids/apps/by-base/base", "/admin/grids"],
  mail: ["/api/mail/mailboxes", "/share/mail/other"],
  oauth: ["/api/oauth/admin/clients", "/admin/oauth", "/oauth/token/other"],
  "proxy-auth": ["/admin/proxy-auth", "/api/proxy-auth", "/proxy-auth/other"],
  pulse: [
    "/api/pulse/bases",
    "/admin/pulse",
    "/api/pulse/ingest/private",
    "/app/pulse/public",
    "/app/pulse/Base01/dashboards",
    "/api/pulse/public/Token1/panels",
    "/api/pulse/public/Token1/panels/visits/extra",
  ],
  pwa: ["/pwa/settings"],
  quotes: ["/api/quotes/other"],
  tools: ["/tools/document-markdown", "/tools/markdown-pdf", "/tools/api/webhooks/endpoints", "/tools/api/webhooks/send"],
  venue: ["/api/venue/venues", "/app/venue/private", "/api/venue/templates"],
};

test("every workspace built-in declares an intentional policy; gateway remains a proxy", () => {
  expect(apps.map((app) => app.id).sort()).toEqual(Object.keys(rules).sort());
  expect(declared.filter((app) => app.access?.kind === "grants").map((app) => app.id)).toEqual(listable);
  expect(readFileSync(new URL("../../gateway/src/config.ts", import.meta.url), "utf8")).not.toContain("defineApp(");
});

for (const app of apps)
  describe(`${app.id} access migration`, () => {
    const rule = Object.entries(rules).find(([id]) => id === app.id)?.[1];
    const adminOnly = rule === "roles";
    // Apps whose pages were already closed to guests close API and CLI to them too.
    const noGuests = rule === "noGuests";
    test("requires resolved identity and preserves supported person and service-account categories", async () => {
      expect(app.access?.kind).toBe(rule);
      if (adminOnly) expect(app.access).toMatchObject({ roles: ["admin"] });
      expect(await canUseApp(null, app)).toBe(false);
      expect(await canUseApp(person(["user", "admin"]), app)).toBe(true);
      for (const [authority, guest] of [
        [person(), false],
        [person(["guest"], true), true],
        [person([], true), true],
        [person(["user"], false, true), false],
      ] as const) {
        const allowed = !adminOnly && !(noGuests && guest);
        expect(await canUseApp(authority, app)).toBe(allowed);
        expect((await discoverableApps(authority, [app])).length).toBe(allowed ? 1 : 0);
      }
      for (const kind of ["standalone", "agent", "resource_bound"] as const) {
        expect(await canUseApp(service(app.id, kind), app)).toBe(!adminOnly);
        expect(await canUseApp(service(app.id, kind, [`${app.id}:read`]), app)).toBe(!adminOnly);
        expect(await canUseApp(service(app.id, kind, ["different-app:read"]), app)).toBe(false);
      }
      // The key of an object also gets into every other app for signed-in callers, and never into one for administrators.
      expect(await canUseApp(service("different-app", "resource_bound"), app)).toBe(!adminOnly);
      expect(await canUseApp(service("different-app", "resource_bound", ["different-app:read"]), app)).toBe(false);
      expect(await canUseApp(service(app.id, "user_delegated", null), app)).toBe(!adminOnly);
      expect(await canUseApp(service(app.id, "user_delegated", null, true), app)).toBe(true);
      expect(await canUseApp(service(app.id, "user_delegated", [], true), app)).toBe(false);
      expect(await canUseApp(service(app.id, "user_delegated", ["ai:inference"], true), app)).toBe(false);
    });
    test("entry access keeps finer navigation placement constraints", async () => {
      for (const authority of [person(), person(["guest"], true), person(["user"], false, true), person(["user", "admin"])]) {
        if (authority.actor.kind !== "user") throw new Error("Expected a user fixture");
        const before = visibleNavigationApps([app], authority.actor.user).map((entry) => entry.id);
        const after = visibleNavigationApps(await discoverableApps(authority, [app]), authority.actor.user).map((entry) => entry.id);
        expect(after).toEqual(before);
      }
    });
    test("public and specialized-auth paths bypass entry, without exempting private neighbors", () => {
      const matches = appPublicRouteMatcher(app);
      for (const path of publicPaths[app.id] ?? []) expect(matches(path)).toBe(true);
      if (app.openapi) expect(matches(app.openapi)).toBe(true);
      for (const path of protectedPaths[app.id] ?? [`/api/${app.id}/private`, `/admin/${app.id}`]) expect(matches(path)).toBe(false);
      expect(matches(`/api/${app.id}/openapi.json/extra`)).toBe(false);
      expect(matches("/unrelated")).toBe(false);
      // Every declared pattern has a concrete witness above (or the spec URL).
      // A newly introduced exception must add a representative migration case.
      for (const pattern of app.access?.publicRoutes ?? []) {
        const onlyPattern = { ...app, access: { kind: "signedIn" as const, publicRoutes: [pattern] } };
        expect([...(publicPaths[app.id] ?? []), ...(app.openapi ? [app.openapi] : [])].some(appPublicRouteMatcher(onlyPattern))).toBe(true);
      }
    });
  });
