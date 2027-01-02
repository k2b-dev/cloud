import { beforeAll, expect, test } from "bun:test";
import type { MiddlewareHandler } from "hono";
import { z } from "zod";
import { signedInLimit } from "../../../../scripts/fixtures/personal-api-keys";
import { suiteFor } from "../../../../scripts/fixtures/test-infra";
import { migrateCloudAi } from "../ai/migrate";
import { aiSkills } from "../ai/skills";
import { appAccess } from "../contracts/app-access";
import { sql } from "../runtime/clients";
import type { AuthContext, RequestAuthority } from "../server/middleware/auth";
import { canUseApp, usableAppIds } from "../services/app-access";
import { makeModelsOnlyKey } from "../services/models-only-key.test-fixture";
import { serviceAccountCredentials } from "../services/service-account-credentials";
import { serviceAccounts } from "../services/service-accounts";
import { buildProjectedUser } from "../services/session/user";
import { createAdminIdentityRoutes } from "./admin-identity";

const suite = suiteFor("database", "nats", "valkey");
const signedIn = { id: "fixture-signed-in", access: appAccess.signedIn() };
const granted = { id: "fixture-needs-a-grant", access: appAccess.grants() };

const authorityOf = async (token: string): Promise<RequestAuthority> => {
  const key = await serviceAccountCredentials.authenticateApiToken(token);
  if (!key) throw new Error("Fixture key did not authenticate");
  return {
    actor: {
      kind: "service_account",
      serviceAccount: key.serviceAccount,
      delegatedUser: null,
      ...signedInLimit(key.credential),
      credentialId: key.credential.id,
      credentialExpiresAt: key.credential.expiresAt,
    },
    accessSubject: { type: "service_account", serviceAccountId: key.serviceAccount.id },
    credentialKind: "api_key",
    scopes: key.credential.scopes ?? [],
  };
};

