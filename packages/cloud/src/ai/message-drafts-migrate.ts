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
  await migrateFormerChatDrafts(db);
};

/**
 * A Core of an earlier release that still runs during an update saves the text at the chat. The trigger carries each such
 * write over to the person of the chat.
 *
 * It looks for the parts that the same place held before the write, all in a row, from the end of the stored draft, and
 * replaces exactly them. So the older Core goes on writing its own text, and taking it out when it sends it, while
 * everything that was written here in the meantime stays word for word. Without them, a new text goes behind the draft.
 *
 * It never decides by the versions: both count on their own and can be equal by chance. But a page that stays open can ask
 * the older and the new Core by turns, so the draft has the version of the chat only while both hold the same text, and a
 * higher one otherwise.
 *
 * SECURITY DEFINER: the role of an application has no right on the new table, and its writes to a chat must not fail.
 */
const migrateFormerChatDrafts = async (db: SQL): Promise<void> => {
  // An old error stored some lists as JSON in a string. What nobody can read counts as empty, as in the conversion.
  await db`CREATE OR REPLACE FUNCTION ai.former_chat_draft_parts(stored JSONB) RETURNS jsonb AS $$
    BEGIN
      IF jsonb_typeof(stored) = 'string' THEN stored := (stored #>> '{}')::jsonb; END IF;
      RETURN CASE WHEN jsonb_typeof(stored) = 'array' THEN stored ELSE '[]'::jsonb END;
    EXCEPTION WHEN OTHERS THEN
      RETURN '[]'::jsonb;
    END
    $$ LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp;
    REVOKE EXECUTE ON FUNCTION ai.former_chat_draft_parts(JSONB) FROM PUBLIC`.simple();
  await db`CREATE OR REPLACE FUNCTION ai.carry_former_chat_draft() RETURNS trigger AS $$
    DECLARE
      written JSONB := ai.former_chat_draft_parts(NEW.draft_content);
      before_write JSONB;
      width INT;
      place INT;
      stored RECORD;
      front JSONB;
      rest JSONB;
      joined JSONB;
      least_revision BIGINT;
      gap JSONB := jsonb_build_object('type', 'text', 'text', E'\\n\\n');
    BEGIN
      IF NEW.created_by_user_id IS NULL OR NOT EXISTS (SELECT 1 FROM auth.users WHERE id = NEW.created_by_user_id) THEN
        RETURN NULL;
      END IF;
      INSERT INTO ai.message_drafts (conversation_id, user_id, content, revision, updated_at)
      VALUES (NEW.id, NEW.created_by_user_id, written, NEW.draft_revision, NEW.draft_updated_at)
      ON CONFLICT (conversation_id, user_id) DO NOTHING;
      IF FOUND THEN RETURN NULL; END IF;
      SELECT content, revision INTO stored FROM ai.message_drafts
      WHERE conversation_id = NEW.id AND user_id = NEW.created_by_user_id FOR UPDATE;
      IF NOT FOUND THEN RETURN NULL; END IF;

      before_write := ai.former_chat_draft_parts(OLD.draft_content);
      width := jsonb_array_length(before_write);
      IF width > 0 THEN
        SELECT max(n) INTO place FROM generate_series(0, jsonb_array_length(stored.content) - width) AS n
        WHERE before_write = (SELECT jsonb_agg(stored.content -> i ORDER BY i) FROM generate_series(n, n + width - 1) AS i);
      END IF;

      IF place IS NULL THEN
        front := stored.content;
        rest := '[]'::jsonb;
        IF jsonb_array_length(written) > 0 AND jsonb_array_length(front) > 0 AND (front -> -1) <> gap THEN
          front := front || jsonb_build_array(gap);
        END IF;
      ELSE
        SELECT COALESCE(jsonb_agg(part ORDER BY n) FILTER (WHERE n <= place), '[]'::jsonb),
          COALESCE(jsonb_agg(part ORDER BY n) FILTER (WHERE n > place + width), '[]'::jsonb) INTO front, rest
        FROM jsonb_array_elements(stored.content) WITH ORDINALITY AS parts(part, n);
        -- The gap that stood beside the text that goes. Every other one can be from the person.
        IF jsonb_array_length(written) = 0 THEN
          IF (front -> -1) = gap AND (rest = '[]'::jsonb OR (rest -> 0) = gap) THEN front := front - -1;
          ELSIF front = '[]'::jsonb AND (rest -> 0) = gap THEN rest := rest - 0;
          END IF;
        END IF;
      END IF;
      joined := front || written || rest;
      least_revision := CASE WHEN joined = written THEN NEW.draft_revision ELSE NEW.draft_revision + 1 END;
      IF joined = stored.content AND stored.revision >= least_revision THEN RETURN NULL; END IF;
      UPDATE ai.message_drafts SET content = joined, revision = GREATEST(stored.revision + 1, least_revision), updated_at = now()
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
