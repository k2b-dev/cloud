import { afterAll, beforeAll, expect, test } from "bun:test";
import { databaseSuite, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { sql } from "../runtime/clients";
import { settleBackgroundIndexBuilds } from "../services/concurrent-index";
import { migrateCloudAi } from "./migrate";

// The fixture's clock: every time of the data and of the query is fixed, so no row changes its group with the day.
const NOW = "2026-12-01T12:00:00Z";
// The sidebar's query (`listSidebarConversations` in store.ts): its table, filter and order. The order is checked against
// the store's source below, so the index and the query cannot drift apart unnoticed.
const SIDEBAR_ORDER = "ORDER BY conversation.pinned_at DESC NULLS LAST, conversation.last_used_at DESC, conversation.id";
/**
 * The plan of the sidebar's first page with sorting disabled: Postgres then takes an index that already has the order if
 * there is one, whatever its statistics say, and sorts only when there is none.
 */
const sidebarPlan = async (owner: string) =>
  sql.begin(async (tx) => {
    await tx`SET LOCAL enable_sort = off`.simple();
    await tx`SET LOCAL enable_incremental_sort = off`.simple();
    const rows = await tx.unsafe<{ "QUERY PLAN": string }[]>(
      `EXPLAIN (COSTS OFF)
        SELECT conversation.id FROM ai.conversations conversation
        WHERE conversation.place_type IS NULL
          AND conversation.created_by_user_id = $1::uuid
          AND conversation.archived_at IS NULL
          AND NOT (conversation.pinned_at IS NULL AND COALESCE(conversation.done,
            conversation.last_used_at <= '${NOW}'::timestamptz - interval '7 days'
            AND NOT EXISTS (SELECT 1 FROM ai.turns active_turn WHERE active_turn.conversation_id = conversation.id
              AND NOT COALESCE(active_turn.run_config ? 'background', false) AND active_turn.status IN ('queued', 'running', 'waiting_for_action'))
            AND NOT EXISTS (SELECT 1 FROM ai.queued_messages pending WHERE pending.conversation_id = conversation.id
              AND (pending.status='pending' OR (pending.status='failed' AND pending.automation_source IS NULL)))))
        ${SIDEBAR_ORDER} LIMIT 41`,
      [owner],
    );
    return rows.map((row) => row["QUERY PLAN"]).join("\n");
  });
const sidebarIndex = async () => {
  const [index] = await sql<{ valid: boolean; definition: string }[]>`
    SELECT indisvalid AS valid, pg_get_indexdef(indexrelid) AS definition FROM pg_catalog.pg_index
    WHERE indexrelid = to_regclass('ai.idx_ai_conversations_owner_sidebar')`;
  return index ?? null;
};
const dropSidebarIndex = () => sql`DROP INDEX IF EXISTS ai.idx_ai_conversations_owner_sidebar`.simple();
const buildStarted = async () => {
  for (let attempt = 0; attempt < 400; attempt++) {
    const [build] = await sql<{ pid: number }[]>`SELECT pid FROM pg_catalog.pg_stat_progress_create_index
      WHERE relid = to_regclass('ai.conversations')`;
    if (build) return;
    await Bun.sleep(25);
  }
  throw new Error("The index build did not start");
};

databaseSuite()("the sidebar's chat index", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  const owner = "6c000000-0000-4000-8000-000000000001";
  beforeAll(async () => {
    database = await useMigratedDatabase("ai_conversation_indexes");
    await sql`INSERT INTO auth.users(id,uid,provider,profile) VALUES(${owner}::uuid,'sidebar-owner','local','user')`;
    // Some pinned, some archived, some done by hand or by age, the rest open.
    await sql`
      INSERT INTO ai.conversations(short_id, title, created_by_user_id, created_at, updated_at, last_used_at, pinned_at, archived_at, done)
      SELECT 's' || lpad(n::text, 5, '0'), 'Chat ' || n, ${owner}::uuid, at, at, at,
        CASE WHEN n <= 15 THEN at END, CASE WHEN n BETWEEN 201 AND 300 THEN at END, CASE WHEN n BETWEEN 301 AND 320 THEN true END
      FROM (SELECT n, ${NOW}::timestamptz - make_interval(hours => n) AS at FROM generate_series(1, 500) n) chats`;
    await sql`ANALYZE ai.conversations`.simple();
  }, 120_000);
  afterAll(async () => {
    await settleBackgroundIndexBuilds();
    await sql.close();
    await database?.drop();
  }, 60_000);

  test("the store's sidebar query still orders the way the index does", async () => {
    const store = await Bun.file(new URL("./store.ts", import.meta.url)).text();
    expect(store).toContain(SIDEBAR_ORDER);
  });

  test("the migration builds the index, and the sidebar's page is read from it in order instead of sorted", async () => {
    await dropSidebarIndex();
    expect(await sidebarPlan(owner)).toContain("Sort");
    await migrateCloudAi();
    expect(await settleBackgroundIndexBuilds()).toBe(true);
    expect(await sidebarIndex()).toEqual({
      valid: true,
      definition:
        "CREATE INDEX idx_ai_conversations_owner_sidebar ON ai.conversations USING btree (created_by_user_id, pinned_at DESC NULLS LAST, last_used_at DESC, id) WHERE (archived_at IS NULL)",
    });
    const plan = await sidebarPlan(owner);
    expect(plan).toContain("idx_ai_conversations_owner_sidebar");
    expect(plan).not.toContain("Sort");
  }, 120_000);

  test("chats are written while the migration's build runs, and the migration does not wait for it", async () => {
    await dropSidebarIndex();
    // A long transaction, as a nightly dump holds one, keeps the build running until it ends.
    const dump = await sql.reserve();
    try {
      await dump`BEGIN ISOLATION LEVEL REPEATABLE READ`.simple();
      await dump`SELECT 1`.simple();
      await migrateCloudAi();
      await buildStarted();
      await sql.begin(async (tx) => {
        await tx`SET LOCAL lock_timeout = '2s'`.simple();
        await tx`INSERT INTO ai.conversations(short_id, title, created_by_user_id) VALUES('during1', 'During the build', ${owner}::uuid)`;
        await tx`UPDATE ai.conversations SET title = 'Renamed' WHERE short_id = 'during1'`;
        await tx`DELETE FROM ai.conversations WHERE short_id = 'during1'`;
      });
      // The build was still running: the writes went through next to it, not after it.
      expect((await sidebarIndex())?.valid).toBe(false);
      await dump`COMMIT`.simple();
    } finally {
      await dump`ROLLBACK`.simple();
      dump.release();
    }
    expect(await settleBackgroundIndexBuilds()).toBe(true);
    expect((await sidebarIndex())?.valid).toBe(true);
  }, 120_000);

  test("a repeated migration does not wait for a build that holds the table", async () => {
    const holder = await sql.reserve();
    const settled = (work: Promise<unknown>) =>
      Promise.race([
        work.then(() => "done"),
        // fixed wait: the deadline that tells "waits behind the build" apart; a passing migration ends long before it.
        new Promise((resolve) => setTimeout(() => resolve("waiting"), 20_000).unref()),
      ]);
    let migration: Promise<unknown> | undefined;
    try {
      // SHARE UPDATE EXCLUSIVE, as a concurrent build holds it for as long as it runs.
      await holder`BEGIN`.simple();
      await holder`LOCK TABLE ai.conversations IN SHARE UPDATE EXCLUSIVE MODE`.simple();
      migration = migrateCloudAi();
      expect(await settled(migration)).toBe("done");
    } finally {
      await holder`ROLLBACK`.simple();
      holder.release();
      await migration?.catch(() => undefined);
    }
  }, 120_000);
});
