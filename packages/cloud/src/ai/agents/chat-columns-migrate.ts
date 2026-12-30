import type { SQL } from "bun";
import { buildConcurrentIndexesInBackground, type ConcurrentIndex } from "../../services/concurrent-index";
import { logger } from "../../services/logging";
import { addColumns } from "../../services/migration-ddl";

/**
 * The chats of an agent, and those that belong to one person alone, with the most recently used first. They also serve the
 * deletion of an agent or a person, which takes these chats along. Today's chats have neither value and enter no index.
 */
export const AGENT_CHAT_INDEXES: readonly ConcurrentIndex[] = [
  {
    name: "idx_ai_conversations_agent",
    table: "ai.conversations",
    definition: "(agent_id, last_used_at DESC, id) WHERE agent_id IS NOT NULL",
  },
  {
    name: "idx_ai_conversations_private_to",
    table: "ai.conversations",
    definition: "(private_to, last_used_at DESC, id) WHERE private_to IS NOT NULL",
  },
];

/**
 * To whom a chat belongs besides the person who started it: its agent, and in a private chat its one person. A chat ends
 * with either of them. `./chat-access` says who may use it.
 *
 * Both columns are empty in every chat of today, so Postgres adds them without reading the table. It is one of the largest
 * tables of an installation: the indexes are built next to live writes, and startup does not wait for them.
 */
export const migrateChatColumns = async (db: SQL): Promise<void> => {
  await addColumns(db, "ai.conversations", {
    agent_id: "UUID REFERENCES ai.agents(id) ON DELETE CASCADE",
    private_to: "UUID REFERENCES auth.users(id) ON DELETE CASCADE",
  });
  void buildConcurrentIndexesInBackground(AGENT_CHAT_INDEXES, { db, log: logger("ai:agents"), purpose: "chats of agents" });
};
