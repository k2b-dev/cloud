import { err, ok, type Result } from "@k2b/stdlib";
import type { SQL } from "bun";
import { type AccountCategoryPolicy, accountCategory } from "../../contracts/account-categories";
import { sql } from "../../runtime/clients";
import type { RequestAuthority } from "../../server/middleware/auth";
import { lockAccessMutationAuthority, updateAccess } from "../../server/services/access";
import { readAccountCategoryPolicy } from "../../services/account-category-policy";
import { adminSql, reservedEmergencyIdentitySql } from "../../services/accounts/identity";
import { type AuditActor, audit } from "../../services/audit";
import { changeAgent, orRefuse, refuse } from "./agent-changes";
import { addAgentGrant } from "./agent-grants";
import { AGENT_RESOURCE_TYPE } from "./contracts";
import { AGENT_KINDS, type AgentKind, agentKindOf } from "./kinds";

/** All that an administrator sees of an agent that nobody manages. */
export type UnmanagedAgent = { id: string; name: string; kind: AgentKind };
type AgentRow = { id: string; short_id: string; name: string; owner_user_id: string | null; private_chats: boolean };

const shown = (row: AgentRow): UnmanagedAgent => ({
  id: row.short_id,
  name: row.name,
  kind: agentKindOf({ ownerUserId: row.owner_user_id, privateChats: row.private_chats }),
});

/** Whether the row `person` of `auth.users` can sign in now. The emergency account is not a person. */
const canSignInSql = (policy: AccountCategoryPolicy) => {
  const admitted = (["local", "ipa"] as const).flatMap((provider) =>
    (["user", "guest"] as const)
      .filter((profile) => policy[accountCategory({ provider, profile })].enabled)
      .map((profile) => sql`(person.provider = ${provider} AND person.profile = ${profile})`),
  );
  return sql`(person.status = 'active' AND (person.account_expires IS NULL OR person.account_expires > statement_timestamp())
    AND NOT ${reservedEmergencyIdentitySql("person")} AND (${admitted.reduce((all, one) => sql`${all} OR ${one}`, sql`FALSE`)}))`;
};

/** The shared agents at which no person who can sign in has "Manage", neither directly nor through a group in a group. */
const unmanaged = async (db: SQL, agentId: string | null): Promise<AgentRow[]> => {
  const canSignIn = canSignInSql(await readAccountCategoryPolicy(db));
  const shareable = Object.values(AGENT_KINDS)
    .filter((facts) => facts.shareable)
    .map((facts) => sql`((agent.owner_user_id IS NOT NULL) = ${facts.owned} AND agent.private_chats = ${facts.privateChats})`)
    .reduce((all, one) => sql`${all} OR ${one}`, sql`FALSE`);
  return db<AgentRow[]>`
    WITH RECURSIVE entries AS (
      SELECT link.agent_id, held.user_id, held.group_id FROM ai.agent_access link JOIN auth.access held ON held.id = link.access_id
      WHERE held.permission = 'admin' AND (${agentId}::uuid IS NULL OR link.agent_id = ${agentId}::uuid)
    ), managing(agent_id, group_id, provider) AS (
      SELECT entries.agent_id, g.id, g.provider FROM entries JOIN auth.groups g ON g.id = entries.group_id
      UNION
      SELECT managing.agent_id, child.id, child.provider FROM managing
      JOIN auth.group_groups_v2 nested ON nested.parent_group_id = managing.group_id
      JOIN auth.groups child ON child.id = nested.child_group_id AND child.provider = managing.provider
    )
    SELECT agent.id, agent.short_id, agent.name, agent.owner_user_id, agent.private_chats FROM ai.agents agent
    WHERE (${agentId}::uuid IS NULL OR agent.id = ${agentId}::uuid) AND (${shareable})
      AND NOT EXISTS (SELECT 1 FROM entries JOIN auth.users person ON person.id = entries.user_id
        WHERE entries.agent_id = agent.id AND ${canSignIn})
      AND NOT EXISTS (SELECT 1 FROM managing JOIN auth.user_groups_v2 member ON member.group_id = managing.group_id
        JOIN auth.users person ON person.id = member.user_id WHERE managing.agent_id = agent.id AND ${canSignIn})
    ORDER BY lower(agent.name), agent.short_id`;
};

/** For an administrator, who the caller has checked: the agents that nobody can reach any more, and nothing of their content. */
export const listUnmanagedAgents = async (): Promise<UnmanagedAgent[]> => (await unmanaged(sql, null)).map(shown);

/**
 * The way back to an agent that nobody manages any more: a current administrator gives one person "Manage". It is the one
 * change at an agent that does not need "Manage", and that a program such as `cld` can make for a person. So it works only
 * while nobody manages the agent, and each use stands in the audit log or did not happen.
 */
export const addAgentManager = (
  params: { shortId: string; userId: string },
  admin: { authority: RequestAuthority; actor: AuditActor; requestId?: string | null },
): Promise<Result<UnmanagedAgent>> =>
  changeAgent(async (tx) => {
    const { accessSubject: subject } = admin.authority;
    const notAllowed = err.forbidden("Only an administrator can do this");
    if (subject.type !== "user") return refuse(notAllowed);
    // The agent first, as in `lockManagedAgent()`.
    const [found] = await tx<{ id: string; owned: boolean }[]>`SELECT id, owner_user_id IS NOT NULL AS owned FROM ai.agents
      WHERE short_id = ${params.shortId} FOR NO KEY UPDATE`;
    // Keeps the role of the administrator and the state of the recipient as they are until the commit.
    if (!(await lockAccessMutationAuthority({ subject, principal: { type: "user", userId: params.userId }, holdsRows: true }, tx)))
      return refuse(notAllowed);
    const [current] = await tx`SELECT 1 FROM auth.users person WHERE person.id = ${subject.userId}::uuid AND ${adminSql("person")}
      AND person.status = 'active'`;
    if (!current) return refuse(notAllowed);

    // An agent of a person has its owner, and nobody learns here that it exists.
    if (!found || found.owned) return refuse(err.notFound("Agent"));
    const [agent] = await unmanaged(tx, found.id);
    if (!agent) return refuse(err.conflict("This agent has managers. Ask one of them to add somebody"));

    const canSignIn = canSignInSql(await readAccountCategoryPolicy(tx));
    const [person] = await tx<{ uid: string; admitted: boolean }[]>`SELECT person.uid, ${canSignIn} AS admitted
      FROM auth.users person WHERE person.id = ${params.userId}::uuid`;
    if (!person) return refuse(err.notFound("Person"));
    if (!person.admitted) return refuse(err.badInput("This person cannot sign in, so they could not manage the agent"));

    const [entry] = await tx<{ id: string }[]>`SELECT held.id FROM ai.agent_access link JOIN auth.access held ON held.id = link.access_id
      WHERE link.agent_id = ${agent.id}::uuid AND held.user_id = ${params.userId}::uuid`;
    if (entry) orRefuse(await updateAccess({ id: entry.id, permission: "admin" }, tx));
    else orRefuse(await addAgentGrant(tx, agent.id, { principal: { type: "user", userId: params.userId }, permission: "admin" }, null));

    await audit.record(
      {
        action: "agent.manager.add",
        outcome: "allowed",
        actor: admin.actor,
        target: { type: AGENT_RESOURCE_TYPE, id: agent.short_id, label: agent.name },
        requestId: admin.requestId,
        metadata: { recipientUserId: params.userId, recipientUid: person.uid, level: "admin" },
      },
      tx,
    );
    return ok(shown(agent));
  });
