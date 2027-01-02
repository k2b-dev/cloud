import { AGENT_THREAD_FILTERS, AGENT_THREADS_SEARCH_MAX, type AgentThreadFilter } from "@k2b/cloud/contracts/agent-threads";

/** What narrows the list of an agent's threads. It stands in the address, so a reload and Back show the same list. */
export type ThreadsPlace = { filter: AgentThreadFilter; search: string };

const searchOf = (text: string) => text.trim().slice(0, AGENT_THREADS_SEARCH_MAX);

export const threadsPlace = (filter: AgentThreadFilter, text: string): ThreadsPlace => ({ filter, search: searchOf(text) });

export const samePlace = (a: ThreadsPlace, b: ThreadsPlace) => a.filter === b.filter && a.search === b.search;

/** Reads the address. A filter that does not exist shows every thread. */
export const readThreadsPlace = (params: URLSearchParams): ThreadsPlace =>
  threadsPlace(AGENT_THREAD_FILTERS.find((filter) => filter === params.get("filter")) ?? "all", params.get("search") ?? "");

/** The address of the list at `path`, or of one of its threads, which keeps the filter and the search. */
export const threadsHref = (path: string, { filter, search }: ThreadsPlace, threadId: string | null = null): string => {
  const params = new URLSearchParams({ ...(filter === "all" ? {} : { filter }), ...(search ? { search } : {}) });
  return `${path}${threadId === null ? "" : `/${encodeURIComponent(threadId)}`}${params.size ? `?${params}` : ""}`;
};
