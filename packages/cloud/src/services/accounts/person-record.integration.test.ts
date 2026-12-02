import { expect, test } from "bun:test";
import { meterSql } from "../../../../../scripts/fixtures/sql-meter";
import { databaseSuite } from "../../../../../scripts/fixtures/test-infra";
import { sql } from "../../runtime/clients";
import { getFreeIpaConfig } from "../freeipa-config";
import { accountsAppService } from "./app";

const suite = databaseSuite();
const NOW = new Date("2026-12-02T09:00:00.000Z");

suite("one person of Administration › Sign-in (integration)", () => {
  test("reads an account with its own and inherited groups in one statement, for administrators only", async () => {
    const tag = crypto.randomUUID().slice(0, 8);
    const [person] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, source, profile, display_name, mail, created_at, account_expires)
      VALUES (${`prs-milan-${tag}`}, 'core', 'user', ${`Milan ${tag}`}, ${`milan-${tag}@example.test`}, '2026-09-01T08:00:00Z', '2026-12-03T23:59:59Z')
      RETURNING id`;
    const [agent] = await sql<{ id: string }[]>`
      INSERT INTO auth.service_accounts (name, kind) VALUES (${`Report ${tag}`}, 'agent') RETURNING id`;
    const [key] = await sql<{ id: string }[]>`
      INSERT INTO auth.service_accounts (name, kind, delegated_user_id) VALUES (${`own ${tag}`}, 'user_delegated', ${person!.id}::uuid) RETURNING id`;
    const group = async (name: string) => {
      const [row] = await sql<{ id: string }[]>`
        INSERT INTO auth.groups (cn, source, name, description)
        VALUES (${`prs-${name}-${tag}`}, 'core', ${`${name}-${tag}`}, ${name === "shop" ? "Laden" : ""}) RETURNING id`;
      return row!.id;
    };
    const [shop, store, house, all] = [await group("shop"), await group("store"), await group("house"), await group("all")];
    const contain = (parent: string, child: string) =>
      sql`INSERT INTO auth.group_groups_v2 (parent_group_id, child_group_id) VALUES (${parent}::uuid, ${child}::uuid)`;
    await contain(house, shop);
    await contain(house, store);
    await contain(all, house);
    await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${person!.id}::uuid, ${shop}::uuid), (${person!.id}::uuid, ${store}::uuid)`;
    await sql`INSERT INTO auth.group_manager_users_v2 (group_id, user_id) VALUES (${store}::uuid, ${person!.id}::uuid)`;
    await sql`INSERT INTO auth.service_account_groups (service_account_id, group_id) VALUES (${agent!.id}::uuid, ${shop}::uuid)`;
    await sql`INSERT INTO auth.webauthn_credentials (user_id, name, credential_id, public_key, last_used_at)
      VALUES (${person!.id}::uuid, 'one', ${`a-${tag}`}, '\\x00', '2026-12-01T08:00:00Z'), (${person!.id}::uuid, 'two', ${`b-${tag}`}, '\\x00', NULL)`;
    const admin = { userId: person!.id, uid: "admin", roles: ["user", "admin"], provider: "local" };
    const read = (id: string, roles = admin.roles) => accountsAppService.people.record({ actor: { ...admin, roles }, id, now: NOW });
    try {
      const found = await read(person!.id);
      expect(found.ok ? found.data : null).toMatchObject({
        id: person!.id,
        kind: "person",
        name: `Milan ${tag}`,
        handle: `prs-milan-${tag}`,
        source: "core",
        locked: false,
        lockedAt: null,
        expires: "2026-12-03T23:59:59.000Z",
        createdAt: "2026-09-01T08:00:00.000Z",
        need: { reason: "ends" },
        passkeys: { count: 2, lastUsedAt: "2026-12-01T08:00:00.000Z" },
        groups: [
          { id: shop, name: `shop-${tag}`, description: "Laden", source: "core", manages: false },
          { id: store, name: `store-${tag}`, description: null, manages: true },
        ],
        // once each, with the groups the person stands in that lead there
        inherited: [
          { id: all, name: `all-${tag}`, via: [`shop-${tag}`, `store-${tag}`] },
          { id: house, name: `house-${tag}`, via: [`shop-${tag}`, `store-${tag}`] },
        ],
      });
      const report = await read(agent!.id);
      expect(report.ok ? report.data : null).toMatchObject({
        kind: "agent",
        handle: null,
        passkeys: { count: 0, lastUsedAt: null },
        groups: [{ id: shop }],
        inherited: [{ id: all }, { id: house }],
      });
      // a person's own keys are no account of the list, and nobody else reads a record
      for (const id of [key!.id, crypto.randomUUID()]) {
        const missing = await read(id);
        expect(missing.ok ? 200 : missing.error.status).toBe(404);
      }
      for (const roles of [["user"], ["user", "group-manager"], ["guest"]]) {
        const refused = await read(person!.id, roles);
        expect(refused.ok ? 200 : refused.error.status).toBe(403);
      }
      await getFreeIpaConfig();
      const meter = await meterSql();
      try {
        expect(await meter.during(() => read(person!.id))).toHaveLength(1);
      } finally {
        await meter.close();
      }
    } finally {
      await sql`DELETE FROM auth.groups WHERE cn LIKE ${`prs-%-${tag}`}`;
      await sql`DELETE FROM auth.service_accounts WHERE id IN (${agent!.id}::uuid, ${key!.id}::uuid)`;
      await sql`DELETE FROM auth.users WHERE id = ${person!.id}::uuid`;
    }
  });
});
