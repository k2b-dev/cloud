import type { SQL } from "bun";
import { createIndexes } from "../../services/migration-ddl";

/**
 * Every column that refers to a chat, or to something that goes away with it, and that no other index begins with. Most rows
 * of a nullable one refer to nothing, so its index holds only the others.
 */
const COLUMNS: Record<string, { always?: readonly string[]; sometimes?: readonly string[] }> = {
  "ai.conversation_resource_refs": { sometimes: ["source_turn_id"] },
  "ai.conversation_sources": { sometimes: ["source_turn_id"] },
  "ai.inter_chat_messages": {
    always: ["source_conversation_id", "source_turn_id", "target_conversation_id"],
    sometimes: ["target_turn_id", "target_message_id"],
  },
  "ai.memories": { sometimes: ["source_conversation_id", "source_message_id"] },
  "ai.memory_learning_runs": { sometimes: ["conversation_id", "turn_id"] },
  "ai.memory_workflow_evidence": { always: ["conversation_id"] },
  "ai.pending_actions": { always: ["conversation_id"] },
  "ai.queued_messages": { always: ["conversation_id"] },
  "ai.structured_runs": { sometimes: ["conversation_id", "turn_id"] },
  "ai.turn_steers": { always: ["conversation_id"], sometimes: ["message_id"] },
};

/**
 * Lets PostgreSQL delete a chat without reading whole tables. For each deleted chat, message and turn it looks for the rows
 * that refer to it, and without an index it reads all rows of all chats each time. A person or an agent with many chats
 * could then not be removed in any reasonable time, and the chats stay locked meanwhile.
 *
 * Needs all tables of the chats, and runs before the changeover to agents, which deletes the chats of removed people.
 */
export const migrateChatReferenceIndexes = async (db: SQL): Promise<void> => {
  for (const [table, { always = [], sometimes = [] }] of Object.entries(COLUMNS)) {
    const name = (column: string) => `idx_${table.replace(".", "_")}_${column}`;
    await createIndexes(db, table, [
      ...always.map((column) => ({ name: name(column), definition: `(${column})` })),
      ...sometimes.map((column) => ({ name: name(column), definition: `(${column}) WHERE ${column} IS NOT NULL` })),
    ]);
  }
};
