type AgentKindFacts = {
  /** A person owns the agent. Without an owner it belongs to nobody, and people get it through grants. */
  owned: boolean;
  /** Every person has a chat of their own with it, which only this person sees. Otherwise all share one main chat. */
  privateChats: boolean;
  /** It can have threads beside its main chat. */
  threads: boolean;
  /** It can have triggers, which start a job at a time or after an event. */
  triggers: boolean;
  /** It can have Code of its own. */
  code: boolean;
  /** Other people can get "Use" or "Manage" at it, and it can have places. */
  shareable: boolean;
  /** It can be the default agent of its person. */
  canBeDefault: boolean;
  /** Whose rights its account uses: `owner` has all rights of its person, `own` only what was shared with the account. */
  accountAccess: "owner" | "own";
  /** What it learns about a person stays with that person and this agent. Otherwise it learns nothing about people. */
  learnsAboutPerson: boolean;
};

/**
 * The three kinds of an agent and what each has. The kind is fixed when the agent is created.
 *
 * Every check reads its answer here. It neither looks at the owner of the agent nor asks for a kind by its name.
 */
export const AGENT_KINDS = {
  personal: {
    owned: true,
    privateChats: false,
    threads: true,
    triggers: true,
    code: true,
    shareable: false,
    canBeDefault: true,
    accountAccess: "owner",
    learnsAboutPerson: true,
  },
  team: {
    owned: false,
    privateChats: false,
    threads: true,
    triggers: true,
    code: true,
    shareable: true,
    canBeDefault: false,
    accountAccess: "own",
    learnsAboutPerson: false,
  },
  private_chats: {
    owned: false,
    privateChats: true,
    threads: false,
    triggers: false,
    code: false,
    shareable: true,
    canBeDefault: false,
    accountAccess: "own",
    learnsAboutPerson: true,
  },
} as const satisfies Record<string, AgentKindFacts>;

export type AgentKind = keyof typeof AGENT_KINDS;

/** The kind that the two stored facts of an agent say. */
export const agentKindOf = (agent: { ownerUserId: string | null; privateChats: boolean }): AgentKind => {
  if (agent.ownerUserId === null) return agent.privateChats ? "private_chats" : "team";
  if (agent.privateChats) throw new Error("An agent of a person cannot have private chats");
  return "personal";
};
