import { err, fail, ok, type Result } from "@k2b/stdlib";
import type { SQL, SQLQuery } from "bun";
import { withTransaction } from "../../_internal/sql-transaction";
import { wakeIdentityAccessChanged } from "../../events/app-access";
import { sql } from "../../runtime/clients";
import { busyOnLockConflict } from "../../services/resource-end";
import { requireCoreForPerson } from "../../services/service-accounts";
import { agentName, agentSql, withNewShortIds } from "./agent-rows";
import { AGENT_RESOURCE_TYPE, type Agent, type AgentLabel } from "./contracts";
import { AGENT_KINDS } from "./kinds";
import { addMainChats } from "./main-chats";

/** The agent that Cloud gives to every person. */
export const DEFAULT_AGENT_NAME = "Gustav";

/** Agents of people, each with its account and its main chat. */
const insertPersonalAgents = async (
  tx: SQL,
  agents: readonly { userId: string; name: string; isDefault: boolean }[],
  createShortId?: () => string,
): Promise<Agent[]> => {
  if (agents.length === 0) return [];
  const created = await withNewShortIds(
    tx,
    async (db, newShortId) => {
      const rows = JSON.stringify(agents.map((agent) => ({ ...agent, shortId: newShortId() })));
      const wanted = sql`jsonb_to_recordset(${rows}::text::jsonb) AS wanted("userId" uuid, "shortId" text, name text, "isDefault" boolean)`;
      await db`INSERT INTO auth.service_accounts
          (name, owned_by_user_id, account_access, managed_by_app, managed_for_type, managed_for_id)
        SELECT name, "userId", ${AGENT_KINDS.personal.accountAccess}, 'core', ${AGENT_RESOURCE_TYPE}, "shortId" FROM ${wanted}`;
      return db<Agent[]>`INSERT INTO ai.agents AS agent (short_id, owner_user_id, is_default, account_id, name)
        SELECT wanted."shortId", wanted."userId", wanted."isDefault", account.id, wanted.name FROM ${wanted}
        JOIN auth.service_accounts account ON account.managed_for_type = ${AGENT_RESOURCE_TYPE} AND account.managed_for_id = wanted."shortId"
        RETURNING ${agentSql()}`;
    },
    createShortId,
  );
  await addMainChats(
    tx,
    created.map(({ id }) => id),
  );
  return created;
};

/**
 * Runs `change` while nobody else changes the agents of this person or removes the person: every function here starts with
 * this lock. What only refers to the person does not wait for it.
 */
const withPersonLocked = async <T>(userId: string, db: SQL | undefined, change: (tx: SQL) => Promise<Result<T>>): Promise<Result<T>> => {
  requireCoreForPerson();
  return withTransaction(db, async (tx) => {
    const [person] = await tx`SELECT 1 FROM auth.users WHERE id = ${userId}::uuid FOR NO KEY UPDATE`;
    return person ? change(tx) : fail(err.notFound("Person"));
  });
};

/** The default agent of a person, or `null` while they have none. Reading creates none. */
export const defaultAgentOf = async (userId: string, db: SQL = sql): Promise<Agent | null> => {
  const [agent] = await db<
    Agent[]
  >`SELECT ${agentSql()} FROM ai.agents agent WHERE agent.owner_user_id = ${userId}::uuid AND agent.is_default`;
  return agent ? { ...agent } : null;
};

export const agentLabel = (agent: Agent): AgentLabel => ({ id: agent.shortId, name: agent.name });

const lockedAgent = async (tx: SQL, { userId, shortId }: { userId: string; shortId: string }) => {
  const [agent] = await tx<{ id: string; is_default: boolean }[]>`SELECT id, is_default FROM ai.agents
    WHERE owner_user_id = ${userId}::uuid AND short_id = ${shortId} FOR UPDATE`;
  return agent;
};

/** Whether the person has a default agent, with one read of an index. Every process may ask, also one that may create none. */
export const hasDefaultAgent = async (params: { userId: string }, db: SQL = sql): Promise<boolean> =>
  (await db`SELECT 1 FROM ai.agents WHERE owner_user_id = ${params.userId}::uuid AND is_default`).length > 0;

