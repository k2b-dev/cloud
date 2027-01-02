import { sql } from "../runtime/clients";
import { addColumns } from "../services/migration-ddl";

/**
 * The table, its columns and indexes. Schema-only fixtures call this too, so a
 * hand-kept copy of the columns cannot drift from the migration.
 */
export const migrateAiQueuedMessagesTable = async () => {
  await sql`CREATE TABLE IF NOT EXISTS ai.queued_messages (
    id uuid PRIMARY KEY, conversation_id uuid NOT NULL REFERENCES ai.conversations(id) ON DELETE CASCADE,
    position bigint GENERATED ALWAYS AS IDENTITY, submission jsonb NOT NULL, content jsonb NOT NULL,
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','failed','submitted','cancelled')),
    error text, created_at timestamptz NOT NULL DEFAULT now()
  )`.simple();
  await sql`ALTER TABLE ai.queued_messages ADD COLUMN IF NOT EXISTS origin jsonb,
    ADD COLUMN IF NOT EXISTS author_user_id uuid`.simple();
  // Repair legacy null provenance without overwriting server-authored non-person writers.
  await sql`WITH origins AS (
    SELECT q.id, COALESCE(NULLIF(q.submission#>'{runConfig,writerOrigin}','null'::jsonb),
      jsonb_build_object('kind','person','id',COALESCE(q.submission#>>'{runConfig,actor,user,id}',c.created_by_user_id::text))) AS origin
    FROM ai.queued_messages q JOIN ai.conversations c ON c.id=q.conversation_id
    WHERE q.origin IS NULL OR q.origin='null'::jsonb
  ) UPDATE ai.queued_messages q SET origin=o.origin,
    author_user_id=CASE WHEN o.origin->>'kind'='person' THEN (o.origin->>'id')::uuid ELSE NULL END
    FROM origins o WHERE q.id=o.id`.simple();
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS ai_queued_messages_send_key
    ON ai.queued_messages((submission#>>'{runConfig,send,accountId}'),(submission#>>'{runConfig,send,keyHash}'))
    WHERE submission#>>'{runConfig,send,keyHash}' IS NOT NULL`.simple();
  // Last quota refusal check for fair sweep ordering; also schedules the next dispatch_failed attempt after 15 seconds.
  // This timestamp never proves successful quota admission: assertAllowed runs afresh on every attempt.
  await sql`ALTER TABLE ai.queued_messages ADD COLUMN IF NOT EXISTS quota_checked_at TIMESTAMPTZ`.simple();
  await sql`ALTER TABLE ai.queued_messages ADD COLUMN IF NOT EXISTS revision bigint NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS automation_source text`.simple();
  await sql`UPDATE ai.queued_messages SET automation_source=(origin->>'kind') || ':' || (origin->>'id')
    WHERE automation_source IS NULL AND origin->>'kind' IN ('automation','chat')`.simple();
  // Admission survives queue payload cleanup and conversation deletion. Only execution state changes elsewhere.
  await sql`CREATE TABLE IF NOT EXISTS ai.chat_send_receipts (
    id uuid PRIMARY KEY, account_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE, operation text NOT NULL CHECK(operation='ai.chat.send'),
    key_hash text NOT NULL, input_hash text NOT NULL, conversation_id uuid NOT NULL, chat_id text NOT NULL,
    origin jsonb NOT NULL, turn_trigger jsonb NOT NULL, queued_message_id uuid NOT NULL UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now()
  )`.simple();
  await sql`CREATE INDEX IF NOT EXISTS ai_chat_send_receipts_key ON ai.chat_send_receipts(account_id,operation,key_hash,created_at DESC)`.simple();
  // Immutable internal coordinates: deleting and later reusing a public short ID never redirects a completion.
  await sql`ALTER TABLE ai.chat_send_receipts ADD COLUMN IF NOT EXISTS source_conversation_id uuid,
    ADD COLUMN IF NOT EXISTS source_turn_id uuid`.simple();
  await sql`CREATE OR REPLACE FUNCTION ai.chat_send_receipt_immutable() RETURNS trigger AS $$
    BEGIN RAISE EXCEPTION 'Chat send receipts are immutable'; END;
    $$ LANGUAGE plpgsql`.simple();
  await sql`ALTER TABLE ai.queued_messages ADD COLUMN IF NOT EXISTS delegated_done_at timestamptz,
    ADD COLUMN IF NOT EXISTS delegated_done_fail_count integer NOT NULL DEFAULT 0`.simple();
  // The immutable trigger follows a completed backfill, including on earlier versions of this migration.
  // Backfill and trigger commit together now; a failed start can repeat safely without rescanning on every start.
  await sql.begin(async (tx) => {
    await tx`LOCK TABLE ai.chat_send_receipts IN SHARE ROW EXCLUSIVE MODE`;
    const [migration] = await tx<{ done: boolean }[]>`SELECT EXISTS (SELECT 1 FROM pg_trigger
      WHERE tgrelid='ai.chat_send_receipts'::regclass AND tgname='chat_send_receipt_immutable') AS done`;
    if (!migration!.done) {
      await tx`INSERT INTO ai.chat_send_receipts(id,account_id,operation,key_hash,input_hash,conversation_id,chat_id,origin,turn_trigger,queued_message_id,created_at)
    SELECT q.id,(q.submission#>>'{runConfig,send,accountId}')::uuid,'ai.chat.send',
      q.submission#>>'{runConfig,send,keyHash}',q.submission#>>'{runConfig,send,requestHash}',q.conversation_id,c.short_id,
      q.origin,q.submission#>'{runConfig,turnTrigger}',q.id,q.created_at
    FROM ai.queued_messages q JOIN ai.conversations c ON c.id=q.conversation_id
      JOIN auth.users owner ON owner.id=(q.submission#>>'{runConfig,send,accountId}')::uuid
    WHERE q.submission#>>'{runConfig,send,keyHash}' IS NOT NULL
      AND q.origin IS NOT NULL AND q.submission#>'{runConfig,turnTrigger}' IS NOT NULL
    ON CONFLICT DO NOTHING`.simple();
      await tx`CREATE TRIGGER chat_send_receipt_immutable BEFORE UPDATE ON ai.chat_send_receipts
        FOR EACH ROW EXECUTE FUNCTION ai.chat_send_receipt_immutable()`.simple();
    }
  });
  await sql`ALTER TABLE ai.queued_messages
    ADD COLUMN IF NOT EXISTS send_requested_at timestamptz,
    ADD COLUMN IF NOT EXISTS interrupted_turn_id uuid REFERENCES ai.turns(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS interruption_steps jsonb,
    ADD COLUMN IF NOT EXISTS interruption_deadline timestamptz,
    ADD COLUMN IF NOT EXISTS interruption_client_calls text[],
    ADD COLUMN IF NOT EXISTS submitted_turn_id uuid REFERENCES ai.turns(id) ON DELETE SET NULL`.simple();
  await sql`CREATE INDEX IF NOT EXISTS ai_queued_messages_delegated_done_sweep ON ai.queued_messages(created_at,id)
    WHERE status IN ('cancelled','failed') AND submitted_turn_id IS NULL
      AND origin->>'kind'='chat' AND delegated_done_at IS NULL`.simple();
  // A person's Stop holds the queue until that person acts again (coordinator, 16.11.): Send now starts one entry, a new
  // message of the person releases the hold. Kept on the chat, so no entry needs a second state.
  await addColumns(sql, "ai.conversations", { queue_held_at: "timestamptz" });
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS ai_queued_messages_one_send_now ON ai.queued_messages(conversation_id)
    WHERE send_requested_at IS NOT NULL AND status IN ('pending','failed')`.simple();
  await sql`CREATE INDEX IF NOT EXISTS ai_queued_messages_pending ON ai.queued_messages(conversation_id, position) WHERE status IN ('pending','failed')`.simple();
  // Turn deletes (ON DELETE SET NULL), completion and the sweep look entries up by turn.
  await sql`CREATE INDEX IF NOT EXISTS ai_queued_messages_interrupted_turn ON ai.queued_messages(interrupted_turn_id) WHERE interrupted_turn_id IS NOT NULL`.simple();
  await sql`CREATE INDEX IF NOT EXISTS ai_queued_messages_submitted_turn ON ai.queued_messages(submitted_turn_id) WHERE submitted_turn_id IS NOT NULL`.simple();
};

export const migrateAiMessageQueue = async () => {
  await migrateAiQueuedMessagesTable();
  await sql`CREATE TABLE IF NOT EXISTS ai.queued_message_files (
    message_id uuid NOT NULL REFERENCES ai.queued_messages(id) ON DELETE CASCADE,
    path text NOT NULL, bytes bytea NOT NULL, media_type text NOT NULL, size bigint NOT NULL,
    origin text NOT NULL, dictation_recorded_at timestamptz, updated_at timestamptz NOT NULL, version bigint NOT NULL,
    PRIMARY KEY(message_id, path)
  )`.simple();
  await sql`DROP TRIGGER IF EXISTS ai_live_queued_messages_changed ON ai.queued_messages`.simple();
  await sql`CREATE TRIGGER ai_live_queued_messages_changed AFTER INSERT OR DELETE ON ai.queued_messages
    FOR EACH ROW EXECUTE FUNCTION ai.live_conversation_child_changed('conversation-detail,conversation-list')`.simple();
  await sql`DROP TRIGGER IF EXISTS ai_live_queued_messages_updated ON ai.queued_messages`.simple();
  await sql`CREATE TRIGGER ai_live_queued_messages_updated AFTER UPDATE ON ai.queued_messages
    FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status OR OLD.error IS DISTINCT FROM NEW.error OR OLD.content IS DISTINCT FROM NEW.content OR OLD.send_requested_at IS DISTINCT FROM NEW.send_requested_at)
    EXECUTE FUNCTION ai.live_conversation_child_changed('conversation-detail,conversation-list')`.simple();
};
