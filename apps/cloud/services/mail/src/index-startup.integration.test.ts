import { expect, spyOn, test } from "bun:test";
import { lazySync, sql } from "@k2b/cloud";
import { CONCURRENT_INDEX_BUILD_MUTEX_OPTIONS, settleBackgroundIndexBuilds } from "@k2b/cloud/services/concurrent-index";
import { suiteFor } from "../../../../../scripts/fixtures/test-infra";
import { buildBackfillActivityIndex, buildCommandTargetIndex, buildOptionalSearchIndex, migrate, startMailIndexBuilds } from "./migrate";
import { migrateReplyDrafts } from "./migrate-reply-drafts";
import { migrateRoomAccessIndexes } from "./service/room-access-events";

const suite = suiteFor("database", "nats");

// A real older snapshot holds a concurrent partial index in its final phase. Finish the
// observation and release it even against the old implementation, rather than timing out.
const withoutSnapshotWait = async (work: () => Promise<unknown>) => {
  const reader = await sql.reserve();
  let pending: Promise<void> | undefined;
  try {
    await reader`BEGIN ISOLATION LEVEL REPEATABLE READ`.simple();
    await reader`SELECT count(*) FROM pg_catalog.pg_class`;
    let finished = false;
    let failure: unknown;
    pending = work().then(
      () => {
        finished = true;
      },
      (error: unknown) => {
        finished = true;
        failure = error;
      },
    );
    for (const deadline = performance.now() + 5000; !finished; ) {
      const waiting = await sql`SELECT 1 FROM pg_stat_progress_create_index
        WHERE datname=current_database() AND relid=to_regclass($$mail.drafts$$)
          AND phase=$$waiting for old snapshots$$`;
      if (waiting.length) break;
      if (performance.now() > deadline) throw new Error("Startup neither completed nor reached the snapshot wait");
      await Bun.sleep(0);
    }
    expect(failure).toBeUndefined();
    expect(finished).toBe(true);
  } finally {
    await reader`ROLLBACK`.simple();
    await pending;
    reader.release();
  }
};