suite("machine API keys from the administrator route", () => {
  beforeAll(() => migrateCloudAi());
  for (const kind of ["standalone", "agent"] as const)
    test(`P15: ${kind}: issued keys never get wider`, async () => {
      const suffix = crypto.randomUUID();
      const [admin] = await sql<{ id: string }[]>`
        INSERT INTO auth.users(uid,provider,profile,admin) VALUES (${`key-admin-${suffix}`},'local','user',true) RETURNING id`;
      const account = await serviceAccounts.createStandalone({ name: `Key worker ${suffix}`, kind, createdBy: admin!.id });
      if (!account.ok) throw new Error("Fixture account failed");
      const actor = buildProjectedUser({
        id: admin!.id,
        uid: `key-admin-${suffix}`,
        provider: "local",
        profile: "user",
        effective_admin: true,
      });
      const owner = { actor: { kind: "user" as const, user: actor }, accessSubject: { type: "user" as const, userId: actor.id } };
      const skillIds: string[] = [];
      const app = { ...granted, id: `${granted.id}-${suffix}` };
      let appGrantId: string | undefined;
      const authenticate: MiddlewareHandler<AuthContext> = async (c, next) => {
        c.set("user", actor);
        await next();
      };
      const routes = createAdminIdentityRoutes(authenticate);
      const create = async (body: Record<string, unknown>) => {
        const response = await routes.request(`/service-accounts/${account.data.id}/api-keys`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
        expect(response.status).toBe(201);
        return z.object({ token: z.string(), credential: z.looseObject({ id: z.string() }) }).parse(await response.json());
      };
      try {
        const issued = await serviceAccountCredentials.createApiToken({
          serviceAccountId: account.data.id,
          name: "Issued earlier",
          scopes: [],
        });
        if (!issued.ok) throw new Error("Fixture key failed");
        const before = await serviceAccountCredentials.getOverview({ id: issued.data.credential.id });
        // a new key has no scopes: its account alone decides, and no answer names any
        const full = await create({ name: "Full" });
        expect(full.credential).not.toHaveProperty("scopes");
        expect((await serviceAccountCredentials.getOverview({ id: full.credential.id }))?.scopes).toBeNull();
        expect(await serviceAccountCredentials.getOverview({ id: issued.data.credential.id })).toEqual(before);
        const authority = await authorityOf(full.token);
        expect(await usableAppIds(authority, [signedIn, app])).toEqual(new Set([signedIn.id]));
        await sql`INSERT INTO auth.app_access_state(app_id,configured_at) VALUES (${app.id}, '2026-11-03T00:00:00Z')`;
        const [appGrant] = await sql<{ id: string }[]>`
          INSERT INTO auth.access(service_account_id,permission) VALUES (${account.data.id}::uuid,'read') RETURNING id`;
        appGrantId = appGrant!.id;
        await sql`INSERT INTO auth.app_access(app_id,access_id) VALUES (${app.id},${appGrantId}::uuid)`;
        expect(await canUseApp(authority, app)).toBe(true);

        const content = { description: "Made up.", instructions: "Count the boxes." };
        const skill = await aiSkills.create({ subject: owner, name: `granted-${suffix}`, ...content });
        skillIds.push(skill.id);
        const privateSkill = await aiSkills.create({ subject: owner, name: `private-${suffix}`, ...content });
        skillIds.push(privateSkill.id);
        /** What the key may do with a Skill; a denied change never touches it. */
        const change = async (key: RequestAuthority, description: string) => {
          const current = await aiSkills.get(skill.id, owner);
          const { name, instructions, revision: expectedRevision } = current!;
          return aiSkills.update(skill.id, key, { name, instructions, description, expectedRevision }, key);
        };
        expect(
          await aiSkills.grantAccess(skill.id, owner, {
            principal: { type: "service_account", serviceAccountId: account.data.id },
            permission: "write",
          }),
        ).not.toBeNull();
        expect((await aiSkills.get(skill.id, authority, "read", authority))?.permission).toBe("write");
        expect(await aiSkills.get(skill.id, authority, "admin", authority)).toBeNull();
        expect(await aiSkills.get(privateSkill.id, authority, "read", authority)).toBeNull();
        expect(await change(authority, "Allowed.")).not.toBeNull();

        // a key from before keeps the limit it was given
        const former = async (limit: { scopes?: string[] } = {}) => {
          const key = await serviceAccountCredentials.createStandaloneApiToken({
            serviceAccountId: account.data.id,
            actor,
            name: "Former",
            ...limit,
          });
          if (!key.ok) throw new Error("Fixture key failed");
          return key.data;
        };
        const narrow = await former({ scopes: ["read"] });
        const reader = await authorityOf(narrow.token);
        expect((await aiSkills.get(skill.id, reader, "read", reader))?.permission).toBe("read");
        expect(await change(reader, "Denied.")).toBeNull();

        // the choices of before are refused, not ignored
        for (const choice of [{ access: "full" }, { access: "models" }, { scopes: [] }, { scopes: ["read"] }, { kind }]) {
          const refused = await routes.request(`/service-accounts/${account.data.id}/api-keys`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ name: "Former choice", ...choice }),
          });
          expect(refused.status).toBe(400);
        }
        expect(await usableAppIds(await authorityOf(issued.data.token), [signedIn, app])).toEqual(new Set());
        expect((await serviceAccountCredentials.getOverview({ id: issued.data.credential.id }))?.scopes).toEqual([]);
        expect((await serviceAccountCredentials.getOverview({ id: narrow.credential.id }))?.scopes).toEqual(["read"]);

        const models = await makeModelsOnlyKey(await former());
        expect(await usableAppIds(await authorityOf(models.token), [signedIn, app])).toEqual(new Set());
      } finally {
        for (const id of skillIds) await aiSkills.admin.delete(id);
        await sql`DELETE FROM auth.app_access_state WHERE app_id=${app.id}`;
        if (appGrantId) await sql`DELETE FROM auth.access WHERE id=${appGrantId}::uuid`;
        await sql`DELETE FROM auth.service_accounts WHERE id=${account.data.id}::uuid`;
        await sql`DELETE FROM audit.events WHERE actor_user_id=${admin!.id}::uuid`;
        await sql`DELETE FROM auth.users WHERE id=${admin!.id}::uuid`;
      }
    });

  test("the key list and the revoke of an account reach only the keys of that account", async () => {
    const suffix = crypto.randomUUID();
    const [admin] = await sql<{ id: string }[]>`
      INSERT INTO auth.users(uid,provider,profile,admin) VALUES (${`key-admin-${suffix}`},'local','user',true) RETURNING id`;
    const actor = buildProjectedUser({
      id: admin!.id,
      uid: `key-admin-${suffix}`,
      provider: "local",
      profile: "user",
      effective_admin: true,
    });
    const first = await serviceAccounts.createStandalone({ name: `First ${suffix}`, kind: "agent", createdBy: admin!.id });
    const second = await serviceAccounts.createStandalone({ name: `Second ${suffix}`, kind: "agent", createdBy: admin!.id });
    if (!first.ok || !second.ok) throw new Error("Fixture accounts failed");
    const routes = createAdminIdentityRoutes(async (c, next) => {
      c.set("user", actor);
      await next();
    });
    try {
      const own = await serviceAccountCredentials.createStandaloneApiToken({ serviceAccountId: first.data.id, actor, name: "Own" });
      const other = await serviceAccountCredentials.createStandaloneApiToken({ serviceAccountId: second.data.id, actor, name: "Other" });
      if (!own.ok || !other.ok) throw new Error("Fixture keys failed");
      const listed = z
        .object({ items: z.array(z.object({ id: z.string() })), total: z.number() })
        .parse(await (await routes.request(`/service-accounts/${first.data.id}/api-keys`)).json());
      expect(listed.items.map((item) => item.id)).toEqual([own.data.credential.id]);
      expect(listed.total).toBe(1);
      const crossed = await routes.request(`/service-accounts/${first.data.id}/api-keys/${other.data.credential.id}`, { method: "DELETE" });
      expect(crossed.status).toBe(404);
      expect((await serviceAccountCredentials.getOverview({ id: other.data.credential.id }))?.status).toBe("active");
      expect(await serviceAccountCredentials.authenticateApiToken(other.data.token)).not.toBeNull();
      const revoked = await routes.request(`/service-accounts/${first.data.id}/api-keys/${own.data.credential.id}`, { method: "DELETE" });
      expect(revoked.status).toBe(200);
      expect((await serviceAccountCredentials.getOverview({ id: own.data.credential.id }))?.status).toBe("revoked");
    } finally {
      await sql`DELETE FROM auth.service_accounts WHERE id IN (${first.data.id}::uuid, ${second.data.id}::uuid)`;
      await sql`DELETE FROM audit.events WHERE actor_user_id=${admin!.id}::uuid`;
      await sql`DELETE FROM auth.users WHERE id=${admin!.id}::uuid`;
    }
  });
});
