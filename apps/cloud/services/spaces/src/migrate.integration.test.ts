import { afterAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { settleBackgroundIndexBuilds } from "@k2b/cloud/services/concurrent-index";
import { addColumns } from "@k2b/cloud/services/migration-ddl";
import { SQL } from "bun";
import { meterSql } from "../../../../../scripts/fixtures/sql-meter";
import { databaseSuite, testInfra, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { migrate } from "./migrate";
import * as comments from "./service/comments";
import { readCalendarSourcePage } from "./service/items";
import * as reactions from "./service/reactions";

const database = testInfra.database ? await useMigratedDatabase("spaces_migrate") : undefined;
afterAll(async () => {
  if (!database) return;
  await settleBackgroundIndexBuilds();
  await sql.close();
  await database.drop();
});

/** The Spaces schema as the catalog reports it: live columns, constraints with their definitions, and indexes. */
const catalog = async () => ({
  columns: await sql`
    SELECT c.relname AS table, a.attname AS column, a.attnum AS position, format_type(a.atttypid, a.atttypmod) AS type,
      a.attnotnull AS not_null, pg_get_expr(d.adbin, d.adrelid) AS default_value
    FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid
    LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE c.relnamespace = 'spaces'::regnamespace AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped
    ORDER BY c.relname, a.attnum`,
  constraints: await sql`
    SELECT conrelid::regclass::text AS table, conname AS name, contype AS kind, pg_get_constraintdef(oid) AS definition,
      convalidated AS validated
    FROM pg_constraint WHERE connamespace = 'spaces'::regnamespace
    ORDER BY 1, 2`,
  indexes: await sql`
    SELECT i.indrelid::regclass::text AS table, c.relname AS name, pg_get_indexdef(i.indexrelid) AS definition, i.indisvalid AS valid
    FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    WHERE c.relnamespace = 'spaces'::regnamespace
    ORDER BY 1, 2`,
});

/** Lock modes that wait behind a dump (ACCESS SHARE) or an index build (SHARE UPDATE EXCLUSIVE). */
const BLOCKING_MODES = ["ShareUpdateExclusiveLock", "ShareLock", "ShareRowExclusiveLock", "ExclusiveLock", "AccessExclusiveLock"];
/** Statements that take a table lock before they look at the catalog. */
const LOCKING_DDL = /^(?:ALTER\b|CREATE (?:UNIQUE )?INDEX\b|LOCK\b|COMMENT ON\b)/i;

databaseSuite()("Spaces startup migration", () => {
  test("missing calendar indexes build beside writers without holding startup", async () => {
    await settleBackgroundIndexBuilds();
    await sql`DROP INDEX spaces.idx_items_space_due_timed, spaces.idx_items_space_due_date`.simple();
    const writer = new SQL({ url: database!.url, max: 1 });
    await writer`BEGIN`.simple();
    await writer`LOCK TABLE spaces.items IN ROW EXCLUSIVE MODE`.simple();
    const migration = migrate();
    try {
      const settled = await Promise.race([migration.then(() => true), Bun.sleep(15_000).then(() => false)]);
      expect(settled).toBe(true);
      // The held writer prevents a concurrent index becoming ready, while ordinary reads still run.
      expect(
        await readCalendarSourcePage({
          subject: { type: "user", userId: "00000000-0000-4000-8000-000000000001" },
          dateConfig: { timeZone: "UTC" },
          spaceIds: ["None01"],
          from: "2026-03-02T00:00:00Z",
          to: "2026-03-03T00:00:00Z",
          limit: 1,
        }),
      ).toEqual({ singles: [], more: false, series: [] });
    } finally {
      await writer`ROLLBACK`.simple();
      await writer.close();
      await migration;
      expect(await settleBackgroundIndexBuilds()).toBe(true);
    }
    const indexes = await sql<{ name: string; valid: boolean }[]>`
      SELECT c.relname AS name, i.indisvalid AS valid FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
      WHERE c.relnamespace = 'spaces'::regnamespace AND c.relname IN ('idx_items_space_due_timed', 'idx_items_space_due_date')`;
    expect(indexes).toHaveLength(2);
    expect(indexes.every((index) => index.valid)).toBe(true);
  }, 120_000);

  test("a start that changes nothing runs no ALTER or CREATE INDEX", async () => {
    const before = await catalog();
    const meter = await meterSql();
    try {
      const statements = await meter.during(() => migrate());
      expect(statements.filter((statement) => LOCKING_DDL.test(statement))).toEqual([]);
    } finally {
      await meter.close();
    }
    expect(await catalog()).toEqual(before);
  }, 120_000);

  // Every Spaces table sits behind a dump and an index build, as on a deploy next to a backup or a background build.
  test("a start that changes nothing takes no lock that waits behind a dump or an index build", async () => {
    const tables = (
      await sql<{ name: string }[]>`
        SELECT c.oid::regclass::text AS name FROM pg_class c
        WHERE c.relnamespace = 'spaces'::regnamespace AND c.relkind = 'r' ORDER BY 1`
    ).map((row) => row.name);
    expect(tables).toContain("spaces.items");
    const holder = new SQL({ url: database!.url, max: 1, connection: { application_name: "pg_dump" } });
    const builder = new SQL({ url: database!.url, max: 1, connection: { application_name: "index build" } });
    const probe = new SQL({ url: database!.url, max: 1 });
    await holder.unsafe(`BEGIN; LOCK TABLE ${tables.join(", ")} IN ACCESS SHARE MODE`).simple();
    await builder.unsafe(`BEGIN; LOCK TABLE ${tables.join(", ")} IN SHARE UPDATE EXCLUSIVE MODE`).simple();
    const builderPid = (await builder<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`)[0]!.pid;
    // Every blocking request waits behind the holders, so polling sees it for as long as it waits.
    const seen = new Set<string>();
    let probing = true;
    const polling = (async () => {
      while (probing) {
        const rows = await probe<{ relation: string; mode: string; granted: boolean }[]>`
          SELECT l.relation::regclass::text AS relation, l.mode, l.granted FROM pg_locks l
          JOIN pg_class c ON c.oid = l.relation
          WHERE l.locktype = 'relation' AND c.relnamespace = 'spaces'::regnamespace
            AND l.pid NOT IN (pg_backend_pid(), ${builderPid})
            AND l.mode = ANY(${`{${BLOCKING_MODES.join(",")}}`}::text[])`;
        for (const row of rows) seen.add(`${row.mode} on ${row.relation}${row.granted ? "" : " (waiting)"}`);
        await Bun.sleep(10);
      }
    })();
    const migration = migrate();
    try {
      const settled = await Promise.race([migration.then(() => true), Bun.sleep(15_000).then(() => false)]);
      probing = false;
      await polling;
      expect([...seen]).toEqual([]);
      expect(settled).toBe(true);
    } finally {
      probing = false;
      await polling;
      await holder`ROLLBACK`.simple();
      await builder`ROLLBACK`.simple();
      await Promise.all([holder.close(), builder.close(), probe.close()]);
      await migration.catch(() => undefined);
    }
  }, 120_000);

  test("comments and reactions let go of the accounts table while sign-ins go on, and keep who wrote them", async () => {
    // The tables as cloud-v0.102.0 leaves them.
    await sql`ALTER TABLE spaces.comments ADD CONSTRAINT comments_service_account_id_fkey
      FOREIGN KEY (service_account_id) REFERENCES auth.service_accounts(id) ON DELETE SET NULL`.simple();
    await sql`ALTER TABLE spaces.item_reactions ADD CONSTRAINT item_reactions_service_account_id_fkey
      FOREIGN KEY (service_account_id) REFERENCES auth.service_accounts(id) ON DELETE CASCADE`.simple();
    const references = async () =>
      (
        await sql<{ name: string }[]>`SELECT conname AS name FROM pg_constraint
          WHERE connamespace = 'spaces'::regnamespace AND confrelid = 'auth.service_accounts'::regclass ORDER BY 1`
      ).map((row) => row.name);
    expect(await references()).toContain("comments_service_account_id_fkey");
    const signIn = new SQL({ url: database!.url, max: 1 });
    const other = new SQL({ url: database!.url, max: 1 });
    await signIn`BEGIN`.simple();
    await signIn`SELECT 1 FROM auth.service_accounts LIMIT 1`;
    const waits = async () =>
      (
        await sql`SELECT 1 FROM pg_locks WHERE relation = 'auth.service_accounts'::regclass AND NOT granted AND mode = 'AccessExclusiveLock'`
      ).length > 0;
    const until = async (state: boolean) => {
      const deadline = Date.now() + 20_000;
      while ((await waits()) !== state) {
        if (Date.now() > deadline) throw new Error(`The start did not ${state ? "wait for" : "let go of"} the accounts`);
        await Bun.sleep(5);
      }
    };
    const migration = migrate();
    try {
      // It gives up and tries again, so a sign-in behind it waits only for one attempt.
      await until(true);
      await other`SELECT 1 FROM auth.service_accounts LIMIT 1`;
      await until(true);
    } finally {
      await signIn`ROLLBACK`.simple();
      await Promise.all([signIn.close(), other.close()]);
      await migration;
    }
    const left = await references();
    expect(left).not.toContain("comments_service_account_id_fkey");
    expect(left).not.toContain("item_reactions_service_account_id_fkey");

    // An older release that starts beside this one runs these statements, and writes in this form.
    const before = await catalog();
    await addColumns(sql, "spaces.comments", {
      service_account_id: "UUID REFERENCES auth.service_accounts(id) ON DELETE SET NULL",
    });
    await sql`CREATE TABLE IF NOT EXISTS spaces.item_reactions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      item_id UUID NOT NULL REFERENCES spaces.items(id) ON DELETE CASCADE,
      emoji TEXT NOT NULL,
      user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
      service_account_id UUID REFERENCES auth.service_accounts(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
      CONSTRAINT item_reactions_one_reactor CHECK (num_nonnulls(user_id, service_account_id) = 1)
    )`.simple();
    expect(await catalog()).toEqual(before);
    const accountId = crypto.randomUUID();
    await sql`INSERT INTO auth.service_accounts (id, name, kind) VALUES (${accountId}::uuid, 'Night export', 'agent')`;
    const [space] = await sql<{ id: string }[]>`INSERT INTO spaces.spaces (short_id, name) VALUES ('KeepN1', 'Kept names') RETURNING id`;
    const [column] = await sql<{ id: string }[]>`INSERT INTO spaces.columns (short_id, space_id, name)
      VALUES ('KeepN2', ${space!.id}::uuid, 'Open') RETURNING id`;
    const [item] = await sql<{ id: string }[]>`INSERT INTO spaces.items (short_id, space_id, column_id, title)
      VALUES ('KeepN3', ${space!.id}::uuid, ${column!.id}::uuid, 'Kept') RETURNING id`;
    await sql`INSERT INTO spaces.comments (id, short_id, item_id, recurrence_id, user_id, service_account_id, content)
      VALUES (gen_random_uuid(), 'KeepN4', ${item!.id}::uuid, NULL, NULL, ${accountId}::uuid, 'Exported') ON CONFLICT (id) DO NOTHING`;
    await sql`INSERT INTO spaces.item_reactions (item_id, emoji, service_account_id, created_at)
      VALUES (${item!.id}::uuid, '👍', ${accountId}::uuid, clock_timestamp())
      ON CONFLICT (item_id, emoji, service_account_id) WHERE service_account_id IS NOT NULL DO NOTHING`;
    await sql`DELETE FROM auth.service_accounts WHERE id = ${accountId}::uuid`;
    const reader = { kind: "user" as const, id: crypto.randomUUID(), locale: "en" };
    expect((await comments.list({ itemId: item!.id, reader })).items.map((comment) => comment.userName)).toEqual(["Night export"]);
    expect(await reactions.listForItem(item!.id, reader)).toMatchObject([
      { emoji: "👍", count: 1, own: false, people: [{ displayName: "Night export" }] },
    ]);
    await sql`DELETE FROM spaces.spaces WHERE id = ${space!.id}::uuid`;
  }, 120_000);

  // An installation from before the short-ID constraints, the TEXT ids and the optional message id converges on start.
  test("a start repairs an older schema to the same catalog a fresh install has", async () => {
    const fresh = await catalog();
    await sql`
      ALTER TABLE spaces.items DROP CONSTRAINT items_short_id_format,
        ADD CONSTRAINT items_short_id_format CHECK (short_id ~ '^[0-9A-Za-z]{4,6}$'),
        ADD COLUMN email_thread_id TEXT;
      ALTER TABLE spaces.comments DROP CONSTRAINT comments_short_id_format;
      ALTER TABLE spaces.wormholes DROP CONSTRAINT wormholes_short_id_format,
        ADD CONSTRAINT wormholes_short_id_format CHECK (short_id ~ '^[0-9A-Za-z]{6}$') NOT VALID;
      ALTER TABLE spaces.tags ALTER COLUMN short_id DROP NOT NULL;
      ALTER TABLE spaces.calendar_invitation_sources ALTER COLUMN message_id SET NOT NULL;
      ALTER TABLE spaces.calendar_invitation_deliveries ALTER COLUMN draft_id TYPE VARCHAR(6);
      DROP INDEX spaces.idx_items_column;
    `.simple();
    expect(await catalog()).not.toEqual(fresh);
    await migrate();
    expect(await catalog()).toEqual(fresh);
  }, 120_000);
});
