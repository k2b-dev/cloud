import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { oauthTokens } from "../services/oauth-tokens";
import { serviceAccountCredentials } from "../services/service-account-credentials";
import type { ServiceAccount } from "../services/service-accounts";
import { session } from "../services/session";
import { buildProjectedUser } from "../services/session/user";
import { createCoreApiRouter } from "./index";

const user = buildProjectedUser({
  id: "11111111-1111-4111-8111-111111111111",
  uid: "person",
  display_name: "A Person",
  provider: "local",
  profile: "user",
});
const account: ServiceAccount = {
  id: "22222222-2222-4222-8222-222222222222",
  name: "Build agent",
  owner: { kind: "organization" },
  access: "own",
  managedBy: null,
  status: "active",
  appId: null,
  resourceType: null,
  resourceId: null,
  createdBy: user.id,
  createdAt: "2030-01-01T00:00:00Z",
};
/** As it comes from the database, which still stores the older word. */
const storedAgent = { ...account, kind: "agent" };
const unexpectedNotification = async (): Promise<never> => {
  throw new Error("Unexpected notification");
};
const { api: routes } = createCoreApiRouter({
  notifications: {
    sendNewBrowserSignIn: unexpectedNotification,
    sendMagicLink: unexpectedNotification,
    sendIpaLoginHint: unexpectedNotification,
    sendPasswordReset: unexpectedNotification,
  },
});
const spies: { mockRestore(): void }[] = [];
beforeEach(() => {
  spies.push(spyOn(session, "getToken").mockReturnValue(null));
  spies.push(spyOn(session, "appSessionFallback").mockReturnValue(null));
  spies.push(spyOn(oauthTokens, "verifyAccessToken").mockResolvedValue(null));
});
afterEach(() => {
  for (const spy of spies.splice(0).reverse()) spy.mockRestore();
});
const request = () => routes.request("/identity", { headers: { authorization: "Bearer fixture" } });

test("Core self identity returns only the authenticated person's identity", async () => {
  spies.push(spyOn(oauthTokens, "verifyAccessToken").mockResolvedValue({ kind: "user", user, scopes: ["read"], payload: {} }));
  const response = await request();
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(await response.json()).toEqual({ kind: "user", id: user.id, name: user.displayName || user.uid });
});

test("Core self identity requires a Cloud read scope for OAuth credentials", async () => {
  spies.push(spyOn(oauthTokens, "verifyAccessToken").mockResolvedValue({ kind: "user", user, scopes: ["openid"], payload: {} }));
  expect((await request()).status).toBe(403);
});

test("Core self identity says whose account it is, and whether it acts with all rights of its person", async () => {
  const verify = spyOn(oauthTokens, "verifyAccessToken");
  spies.push(verify);
  const person = { kind: "person", userId: user.id } as const;
  const space = { kind: "resource", ref: { type: "spaces.space", id: "space-1" } } as const;
  const sorts = [
    [{ kind: "agent", owner: { kind: "organization" }, access: "own" }, "organization", "own"],
    [{ kind: "user_delegated", owner: person, access: "owner" }, "person", "owner"],
    [{ kind: null, owner: person, access: "own" }, "person", "own"],
    [{ kind: "resource_bound", owner: space, access: "own" }, "object", "own"],
    [{ kind: "code", owner: space, access: "own" }, "code", "own"],
  ] as const;
  for (const [facts, serviceAccountOwner, serviceAccountAccess] of sorts) {
    verify.mockResolvedValue({
      kind: "service_account",
      serviceAccount: { ...account, ...facts },
      delegatedUser: facts.access === "owner" ? user : null,
      scopes: ["read"],
      oauthClientId: "fixture",
      payload: {},
    });
    const response = await request();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      kind: "service_account",
      id: account.id,
      name: account.name,
      serviceAccountOwner,
      serviceAccountAccess,
    });
  }
});

test("Core self identity accepts API keys without exposing credential or account metadata", async () => {
  spies.push(spyOn(serviceAccountCredentials, "isApiToken").mockReturnValue(true));
  spies.push(
    spyOn(serviceAccountCredentials, "authenticateApiToken").mockResolvedValue({
      serviceAccount: storedAgent,
      delegatedUser: null,
      credential: {
        id: "33333333-3333-4333-8333-333333333333",
        serviceAccountId: account.id,
        kind: "api_token",
        name: "Private credential",
        tokenPrefix: "private-prefix",
        status: "active",
        state: "active",
        scopes: ["read"],
        createdAt: "2030-01-01T00:00:00Z",
        expiresAt: null,
        lastUsedAt: null,
        createdBy: null,
        revokedAt: null,
        revokedBy: null,
      },
    }),
  );
  const response = await request();
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    kind: "service_account",
    id: account.id,
    name: account.name,
    serviceAccountOwner: "organization",
    serviceAccountAccess: "own",
  });
});

test("Core self identity refuses a credential the authentication service rejected", async () => {
  expect((await request()).status).toBe(401);
  expect((await routes.request("/identity")).status).toBe(401);
});
