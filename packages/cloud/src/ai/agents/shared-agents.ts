import { err, fail, ok, type Result } from "@k2b/stdlib";
import { wakeIdentityAccessChanged } from "../../events/app-access";
import { resourceEnded } from "../../services/resource-end";
import { type AgentCaller, changeAgent, findManagedAgent, lockManagedAgent, orRefuse, refuse } from "./agent-changes";
import { addAgentGrant } from "./agent-grants";
import { agentName, agentSql, withNewShortIds } from "./agent-rows";
import { AGENT_RESOURCE_TYPE, type Agent } from "./contracts";
import { AGENT_KINDS, type AgentKind, agentKindOf } from "./kinds";
import { addMainChats } from "./main-chats";

/** The kinds that belong to nobody. */
export type SharedAgentKind = { [Kind in AgentKind]: (typeof AGENT_KINDS)[Kind]["owned"] extends true ? never : Kind }[AgentKind];

/**
 * Creates an agent that belongs to nobody, its account, its main chat and the entry that lets `userId` manage it, or nothing
 * of it. The account belongs to the agent, has no key and reaches nothing. The agent goes on when this person leaves.
 *
 * It does not check who may create an agent.
 */
export const createSharedAgent = async (
  params: { userId: string; kind: SharedAgentKind; name: string },
  options: { createShortId?: () => string } = {},
): Promise<Result<Agent>> =>
  changeAgent(async (tx) => {
    const name = orRefuse(agentName(params.name));
    const { accountAccess, privateChats } = AGENT_KINDS[params.kind];
    const [person] = await tx`SELECT 1 FROM auth.users WHERE id = ${params.userId}::uuid FOR KEY SHARE`;
    if (!person) return refuse(err.notFound("Person"));
    const agent = await withNewShortIds(
      tx,
      async (db, createShortId) => {
        const shortId = createShortId();
        const [account] = await db<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id,
            owned_by_type, owned_by_id, account_access, managed_by_app, managed_for_type, managed_for_id, created_by)
          VALUES (${name}, 'resource_bound', 'core', 'agent', ${shortId}, ${AGENT_RESOURCE_TYPE}, ${shortId}, ${accountAccess},
            'core', ${AGENT_RESOURCE_TYPE}, ${shortId}, ${params.userId}::uuid) RETURNING id`;
        const [created] = await db<Agent[]>`INSERT INTO ai.agents AS agent (short_id, private_chats, account_id, name)
          VALUES (${shortId}, ${privateChats}, ${account?.id ?? null}::uuid, ${name}) RETURNING ${agentSql()}`;
        return created;
      },
      options.createShortId,
    );
    if (!agent) return fail(err.internal("Failed to create the agent"));
    await addMainChats(tx, [agent.id]);
    orRefuse(await addAgentGrant(tx, agent.id, { principal: { type: "user", userId: params.userId }, permission: "admin" }, null));
    return ok({ ...agent });
  });

/**
 * Gives an agent another name, and its account with it. For the agents of people too: only they themselves can do it. Of two
 * people at the same moment the second one hears it, because `revision` is the one that they saw.
 */
export const renameAgent = (params: { shortId: string; name: string; revision: number }, caller: AgentCaller): Promise<Result<Agent>> =>
  changeAgent(async (tx) => {
    const name = orRefuse(agentName(params.name));
    const agent = await lockManagedAgent(tx, caller, params.shortId);
    if (agent.revision !== params.revision)
      return refuse(err.conflict("Somebody else changed this agent. Load it again and repeat your change"));
    const [renamed] = await tx<Agent[]>`UPDATE ai.agents AS agent SET name = ${name}, revision = agent.revision + 1, updated_at = now()
      WHERE agent.id = ${agent.id}::uuid RETURNING ${agentSql()}`;
    await tx`UPDATE auth.service_accounts SET name = ${name} WHERE id = ${agent.accountId}::uuid`;
    return renamed ? ok({ ...renamed }) : fail(err.internal("Failed to rename the agent"));
  }, caller.locale);

/**
 * Deletes a shared agent with its chats, its jobs, its account and everything that this account had in any app. Its id counts
 * as ended for good. What the account wrote in the apps stays, and their histories keep its name.
 *
 * It takes the chats before the groups of Cloud, as the removal of a person does. So an agent with many chats does not stop
 * changes of access elsewhere either.
 */
export const deleteSharedAgent = async (params: { shortId: string }, caller: AgentCaller): Promise<Result<void>> => {
  const deleted = await changeAgent<void>(async (tx) => {
    // Whoever does not manage the agent must not hold up its messages, not even for a moment.
    const agent = await findManagedAgent(tx, caller, params.shortId);
    if (AGENT_KINDS[agentKindOf(agent)].owned) return refuse(err.badInput("This agent belongs to a person. It ends another way"));
    // Whoever writes a message has its chat and then needs the agent. So this takes the chats before the agent.
    await tx`SELECT auth.lock_chats_before_end(NULL, ${agent.id}::uuid)`;
    await tx`SELECT ai.delete_chats_of_ending_agent(${agent.id}::uuid)`;
    // Now under the locks that keep the answer true. A refusal brings the chats back.
    await lockManagedAgent(tx, caller, params.shortId, { deletesAccount: true });
    await tx`DELETE FROM auth.access WHERE id IN (SELECT access_id FROM ai.agent_access WHERE agent_id = ${agent.id}::uuid)`;
    // The agent holds its account, so it goes first. The database deletes the account with it.
    await tx`DELETE FROM ai.agents WHERE id = ${agent.id}::uuid`;
    await resourceEnded(tx, { type: AGENT_RESOURCE_TYPE, id: agent.shortId });
    return ok();
  }, caller.locale);
  if (deleted.ok) wakeIdentityAccessChanged();
  return deleted;
};
