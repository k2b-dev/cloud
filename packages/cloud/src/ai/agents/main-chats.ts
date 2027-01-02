import type { SQL } from "bun";
import { toPgUuidArray } from "../../services/postgres";
import { createAiShortId } from "../short-id";

const ATTEMPTS = 5;

/**
 * Gives every one of these agents its main chat and returns how many got one. An agent that has one keeps it. An agent with
 * private chats gets none here: each of its people has an own one, which begins with their first draft or message.
 *
 * Whoever creates an agent calls it in the same transaction, so that no agent is ever without its main chat.
 */
export const addMainChats = async (tx: SQL, agentIds: readonly string[]): Promise<number> => {
  let added = 0;
  for (let attempt = 1; ; attempt++) {
    const missing = await tx<{ id: string }[]>`SELECT agent.id FROM ai.agents agent
      WHERE agent.id = ANY(${toPgUuidArray([...agentIds])}::uuid[]) AND NOT agent.private_chats
        AND NOT EXISTS (SELECT 1 FROM ai.conversations chat WHERE chat.agent_id = agent.id AND chat.is_main)`;
    if (missing.length === 0) return added;
    if (attempt > ATTEMPTS) throw new Error("Failed to give every agent its main chat");
    const rows = JSON.stringify(missing.map(({ id }) => ({ agent: id, shortId: createAiShortId() })));
    // A short id that is taken already leaves its agent for the next round.
    const created = await tx`INSERT INTO ai.conversations (short_id, agent_id, is_main)
      SELECT "shortId", agent, true FROM jsonb_to_recordset(${rows}::text::jsonb) AS wanted(agent uuid, "shortId" text)
      ON CONFLICT DO NOTHING RETURNING id`;
    added += created.length;
  }
};
