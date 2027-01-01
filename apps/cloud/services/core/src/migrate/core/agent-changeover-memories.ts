import type { SQL } from "bun";
import type { AgentChangeoverStep } from "./agent-changeover";

/**
 * Gives one kind of what was learned to the default agent of its person. Before the conversion a person had no other agent.
 * It changes only rows without an agent, so what has one keeps it when the person has chosen another default.
 */
const giveToDefaultAgent = async (tx: SQL, table: string): Promise<number> => {
  const changed = await tx`UPDATE ${tx.unsafe(table)} learned SET agent_id = agent.id FROM ai.agents agent
    WHERE learned.agent_id IS NULL AND agent.owner_user_id = learned.user_id AND agent.is_default`;
  return changed.count;
};

/**
 * What Gustav has learned about a person stays with their Gustav: the entries with their earlier and deleted versions, the
 * learning runs, and the observations. Runs after the step that gives every one of these people their agent.
 */
export const memoriesStep: AgentChangeoverStep = {
  name: "memories",
  run: async (tx) => ({
    entries: await giveToDefaultAgent(tx, "ai.memories"),
    runs: await giveToDefaultAgent(tx, "ai.memory_learning_runs"),
    observations: await giveToDefaultAgent(tx, "ai.memory_workflow_evidence"),
  }),
};
