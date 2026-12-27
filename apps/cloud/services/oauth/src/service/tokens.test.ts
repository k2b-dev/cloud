import { beforeAll, expect, setSystemTime, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { createMcpRoutes } from "@k2b/cloud/api";
import { type AuthContext, auth, v } from "@k2b/cloud/server";
import { oauthTokens, serviceAccounts } from "@k2b/cloud/services";
import { session } from "@k2b/cloud/services/session";
import { createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import * as settings from "@k2b/cloud/services/settings";
import { useTestSettings } from "@k2b/cloud/services/settings/settings.test-fixture";
import { Hono } from "hono";
import * as jose from "jose";
import { z } from "zod";
import { uniqueCallerAddress } from "../../../../../../scripts/fixtures/caller-address";
import { databaseSuite } from "../../../../../../scripts/fixtures/test-infra";
import "../../../../../../scripts/fixtures/authorization-preload";
import adminApiRoutes from "../api";
import { type OAuthAllowedProfile, type OAuthClient, type OAuthScope, OAuthScopeSchema } from "../contracts";
import { ConsentDecisionSchema, completeConsent } from "../frontend/consent-action";
import { migrate } from "../migrate";
import oauthRoutes from "../oauth";
import { oauthService } from "../service";
import { oauth } from "./oauth";

const withFrozenTime = async (run: () => Promise<void>) => {
  const [clock] = await sql<{ now: Date }[]>`SELECT now() AS now`;
  setSystemTime(clock!.now);
  try {
    await run();
  } finally {
    setSystemTime();
  }
};

const suite = databaseSuite();

const insertUser = async (options: { admin?: boolean } = {}) => {
  const suffix = crypto.randomUUID();
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO auth.users (uid, provider, profile, display_name, mail, given_name, sn, admin)
    VALUES (${`oauth-token-${suffix}`}, 'local', 'user', 'OAuth Token Test', ${`oauth-token-${suffix}@example.test`}, 'OAuth', 'Token', ${options.admin ?? false})
    RETURNING id
  `;
  return row!.id;
};

const insertGroup = async (name: string) => {
  const suffix = crypto.randomUUID();
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO auth.groups (cn, provider, name, description)
    VALUES (${`${name}-${suffix}`}, 'local', ${`${name}-${suffix}`}, ${`${name} group`})
    RETURNING id
  `;
  return row!.id;
};

const adminActor = (id: string) => ({ id, uid: `oauth-admin-${id}`, provider: "local", roles: ["admin"] });

const createSessionToken = createTestSession;

const currentEpoch = async (userId: string): Promise<number> => {
  const [user] = await sql<{ auth_epoch: string | number }[]>`SELECT auth_epoch FROM auth.users WHERE id = ${userId}::uuid`;
  if (!user) throw new Error("Missing test user");
  return Number(user.auth_epoch);
};

const activeRefreshFamily = async (params: Omit<Parameters<typeof oauth.refreshTokens.reserve>[0], "authEpoch">) => {
  const reserved = await oauth.refreshTokens.reserve({ ...params, authEpoch: await currentEpoch(params.userId) });
  await sql`UPDATE oauth.refresh_token_families SET status = 'active' WHERE id = ${reserved.familyId}::uuid`;
  return reserved;
};

// Exercise real code consumption and Core issuance, never a test-only signing bypass.
const createAuthorizationCode = async (params: Parameters<typeof oauth.codes.create>[0]): Promise<string> => {
  if (!params.scopes.includes("offline_access")) return oauth.codes.create(params);
  const token = await createTestSession(params.userId);
  const authenticated = await session.authenticate(token);
  if (!authenticated) throw new Error("Missing test browser session");
  return sql.begin((db) =>
    oauth.codes.create({
      ...params,
      db,
      browserSignIn: { userId: params.userId, sid: authenticated.data.sid },
    }),
  );
};

const createGrantedTokens = async (
  params: Omit<Parameters<typeof oauth.tokens.createTokens>[0], "authorityGrant" | "login" | "authEpoch">,
) => {
  const redirectUri = params.client.redirectUris[0]!;
  const code = await createAuthorizationCode({
    clientId: params.client.clientId,
    userId: params.userId,
    authEpoch: await currentEpoch(params.userId),
    redirectUri,
    scopes: params.scopes ?? params.client.scopes,
    resource: params.resource ?? undefined,
  });
  const consumed = await oauth.codes.consume({
    code,
    clientId: params.client.clientId,
    client: params.client,
    redirectUri,
    resource: params.resource ?? undefined,
  });
  if (!consumed || consumed.authEpoch === null) throw new Error("Test authorization code was rejected");
  return oauth.tokens.createTokens({
    login: { lifetimeSeconds: oauth.refreshTokens.DEFAULT_LOGIN_LIFETIME_SECONDS },
    ...params,
    audiences: consumed.audiences,
    authorityGrant: consumed.authorityGrant,
    authEpoch: consumed.authEpoch,
  });
};

const requestClientCredentialsToken = async (params: { clientId: string; clientSecret: string; scope?: string; resource?: string }) => {
  const body = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: params.clientId,
    client_secret: params.clientSecret,
  });
  if (params.scope) body.set("scope", params.scope);
  if (params.resource) body.set("resource", params.resource);

  return oauthRoutes.request("/oauth/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });
};

const actorProbe = () =>
  new Hono<AuthContext>().use(auth.requireRole("authenticated")).get("/probe", (c) => {
    const actor = c.get("actor");
    return c.json({
      actorKind: actor.kind,
      userId: actor.kind === "user" ? actor.user.id : (actor.delegatedUser?.id ?? null),
      serviceAccountId: actor.kind === "service_account" ? actor.serviceAccount.id : null,
      accessSubject: c.get("accessSubject"),
    });
  });

const consentActionRoutes = () =>
  new Hono<AuthContext>().post(
    "/oauth/consent",
    auth.requireRole("authenticated"),
    auth.requireUser(),
    v("form", ConsentDecisionSchema),
    (c) => completeConsent(c, c.req.valid("form")),
  );

suite("OAuth resource access tokens", () => {
  useTestSettings({ "app.url": "http://localhost:3000" });
  beforeAll(async () => {
    await migrate();
  });
  test("authorization-code access tokens resolve as user actors in Core auth", async () => {
    const userId = await insertUser();
    let clientId: string | null = null;

    try {
      const created = await oauth.clients.create({
        actor: adminActor(userId),
        data: {
          name: `User token client ${crypto.randomUUID()}`,
          redirectUris: ["https://client.example.test/callback"],
          scopes: ["openid", "profile", "email"],
          audiences: ["cloud", "test-api"],
          allowedProfiles: ["user"],
          accessMode: "profiles",
          allowedUserIds: [],
          allowedGroupIds: [],
          isPublic: false,
        },
      });
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      clientId = created.data.id;

      const tokens = await createGrantedTokens({
        userId,
        client: created.data,
      });

      const verified =
        (await oauthTokens.verifyAccessToken(tokens.accessToken)) ?? (await oauthTokens.verifyAccessToken(tokens.accessToken));
      expect(verified?.kind).toBe("user");
      expect(verified?.kind === "user" ? verified.user.id : null).toBe(userId);
      expect(jose.decodeJwt(tokens.accessToken)).toMatchObject({ sub: userId, id: userId });

      let response = await actorProbe().request("/probe", {
        headers: { Authorization: `Bearer ${tokens.accessToken}` },
      });
      if (response.status !== 200) {
        response = await actorProbe().request("/probe", { headers: { Authorization: `Bearer ${tokens.accessToken}` } });
      }
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        actorKind: "user",
        userId,
        serviceAccountId: null,
        accessSubject: { type: "user", userId },
      });
    } finally {
      if (clientId) await sql`DELETE FROM oauth.clients WHERE id = ${clientId}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });

  test("publishes and verifies Core authority keys while revoked kids fail closed", async () => {
    const issuer = "http://localhost:3000";
    const kid = crypto.randomUUID();
    const userId = crypto.randomUUID();
    const { privateKey, publicKey } = await jose.generateKeyPair("RS256", { extractable: true });
    const publicJwk = { ...(await jose.exportJWK(publicKey)), alg: "RS256", kid, use: "sig" };

    try {
      await sql`
        INSERT INTO auth.signing_keys (
          purpose, state, kid, alg, public_jwk, encrypted_private_jwk, encryption_key_id,
          created_at, activate_at, activated_at, sign_until, retired_at, verify_until
        ) VALUES (
          'oauth', 'retired', ${kid}, 'RS256', ${JSON.stringify(publicJwk)}::jsonb, 'not-used-by-oauth', 'test',
          now() - INTERVAL '2 hours', now() - INTERVAL '2 hours', now() - INTERVAL '2 hours',
          now() - INTERVAL '1 hour', now() - INTERVAL '30 minutes', now() + INTERVAL '1 hour'
        )
      `;
      const token = await new jose.SignJWT({
        token_use: "access",
        principal_type: "user",
        uid: "authority-user",
        id: userId,
        client_id: "authority-client",
        azp: "authority-client",
        scope: "openid",
      })
        .setProtectedHeader({ alg: "RS256", kid })
        .setIssuer(issuer)
        .setSubject(userId)
        .setAudience(["cloud", "authority-client"])
        .setIssuedAt()
        .setExpirationTime("1h")
        .setJti(crypto.randomUUID())
        .sign(privateKey);

      expect(await oauth.tokens.verifyAccessToken({ token, issuer })).toMatchObject({ id: userId, token_use: "access" });
      expect((await oauth.tokens.getJwks()).keys.map((key) => key.kid)).toContain(kid);

      await sql`UPDATE auth.signing_keys SET state = 'revoked', revoked_at = now() WHERE kid = ${kid}`;
      expect(await oauth.tokens.verifyAccessToken({ token, issuer })).not.toBeNull();
      oauth.tokens.clearOAuthVerifierCacheForTest();
      expect(await oauth.tokens.verifyAccessToken({ token, issuer })).toBeNull();
      expect((await oauth.tokens.getJwks()).keys.map((key) => key.kid)).not.toContain(kid);
    } finally {
      await sql`DELETE FROM auth.signing_keys WHERE kid = ${kid}`;
    }
  });

  test("authorization codes can only be consumed once under concurrent exchange", async () => {
    const userId = await insertUser();
    let clientId: string | null = null;

    try {
      const created = await oauth.clients.create({
        actor: adminActor(userId),
        data: {
          name: `Authorization code race client ${crypto.randomUUID()}`,
          redirectUris: ["https://client.example.test/callback"],
          scopes: ["openid", "profile", "email"],
          audiences: ["cloud"],
          allowedProfiles: ["user"],
          accessMode: "profiles",
          allowedUserIds: [],
          allowedGroupIds: [],
          isPublic: false,
        },
      });
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      clientId = created.data.id;

      const code = await createAuthorizationCode({
        clientId: created.data.clientId,
        userId,
        authEpoch: await currentEpoch(userId),
        redirectUri: "https://client.example.test/callback",
        scopes: created.data.scopes,
      });

      const results = await Promise.all([
        oauth.codes.consume({
          code,
          clientId: created.data.clientId,
          redirectUri: "https://client.example.test/callback",
        }),
        oauth.codes.consume({
          code,
          clientId: created.data.clientId,
          redirectUri: "https://client.example.test/callback",
        }),
      ]);

      expect(results.filter((result) => result !== null)).toHaveLength(1);
      const [consumedCode] = await sql<{ authority_issued_at: Date | null }[]>`
        SELECT authority_issued_at FROM oauth.codes WHERE code = ${code}
      `;
      expect(consumedCode?.authority_issued_at).toBeNull();
      expect(results.filter((result) => result === null)).toHaveLength(1);
    } finally {
      if (clientId) await sql`DELETE FROM oauth.clients WHERE id = ${clientId}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });

  test("authorization codes cannot outlive current client scope or resource policy", async () => {
    const userId = await insertUser();
    const oldResource = "https://old.example.test/api";
    let clientId: string | null = null;

    try {
      const created = await oauth.clients.create({
        actor: adminActor(userId),
        data: {
          name: `Code policy client ${crypto.randomUUID()}`,
          redirectUris: ["https://client.example.test/callback"],
          scopes: ["openid", "write"],
          audiences: [oldResource],
          allowedProfiles: ["user"],
          accessMode: "profiles",
          allowedUserIds: [],
          allowedGroupIds: [],
          isPublic: false,
        },
      });
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      clientId = created.data.id;

      const exchange = (code: string, resource?: string) => {
        const body = new URLSearchParams({
          grant_type: "authorization_code",
          client_id: created.data.clientId,
          client_secret: created.data.clientSecret,
          code,
          redirect_uri: "https://client.example.test/callback",
        });
        if (resource) body.set("resource", resource);
        return oauthRoutes.request("/oauth/token", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body,
        });
      };

      const scopedCode = await createAuthorizationCode({
        clientId: created.data.clientId,
        userId,
        authEpoch: await currentEpoch(userId),
        redirectUri: "https://client.example.test/callback",
        scopes: ["write"],
      });
      await oauth.clients.update({ id: clientId, data: { scopes: ["openid"] }, actor: adminActor(userId) });
      expect(await (await exchange(scopedCode)).json()).toMatchObject({ error: "invalid_grant" });

      await oauth.clients.update({ id: clientId, data: { scopes: ["openid", "write"] }, actor: adminActor(userId) });
      const resourceCode = await createAuthorizationCode({
        clientId: created.data.clientId,
        userId,
        authEpoch: await currentEpoch(userId),
        redirectUri: "https://client.example.test/callback",
        scopes: ["openid"],
        resource: oldResource,
      });
      await oauth.clients.update({
        id: clientId,
        data: { audiences: ["https://new.example.test/api"] },
        actor: adminActor(userId),
      });
      expect(await (await exchange(resourceCode, oldResource)).json()).toMatchObject({ error: "invalid_grant" });
    } finally {
      if (clientId) await sql`DELETE FROM oauth.clients WHERE id = ${clientId}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });

  test("authorization-code audience snapshots also bound the refresh family", async () => {
    const userId = await insertUser();
    let clientId: string | null = null;
    try {
      const created = await oauth.clients.create({
        actor: adminActor(userId),
        data: {
          name: `Audience snapshot client ${crypto.randomUUID()}`,
          redirectUris: ["https://client.example.test/callback"],
          scopes: ["openid", "offline_access"],
          audiences: ["cloud"],
          allowedProfiles: ["user"],
          accessMode: "profiles",
          allowedUserIds: [],
          allowedGroupIds: [],
          isPublic: false,
        },
      });
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      clientId = created.data.id;
      const code = await createAuthorizationCode({
        clientId: created.data.clientId,
        userId,
        authEpoch: await currentEpoch(userId),
        redirectUri: "https://client.example.test/callback",
        scopes: ["openid", "offline_access"],
      });
      await oauth.clients.update({
        id: clientId,
        actor: adminActor(userId),
        data: { audiences: ["cloud", "https://new.example.test/api"] },
      });
      const exchange = (body: Record<string, string>) =>
        oauthRoutes.request("/oauth/token", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            client_id: created.data.clientId,
            client_secret: created.data.clientSecret!,
            ...body,
          }),
        });
      const response = await exchange({ grant_type: "authorization_code", code, redirect_uri: "https://client.example.test/callback" });
      expect(response.status).toBe(200);
      const issued = (await response.json()) as { access_token: string; refresh_token: string };
      const expected = ["cloud", created.data.clientId];
      expect(jose.decodeJwt(issued.access_token).aud).toEqual(expected);
      const [family] = await sql<{ audiences: string[] }[]>`
        SELECT audiences FROM oauth.refresh_token_families WHERE client_id = ${created.data.clientId}
      `;
      expect(family?.audiences).toEqual(expected);
      const refreshed = await exchange({ grant_type: "refresh_token", refresh_token: issued.refresh_token });
      expect(refreshed.status).toBe(200);
      expect(jose.decodeJwt(((await refreshed.json()) as { access_token: string }).access_token).aud).toEqual(expected);
      const widerCode = await createAuthorizationCode({
        clientId: created.data.clientId,
        userId,
        authEpoch: await currentEpoch(userId),
        redirectUri: "https://client.example.test/callback",
        scopes: ["openid", "offline_access"],
      });
      await oauth.clients.update({ id: clientId, actor: adminActor(userId), data: { audiences: ["cloud"] } });
      const rejected = await exchange({
        grant_type: "authorization_code",
        code: widerCode,
        redirect_uri: "https://client.example.test/callback",
      });
      expect(await rejected.json()).toMatchObject({ error: "invalid_grant" });
    } finally {
      if (clientId) await sql`DELETE FROM oauth.clients WHERE id = ${clientId}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });

  test("authorization requests without scope use conservative default scopes", async () => {
    const userId = await insertUser();
    const sessionToken = await createSessionToken(userId);
    let clientId: string | null = null;

    try {
      const created = await oauth.clients.create({
        actor: adminActor(userId),
        data: {
          name: `Authorization scope default client ${crypto.randomUUID()}`,
          redirectUris: ["https://client.example.test/callback"],
          scopes: ["openid", "profile", "email", "offline_access", "read", "write"],
          audiences: ["cloud"],
          allowedProfiles: ["user"],
          accessMode: "profiles",
          allowedUserIds: [],
          allowedGroupIds: [],
          isPublic: false,
        },
      });
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      clientId = created.data.id;

      const authorizeResponse = await oauthRoutes.request(
        `/oauth/authorize?${new URLSearchParams({
          client_id: created.data.clientId,
          redirect_uri: "https://client.example.test/callback",
          response_type: "code",
        })}`,
        {
          headers: { cookie: `session_token=${sessionToken}` },
          redirect: "manual",
        },
      );
      expect(authorizeResponse.status).toBe(302);
      const location = authorizeResponse.headers.get("location");
      expect(location).toBeTruthy();
      const authorizationResult = new URL(location!);
      expect(authorizationResult.searchParams.get("iss")).toBe("http://localhost:3000");
      const code = authorizationResult.searchParams.get("code");
      expect(code).toBeTruthy();

      const consumed = await oauth.codes.consume({
        code: code!,
        clientId: created.data.clientId,
        redirectUri: "https://client.example.test/callback",
      });
      expect(consumed?.scopes).toEqual(["openid"]);
    } finally {
      await auth.session.revoke(sessionToken);
      if (clientId) await sql`DELETE FROM oauth.clients WHERE id = ${clientId}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });

  for (const [ttl, expected] of [
    ["2592000", 28800],
    [undefined, 7776000],
  ] as const) {
    test(`authorization-code ttl=${ttl ?? "omitted"} expires after ${expected} seconds`, async () => {
      const previous = await settings.get<number>("user.session.expiry_hours");
      const userId = await insertUser();
      let clientId: string | null = null;
      try {
        await settings.set("user.session.expiry_hours", 8);
        const created = await oauth.clients.create({
          actor: adminActor(userId),
          data: {
            name: `Login lifetime ${crypto.randomUUID()}`,
            redirectUris: ["https://client.example.test/callback"],
            scopes: ["openid", "offline_access"],
            audiences: ["cloud"],
            allowedProfiles: ["user"],
            accessMode: "profiles",
            allowedUserIds: [],
            allowedGroupIds: [],
            isPublic: false,
          },
        });
        if (!created.ok) throw new Error("Client setup failed");
        clientId = created.data.id;
        const code = await createAuthorizationCode({
          clientId: created.data.clientId,
          userId,
          authEpoch: await currentEpoch(userId),
          redirectUri: "https://client.example.test/callback",
          scopes: created.data.scopes,
        });
        const exchange = (requested?: string) =>
          oauthRoutes.request("/oauth/token", {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": uniqueCallerAddress() },
            body: new URLSearchParams({
              grant_type: "authorization_code",
              client_id: created.data.clientId,
              client_secret: created.data.clientSecret,
              code,
              redirect_uri: "https://client.example.test/callback",
              ...(requested === undefined ? {} : { ttl: requested }),
            }),
          });
        // Validation must reject these requests before consuming the code.
        for (const malformed of ["0", "-1", "abc", "1.5", "", "01", "1\n", "1000000000000000"]) {
          const response = await exchange(malformed);
          expect(response.status).toBe(400);
          expect(await response.json()).toEqual({ error: "invalid_request", error_description: "Token request validation failed" });
        }
        if (ttl !== undefined) {
          const lookup = spyOn(settings, "get").mockRejectedValueOnce(new Error("Settings temporarily unavailable"));
          try {
            const failed = await exchange(ttl);
            expect(failed.status).toBe(500);
            expect(await failed.json()).toMatchObject({ error: "server_error" });
            expect(lookup).toHaveBeenCalledTimes(1);
            expect(lookup).toHaveBeenCalledWith("user.session.expiry_hours");
          } finally {
            lookup.mockRestore();
          }
        }
        const response = await exchange(ttl);
        expect(response.status).toBe(200);
        const tokens: Record<string, unknown> = await response.json();
        expect(tokens.expires_in).toBe(3600);
        expect(Number.isInteger(tokens.refresh_token_expires_in)).toBe(true);
        expect(Number(tokens.refresh_token_expires_in)).toBeGreaterThanOrEqual(expected - 5);
        expect(Number(tokens.refresh_token_expires_in)).toBeLessThanOrEqual(expected);
        const [family] = await sql<{ expires_at: Date }[]>`
          SELECT family.expires_at FROM oauth.refresh_token_families family
          JOIN oauth.refresh_tokens token ON token.family_id = family.id
          WHERE token.token_prefix = ${String(tokens.refresh_token).split("_")[2]!}
        `;
        if (!family) throw new Error("Refresh family is missing");
        expect(family.expires_at.getTime() - Date.now()).toBeGreaterThanOrEqual((expected - 5) * 1000);
        expect(family.expires_at.getTime() - Date.now()).toBeLessThanOrEqual(expected * 1000);
        for (const token of [tokens.access_token, tokens.id_token]) {
          expect(jose.decodeJwt(String(token)).exp).toBeLessThanOrEqual(Math.floor(family.expires_at.getTime() / 1000));
        }
      } finally {
        await settings.set("user.session.expiry_hours", previous);
        if (clientId) await sql`DELETE FROM oauth.clients WHERE id = ${clientId}::uuid`;
        await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
      }
    });
  }

  test("refresh tokens rotate and reused tokens revoke the token family", async () => {
    const userId = await insertUser();
    let clientId: string | null = null;

    try {
      const created = await oauth.clients.create({
        actor: adminActor(userId),
        data: {
          name: `Refresh token client ${crypto.randomUUID()}`,
          redirectUris: ["https://client.example.test/callback"],
          scopes: ["openid", "profile", "email", "offline_access"],
          audiences: ["cloud"],
          allowedProfiles: ["user"],
          accessMode: "profiles",
          allowedUserIds: [],
          allowedGroupIds: [],
          isPublic: false,
        },
      });
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      clientId = created.data.id;

      const code = await createAuthorizationCode({
        clientId: created.data.clientId,
        userId,
        authEpoch: await currentEpoch(userId),
        redirectUri: "https://client.example.test/callback",
        scopes: created.data.scopes,
      });
      const codeBody = new URLSearchParams({
        grant_type: "authorization_code",
        client_id: created.data.clientId,
        client_secret: created.data.clientSecret,
        code,
        redirect_uri: "https://client.example.test/callback",
      });
      const codeResponse = await oauthRoutes.request("/oauth/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: codeBody,
      });
      expect(codeResponse.status).toBe(200);
      expect(codeResponse.headers.get("cache-control")).toBe("no-store");
      expect(codeResponse.headers.get("pragma")).toBe("no-cache");
      const codeToken = (await codeResponse.json()) as { refresh_token: string; scope: string };
      expect(codeToken.scope.split(" ")).toContain("offline_access");
      expect(codeToken.refresh_token.startsWith("cld_rt_")).toBe(true);

      const refreshBody = new URLSearchParams({
        grant_type: "refresh_token",
        client_id: created.data.clientId,
        client_secret: created.data.clientSecret,
        refresh_token: codeToken.refresh_token,
        scope: "openid offline_access",
      });
      const refreshResponse = await oauthRoutes.request("/oauth/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: refreshBody,
      });
      expect(refreshResponse.status).toBe(200);
      const refreshed = (await refreshResponse.json()) as { refresh_token: string; scope: string };
      expect(refreshed.refresh_token.startsWith("cld_rt_")).toBe(true);
      expect(refreshed.refresh_token).not.toBe(codeToken.refresh_token);
      expect(refreshed.scope).toBe("openid offline_access");

      const durableDownscopeResponse = await oauthRoutes.request("/oauth/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          client_id: created.data.clientId,
          client_secret: created.data.clientSecret,
          refresh_token: refreshed.refresh_token,
        }),
      });
      expect(durableDownscopeResponse.status).toBe(200);
      const durableDownscope = (await durableDownscopeResponse.json()) as { refresh_token: string; scope: string };
      expect(durableDownscope.scope).toBe("openid offline_access");

      const reuseResponse = await oauthRoutes.request("/oauth/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: refreshBody,
      });
      expect(reuseResponse.status).toBe(400);
      expect(reuseResponse.headers.get("cache-control")).toBe("no-store");
      expect(await reuseResponse.json()).toMatchObject({ error: "invalid_grant" });

      const revokedFamilyResponse = await oauthRoutes.request("/oauth/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          client_id: created.data.clientId,
          client_secret: created.data.clientSecret,
          refresh_token: durableDownscope.refresh_token,
        }),
      });
      expect(revokedFamilyResponse.status).toBe(400);
    } finally {
      if (clientId) await sql`DELETE FROM oauth.clients WHERE id = ${clientId}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });

  test("refresh issuance reservations release unclaimed failures and fail closed after issuance", async () => {
    const userId = await insertUser();
    let clientId: string | null = null;
    try {
      const created = await oauth.clients.create({
        actor: adminActor(userId),
        data: {
          name: `Refresh authority client ${crypto.randomUUID()}`,
          redirectUris: ["https://client.example.test/callback"],
          scopes: ["openid", "offline_access"],
          audiences: ["cloud"],
          allowedProfiles: ["user"],
          accessMode: "profiles",
          allowedUserIds: [],
          allowedGroupIds: [],
          isPublic: false,
        },
      });
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      clientId = created.data.id;

      const createGrant = () =>
        activeRefreshFamily({
          expiresAt: new Date(Date.now() + oauth.refreshTokens.DEFAULT_LOGIN_LIFETIME_SECONDS * 1000),
          userId,
          client: created.data,
          scopes: ["openid", "offline_access"],
          audiences: ["cloud", created.data.clientId],
        });

      const knownFailure = await createGrant();
      await expect(
        oauth.refreshTokens.rotate(knownFailure.refreshToken, created.data, undefined, undefined, async () => {
          throw new Error("definite signing failure");
        }),
      ).rejects.toThrow("definite signing failure");
      const [knownFamily] = await sql<{ status: string; revoked_reason: string | null }[]>`
        SELECT status, revoked_reason FROM oauth.refresh_token_families WHERE id = ${knownFailure.familyId}::uuid
      `;
      expect(knownFamily).toMatchObject({ status: "active", revoked_reason: null });

      const successful = await createGrant();
      const rotated = await oauth.refreshTokens.rotate(successful.refreshToken, created.data, undefined, undefined, async (grant) => {
        await sql`
          UPDATE oauth.refresh_tokens SET authority_issued_at = now()
          WHERE id = ${grant.authorityGrant.tokenId}::uuid AND authority_nonce = ${grant.authorityGrant.nonce}::uuid
        `;
      });
      expect(rotated.ok).toBe(true);
      if (rotated.ok) expect(rotated.refreshToken).not.toBe(successful.refreshToken);

      const replayRace = await createGrant();
      const firstRotation = await oauth.refreshTokens.rotate(replayRace.refreshToken, created.data, undefined, undefined, async (grant) => {
        await sql`
          UPDATE oauth.refresh_tokens SET authority_issued_at = now()
          WHERE id = ${grant.authorityGrant.tokenId}::uuid AND authority_nonce = ${grant.authorityGrant.nonce}::uuid
        `;
      });
      expect(firstRotation.ok).toBe(true);
      if (!firstRotation.ok) return;
      let entered!: () => void;
      let release!: () => void;
      const callbackEntered = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const callbackRelease = new Promise<void>((resolve) => {
        release = resolve;
      });
      const inFlight = oauth.refreshTokens.rotate(firstRotation.refreshToken, created.data, undefined, undefined, async () => {
        entered();
        await callbackRelease;
      });
      await callbackEntered;
      expect(await oauth.refreshTokens.rotate(replayRace.refreshToken, created.data)).toMatchObject({
        ok: false,
        error: "reuse_detected",
      });
      release();
      await expect(inFlight).rejects.toThrow("could not be finalized");
      const [racedFamily] = await sql<{ status: string; revoked_reason: string | null }[]>`
        SELECT status, revoked_reason FROM oauth.refresh_token_families WHERE id = ${replayRace.familyId}::uuid
      `;
      expect(racedFamily).toMatchObject({ status: "revoked", revoked_reason: "refresh_token_reuse" });
      const [issuingAfterReplay] = await sql<{ count: number }[]>`
        SELECT count(*)::int AS count FROM oauth.refresh_tokens
        WHERE family_id = ${replayRace.familyId}::uuid AND status = 'issuing'
      `;
      expect(issuingAfterReplay?.count).toBe(0);

      const unknownFailure = await createGrant();
      await expect(
        oauth.refreshTokens.rotate(unknownFailure.refreshToken, created.data, undefined, undefined, async (grant) => {
          await sql`
            UPDATE oauth.refresh_tokens SET authority_issued_at = now()
            WHERE id = ${grant.authorityGrant.tokenId}::uuid AND authority_nonce = ${grant.authorityGrant.nonce}::uuid
          `;
          throw new Error("unknown response outcome");
        }),
      ).rejects.toThrow("unknown response outcome");
      const [unknownFamily] = await sql<{ status: string; revoked_reason: string | null }[]>`
        SELECT status, revoked_reason FROM oauth.refresh_token_families WHERE id = ${unknownFailure.familyId}::uuid
      `;
      expect(unknownFamily).toMatchObject({ status: "revoked", revoked_reason: "authority_issuance_failed" });
      expect((await oauth.refreshTokens.rotate(unknownFailure.refreshToken, created.data)).ok).toBe(false);

      const stranded = await createGrant();
      await sql`
        UPDATE oauth.refresh_tokens
        SET status = 'issuing', authority_nonce = gen_random_uuid(), authority_reserved_at = now() - INTERVAL '10 minutes'
        WHERE family_id = ${stranded.familyId}::uuid
      `;
      await oauth.refreshTokens.cleanup();
      const [strandedFamily] = await sql<{ status: string; revoked_reason: string | null }[]>`
        SELECT status, revoked_reason FROM oauth.refresh_token_families WHERE id = ${stranded.familyId}::uuid
      `;
      expect(strandedFamily).toMatchObject({ status: "revoked", revoked_reason: "authority_issuance_stranded" });
    } finally {
      if (clientId) await sql`DELETE FROM oauth.clients WHERE id = ${clientId}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });

  test("loopback redirect validation allows ephemeral native app ports only for matching paths", async () => {
    const client = {
      id: crypto.randomUUID(),
      name: "Loopback client",
      description: null,
      clientId: "loopback-client",
      redirectUris: ["http://127.0.0.1/callback"],
      logoutUri: null,
      scopes: ["openid", "offline_access"],
      audiences: ["cloud"],
      serviceAccountId: null,
      allowedProfiles: ["user"],
      accessMode: "profiles",
      accessUsers: [],
      accessGroups: [],
      registrationKind: "managed",
      isPublic: true,
      allowDeviceGrant: false,
      createdAt: new Date().toISOString(),
      createdBy: null,
    } satisfies OAuthClient;

    expect(oauth.clients.validateRedirectUri(client, "http://127.0.0.1:49152/callback")).toBe(true);
    expect(oauth.clients.validateRedirectUri(client, "http://[::1]:49152/callback")).toBe(false);
    expect(oauth.clients.validateRedirectUri(client, "http://127.0.0.1:49152/other")).toBe(false);
    expect(oauth.clients.validateRedirectUri(client, "https://127.0.0.1/callback")).toBe(false);
    expect(oauth.clients.validateRedirectUri(client, "http://example.test/callback")).toBe(false);
    expect(
      oauth.clients.validateRedirectUri({ ...client, redirectUris: ["http://localhost/callback"] }, "http://localhost:49152/callback"),
    ).toBe(false);
  });

  test("OAuth discovery advertises native-client and RFC 8707 capabilities", async () => {
    const configuration = oauth.tokens.getOpenIdConfiguration("https://cloud.example.test");

    expect(configuration.grant_types_supported).toContain("authorization_code");
    expect(configuration.grant_types_supported).toContain("refresh_token");
    expect(configuration.scopes_supported).toContain("offline_access");
    expect(configuration.scopes_supported).toEqual(OAuthScopeSchema.options);
    expect(configuration.token_endpoint_auth_methods_supported).toContain("none");
    expect(configuration.registration_endpoint).toBe("https://cloud.example.test/oauth/register");
    expect(configuration.revocation_endpoint).toBe("https://cloud.example.test/oauth/revoke");
    expect(configuration.code_challenge_methods_supported).toEqual(["S256"]);
    expect(configuration.resource_parameter_supported).toBe(true);
    expect(configuration.cloud_login_ttl_supported).toBe(true);
    expect(configuration.cloud_login_hint_supported).toBe(true);
    const response = await oauthRoutes.request("/.well-known/oauth-authorization-server");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      issuer: "http://localhost:3000",
      registration_endpoint: "http://localhost:3000/oauth/register",
      resource_parameter_supported: true,
      cloud_login_ttl_supported: true,
      cloud_login_hint_supported: true,
    });
    const jwks = await oauthRoutes.request("/.well-known/jwks.json");
    expect(jwks.status).toBe(200);
    expect(jwks.headers.get("cache-control")).toBe("public, max-age=300, must-revalidate");
    const etag = jwks.headers.get("etag");
    expect(etag).toBeTruthy();
    if (!etag) throw new Error("JWKS response did not include an ETag");
    const unchanged = await oauthRoutes.request("/.well-known/jwks.json", { headers: { "if-none-match": etag } });
    expect(unchanged.status).toBe(304);
  });

  test("dynamically registers repeatable public client names without credentials", async () => {
    const clientIds: string[] = [];
    try {
      for (const redirectUri of ["http://127.0.0.1:49152/callback", "http://localhost:49153/callback"]) {
        const response = await oauthRoutes.request("/oauth/register", {
          method: "POST",
          headers: { "content-type": "application/json", "x-forwarded-for": crypto.randomUUID() },
          body: JSON.stringify({
            client_name: "MCP test client",
            application_type: "native",
            redirect_uris: [redirectUri],
            grant_types: ["authorization_code", "refresh_token"],
            response_types: ["code"],
            token_endpoint_auth_method: "none",
          }),
        });
        expect(response.status).toBe(201);
        expect(response.headers.get("cache-control")).toBe("no-store");
        const registered = (await response.json()) as {
          application_type?: string;
          client_id: string;
          client_secret?: string;
          scope: string;
        };
        expect(registered.client_id).toBeTruthy();
        expect(registered.application_type).toBe("native");
        expect(registered.client_secret).toBeUndefined();
        expect(registered.scope.split(" ")).toEqual(["openid", "profile", "email", "offline_access", "read", "write"]);
        clientIds.push(registered.client_id);

        const client = await oauth.clients.getByClientId({ clientId: registered.client_id });
        expect(client).toMatchObject({
          name: "MCP test client",
          audiences: [],
          registrationKind: "dynamic",
          isPublic: true,
          createdBy: null,
        });
      }
      expect(new Set(clientIds).size).toBe(2);
    } finally {
      for (const clientId of clientIds) await sql`DELETE FROM oauth.clients WHERE client_id = ${clientId}`;
    }
  });

  test("paginates and filters OAuth clients in PostgreSQL", async () => {
    const marker = `pagination-${crypto.randomUUID()}`;
    const clients = await Promise.all(
      ["one", "two", "three"].map((suffix) =>
        oauth.clients.registerDynamic({
          name: `${marker}-${suffix}`,
          redirectUris: [`http://127.0.0.1:${49160 + suffix.length}/callback`],
          scopes: ["read"],
        }),
      ),
    );

    try {
      const first = await oauthService.client.list({ pagination: { page: 1, perPage: 2 }, filter: { query: marker } });
      const second = await oauthService.client.list({ pagination: { page: 2, perPage: 2 }, filter: { query: marker } });
      expect(first).toMatchObject({ page: 1, perPage: 2, total: 3, hasNext: true });
      expect(first.items).toHaveLength(2);
      expect(second).toMatchObject({ page: 2, perPage: 2, total: 3, hasNext: false });
      expect(second.items).toHaveLength(1);
      expect(new Set([...first.items, ...second.items].map((client) => client.id))).toEqual(new Set(clients.map((client) => client.id)));
    } finally {
      for (const client of clients) await sql`DELETE FROM oauth.clients WHERE id = ${client.id}::uuid`;
    }
  });

  test("returns the bounded OAuth client page contract from the admin API", async () => {
    const userId = await insertUser({ admin: true });
    const sessionToken = await createSessionToken(userId);
    const marker = `api-pagination-${crypto.randomUUID()}`;
    const clients = await Promise.all(
      ["one", "two", "three"].map((suffix) =>
        oauth.clients.registerDynamic({
          name: `${marker}-${suffix}`,
          redirectUris: [`http://127.0.0.1:${49200 + suffix.length}/callback`],
          scopes: ["read"],
        }),
      ),
    );

    try {
      const response = await adminApiRoutes.request(`/?page=2&per_page=2&search=${encodeURIComponent(marker)}`, {
        headers: { cookie: `session_token=${sessionToken}` },
      });
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        clients: OAuthClient[];
        pagination: { page: number; per_page: number; total: number; total_pages: number; has_next: boolean };
      };
      expect(body.clients).toHaveLength(1);
      expect(body.pagination).toEqual({ page: 2, per_page: 2, total: 3, total_pages: 2, has_next: false });
    } finally {
      await auth.session.revoke(sessionToken);
      for (const client of clients) await sql`DELETE FROM oauth.clients WHERE id = ${client.id}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });

  test("dynamic registration preserves an explicitly restricted scope", async () => {
    let clientId: string | null = null;
    try {
      const response = await oauthRoutes.request("/oauth/register", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": crypto.randomUUID() },
        body: JSON.stringify({
          client_name: "Read-only MCP client",
          application_type: "native",
          redirect_uris: ["http://127.0.0.1:49154/callback"],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
          scope: "read",
        }),
      });
      expect(response.status).toBe(201);
      const registered = (await response.json()) as { client_id: string; scope: string };
      clientId = registered.client_id;
      expect(registered.scope).toBe("read");
      expect((await oauth.clients.getByClientId({ clientId }))?.scopes).toEqual(["read"]);
    } finally {
      if (clientId) await sql`DELETE FROM oauth.clients WHERE client_id = ${clientId}`;
    }
  });

  test("rejects unsafe dynamic client metadata before persistence", async () => {
    const response = await oauthRoutes.request("/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": crypto.randomUUID() },
      body: JSON.stringify({
        client_name: "Unsafe client",
        redirect_uris: ["http://attacker.example/callback"],
        token_endpoint_auth_method: "none",
      }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "invalid_redirect_uri" });
  });

  test("bounds dynamic registration transport input", async () => {
    const wrongType = await oauthRoutes.request("/oauth/register", {
      method: "POST",
      headers: { "content-type": "text/plain", "x-forwarded-for": crypto.randomUUID() },
      body: "not json",
    });
    expect(wrongType.status).toBe(415);
    expect(wrongType.headers.get("cache-control")).toBe("no-store");

    const tooLarge = await oauthRoutes.request("/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": crypto.randomUUID() },
      body: JSON.stringify({ client_name: "x".repeat(9_000), redirect_uris: ["http://127.0.0.1/callback"] }),
    });
    expect(tooLarge.status).toBe(413);
    expect(await tooLarge.json()).toMatchObject({ error: "invalid_client_metadata" });
  });

  test("rate-limits anonymous dynamic registration attempts", async () => {
    const forwardedFor = crypto.randomUUID();
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 11; attempt += 1) {
      const response = await oauthRoutes.request("/oauth/register", {
        method: "POST",
        headers: { "content-type": "text/plain", "x-forwarded-for": forwardedFor },
        body: "not json",
      });
      statuses.push(response.status);
    }
    expect(statuses.slice(0, 10)).toEqual(Array(10).fill(415));
    expect(statuses[10]).toBe(429);
  });

  test("cleans only abandoned dynamic registrations", async () => {
    const clients = await Promise.all([
      oauth.clients.registerDynamic({
        name: "Unused dynamic client",
        redirectUris: ["http://127.0.0.1:49154/callback"],
        scopes: ["read"],
      }),
      oauth.clients.registerDynamic({
        name: "Authorized dynamic client",
        redirectUris: ["http://127.0.0.1:49155/callback"],
        scopes: ["read"],
      }),
    ]);
    try {
      await sql`UPDATE oauth.clients SET created_at = now() - INTERVAL '2 hours' WHERE id IN (${clients[0].id}::uuid, ${clients[1].id}::uuid)`;
      await oauth.clients.markDynamicAuthorized({ id: clients[1].id });

      expect(await oauth.clients.cleanupUnusedDynamic()).toBeGreaterThanOrEqual(1);
      expect(await oauth.clients.get({ id: clients[0].id })).toBeNull();
      expect(await oauth.clients.get({ id: clients[1].id })).not.toBeNull();
    } finally {
      await sql`DELETE FROM oauth.clients WHERE id IN (${clients[0].id}::uuid, ${clients[1].id}::uuid)`;
    }
  });

  test("requires one-time browser consent before a dynamic client can exchange a resource-bound code", async () => {
    const userId = await insertUser();
    const sessionToken = await createSessionToken(userId);
    const resource = "http://localhost:3000/api/mcp/v1";
    const redirectUri = "http://127.0.0.1:49152/callback";
    const verifier = "dynamic-client-verifier-0123456789-abcdefghi";
    const challenge = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))).toBase64({
      alphabet: "base64url",
      omitPadding: true,
    });
    let clientId: string | null = null;

    try {
      const client = await oauth.clients.registerDynamic({
        name: "Consent test client",
        redirectUris: [redirectUri],
        scopes: ["offline_access", "read", "write"],
      });
      clientId = client.clientId;

      const authorize = (state: string) =>
        oauthRoutes.request(
          `/oauth/authorize?${new URLSearchParams({
            client_id: client.clientId,
            redirect_uri: redirectUri,
            response_type: "code",
            scope: "offline_access read write",
            resource,
            state,
            code_challenge: challenge,
            code_challenge_method: "S256",
          })}`,
          { headers: { cookie: `session_token=${sessionToken}` }, redirect: "manual" },
        );

      const approvalStart = await authorize("approval-state");
      expect(approvalStart.status).toBe(302);
      const consentLocation = approvalStart.headers.get("location");
      expect(consentLocation).toStartWith("/oauth/consent?request=");
      const requestId = new URL(consentLocation!, "http://localhost:3000").searchParams.get("request");
      expect(requestId).toBeTruthy();

      const crossOriginApproval = await consentActionRoutes().request("/oauth/consent", {
        method: "POST",
        headers: {
          cookie: `session_token=${sessionToken}`,
          "content-type": "application/x-www-form-urlencoded",
          origin: "https://attacker.example",
        },
        body: new URLSearchParams({ request: requestId!, decision: "approve" }),
        redirect: "manual",
      });
      expect(crossOriginApproval.headers.get("location")).toBe("/oauth/error?error=origin_invalid");

      const approve = await consentActionRoutes().request("/oauth/consent", {
        method: "POST",
        headers: {
          cookie: `session_token=${sessionToken}`,
          "content-type": "application/x-www-form-urlencoded",
          origin: "http://localhost:3000",
        },
        body: new URLSearchParams({ request: requestId!, decision: "approve" }),
        redirect: "manual",
      });
      expect(approve.status).toBe(302);
      const callback = new URL(approve.headers.get("location")!);
      expect(callback.origin + callback.pathname).toBe(redirectUri);
      expect(callback.searchParams.get("state")).toBe("approval-state");
      expect(callback.searchParams.get("iss")).toBe("http://localhost:3000");
      const code = callback.searchParams.get("code");
      expect(code).toBeTruthy();
      const [authorizedClient] = await sql<{ authorized_at: Date | null }[]>`
        SELECT authorized_at FROM oauth.clients WHERE id = ${client.id}::uuid
      `;
      expect(authorizedClient?.authorized_at).toBeInstanceOf(Date);

      const replay = await consentActionRoutes().request("/oauth/consent", {
        method: "POST",
        headers: { cookie: `session_token=${sessionToken}`, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ request: requestId!, decision: "approve" }),
        redirect: "manual",
      });
      expect(replay.headers.get("location")).toBe("/oauth/error?error=consent_invalid");

      const exchange = await oauthRoutes.request("/oauth/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          client_id: client.clientId,
          code: code!,
          redirect_uri: redirectUri,
          resource,
          code_verifier: verifier,
        }),
      });
      expect(exchange.status).toBe(200);
      const tokens = (await exchange.json()) as { access_token: string; refresh_token: string; id_token?: string };
      expect(await oauthTokens.verifyAccessToken(tokens.access_token, resource)).not.toBeNull();
      expect(await oauthTokens.verifyAccessToken(tokens.access_token)).toBeNull();
      expect(tokens.refresh_token).toStartWith("cld_rt_");
      expect(tokens).not.toHaveProperty("id_token");

      const refresh = await oauthRoutes.request("/oauth/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          client_id: client.clientId,
          refresh_token: tokens.refresh_token,
          resource,
        }),
      });
      expect(refresh.status).toBe(200);
      const refreshed = (await refresh.json()) as { access_token: string; refresh_token: string; id_token?: string };
      expect(await oauthTokens.verifyAccessToken(refreshed.access_token, resource)).not.toBeNull();
      expect(refreshed.refresh_token).toStartWith("cld_rt_");
      expect(refreshed).not.toHaveProperty("id_token");

      const denialStart = await authorize("denial-state");
      const denialRequest = new URL(denialStart.headers.get("location")!, "http://localhost:3000").searchParams.get("request");
      const deny = await consentActionRoutes().request("/oauth/consent", {
        method: "POST",
        headers: { cookie: `session_token=${sessionToken}`, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ request: denialRequest!, decision: "deny" }),
        redirect: "manual",
      });
      const denialCallback = new URL(deny.headers.get("location")!);
      expect(denialCallback.searchParams.get("error")).toBe("access_denied");
      expect(denialCallback.searchParams.get("state")).toBe("denial-state");
      expect(denialCallback.searchParams.get("iss")).toBe("http://localhost:3000");

      const foreignResource = await oauthRoutes.request(
        `/oauth/authorize?${new URLSearchParams({
          client_id: client.clientId,
          redirect_uri: redirectUri,
          response_type: "code",
          scope: "read",
          resource: "https://other.example/api/mcp/v1",
          code_challenge: challenge,
          code_challenge_method: "S256",
        })}`,
        { headers: { cookie: `session_token=${sessionToken}` }, redirect: "manual" },
      );
      expect(foreignResource.status).toBe(302);
      const foreignResourceCallback = new URL(foreignResource.headers.get("location")!);
      expect(foreignResourceCallback.searchParams.get("error")).toBe("invalid_target");
      expect(foreignResourceCallback.searchParams.get("iss")).toBe("http://localhost:3000");

      const immutableUpdate = await oauth.clients.update({
        id: client.id,
        data: { name: "Changed by administrator" },
        actor: adminActor(userId),
      });
      expect(immutableUpdate).toMatchObject({ ok: false, status: 400 });

      const revoked = await oauth.clients.delete_({
        id: client.id,
        actor: { id: userId, uid: `oauth-admin-${userId}`, provider: "local", roles: ["admin"] },
      });
      expect(revoked.ok).toBe(true);
      if (revoked.ok) clientId = null;
      expect(await oauthTokens.verifyAccessToken(tokens.access_token, resource)).toBeNull();

      const refreshAfterRevocation = await oauthRoutes.request("/oauth/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          client_id: client.clientId,
          refresh_token: refreshed.refresh_token,
          resource,
        }),
      });
      expect(refreshAfterRevocation.status).toBe(401);
      expect(await refreshAfterRevocation.json()).toMatchObject({ error: "invalid_client" });
    } finally {
      await auth.session.revoke(sessionToken);
      if (clientId) await sql`DELETE FROM oauth.clients WHERE client_id = ${clientId}`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });

  test("keeps seeded first-party clients immutable and non-revocable through the admin lifecycle", async () => {
    const userId = await insertUser();
    try {
      const client = await oauth.clients.getByClientId({ clientId: "cloud-cli" });
      expect(client?.registrationKind).toBe("first_party");
      expect(await oauth.clients.update({ id: client!.id, data: { name: "Changed Cloud CLI" }, actor: adminActor(userId) })).toMatchObject({
        ok: false,
        status: 400,
      });
      expect(
        await oauth.clients.delete_({
          id: client!.id,
          actor: { id: userId, uid: `oauth-admin-${userId}`, provider: "local", roles: ["admin"] },
        }),
      ).toMatchObject({ ok: false, status: 400 });
    } finally {
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });

  test("migration restores Cloud CLI invariants and creator deletion preserves managed clients", async () => {
    const creatorId = await insertUser();
    const accessUserId = await insertUser();
    const accessGroupId = await insertGroup("oauth-migration");
    let managedClientId: string | null = null;

    try {
      const cloudCli = await oauth.clients.getByClientId({ clientId: "cloud-cli" });
      expect(cloudCli).not.toBeNull();
      await sql`
        UPDATE oauth.clients
        SET name = 'Legacy CLI',
          description = NULL,
          redirect_uris = ARRAY['https://wrong.example/callback'],
          scopes = ARRAY['admin'],
          audiences = ARRAY['wrong'],
          allowed_profiles = ARRAY['guest'],
          access_mode = 'specific',
          registration_kind = 'managed',
          is_public = false,
          client_secret_hash = 'legacy-secret'
        WHERE id = ${cloudCli!.id}::uuid
      `;
      await sql`INSERT INTO oauth.client_access_users (client_id, user_id) VALUES (${cloudCli!.id}::uuid, ${accessUserId}::uuid)`;
      await sql`INSERT INTO oauth.client_access_groups (client_id, group_id) VALUES (${cloudCli!.id}::uuid, ${accessGroupId}::uuid)`;
      const [legacyFamily] = await sql<{ id: string }[]>`
        INSERT INTO oauth.refresh_token_families (client_id, user_id, scopes, audiences, resource, expires_at)
        VALUES (
          'cloud-cli',
          ${accessUserId}::uuid,
          ARRAY['offline_access', 'read'],
          ARRAY['https://legacy.example.test/api'],
          NULL,
          now() + INTERVAL '30 days'
        )
        RETURNING id
      `;
      await sql`
        INSERT INTO oauth.refresh_tokens (family_id, token_prefix, secret_hash, generation, expires_at)
        VALUES (${legacyFamily!.id}::uuid, ${crypto.randomUUID().replaceAll("-", "").slice(0, 24)}, 'legacy', 1, now() + INTERVAL '30 days')
      `;

      await migrate();
      await migrate();
      const restored = await oauth.clients.getByClientId({ clientId: "cloud-cli" });
      expect(restored).toMatchObject({
        name: "Cloud CLI",
        redirectUris: ["http://127.0.0.1/callback", "http://[::1]/callback"],
        scopes: ["openid", "profile", "email", "offline_access", "read", "write", "admin"],
        audiences: ["cloud"],
        serviceAccountId: null,
        allowedProfiles: ["user", "guest"],
        accessMode: "profiles",
        accessUsers: [],
        accessGroups: [],
        registrationKind: "first_party",
        isPublic: true,
      });
      const [secretRow] = await sql<{ client_secret_hash: string | null }[]>`
        SELECT client_secret_hash FROM oauth.clients WHERE id = ${cloudCli!.id}::uuid
      `;
      expect(secretRow?.client_secret_hash).toBeNull();
      const [legacyGrant] = await sql<{ family_status: string; token_status: string; revoked_reason: string | null }[]>`
        SELECT family.status AS family_status, token.status AS token_status, family.revoked_reason
        FROM oauth.refresh_token_families family
        JOIN oauth.refresh_tokens token ON token.family_id = family.id
        WHERE family.id = ${legacyFamily!.id}::uuid
      `;
      expect(legacyGrant).toEqual({
        family_status: "revoked",
        token_status: "revoked",
        revoked_reason: "legacy_resource_binding_migration",
      });

      const managed = await oauth.clients.create({
        actor: adminActor(creatorId),
        data: {
          name: `Creator lifecycle client ${crypto.randomUUID()}`,
          redirectUris: ["https://client.example.test/callback"],
          scopes: ["openid"],
          audiences: ["cloud"],
          allowedProfiles: ["user"],
          accessMode: "profiles",
          allowedUserIds: [],
          allowedGroupIds: [],
          isPublic: true,
        },
      });
      expect(managed.ok).toBe(true);
      if (!managed.ok) return;
      managedClientId = managed.data.id;

      await sql`DELETE FROM auth.users WHERE id = ${creatorId}::uuid`;
      expect(await oauth.clients.get({ id: managedClientId })).toMatchObject({ createdBy: null });
    } finally {
      if (managedClientId) await sql`DELETE FROM oauth.clients WHERE id = ${managedClientId}::uuid`;
      await sql`DELETE FROM auth.users WHERE id IN (${creatorId}::uuid, ${accessUserId}::uuid)`;
      await sql`DELETE FROM auth.groups WHERE id = ${accessGroupId}::uuid`;
    }
  });

  test("concurrent managed client patches preserve independent fields", async () => {
    const userId = await insertUser();
    let clientId: string | null = null;
    try {
      const created = await oauth.clients.create({
        actor: adminActor(userId),
        data: {
          name: `Concurrent client ${crypto.randomUUID()}`,
          description: "before",
          redirectUris: ["https://client.example.test/callback"],
          scopes: ["openid"],
          audiences: ["cloud"],
          allowedProfiles: ["user"],
          accessMode: "profiles",
          allowedUserIds: [],
          allowedGroupIds: [],
          isPublic: true,
        },
      });
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      clientId = created.data.id;

      await Promise.all([
        oauth.clients.update({ id: clientId, data: { name: "Concurrent name" }, actor: adminActor(userId) }),
        oauth.clients.update({ id: clientId, data: { description: "Concurrent description" }, actor: adminActor(userId) }),
      ]);
      expect(await oauth.clients.get({ id: clientId })).toMatchObject({
        name: "Concurrent name",
        description: "Concurrent description",
      });
    } finally {
      if (clientId) await sql`DELETE FROM oauth.clients WHERE id = ${clientId}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });

  test("token endpoint failures are non-cacheable and machine-readable", async () => {
    const response = await oauthRoutes.request("/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "unsupported" }),
    });
    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("pragma")).toBe("no-cache");
    expect(await response.json()).toEqual({ error: "invalid_request", error_description: "Token request validation failed" });

    const mixedAuthentication = await oauthRoutes.request("/oauth/token", {
      method: "POST",
      headers: {
        authorization: `Basic ${btoa("basic-client:secret")}`,
        "content-type": "application/x-www-form-urlencoded",
        "x-forwarded-for": crypto.randomUUID(),
      },
      body: new URLSearchParams({ grant_type: "refresh_token", client_id: "body-client", refresh_token: "invalid" }),
    });
    expect(mixedAuthentication.status).toBe(400);
    expect(await mixedAuthentication.json()).toMatchObject({ error: "invalid_request" });

    const malformedBasic = await oauthRoutes.request("/oauth/token", {
      method: "POST",
      headers: {
        authorization: "Basic not-base64!",
        "content-type": "application/x-www-form-urlencoded",
        "x-forwarded-for": crypto.randomUUID(),
      },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: "invalid" }),
    });
    expect(malformedBasic.status).toBe(401);
    expect(malformedBasic.headers.get("www-authenticate")).toBe('Basic realm="oauth"');

    const oversized = await oauthRoutes.request("/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": crypto.randomUUID() },
      body: new URLSearchParams({ grant_type: "refresh_token", client_id: "client", refresh_token: "x".repeat(17_000) }),
    });
    expect(oversized.status).toBe(413);
    expect(oversized.headers.get("cache-control")).toBe("no-store");
    expect(await oversized.json()).toMatchObject({ error: "invalid_request" });

    const invalidResource = await oauthRoutes.request("/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": crypto.randomUUID() },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id: "client",
        refresh_token: "invalid",
        resource: "https://cloud.example/api#fragment",
      }),
    });
    expect(invalidResource.status).toBe(400);
    expect(await invalidResource.json()).toMatchObject({ error: "invalid_target" });
  });

  test("preserves public authority errors while releasing refresh attempts proven unclaimed", async () => {
    const userId = await insertUser();
    const originalCredential = process.env.CLOUD_OAUTH_BROKER_SECRET;
    const originalCoreOrigin = process.env.CLOUD_CORE_INTERNAL_ORIGIN;
    const originalFetch = globalThis.fetch;
    let clientId: string | null = null;
    try {
      const created = await oauth.clients.create({
        actor: adminActor(userId),
        data: {
          name: `Authority error client ${crypto.randomUUID()}`,
          redirectUris: ["https://client.example.test/callback"],
          scopes: ["openid", "offline_access"],
          audiences: ["cloud"],
          allowedProfiles: ["user"],
          accessMode: "profiles",
          allowedUserIds: [],
          allowedGroupIds: [],
          isPublic: false,
        },
      });
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      clientId = created.data.id;
      process.env.CLOUD_OAUTH_BROKER_SECRET = "abababababababababababababababababababababababababababababababab";
      process.env.CLOUD_CORE_INTERNAL_ORIGIN = "http://core.internal:3000";
      let authorityCalls = 0;
      globalThis.fetch = Object.assign(
        async () => {
          authorityCalls += 1;
          return new Response(null, { status: 403 });
        },
        { preconnect: originalFetch.preconnect },
      );

      await expect(
        oauth.tokens.createTokens({
          userId,
          client: created.data,
          authorityGrant: { kind: "refresh_token", tokenId: userId, nonce: userId },
          login: { endsAt: new Date(Date.now() + 999) },
        }),
      ).rejects.toBeInstanceOf(oauth.tokens.OAuthAuthorityGrantRejectedError);
      expect(authorityCalls).toBe(0);

      const code = await createAuthorizationCode({
        clientId: created.data.clientId,
        userId,
        authEpoch: await currentEpoch(userId),
        redirectUri: "https://client.example.test/callback",
        scopes: ["openid"],
      });
      const codeResponse = await oauthRoutes.request("/oauth/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          client_id: created.data.clientId,
          client_secret: created.data.clientSecret,
          code,
          redirect_uri: "https://client.example.test/callback",
        }),
      });
      expect(codeResponse.status).toBe(400);
      expect(await codeResponse.json()).toMatchObject({ error: "invalid_grant" });

      const rejectedRefresh = await activeRefreshFamily({
        expiresAt: new Date(Date.now() + oauth.refreshTokens.DEFAULT_LOGIN_LIFETIME_SECONDS * 1000),
        userId,
        client: created.data,
        scopes: ["openid", "offline_access"],
        audiences: ["cloud", created.data.clientId],
      });
      const refreshRequest = (token: string) =>
        oauthRoutes.request("/oauth/token", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            grant_type: "refresh_token",
            client_id: created.data.clientId,
            client_secret: created.data.clientSecret,
            refresh_token: token,
          }),
        });
      const rejectedResponse = await refreshRequest(rejectedRefresh.refreshToken);
      expect(rejectedResponse.status).toBe(400);
      expect(await rejectedResponse.json()).toMatchObject({ error: "invalid_grant" });
      const [releasedFamily] = await sql<{ status: string }[]>`
        SELECT status FROM oauth.refresh_token_families WHERE id = ${rejectedRefresh.familyId}::uuid
      `;
      expect(releasedFamily?.status).toBe("active");

      const unknownRefresh = await activeRefreshFamily({
        expiresAt: new Date(Date.now() + oauth.refreshTokens.DEFAULT_LOGIN_LIFETIME_SECONDS * 1000),
        userId,
        client: created.data,
        scopes: ["openid", "offline_access"],
        audiences: ["cloud", created.data.clientId],
      });
      globalThis.fetch = Object.assign(
        async () => {
          throw new Error("unknown Core response outcome");
        },
        { preconnect: originalFetch.preconnect },
      );
      const unknownResponse = await refreshRequest(unknownRefresh.refreshToken);
      expect(unknownResponse.status).toBe(500);
      expect(await unknownResponse.json()).toMatchObject({ error: "server_error" });
      const [unclaimedFamily] = await sql<{ status: string }[]>`
        SELECT status FROM oauth.refresh_token_families WHERE id = ${unknownRefresh.familyId}::uuid
      `;
      expect(unclaimedFamily?.status).toBe("active");
    } finally {
      globalThis.fetch = originalFetch;
      if (originalCredential === undefined) delete process.env.CLOUD_OAUTH_BROKER_SECRET;
      else process.env.CLOUD_OAUTH_BROKER_SECRET = originalCredential;
      if (originalCoreOrigin === undefined) delete process.env.CLOUD_CORE_INTERNAL_ORIGIN;
      else process.env.CLOUD_CORE_INTERNAL_ORIGIN = originalCoreOrigin;
      if (clientId) await sql`DELETE FROM oauth.clients WHERE id = ${clientId}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });

  test("UserInfo accepts only active openid user access tokens for the issuing client", async () => {
    const userId = await insertUser();
    let clientId: string | null = null;

    try {
      const created = await oauth.clients.create({
        actor: adminActor(userId),
        data: {
          name: `UserInfo client ${crypto.randomUUID()}`,
          redirectUris: ["https://client.example.test/callback"],
          scopes: ["openid", "email", "read"],
          audiences: ["cloud", "http://localhost:3000/api/mcp/v1"],
          allowedProfiles: ["user"],
          accessMode: "profiles",
          allowedUserIds: [],
          allowedGroupIds: [],
          isPublic: false,
        },
      });
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      clientId = created.data.id;

      const tokens = await createGrantedTokens({
        userId,
        client: created.data,
        scopes: ["openid", "email"],
      });
      const userInfo = (token: string) => oauthRoutes.request("/oauth/userinfo", { headers: { authorization: `Bearer ${token}` } });

      const valid = await userInfo(tokens.accessToken);
      expect(valid.status).toBe(200);
      expect(valid.headers.get("cache-control")).toBe("no-store");
      expect(await valid.json()).toMatchObject({ id: userId });
      expect((await userInfo(tokens.idToken!)).status).toBe(401);

      const noOpenId = await createGrantedTokens({
        userId,
        client: created.data,
        scopes: ["read"],
      });
      expect((await userInfo(noOpenId.accessToken)).status).toBe(403);

      const resourceBound = await createGrantedTokens({
        userId,
        client: created.data,
        scopes: ["openid"],
        audiences: ["http://localhost:3000/api/mcp/v1"],
        resource: "http://localhost:3000/api/mcp/v1",
      });
      expect((await userInfo(resourceBound.accessToken)).status).toBe(401);

      await sql`UPDATE auth.users SET account_expires = now() - INTERVAL '1 minute' WHERE id = ${userId}::uuid`;
      expect((await userInfo(tokens.accessToken)).status).toBe(401);

      await sql`UPDATE auth.users SET account_expires = NULL WHERE id = ${userId}::uuid`;
      await sql`DELETE FROM oauth.clients WHERE id = ${clientId}::uuid`;
      clientId = null;
      expect((await userInfo(tokens.accessToken)).status).toBe(401);
    } finally {
      if (clientId) await sql`DELETE FROM oauth.clients WHERE id = ${clientId}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });

  test("the ID token and UserInfo tell a connected application the same about an administrator, with and without groups", async () => {
    const userId = await insertUser({ admin: true });
    const groupId = await insertGroup("claims");
    let clientId: string | null = null;
    try {
      await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${userId}::uuid, ${groupId}::uuid)`;
      const [person] = await sql<{ uid: string; mail: string }[]>`SELECT uid, mail FROM auth.users WHERE id = ${userId}::uuid`;
      const [group] = await sql<{ name: string }[]>`SELECT name FROM auth.groups WHERE id = ${groupId}::uuid`;
      const created = await oauth.clients.create({
        actor: adminActor(userId),
        data: {
          name: `Claims client ${crypto.randomUUID()}`,
          redirectUris: ["https://client.example.test/callback"],
          scopes: ["openid", "profile", "email", "groups"],
          audiences: ["cloud"],
          allowedProfiles: ["user"],
          accessMode: "profiles",
          allowedUserIds: [],
          allowedGroupIds: [],
          isPublic: false,
        },
      });
      if (!created.ok) throw new Error(created.error);
      clientId = created.data.id;
      const claims = {
        sub: userId,
        id: userId,
        uid: person!.uid,
        name: "OAuth Token Test",
        display_name: "OAuth Token Test",
        given_name: "OAuth",
        family_name: "Token",
        email: person!.mail,
      };
      for (const scopes of [
        ["openid", "profile", "email"],
        ["openid", "profile", "email", "groups"],
      ] satisfies OAuthScope[][]) {
        const expected = scopes.includes("groups") ? { ...claims, groups: [group!.name] } : claims;
        const tokens = await createGrantedTokens({ userId, client: created.data, scopes });
        const response = await oauthRoutes.request("/oauth/userinfo", { headers: { authorization: `Bearer ${tokens.accessToken}` } });
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual(expected);
        const { iss, aud, exp, iat, ...idToken } = jose.decodeJwt(tokens.idToken!);
        expect(aud).toBe(created.data.clientId);
        expect(idToken).toEqual(expected);
      }
    } finally {
      if (clientId) await sql`DELETE FROM oauth.clients WHERE id = ${clientId}::uuid`;
      await sql`DELETE FROM auth.groups WHERE id = ${groupId}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });

  test("expired accounts cannot authorize or refresh, failed refreshes do not rotate, and expiry ends earlier sign-ins", async () => {
    const userId = await insertUser();
    const sessionToken = await createSessionToken(userId);
    let clientId: string | null = null;

    try {
      const created = await oauth.clients.create({
        actor: adminActor(userId),
        data: {
          name: `Account lifecycle client ${crypto.randomUUID()}`,
          redirectUris: ["https://client.example.test/callback"],
          scopes: ["openid", "offline_access", "read"],
          audiences: ["cloud"],
          allowedProfiles: ["user"],
          accessMode: "profiles",
          allowedUserIds: [],
          allowedGroupIds: [],
          isPublic: false,
        },
      });
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      clientId = created.data.id;

      const issued = await createGrantedTokens({
        userId,
        client: created.data,
        scopes: ["openid", "offline_access", "read"],
        issueRefreshToken: true,
      });
      expect(issued.refreshToken).toBeTruthy();

      await sql`UPDATE auth.users SET account_expires = now() - INTERVAL '1 minute' WHERE id = ${userId}::uuid`;
      const refresh = () =>
        oauthRoutes.request("/oauth/token", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            grant_type: "refresh_token",
            client_id: created.data.clientId,
            client_secret: created.data.clientSecret,
            refresh_token: issued.refreshToken!,
          }),
        });
      const denied = await refresh();
      expect(denied.status).toBe(400);
      expect(await denied.json()).toMatchObject({ error: "invalid_grant" });

      await sql`UPDATE auth.users SET account_expires = NULL WHERE id = ${userId}::uuid`;
      const rotated = await refresh();
      expect(rotated.status).toBe(200);
      const current = String(((await rotated.json()) as { refresh_token: string }).refresh_token);

      // A request of the expired account signs it out everywhere, which also ends its OAuth sign-ins.
      await sql`UPDATE auth.users SET account_expires = now() - INTERVAL '1 minute' WHERE id = ${userId}::uuid`;
      const authorize = await oauthRoutes.request(
        `/oauth/authorize?${new URLSearchParams({
          client_id: created.data.clientId,
          redirect_uri: "https://client.example.test/callback",
          response_type: "code",
          scope: "openid read",
        })}`,
        { headers: { cookie: `session_token=${sessionToken}` }, redirect: "manual" },
      );
      expect(authorize.status).toBe(302);
      expect(authorize.headers.get("location")).toStartWith("/auth/login?");

      await sql`UPDATE auth.users SET account_expires = NULL WHERE id = ${userId}::uuid`;
      const ended = await oauthRoutes.request("/oauth/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          client_id: created.data.clientId,
          client_secret: created.data.clientSecret,
          refresh_token: current,
        }),
      });
      expect(ended.status).toBe(400);
      expect(await ended.json()).toMatchObject({ error: "invalid_grant" });
    } finally {
      await auth.session.revoke(sessionToken);
      if (clientId) await sql`DELETE FROM oauth.clients WHERE id = ${clientId}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });

  test("public clients must use PKCE S256", async () => {
    const userId = await insertUser();
    let clientId: string | null = null;

    try {
      const created = await oauth.clients.create({
        actor: adminActor(userId),
        data: {
          name: `Public PKCE client ${crypto.randomUUID()}`,
          redirectUris: ["http://127.0.0.1/callback"],
          scopes: ["openid"],
          audiences: ["cloud"],
          allowedProfiles: ["user"],
          accessMode: "profiles",
          allowedUserIds: [],
          allowedGroupIds: [],
          isPublic: true,
        },
      });
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      clientId = created.data.id;

      const missingMethod = await oauthRoutes.request(
        `/oauth/authorize?${new URLSearchParams({
          client_id: created.data.clientId,
          redirect_uri: "http://127.0.0.1:49152/callback",
          response_type: "code",
          code_challenge: "a".repeat(43),
        })}`,
      );
      expect(missingMethod.status).toBe(302);
      expect(new URL(missingMethod.headers.get("location")!).searchParams.get("error")).toBe("invalid_request");

      const plainMethod = await oauthRoutes.request(
        `/oauth/authorize?${new URLSearchParams({
          client_id: created.data.clientId,
          redirect_uri: "http://127.0.0.1:49152/callback",
          response_type: "code",
          code_challenge: "a".repeat(43),
          code_challenge_method: "plain",
        })}`,
      );
      expect(plainMethod.status).toBe(302);
      expect(new URL(plainMethod.headers.get("location")!).searchParams.get("error")).toBe("invalid_request");
    } finally {
      if (clientId) await sql`DELETE FROM oauth.clients WHERE id = ${clientId}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });

  test("confidential clients reject PKCE plain", async () => {
    const userId = await insertUser();
    let clientId: string | null = null;

    try {
      const created = await oauth.clients.create({
        actor: adminActor(userId),
        data: {
          name: `Confidential PKCE client ${crypto.randomUUID()}`,
          redirectUris: ["https://client.example.test/callback"],
          scopes: ["openid"],
          audiences: ["cloud"],
          allowedProfiles: ["user"],
          accessMode: "profiles",
          allowedUserIds: [],
          allowedGroupIds: [],
          isPublic: false,
        },
      });
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      clientId = created.data.id;

      const response = await oauthRoutes.request(
        `/oauth/authorize?${new URLSearchParams({
          client_id: created.data.clientId,
          redirect_uri: "https://client.example.test/callback",
          response_type: "code",
          code_challenge: "a".repeat(43),
          code_challenge_method: "plain",
        })}`,
      );
      expect(response.status).toBe(302);
      expect(new URL(response.headers.get("location")!).searchParams.get("error")).toBe("invalid_request");
    } finally {
      if (clientId) await sql`DELETE FROM oauth.clients WHERE id = ${clientId}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });

  test("refresh tokens keep the original grant audiences after client changes", async () => {
    const userId = await insertUser();
    let clientId: string | null = null;

    try {
      const created = await oauth.clients.create({
        actor: adminActor(userId),
        data: {
          name: `Refresh audience client ${crypto.randomUUID()}`,
          redirectUris: ["https://client.example.test/callback"],
          scopes: ["openid", "offline_access"],
          audiences: ["old-api"],
          allowedProfiles: ["user"],
          accessMode: "profiles",
          allowedUserIds: [],
          allowedGroupIds: [],
          isPublic: false,
        },
      });
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      clientId = created.data.id;

      const code = await createAuthorizationCode({
        clientId: created.data.clientId,
        userId,
        authEpoch: await currentEpoch(userId),
        redirectUri: "https://client.example.test/callback",
        scopes: created.data.scopes,
      });
      const codeResponse = await oauthRoutes.request("/oauth/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          client_id: created.data.clientId,
          client_secret: created.data.clientSecret,
          code,
          redirect_uri: "https://client.example.test/callback",
        }),
      });
      expect(codeResponse.status).toBe(200);
      const codeToken = (await codeResponse.json()) as { access_token: string; refresh_token: string };
      const initialPayload = jose.decodeJwt(codeToken.access_token);
      const initialAudience = Array.isArray(initialPayload.aud) ? initialPayload.aud : [initialPayload.aud];

      await sql`
        UPDATE oauth.clients
        SET audiences = ARRAY['old-api', 'new-api']
        WHERE id = ${clientId}::uuid
      `;

      const refreshResponse = await oauthRoutes.request("/oauth/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          client_id: created.data.clientId,
          client_secret: created.data.clientSecret,
          refresh_token: codeToken.refresh_token,
        }),
      });
      expect(refreshResponse.status).toBe(200);
      const refreshed = (await refreshResponse.json()) as { access_token: string };
      const payload = jose.decodeJwt(refreshed.access_token);
      const audience = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
      expect(audience).toEqual(initialAudience);
      expect(audience).toContain("cloud");
      expect(audience).toContain(created.data.clientId);
      expect(audience).toContain("old-api");
      expect(audience).not.toContain("new-api");
    } finally {
      if (clientId) await sql`DELETE FROM oauth.clients WHERE id = ${clientId}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });

  test("authorization codes and refresh families stay bound to one MCP resource", async () => {
    const userId = await insertUser();
    const sessionToken = await createSessionToken(userId);
    const resource = "https://cloud.example/api/mcp/v1";
    let clientId: string | null = null;

    try {
      const created = await oauth.clients.create({
        actor: adminActor(userId),
        data: {
          name: `MCP resource client ${crypto.randomUUID()}`,
          redirectUris: ["https://client.example.test/callback"],
          scopes: ["openid", "offline_access", "read", "write"],
          audiences: [resource],
          allowedProfiles: ["user"],
          accessMode: "profiles",
          allowedUserIds: [],
          allowedGroupIds: [],
          isPublic: true,
        },
      });
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      clientId = created.data.id;

      const verifier = "mcp-public-client-verifier-0123456789-abcdef";
      const challenge = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))).toBase64({
        alphabet: "base64url",
        omitPadding: true,
      });
      const authorize = await oauthRoutes.request(
        `/oauth/authorize?${new URLSearchParams({
          client_id: created.data.clientId,
          redirect_uri: "https://client.example.test/callback",
          response_type: "code",
          scope: "openid offline_access read write",
          resource,
          code_challenge: challenge,
          code_challenge_method: "S256",
        })}`,
        { headers: { cookie: `session_token=${sessionToken}` }, redirect: "manual" },
      );
      expect(authorize.status).toBe(302);
      const code = new URL(authorize.headers.get("location")!).searchParams.get("code");
      expect(code).toBeTruthy();
      const exchange = (requestedResource?: string) => {
        const body = new URLSearchParams({
          grant_type: "authorization_code",
          client_id: created.data.clientId,
          code: code!,
          redirect_uri: "https://client.example.test/callback",
          code_verifier: verifier,
        });
        if (requestedResource) body.set("resource", requestedResource);
        return oauthRoutes.request("/oauth/token", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body,
        });
      };

      expect((await exchange()).status).toBe(400);
      const codeResponse = await exchange(resource);
      expect(codeResponse.status).toBe(200);
      const codeToken = (await codeResponse.json()) as { access_token: string; refresh_token: string };
      expect(await oauthTokens.verifyAccessToken(codeToken.access_token, resource)).not.toBeNull();
      expect(await oauthTokens.verifyAccessToken(codeToken.access_token)).toBeNull();
      expect(await oauthTokens.verifyAccessToken(codeToken.access_token, "https://other.example/api/mcp/v1")).toBeNull();
      const resourceProbe = new Hono<AuthContext>()
        .use(auth.requireRole("authenticated", { oauthAudience: ["cloud", resource] }))
        .get("/probe", (c) => c.json({ actor: c.get("actor").kind, scopes: c.get("oauthScopes") }));
      const probe = await resourceProbe.request("/probe", {
        headers: { Authorization: `Bearer ${codeToken.access_token}` },
      });
      expect(probe.status).toBe(200);
      expect(await probe.json()).toEqual({ actor: "user", scopes: ["openid", "offline_access", "read", "write"] });

      const mcp = createMcpRoutes({
        getAppUrl: async () => "cloud.example",
        listApps: async () => [],
        limit: async (_c, next) => next(),
      });
      const mcpResponse = await mcp.request("/mcp/v1", {
        method: "POST",
        headers: {
          authorization: `Bearer ${codeToken.access_token}`,
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      });
      expect(mcpResponse.status).toBe(200);
      expect(await mcpResponse.json()).toMatchObject({ result: { tools: expect.any(Array) } });

      const refresh = (requestedResource: string, scope?: string) =>
        oauthRoutes.request("/oauth/token", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            grant_type: "refresh_token",
            client_id: created.data.clientId,
            client_secret: created.data.clientSecret,
            refresh_token: codeToken.refresh_token,
            resource: requestedResource,
            ...(scope ? { scope } : {}),
          }),
        });
      expect((await refresh("https://other.example/api/mcp/v1")).status).toBe(400);
      const invalidScope = await refresh(resource, "admin");
      expect(invalidScope.status).toBe(400);
      expect(await invalidScope.json()).toMatchObject({ error: "invalid_scope" });
      const refreshResponse = await refresh(resource);
      expect(refreshResponse.status).toBe(200);
      const refreshed = (await refreshResponse.json()) as { access_token: string };
      expect(await oauthTokens.verifyAccessToken(refreshed.access_token, resource)).not.toBeNull();
      expect(await oauthTokens.verifyAccessToken(refreshed.access_token)).toBeNull();
    } finally {
      await auth.session.revoke(sessionToken);
      if (clientId) await sql`DELETE FROM oauth.clients WHERE id = ${clientId}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });

  test("refresh token revocation invalidates the grant without exposing token details", async () => {
    const userId = await insertUser();
    let clientId: string | null = null;

    try {
      const created = await oauth.clients.create({
        actor: adminActor(userId),
        data: {
          name: `Refresh token revocation client ${crypto.randomUUID()}`,
          redirectUris: ["https://client.example.test/callback"],
          scopes: ["openid", "profile", "email", "offline_access"],
          audiences: ["cloud"],
          allowedProfiles: ["user"],
          accessMode: "profiles",
          allowedUserIds: [],
          allowedGroupIds: [],
          isPublic: false,
        },
      });
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      clientId = created.data.id;

      const code = await createAuthorizationCode({
        clientId: created.data.clientId,
        userId,
        authEpoch: await currentEpoch(userId),
        redirectUri: "https://client.example.test/callback",
        scopes: created.data.scopes,
      });
      const codeResponse = await oauthRoutes.request("/oauth/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          client_id: created.data.clientId,
          client_secret: created.data.clientSecret,
          code,
          redirect_uri: "https://client.example.test/callback",
        }),
      });
      expect(codeResponse.status).toBe(200);
      const codeToken = (await codeResponse.json()) as { access_token: string; refresh_token: string };

      const revokeResponse = await oauthRoutes.request("/oauth/revoke", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          token: codeToken.refresh_token,
          token_type_hint: "access_token",
          client_id: created.data.clientId,
          client_secret: created.data.clientSecret,
        }),
      });
      expect(revokeResponse.status).toBe(200);
      expect(await oauthTokens.verifyAccessToken(codeToken.access_token)).not.toBeNull();

      const refreshResponse = await oauthRoutes.request("/oauth/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          client_id: created.data.clientId,
          client_secret: created.data.clientSecret,
          refresh_token: codeToken.refresh_token,
        }),
      });
      expect(refreshResponse.status).toBe(400);

      await sql`
        UPDATE oauth.refresh_token_families
        SET revoked_at = now() - INTERVAL '2 days'
        WHERE client_id = ${created.data.clientId}
      `;
      expect(await oauth.refreshTokens.cleanup()).toBeGreaterThanOrEqual(1);
      const [remaining] = await sql<{ count: number }[]>`
        SELECT COUNT(*)::int AS count
        FROM oauth.refresh_token_families
        WHERE client_id = ${created.data.clientId}
      `;
      expect(remaining?.count).toBe(0);
    } finally {
      if (clientId) await sql`DELETE FROM oauth.clients WHERE id = ${clientId}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });

  test("specific client access allows direct users and recursive group members only", async () => {
    const creatorId = await insertUser();
    const directUserId = await insertUser();
    const nestedUserId = await insertUser();
    const deniedUserId = await insertUser();
    const parentGroupId = await insertGroup("oauth-parent");
    const childGroupId = await insertGroup("oauth-child");
    let clientId: string | null = null;

    try {
      await sql`INSERT INTO auth.group_groups_v2 (parent_group_id, child_group_id) VALUES (${parentGroupId}::uuid, ${childGroupId}::uuid)`;
      await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${nestedUserId}::uuid, ${childGroupId}::uuid)`;

      const created = await oauth.clients.create({
        actor: adminActor(creatorId),
        data: {
          name: `Specific access client ${crypto.randomUUID()}`,
          redirectUris: ["https://client.example.test/callback"],
          scopes: ["openid", "profile", "email"],
          audiences: ["cloud"],
          allowedProfiles: ["user", "guest"],
          accessMode: "specific",
          allowedUserIds: [directUserId],
          allowedGroupIds: [parentGroupId],
          isPublic: false,
        },
      });
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      clientId = created.data.id;

      expect(
        await oauth.clients.canAuthorizeUser({
          client: created.data,
          user: { id: directUserId, uid: directUserId, provider: "local", profile: "user" },
        }),
      ).toBe(true);
      expect(
        await oauth.clients.canAuthorizeUser({
          client: created.data,
          user: { id: nestedUserId, uid: nestedUserId, provider: "local", profile: "user" },
        }),
      ).toBe(true);
      expect(
        await oauth.clients.canAuthorizeUser({
          client: created.data,
          user: { id: deniedUserId, uid: deniedUserId, provider: "local", profile: "user" },
        }),
      ).toBe(false);
    } finally {
      if (clientId) await sql`DELETE FROM oauth.clients WHERE id = ${clientId}::uuid`;
      await sql`DELETE FROM auth.user_groups_v2 WHERE user_id IN (${directUserId}::uuid, ${nestedUserId}::uuid, ${deniedUserId}::uuid)`;
      await sql`DELETE FROM auth.group_groups_v2 WHERE parent_group_id = ${parentGroupId}::uuid OR child_group_id = ${childGroupId}::uuid`;
      await sql`DELETE FROM auth.groups WHERE id IN (${parentGroupId}::uuid, ${childGroupId}::uuid)`;
      await sql`DELETE FROM auth.users WHERE id IN (${creatorId}::uuid, ${directUserId}::uuid, ${nestedUserId}::uuid, ${deniedUserId}::uuid)`;
    }
  });

  test("client credentials resolve as resource service-account actors and validate scope/resource", async () => {
    const userId = await insertUser();
    let clientId: string | null = null;
    let serviceAccountId: string | null = null;

    try {
      const serviceAccount = await serviceAccounts.createResourceBound({
        name: `OAuth resource service ${crypto.randomUUID()}`,
        appId: "oauth-test",
        resourceType: "fixture",
        resourceId: crypto.randomUUID(),
        createdBy: userId,
      });
      expect(serviceAccount.ok).toBe(true);
      if (!serviceAccount.ok) return;
      serviceAccountId = serviceAccount.data.id;

      const publicBinding = await oauth.clients.create({
        actor: adminActor(userId),
        data: {
          name: `Invalid public service token client ${crypto.randomUUID()}`,
          redirectUris: [],
          scopes: ["read"],
          audiences: ["cloud"],
          serviceAccountId: serviceAccount.data.id,
          allowedProfiles: ["user"],
          accessMode: "profiles",
          allowedUserIds: [],
          allowedGroupIds: [],
          isPublic: true,
        },
      });
      expect(publicBinding.ok).toBe(false);

      const created = await oauth.clients.create({
        actor: adminActor(userId),
        data: {
          name: `Service token client ${crypto.randomUUID()}`,
          redirectUris: [],
          scopes: ["read", "write"],
          audiences: ["cloud", "https://oauth-test.example/api"],
          serviceAccountId: serviceAccount.data.id,
          allowedProfiles: ["user"],
          accessMode: "profiles",
          allowedUserIds: [],
          allowedGroupIds: [],
          isPublic: false,
        },
      });
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      clientId = created.data.id;

      for (const resource of ["oauth-test-api", "https://oauth-test.example/api#fragment"]) {
        const response = await requestClientCredentialsToken({
          clientId: created.data.clientId,
          clientSecret: created.data.clientSecret,
          scope: "read",
          resource,
        });
        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({ error: "invalid_target" });
      }

      const invalidScope = await requestClientCredentialsToken({
        clientId: created.data.clientId,
        clientSecret: created.data.clientSecret,
        scope: "admin",
      });
      expect(invalidScope.status).toBe(400);

      const invalidResource = await requestClientCredentialsToken({
        clientId: created.data.clientId,
        clientSecret: created.data.clientSecret,
        scope: "read",
        resource: "https://other.example/api",
      });
      expect(invalidResource.status).toBe(400);

      const tokenResponse = await requestClientCredentialsToken({
        clientId: created.data.clientId,
        clientSecret: created.data.clientSecret,
        scope: "read",
        resource: "https://oauth-test.example/api",
      });
      expect(tokenResponse.status).toBe(200);
      const tokenBody = (await tokenResponse.json()) as {
        access_token: string;
        token_type: string;
        id_token?: string;
        scope: string;
      };
      expect(tokenBody.token_type).toBe("Bearer");
      expect(tokenBody).not.toHaveProperty("id_token");
      expect(tokenBody.scope).toBe("read");

      const verified = await oauthTokens.verifyAccessToken(tokenBody.access_token, "https://oauth-test.example/api");
      expect(verified?.kind).toBe("service_account");
      expect(verified?.kind === "service_account" ? verified.serviceAccount.id : null).toBe(serviceAccount.data.id);
      expect(await oauthTokens.verifyAccessToken(tokenBody.access_token)).toBeNull();

      const resourceProbe = new Hono<AuthContext>()
        .use(auth.requireRole("authenticated", { oauthAudience: "https://oauth-test.example/api" }))
        .get("/probe", (c) => {
          const actor = c.get("actor");
          return c.json({
            actorKind: actor.kind,
            userId: c.get("user")?.id ?? null,
            serviceAccountId: actor.kind === "service_account" ? actor.serviceAccount.id : null,
            accessSubject: c.get("accessSubject"),
          });
        });
      const response = await resourceProbe.request("/probe", {
        headers: { Authorization: `Bearer ${tokenBody.access_token}` },
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        actorKind: "service_account",
        userId: null,
        serviceAccountId: serviceAccount.data.id,
        accessSubject: { type: "service_account", serviceAccountId: serviceAccount.data.id },
      });
    } finally {
      if (clientId) await sql`DELETE FROM oauth.clients WHERE id = ${clientId}::uuid`;
      if (serviceAccountId) await sql`DELETE FROM auth.service_accounts WHERE id = ${serviceAccountId}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });

  test("client credentials of an agent account act as that standalone principal until the account is disabled", async () => {
    const adminId = await insertUser({ admin: true });
    const delegatedId = await insertUser();
    const created: { clients: string[]; accounts: string[] } = { clients: [], accounts: [] };

    try {
      const agent = await serviceAccounts.createStandalone({
        name: `Release agent ${crypto.randomUUID()}`,
        kind: "agent",
        createdBy: adminId,
      });
      expect(agent.ok).toBe(true);
      if (!agent.ok) return;
      created.accounts.push(agent.data.id);

      // A user-delegated account still cannot own an OAuth client.
      const delegated = await serviceAccounts.createUserDelegated({ name: "Personal keys", delegatedUserId: delegatedId });
      expect(delegated.ok).toBe(true);
      if (!delegated.ok) return;
      created.accounts.push(delegated.data.id);
      const clientInput = (serviceAccountId: string) => ({
        name: `Agent client ${crypto.randomUUID()}`,
        redirectUris: [],
        scopes: ["openid", "profile", "email", "offline_access", "read", "write"] as OAuthScope[],
        audiences: ["cloud"],
        serviceAccountId,
        allowedProfiles: [] as OAuthAllowedProfile[],
        accessMode: "profiles" as const,
        allowedUserIds: [],
        allowedGroupIds: [],
        isPublic: false,
      });
      expect((await oauth.clients.create({ actor: adminActor(adminId), data: clientInput(delegated.data.id) })).ok).toBe(false);
      const codeId = crypto.randomUUID();
      await sql`INSERT INTO auth.service_accounts(id, name, kind) VALUES (${codeId}::uuid, ${`code:app:${codeId}`}, 'code')`;
      created.accounts.push(codeId);
      expect((await oauth.clients.create({ actor: adminActor(adminId), data: clientInput(codeId) })).ok).toBe(false);

      const client = await oauth.clients.create({ actor: adminActor(adminId), data: clientInput(agent.data.id) });
      expect(client.ok).toBe(true);
      if (!client.ok) return;
      created.clients.push(client.data.id);
      expect(client.data.clientSecret.length).toBeGreaterThan(40);

      // The list filter lets a CLI find the client that belongs to an account.
      const listed = await oauthService.client.list({ filter: { serviceAccountId: agent.data.id } });
      expect(listed.items.map((item) => item.id)).toEqual([client.data.id]);
      expect(JSON.stringify(listed)).not.toContain(client.data.clientSecret);

      const issued = await requestClientCredentialsToken({ clientId: client.data.clientId, clientSecret: client.data.clientSecret });
      expect(issued.status).toBe(200);
      const body = (await issued.json()) as { access_token: string; expires_in: number; scope: string; refresh_token?: string };
      expect(body.expires_in).toBe(3_600);
      expect(body.refresh_token).toBeUndefined();
      expect(body.scope).toBe("openid profile email offline_access read write");
      expect(jose.decodeJwt(body.access_token)).toMatchObject({
        principal_type: "service_account",
        service_account_id: agent.data.id,
        service_account_kind: "agent",
        app_id: null,
        client_id: client.data.clientId,
      });

      const verified = await oauthTokens.verifyAccessToken(body.access_token);
      expect(verified?.kind).toBe("service_account");
      if (verified?.kind !== "service_account") return;
      expect(verified.serviceAccount).toMatchObject({ id: agent.data.id, kind: "agent", delegatedUserId: null });
      expect(verified.delegatedUser).toBeNull();

      const probe = await actorProbe().request("/probe", { headers: { Authorization: `Bearer ${body.access_token}` } });
      expect(probe.status).toBe(200);
      expect(await probe.json()).toEqual({
        actorKind: "service_account",
        userId: null,
        serviceAccountId: agent.data.id,
        accessSubject: { type: "service_account", serviceAccountId: agent.data.id },
      });

      // Rotating the secret invalidates the previous one immediately.
      const rotated = await oauth.clients.regenerateSecret({ id: client.data.id, actor: adminActor(adminId) });
      expect(rotated.ok).toBe(true);
      if (!rotated.ok) return;
      expect((await requestClientCredentialsToken({ clientId: client.data.clientId, clientSecret: client.data.clientSecret })).status).toBe(
        401,
      );
      expect(
        (await requestClientCredentialsToken({ clientId: client.data.clientId, clientSecret: rotated.data.clientSecret })).status,
      ).toBe(200);

      // A stale client or token can never authenticate a Code account.
      await sql`UPDATE auth.service_accounts SET kind = 'code', name = ${`code:demo.item:${agent.data.id}`} WHERE id = ${agent.data.id}::uuid`;
      const codeDenied = await requestClientCredentialsToken({ clientId: client.data.clientId, clientSecret: rotated.data.clientSecret });
      expect(codeDenied.status).toBe(400);
      expect(await codeDenied.json()).toMatchObject({ error: "invalid_client" });
      expect(await oauthTokens.verifyAccessToken(body.access_token)).toBeNull();
      expect((await actorProbe().request("/probe", { headers: { Authorization: `Bearer ${body.access_token}` } })).status).toBe(401);
      await sql`UPDATE auth.service_accounts SET kind = 'agent' WHERE id = ${agent.data.id}::uuid`;

      // Disabling the account is the central revocation: no new tokens, and issued tokens stop resolving.
      expect((await serviceAccounts.setStatus({ id: agent.data.id, status: "disabled" })).ok).toBe(true);
      const denied = await requestClientCredentialsToken({ clientId: client.data.clientId, clientSecret: rotated.data.clientSecret });
      expect(denied.status).toBe(400);
      expect(await denied.json()).toMatchObject({ error: "invalid_client" });
      expect(await oauthTokens.verifyAccessToken(body.access_token)).toBeNull();
      expect((await actorProbe().request("/probe", { headers: { Authorization: `Bearer ${body.access_token}` } })).status).toBe(401);
    } finally {
      for (const id of created.clients) await sql`DELETE FROM oauth.clients WHERE id = ${id}::uuid`;
      for (const id of created.accounts) await sql`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid`;
      await sql`DELETE FROM auth.users WHERE id IN (${adminId}::uuid, ${delegatedId}::uuid)`;
    }
  });
});

