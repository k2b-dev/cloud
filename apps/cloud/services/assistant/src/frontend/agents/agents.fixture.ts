import { robotAvatarFromSeed } from "@k2b/cloud/contracts/avatar";
import type { AgentList, ListedAgent } from "./agents-api";

const FACTS = {
  personal: { owned: true, privateChats: false, threads: true },
  team: { owned: false, privateChats: false, threads: true },
  private_chats: { owned: false, privateChats: true, threads: false },
} as const satisfies Record<ListedAgent["kind"], Partial<ListedAgent>>;

/** A made-up agent of one kind, with the robot that its id gives. */
export const listedAgent = ({ kind = "personal", ...agent }: Partial<ListedAgent> & Pick<ListedAgent, "id" | "name">): ListedAgent => ({
  picture: robotAvatarFromSeed(agent.id),
  kind,
  ...FACTS[kind],
  isDefault: false,
  working: false,
  waiting: 0,
  ...agent,
});

export const agentList = (list: AgentList): AgentList => list;
