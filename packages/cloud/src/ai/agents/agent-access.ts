import type { SQLQuery } from "bun";
import { sql } from "../../runtime/clients";
import type { RequestAuthority } from "../../server/middleware/auth";
import type { AccessDb, AccessSubject } from "../../server/services/access";
import { agentsWithGrant, askerCounts, askerOf, type ChatLevelReason, isOfKind } from "./chat-access";
import type { AgentAccessLevel } from "./contracts";
import { AGENT_KINDS } from "./kinds";

/**
 * What somebody may do with an agent itself. Each level includes the ones before it.
 *
 * - `none`: the agent does not exist for them.
 * - `use`: talk to it. What that means for one chat says `chatAccess()`.
 * - `manage`: also change its settings and its access, rename it and delete it. Only a person does this, themselves.
 */
export type AgentLevel = "none" | "use" | "manage";

/** `reason` is set exactly when only the way of acting holds the level down, in the words of `chatAccess()`. */
export type AgentAccess = { level: AgentLevel; reason: ChatLevelReason | null };

/** Somebody has this level at the row of `ai.agents agent`, as the grants and the owner say. How they act does not count yet. */
const heldSql = (subject: AccessSubject, level: AgentAccessLevel): SQLQuery => {
  const ways: SQLQuery[] = [];
  for (const facts of Object.values(AGENT_KINDS)) {
    if (facts.owned) {
      if (subject.type === "user" && level === "admin")
        ways.push(sql`(${isOfKind(facts)} AND agent.owner_user_id = ${subject.userId}::uuid)`);
    } else if (!facts.privateChats || subject.type === "user") ways.push(sql`agent.id = ANY(${agentsWithGrant(subject, facts, [level])})`);
  }
  return sql`(${ways.reduce((all, way) => sql`${all} OR ${way}`, sql`FALSE`)})`;
};

/**
 * What the caller of a request may do with one agent, or nobody with `null`. An agent that does not exist answers the same
 * `none` as one of somebody else. Pass the transaction that locked the agent as `db` to decide on what it sees.
 *
 * A person manages their own agents and those at which they have "Manage", also through a group. Whoever acts for them
 * without being them only uses the agent: a program, a key, a mandate, or their personal agent. So does a service account
 * in a group with "Manage". At an agent with private chats a service account has nothing, whatever its groups have.
 *
 * Like `chatAccess()`, it does not look at the limits of the sign-in (`hasCredentialScope`).
 */
export const agentAccess = async (
  authority: RequestAuthority | null,
  agentId: string,
  { db = sql }: { db?: AccessDb } = {},
): Promise<AgentAccess> => {
  const asker = askerOf(authority);
  if (!asker) return { level: "none", reason: null };
  const { subject, inPerson } = asker;
  const [agent] = await db<{ held: AgentAccessLevel | null }[]>`
    SELECT CASE WHEN ${heldSql(subject, "admin")} THEN 'admin' WHEN ${heldSql(subject, "read")} THEN 'read' END AS held
    FROM ai.agents agent WHERE agent.id = ${agentId}::uuid AND ${askerCounts(asker)}`;
  if (!agent?.held) return { level: "none", reason: null };
  if (agent.held === "read") return { level: "use", reason: null };
  return inPerson ? { level: "manage", reason: null } : { level: "use", reason: "only_in_person" };
};

/**
 * The same rule for a list: the condition lets through exactly the agents at which `agentAccess()` answers `manage`, without
 * a query per agent. The query reads them from `ai.agents agent`.
 */
export const managesAgentSql = (authority: RequestAuthority | null): SQLQuery => {
  const asker = askerOf(authority);
  return asker?.inPerson ? sql`(${askerCounts(asker)} AND ${heldSql(asker.subject, "admin")})` : sql`FALSE`;
};
