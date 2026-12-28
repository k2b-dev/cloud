import { beforeAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { authFlows, serviceAccountCredentials, serviceAccounts } from "@k2b/cloud/services";
import { withAdminOAuth } from "../../../../../scripts/fixtures/admin-oauth";
import { suiteFor } from "../../../../../scripts/fixtures/test-infra";
import { migrate } from "./migrate";
import { proxyAuthService } from "./service";
import verifyRoutes from "./verify";
import "../../../../../scripts/fixtures/authorization-preload";

const identityHeaders = ["X-Forwarded-User", "X-Forwarded-Email", "X-Forwarded-Groups"] as const;
const identityOf = (response: Response) => identityHeaders.map((name) => response.headers.get(name));
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

const verify = (clientId: string, headers: Record<string, string> = {}) =>
  verifyRoutes.request(`/verify/${clientId}`, {
    headers: { ...headers, "x-forwarded-host": "app.example", "x-forwarded-proto": "https", "x-forwarded-uri": "/reports" },
  });

const value = <T>(result: { ok: true; data: T } | { ok: false; error: { message: string } }): T => {
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
};

suiteFor(
  "database",
  "nats",
  "valkey",
)("Proxy Auth verify by caller", () => {
  beforeAll(async () => {
    await migrate();
  });

  test("forwards a person only to a request that acts with all their rights", () =>
    withAdminOAuth(
      async ({ userId, sessionHeaders, readHeaders, writeHeaders, adminHeaders }) => {
        const suffix = crypto.randomUUID();
        const fullName = `Anna Example ${suffix}`;
        const mail = `anna-${suffix}@example.test`;
        const groupIds: string[] = [];
        const clientIds: string[] = [];
        const accountIds: string[] = [];
        const group = async (label: string) => {
          const name = `verify-${label}-${suffix}`;
          const [row] = await sql<{ id: string }[]>`
            INSERT INTO auth.groups (cn, name, provider) VALUES (${name}, ${name}, 'local') RETURNING id
          `;
          groupIds.push(row!.id);
          return { id: row!.id, name };
        };
        const client = async (groupId: string) => {
          const created = value(
            await proxyAuthService.client.create({
              createdBy: userId,
              data: { name: `verify-${crypto.randomUUID()}`, allowedGroupIds: [groupId] },
            }),
          );
          clientIds.push(created.id);
          return created.clientId;
        };
        const apiKey = async (accountId: string, scopes: string[] | null = null) => {
          accountIds.push(accountId);
          return value(await serviceAccountCredentials.createApiToken({ serviceAccountId: accountId, name: "Verify", scopes }));
        };

        try {
          const [anna] = await sql<{ uid: string }[]>`
            UPDATE auth.users SET display_name = ${fullName}, mail = ${mail} WHERE id = ${userId}::uuid RETURNING uid
          `;
          const direct = await group("direct");
          const outer = await group("outer");
          const inner = await group("inner");
          await sql`INSERT INTO auth.group_groups_v2 (parent_group_id, child_group_id) VALUES (${outer.id}::uuid, ${inner.id}::uuid)`;
          const join = (groupId: string) => sql`
            INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${userId}::uuid, ${groupId}::uuid)
          `;
          await join(direct.id);
          await join(inner.id);
          const byDirect = await client(direct.id);
          const byOuter = await client(outer.id);

          const ownerKey = await apiKey(
            value(await serviceAccounts.createUserDelegated({ name: `Owner ${suffix}`, delegatedUserId: userId })).id,
          );
          const ownKey = await apiKey(value(await serviceAccounts.createOwnOfPerson({ name: `Own ${suffix}`, userId })).id);
          const agent = value(await serviceAccounts.createStandalone({ name: `Agent ${suffix}`, kind: "agent" }));
          // The organization's account is in the allowed group itself; that still names no person.
          await sql`INSERT INTO auth.service_account_groups (service_account_id, group_id) VALUES (${agent.id}::uuid, ${direct.id}::uuid)`;
          const agentKey = await apiKey(agent.id);
          const objectKey = await apiKey(
            value(
              await serviceAccounts.createResourceBound({
                name: `Object ${suffix}`,
                appId: "spaces",
                resourceType: "space",
                resourceId: suffix,
              }),
            ).id,
            ["read"],
          );

          const groups = [direct.name, inner.name, outer.name].join(",");
          for (const clientId of [byDirect, byOuter]) {
            for (const [who, headers] of Object.entries({
              browser: sessionHeaders,
              "owner key": bearer(ownerKey.token),
              "OAuth write": writeHeaders,
              "OAuth admin": adminHeaders,
            })) {
              const response = await verify(clientId, headers);
              expect(response.status, who).toBe(200);
              expect(identityOf(response), who).toEqual([anna!.uid, mail, groups]);
            }
          }

          const refused = async (who: string, headers: Record<string, string>) => {
            const response = await verify(byDirect, headers);
            expect(response.status, who).toBe(403);
            expect(identityOf(response), who).toEqual([null, null, null]);
            const body = await response.text();
            for (const fact of [anna!.uid, fullName, mail]) expect(body, who).not.toContain(fact);
          };
          await refused("OAuth read", readHeaders);
          await refused("own key", bearer(ownKey.token));
          await refused("organization key", bearer(agentKey.token));
          await refused("object key", bearer(objectKey.token));

          await sql`DELETE FROM auth.user_groups_v2 WHERE user_id = ${userId}::uuid AND group_id = ${direct.id}::uuid`;
          await refused("browser outside the group", sessionHeaders);
          await refused("owner key outside the group", bearer(ownerKey.token));
          await join(direct.id);
          expect((await verify(byDirect, sessionHeaders)).status).toBe(200);

          value(
            await serviceAccountCredentials.revoke({
              credentialId: ownerKey.credential.id,
              system: { service: "proxy-auth", reason: "ended for this test" },
            }),
          );
          for (const [who, headers] of Object.entries({ nobody: {}, "ended key": bearer(ownerKey.token) })) {
            const response = await verify(byDirect, headers);
            expect(response.status, who).toBe(302);
            expect(identityOf(response), who).toEqual([null, null, null]);
            const location = new URL(response.headers.get("location")!, "https://cloud.example");
            expect(location.pathname, who).toBe("/auth/login");
            const returnPath = new URL(location.searchParams.get("redirectTo")!, location);
            expect(returnPath.pathname, who).toBe("/auth/proxy-return");
            expect(await authFlows.proxyReturn.consume({ token: returnPath.searchParams.get("token")! }), who).toEqual({
              clientId: byDirect,
              url: "https://app.example/reports",
            });
          }

          for (const headers of [{}, sessionHeaders, bearer(ownKey.token)]) {
            const response = await verify("unknown-client", headers);
            expect(response.status).toBe(404);
            expect(identityOf(response)).toEqual([null, null, null]);
          }
        } finally {
          for (const id of clientIds) await sql`DELETE FROM proxy_auth.clients WHERE id = ${id}::uuid`;
          for (const id of accountIds) await sql`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid`;
          for (const id of groupIds) await sql`DELETE FROM auth.groups WHERE id = ${id}::uuid`;
        }
      },
      { admin: false },
    ));
});
