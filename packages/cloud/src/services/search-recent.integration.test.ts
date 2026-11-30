import { afterAll, beforeAll, expect, test } from "bun:test";
import { meterSql } from "../../../../scripts/fixtures/sql-meter";
import { databaseSuite, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { sql } from "../runtime/clients";
import { SEARCH_RECENT_STORED, searchRecent } from "./search-recent";

databaseSuite()("search recently opened", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  const users: string[] = [];
  beforeAll(async () => {
    database = await useMigratedDatabase("search_recent");
    const rows = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile)
      VALUES (${`recent-a-${crypto.randomUUID()}`}, 'local', 'user'), (${`recent-b-${crypto.randomUUID()}`}, 'local', 'user')
      RETURNING id`;
    users.push(...rows.map((row) => row.id));
  }, 120_000);
  afterAll(async () => {
    await sql.close();
    await database?.drop();
  });
  const ref = (id: string) => ({ type: "demo.item", id });

  test("each person keeps their own newest opens, bounded, and opening again moves an entry to the top", async () => {
    const [alice, bob] = users as [string, string];
    for (let index = 0; index < SEARCH_RECENT_STORED + 5; index++) await searchRecent.remember(alice, ref(`a${index}`));
    await searchRecent.remember(bob, ref("b0"));
    const [{ count } = { count: 0 }] = await sql<{ count: number }[]>`
      SELECT count(*)::int AS count FROM auth.search_recent WHERE user_id = ${alice}::uuid`;
    expect(count).toBe(SEARCH_RECENT_STORED);
    // The oldest five are forgotten; the newest is first.
    const listed = await searchRecent.list(alice, SEARCH_RECENT_STORED);
    expect(listed.map((entry) => entry.ref.id)).toEqual(
      Array.from({ length: SEARCH_RECENT_STORED }, (_, index) => `a${SEARCH_RECENT_STORED + 4 - index}`),
    );
    await searchRecent.remember(alice, ref("a10"));
    expect((await searchRecent.list(alice, 1))[0]?.ref).toEqual(ref("a10"));
    expect(await searchRecent.list(alice, 100)).toHaveLength(SEARCH_RECENT_STORED);
    // Bob never sees Alice's entries, and clearing Alice's leaves his.
    expect((await searchRecent.list(bob, 20)).map((entry) => entry.ref)).toEqual([ref("b0")]);
    await searchRecent.clear(alice);
    expect(await searchRecent.list(alice, 20)).toEqual([]);
    expect(await searchRecent.list(bob, 20)).toHaveLength(1);
  });

  test("remembering and listing each cost one statement, and a deleted person's entries go with them", async () => {
    const [, bob] = users as [string, string];
    const meter = await meterSql();
    try {
      expect(await meter.during(() => searchRecent.remember(bob, ref("b1")))).toHaveLength(1);
      expect(await meter.during(() => searchRecent.list(bob, 8))).toHaveLength(1);
    } finally {
      await meter.close();
    }
    await sql`DELETE FROM auth.users WHERE id = ${bob}::uuid`;
    const [{ count } = { count: -1 }] = await sql<{ count: number }[]>`
      SELECT count(*)::int AS count FROM auth.search_recent WHERE user_id = ${bob}::uuid`;
    expect(count).toBe(0);
  });
});