const epochFixture = async (kind: "cli" | "managed" | "dynamic" = "managed") => {
  const userId = await insertUser();
  const scopes: OAuthScope[] = ["openid", "offline_access"];
  const redirectUri = kind === "cli" ? "http://127.0.0.1:54321/callback" : "https://client.example.test/callback";
  const resource = kind === "dynamic" ? "http://localhost:3000/api/mcp" : undefined;
  let client: OAuthClient;
  let clientSecret: string | undefined;
  if (kind === "cli") {
    const seeded = await oauth.clients.getByClientId({ clientId: "cloud-cli" });
    if (!seeded) throw new Error("Missing CLI client");
    client = seeded;
  } else if (kind === "dynamic") {
    client = await oauth.clients.registerDynamic({ name: `Epoch consent ${crypto.randomUUID()}`, redirectUris: [redirectUri], scopes });
  } else {
    const created = await oauth.clients.create({
      actor: adminActor(userId),
      data: {
        name: `Epoch client ${crypto.randomUUID()}`,
        redirectUris: [redirectUri],
        scopes,
        audiences: ["cloud"],
        allowedProfiles: ["user"],
        accessMode: "profiles",
        allowedUserIds: [],
        allowedGroupIds: [],
        isPublic: false,
      },
    });
    if (!created.ok) throw new Error("Client setup failed");
    client = created.data;
    clientSecret = created.data.clientSecret;
  }
  return {
    userId,
    client,
    scopes,
    resource,
    redirectUri,
    authEpoch: await currentEpoch(userId),
    authorize: async () => {
      const verifier = "e".repeat(64);
      const challenge = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))).toString("base64url");
      const cookie = `session_token=${await createTestSession(userId)}`;
      let response = await oauthRoutes.request(
        `/oauth/authorize?${new URLSearchParams({
          client_id: client.clientId,
          redirect_uri: redirectUri,
          response_type: "code",
          scope: scopes.join(" "),
          code_challenge: challenge,
          code_challenge_method: "S256",
          ...(resource ? { resource } : {}),
        })}`,
        { headers: { cookie, "x-forwarded-for": uniqueCallerAddress() } },
      );
      expect(response.status).toBe(302);
      if (kind === "dynamic" || kind === "cli") {
        const request = new URL(response.headers.get("location")!, "http://localhost:3000").searchParams.get("request");
        if (!request) throw new Error("Missing consent request");
        response = await consentActionRoutes().request("/oauth/consent", {
          method: "POST",
          headers: { cookie, origin: "http://localhost:3000", "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ request, decision: "approve" }),
        });
        expect(response.status).toBe(302);
      }
      const code = new URL(response.headers.get("location")!).searchParams.get("code");
      if (!code) throw new Error("Missing authorization code");
      return { code, verifier };
    },
    token: (values: Record<string, string>) =>
      oauthRoutes.request("/oauth/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": uniqueCallerAddress() },
        body: new URLSearchParams({ client_id: client.clientId, ...(clientSecret ? { client_secret: clientSecret } : {}), ...values }),
      }),
    cleanup: async () => {
      if (kind !== "cli") await sql`DELETE FROM oauth.clients WHERE client_id = ${client.clientId}`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    },
  };
};

