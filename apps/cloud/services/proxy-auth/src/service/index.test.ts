import { beforeAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { databaseSuite } from "../../../../../../scripts/fixtures/test-infra";
import { migrate } from "../migrate";
import { proxyAuthService } from "./index";

/** Reported as skipped rather than silently passing when the backing service is absent. */
const suite = databaseSuite();

const insertUser = async () => {
  const suffix = crypto.randomUUID();
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO auth.users (uid, provider, profile, display_name, mail, given_name, sn)
    VALUES (${`proxy-auth-${suffix}`}, 'local', 'user', 'Proxy Auth Test', ${`proxy-auth-${suffix}@example.test`}, 'Proxy', 'Auth')
    RETURNING id
  `;
  return row!.id;
};

const insertGroup = async () => {
  const suffix = crypto.randomUUID();
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO auth.groups (cn, provider, name, description)
    VALUES (${`proxy-auth-${suffix}`}, 'local', ${`Proxy Auth ${suffix}`}, 'Proxy auth test group')
    RETURNING id
  `;
  return row!.id;
};

suite("Proxy Auth service", () => {
  beforeAll(async () => {
    await migrate();
  });
  test("search and paging keep all groups, global figures and a bounded statement count", async () => {
    const prefix = "directory-" + crypto.randomUUID();
    const first = await insertGroup();
    const second = await insertGroup();
    const before = await proxyAuthService.client.summary();
    const meter = await meterSql();
    try {
      await sql`INSERT INTO proxy_auth.clients (name,client_id,description)
        SELECT ${prefix} || '-' || lpad(i::text,3,'0'), ${prefix} || '-cid-' || i, CASE WHEN i=52 THEN '100%_off' ELSE '100ZZoff' END
        FROM generate_series(1,52) AS i`;
      await sql`INSERT INTO proxy_auth.client_groups (client_id,group_id)
        SELECT id, ${first}::uuid FROM proxy_auth.clients WHERE starts_with(name,${prefix}) AND name<>${prefix + "-051"}`;
      await sql`INSERT INTO proxy_auth.client_groups (client_id,group_id)
        SELECT id, ${second}::uuid FROM proxy_auth.clients WHERE name=${prefix + "-052"}`;
      const read = (query: string, page = 1) => proxyAuthService.client.list({ pagination: { page, perPage: 50 }, filter: { query } });
      const statements = await meter.during(async () => {
        const a = await read(prefix.toUpperCase());
        const b = await read(prefix, 2);
        expect(a.items).toHaveLength(50);
        expect(a.items[0]?.name).toBe(prefix + "-051");
        expect(a.hasNext).toBe(true);
        expect(b.items.map((c) => c.name)).toEqual([prefix + "-050", prefix + "-052"]);
        expect(b.hasNext).toBe(false);
        expect(b.total).toBe(52);
        expect(new Set([...a.items, ...b.items].map((c) => c.id)).size).toBe(52);
      });
      expect(statements).toHaveLength(2);
      expect(await read(prefix, 3)).toMatchObject({ items: [], total: 52, hasNext: false });
      expect((await read(prefix + "-cid-52")).items[0]?.name).toBe(prefix + "-052");
      expect((await read("100%_off")).items.map((c) => c.name)).toEqual([prefix + "-052"]);
      const [group] = await sql<{ name: string }[]>`SELECT name FROM auth.groups WHERE id=${second}::uuid`;
      const byGroup = await read(group!.name.toUpperCase());
      expect(byGroup.items).toHaveLength(1);
      expect(byGroup.items[0]?.allowedGroups.map((g) => g.id).sort()).toEqual([first, second].sort());
      expect(await proxyAuthService.client.summary()).toMatchObject({
        total: before.total + 52,
        withoutGroups: before.withoutGroups + 1,
        groupsInUse: before.groupsInUse + 2,
      });
    } finally {
      await meter.close();
      await sql`DELETE FROM proxy_auth.clients WHERE starts_with(name,${prefix})`;
      await sql`DELETE FROM auth.groups WHERE id IN (${first}::uuid,${second}::uuid)`;
    }
  });
  test("does not persist a new client when allowed groups are invalid", async () => {
    const userId = await insertUser();
    const name = `Invalid proxy client ${crypto.randomUUID()}`;

    try {
      const result = await proxyAuthService.client.create({
        createdBy: userId,
        data: {
          name,
          allowedGroupIds: [crypto.randomUUID()],
        },
      });

      expect(result.ok).toBe(false);
      const rows = await sql<{ id: string }[]>`SELECT id FROM proxy_auth.clients WHERE name = ${name}`;
      expect(rows).toHaveLength(0);
    } finally {
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });

  test("keeps existing allowed groups when an update references invalid groups", async () => {
    const userId = await insertUser();
    const groupId = await insertGroup();
    let clientId: string | null = null;

    try {
      const created = await proxyAuthService.client.create({
        createdBy: userId,
        data: {
          name: `Stable proxy client ${crypto.randomUUID()}`,
          allowedGroupIds: [groupId],
        },
      });
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      clientId = created.data.id;

      const updated = await proxyAuthService.client.update({
        id: clientId,
        actorId: userId,
        data: {
          allowedGroupIds: [crypto.randomUUID()],
        },
      });

      expect(updated.ok).toBe(false);
      const current = await proxyAuthService.client.get({ id: clientId });
      expect(current?.allowedGroups.map((group) => group.id)).toEqual([groupId]);
    } finally {
      if (clientId) await sql`DELETE FROM proxy_auth.clients WHERE id = ${clientId}::uuid`;
      await sql`DELETE FROM auth.groups WHERE id = ${groupId}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });
});
