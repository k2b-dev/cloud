import type { AvatarConfig } from "../../contracts/avatar";
import type { CapabilityOrigin } from "../../contracts/capability-calls";
import { sql } from "../../runtime/clients";
import { requestCaller } from "../../server/caller";
import { SIGN_IN_OF_A_PERSON } from "../../server/in-person";
import type { RequestAuthority } from "../../server/middleware/auth";
import { type AgentLevel, agentAccess } from "./agent-access";
import { type AgentKind, agentKindOf } from "./kinds";

/** What another app shows of an agent. It names neither its settings nor its places, its people or its account. */
export type AgentProfile = {
  /** The public id. */
  id: string;
  name: string;
  /** What the agent is for, in one or two sentences. */
  summary: string;
  kind: AgentKind;
  avatar: AvatarConfig | null;
  /** What the person or the program behind the call may do with the agent, in the words of `agentAccess()`. */
  level: Exclude<AgentLevel, "none">;
};

/**
 * Core passes the call of an app on to the reader, so for the reader nobody acts in person. The person still sits there when
 * the call rests on their own session, and no agent and no mandate made it. This only says what an app shows them: whoever
 * changes something asks `agentAccess()` with the request of this change.
 */
const passedOnForPerson = ({ authority, origin }: { authority: RequestAuthority; origin: CapabilityOrigin }): boolean => {
  const { account, credential, relayedBy, mandate } = requestCaller(authority);
  return (
    account.kind === "person" &&
    credential !== null &&
    SIGN_IN_OF_A_PERSON[credential.kind] &&
    relayedBy === "core" &&
    mandate === null &&
    origin !== "assistant"
  );
};

/** The agent for a caller who may at least use it. Null for everybody else, as for an agent that does not exist. */
export const readAgentProfile = async (
  shortId: string,
  call: { authority: RequestAuthority; origin: CapabilityOrigin },
): Promise<AgentProfile | null> => {
  const [agent] = await sql<(Omit<AgentProfile, "kind" | "level"> & { key: string; ownerUserId: string | null; privateChats: boolean })[]>`
    SELECT id AS key, short_id AS id, name, summary, avatar, owner_user_id AS "ownerUserId", private_chats AS "privateChats"
    FROM ai.agents WHERE short_id = ${shortId}`;
  if (!agent) return null;
  const { level, reason } = await agentAccess(call.authority, agent.key);
  if (level === "none") return null;
  return {
    id: agent.id,
    name: agent.name,
    summary: agent.summary,
    kind: agentKindOf(agent),
    avatar: agent.avatar,
    level: reason === "only_in_person" && passedOnForPerson(call) ? "manage" : level,
  };
};
