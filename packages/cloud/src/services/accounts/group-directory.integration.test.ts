import { expect, test } from "bun:test";
import { meterSql } from "../../../../../scripts/fixtures/sql-meter";
import { databaseSuite } from "../../../../../scripts/fixtures/test-infra";
import { sql } from "../../runtime/clients";
import { getFreeIpaConfig } from "../freeipa-config";
import { accountsAppService } from "./app";

const suite = databaseSuite();

suite("the groups of Administration › Sign-in (integration)", () => {
  test("counts members through contained groups once, names managers and apps, and costs one statement", async () => {
    const tag = crypto.randomUUID().slice(0, 8);
    const user = async (name: string, source: "core" | "freeipa" = "core") => {
      const [row] = await sql<{ id: string }[]>`
        INSERT INTO auth.users (uid, source, profile, display_name, mail)
        VALUES (${`grp-${name}-${tag}`}, ${source}, 'user', ${`${name} ${tag}`}, ${`${name}-${tag}@example.test`}) RETURNING id`;
      return row!.id;
    };
    const group = async (name: string, source: "core" | "freeipa" = "core", description: string | null = null) => {
      const [row] = await sql<{ id: string }[]>`
        INSERT INTO auth.groups (cn, source, name, description)
        VALUES (${`grp-${name}-${tag}`}, ${source}, ${`${name}-${tag}`}, ${description}) RETURNING id`;
      return row!.id;
    };
    const [ada, ben, cleo, ida] = [await user("ada"), await user("ben"), await user("cleo"), await user("ida", "freeipa")];
    const [agent] = await sql<
      { id: string }[]
    >`INSERT INTO auth.service_accounts (name, kind) VALUES (${`bot ${tag}`}, 'agent') RETURNING id`;
    const shop = await group("shop", "core", "Laden und Werkstatt");
    const night = await group("night");
    const deep = await group("deep");
    await group("empty");
    const directory = await group("directory", "freeipa");
    const personal = await group("personal");
    const member = async (of: string, id: string) =>
      sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${id}::uuid, ${of}::uuid)`;
    const contain = async (parent: string, child: string) =>
      sql`INSERT INTO auth.group_groups_v2 (parent_group_id, child_group_id) VALUES (${parent}::uuid, ${child}::uuid)`;
    await member(shop, ada);
    await member(night, ada);
    await member(night, ben);
    await member(deep, cleo);
    await member(directory, ida);
    await contain(shop, night);
    await contain(night, deep);
    await sql`INSERT INTO auth.service_account_groups (service_account_id, group_id) VALUES (${agent!.id}::uuid, ${deep}::uuid)`;
    await sql`INSERT INTO auth.personal_groups (group_id, owner_id, group_name, gid_number)
      VALUES (${personal}::uuid, ${ada}::uuid, ${`grp-personal-${tag}`}, ${400_000 + Math.floor(Math.random() * 500_000)})`;
    await sql`INSERT INTO auth.group_manager_users_v2 (group_id, user_id) VALUES (${shop}::uuid, ${ben}::uuid), (${night}::uuid, ${ben}::uuid), (${shop}::uuid, ${ada}::uuid)`;
    const app = `grp-app-${tag}`;
    const [access] = await sql<
      { id: string }[]
    >`INSERT INTO auth.access (group_id, permission) VALUES (${shop}::uuid, 'read') RETURNING id`;
    await sql`INSERT INTO auth.app_access_state (app_id) VALUES (${app})`;
    await sql`INSERT INTO auth.app_access (app_id, access_id) VALUES (${app}, ${access!.id}::uuid)`;

    const admin = { userId: ada, uid: `grp-ada-${tag}`, roles: ["user", "admin"], provider: "local" };
    const read = async (actor: typeof admin, search: string | undefined = tag, after?: string) => {
      const result = await accountsAppService.group.directory({ actor, search, after });
      if (!result.ok) throw new Error(result.error.message);
      return result.data;
    };
    try {
      const all = await read(admin);
      expect(all.items.map((entry) => entry.name.replace(`-${tag}`, ""))).toEqual(["deep", "empty", "night", "shop", "directory"]);
      expect(all.totals).toEqual({ core: 4, freeipa: 1 });
      const of = (name: string) => all.items.find((entry) => entry.name === `${name}-${tag}`)!;
      // Ada is in the shop and, through it, in the night shift: one member; the agent three levels down counts too
      expect(of("shop")).toMatchObject({
        members: 4,
        inside: { count: 1, first: `night-${tag}` },
        managers: { count: 2, first: `ada ${tag}` },
        apps: [app],
        description: "Laden und Werkstatt",
      });
      expect(of("night")).toMatchObject({ members: 4, managers: { count: 1, first: `ben ${tag}` } });
      expect(of("deep").members).toBe(2);
      expect(of("empty")).toMatchObject({ members: 0, inside: { count: 0, first: null }, managers: { count: 0, first: null }, apps: [] });
      expect(of("directory")).toMatchObject({ source: "freeipa", members: 1 });
      expect((await read(admin, "werkstatt")).items.some((entry) => entry.id === shop)).toBe(true);

      // a manager reads the Core groups they manage, without what they open; a member without one is refused
      const manager = { userId: ben, uid: `grp-ben-${tag}`, roles: ["user", "group-manager"], provider: "local" };
      const own = await read(manager, undefined);
      expect(own.items.map((entry) => entry.id).sort()).toEqual([shop, night].sort());
      expect(own.items.every((entry) => entry.apps.length === 0)).toBe(true);
      const refused = await accountsAppService.group.directory({ actor: { ...manager, roles: ["user"] } });
      expect(refused.ok ? 200 : refused.error.status).toBe(403);
      const guest = await accountsAppService.group.directory({ actor: { ...manager, roles: ["guest", "group-manager"] } });
      expect(guest.ok ? 200 : guest.error.status).toBe(403);

      const recordOf = (actor: typeof admin, id: string) => accountsAppService.group.record({ actor, id });
      const membersOf = (actor: typeof admin, id: string, text?: string) => accountsAppService.group.everyone({ actor, id, search: text });
      const found = async <T>(result: Promise<{ ok: true; data: T } | { ok: false }>): Promise<T> => {
        const settled = await result;
        if (!settled.ok) throw new Error("not found");
        return settled.data;
      };
      const statusOf = async (result: Promise<{ ok: true } | { ok: false; error: { status: number } }>) => {
        const settled = await result;
        return settled.ok ? 200 : settled.error.status;
      };
      expect(await found(recordOf(admin, shop))).toMatchObject({
        name: `shop-${tag}`,
        source: "core",
        inside: { count: 1, items: [{ id: night, name: `night-${tag}`, members: 4 }] },
        managers: { count: 2, items: [{ kind: "person", name: `ada ${tag}` }, { name: `ben ${tag}` }] },
        parents: { count: 0, items: [] },
        opens: { grants: 0, apps: [{ id: app, manages: false }] },
      });
      expect((await found(recordOf(admin, night))).parents).toEqual({ count: 1, items: [{ id: shop, name: `shop-${tag}`, grants: 0 }] });
      const inShop = await found(membersOf(admin, shop));
      expect(inShop.totals).toEqual({ all: 4, direct: 1, found: 4 });
      expect(inShop.items.map(({ name, kind, direct, via, manages }) => [name.replace(` ${tag}`, ""), kind, direct, via, manages])).toEqual(
        [
          // Ada stands in the shop and in the night shift it contains, once
          ["ada", "person", true, [`night-${tag}`], true],
          ["ben", "person", false, [`night-${tag}`], true],
          ["bot", "agent", false, [`deep-${tag}`], false],
          ["cleo", "person", false, [`deep-${tag}`], false],
        ],
      );
      expect((await found(membersOf(admin, shop, "cle"))).totals).toEqual({ all: 4, direct: 1, found: 1 });
      expect(await found(membersOf(admin, directory))).toMatchObject({ totals: { all: 1, direct: 1 }, items: [{ via: [] }] });

      // a manager reads what they manage, without what it opens or what its parents pass on; nothing else exists for them
      expect(await found(recordOf(manager, night))).toMatchObject({ opens: null, parents: { items: [{ id: shop, grants: null }] } });
      expect((await found(membersOf(manager, shop))).totals?.all).toBe(4);
      for (const hidden of [deep, directory, personal, crypto.randomUUID()]) {
        expect(await statusOf(recordOf(manager, hidden))).toBe(404);
        expect(await statusOf(membersOf(manager, hidden))).toBe(404);
      }
      expect(await statusOf(recordOf(admin, personal))).toBe(404);
      for (const roles of [["user"], ["guest", "group-manager"]]) {
        expect(await statusOf(recordOf({ ...manager, roles }, shop))).toBe(403);
        expect(await statusOf(membersOf({ ...manager, roles }, shop))).toBe(403);
      }

      await getFreeIpaConfig();
      const meter = await meterSql();
      try {
        expect(await meter.during(() => read(admin))).toHaveLength(1);
        for (const actor of [admin, manager]) {
          expect(await meter.during(() => recordOf(actor, shop))).toHaveLength(1);
          expect(await meter.during(() => membersOf(actor, shop))).toHaveLength(1);
        }
        expect(await meter.during(() => accountsAppService.people.administrators({ actor: admin }))).toHaveLength(1);
      } finally {
        await meter.close();
      }
    } finally {
      await sql`DELETE FROM auth.app_access_state WHERE app_id = ${app}`;
      await sql`DELETE FROM auth.groups WHERE cn LIKE ${`grp-%-${tag}`}`;
      await sql`DELETE FROM auth.users WHERE uid LIKE ${`grp-%-${tag}`}`;
      await sql`DELETE FROM auth.service_accounts WHERE name = ${`bot ${tag}`}`;
    }
  });

  test("pages through every member once, and a search keeps its count", async () => {
    const tag = crypto.randomUUID().slice(0, 8);
    const [group] = await sql<{ id: string }[]>`
      INSERT INTO auth.groups (cn, source, name) VALUES (${`grp-many-${tag}`}, 'core', ${`many-${tag}`}) RETURNING id`;
    await sql`
      WITH people AS (
        INSERT INTO auth.users (uid, source, profile, display_name, mail)
        SELECT 'grp-many-' || n || '-' || ${tag}::text, 'core', 'user', 'Person ' || n || ' ' || ${tag}::text, 'many-' || n || '-' || ${tag}::text || '@example.test'
        FROM generate_series(1, 312) n RETURNING id
      ) INSERT INTO auth.user_groups_v2 (user_id, group_id) SELECT id, ${group!.id}::uuid FROM people`;
    const admin = { userId: crypto.randomUUID(), uid: "admin", roles: ["user", "admin"], provider: "local" };
    try {
      const ids: string[] = [];
      let after: string | undefined;
      let totals: unknown = null;
      do {
        const page = await accountsAppService.group.everyone({ actor: admin, id: group!.id, after });
        if (!page.ok) throw new Error(page.error.message);
        totals ??= page.data.totals;
        ids.push(...page.data.items.map((entry) => entry.id));
        after = page.data.next ?? undefined;
      } while (after);
      expect(totals).toEqual({ all: 312, direct: 312, found: 312 });
      expect(ids).toHaveLength(312);
      expect(new Set(ids).size).toBe(312);
    } finally {
      await sql`DELETE FROM auth.groups WHERE id = ${group!.id}::uuid`;
      await sql`DELETE FROM auth.users WHERE uid LIKE ${`grp-many-%-${tag}`}`;
    }
  });

  test("pages through every group once", async () => {
    const tag = crypto.randomUUID().slice(0, 8);
    await sql`INSERT INTO auth.groups (cn, source, name)
      SELECT 'grp-page-' || n || '-' || ${tag}::text, 'core', 'page-' || n || '-' || ${tag}::text FROM generate_series(1, 205) n`;
    const admin = { userId: crypto.randomUUID(), uid: "admin", roles: ["user", "admin"], provider: "local" };
    try {
      const ids: string[] = [];
      let after: string | undefined;
      do {
        const page = await accountsAppService.group.directory({ actor: admin, search: tag, after });
        if (!page.ok) throw new Error(page.error.message);
        ids.push(...page.data.items.map((entry) => entry.id));
        after = page.data.next ?? undefined;
      } while (after);
      expect(ids).toHaveLength(205);
      expect(new Set(ids).size).toBe(205);
    } finally {
      await sql`DELETE FROM auth.groups WHERE cn LIKE ${`grp-page-%-${tag}`}`;
    }
  });
});
