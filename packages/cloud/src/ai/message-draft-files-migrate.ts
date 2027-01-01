import type { SQL } from "bun";
import { createIndexes } from "../services/migration-ddl";

/**
 * The files that somebody attached to the text in the input of a chat. They belong to this draft until the message is sent,
 * and end with the chat and with the person. The ID comes from the page that uploads; it means nothing in another chat or
 * for another person. `last_named_at` is when a stored draft began or stopped to name the file, and null before the first
 * one did.
 */
export const migrateMessageDraftFiles = async (db: SQL): Promise<void> => {
  await db`CREATE TABLE IF NOT EXISTS ai.message_draft_files (
    conversation_id UUID NOT NULL REFERENCES ai.conversations(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    id UUID NOT NULL,
    name TEXT NOT NULL,
    media_type TEXT NOT NULL,
    size BIGINT NOT NULL,
    bytes BYTEA NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_named_at TIMESTAMPTZ,
    PRIMARY KEY (conversation_id, user_id, id)
  )`.simple();
  // PostgreSQL 15 cannot set this while it creates the table.
  await db`ALTER TABLE ai.message_draft_files ALTER COLUMN bytes SET STORAGE EXTERNAL`.simple();
  await createIndexes(db, "ai.message_draft_files", [
    { name: "idx_ai_message_draft_files_user", definition: "(user_id)" },
    { name: "idx_ai_message_draft_files_age", definition: "(COALESCE(last_named_at, created_at))" },
  ]);
};
