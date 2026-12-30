import { err, fail, ok, type Result } from "@k2b/stdlib";
import type { SQL } from "bun";
import { isPersonVisibleCapabilityAction, isPersonVisibleCapabilityQuery } from "../../_internal/capabilities";
import { getCapability } from "../../_internal/registry";
import { sql } from "../../runtime/clients";
import type { AgentRule, AgentRuleLevel } from "./contracts";
import { type AgentOperation, agentOperation } from "./rules";

/**
 * The settings of an agent in `ai.agent_rules`. An action or query without one follows its app, so nobody writes them in
 * advance. What a setting means for a call says `decideForAgent()`.
 *
 * **Nothing here checks who may manage the agent.** The action that changes an agent checks it first, and calls these
 * functions in its own transaction.
 */

/** Every setting of the agent, also for apps that do not run and for actions that no longer exist. */
export const readAgentRules = async (agentId: string, db: SQL = sql): Promise<AgentRule[]> => [
  ...(await db<AgentRule[]>`SELECT agent_id AS "agentId", capability, level, revision, set_by AS "setBy"
    FROM ai.agent_rules WHERE agent_id = ${agentId}::uuid ORDER BY capability`),
];

/** What the directory says about a full name such as `mail.send`. It has nothing that is kept from every general tool. */
const declaredOperation = async (capability: string): Promise<AgentOperation | null> => {
  const dot = capability.indexOf(".");
  const entry = dot > 0 ? await getCapability(capability.slice(0, dot)) : null;
  if (!entry) return null;
  const { manifest } = entry;
  return agentOperation(
    {
      ...manifest,
      actions: manifest.actions.filter(isPersonVisibleCapabilityAction),
      queries: manifest.queries.filter(isPersonVisibleCapabilityQuery),
    },
    capability.slice(dot + 1),
  );
};

/**
 * Makes or replaces the setting for one action or query. It stores who did it, and the meaning that the app declares at
 * this moment: `auto` ends when the app changes it.
 *
 * It refuses what could never apply: a name that no running app has, everything that only people do, and `auto` for an
 * action that always changes access. It does not check who may manage the agent, see above.
 */
export const setAgentRule = async (
  { agentId, capability, level, setBy }: { agentId: string; capability: string; level: AgentRuleLevel; setBy: string },
  db: SQL,
): Promise<Result<AgentRule>> => {
  const operation = await declaredOperation(capability);
  if (!operation) return fail(err.notFound(`Action or query ${capability}`));
  if (operation.kind === "action") {
    const { onlyPeople, policy } = operation;
    if (onlyPeople) return fail(err.badInput(`Only people do ${capability}, so an agent has no setting for it.`));
    if (level === "auto" && policy && "ask" in policy && policy.ask === "changes_access")
      return fail(err.badInput(`${capability} changes who has access, so an agent always asks first.`));
  }
  // The lock keeps the agent until the setting stands, so a deleted agent is an answer and does not break the transaction.
  const [rule] = await db<AgentRule[]>`
    INSERT INTO ai.agent_rules (agent_id, capability, level, revision, set_by)
    SELECT id, ${capability}, ${level}, ${operation.revision}, ${setBy}::uuid FROM ai.agents WHERE id = ${agentId}::uuid FOR KEY SHARE
    ON CONFLICT (agent_id, capability) DO UPDATE SET level = EXCLUDED.level, revision = EXCLUDED.revision, set_by = EXCLUDED.set_by
    RETURNING agent_id AS "agentId", capability, level, revision, set_by AS "setBy"`;
  return rule ? ok({ ...rule }) : fail(err.notFound("Agent"));
};

/** Takes a setting back, so that the suggestion of the app applies again. It also works for an app that no longer exists. */
export const clearAgentRule = async ({ agentId, capability }: Pick<AgentRule, "agentId" | "capability">, db: SQL): Promise<void> => {
  await db`DELETE FROM ai.agent_rules WHERE agent_id = ${agentId}::uuid AND capability = ${capability}`;
};