suite("OAuth account epochs", () => {
  useTestSettings({ "app.url": "http://localhost:3000" });
  beforeAll(async () => {
    await migrate();
  });

  for (const kind of ["cli", "managed", "dynamic"] as const) {
    test(`${kind} authorization cannot be exchanged after signing out everywhere`, () =>
      withFrozenTime(async () => {
        const f = await epochFixture(kind);
        try {
          const grant = await f.authorize();
          const [stored] = await sql<{ auth_epoch: string | number }[]>`SELECT auth_epoch FROM oauth.codes WHERE code = ${grant.code}`;
          expect(Number(stored!.auth_epoch)).toBe(f.authEpoch);
          await session.revokeAllForUser(f.userId);
          const response = await f.token({
            grant_type: "authorization_code",
            code: grant.code,
            code_verifier: grant.verifier,
            redirect_uri: f.redirectUri,
            ...(f.resource ? { resource: f.resource } : {}),
          });
          expect(response.status).toBe(400);
          expect(await response.json()).toMatchObject({ error: "invalid_grant" });
          expect(
            await sql`SELECT id FROM oauth.refresh_token_families WHERE user_id = ${f.userId}::uuid AND status = 'active'`,
          ).toHaveLength(0);
        } finally {
          await f.cleanup();
        }
      }));
  }

  for (const outcome of ["rejected", "unavailable", "lost_response"] as const) {
    test(`initial issuance revokes its reservation when authority is ${outcome}`, () =>
      withFrozenTime(async () => {
        const f = await epochFixture();
        const originalFetch = globalThis.fetch;
        try {
          const grant = await f.authorize();
          const consumed = await oauth.codes.consume({
            code: grant.code,
            clientId: f.client.clientId,
            redirectUri: f.redirectUri,
            codeVerifier: grant.verifier,
          });
          if (!consumed || consumed.authEpoch === null) throw new Error("Missing consumed grant");
          let familyId: string | undefined;
          const observed: { grants: unknown[]; reservation: unknown; authEpoch: number }[] = [];
          globalThis.fetch = Object.assign(
            async (input: RequestInfo | URL, init?: RequestInit) => {
              const body = z
                .object({ tokens: z.array(z.object({ grant: z.object({ familyId: z.uuid() }).passthrough() })).length(2) })
                .parse(await new Request(input, init).json());
              familyId = body.tokens[0]!.grant.familyId;
              const [reserved] = await sql<{ status: string; auth_epoch: string | number; generation: number; token_status: string }[]>`
                SELECT family.status, family.auth_epoch, token.generation, token.status AS token_status
                FROM oauth.refresh_token_families family JOIN oauth.refresh_tokens token ON token.family_id = family.id
                WHERE family.id = ${familyId}::uuid
              `;
              observed.push({
                grants: body.tokens.map((token) => token.grant),
                reservation: reserved,
                authEpoch: Number(reserved?.auth_epoch),
              });
              if (outcome === "lost_response") {
                // The revocation must also cover a family Core activated before the response was lost.
                await sql`UPDATE oauth.refresh_token_families SET status = 'active' WHERE id = ${familyId!}::uuid`;
                throw new Error("Authority response unavailable");
              }
              return new Response(null, { status: outcome === "rejected" ? 403 : 503 });
            },
            { preconnect: originalFetch.preconnect },
          );
          await expect(
            oauth.tokens.createTokens({
              userId: f.userId,
              client: f.client,
              authEpoch: consumed.authEpoch,
              scopes: consumed.scopes,
              audiences: consumed.audiences,
              authorityGrant: consumed.authorityGrant,
              issueRefreshToken: true,
              login: { lifetimeSeconds: 600 },
            }),
          ).rejects.toThrow();
          expect(familyId).toBeDefined();
          expect(observed).toHaveLength(1);
          expect(observed[0]).toMatchObject({
            reservation: { status: "reserved", generation: 1, token_status: "active" },
            authEpoch: f.authEpoch,
          });
          expect(observed[0]!.grants[1]).toEqual(observed[0]!.grants[0]);
          const [ended] = await sql<{ status: string; revoked_reason: string | null; token_status: string }[]>`
          SELECT family.status, family.revoked_reason, token.status AS token_status
          FROM oauth.refresh_token_families family JOIN oauth.refresh_tokens token ON token.family_id = family.id
          WHERE family.id = ${familyId!}::uuid
        `;
          expect(ended).toMatchObject({ status: "revoked", revoked_reason: "authority_issuance_failed", token_status: "revoked" });
        } finally {
          globalThis.fetch = originalFetch;
          await f.cleanup();
        }
      }));
  }

  test("a code exchanged but not issued yet cannot issue after an administrator disconnects the person", () =>
    withFrozenTime(async () => {
      const f = await epochFixture();
      try {
        const exchange = async () => {
          const grant = await f.authorize();
          const consumed = await oauth.codes.consume({
            code: grant.code,
            clientId: f.client.clientId,
            client: f.client,
            redirectUri: f.redirectUri,
            codeVerifier: grant.verifier,
          });
          if (!consumed || consumed.authEpoch === null) throw new Error("Missing consumed grant");
          return () =>
            oauth.tokens.createTokens({
              userId: f.userId,
              client: f.client,
              scopes: consumed.scopes,
              audiences: consumed.audiences,
              authorityGrant: consumed.authorityGrant,
              authEpoch: consumed.authEpoch!,
              issueRefreshToken: true,
              login: { lifetimeSeconds: oauth.refreshTokens.DEFAULT_LOGIN_LIFETIME_SECONDS },
            });
        };
        // without a disconnect the exchanged code issues
        await expect((await exchange())()).resolves.toMatchObject({ refreshToken: expect.any(String) });

        const issue = await exchange();
        const disconnected = await oauth.disconnect.revokeConnections({ id: f.client.id, userId: f.userId, actor: adminActor(f.userId) });
        expect(disconnected).toEqual({ ok: true, data: { revoked: 1 } });
        await expect(issue()).rejects.toBeInstanceOf(oauth.tokens.OAuthAuthorityGrantRejectedError);
      } finally {
        await f.cleanup();
      }
    }));

  test("a device sign-in collected but not issued yet cannot issue after an administrator disconnects the person", () =>
    withFrozenTime(async () => {
      const f = await epochFixture();
      // only a public client that allows the device grant can issue from a device sign-in
      const created = await oauth.clients.create({
        actor: adminActor(f.userId),
        data: {
          name: `Device disconnect ${crypto.randomUUID()}`,
          redirectUris: [],
          scopes: ["openid"],
          audiences: ["cloud"],
          allowedProfiles: ["user"],
          accessMode: "profiles",
          allowedUserIds: [],
          allowedGroupIds: [],
          isPublic: true,
          allowDeviceGrant: true,
        },
      });
      if (!created.ok) throw new Error("Client setup failed");
      const client = created.data;
      try {
        // the device collected its approved sign-in: consumed, with the nonce Core checks, not issued yet
        const collected = async () => {
          const sign = await oauth.device.create({ client, scopes: ["openid"] });
          const nonce = crypto.randomUUID();
          const [row] = await sql<{ audiences: string[] }[]>`
            UPDATE oauth.device_authorizations
            SET status = 'consumed', user_id = ${f.userId}::uuid, auth_epoch = ${f.authEpoch}, decided_at = now(),
              authority_nonce = ${nonce}::uuid
            WHERE id = ${sign.id}::uuid
            RETURNING audiences
          `;
          return () =>
            oauth.tokens.createTokens({
              userId: f.userId,
              client,
              scopes: ["openid"],
              audiences: row!.audiences,
              authorityGrant: { kind: "device_code", deviceAuthorizationId: sign.id, nonce },
              authEpoch: f.authEpoch,
              login: { lifetimeSeconds: oauth.refreshTokens.DEFAULT_LOGIN_LIFETIME_SECONDS },
            });
        };
        // without a disconnect the collected sign-in issues
        await expect((await collected())()).resolves.toMatchObject({ accessToken: expect.any(String) });

        const issue = await collected();
        await oauth.disconnect.revokeConnections({ id: client.id, userId: f.userId, actor: adminActor(f.userId) });
        await expect(issue()).rejects.toBeInstanceOf(oauth.tokens.OAuthAuthorityGrantRejectedError);
      } finally {
        await sql`DELETE FROM oauth.clients WHERE id = ${client.id}::uuid`;
        await f.cleanup();
      }
    }));

  test("a consumed code cannot issue after its epoch changes and its family is cleaned up", () =>
    withFrozenTime(async () => {
      const f = await epochFixture();
      try {
        const grant = await f.authorize();
        const consumed = await oauth.codes.consume({
          code: grant.code,
          clientId: f.client.clientId,
          client: f.client,
          redirectUri: f.redirectUri,
          codeVerifier: grant.verifier,
        });
        if (!consumed || consumed.authEpoch === null) throw new Error("Missing consumed grant");
        await session.revokeAllForUser(f.userId);
        await expect(
          oauth.tokens.createTokens({
            userId: f.userId,
            client: f.client,
            scopes: consumed.scopes,
            audiences: consumed.audiences,
            authorityGrant: consumed.authorityGrant,
            authEpoch: consumed.authEpoch,
            issueRefreshToken: true,
            login: { lifetimeSeconds: oauth.refreshTokens.DEFAULT_LOGIN_LIFETIME_SECONDS },
          }),
        ).rejects.toBeInstanceOf(oauth.tokens.OAuthAuthorityGrantRejectedError);
        const families = await sql<{ id: string; status: string; revoked_reason: string | null; token_status: string }[]>`
        SELECT family.id, family.status, family.revoked_reason, token.status AS token_status
        FROM oauth.refresh_token_families family JOIN oauth.refresh_tokens token ON token.family_id = family.id
        WHERE family.user_id = ${f.userId}::uuid
      `;
        expect(families).toHaveLength(1);
        expect(families[0]).toMatchObject({ status: "revoked", revoked_reason: "authority_issuance_failed", token_status: "revoked" });
        const [code] = await sql<
          { authority_issued_at: Date | null }[]
        >`SELECT authority_issued_at FROM oauth.codes WHERE code = ${grant.code}`;
        expect(code?.authority_issued_at).toBeNull();
        await sql`UPDATE oauth.refresh_token_families SET created_at = now() - interval '10 minutes', revoked_at = now() - interval '2 days'
        WHERE user_id = ${f.userId}::uuid`;
        expect(await oauth.refreshTokens.cleanup()).toBeGreaterThanOrEqual(1);
        expect(await sql`SELECT id FROM oauth.refresh_token_families WHERE user_id = ${f.userId}::uuid`).toHaveLength(0);
      } finally {
        await f.cleanup();
      }
    }));

  test("current families rotate with the current epoch and stop rotating after sign-out", () =>
    withFrozenTime(async () => {
      const f = await epochFixture();
      try {
        const grant = await f.authorize();
        const issued = await f.token({
          grant_type: "authorization_code",
          code: grant.code,
          code_verifier: grant.verifier,
          redirect_uri: f.redirectUri,
        });
        expect(issued.status).toBe(200);
        const original = await issued.json();
        expect(jose.decodeJwt(original.access_token).auth_epoch).toBe(f.authEpoch);
        const response = await f.token({ grant_type: "refresh_token", refresh_token: original.refresh_token });
        expect(response.status).toBe(200);
        const rotated = await response.json();
        expect(rotated.refresh_token).not.toBe(original.refresh_token);
        expect(jose.decodeJwt(rotated.access_token).auth_epoch).toBe(f.authEpoch);
        await session.revokeAllForUser(f.userId);
        const ended = await f.token({ grant_type: "refresh_token", refresh_token: rotated.refresh_token });
        expect(ended.status).toBe(400);
        expect(await ended.json()).toMatchObject({ error: "invalid_grant" });
      } finally {
        await f.cleanup();
      }
    }));

  test("a password change ends refresh families and access tokens and keeps only the chosen browser", () =>
    withFrozenTime(async () => {
      const f = await epochFixture();
      try {
        const grant = await f.authorize();
        const issued = await f.token({
          grant_type: "authorization_code",
          code: grant.code,
          code_verifier: grant.verifier,
          redirect_uri: f.redirectUri,
        });
        expect(issued.status).toBe(200);
        const original = await issued.json();
        const browser = await createTestSession(f.userId);
        const sid = String(jose.decodeJwt(browser).sid);
        const { kept } = await session.endOtherSignIns(f.userId, {
          keep: { sid, authEpoch: Number(jose.decodeJwt(browser).auth_epoch) },
          reason: "password_change",
        });
        const ended = await f.token({ grant_type: "refresh_token", refresh_token: original.refresh_token });
        expect(ended.status).toBe(400);
        expect(await ended.json()).toMatchObject({ error: "invalid_grant" });
        expect((await actorProbe().request("/probe", { headers: { Authorization: `Bearer ${original.access_token}` } })).status).toBe(401);
        if (!kept) throw new Error("Missing kept browser after password change");
        expect(await session.authenticate(kept.token)).toMatchObject({
          data: { sid: String(jose.decodeJwt(kept.token).sid), userId: f.userId, kind: "web" },
        });
        expect((await session.authenticate(browser)) === null).toBe(true);
      } finally {
        await f.cleanup();
      }
    }));

  test("migration ends legacy families in batches once and user tokens require an epoch", () =>
    withFrozenTime(async () => {
      const f = await epochFixture();
      try {
        await sql`
        WITH families AS (
          INSERT INTO oauth.refresh_token_families (client_id, user_id, scopes, audiences, auth_epoch, status, expires_at)
          SELECT ${f.client.clientId}, ${f.userId}::uuid, ARRAY['offline_access'], ARRAY['cloud', ${f.client.clientId}], NULL, 'active', now() + interval '1 day'
          FROM generate_series(1, 1001) RETURNING id
        )
        INSERT INTO oauth.refresh_tokens (family_id, token_prefix, secret_hash, generation, status, expires_at)
        SELECT id, replace(id::text, '-', ''), 'unused', 1, 'active', now() + interval '1 day' FROM families
      `;
        await sql`
          INSERT INTO oauth.refresh_tokens (family_id, token_prefix, secret_hash, generation, status, expires_at)
          SELECT id, ${crypto.randomUUID()}, 'unused', 2, 'issuing', now() + interval '1 day'
          FROM oauth.refresh_token_families WHERE user_id = ${f.userId}::uuid LIMIT 1
        `;
        await migrate();
        const snapshot = () => sql<{ state: string }[]>`
        SELECT json_build_object('id', family.id, 'status', family.status, 'revoked_at', family.revoked_at,
          'reason', family.revoked_reason, 'token_status', token.status)::text AS state
        FROM oauth.refresh_token_families family JOIN oauth.refresh_tokens token ON token.family_id = family.id
        WHERE family.user_id = ${f.userId}::uuid ORDER BY family.id
      `;
        const first = await snapshot();
        expect(first).toHaveLength(1002);
        for (const row of first)
          expect(JSON.parse(row.state)).toMatchObject({ status: "revoked", reason: "auth_epoch_migration", token_status: "revoked" });
        await migrate();
        expect(await snapshot()).toEqual(first);
        // Use the common actor path directly so this assertion needs no separate signer.
        expect(
          await oauthTokens.resolveOAuthTokenActor({ token_use: "access", client_id: f.client.clientId, id: f.userId, sub: f.userId }),
        ).toBeNull();
      } finally {
        await f.cleanup();
      }
    }));

  test("cleanup revokes earlier epochs and deletes only aged reservations", () =>
    withFrozenTime(async () => {
      const f = await epochFixture();
      try {
        const params = {
          userId: f.userId,
          authEpoch: f.authEpoch,
          client: f.client,
          scopes: f.scopes,
          expiresAt: new Date(Date.now() + 3600_000),
          audiences: ["cloud", f.client.clientId],
        };
        const stale = await oauth.refreshTokens.reserve(params);
        const abandoned = await oauth.refreshTokens.reserve(params);
        const fresh = await oauth.refreshTokens.reserve(params);
        await sql`UPDATE oauth.refresh_token_families SET status = 'active' WHERE id = ${stale.familyId}::uuid`;
        await sql`UPDATE oauth.refresh_token_families SET created_at = now() - interval '10 minutes' WHERE id = ${abandoned.familyId}::uuid`;
        await session.revokeAllForUser(f.userId);
        expect(await oauth.refreshTokens.cleanup()).toBeGreaterThanOrEqual(1);
        const rows = await sql<{ id: string; status: string; revoked_reason: string | null; token_status: string }[]>`
        SELECT family.id, family.status, family.revoked_reason, token.status AS token_status
        FROM oauth.refresh_token_families family JOIN oauth.refresh_tokens token ON token.family_id = family.id
        WHERE family.user_id = ${f.userId}::uuid ORDER BY family.id
      `;
        expect(rows).toHaveLength(2);
        expect(rows.find((row) => row.id === stale.familyId)).toMatchObject({
          status: "revoked",
          revoked_reason: "auth_epoch_changed",
          token_status: "revoked",
        });
        expect(rows.find((row) => row.id === fresh.familyId)).toMatchObject({
          status: "reserved",
          revoked_reason: null,
          token_status: "active",
        });
        expect((await oauth.refreshTokens.rotate(fresh.refreshToken, f.client)).ok).toBe(false);
      } finally {
        await f.cleanup();
      }
    }));

  test("codes without an epoch are not consumed", () =>
    withFrozenTime(async () => {
      const f = await epochFixture();
      try {
        const grant = await f.authorize();
        await sql`UPDATE oauth.codes SET auth_epoch = NULL WHERE code = ${grant.code}`;
        expect(
          await oauth.codes.consume({
            code: grant.code,
            clientId: f.client.clientId,
            redirectUri: f.redirectUri,
            codeVerifier: grant.verifier,
          }),
        ).toBeNull();
        const [row] = await sql<
          { used: boolean; authority_nonce: string | null }[]
        >`SELECT used, authority_nonce FROM oauth.codes WHERE code = ${grant.code}`;
        expect(row).toMatchObject({ used: false, authority_nonce: null });
      } finally {
        await f.cleanup();
      }
    }));
});

test("OAuth JWKS revalidates weak ETags without database access", async () => {
  const jwks = spyOn(oauth.tokens, "getJwks").mockResolvedValue({ keys: [] });
  try {
    const initial = await oauthRoutes.request("/.well-known/jwks.json");
    expect(initial.status).toBe(200);
    const etag = initial.headers.get("ETag");
    if (!etag) throw new Error("Missing JWKS ETag");
    for (const header of [`W/${etag}`, `"other", W/${etag}`, "*"]) {
      expect((await oauthRoutes.request("/.well-known/jwks.json", { headers: { "If-None-Match": header } })).status).toBe(304);
    }
    expect((await oauthRoutes.request("/.well-known/jwks.json", { headers: { "If-None-Match": 'W/"other"' } })).status).toBe(200);
  } finally {
    jwks.mockRestore();
  }
});
