import type { AiRoutes } from "@k2b/cloud/ai";
import { api } from "@k2b/cloud/browser";
import { type AgentThreadFilter, type AgentThreadsAnswer, mergeAgentThreads } from "@k2b/cloud/contracts/agent-threads";
import { createNavigation } from "@k2b/ssr/nav";
import { query } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import { type OnNavigate, type PagerTarget, type RecordPager, type RowsHandle, useToast } from "@k2b/ui/v2";
import { type Accessor, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { matchesAssistantInvalidation, useAssistantLive } from "../assistant-live";
import { threadMessages } from "./thread-messages";
import { readThreadsPlace, samePlace, type ThreadsPlace, threadsHref, threadsPlace } from "./thread-place";
import { stepInWalk, type ThreadWalk, walkThreads } from "./thread-walk";

const client = api.create<AiRoutes>({ baseUrl: "/api/ai" });

/** The agent does not exist for this person: it was deleted, or nobody shares it with them any more. */
class AgentGone extends Error {}
/** The server answered, but not with threads. Every other error means that it could not be reached. */
class ThreadsRefused extends Error {}

type Page = AgentThreadsAnswer & { place: ThreadsPlace };

const readPage = async (agentId: string, place: ThreadsPlace, cursor: string | undefined, signal: AbortSignal): Promise<Page> => {
  const response = await client.agents[":agentId"].threads.$get({ param: { agentId }, query: { ...place, cursor } }, { init: { signal } });
  if (response.status === 404) throw new AgentGone();
  if (!response.ok) throw new ThreadsRefused();
  return { ...(await response.json()), place };
};

export type AgentThreadsOptions = {
  /** The public id of the agent. */
  agentId: string;
  /** The path of the list. A thread stands at this path and its id. */
  path: string;
  /** What the address of the page says, from `readThreadsPlace`. */
  place: ThreadsPlace;
  /** What `listAgentThreads` read on the server for this place. `null`: the browser reads it. */
  first: AgentThreadsAnswer | null;
  timeZone: string;
  /** The thread that is open beside the list. */
  open: Accessor<string | null>;
  /** Shows a thread beside the list at once and loads its content after that. `step`: the person came with an arrow. */
  onOpen: (threadId: string, by: "row" | "step") => void;
};

const SEARCH_WAIT = 250;
/** The `id` of the element around the list, its head and its filters. */
export const AGENT_THREADS_ID = "agent-threads";

/**
 * The threads of an agent with their address and the way through them. `AgentThreads` shows the list, and `pager()` belongs
 * in the head of the open thread.
 *
 * The list follows the live updates of the person's chats. Those say nothing about the chats of others and about jobs, so
 * it also reads its pages again when the window gets the focus.
 */
export const createAgentThreads = (options: AgentThreadsOptions) => {
  const locale = useLocale();
  const t = () => threadMessages.resolve([locale()]).t;
  const toast = useToast();
  const live = useAssistantLive();
  const [place, setPlace] = createSignal(options.place, { equals: samePlace });
  const [text, setText] = createSignal(options.place.search);
  /** The failure of a next page. The end of the list shows it, and every other failure stands above the rows. */
  let nextFailure: unknown;

  const list = query.createInfinite<ThreadsPlace, Page, string>({
    source: place,
    isSameSource: samePlace,
    initial: options.first ? { source: options.place, pages: [{ ...options.first, place: options.place }] } : undefined,
    loadPage: async (wanted, { cursor, abortSignal, cause }) => {
      try {
        return await readPage(options.agentId, wanted, cursor, abortSignal);
      } catch (error) {
        if (cause.type === "load-more" && !(error instanceof AgentGone)) nextFailure = error;
        throw error;
      }
    },
    getNextCursor: (page) => page.nextCursor,
    subscribe: ({ invalidate }) =>
      live.register({ matches: matchesAssistantInvalidation(["conversation-list"]), invalidate: () => invalidate() }),
  });
  onMount(() => {
    const readAgain = () => void list.refresh();
    window.addEventListener("focus", readAgain);
    onCleanup(() => window.removeEventListener("focus", readAgain));
  });

  const first = () => list.pages()[0];
  /** What the rows show. While another filter loads, they still show the one before. */
  const shown = () => first()?.place ?? place();
  const current = () => !!first() && samePlace(shown(), place());
  const merged = createMemo(() => mergeAgentThreads(list.pages()));
  const nextFailed = () => list.error() !== null && list.error() === nextFailure;
  const failure = () => navigation.failed()?.error ?? (nextFailed() ? null : list.error());

  const navigation = createNavigation<ThreadsPlace>({
    source: place,
    setSource: setPlace,
    href: (next) => threadsHref(options.path, next, options.open()),
    ready: () => current() && !list.stale(),
    error: list.error,
  });
  const go = (next: ThreadsPlace) => navigation.navigate(next, { replace: true });
  // Back and Forward bring the filter and the search of their address. The thread in it belongs to the page.
  navigation.follow((url) => {
    if (url.pathname !== options.path && !url.pathname.startsWith(`${options.path}/`)) return undefined;
    const next = readThreadsPlace(url.searchParams);
    if (samePlace(next, place())) return undefined;
    setText(next.search);
    return next;
  });

  let wait: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(wait));
  const search = (value: string) => {
    setText(value);
    clearTimeout(wait);
    wait = setTimeout(() => go(threadsPlace(place().filter, text())), SEARCH_WAIT);
  };
  const choose = (filter: AgentThreadFilter, words = text()) => {
    clearTimeout(wait);
    setText(words);
    go(threadsPlace(filter, words));
  };

  const walk = createMemo<ThreadWalk | undefined>((before) =>
    walkThreads(before, {
      list: threadsHref("", shown()),
      open: options.open(),
      ids: merged().threads.map(({ id }) => id),
      more: list.hasMore(),
    }),
  );
  let rows: RowsHandle | undefined;
  /** Brings the row of the open thread into view. The focus goes along, unless it is outside the list, as on an arrow. */
  const follow = (id: string) => {
    const focus = document.activeElement;
    const area = document.getElementById(AGENT_THREADS_ID);
    const stays = focus instanceof HTMLElement && focus !== document.body && !area?.contains(focus);
    const row = stays ? area?.querySelector(`[data-virtual-key="${CSS.escape(id)}"]`) : null;
    if (row?.checkVisibility()) return row.scrollIntoView({ block: "nearest" });
    rows?.reveal(id);
    if (stays) requestAnimationFrame(() => focus.focus({ preventScroll: true }));
  };
  /** The list gets one entry in the history, and every thread after the first replaces it: Back leads to the list. */
  const openThread = (id: string, by: "row" | "step", nav: Parameters<OnNavigate>[0]) => {
    const commit = options.open() === null ? nav.push : nav.replaceWith;
    options.onOpen(id, by);
    commit(threadsHref(options.path, place(), id), { scroll: "manual" });
    if (by === "step") follow(id);
    // The step ended a search that was still on its way.
    if (threadsPlace(place().filter, text()).search !== place().search) search(text());
  };
  /** Loads the next page, also when a refresh of the list runs or comes in between, which stops it. */
  const loadNext = async () => {
    const loaded = list.pages().length;
    await list.loadMore();
    if (list.error() || list.pages().length > loaded) return;
    await list.refresh();
    await list.loadMore();
  };
  const target = (step: 1 | -1): PagerTarget | undefined => {
    const to = stepInWalk(walk()!, step);
    if (!to) return undefined;
    if (to !== "next page") return { href: threadsHref(options.path, place(), to.id), onNavigate: (nav) => openThread(to.id, "step", nav) };
    return {
      href: threadsHref(options.path, place()),
      onNavigate: async (nav) => {
        await loadNext();
        if (nav.signal.aborted || options.open() === null) return;
        const loaded = stepInWalk(walk()!, step);
        if (loaded && loaded !== "next page") openThread(loaded.id, "step", nav);
        else if (loaded) toast(t().nextFailed, { status: "bad" });
      },
    };
  };

  return {
    options,
    t,
    locale,
    text,
    search,
    choose,
    /** The filter that the person chose, also while its threads are on their way. */
    filter: () => place().filter,
    shown,
    threads: () => merged().threads,
    groups: () => merged().groups,
    overview: () => first()?.overview ?? null,
    /** Another filter or search is on its way. */
    replacing: () => !current() && !failure(),
    gone: () => list.error() instanceof AgentGone,
    failure: () => {
      const error = failure();
      return error && { text: error instanceof ThreadsRefused ? t().refused : t().offline };
    },
    retry: () => {
      const failed = navigation.failed();
      if (failed) failed.retry();
      else void list.refresh();
    },
    paging: {
      hasMore: () => current() && !failure() && list.hasMore(),
      loadingMore: list.loadingMore,
      error: () => (nextFailed() ? list.error() : null),
      loadMore: list.loadMore,
    },
    openRow: (id: string) => ({
      href: threadsHref(options.path, shown(), id),
      onNavigate: (nav: Parameters<OnNavigate>[0]) => openThread(id, "row", nav),
    }),
    rowsRef: (handle: RowsHandle) => {
      rows = handle;
    },
    /** The two arrows for the head of the open thread. ↑ and ↓ do the same, also with the focus in the list. */
    pager: (): RecordPager => ({ beside: AGENT_THREADS_ID, prev: target(-1), next: target(1) }),
  };
};
export type AgentThreadsState = ReturnType<typeof createAgentThreads>;