/** A further agent of a person, with an account of its own. The first one of a person is the default. */
export const createPersonalAgent = async (
  params: { userId: string; name: string },
  options: { db?: SQL; createShortId?: () => string } = {},
): Promise<Result<Agent>> => {
  const name = agentName(params.name);
  if (!name.ok) return name;
  return withPersonLocked(params.userId, options.db, async (tx) => {
    const isDefault = !(await hasDefaultAgent(params, tx));
    const [agent] = await insertPersonalAgents(tx, [{ userId: params.userId, name: name.data, isDefault }], options.createShortId);
    return agent ? ok({ ...agent }) : fail(err.internal("Failed to create the agent"));
  });
};

/**
 * The default agent of a person. Somebody who has no agent yet gets Gustav, also when several calls ask at the same moment:
 * then all of them get the same one.
 */
export const ensureDefaultAgent = async (params: { userId: string }, options: { db?: SQL } = {}): Promise<Result<Agent>> => {
  requireCoreForPerson();
  const existing = await defaultAgentOf(params.userId, options.db ?? sql);
  if (existing) return ok(existing);
  return withPersonLocked(params.userId, options.db, async (tx) => {
    const meanwhile = await defaultAgentOf(params.userId, tx);
    if (meanwhile) return ok(meanwhile);
    return createPersonalAgent({ userId: params.userId, name: DEFAULT_AGENT_NAME }, { db: tx });
  });
};

/** Of two choices at the same moment the later one counts. */
export const makeDefaultAgent = (params: { userId: string; shortId: string }, options: { db?: SQL } = {}): Promise<Result<void>> =>
  withPersonLocked(params.userId, options.db, async (tx) => {
    const agent = await lockedAgent(tx, params);
    if (!agent) return fail(err.notFound("Agent"));
    if (agent.is_default) return ok();
    // Two statements, because the unique index is checked row by row.
    await tx`UPDATE ai.agents SET is_default = false, updated_at = now() WHERE owner_user_id = ${params.userId}::uuid AND is_default`;
    await tx`UPDATE ai.agents SET is_default = true, updated_at = now() WHERE id = ${agent.id}::uuid`;
    return ok();
  });

/**
 * Deletes an agent of a person with everything that belongs to the agent alone, such as its chats. Its account stays,
 * disabled, so what the agent did for the person stays with the person.
 */
export const deletePersonalAgent = async (params: { userId: string; shortId: string }): Promise<Result<void>> => {
  const remove = async (tx: SQL): Promise<Result<void>> => {
    // Whoever writes a message has its chat and then needs the agent. So this takes the chats before the agent.
    await tx`SELECT auth.lock_chats_before_end(NULL, agent.id) FROM ai.agents agent
      WHERE agent.owner_user_id = ${params.userId}::uuid AND agent.short_id = ${params.shortId} AND NOT agent.is_default`;
    const agent = await lockedAgent(tx, params);
    if (!agent) return fail(err.notFound("Agent"));
    if (agent.is_default) return fail(err.conflict("This is the default agent. Make another agent the default first."));
    await tx`SELECT ai.delete_chats_of_ending_agent(${agent.id}::uuid)`;
    await tx`DELETE FROM ai.agents WHERE id = ${agent.id}::uuid`;
    return ok();
  };
  const deleted = await busyOnLockConflict(() => withPersonLocked(params.userId, undefined, remove));
  if (deleted.ok) wakeIdentityAccessChanged();
  return deleted;
};

/**
 * For the conversion of an installation that is older than the agents: gives Gustav to each of these people who has no
 * agent. Returns how many got one. A person who is being removed at this moment, or is gone already, gets none.
 */
export const giveDefaultAgents = async (tx: SQL, userIds: readonly string[]): Promise<number> => {
  requireCoreForPerson();
  const ids = JSON.stringify(userIds);
  const among = (column: SQLQuery) => sql`${column} IN (SELECT value::uuid FROM jsonb_array_elements_text(${ids}::text::jsonb))`;
  // First the lock, then the question: another Core may be giving one of them an agent at this moment.
  await tx`SELECT 1 FROM auth.users WHERE ${among(sql`id`)} ORDER BY id FOR NO KEY UPDATE`;
  const people = await tx<{ userId: string }[]>`SELECT person.id AS "userId" FROM auth.users person WHERE ${among(sql`person.id`)}
    AND NOT EXISTS (SELECT 1 FROM ai.agents agent WHERE agent.owner_user_id = person.id)`;
  const agents = people.map(({ userId }) => ({ userId, name: DEFAULT_AGENT_NAME, isDefault: true }));
  return (await insertPersonalAgents(tx, agents)).length;
};
