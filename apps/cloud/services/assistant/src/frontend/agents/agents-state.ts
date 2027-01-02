import { query } from "@k2b/stdlib/solid";
import { type Accessor, createEffect, createMemo, on, onCleanup, onMount } from "solid-js";
import { type AssistantLiveHub, matchesAssistantInvalidation } from "../assistant-live";
import { type AgentList, type ListedAgent, readAgents } from "./agents-api";
import { type AgentsPlace, openAgentId } from "./agents-nav";

export type AgentsStateOptions = {
  /** What the server rendered with the page. Without it, the browser reads the list first. */
  initial?: AgentList;
  open: Accessor<AgentsPlace | null>;
  /** The live updates of the page. They tell about chats, and so about the numbers and about an agent that works. */
  live: Pick<AssistantLiveHub, "register">;
  /**
   * The open agent is not in the list, or not any more. The page decides what it shows then. It is told once for each loss.
   */
  onOpenAgentGone: (agentId: string) => void;
  read?: (signal: AbortSignal) => Promise<AgentList>;
};

export type AgentsState = {
  list: Accessor<AgentList | undefined>;
  loading: Accessor<boolean>;
  /** The last read failed. What was read before stays. */
  failed: Accessor<boolean>;
  openAgent: Accessor<ListedAgent | null>;
  /** Reads the list again. The page calls it after each change that the person makes to an agent. */
  refresh: () => Promise<void>;
};

/**
 * The list of agents while the page is open. No live update tells about the agent itself yet, such as its name, its picture or
 * who may use it. So the list is read again when somebody comes back to the window, and after each change of their own.
 */
export const createAgentsState = (options: AgentsStateOptions): AgentsState => {
  const read = options.read ?? readAgents;
  const agents = query.create<string, AgentList>({
    source: () => "agents",
    load: (_, { abortSignal }) => read(abortSignal),
    initial: options.initial && { source: "agents", data: options.initial },
  });
  onCleanup(
    options.live.register({
      matches: matchesAssistantInvalidation(["conversation-list"]),
      invalidate: () => agents.invalidate(),
    }),
  );
  onMount(() => {
    // A return to the window can report both events, and one read answers them.
    let waiting: ReturnType<typeof setTimeout> | undefined;
    const onReturn = () => {
      clearTimeout(waiting);
      if (document.visibilityState === "visible") waiting = setTimeout(() => void agents.refresh(), 100);
    };
    window.addEventListener("focus", onReturn);
    document.addEventListener("visibilitychange", onReturn);
    onCleanup(() => {
      clearTimeout(waiting);
      window.removeEventListener("focus", onReturn);
      document.removeEventListener("visibilitychange", onReturn);
    });
  });
  const openAgent = () => agents.data()?.agents.find(({ id }) => id === openAgentId(options.open())) ?? null;
  // A memo, so that a list that is read again does not tell about the same loss again.
  const goneId = createMemo(() => {
    const id = openAgentId(options.open());
    return agents.data() && id && !openAgent() ? id : null;
  });
  createEffect(
    on(goneId, (id) => {
      if (id) options.onOpenAgentGone(id);
    }),
  );
  return { list: agents.data, loading: agents.loading, failed: () => agents.error() !== null, openAgent, refresh: agents.refresh };
};
