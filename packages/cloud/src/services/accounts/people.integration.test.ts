import { expect, test } from "bun:test";
import { meterSql } from "../../../../../scripts/fixtures/sql-meter";
import { databaseSuite } from "../../../../../scripts/fixtures/test-infra";
import { sql } from "../../runtime/clients";
import { accountsAppService } from "./app";
import type { PeopleQuery } from "./people";

const suite = databaseSuite();
const NOW = new Date("2026-12-02T09:00:00.000Z");
const day = (days: number) => new Date(NOW.getTime() + days * 86_400_000).toISOString();

suite("the people of Administration › Sign-in (integration)", () => {
  test("leads with who needs an administrator, narrows, pages and costs one statement each", async () => {
    const tag = crypto.randomUUID().slice(0, 8);
    const user = async (
      name: string,
      values: {
        source?: "core" | "freeipa";
        profile?: "user" | "guest";
        admin?: boolean;
        seen?: string;
        created?: string;
        expires?: string;
        status?: "active" | "locked";
      } = {},
    ) => {
      const [row] = await sql<{ id: string }[]>`
        INSERT INTO auth.users (uid, source, profile, display_name, mail, is_admin, last_login_local, created_at, account_expires, status)
        VALUES (${`ppl-${name.toLowerCase()}-${tag}`}, ${values.source ?? "core"}, ${values.profile ?? "user"}, ${`${name} ${tag}`},
          ${`${name.toLowerCase()}-${tag}@example.test`}, ${values.admin ?? false}, ${values.seen ?? null},
          ${values.created ?? day(-5)}, ${values.expires ?? null}, ${values.status ?? "active"})
        RETURNING id`;
      return row!.id;
    };
    const account = async (name: string) => {
      const [row] = await sql<{ id: string }[]>`
        INSERT INTO auth.service_accounts (name, kind) VALUES (${`${name} ${tag}`}, 'agent') RETURNING id`;
      return row!.id;
    };
    const ada = await user("Ada", { admin: true, seen: day(-1) });
    const ben = await user("Ben", { profile: "guest", seen: day(-1), expires: "2026-12-03T23:59:59Z" });
    await user("Cleo", { seen: day(-2), expires: "2026-12-12T23:59:59Z" });
    await user("Dora", { admin: true, seen: day(-118) });
    await user("Emil", { profile: "guest", created: day(-34) });
    await user("Finn", { status: "locked", seen: day(-200) });
    await user("Gero", { source: "freeipa", seen: day(-3), expires: "2026-12-04T23:59:59Z" });
    const key = await account("Import");
    const quiet = await account("Quiet");
    for (const [account, expires] of [
      [key, day(5)],
      [quiet, day(200)],
    ] as const)
      await sql`INSERT INTO auth.service_account_credentials (service_account_id, name, token_prefix, secret_hash, expires_at, last_used_at)
        VALUES (${account}::uuid, 'key', ${`ppl-${account}`}, 'x', ${expires}, ${day(-1)})`;
    const group = async (name: string) => {
      const [row] = await sql<{ id: string }[]>`
        INSERT INTO auth.groups (cn, source, name) VALUES (${`ppl-${name}-${tag}`}, 'core', ${`${name}-${tag}`}) RETURNING id`;
      return row!.id;
    };
    const sales = await group("sales");
    const board = await group("board");
    const zeta = await group("zeta");
    await sql`UPDATE auth.groups SET label='Zulu Büro' WHERE id=${board}::uuid`;
    await sql`UPDATE auth.groups SET label='Alpha Team' WHERE id IN (${sales}::uuid,${zeta}::uuid)`;
    for (const of of [sales, board, zeta])
      await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${ada}::uuid, ${of}::uuid)`;
    await sql`INSERT INTO auth.service_account_groups (service_account_id, group_id) VALUES (${key}::uuid, ${sales}::uuid)`;
    await sql`INSERT INTO auth.webauthn_credentials (user_id, name, credential_id, public_key)
      VALUES (${ben}::uuid, 'key', ${`ppl-cred-${tag}`}, '\\x00'::bytea)`;

    const actor = { userId: ada, uid: `ppl-ada-${tag}`, roles: ["user", "admin"], provider: "local" };
    const list = async (query: PeopleQuery = {}) => {
      const result = await accountsAppService.people.list({ actor, query, now: NOW });
      if (!result.ok) throw new Error(result.error.message);
      return result.data;
    };
    /** The fixture's own accounts in the list's order. */
    const names = async (query: PeopleQuery = {}) => {
      const page = await list(query);
      return page.items.filter((entry) => entry.name.endsWith(tag)).map((entry) => entry.name.split(" ")[0]);
    };
    const found = (query: PeopleQuery = {}) => names({ search: tag, ...query });
    try {
      // whoever needs someone first, by why and when: ends, key, away administrator, unused invitation
      expect(await names()).toEqual(["Ben", "Cleo", "Import", "Dora", "Emil", "Ada", "Finn", "Gero", "Quiet"]);
      expect(await names({ kind: "guest" })).toEqual(["Ben", "Emil"]);
      expect(await names({ kind: "service_account" })).toEqual(["Import", "Quiet"]);
      const byName = new Map((await list({ search: tag })).items.map((entry) => [entry.name.split(" ")[0], entry]));
      expect(byName.get("Ben")).toMatchObject({ kind: "guest", need: { reason: "ends" }, source: "core", locked: false });
      expect(byName.get("Import")).toMatchObject({
        kind: "service_account",
        mail: null,
        handle: null,
        need: { reason: "key" },
        groupCount: 1,
      });
      expect(byName.get("Dora")).toMatchObject({ admin: true, need: { reason: "admin" } });
      expect(byName.get("Emil")).toMatchObject({ lastSeen: null, need: { reason: "invited" } });
      // Cloud never deletes a FreeIPA account, and a locked account waits for nobody
      expect(byName.get("Gero")).toMatchObject({ source: "freeipa", need: null });
      expect(byName.get("Finn")).toMatchObject({ locked: true, need: null });
      expect(byName.get("Ada")).toMatchObject({ groupCount: 3, group: { name: `sales-${tag}`, label: "Alpha Team" } });

      // a narrowed list is by name alone
      expect(await found()).toEqual(["Ada", "Ben", "Cleo", "Dora", "Emil", "Finn", "Gero", "Import", "Quiet"]);
      expect(await found({ admin: true })).toEqual(["Ada", "Dora"]);
      expect(await found({ groupIds: [sales] })).toEqual(["Ada", "Import"]);
      expect(await found({ statuses: ["locked"] })).toEqual(["Finn"]);
      expect(await found({ statuses: ["invited"] })).toEqual(["Emil"]);
      expect(await found({ statuses: ["invited", "locked"] })).toEqual(["Emil", "Finn"]);
      expect(await found({ seen: "never" })).toEqual(["Emil"]);
      expect(await found({ seen: "older-90d" })).toEqual(["Dora", "Finn"]);
      expect(await found({ passkey: true })).toEqual(["Ben"]);
      expect(await found({ source: "freeipa" })).toEqual(["Gero"]);
      expect((await list({ search: tag, kind: "guest" })).total).toBe(2);

      // figures: only Core accounts end in the strip, on their own day
      const result = await accountsAppService.people.overview({ actor, today: "2026-12-02", now: NOW });
      if (!result.ok) throw new Error(result.error.message);
      expect(result.data.guest.ends[1]).toBeGreaterThanOrEqual(1);
      expect(result.data.person.ends[10]).toBeGreaterThanOrEqual(1);
      expect(result.data.service_account.needs).toBeGreaterThanOrEqual(1);
      expect(result.data.guest.ends).toHaveLength(30);

      // only an administrator reads it
      const member = { ...actor, roles: ["user"] };
      for (const refused of [
        await accountsAppService.people.list({ actor: member, query: {} }),
        await accountsAppService.people.overview({ actor: member, today: "2026-12-02" }),
      ])
        expect(refused.ok ? 200 : refused.error.status).toBe(403);

      // the page costs its figures and its rows, whatever the filters
      const meter = await meterSql();
      try {
        expect(await meter.during(() => list({ kind: "guest", groupIds: [sales], statuses: ["active"] }))).toHaveLength(1);
        expect(await meter.during(() => accountsAppService.people.overview({ actor, today: "2026-12-02", now: NOW }))).toHaveLength(1);
      } finally {
        await meter.close();
      }
    } finally {
      await sql`DELETE FROM auth.users WHERE uid LIKE ${`ppl-%-${tag}`}`;
      await sql`DELETE FROM auth.service_accounts WHERE name LIKE ${`%${tag}`}`;
      await sql`DELETE FROM auth.groups WHERE name LIKE ${`%-${tag}`}`;
    }
  });

  test("pages through the whole list once, also where many rows share their place", async () => {
    const tag = crypto.randomUUID().slice(0, 8);
    await sql`
      INSERT INTO auth.users (uid, source, profile, display_name, mail, last_login_local)
      SELECT 'ppl-page-' || n || '-' || ${tag}::text, 'core', 'user', 'Same name ' || ${tag}::text,
        'ppl-page-' || n || '-' || ${tag}::text || '@example.test', ${day(-1)}::timestamptz
      FROM generate_series(1, 230) n`;
    const actor = { userId: crypto.randomUUID(), uid: "admin", roles: ["user", "admin"], provider: "local" };
    try {
      const ids: string[] = [];
      let after: string | undefined;
      const totals: (number | null)[] = [];
      do {
        const page = await accountsAppService.people.list({ actor, query: { search: tag }, after, now: NOW });
        if (!page.ok) throw new Error(page.error.message);
        ids.push(...page.data.items.map((entry) => entry.id));
        totals.push(page.data.total);
        after = page.data.next ?? undefined;
      } while (after);
      expect(ids).toHaveLength(230);
      expect(new Set(ids).size).toBe(230);
      expect(totals).toEqual([230, null, null]);
    } finally {
      await sql`DELETE FROM auth.users WHERE uid LIKE ${`ppl-page-%-${tag}`}`;
    }
  });
});
