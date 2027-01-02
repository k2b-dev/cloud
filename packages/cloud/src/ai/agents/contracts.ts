import type { AvatarConfig } from "../../contracts/avatar";
import type { AiModelRequest } from "../../shared/ai-models";

/** How a reference names an agent, and what its service account is managed for. The id is the `shortId`. */
export const AGENT_RESOURCE_TYPE = "core.agent";
/** The type of work in the mandate of an agent. Core owns it, and the id of the work is the `shortId`. */
export const AGENT_MANDATE_WORKLOAD_TYPE = "agent";

/** The refusals of the database that a person can run into and that code turns into an answer. */
export const DEFAULT_AGENT_CONSTRAINT = "ai_agents_keeps_default";
export const AGENT_ACCOUNT_ENDED_CONSTRAINT = "service_account_agent_ended";
export const AGENT_ENDED_CONSTRAINT = "ai_agents_ended";
export const AGENT_LAST_MANAGER_CONSTRAINT = "ai_agent_access_last_manager";
export const AGENT_RECIPIENT_CONSTRAINT = "ai_agent_access_recipient";
/** `owner-mandate-rules.ts` in Core names it. */
export const AGENT_STAYS_STOPPED_CONSTRAINT = "ai_agent_stays_stopped";

/** The levels of a grant at a shared agent: "Use" and "Manage". The database refuses every other level. */
export const AGENT_ACCESS_LEVELS = ["read", "admin"] as const;
export type AgentAccessLevel = (typeof AGENT_ACCESS_LEVELS)[number];

/** For one action or query of an app: the agent does it alone, it asks, or it never does it. */
export const AGENT_RULE_LEVELS = ["auto", "ask", "never"] as const;
export type AgentRuleLevel = (typeof AGENT_RULE_LEVELS)[number];

/** The levels that a place can note. The account of an agent never gets "Manage" at an object. */
export const AGENT_PLACE_LEVELS = ["read", "write"] as const;
export type AgentPlaceLevel = (typeof AGENT_PLACE_LEVELS)[number];

/** An agent as `ai.agents` stores it. What its kind has says `AGENT_KINDS[agentKindOf(agent)]`. */
export type Agent = {
  id: string;
  /** The public id, also in references of the type `core.agent`. */
  shortId: string;
  ownerUserId: string | null;
  privateChats: boolean;
  isDefault: boolean;
  /** Its one service account. That of a shared agent is deleted with it; that of a personal one stays, disabled. */
  accountId: string;
  name: string;
  avatar: AvatarConfig | null;
  summary: string;
  instructions: string;
  /** `null`: the model that Cloud uses when nobody has chosen one. */
  model: AiModelRequest | null;
  revision: number;
  createdAt: Date;
  updatedAt: Date;
};

/** An agent in an answer that only names it. The id is the public one. */
export type AgentLabel = { id: string; name: string };

/** A setting that somebody has made. An action or query without a row has none. */
export type AgentRule = {
  agentId: string;
  /** The full name from the directory of capabilities, such as `mail.send`. */
  capability: string;
  level: AgentRuleLevel;
  revision: number;
  setBy: string | null;
};

/** A reminder of where somebody has added a shared agent. It gives no access: only the app that owns the object does. */
export type AgentPlace = {
  agentId: string;
  type: string;
  id: string;
  title: string;
  level: AgentPlaceLevel;
  addedBy: string | null;
};
