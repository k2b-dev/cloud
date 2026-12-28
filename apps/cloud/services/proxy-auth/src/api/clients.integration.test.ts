import { beforeAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { serviceAccountCredentials, serviceAccounts } from "@k2b/cloud/services";
import { withRequestSql } from "../../../../../../packages/cloud/src/runtime/request-sql";
import { withAdminOAuth, withPersonalApiKey } from "../../../../../../scripts/fixtures/admin-oauth";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { migrate } from "../migrate";
import "../../../../../../scripts/fixtures/authorization-preload";
import routes from "./index";

/** As the server does it: inside the request scope, so that the audit log learns which account acts. */
const send = (method: string, path: string, headers: Record<string, string>, body?: unknown) => {
  const request = new Request(`http://localhost${path}`, {
    method,
    headers: { ...headers, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return withRequestSql(request, () => routes.fetch(request));
};

suiteFor(
  "database",
  "nats",
  "valkey",
)("Proxy Auth client administration by caller", () => {
  beforeAll(async () => {
    await migrate();
  });

  test("an administrator's own account is refused on every route, and every change names the account that made it", () =>
    withAdminOAuth(async ({ userId, sessionHeaders }) => {
      const suffix = crypto.randomUUID();
      const prefix = `clients-${suffix}`;
      const ownName = `Own ${suffix}`;
      const [group] = await sql<{ id: string }[]>`
        INSERT INTO auth.groups (cn, name, provider) VALUES (${prefix}, ${prefix}, 'local') RETURNING id
      `;
      const own = await serviceAccounts.createOwnOfPerson({ name: ownName, userId });
      if (!own.ok) throw new Error(own.error.message);
      const clients = () => sql<{ name: string; description: string | null }[]>`
        SELECT name, description FROM proxy_auth.clients WHERE starts_with(name, ${prefix}) ORDER BY name
      `;
      const history = (id: string) => sql<Record<string, string | null>[]>`
        SELECT * FROM audit.events WHERE target_type = 'proxy_auth_client' AND target_id = ${id} ORDER BY id
      `;
      const create = async (headers: Record<string, string>, name: string) => {
        const response = await send("POST", "/", headers, { name, allowedGroupIds: [group!.id] });
        expect(response.status).toBe(200);
        return ((await response.json()) as { id: string }).id;
      };

      try {
        const key = await serviceAccountCredentials.createApiToken({ serviceAccountId: own.data.id, name: ownName, scopes: null });
        if (!key.ok) throw new Error(key.error.message);
        const ownHeaders = { authorization: `Bearer ${key.data.token}` };
        const kept = await create(sessionHeaders, `${prefix}-kept`);

        for (const [method, path, body] of [
          ["GET", "/", undefined],
          ["GET", `/${kept}`, undefined],
          ["POST", "/", { name: `${prefix}-refused`, allowedGroupIds: [group!.id] }],
          ["PUT", `/${kept}`, { description: "refused" }],
          ["DELETE", `/${kept}`, undefined],
        ] as const) {
          const response = await send(method, path, ownHeaders, body);
          expect(response.status, `${method} ${path}`).toBe(403);
        }
        expect([...(await clients())]).toEqual([{ name: `${prefix}-kept`, description: null }]);
        expect((await history(kept)).map((entry) => entry.action)).toEqual(["proxy_auth.client.create"]);

        const changes = async (headers: Record<string, string>, name: string) => {
          expect((await send("GET", "/", headers)).status).toBe(200);
          const id = await create(headers, name);
          expect((await send("GET", `/${id}`, headers)).status).toBe(200);
          expect((await send("PUT", `/${id}`, headers, { description: "changed" })).status).toBe(200);
          expect((await send("DELETE", `/${id}`, headers)).status).toBe(200);
          return history(id);
        };
        const actions = ["proxy_auth.client.create", "proxy_auth.client.update", "proxy_auth.client.delete"];

        const byBrowser = await changes(sessionHeaders, `${prefix}-browser`);
        expect(byBrowser.map((entry) => entry.action)).toEqual(actions);
        for (const entry of byBrowser) {
          expect(entry).toMatchObject({ actor_account_kind: "person", actor_account_id: userId, actor_user_id: userId });
        }

        await withPersonalApiKey(userId, async (ownerHeaders) => {
          const [account] = await sql<{ id: string }[]>`
            SELECT id FROM auth.service_accounts WHERE delegated_user_id = ${userId}::uuid
          `;
          const byKey = await changes(ownerHeaders, `${prefix}-key`);
          expect(byKey.map((entry) => entry.action)).toEqual(actions);
          for (const entry of byKey) {
            expect(entry).toMatchObject({ actor_account_kind: "service_account", actor_account_id: account!.id, actor_user_id: userId });
          }
          // The names of the fixture's account and key.
          expect(JSON.stringify(byKey)).not.toContain("OAuth regression key");
          expect(JSON.stringify(byKey)).not.toContain("Scope regression");
        });
      } finally {
        await sql`DELETE FROM proxy_auth.clients WHERE starts_with(name, ${prefix})`;
        await sql`DELETE FROM auth.service_accounts WHERE id = ${own.data.id}::uuid`;
        await sql`DELETE FROM auth.groups WHERE id = ${group!.id}::uuid`;
      }
    }));
});
