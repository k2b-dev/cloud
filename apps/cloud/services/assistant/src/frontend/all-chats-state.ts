import type { AiConversation, AiConversationPage, AiConversationStatusFilter } from "@k2b/cloud/ai";
import { query as solidQuery } from "@k2b/stdlib/solid";
import { type IllustrationName, useLocale } from "@k2b/ui";
import { createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { assistantApi } from "../api/client";
import { type AssistantLiveInvalidation, matchesAssistantInvalidation, useAssistantLive } from "./assistant-live";
import type { ConversationOpenResult } from "./assistant-navigation";
import { assistantMessages } from "./messages";
import { useAssistantText } from "./ui-copy";

// "All chats" on v1 and v2: one search, one filter, one page of the person's history. The dialogs only draw it.

/** `open`: not done and not archived, v2's first tab (v1's menu does not offer it). */
export type ChatView = "open" | "done" | "all" | "running" | "needs_attention" | "failed" | "unread" | "archived";

const PER_PAGE = 20;

/** What a view without chats says: when a chat stands there. */
export const emptyViewWords = (view: ChatView, text: (value: string) => string): string => {
  if (view === "done") return text("Chats you mark as done appear here.");
  if (view === "archived") return text("Chats you archive can be found and restored here.");
  if (view === "running") return text("While Gustav is working on an answer, the chat appears here.");
  if (view === "needs_attention") return text("When Gustav needs something from you, the chat appears here.");
  if (view === "failed") return text("If an answer fails, the chat appears here.");
  if (view === "unread") return text("Chats with responses you have not read yet appear here.");
  return text("Chats stand here until you mark them as done or archive them.");
};

/** The motif beside `emptyViewWords`: a view that waits for nothing is done, not broken. */
export const emptyViewMotif = (view: ChatView, search: string): IllustrationName => {
  if (search) return "search";
  if (view === "archived") return "folder";
  if (view === "running" || view === "needs_attention" || view === "failed" || view === "unread") return "done";
  return "welcome";
};

/** The page request of a view: its done and archived flags and its state filter, for the search. */
const pageRequest = (input: { query: string; view: ChatView }) => ({
  q: input.query || undefined,
  archived: input.view === "archived",
  done: input.view === "done" ? true : input.view === "open" ? false : undefined,
  status:
    input.view !== "all" && input.view !== "archived" && input.view !== "done" && input.view !== "open"
      ? (input.view as AiConversationStatusFilter)
      : undefined,
});

/**
 * All chats as one scrolling list: the pages of `PER_PAGE` chats follow one another as the person scrolls (`loadMore`),
 * for a list without a bound. A changed view or search starts again at the first page; a live change reads the loaded
 * pages again.
 */
export const createAllChatsFeed = (props: {
  close: () => void;
  initialView?: ChatView;
  openConversation: (conversation: AiConversation) => Promise<ConversationOpenResult>;
}) => {
  const text = useAssistantText();
  const locale = useLocale();
  const t = () => assistantMessages.resolve([locale()]).t;
  const chatViews = (): { value: ChatView; label: string }[] => [
    { value: "all", label: text("All chats") },
    { value: "unread", label: text("New responses") },
    { value: "running", label: t().running },
    { value: "needs_attention", label: t().needsAttention },
    { value: "failed", label: t().failed },
    { value: "done", label: text("Done") },
    { value: "archived", label: text("Archived") },
  ];
  const [query, setQuery] = createSignal("");
  const [view, setView] = createSignal<ChatView>(props.initialView ?? "open");
  const [requestQuery, setRequestQuery] = createSignal("");
  let latestOpenRequestId = 0;
  const source = createMemo(() => JSON.stringify({ query: requestQuery(), view: view() }));
  const feed = solidQuery.createInfinite<string, AiConversationPage, number, AssistantLiveInvalidation>({
    source,
    loadPage: (serialized, { cursor, abortSignal }) =>
      assistantApi.listConversationsPage({
        ...pageRequest(JSON.parse(serialized) as { query: string; view: ChatView }),
        page: cursor ?? 1,
        perPage: PER_PAGE,
        signal: abortSignal,
      }),
    getNextCursor: (page) => (page.hasNext ? page.page + 1 : null),
  });
  const live = useAssistantLive();
  onCleanup(
    live.register({
      matches: matchesAssistantInvalidation(["conversation-list"]),
      invalidate: (invalidation) => feed.invalidate(invalidation),
    }),
  );
  createEffect(() => {
    const value = query().trim();
    const timer = window.setTimeout(() => setRequestQuery(value), 180);
    onCleanup(() => window.clearTimeout(timer));
  });
  const items = createMemo(() => feed.pages().flatMap((page) => page.items));
  const openConversation = async (conversation: AiConversation): Promise<ConversationOpenResult> => {
    const requestId = ++latestOpenRequestId;
    const opened = await props.openConversation(conversation);
    if (requestId !== latestOpenRequestId) return "stale";
    if (opened !== "stale") props.close();
    return opened;
  };
  onCleanup(() => {
    latestOpenRequestId += 1;
  });
  return {
    chatViews,
    query,
    search: setQuery,
    view,
    selectView: setView,
    feed,
    items,
    total: () => feed.pages()[0]?.total,
    openConversation,
  };
};
