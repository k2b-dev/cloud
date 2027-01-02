import { afterAll, afterEach, beforeAll, expect, setSystemTime, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { browserHash, listBrowsers, rememberSignIn, trustState } from "@k2b/cloud/services/known-browsers";
import { databaseSuite, useFreshDatabase } from "../../../../../../../scripts/fixtures/test-infra";
import { migrate } from "./device-trust";

const suite = databaseSuite();
const DAY = 86_400_000;

suite("Core device-trust migration", () => {
  let database: Awaited<ReturnType<typeof useFreshDatabase>>;
  beforeAll(async () => {
    database = await useFreshDatabase("device_trust");
    // This migration needs only the auth schema and the referenced account key.
    await sql`CREATE SCHEMA auth`.simple();
    await sql`CREATE TABLE auth.users (id uuid PRIMARY KEY)`.simple();
    // The list of browsers also reads when the session that asks signed in.
    await sql`CREATE TABLE auth.session_families (sid uuid PRIMARY KEY, user_id uuid NOT NULL, issued_at timestamptz NOT NULL)`.simple();
  });
  afterEach(() => setSystemTime());
  afterAll(async () => {
    await database?.drop();
  });

  test("concurrent first migrations create one immutable installation start and all tables", async () => {
    await Promise.all(Array.from({ length: 5 }, () => migrate()));
    const [initial] = await sql<{ started_at: Date }[]>`SELECT started_at FROM auth.device_trust_state`;
    expect(initial).toBeDefined();
    const startedAt = initial!.started_at;
    // Postgres owns migration now(); freeze JS relative to that exact stored value.
    setSystemTime(new Date(startedAt.getTime() + 13 * DAY));
    expect(await trustState(sql, new Date())).toEqual({ startedAt, geoipSince: null, introActive: true });
    setSystemTime(new Date(startedAt.getTime() + 14 * DAY));
    expect((await trustState(sql, new Date())).introActive).toBe(false);
    setSystemTime(new Date(startedAt.getTime() + 40 * DAY));
    await Promise.all([migrate(), migrate(), migrate()]);
    expect(await sql<{ started_at: Date }[]>`SELECT started_at FROM auth.device_trust_state`).toEqual([{ started_at: startedAt }]);
    expect((await trustState(sql, new Date())).introActive).toBe(false);
    expect(await sql`SELECT * FROM auth.known_browsers`).toHaveLength(0);
    expect(await sql`SELECT * FROM auth.sign_in_countries`).toHaveLength(0);
  });

  test("missing installation state keeps the introduction active without writing", async () => {
    await sql
      .begin(async (tx) => {
        await tx`DELETE FROM auth.device_trust_state`;
        setSystemTime(new Date("2026-10-18T12:00:00Z"));
        expect(await trustState(tx, new Date())).toEqual({ startedAt: null, geoipSince: null, introActive: true });
        expect(await tx`SELECT * FROM auth.device_trust_state`).toHaveLength(0);
        throw new Error("rollback missing state");
      })
      .catch((error: unknown) => {
        if (!(error instanceof Error) || error.message !== "rollback missing state") throw error;
      });
  });

  test("adds the notice column once, marks old rows announced, and bounds JSONB to 1024 bytes", async () => {
    await migrate();
    // Model the schema shipped before the notice, in this file's fresh database only.
    await sql`ALTER TABLE auth.known_browsers DROP COLUMN notice, DROP COLUMN notice_attempted_at`.simple();
    const id = crypto.randomUUID();
    const firstSeen = new Date("2026-10-16T07:14:00.000Z");
    setSystemTime(firstSeen);
    await sql`INSERT INTO auth.users (id) VALUES (${id}::uuid)`;
    await sql`INSERT INTO auth.known_browsers (user_id, browser_hash, browser, os, first_seen_at, last_seen_at)
      VALUES (${id}::uuid, ${Buffer.alloc(32, 1)}, 'chrome', 'macos', ${firstSeen}, ${firstSeen})`;
    await migrate();
    expect(
      await sql<
        { notified_at: Date | null; notice: unknown }[]
      >`SELECT notified_at, notice FROM auth.known_browsers WHERE user_id = ${id}::uuid`,
    ).toEqual([{ notified_at: firstSeen, notice: null }]);
    const snapshot = { signedInAt: firstSeen.toISOString() };
    await sql`INSERT INTO auth.known_browsers (user_id, browser_hash, browser, os, first_seen_at, last_seen_at, notice)
      VALUES (${id}::uuid, ${Buffer.alloc(32, 2)}, 'chrome', 'macos', ${firstSeen}, ${firstSeen}, ${JSON.stringify(snapshot)}::text::jsonb)`;
    const before = await sql`SELECT id, notified_at, notice FROM auth.known_browsers WHERE user_id = ${id}::uuid ORDER BY browser_hash`;
    await migrate();
    expect(await sql`SELECT id, notified_at, notice FROM auth.known_browsers WHERE user_id = ${id}::uuid ORDER BY browser_hash`).toEqual(
      before,
    );
    expect(before[1]).toMatchObject({ notified_at: null, notice: snapshot });
    // A Bun SQL query runs once awaited; `expect().rejects` alone would never start it.
    await expect(
      (async () =>
        await sql`UPDATE auth.known_browsers SET notice = ${JSON.stringify({ value: "界".repeat(400) })}::text::jsonb WHERE user_id = ${id}::uuid`)(),
    ).rejects.toThrow();
    expect(await sql`SELECT indexname FROM pg_indexes WHERE schemaname = 'auth' AND indexname = 'known_browsers_unnotified'`).toHaveLength(
      1,
    );
    await sql`DELETE FROM auth.users WHERE id = ${id}::uuid`;
  });

  test("adds the way of the sign-in beside a sign-in in progress, keeps old rows, and changes nothing the second time", async () => {
    await migrate();
    // Model the schema shipped before the way was stored, in this file's fresh database only.
    await sql`ALTER TABLE auth.known_browsers DROP COLUMN sign_in_method, DROP COLUMN sign_in_method_at`.simple();
    const id = crypto.randomUUID();
    const signedInAt = new Date("2026-10-16T07:14:00.000Z");
    setSystemTime(signedInAt);
    await sql`INSERT INTO auth.users (id) VALUES (${id}::uuid)`;
    const signInOfEarlierVersion = (db: typeof sql, cookie: string) => db`
      INSERT INTO auth.known_browsers (user_id, browser_hash, browser, os, first_seen_at, last_seen_at)
      VALUES (${id}::uuid, ${browserHash(id, cookie)}, 'chrome', 'macos', ${signedInAt}, ${signedInAt})`;
    await signInOfEarlierVersion(sql, "before");

    // A sign-in of an earlier version holds its row; the migration waits for it and the sign-in finishes untouched.
    const held = Promise.withResolvers<void>();
    const inserted = Promise.withResolvers<void>();
    const signIn = sql.begin(async (tx) => {
      await signInOfEarlierVersion(tx, "during");
      inserted.resolve();
      await held.promise;
    });
    await inserted.promise;
    const migration = migrate();
    const waiting = async () =>
      (
        await sql<{ waiting: boolean }[]>`SELECT EXISTS (SELECT 1 FROM pg_locks
          WHERE relation = 'auth.known_browsers'::regclass AND NOT granted) AS waiting`
      )[0]!.waiting;
    for (let tries = 0; !(await waiting()); tries++) {
      if (tries > 200) throw new Error("The migration never asked for its lock");
      await Bun.sleep(10);
    }
    held.resolve();
    await Promise.all([signIn, migration]);

    const columns = () => sql`SELECT attname, format_type(atttypid, atttypmod) AS type, attnotnull FROM pg_attribute
      WHERE attrelid = 'auth.known_browsers'::regclass AND attname LIKE 'sign_in_method%' ORDER BY attname`;
    const added = [...(await columns())];
    expect(added).toEqual([
      { attname: "sign_in_method", type: "text", attnotnull: false },
      { attname: "sign_in_method_at", type: "timestamp with time zone", attnotnull: false },
    ]);
    const stored = () => sql`SELECT * FROM auth.known_browsers WHERE user_id = ${id}::uuid ORDER BY browser_hash`;
    const before = [...(await stored())];
    expect(before.map((row) => [row.sign_in_method, row.sign_in_method_at])).toEqual([
      [null, null],
      [null, null],
    ]);

    // The second run takes no lock on the table, so it ends while a sign-in holds its own.
    await sql.begin(async (tx) => {
      await tx`LOCK TABLE auth.known_browsers IN ROW EXCLUSIVE MODE`;
      await migrate();
    });
    expect([...(await columns())]).toEqual(added);
    expect([...(await stored())]).toEqual(before);

    // An earlier version that still runs writes its rows, and this one reads both.
    await signInOfEarlierVersion(sql, "after");
    const later = new Date("2026-10-17T07:14:00.000Z");
    await sql.begin((tx) =>
      rememberSignIn(tx, {
        userId: id,
        cookie: "before",
        firstName: null,
        method: "passkey",
        device: null,
        locale: null,
        browser: "chrome",
        os: "macos",
        country: null,
        city: null,
        now: later,
        announce: false,
      }),
    );
    expect(
      (await listBrowsers(sql, { userId: id, sid: crypto.randomUUID(), cookie: "before", now: later })).map((entry) => entry.method),
    ).toEqual(["passkey", null, null]);
    await sql`DELETE FROM auth.users WHERE id = ${id}::uuid`;
  });
});
