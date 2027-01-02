import type { SQL } from "bun";
import { addColumns, replaceTrigger } from "../services/migration-ddl";
import { MESSAGE_DRAFT_LIVE_KEY } from "./message-drafts-migrate";

/**
 * A recording belongs to a chat and to the person who spoke: one row in `ai.dictations`, which ends with the chat and with
 * the person.
 *
 * `keeps_sound` tells where the sound of a recording lies. True: `source_bytes` is the recording that the person can listen
 * to, and it stays until they delete it. False, as for every recording from before this column: the sound became a file of
 * the chat, and `source_bytes` is only the copy from which the text is made. Nothing converts such a recording.
 */
export const migrateRecordings = async (db: SQL): Promise<void> => {
  await addColumns(db, "ai.dictations", { keeps_sound: "BOOLEAN NOT NULL DEFAULT false" });

  // A Core of an earlier release that still runs empties `source_bytes` when the text is there and when somebody discards a
  // recording, because there the sound is also a file of the chat. Here it is the only one. It goes only together with
  // `keeps_sound`, which an older Core does not know.
  await db`CREATE OR REPLACE FUNCTION ai.keep_recording_sound() RETURNS trigger AS $$
    BEGIN
      NEW.source_bytes := OLD.source_bytes;
      RETURN NEW;
    END
    $$ LANGUAGE plpgsql`.simple();
  await replaceTrigger(
    db,
    "ai.dictations",
    "ai_recording_sound_kept",
    "CREATE TRIGGER ai_recording_sound_kept BEFORE UPDATE OF source_bytes ON ai.dictations FOR EACH ROW " +
      "WHEN ((old.keeps_sound AND new.keeps_sound AND (new.source_bytes IS NULL))) EXECUTE FUNCTION ai.keep_recording_sound()",
  );

  // The news goes to the same key as the news of the person's draft, because `u:<user>` also reaches the programs that act
  // for them. It names only the chat. A recording that ends with its chat or its person is no news.
  await db`CREATE OR REPLACE FUNCTION ai.live_recording_changed() RETURNS trigger AS $$
    DECLARE
      live_key TEXT := ${db.unsafe(`'${MESSAGE_DRAFT_LIVE_KEY}'`)} || NEW.user_id::text;
      chat TEXT;
    BEGIN
      SELECT short_id INTO chat FROM ai.conversations WHERE id = NEW.conversation_id;
      IF chat IS NOT NULL THEN
        PERFORM events.enqueue(gen_random_uuid(), 'core', 'live', live_key, jsonb_build_object(
          'v', 1, 'k', live_key,
          'd', jsonb_build_object('type', 'ai.recordings_changed', 'conversationId', chat)
        ));
      END IF;
      RETURN NULL;
    END
    $$ LANGUAGE plpgsql`.simple();
  await replaceTrigger(
    db,
    "ai.dictations",
    "ai_live_dictations_changed",
    "CREATE TRIGGER ai_live_dictations_changed AFTER INSERT ON ai.dictations FOR EACH ROW EXECUTE FUNCTION ai.live_recording_changed()",
  );
  await replaceTrigger(
    db,
    "ai.dictations",
    "ai_live_dictations_state_changed",
    "CREATE TRIGGER ai_live_dictations_state_changed AFTER UPDATE ON ai.dictations FOR EACH ROW " +
      "WHEN (((old.status IS DISTINCT FROM new.status) OR (old.disposition IS DISTINCT FROM new.disposition) " +
      "OR (old.keeps_sound IS DISTINCT FROM new.keeps_sound))) EXECUTE FUNCTION ai.live_recording_changed()",
  );
};
