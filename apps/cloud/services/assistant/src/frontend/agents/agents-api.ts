import type { AiRoutes } from "@k2b/cloud/ai";
import { api } from "@k2b/cloud/browser";
import type { InferResponseType } from "hono/client";

const client = api.create<AiRoutes>({ baseUrl: "/api/ai" });

/** The agents that the person may use, in their order, and how many things wait for the person in all. */
export type AgentList = InferResponseType<typeof client.agents.$get, 200>;
export type ListedAgent = AgentList["agents"][number];

/** A server that stays silent counts as a failure, so the list says so and offers another try. */
const ANSWER_MS = 15_000;

export const readAgents = async (signal: AbortSignal): Promise<AgentList> => {
  const response = await client.agents.$get({}, { init: { signal: AbortSignal.any([signal, AbortSignal.timeout(ANSWER_MS)]) } });
  if (!response.ok) throw new Error(`The list of agents answered ${response.status}`);
  return response.json();
};
