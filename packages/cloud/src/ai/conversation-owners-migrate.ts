import type { SQL } from "bun";
import { addColumns, createIndexes, withTableLock } from "../services/migration-ddl";

/** Prepare typed ownership without changing who the conversation API admits. */
export const migrateAiConversationOwners = async (db: SQL): Promise<void> => {
  await addColumns(db, "ai.conversations", {
    created_by_service_account_id: "UUID REFERENCES auth.service_accounts(id) ON DELETE SET NULL",
  });
  await addColumns(db, "ai.conversation_creations", {
    owner_service_account_id: "UUID REFERENCES auth.service_accounts(id) ON DELETE CASCADE",
  });
  // Keep the old ON CONFLICT (owner_user_id, request_id) working after its
  // primary key becomes nullable. The two typed identities never share a key.
  await createIndexes(db, "ai.conversation_creations", [
    { name: "idx_ai_conversation_creations_user", definition: "(owner_user_id, request_id)", unique: true },
    { name: "idx_ai_conversation_creations_account", definition: "(owner_service_account_id, request_id)", unique: true },
  ]);
  await createIndexes(db, "ai.conversations", [
    {
      name: "idx_ai_conversations_account_active_place",
      definition: "(created_by_service_account_id, place_type, place_id) WHERE archived_at IS NULL AND place_type IS NOT NULL",
      unique: true,
    },
  ]);
  const [state] = await db<{ conversation_ready: boolean; creation_ready: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='ai.conversations'::regclass
      AND conname='ai_conversations_typed_owner') AS conversation_ready,
      EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='ai.conversation_creations'::regclass
      AND conname='ai_conversation_creations_typed_owner') AS creation_ready`;
  if (!state?.conversation_ready) {
    await withTableLock(db, "ai.conversations", (tx) =>
      tx`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='ai.conversations'::regclass AND conname='ai_conversations_typed_owner') THEN
        ALTER TABLE ai.conversations ADD CONSTRAINT ai_conversations_typed_owner
          CHECK (num_nonnulls(created_by_user_id, created_by_service_account_id) <= 1) NOT VALID;
      END IF;
    END $$`.simple(),
    );
  }
  if (!state?.creation_ready) {
    await withTableLock(db, "ai.conversation_creations", (tx) =>
      tx`DO $$ DECLARE primary_key TEXT; BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='ai.conversation_creations'::regclass AND conname='ai_conversation_creations_typed_owner') THEN
        SELECT conname INTO primary_key FROM pg_constraint
          WHERE conrelid='ai.conversation_creations'::regclass AND contype='p';
        IF primary_key IS NOT NULL THEN
          EXECUTE format('ALTER TABLE ai.conversation_creations DROP CONSTRAINT %I', primary_key);
        END IF;
        ALTER TABLE ai.conversation_creations ALTER COLUMN owner_user_id DROP NOT NULL;
        ALTER TABLE ai.conversation_creations ADD CONSTRAINT ai_conversation_creations_typed_owner
          CHECK (num_nonnulls(owner_user_id, owner_service_account_id) = 1) NOT VALID;
      END IF;
    END $$`.simple(),
    );
  }
  // Validate outside the strong lock that adds a constraint. A large history
  // can be scanned while ordinary readers and writers keep using the table.
  const pending = await db<{ table_name: "ai.conversations" | "ai.conversation_creations"; name: string }[]>`
    SELECT conrelid::regclass::text AS table_name, conname AS name FROM pg_constraint
    WHERE (conrelid='ai.conversations'::regclass AND conname='ai_conversations_typed_owner'
      OR conrelid='ai.conversation_creations'::regclass AND conname='ai_conversation_creations_typed_owner')
      AND NOT convalidated`;
  for (const constraint of pending) {
    if (constraint.table_name === "ai.conversations") {
      await withTableLock(db, "ai.conversations", (tx) =>
        tx`ALTER TABLE ai.conversations VALIDATE CONSTRAINT ai_conversations_typed_owner`.simple(),
      );
    } else {
      await withTableLock(db, "ai.conversation_creations", (tx) =>
        tx`ALTER TABLE ai.conversation_creations VALIDATE CONSTRAINT ai_conversation_creations_typed_owner`.simple(),
      );
    }
  }
};
