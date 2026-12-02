import type { ConcurrentIndex } from "../services/concurrent-index";

/**
 * The sidebar's open chats (`listSidebarConversations`): one person's chats that are not archived, pinned first, then
 * the most recently used, in exactly the query's order and direction, so the first page is read from the index in
 * order and the scan stops after it. It only makes that read faster, so it is built in the background after the AI
 * migration (`migrateCloudAi`), next to the writes of a large table.
 */
export const AI_CONVERSATION_SIDEBAR_INDEX: ConcurrentIndex = {
  name: "idx_ai_conversations_owner_sidebar",
  table: "ai.conversations",
  definition: "(created_by_user_id, pinned_at DESC NULLS LAST, last_used_at DESC, id) WHERE archived_at IS NULL",
};

/** Same ordering for an account's own chats; historical person rows do not enter this index. */
export const AI_ACCOUNT_CONVERSATION_SIDEBAR_INDEX: ConcurrentIndex = {
  name: "idx_ai_conversations_account_sidebar",
  table: "ai.conversations",
  definition:
    "(created_by_service_account_id, pinned_at DESC NULLS LAST, last_used_at DESC, id) WHERE archived_at IS NULL AND created_by_service_account_id IS NOT NULL",
};
