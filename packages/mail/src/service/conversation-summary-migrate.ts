import { addColumns, createIndexes } from "@k2b/cloud/services/migration-ddl";
import type { sql } from "bun";
import { withShortIdDb } from "../lib/short-id";

export const SUMMARY_ENTRIES_VERSION = 6;
export const SUMMARY_ENTRIES_NAME = "summary_entries";

/** Additions shared by startup and schema fixtures; all statements are idempotent. */
export const migrateConversationSummaries = async (db: typeof sql): Promise<void> => {
  await addColumns(db, "mail.conversations", {
    summary_metadata: "jsonb NOT NULL DEFAULT '{}'::jsonb",
    summary_entry_id: "uuid REFERENCES mail.conversation_comments(id) ON DELETE SET NULL",
  });
  await addColumns(db, "mail.conversation_comments", { summary_metadata: "jsonb" });
  // Summary authors are the signed snapshot in metadata. A legacy summary can lack an
  // author, and workflow identifiers are not necessarily UUIDs. Notes still require both columns.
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
  // Older writers recorded the actor and exact summary revision in activity, including clears.
  await db`WITH latest AS (
    SELECT candidate.id AS conversation_id, a.actor_kind, a.actor_id, a.created_at,
      a.metadata->'after'->>'summaryRevision' AS summary_revision
    FROM mail.conversations candidate
    CROSS JOIN LATERAL (
      SELECT event.actor_kind, event.actor_id, event.created_at, event.metadata
      FROM mail.activity_events event WHERE event.conversation_id = candidate.id
        AND event.action = 'conversation.summary_updated' AND event.outcome = 'confirmed'
        AND event.metadata->'after'->>'summaryRevision' IS NOT NULL
      ORDER BY event.created_at DESC, event.id DESC LIMIT 1
    ) a WHERE candidate.summary_entry_id IS NULL AND candidate.summary_metadata = '{}'::jsonb AND candidate.summary_revision > 1
  ) UPDATE mail.conversations c SET summary_metadata = jsonb_build_object(
      'source', CASE WHEN a.actor_kind = 'workflow' THEN 'workflow' ELSE 'person' END,
      'author', CASE
        WHEN a.actor_kind = 'workflow' AND w.workflow_id IS NOT NULL
          THEN jsonb_build_object('kind','workflow','id',w.workflow_id,'name',w.name)
        WHEN u.id IS NOT NULL THEN jsonb_build_object('kind','user','id',u.id,'name',COALESCE(NULLIF(u.display_name,''),u.uid))
        ELSE NULL END,
      'ai', false, 'generatedAt', a.created_at)
    FROM latest a
    LEFT JOIN mail.workflow_source_names w ON a.actor_kind = 'workflow' AND w.version_id = a.actor_id
    LEFT JOIN auth.service_accounts sa ON a.actor_kind = 'service_account' AND sa.id = a.actor_id
    LEFT JOIN auth.users u ON u.id = CASE WHEN a.actor_kind = 'user' THEN a.actor_id ELSE sa.delegated_user_id END
    WHERE c.id = a.conversation_id AND c.summary_metadata = '{}'::jsonb
      AND a.summary_revision = c.summary_revision::text`;
  // Backfill under the startup migration transaction. Keep the revision fence intact,
  // including pending jobs. Clearing the legacy text makes a repeated pass a no-op.
  let after: string | null = null;
  for (;;) {
    const rows: { id: string }[] = await db<{ id: string }[]>`SELECT id FROM mail.conversations
      WHERE summary IS NOT NULL AND summary_entry_id IS NULL AND (${after}::uuid IS NULL OR id > ${after}::uuid)
      ORDER BY id LIMIT 100 FOR NO KEY UPDATE`;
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
          FROM mail.conversations WHERE id=${row.id}::uuid AND summary IS NOT NULL AND summary_entry_id IS NULL
          RETURNING id, conversation_id
        ) UPDATE mail.conversations c SET summary_entry_id=entry.id,summary=NULL,summary_metadata='{}'::jsonb
          FROM entry WHERE c.id=entry.conversation_id`,
      );
      after = row.id;
    }
  }
  await db`INSERT INTO mail.schema_migrations(version,name) VALUES (${SUMMARY_ENTRIES_VERSION},${SUMMARY_ENTRIES_NAME})
    ON CONFLICT (version) DO NOTHING`;
  await db`
    CREATE TABLE IF NOT EXISTS mail.conversation_summary_requests (
      conversation_id uuid PRIMARY KEY REFERENCES mail.conversations(id) ON DELETE CASCADE,
      mailbox_id uuid NOT NULL REFERENCES mail.mailboxes(id) ON DELETE CASCADE,
      request_id uuid NOT NULL,
      request jsonb NOT NULL,
      basis jsonb,
      status text NOT NULL CHECK (status IN ('pending','writing','idle','failed','limited')),
      due_at timestamptz NOT NULL,
      claim_id uuid,
      claimed_at timestamptz,
      attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
      failure jsonb,
      limit_info jsonb,
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `;
  await createIndexes(db, "mail.conversation_summary_requests", [
    { name: "conversation_summary_requests_due_idx", definition: "(due_at, conversation_id) WHERE status IN ('pending','writing')" },
  ]);
};
