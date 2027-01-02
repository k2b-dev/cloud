import type { SQL, SQLQuery } from "bun";
import { sql } from "../../runtime/clients";
import { chatCountsForPersonSql, isOfKind } from "./chat-access";
import { AGENT_KINDS } from "./kinds";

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
 * - A chat of a team: no row. Nothing is learned there and nothing is shown.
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
  return sql`(SELECT person.user_id, learner.id AS agent_id
    FROM (SELECT ${person} AS user_id) person
    JOIN (SELECT agent.id FROM ai.agents agent WHERE agent.id = ${sql.unsafe(`${alias}.agent_id`)} AND (${learnsAboutPerson()})) learner ON true
    WHERE person.user_id IS NOT NULL)`;
};

/** The same for one chat. `null`: nothing is learned in it, or it does not exist. */
export const chatMemoryOwner = async (chatId: string, db: SQL = sql): Promise<AiMemoryOwner | null> => {
  const [owner] = await db<AiMemoryOwner[]>`SELECT owner.user_id AS "userId", owner.agent_id AS "agentId"
    FROM ai.conversations chat JOIN LATERAL ${chatMemoryOwnerSql("chat")} owner ON true WHERE chat.id = ${chatId}::uuid`;
  return owner ? { ...owner } : null;
};
