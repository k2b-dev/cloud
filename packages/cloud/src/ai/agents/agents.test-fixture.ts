import type { Principal } from "../../contracts/shared";
import { sql } from "../../runtime/clients";
import { createAccess } from "../../server/services/access";
import { toPgUuidArray } from "../../services/postgres";
import { createAiShortId } from "../short-id";
import { AGENT_RESOURCE_TYPE, type Agent, type AgentAccessLevel, type AgentPlaceLevel, type AgentRuleLevel } from "./contracts";
import { AGENT_KINDS, type AgentKind } from "./kinds";
import { addMainChats } from "./main-chats";
import { ensureDefaultAgent } from "./personal-agents";

type Prepared = {
  name?: string;
  rules?: Record<string, AgentRuleLevel>;
};
type Shared = Prepared & {
  /** Who gets "Use" (`read`) or "Manage" (`admin`). */
  grants?: { principal: Principal; level: AgentAccessLevel }[];
  places?: { type: string; id: string; title: string; level: AgentPlaceLevel }[];
};

/** The default agent of a person, which Cloud creates when it is missing. A chat without another agent belongs to it. */
export const defaultAgentId = async (userId: string, db: typeof sql = sql): Promise<string> => {
  const agent = await ensureDefaultAgent({ userId }, { db });
  if (!agent.ok) throw new Error(agent.error.message);
  return agent.data.id;
};

/** Whose memories a chat of the default agent of this person uses. */
export const memoryOwnerOf = async (userId: string, db?: typeof sql) => ({ agentId: await defaultAgentId(userId, db), userId });

/**
 * Moves a chat to another agent. Cloud never does that: a chat keeps its agent. Here it is the shortest way in which somebody
 * loses or gets exactly one chat, such as while their message waits.
 */
export const moveChat = (chatId: string, to: { agentId: string; privateTo?: string }): Promise<void> =>
  sql.begin(async (tx) => {
    // Past the trigger that refuses it.
    await tx`SET LOCAL session_replication_role = replica`.simple();
    await tx`UPDATE ai.conversations SET agent_id = ${to.agentId}::uuid, private_to = ${to.privateTo ?? null}::uuid,
      is_main = ${to.privateTo !== undefined} WHERE id = ${chatId}::uuid`;
  });

/** Takes this one chat from everybody and gives it to the default agent of `userId`. */
export const giveChatTo = async (chatId: string, userId: string): Promise<void> =>
  moveChat(chatId, { agentId: await defaultAgentId(userId) });

/** An account with all rights of its person acts only under a mandate that is active now. This writes one and returns its id. */
export const addMandate = async (accountId: string, personId: string): Promise<string> => {
  const [mandate] = await sql<{ id: string }[]>`
    INSERT INTO auth.mandates (subject_kind, subject_service_account_id, owner_app_id, workload_type, workload_id, policy, created_by_user_id)
    VALUES ('service_account', ${accountId}::uuid, 'core', 'example', ${crypto.randomUUID()}, '{"version": 1}'::jsonb, ${personId}::uuid)
    RETURNING id`;
  if (!mandate) throw new Error("The prepared mandate is missing");
  return mandate.id;
};

/**
 * Agents with real accounts and people for integration tests, written with plain SQL. Needs a migrated database.
 *
 * ```ts
 * const agents = prepareAgents();
 * afterAll(() => agents.cleanUp());
 *
 * const anna = await agents.addPerson("Anna Example");
 * const gustav = await agents.addPersonal(anna, { rules: { "mail.send": "ask" } });
 * const invoices = await agents.addTeam({ grants: [{ principal: { type: "user", userId: anna }, level: "admin" }] });
 * const support = await agents.addPrivateChats();
 * ```
 *
 * A test of an application imports it from `scripts/fixtures/agents`.
 *
 * The first agent of a person is the default one, and every agent without private chats has its main chat, as everywhere in Cloud.
 *
 * `cleanUp()` removes the people and agents from here, with every grant, rule, place and account that they have by then.
 */
