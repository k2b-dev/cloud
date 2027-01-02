import { afterAll, beforeAll, expect, test } from "bun:test";
import { databaseSuite, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { sql } from "../../runtime/clients";
import { migrateChatReferenceIndexes } from "./chat-reference-indexes";

databaseSuite()("the indexes for the deletion of a chat", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  beforeAll(async () => {
    database = await useMigratedDatabase("chat_reference_indexes");
  }, 60_000);
  afterAll(() => database?.drop());

  /**
   * Every foreign key to a chat, or to something that PostgreSQL deletes with it, for which it has to read a whole table. An
   * index helps if it begins with a column of the key, and holds all rows or all that refer to something.
   */
  const withoutIndex = async () =>
    (
      await sql<{ name: string }[]>`
        WITH RECURSIVE deleted(id) AS (
          VALUES ('ai.conversations'::regclass::oid), ('ai.messages'::regclass::oid), ('ai.turns'::regclass::oid)
          UNION SELECT link.conrelid FROM deleted JOIN pg_constraint link ON link.confrelid = deleted.id
            WHERE link.contype = 'f' AND link.confdeltype = 'c'
        )
        SELECT link.conrelid::regclass || ': ' || pg_get_constraintdef(link.oid) AS name
        FROM deleted JOIN pg_constraint link ON link.confrelid = deleted.id AND link.contype = 'f'
        WHERE NOT EXISTS (
          SELECT 1 FROM pg_index index JOIN pg_attribute first ON first.attrelid = index.indrelid AND first.attnum = index.indkey[0]
          WHERE index.indrelid = link.conrelid AND index.indisvalid AND first.attnum = ANY(link.conkey)
            AND (index.indpred IS NULL OR pg_get_expr(index.indpred, index.indrelid) = format('(%I IS NOT NULL)', first.attname))
        ) ORDER BY 1`
    ).map(({ name }) => name);

  test("everything that refers to a chat, or to what goes away with it, has one", async () => {
    // A new table with such a reference needs an index too. Add it where the table is made.
    expect(await withoutIndex()).toEqual([]);
  });

  test("a start builds only the one that is missing", async () => {
    const indexes = () =>
      sql<{ name: string; id: string }[]>`SELECT indexrelid::regclass::text AS name, indexrelid::text AS id
        FROM pg_index JOIN pg_class ON pg_class.oid = indrelid WHERE relnamespace = 'ai'::regnamespace ORDER BY 1`;
    const before = await indexes();
    await migrateChatReferenceIndexes(sql);
    expect(await indexes()).toEqual(before);

    await sql`DROP INDEX ai.idx_ai_turn_steers_message_id`.simple();
    expect(await withoutIndex()).toEqual(["ai.turn_steers: FOREIGN KEY (message_id) REFERENCES ai.messages(id) ON DELETE SET NULL"]);
    await migrateChatReferenceIndexes(sql);
    expect(await withoutIndex()).toEqual([]);
    const added = (await indexes()).filter(({ id }) => !before.some((index) => index.id === id));
    expect(added.map(({ name }) => name)).toEqual(["ai.idx_ai_turn_steers_message_id"]);
  });
});
