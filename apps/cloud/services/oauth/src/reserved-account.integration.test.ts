import { afterAll, beforeAll, beforeEach, expect, setSystemTime, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { type AuthContext, auth, v } from "@k2b/cloud/server";
import { createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import { useTestSettings } from "@k2b/cloud/services/settings/settings.test-fixture";
import { Hono } from "hono";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import "../../../../../scripts/fixtures/authorization-preload";
import { ConsentDecisionSchema, completeConsent } from "./frontend/consent-action";
import { migrate } from "./migrate";
import routes from "./oauth";
import { oauth } from "./service/oauth";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("reserved_oauth");
  afterAll(() => database.drop());
}
const origin = "http://localhost:3000";
const callback = "http://127.0.0.1:54321/callback";
const decisions = new Hono<AuthContext>()
  .use(auth.requireRole("authenticated"), auth.requireUser())
  .post("/consent", v("form", ConsentDecisionSchema), (c) => completeConsent(c, c.req.valid("form")));

suiteFor(
  "database",
  "valkey",
  "nats",
)("reserved account OAuth policy", () => {
  useTestSettings({ "app.url": origin, "security.rate_limit_per_second": 1000 });
  beforeAll(migrate);
  beforeEach(async () => {
    const [clock] = await sql<{ now: Date }[]>`SELECT now() AS now`;
    setSystemTime(clock!.now);
    await sql`TRUNCATE auth.users CASCADE`.simple();
    // TRUNCATE cascades through clients.created_by, including the first-party client.
    await sql`INSERT INTO oauth.clients(name,client_id,redirect_uris,scopes,is_public,allow_device_grant,registration_kind)
      VALUES ('Cloud CLI','cloud-cli',ARRAY['http://127.0.0.1/callback'],
        ARRAY['openid','offline_access'],true,true,'first_party')`;
  });
  afterAll(() => setSystemTime());

  for (const path of ["authorization", "consent", "code", "device"] as const)
    for (const provider of ["local", "ipa"] as const)
      test.each(["openid", "openid offline_access"])(`${path} follows reserved policy (${provider}, %s)`, async (scope) => {
        const [user] = await sql<{ id: string; auth_epoch: string }[]>`INSERT INTO auth.users(uid,provider,profile,is_admin)
        VALUES ('admin',${provider},'user',true) RETURNING id,auth_epoch`;
        const token = await createTestSession(user!.id, async () => {}, provider === "local" ? "admin_token" : "password");
        const [session] = await sql<{ sid: string }[]>`SELECT sid FROM auth.session_families WHERE user_id=${user!.id}::uuid`;
        const client = await oauth.clients.getByClientId({ clientId: "cloud-cli" });
        if (!client) throw new Error("Missing CLI client");
        const scopes = scope === "openid" ? ["openid" as const] : ["openid" as const, "offline_access" as const];
        if (path === "authorization") {
          const authorize = await routes.request(
            `/oauth/authorize?${new URLSearchParams({
              client_id: client.clientId,
              redirect_uri: callback,
              response_type: "code",
              scope,
              code_challenge: "c".repeat(64),
              code_challenge_method: "S256",
            })}`,
            { headers: { cookie: `session_token=${token}` } },
          );
          const authorization = new URL(authorize.headers.get("location")!, origin);
          expect(provider === "local" ? authorization.searchParams.get("error") : authorization.pathname).toBe(
            provider === "local" ? "access_denied" : "/oauth/consent",
          );
          return;
        }
        if (path === "consent") {
          // A pending consent from before the update must be refused too.
          const request = await oauth.consent.create({
            userId: user!.id,
            clientId: client.clientId,
            redirectUri: callback,
            scopes,
            resource: null,
            codeChallenge: "c".repeat(64),
            codeChallengeMethod: "S256",
          });
          const approved = await decisions.request("/consent", {
            method: "POST",
            headers: { cookie: `session_token=${token}`, origin, "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ request, decision: "approve" }),
          });
          const decision = new URL(approved.headers.get("location")!, origin);
          expect(decision.searchParams.has("code")).toBe(provider === "ipa");
          if (provider === "local") expect(decision.pathname).toBe("/oauth/error");
          return;
        }
        if (path === "code") {
          const create = () =>
            sql.begin((db) =>
              oauth.codes.create({
                db,
                userId: user!.id,
                clientId: client.clientId,
                authEpoch: Number(user!.auth_epoch),
                redirectUri: callback,
                scopes,
                browserSignIn: { userId: user!.id, sid: session!.sid },
              }),
            );
          if (provider === "local") await expect(create()).rejects.toMatchObject({ code: "FORBIDDEN" });
          else expect(await create()).toBeString();
          return;
        }
        const device = await oauth.device.create({ client, scopes });
        const decide = () =>
          oauth.device.decide({
            id: device.id,
            client,
            decision: "approve",
            authEpoch: Number(user!.auth_epoch),
            browserSignIn: { userId: user!.id, sid: session!.sid },
            actor: { userId: user!.id, uid: "admin", provider, roles: ["admin"] },
          });
        if (provider === "local") await expect(decide()).rejects.toMatchObject({ code: "FORBIDDEN" });
        else expect(await decide()).toBe(true);
        expect((await sql`SELECT status FROM oauth.device_authorizations WHERE id=${device.id}::uuid`)[0].status).toBe(
          provider === "local" ? "pending" : "approved",
        );
      });
});
