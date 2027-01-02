import { expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { createCoreApiRouter } from "@k2b/cloud/api";
import type { AuthContext } from "@k2b/cloud/server";
import { requireAppAccess } from "@k2b/cloud/server/middleware/app-access";
import { serviceAccountCredentials } from "@k2b/cloud/services/service-account-credentials";
import { serviceAccounts } from "@k2b/cloud/services/service-accounts";
import { Hono } from "hono";
import { withAdminOAuth, withPersonalApiKey } from "../../../../../scripts/fixtures/admin-oauth";
import { suiteFor } from "../../../../../scripts/fixtures/test-infra";
import "../../../../../scripts/fixtures/authorization-preload";
import { app } from "./config";

const unexpectedNotification = async (): Promise<never> => {
  throw new Error("Unexpected notification");
};
const { api } = createCoreApiRouter({
  notifications: {
    sendNewBrowserSignIn: unexpectedNotification,
    sendMagicLink: unexpectedNotification,
    sendIpaLoginHint: unexpectedNotification,
    sendPasswordReset: unexpectedNotification,
  },
});
const routes = new Hono<AuthContext>()
  .use(requireAppAccess(app.meta, async (_c, message) => new Response(message, { status: 403 })))
  .route("/api", api);

suiteFor(
  "database",
  "nats",
  "valkey",
)("Core identity entry", () => {
  test("a resource key can identify itself without gaining access to Core", async () => {
    const account = await serviceAccounts.createResourceBound({
      name: "Identity fixture",
      appId: "notebooks",
      resourceType: "notebook",
      resourceId: crypto.randomUUID(),
    });
    if (!account.ok) throw new Error("Fixture account failed");
    try {
      const key = await serviceAccountCredentials.createApiToken({
        serviceAccountId: account.data.id,
        name: "Identity fixture",
        scopes: ["notebooks:read"],
      });
      if (!key.ok) throw new Error("Fixture key failed");
      const headers = { authorization: `Bearer ${key.data.token}` };
      const response = await routes.request("/api/identity", { headers });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ kind: "service_account", id: account.data.id, serviceAccountOwner: "object" });
      const denied = await routes.request("/api/me", { headers });
      expect(denied.status).toBe(403);
      expect(await denied.json()).toMatchObject({ code: "app_access_denied" });
    } finally {
      await sql`DELETE FROM auth.service_accounts WHERE id=${account.data.id}::uuid`;
    }
  });

  test("a personal key stays delegated and OAuth needs a Cloud read scope", () =>
    withAdminOAuth(async ({ userId, oauthHeaders }) => {
      await withPersonalApiKey(userId, async (headers) => {
        const response = await routes.request("/api/identity", { headers });
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({
          kind: "service_account",
          serviceAccountOwner: "person",
          serviceAccountAccess: "owner",
        });
      });
      expect((await routes.request("/api/identity", { headers: await oauthHeaders("openid") })).status).toBe(403);
    }));
});
