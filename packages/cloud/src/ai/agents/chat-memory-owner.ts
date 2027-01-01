import type { SQL, SQLQuery } from "bun";
import { sql } from "../../runtime/clients";
import { logger } from "../../services/logging";
import { chatCountsForPersonSql, isOfKind } from "./chat-access";
import { AGENT_KINDS } from "./kinds";
import { ensureDefaultAgent } from "./personal-agents";

/** To whom something learned belongs: what one agent knows about one person. */
export type AiMemoryOwner = { agentId: string; userId: string };
/** The same for somebody who may have no agent yet. They have no entries either. */
export type AiMemoryOwnerOrNewPerson = { agentId: string | null; userId: string };

const learnsAboutPerson = () =>
  Object.values(AGENT_KINDS)
    .filter((facts) => facts.learnsAboutPerson)
    .reduce((all, facts) => sql`${all} OR ${isOfKind(facts)}`, sql`FALSE`);

/**
 * For which person and which agent a chat stands in everything that is learned, as a subquery with the columns `user_id`
 * and `agent_id`. The only place that decides this. It is always the chat, never the account that acts.
 *
 * - A chat of a personal agent: its person and this agent. A private chat: its one person and its agent.
 * - A chat without an agent: the person who started it, and their default agent. `agent_id` is `NULL` if they have none yet.
 * - A chat of a team, and one that an account started: no row. Nothing is learned there and nothing is shown.
 *
 * It says nothing about access. `alias` names `ai.conversations` in the query.
 *
 * ```ts
 * sql`SELECT owner.user_id FROM ai.conversations c JOIN LATERAL ${chatMemoryOwnerSql("c")} owner ON true`;
 * sql`SELECT c.id FROM ai.conversations c WHERE (${userId}::uuid, ${agentId}::uuid) IN ${chatMemoryOwnerSql("c")}`;
 * ```
 */
export const chatMemoryOwnerSql = (alias: string): SQLQuery => {
  // It refuses an alias that is not a plain identifier.
  const person = chatCountsForPersonSql(alias);
  const agentId = sql.unsafe(`${alias}.agent_id`);
  return sql`(SELECT person.user_id, COALESCE(${agentId}, (SELECT agent.id FROM ai.agents agent
      WHERE agent.owner_user_id = person.user_id AND agent.is_default)) AS agent_id
    FROM (SELECT ${person} AS user_id) person
    WHERE person.user_id IS NOT NULL AND (${agentId} IS NULL
      OR EXISTS (SELECT 1 FROM ai.agents agent WHERE agent.id = ${agentId} AND (${learnsAboutPerson()}))))`;
};

/** The same for one chat. `null`: nothing is learned in it, or it does not exist. */
export const chatMemoryOwner = async (chatId: string, db: SQL = sql): Promise<AiMemoryOwnerOrNewPerson | null> => {
  const [owner] = await db<AiMemoryOwnerOrNewPerson[]>`SELECT owner.user_id AS "userId", owner.agent_id AS "agentId"
    FROM ai.conversations chat JOIN LATERAL ${chatMemoryOwnerSql("chat")} owner ON true WHERE chat.id = ${chatId}::uuid`;
  return owner ? { ...owner } : null;
};

/** Before something is stored: somebody who has no agent yet gets the default one. Only Core can do this. */
export const memoryOwnerForStoring = async ({ agentId, userId }: AiMemoryOwnerOrNewPerson, db?: SQL): Promise<AiMemoryOwner> => {
  if (agentId) return { agentId, userId };
  const agent = await ensureDefaultAgent({ userId }, { db });
  if (!agent.ok) throw new Error(agent.error.message);
  return { agentId: agent.data.id, userId };
};

const log = logger("ai:agents");

/**
 * Core accepts a message. What the Assistant then remembers in this chat needs an agent, and its process cannot create one.
 * Almost everybody got theirs when they opened the Assistant, but not somebody who only ever wrote with `cld` or an API key.
 * A failure does not stop the message: the chat works without an agent, and the next message tries again.
 *
 * It has a transaction of its own and waits only a moment for somebody who is being changed or removed. Call it before the
 * chat is locked, because whoever removes a person locks the chats first.
 */
export const giveAgentForMemory = async (chatId: string): Promise<void> => {
  try {
    const owner = await chatMemoryOwner(chatId);
    if (!owner || owner.agentId) return;
    await sql.begin(async (tx) => {
      await tx`SET LOCAL lock_timeout = '2s'`;
      await memoryOwnerForStoring(owner, tx);
    });
  } catch (error) {
    log.warn("A person got no agent with their message, so the Assistant can remember nothing in this chat yet", { error });
  }
};
