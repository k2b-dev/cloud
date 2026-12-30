import { err, fail, ok, type Result } from "@k2b/stdlib";
import type { SQL, SQLQuery } from "bun";
import { withTransaction } from "../../_internal/sql-transaction";
import { wakeIdentityAccessChanged } from "../../events/app-access";
import { sql } from "../../runtime/clients";
import { isUniqueViolation } from "../../services/postgres";
import { requireCoreForPerson } from "../../services/service-accounts";
import { createAiShortId } from "../short-id";
import { AGENT_RESOURCE_TYPE, type Agent } from "./contracts";
import { AGENT_KINDS } from "./kinds";

/** The agent that Cloud gives to every person. */
export const DEFAULT_AGENT_NAME = "Gustav";

const MAX_NAME_LENGTH = 120;
const SHORT_ID_ATTEMPTS = 5;
/** Each of them keeps an id of an agent from being given twice. The last two also know the agents that are gone. */
const SHORT_ID_CONSTRAINTS = ["ai_agents_short_id_key", "uniq_service_accounts_managed", "uniq_service_accounts_agent"];

const agentSql =
  () => sql`agent.id, agent.short_id AS "shortId", agent.owner_user_id AS "ownerUserId", agent.private_chats AS "privateChats",
  agent.is_default AS "isDefault", agent.account_id AS "accountId", agent.name, agent.avatar, agent.summary, agent.instructions, agent.model,
  agent.revision, agent.created_at AS "createdAt", agent.updated_at AS "updatedAt"`;

/** Agents of people, each with its account. An id that was given before is drawn again, and nothing else of `tx` is lost. */
const insertPersonalAgents = async (
  tx: SQL,
  agents: readonly { userId: string; name: string; isDefault: boolean }[],
  createShortId: () => string,
): Promise<Agent[]> => {
  if (agents.length === 0) return [];
  for (let attempt = 1; ; attempt++) {
    const rows = JSON.stringify(agents.map((agent) => ({ ...agent, shortId: createShortId() })));
    try {
      return await withTransaction(tx, async (db) => {
        const wanted = sql`jsonb_to_recordset(${rows}::text::jsonb) AS wanted("userId" uuid, "shortId" text, name text, "isDefault" boolean)`;
        await db`INSERT INTO auth.service_accounts
            (name, owned_by_user_id, account_access, managed_by_app, managed_for_type, managed_for_id)
          SELECT name, "userId", ${AGENT_KINDS.personal.accountAccess}, 'core', ${AGENT_RESOURCE_TYPE}, "shortId" FROM ${wanted}`;
        return db<Agent[]>`INSERT INTO ai.agents AS agent (short_id, owner_user_id, is_default, account_id, name)
          SELECT wanted."shortId", wanted."userId", wanted."isDefault", account.id, wanted.name FROM ${wanted}
          JOIN auth.service_accounts account ON account.managed_for_type = ${AGENT_RESOURCE_TYPE} AND account.managed_for_id = wanted."shortId"
          RETURNING ${agentSql()}`;
      });
    } catch (error) {
      if (attempt >= SHORT_ID_ATTEMPTS || !SHORT_ID_CONSTRAINTS.some((constraint) => isUniqueViolation(error, constraint))) throw error;
    }
  }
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

const defaultAgentOf = async (userId: string, db: SQL): Promise<Agent | null> => {
  const [agent] = await db<
    Agent[]
  >`SELECT ${agentSql()} FROM ai.agents agent WHERE agent.owner_user_id = ${userId}::uuid AND agent.is_default`;
  return agent ? { ...agent } : null;
};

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
  const name = params.name.trim();
  if (!name) return fail(err.badInput("The name of the agent is required"));
  if (name.length > MAX_NAME_LENGTH) return fail(err.badInput(`The name of the agent must be ${MAX_NAME_LENGTH} characters or fewer`));
  return withPersonLocked(params.userId, options.db, async (tx) => {
    const isDefault = !(await hasDefaultAgent(params, tx));
    const [agent] = await insertPersonalAgents(tx, [{ userId: params.userId, name, isDefault }], options.createShortId ?? createAiShortId);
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
  const deleted = await withPersonLocked<void>(params.userId, undefined, async (tx) => {
    const agent = await lockedAgent(tx, params);
    if (!agent) return fail(err.notFound("Agent"));
    if (agent.is_default) return fail(err.conflict("This is the default agent. Make another agent the default first."));
    await tx`DELETE FROM ai.agents WHERE id = ${agent.id}::uuid`;
    return ok();
  });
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
  return (await insertPersonalAgents(tx, agents, createAiShortId)).length;
};
