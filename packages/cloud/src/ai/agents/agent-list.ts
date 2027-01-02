import type { SQLQuery } from "bun";
import { type RobotAvatar, RobotAvatarSchema, robotAvatarFromSeed } from "../../contracts/avatar";
import type { AiOpenQuestions } from "../../contracts/open-questions";
import { sql } from "../../runtime/clients";
import type { RequestAuthority } from "../../server/middleware/auth";
import type { AccessDb } from "../../server/services/access";
import { usableAgentsSql } from "./agent-access";
import { chatAccessSql } from "./chat-access";
import type { Agent } from "./contracts";
import { AGENT_KINDS, type AgentKind, agentKindOf } from "./kinds";

/** An agent as the sidebar shows it. */
export type ListedAgent = {
  /** The public id. */
  id: string;
  name: string;
  /** `null`: the default agent without a picture of its own, which has the sign of the Assistant. */
  picture: RobotAvatar | null;
  kind: AgentKind;
  /** What its kind has, from `AGENT_KINDS`: a browser asks these and not for a kind by its name. */
  owned: boolean;
  privateChats: boolean;
  threads: boolean;
  isDefault: boolean;
  /** A job of it runs right now in a chat that the person who asks may read. */
  working: boolean;
};

type Row = Pick<Agent, "shortId" | "name" | "avatar" | "ownerUserId" | "privateChats" | "isDefault" | "accountId"> & { working: boolean };

/** Without a picture of its own, an agent has the robot of its account, so it looks the same everywhere in Cloud. */
const pictureOf = ({ avatar, isDefault, accountId }: Row): RobotAvatar | null => {
  const own = RobotAvatarSchema.safeParse(avatar);
  if (own.success) return own.data;
  return isDefault ? null : robotAvatarFromSeed(accountId);
};

/** The one query of `listAgents()`, a row for each agent that the caller may use. */
export const listedAgentsSql = (authority: RequestAuthority | null): SQLQuery => sql`
  SELECT agent.short_id AS "shortId", agent.name, agent.avatar, agent.owner_user_id AS "ownerUserId",
    agent.private_chats AS "privateChats", agent.is_default AS "isDefault", agent.account_id AS "accountId",
    EXISTS (SELECT 1 FROM ai.agent_jobs job JOIN ai.conversations chat ON chat.id = job.conversation_id
      WHERE job.agent_id = agent.id AND job.state = 'running'
        AND ${chatAccessSql(authority, { atLeast: "read", alias: "chat" }).condition}) AS working
  FROM ai.agents agent WHERE ${usableAgentsSql(authority)}`;

/**
 * The agents that the caller of a request may use: first their own, the default one on top, then the shared ones, each part
 * by name in the order of `locale`. One query, however many there are. Somebody without an agent gets an empty list, and
 * nothing is created.
 *
 * `working` says nothing about a private chat of somebody else: it asks the rule for chats.
 */
export const listAgents = async (
  authority: RequestAuthority | null,
  { locale, db = sql }: { locale: string; db?: AccessDb },
): Promise<ListedAgent[]> => {
  const rows = await db<Row[]>`${listedAgentsSql(authority)}`;
  const names = new Intl.Collator(locale, { numeric: true });
  return rows
    .map((row) => {
      const kind = agentKindOf(row);
      const { owned, privateChats, threads } = AGENT_KINDS[kind];
      return {
        id: row.shortId,
        name: row.name,
        picture: pictureOf(row),
        kind,
        owned,
        privateChats,
        threads,
        isDefault: row.isDefault,
        working: row.working,
      };
    })
    .sort(
      (a, b) =>
        Number(b.owned) - Number(a.owned) ||
        Number(b.isDefault) - Number(a.isDefault) ||
        names.compare(a.name, b.name) ||
        (a.id < b.id ? -1 : 1),
    );
};

export type AgentList = {
  /** `waiting`: how many things wait for the person in the chats of this agent. */
  agents: (ListedAgent & { waiting: number })[];
  /** Everything that waits for the person, as "Waits for you" lists it: at these agents and without an agent. */
  waiting: number;
};

/**
 * The agents with what waits for the person at each of them. Both are read at the same time, so an agent can be gone from the
 * list already. Its number then counts nowhere, and nothing in the answer points to it.
 */
export const agentsWithWaiting = (agents: readonly ListedAgent[], questions: Pick<AiOpenQuestions, "count" | "agents">): AgentList => {
  const numbers = new Map(Object.entries(questions.agents ?? {}));
  const listed = agents.map((agent) => {
    const waiting = numbers.get(agent.id) ?? 0;
    numbers.delete(agent.id);
    return { ...agent, waiting };
  });
  return { agents: listed, waiting: questions.count - [...numbers.values()].reduce((sum, waiting) => sum + waiting, 0) };
};
