import { sql } from "../../runtime/clients";

/**
 * Takes the tables of the chats back to the newest release before agents, cloud-v0.102.0: a chat names the person or the
 * account that started it, and holds the text in its input. What agents added beside that stays, switched off, as it stands
 * right before the changeover. Chats that exist already keep their agent and name nobody.
 */
export const toChatsFromBefore = async (): Promise<void> => {
  await sql`
    DROP INDEX ai.uniq_ai_conversations_main, ai.uniq_ai_conversations_place, ai.idx_ai_conversations_agent_sidebar,
      ai.idx_ai_conversations_agent_used, ai.idx_ai_conversations_private_to_used, ai.idx_ai_conversations_project;
    ALTER TABLE ai.conversations DROP CONSTRAINT ai_conversations_main_check, ALTER COLUMN agent_id DROP NOT NULL,
      ADD COLUMN draft_content JSONB NOT NULL DEFAULT '[]'::jsonb,
      ADD COLUMN draft_revision BIGINT NOT NULL DEFAULT 0,
      ADD COLUMN draft_updated_at TIMESTAMPTZ,
      ADD COLUMN created_by_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
      ADD COLUMN created_by_service_account_id UUID REFERENCES auth.service_accounts(id) ON DELETE SET NULL,
      ADD CONSTRAINT ai_conversations_typed_owner CHECK (num_nonnulls(created_by_user_id, created_by_service_account_id) <= 1);
    CREATE UNIQUE INDEX idx_ai_conversations_active_place ON ai.conversations(created_by_user_id, place_type, place_id)
      WHERE archived_at IS NULL AND place_type IS NOT NULL;
    CREATE UNIQUE INDEX idx_ai_conversations_account_active_place ON ai.conversations(created_by_service_account_id, place_type, place_id)
      WHERE archived_at IS NULL AND place_type IS NOT NULL;
    CREATE INDEX idx_ai_conversations_owner_updated ON ai.conversations(created_by_user_id, updated_at DESC) WHERE archived_at IS NULL;
    CREATE INDEX idx_ai_conversations_owner_pinned ON ai.conversations(created_by_user_id, pinned_at DESC, updated_at DESC)
      WHERE archived_at IS NULL;
    CREATE INDEX idx_ai_conversations_project_owner_updated ON ai.conversations(project_id, created_by_user_id, updated_at DESC)
      WHERE project_id IS NOT NULL AND archived_at IS NULL;
    CREATE INDEX idx_ai_conversations_owner_sidebar ON ai.conversations(created_by_user_id, pinned_at DESC NULLS LAST, last_used_at DESC, id)
      WHERE archived_at IS NULL;
    CREATE INDEX idx_ai_conversations_account_sidebar
      ON ai.conversations(created_by_service_account_id, archived_at, pinned_at DESC NULLS LAST, last_used_at DESC, id)
      WHERE created_by_service_account_id IS NOT NULL;
    ALTER TABLE ai.conversation_creations DROP CONSTRAINT ai_conversation_creations_key, ALTER COLUMN agent_id DROP NOT NULL,
      ALTER COLUMN owner_user_id DROP NOT NULL,
      ADD COLUMN owner_service_account_id UUID REFERENCES auth.service_accounts(id) ON DELETE CASCADE,
      ADD CONSTRAINT ai_conversation_creations_typed_owner CHECK (num_nonnulls(owner_user_id, owner_service_account_id) = 1);
    CREATE UNIQUE INDEX idx_ai_conversation_creations_user ON ai.conversation_creations(owner_user_id, request_id);
    CREATE UNIQUE INDEX idx_ai_conversation_creations_account ON ai.conversation_creations(owner_service_account_id, request_id)
  `.simple();
};
