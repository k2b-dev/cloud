import { afterEach, beforeAll, expect, mock, spyOn, test } from "bun:test";
import { Hono } from "hono";
import { createLocalJWKSet, exportJWK, generateKeyPair, type JWTVerifyGetKey, SignJWT } from "jose";
import type { ServiceAccount } from "../contracts/shared";
import type { AuthContext } from "../server";
import { requireInvocation } from "../server/middleware/invocation";
import { type CloudInvocationClaims, verifyInvocationToken } from "../services/identity/invocation-token";
import { buildProjectedUser } from "../services/session/user";
import { settingsService } from "../services/settings/app";
import { CORE_SETTINGS } from "../services/settings/core-settings";
import { registerSettings } from "../services/settings/defaults";
import * as diagnostics from "../services/settings/env-status";
import { createSettingsOpsRoutes, settingsInvocationOperation } from "./settings-ops";

const key = "test.env_migration";
registerSettings([
  { key: "test.application_setting", kind: "string", default: "", group: "test", description: "Setting without environment migration" },
  { key, kind: "string", default: "", group: "test", description: "Test setting", envBootstrap: () => undefined },
  {
    key: "test.custom_hook",
    adminWrite: "application",
    envBootstrap: () => undefined,
    kind: "string",
    default: "",
    group: "test",
    description: "Setting with an app-owned write hook",
  },
]);
const user = buildProjectedUser({ id: "11111111-1111-4111-8111-111111111111", provider: "local", profile: "user", effective_admin: true });
const serviceAccount: ServiceAccount = {
  id: "44444444-4444-4444-8444-444444444444",
  name: "Test personal access",
  owner: { kind: "person", userId: user.id },
  access: "owner",
  managedBy: null,
  status: "active",
  appId: null,
  resourceType: null,
  resourceId: null,
  createdBy: user.id,
  createdAt: "2026-01-01T00:00:00Z",
};
const credentialId = "55555555-5555-4555-8555-555555555555";
const kid = "33333333-3333-4333-8333-333333333333";
let signingKey: CryptoKey;
let verificationKey: JWTVerifyGetKey;
beforeAll(async () => {
  const pair = await generateKeyPair("RS256", { extractable: true });
  signingKey = pair.privateKey;
  verificationKey = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid, alg: "RS256", use: "sig" }] });
});
afterEach(() => mock.restore());
const claims = (method: string, route: string, credentialKind: "oauth" | "api_key" = "oauth"): CloudInvocationClaims => ({
  iss: "https://cloud.example",
  aud: "app:demo",
  token_use: "invocation",
  sub: credentialKind === "api_key" ? serviceAccount.id : user.id,
  principal_type: credentialKind === "api_key" ? "service_account" : "user",
  ...(credentialKind === "api_key" ? { delegated_user_id: user.id, credential_id: credentialId } : {}),
  access_subject_type: "user",
  access_subject_id: user.id,
  act: { sub: "app:core" },
  credential_kind: credentialKind,
  scopes: ["admin"],
  op: settingsInvocationOperation(method, route),
  schema_hash: null,
  ver: 1,
  jti: "22222222-2222-4222-8222-222222222222",
  iat: 100,
  nbf: 100,
  exp: 130,
});
const request = async (
  method: "GET" | "PUT",
  route: string,
  options: { admin?: boolean; scopes?: string[]; tokenRoute?: string; body?: unknown; credentialKind?: "oauth" | "api_key" } = {},
) => {
  const app = new Hono<AuthContext>()
    .use(
      "/_internal/settings/*",
      requireInvocation(
        (c) => ({
          targetAppId: "demo",
          operation: settingsInvocationOperation(c.req.method, new URL(c.req.url).pathname.slice("/_internal/settings/".length)),
          schemaHash: null,
        }),
        {
          getApp: async () => ({ id: "demo" }),
          verify: (token, expectation, verifyOptions) =>
            verifyInvocationToken(token, expectation, {
              ...verifyOptions,
              issuer: "https://cloud.example",
              key: verificationKey,
              now: new Date(110_000),
            }),
          resolve: async () => ({
            actor:
              options.credentialKind === "api_key"
                ? {
                    kind: "service_account",
                    serviceAccount,
                    credentialId,
                    delegatedUser: options.admin === false ? { ...user, roles: [] } : user,
                    scopes: options.scopes ?? ["admin"],
                  }
                : { kind: "user", user: options.admin === false ? { ...user, roles: [] } : user },
            accessSubject: { type: "user", userId: user.id },
            credentialKind: "invocation",
            scopes: options.scopes ?? ["admin"],
          }),
        },
      ),
    )
    .route(
      "/_internal/settings",
      createSettingsOpsRoutes([key, "test.custom_hook", "test.application_setting", ...Object.keys(CORE_SETTINGS)]),
    );
  const token = await new SignJWT(claims(method, options.tokenRoute ?? route, options.credentialKind))
    .setProtectedHeader({ alg: "RS256", kid, typ: "cloud-invocation+jwt" })
    .sign(signingKey);
  return app.request(`/_internal/settings/${route}`, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
};
test("a real signed admin invocation reaches app diagnostics without session reauthentication", async () => {
  const read = spyOn(diagnostics, "readEnvSettingsStatus").mockResolvedValue([]);
  expect((await request("GET", "env")).status).toBe(200);
  expect(read).toHaveBeenCalledTimes(1);
  expect((await request("GET", "env", { admin: false })).status).toBe(403);
  expect((await request("GET", "env", { scopes: ["read"] })).status).toBe(200);
  expect((await request("GET", "env", { tokenRoute: "other" })).status).toBe(401);
  expect(read).toHaveBeenCalledTimes(2);
});
test("migration repair rejects settings with custom write paths and carries replacement intent", async () => {
  const update = spyOn(settingsService.entry, "update").mockResolvedValue({ ok: true, data: undefined });
  expect((await request("PUT", "test.custom_hook", { body: { value: "changed" } })).status).toBe(400);
  expect(update).not.toHaveBeenCalled();
  expect((await request("PUT", key, { body: { value: "repaired", replaceUnreadable: true } })).status).toBe(200);
  expect(update).toHaveBeenCalledWith({
    key,
    value: "repaired",
    replaceUnreadable: true,
    locale: "en",
    audit: { action: "settings.update", outcome: "allowed", actor: { userId: user.id }, target: { type: "setting", id: key } },
  });
});
test("malformed encoded paths fail authentication without throwing", () => {
  expect(settingsInvocationOperation("GET", "%")).toBe("settings.invalid");
});

test("ordinary application settings accept writes without environment migration metadata", async () => {
  const update = spyOn(settingsService.entry, "update").mockResolvedValue({ ok: true, data: undefined });
  const response = await request("PUT", "test.application_setting", { body: { value: "configured" } });
  expect(response.status).toBe(200);
  expect(update).toHaveBeenCalledWith(expect.objectContaining({ key: "test.application_setting", value: "configured" }));
  expect((await request("PUT", "test.undeclared", { body: { value: "x" } })).status).toBe(400);
  expect((await request("PUT", "test.application_setting", { scopes: ["read"], body: { value: "x" } })).status).toBe(403);
  expect(update).toHaveBeenCalledTimes(1);
});

test.each([
  "freeipa.admin_groups",
  "freeipa.groups.admin",
  "freeipa.groups.base_sync",
  "freeipa.groups.base_ipa_realm",
  "app.url",
  "freeipa.enable",
  "freeipa.service_password",
  "user.app_approval.enabled",
  "user.app_approval.origin",
])("internal settings operations leave protected %s writes to Core", async (key) => {
  const update = spyOn(settingsService.entry, "update").mockResolvedValue({ ok: true, data: undefined });
  const response = await request("PUT", key, { body: { value: "changed" }, credentialKind: "api_key" });
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ code: "CORE_SETTINGS_REQUIRED" });
  expect(update).not.toHaveBeenCalled();
});