suite("Mail startup index boundaries", () => {
  test("a permanent failure in the first table leaves later optimization indexes buildable", async () => {
    await sql`DROP INDEX IF EXISTS mail.drafts_shared_derived_message_idx`.simple();
    await sql`DROP INDEX IF EXISTS mail.commands_message_target_idx`.simple();
    await sql`CREATE FUNCTION mail.fail_first_index() RETURNS event_trigger LANGUAGE plpgsql AS $fn$
      BEGIN
        IF current_query() LIKE $$CREATE INDEX CONCURRENTLY IF NOT EXISTS drafts_shared_derived_message_idx %$$ THEN
          RAISE EXCEPTION USING ERRCODE = $$23514$$, MESSAGE = $$injected permanent index failure$$;
        END IF;
      END $fn$`.simple();
    await sql`CREATE EVENT TRIGGER mail_fail_first_index ON ddl_command_start EXECUTE FUNCTION mail.fail_first_index()`.simple();
    try {
      await startMailIndexBuilds();
      expect(await settleBackgroundIndexBuilds(10_000)).toBe(true);
      expect(
        await sql`SELECT 1 FROM pg_index WHERE indexrelid=to_regclass($$mail.commands_message_target_idx$$)
        AND indisvalid AND indisready`,
      ).toHaveLength(1);
      expect(await sql`SELECT 1 WHERE to_regclass($$mail.drafts_shared_derived_message_idx$$) IS NOT NULL`).toHaveLength(0);
    } finally {
      await sql`DROP EVENT TRIGGER mail_fail_first_index`.simple();
      await sql`DROP FUNCTION mail.fail_first_index()`.simple();
      await migrateRoomAccessIndexes();
    }
  });

  test("one Mail lease excludes optimization, UNIQUE replacement and BM25 builds", async () => {
    await sql`DROP INDEX IF EXISTS mail.commands_message_target_idx`.simple();
    await sql`DROP INDEX IF EXISTS mail.activity_events_backfill_operation_idx`.simple();
    await sql`DROP INDEX IF EXISTS mail.message_contents_bm25_idx`.simple();
    const mutex = lazySync((sync) => sync.mutex(CONCURRENT_INDEX_BUILD_MUTEX_OPTIONS))();
    const held = await mutex.acquire({ resource: "mail:indexes" });
    if (!held) throw new Error("Missing fixture index-build lease");
    const logs = spyOn(console, "log");
    try {
      expect(await buildCommandTargetIndex()).toBe("busy");
      expect(await buildBackfillActivityIndex()).toBe("busy");
      expect(logs).toHaveBeenCalledWith(expect.any(String), "Mail index startup deferred to the next start", {
        step: "mail.activity_events_backfill_operation_idx",
      });
      const [extension] = await sql`SELECT 1 FROM pg_extension WHERE extname=$$pg_textsearch$$`;
      expect(await buildOptionalSearchIndex()).toBe(extension ? "busy" : "unavailable");
      if (extension)
        expect(logs).toHaveBeenCalledWith(expect.any(String), "Mail index startup deferred to the next start", {
          step: "message_contents_bm25_idx",
        });
    } finally {
      logs.mockRestore();
      await mutex.release(held);
      await buildCommandTargetIndex();
      await buildBackfillActivityIndex();
      await buildOptionalSearchIndex();
    }
  });

  test("migration returns without building an optional room-access index behind an old snapshot", async () => {
    await sql`DROP INDEX mail.drafts_shared_derived_message_idx`.simple();
    await withoutSnapshotWait(migrate);
    expect(
      await sql`SELECT 1 FROM pg_index WHERE indexrelid=to_regclass($$mail.drafts_one_open_reply_idx$$)
      AND indisvalid AND indisunique`,
    ).toHaveLength(1);
  });

  test("a foreign room-access build is left running and returns busy without a startup retry loop", async () => {
    const reader = await sql.reserve();
    const builder = await sql.reserve();
    let pending: Promise<unknown> | undefined;
    try {
      await sql`DROP INDEX IF EXISTS mail.drafts_shared_derived_message_idx`.simple();
      await reader`BEGIN ISOLATION LEVEL REPEATABLE READ`.simple();
      await reader`SELECT count(*) FROM pg_catalog.pg_class`;
      pending = builder`CREATE INDEX CONCURRENTLY drafts_shared_derived_message_idx ON mail.drafts
        (derived_from_message_id) WHERE edit_mode = 'shared' AND state = 'draft'`
        .simple()
        .then(() => undefined);
      for (const deadline = performance.now() + 5000; ; ) {
        const waiting = await sql`SELECT 1 FROM pg_stat_progress_create_index
          WHERE index_relid=to_regclass('mail.drafts_shared_derived_message_idx') AND phase='waiting for old snapshots'`;
        if (waiting.length) break;
        if (performance.now() > deadline) throw new Error("Foreign build never reached its snapshot wait");
        await Bun.sleep(0);
      }
      expect(await migrateRoomAccessIndexes()).toBe("busy");
      expect(
        await sql`SELECT 1 FROM pg_stat_progress_create_index
        WHERE index_relid=to_regclass('mail.drafts_shared_derived_message_idx')`,
      ).toHaveLength(1);
    } finally {
      await reader`ROLLBACK`.simple();
      await pending;
      reader.release();
      builder.release();
    }
  });

  test("F6 establishes its unique invariant before returning without a concurrent snapshot wait", async () => {
    await sql`DROP INDEX mail.drafts_one_open_reply_idx`.simple();
    await sql`DELETE FROM mail.schema_migrations WHERE version=4`;
    await withoutSnapshotWait(migrateReplyDrafts);
    expect(
      await sql`SELECT 1 FROM pg_index WHERE indexrelid=to_regclass($$mail.drafts_one_open_reply_idx$$)
      AND indisvalid AND indisunique`,
    ).toHaveLength(1);
    expect(await sql`SELECT 1 FROM mail.schema_migrations WHERE version=4 AND (details->>$$completed$$)::boolean`).toHaveLength(1);
  });

  test("a completed F6 marker still requires a genuinely unique index", async () => {
    await sql`DROP INDEX mail.drafts_one_open_reply_idx`.simple();
    await sql`CREATE INDEX drafts_one_open_reply_idx ON mail.drafts (conversation_id)`.simple();
    await withoutSnapshotWait(migrateReplyDrafts);
    expect(
      await sql`SELECT 1 FROM pg_index WHERE indexrelid=to_regclass('mail.drafts_one_open_reply_idx')
      AND indisvalid AND indisready AND indislive AND indisunique`,
    ).toHaveLength(1);
  });
});
