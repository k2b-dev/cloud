import { addColumns, withTableLock } from "@k2b/cloud/services/migration-ddl";
import { unwrap } from "@k2b/stdlib";
import type { sql } from "bun";
import { withShortIdDb } from "../lib/short-id";
import { releaseAiDailyBudget } from "./ai-daily-budget";

export const SUMMARY_ENTRIES_VERSION = 6;
export const SUMMARY_ENTRIES_NAME = "summary_entries";

/** Additions shared by startup and schema fixtures; all statements are idempotent. */
export const migrateConversationSummaries = async (db: typeof sql): Promise<void> => {
  await addColumns(db, "mail.conversations", {
    summary_metadata: "jsonb NOT NULL DEFAULT '{}'::jsonb",
    summary_entry_id: "uuid REFERENCES mail.conversation_comments(id) ON DELETE SET NULL",
  });
  await addColumns(db, "mail.conversation_comments", { summary_metadata: "jsonb" });
  // Ordinary notes have an author. Summary entries keep their attribution in metadata.
  await db`DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='mail.conversation_comments'::regclass
        AND conname='conversation_comments_author_shape') THEN
        ALTER TABLE mail.conversation_comments ALTER COLUMN author_kind DROP NOT NULL,
          ALTER COLUMN author_id DROP NOT NULL, ADD CONSTRAINT conversation_comments_author_shape CHECK (
            (summary_metadata IS NULL AND author_kind IS NOT NULL AND author_id IS NOT NULL)
            OR (summary_metadata IS NOT NULL AND author_kind IS NULL AND author_id IS NULL)
          );
      END IF;
    END $$`.simple();
  await db`INSERT INTO mail.schema_migrations(version,name) VALUES (${SUMMARY_ENTRIES_VERSION},${SUMMARY_ENTRIES_NAME})
    ON CONFLICT (version) DO NOTHING`;
};

export const INTERNAL_NOTES_VERSION = 7;
export const INTERNAL_NOTES_NAME = "internal_notes";

// Installations upgrading past v6 can still hold the text on the conversation.
// Keep the original revision, including a person's decision to clear the text.
const moveInlineSummaries = async (db: typeof sql): Promise<void> => {
  let after: string | null = null;
  for (;;) {
    const rows: { id: string }[] = await db`SELECT c.id FROM mail.conversations c
      LEFT JOIN mail.conversation_comments selected ON selected.id=c.summary_entry_id
      WHERE c.summary IS NOT NULL AND c.summary IS DISTINCT FROM selected.body_markdown
        AND (${after}::uuid IS NULL OR c.id > ${after}::uuid)
      ORDER BY c.id LIMIT 100 FOR NO KEY UPDATE OF c`;
    if (!rows.length) break;
    for (const row of rows) {
      await withShortIdDb(
        db,
        "comment",
        (tx, shortId) => tx`
        WITH entry AS (
          INSERT INTO mail.conversation_comments(short_id,conversation_id,body_markdown,revision,summary_metadata,created_at)
          SELECT ${shortId},id,summary,summary_revision,summary_metadata,
            COALESCE((summary_metadata->>'generatedAt')::timestamptz,updated_at)
          FROM mail.conversations WHERE id=${row.id}::uuid
          RETURNING id, conversation_id
        ) UPDATE mail.conversations c SET summary_entry_id=COALESCE(c.summary_entry_id,entry.id),summary=NULL,summary_metadata='{}'::jsonb
          FROM entry WHERE c.id=entry.conversation_id`,
      );
      after = row.id;
    }
  }
};

/** One-way cutover, under the startup migration lock with the previous workers stopped. */
export const migrateInternalNotes = async (db: typeof sql): Promise<void> => {
  const [done] = await db`SELECT 1 FROM mail.schema_migrations
    WHERE version=${INTERNAL_NOTES_VERSION} AND name=${INTERNAL_NOTES_NAME}`;
  if (done) return;

  const [old] = await db`SELECT to_regclass('mail.conversation_summary_requests') IS NOT NULL AS present`;
  if (old?.present) {
    // Settle only this queue's outstanding holds. Leave completed charges and other tasks alone.
    for (;;) {
      const holds = await db<{ mailbox_id: string; source_id: string; reservation_key: string }[]>`
        SELECT r.mailbox_id, r.source_id, r.reservation_key
        FROM mail.ai_daily_reservations r
        JOIN mail.conversation_summary_requests q ON q.mailbox_id=r.mailbox_id
          AND q.request_id::text=r.reservation_key AND q.request->'source'->>'id'=r.source_id
        WHERE r.state='reserved' ORDER BY r.mailbox_id, r.source_id, r.reservation_key LIMIT 100`;
      if (!holds.length) break;
      for (const hold of holds) {
        unwrap(
          await releaseAiDailyBudget({ db, mailboxId: hold.mailbox_id, sourceId: hold.source_id, reservationKey: hold.reservation_key }),
        );
      }
    }
    await db`DROP TABLE mail.conversation_summary_requests`;
  }
  await db`DELETE FROM ai.workflow_task WHERE app_id='mail' AND run_id IS NULL AND step_key='conversation-summary'`;
  // Moving metadata must not look like a new edit. The migration transaction holds the
  // table locks through re-enabling both timestamp triggers, including on rollback.
  await withTableLock(db, ["mail.conversations", "mail.conversation_comments"], async (tx) => {
    await tx`ALTER TABLE mail.conversations DISABLE TRIGGER conversations_touch_updated_at`;
    await tx`ALTER TABLE mail.conversation_comments DISABLE TRIGGER conversation_comments_touch_updated_at`;
    const [legacy] = await tx`SELECT 1 FROM pg_attribute
      WHERE attrelid='mail.conversations'::regclass AND attname='summary' AND NOT attisdropped`;
    if (legacy) {
      await moveInlineSummaries(tx);
      await tx`ALTER TABLE mail.conversations DROP COLUMN summary`;
    }
    // An old clear may lack attribution. Keep it protected from automated replacement.
    await tx`UPDATE mail.conversations SET summary_metadata='{"source":"person"}'::jsonb
      WHERE summary_entry_id IS NULL AND summary_revision > 1 AND summary_metadata='{}'::jsonb`;
    // Selected and earlier texts live on entries. A clear lives on the conversation.
    for (const table of ["mail.conversation_comments", "mail.conversations"]) {
      await tx`UPDATE ${tx(table)} SET summary_metadata =
        (summary_metadata - ARRAY['ai','nextStep','snapshotMessageCount','truncated']) || jsonb_build_object(
          'source', CASE WHEN summary_metadata->>'source' IN ('workflow','manual_ai','automation') THEN 'automation' ELSE 'person' END,
          'author', CASE WHEN summary_metadata->'author'->>'kind'='user' THEN summary_metadata->'author' END)
        WHERE summary_metadata IS NOT NULL
          AND (summary_metadata <> '{}'::jsonb OR ${table === "mail.conversation_comments"})`;
    }
    await tx`ALTER TABLE mail.conversation_comments ENABLE TRIGGER conversation_comments_touch_updated_at`;
    await tx`ALTER TABLE mail.conversations ENABLE TRIGGER conversations_touch_updated_at`;
  });
  await db`INSERT INTO mail.schema_migrations(version,name) VALUES (${INTERNAL_NOTES_VERSION},${INTERNAL_NOTES_NAME})`;
};
