import { giveDefaultAgents } from "@k2b/cloud/ai";
import type { SQL } from "bun";
import type { AgentChangeoverStep } from "./agent-changeover";

const GROUP = 500;

/**
 * Everybody with something that a later step hands to an agent. A chat stands under its person also when a personal API key
 * or another program of theirs started it. A chat of a service account with rights of its own has no person, and neither
 * has the chat of somebody who was removed: nobody gets an agent for these. A memory counts also after somebody deleted
 * it, because its row is still there.
 */
const peopleWithOldData = (tx: SQL) => tx<{ id: string }[]>`
  SELECT created_by_user_id AS id FROM ai.conversations WHERE created_by_user_id IS NOT NULL
  UNION SELECT created_by FROM ai.wakeups
  UNION SELECT user_id FROM ai.memories
  UNION SELECT user_id FROM ai.memory_learning_runs
  UNION SELECT user_id FROM ai.memory_workflow_evidence
  UNION SELECT owner_user_id FROM code.codes WHERE owner_kind = 'person'
  ORDER BY id`;

/**
 * Gives Gustav to every person who has such data and no agent. People who are locked or have expired get him too, because
 * their data stays. Everybody else gets him when they open the Assistant for the first time.
 */
export const defaultAgentsStep: AgentChangeoverStep = {
  name: "default agents",
  run: async (tx) => {
    const people = (await peopleWithOldData(tx)).map((person) => person.id);
    let created = 0;
    for (let start = 0; start < people.length; start += GROUP) created += await giveDefaultAgents(tx, people.slice(start, start + GROUP));
    return { created };
  },
};
