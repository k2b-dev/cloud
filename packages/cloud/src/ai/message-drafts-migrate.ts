import type { SQL } from "bun";
import { createIndexes, replaceTrigger } from "../services/migration-ddl";

/** The key of the live updates that only the person's own sessions may hear. */
export const MESSAGE_DRAFT_LIVE_KEY = "d:";

/**
 * The text in the input belongs to a chat and to the person who writes it: one row for each pair. It ends with the chat and
 * with the person.
 *
 * `draft_content`, `draft_revision` and `draft_updated_at` at `ai.conversations` held one text for the whole chat before.
 * They stay until a later cleanup drops them, because an older Core can still run during an update. This Core neither reads
 * nor writes them; `migrateFormerChatDrafts` is the only code that looks at what an older one puts there.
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

/**
 * A Core of an earlier release that still runs during an update saves the text at the chat. The trigger carries each such
 * write over to the person of the chat.
 *
 * It replaces only what the same place held before the write, and only at the end of the stored draft. So the older Core
 * goes on writing its own text, and taking it out when it sends it, while a text that was written here in the meantime
 * stays in front, word for word. The version always rises, so an open page sees that something changed.
 *
 * SECURITY DEFINER: the role of an application has no right on the new table, and its writes to a chat must not fail.
 */
export const migrateFormerChatDrafts = async (db: SQL): Promise<void> => {
  await db`CREATE OR REPLACE FUNCTION ai.carry_former_chat_draft() RETURNS trigger AS $$
    DECLARE
      before_write JSONB := '[]'::jsonb;
      written JSONB;
      stored RECORD;
      kept JSONB;
      gap JSONB := jsonb_build_object('type', 'text', 'text', E'\\n\\n');
    BEGIN
      IF NEW.created_by_user_id IS NULL OR NOT EXISTS (SELECT 1 FROM auth.users WHERE id = NEW.created_by_user_id) THEN
        RETURN NULL;
      END IF;
      written := CASE WHEN jsonb_typeof(NEW.draft_content) = 'array' THEN NEW.draft_content ELSE '[]'::jsonb END;
      IF TG_OP = 'UPDATE' AND jsonb_typeof(OLD.draft_content) = 'array' THEN before_write := OLD.draft_content; END IF;

      INSERT INTO ai.message_drafts (conversation_id, user_id, content, revision, updated_at)
      VALUES (NEW.id, NEW.created_by_user_id, written, NEW.draft_revision, NEW.draft_updated_at)
      ON CONFLICT (conversation_id, user_id) DO NOTHING;
      IF FOUND THEN RETURN NULL; END IF;

      SELECT content, revision INTO stored FROM ai.message_drafts
      WHERE conversation_id = NEW.id AND user_id = NEW.created_by_user_id FOR UPDATE;
      IF NOT FOUND THEN RETURN NULL; END IF;
      SELECT COALESCE(jsonb_agg(part ORDER BY n), '[]'::jsonb) INTO kept
      FROM jsonb_array_elements(stored.content) WITH ORDINALITY AS parts(part, n)
      WHERE n <= jsonb_array_length(stored.content) - jsonb_array_length(before_write);
      IF kept || before_write IS DISTINCT FROM stored.content THEN kept := stored.content; END IF;
      IF kept || written = stored.content THEN RETURN NULL; END IF;
      IF jsonb_array_length(written) = 0 THEN
        IF (kept -> -1) = gap THEN kept := kept - -1; END IF;
      ELSIF jsonb_array_length(kept) > 0 AND (kept -> -1) IS DISTINCT FROM gap THEN
        kept := kept || jsonb_build_array(gap);
      END IF;
      UPDATE ai.message_drafts SET content = kept || written, revision = GREATEST(revision + 1, NEW.draft_revision), updated_at = now()
      WHERE conversation_id = NEW.id AND user_id = NEW.created_by_user_id;
      RETURN NULL;
    END
    $$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp;
    REVOKE EXECUTE ON FUNCTION ai.carry_former_chat_draft() FROM PUBLIC`.simple();
  await replaceTrigger(
    db,
    "ai.conversations",
    "ai_former_chat_draft_written",
    "CREATE TRIGGER ai_former_chat_draft_written AFTER UPDATE OF draft_content, draft_revision ON ai.conversations " +
      "FOR EACH ROW WHEN ((new.draft_revision IS DISTINCT FROM old.draft_revision)) EXECUTE FUNCTION ai.carry_former_chat_draft()",
  );
  await replaceTrigger(
    db,
    "ai.conversations",
    "ai_former_chat_draft_created",
    "CREATE TRIGGER ai_former_chat_draft_created AFTER INSERT ON ai.conversations " +
      "FOR EACH ROW WHEN ((new.draft_revision > 0)) EXECUTE FUNCTION ai.carry_former_chat_draft()",
  );
};
