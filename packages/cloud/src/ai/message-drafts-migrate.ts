import type { SQL } from "bun";
import { createIndexes, replaceTrigger } from "../services/migration-ddl";

/** The key of the live updates that only the person's own sessions may hear. */
export const MESSAGE_DRAFT_LIVE_KEY = "d:";

/**
 * The text in the input belongs to a chat and to the person who writes it: one row for each pair. It ends with the chat and
 * with the person.
 *
 * `draft_content`, `draft_revision` and `draft_updated_at` at `ai.conversations` held one text for the whole chat before. The
 * changeover to agents in Core takes the text from there and drops them.
 */
export const migrateMessageDrafts = async (db: SQL): Promise<void> => {
  await db`CREATE TABLE IF NOT EXISTS ai.message_drafts (
    conversation_id UUID NOT NULL REFERENCES ai.conversations(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    content JSONB NOT NULL,
    revision BIGINT NOT NULL,
    updated_at TIMESTAMPTZ,
    PRIMARY KEY (conversation_id, user_id)
  )`.simple();
  await createIndexes(db, "ai.message_drafts", [{ name: "idx_ai_message_drafts_user", definition: "(user_id)" }]);

  // What became of a send, for a sender that asks again with the same key. It stays as long as the chat: the turn can be
  // long finished and the queued entry long started when the second attempt arrives.
  await db`CREATE TABLE IF NOT EXISTS ai.message_sends (
    conversation_id UUID NOT NULL REFERENCES ai.conversations(id) ON DELETE CASCADE,
    sender_id UUID NOT NULL,
    send_key UUID NOT NULL,
    input_hash TEXT NOT NULL,
    turn_id UUID REFERENCES ai.turns(id) ON DELETE SET NULL,
    queued_message_id UUID REFERENCES ai.queued_messages(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (conversation_id, sender_id, send_key)
  )`.simple();
  await createIndexes(db, "ai.message_sends", [
    { name: "idx_ai_message_sends_turn", definition: "(turn_id) WHERE turn_id IS NOT NULL" },
    { name: "idx_ai_message_sends_queued", definition: "(queued_message_id) WHERE queued_message_id IS NOT NULL" },
  ]);

  // Only what is written now is news: every writer stores now(), and the conversion keeps the old times.
  // The update carries only the version. It goes to a key of its own, which `aiLiveChannels.draft` opens to nobody but the
  // person, because `u:<user>` also reaches the programs that act for them.
  await db`CREATE OR REPLACE FUNCTION ai.live_message_draft_changed() RETURNS trigger AS $$
    DECLARE
      live_key TEXT := ${db.unsafe(`'${MESSAGE_DRAFT_LIVE_KEY}'`)} || NEW.user_id::text;
      chat TEXT;
    BEGIN
      SELECT short_id INTO chat FROM ai.conversations WHERE id = NEW.conversation_id;
      IF chat IS NOT NULL THEN
        PERFORM events.enqueue(gen_random_uuid(), 'core', 'live', live_key, jsonb_build_object(
          'v', 1, 'k', live_key,
          'd', jsonb_build_object('type', 'ai.draft_changed', 'conversationId', chat, 'revision', NEW.revision)
        ));
      END IF;
      RETURN NULL;
    END
    $$ LANGUAGE plpgsql`.simple();
  await replaceTrigger(
    db,
    "ai.message_drafts",
    "ai_live_message_drafts_changed",
    "CREATE TRIGGER ai_live_message_drafts_changed AFTER INSERT OR UPDATE ON ai.message_drafts " +
      "FOR EACH ROW WHEN ((new.updated_at >= now())) EXECUTE FUNCTION ai.live_message_draft_changed()",
  );
};