export const prepareAgents = () => {
  const people: string[] = [];
  const agents: string[] = [];

  /** Returns the id of the person. */
  const addPerson = async (displayName = "Example Person"): Promise<string> => {
    const [person] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name)
      VALUES (${`agent-person-${crypto.randomUUID()}`}, 'local', 'user', ${displayName}) RETURNING id`;
    if (!person) throw new Error("The prepared person is missing");
    people.push(person.id);
    return person.id;
  };

  const add = async (kind: AgentKind, ownerUserId: string | null, input: Shared): Promise<Agent> => {
    const shortId = createAiShortId();
    const { name = "Example agent", rules = {}, grants = [], places = [] } = input;
    const { privateChats, accountAccess } = AGENT_KINDS[kind];
    const agent = await sql.begin(async (tx) => {
      const [account] = ownerUserId
        ? await tx<{ id: string }[]>`INSERT INTO auth.service_accounts
            (name, owned_by_user_id, account_access, managed_by_app, managed_for_type, managed_for_id)
            VALUES (${name}, ${ownerUserId}::uuid, ${accountAccess}, 'core', ${AGENT_RESOURCE_TYPE}, ${shortId}) RETURNING id`
        : await tx<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id,
              owned_by_type, owned_by_id, account_access, managed_by_app, managed_for_type, managed_for_id)
            VALUES (${name}, 'resource_bound', 'core', 'agent', ${shortId}, ${AGENT_RESOURCE_TYPE}, ${shortId}, ${accountAccess},
              'core', ${AGENT_RESOURCE_TYPE}, ${shortId}) RETURNING id`;
      const [row] = await tx<Agent[]>`INSERT INTO ai.agents (short_id, owner_user_id, private_chats, is_default, account_id, name)
        VALUES (${shortId}, ${ownerUserId}::uuid, ${privateChats},
          ${ownerUserId}::uuid IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ai.agents WHERE owner_user_id = ${ownerUserId}::uuid), ${account?.id ?? null}::uuid, ${name})
        RETURNING id, short_id AS "shortId", owner_user_id AS "ownerUserId", private_chats AS "privateChats", is_default AS "isDefault",
          account_id AS "accountId", name, avatar, summary, instructions, model, revision, created_at AS "createdAt",
          updated_at AS "updatedAt"`;
      if (!row) throw new Error("The prepared agent is missing");
      await addMainChats(tx, [row.id]);
      for (const { principal, level } of grants) {
        const access = await createAccess({ principal, permission: level }, tx);
        if (!access.ok) throw new Error(access.error.message);
        await tx`INSERT INTO ai.agent_access (agent_id, access_id, short_id) VALUES (${row.id}::uuid, ${access.data.id}::uuid, ${createAiShortId()})`;
      }
      for (const [capability, level] of Object.entries(rules))
        await tx`INSERT INTO ai.agent_rules (agent_id, capability, level, set_by) VALUES (${row.id}::uuid, ${capability}, ${level}, ${ownerUserId}::uuid)`;
      for (const place of places)
        await tx`INSERT INTO ai.agent_places (agent_id, type, id, title, level)
          VALUES (${row.id}::uuid, ${place.type}, ${place.id}, ${place.title}, ${place.level})`;
      return { ...row };
    });
    agents.push(agent.id);
    return agent;
  };

  return {
    addPerson,
    addPersonal: (ownerUserId: string, input: Prepared = {}) => add("personal", ownerUserId, input),
    addTeam: (input: Shared = {}) => add("team", null, input),
    addPrivateChats: (input: Shared = {}) => add("private_chats", null, input),
    cleanUp: async (): Promise<void> => {
      const [agentIds, personIds] = [toPgUuidArray(agents.splice(0)), toPgUuidArray(people.splice(0))];
      await sql.begin(async (tx) => {
        await tx`DELETE FROM auth.access WHERE id IN (SELECT access_id FROM ai.agent_access WHERE agent_id = ANY(${agentIds}::uuid[]))`;
        // The people first: the last agent of a person goes only with the person, and so does an account that stayed.
        await tx`DELETE FROM auth.users WHERE id = ANY(${personIds}::uuid[])`;
        await tx`DELETE FROM ai.agents WHERE id = ANY(${agentIds}::uuid[])`;
      });
    },
  };
};
