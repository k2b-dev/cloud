import type { AiConversation, AiProject } from "@k2b/cloud/ai";
import { Link } from "@k2b/ssr/nav";
import { useLocale, VirtualFeed } from "@k2b/ui";
import { Canvas, Dialog, Empty, Failed, Illustration, Input, Loading, Menu, Text, useToast } from "@k2b/ui/v2";
import { createResource, createSignal, For, Show } from "solid-js";
import { assistantApi } from "../../api/client";
import { type ChatView, createAllChatsFeed, emptyViewMotif, emptyViewWords } from "../all-chats-state";
import { assistantConversationHref, type ConversationOpenResult, shouldCommitConversationNavigation } from "../assistant-navigation";
import { contextBoxWhen } from "../chat-context-box";
import { useAssistantCopy, useAssistantText } from "../ui-copy";
import { iconName } from "./assistant-nav";
import { assistantV2Messages } from "./assistant-v2-messages";
import { ProjectChatState } from "./port-parts";

/** The day group of a chat, from the viewer's clock: today, yesterday, this week, then earlier. */
const dayGroup = (iso: string, now: Date, timeZone: string): "today" | "yesterday" | "week" | "earlier" => {
  const day = (date: Date) =>
    new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
  const days = Math.round((Date.parse(`${day(now)}T12:00:00Z`) - Date.parse(`${day(new Date(iso))}T12:00:00Z`)) / 86_400_000);
  return days <= 0 ? "today" : days === 1 ? "yesterday" : days < 7 ? "week" : "earlier";
};

/**
 * All chats on v2, ported from the approved mockup (cloud-dev/v2-assistant-mockup v2, screen 6 "Alle Chats": `.dlg`,
 * `.tabs`, `.grp2`, `.rows`, `.r`): its views Offen · Erledigt · Archiv, the search and the Project filter, then the
 * chats by day, each with its Project's mark (or a calm chat sign) and name (or "privat"), its state and its time. An
 * archived chat is restored from its row; any other row opens its chat and closes the dialog. The chats are one list
 * without a bound: Cloud's `VirtualFeed` keeps the rendered rows few and asks for the next page of twenty as the person
 * scrolls (`createAllChatsFeed`); v1's other filters (new responses, running …) stand in the filter menu. Styles:
 * `styles/all-chats.port.css`.
 */
export default function AssistantAllChatsDialogV2(props: {
  basePath?: string;
  initialView?: ChatView;
  projects: () => readonly AiProject[];
  openConversation: (conversation: AiConversation) => Promise<ConversationOpenResult>;
  onClose: () => void;
}) {
  const text = useAssistantText();
  const copy = useAssistantCopy();
  /** The search field: it has the focus again after "clear the search", which leaves with its state. */
  let searchField: HTMLInputElement | HTMLTextAreaElement | undefined;
  const locale = useLocale();
  const t = () => assistantV2Messages.resolve([locale()]).t;
  const toast = useToast();
  // v2 opens on the open chats; "Alle erledigten Chats …" opens on its tab.
  const all = createAllChatsFeed({
    close: props.onClose,
    initialView: !props.initialView || props.initialView === "all" ? "open" : props.initialView,
    openConversation: props.openConversation,
  });
  const [restoring, setRestoring] = createSignal<string | null>(null);
  const projectOf = (chat: AiConversation) =>
    chat.projectId ? props.projects().find((project) => project.id === chat.projectId) : undefined;
  const archived = () => all.view() === "archived";
  const tab = (): "open" | "done" | "archived" => (all.view() === "done" ? "done" : archived() ? "archived" : "open");
  const tabs = () =>
    [
      { id: "open", label: t().allOpen },
      { id: "done", label: t().allDoneTab },
      { id: "archived", label: t().allArchived },
    ] as const;
  // The states beyond the tabs (v1's filters): each narrows the open chats.
  const states = () => all.chatViews().filter((entry) => !["all", "done", "archived"].includes(entry.value));
  const restore = async (chat: AiConversation) => {
    if (restoring()) return;
    setRestoring(chat.id);
    try {
      await assistantApi.restoreConversation(chat.id);
      void all.feed.refresh();
    } catch {
      toast(text("Could not restore chat"), { status: "bad", retry: () => restore(chat) });
    } finally {
      setRestoring(null);
    }
  };
  // Each view's count (mockup screen 6): one bounded read per view (a page of one), for the chosen Project, not the search.
  const [counts] = createResource(
    () => ({ project: all.project(), changed: all.feed.pages()[0] }),
    async ({ project }) => {
      const total = (input: { done?: boolean; archived?: boolean }) =>
        assistantApi
          .listConversationsPage({ page: 1, perPage: 1, projectId: project ?? undefined, ...input })
          .then((page) => page.total)
          .catch(() => undefined);
      const [open, done, archived] = await Promise.all([total({ done: false }), total({ done: true }), total({ archived: true })]);
      return { open, done, archived };
    },
  );
  const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
  const when = (chat: AiConversation) => (all.view() === "done" ? chat.lastUsedAt : chat.updatedAt);
  /** The loaded chats newest first: a pinned chat stands in its day (the sidebar keeps the pinned on top). */
  const ordered = () => all.items().toSorted((a, b) => Date.parse(when(b)) - Date.parse(when(a)));
  const now = new Date();
  const groupOf = (chat: AiConversation) => dayGroup(when(chat), now, timeZone());
  const filterLabel = () => {
    const project = props.projects().find((entry) => entry.id === all.project());
    const state = states().find((entry) => entry.value === all.view());
    return [project?.name ?? t().allProjects, state?.label].filter(Boolean).join(" · ");
  };

  return (
    <Dialog
      wide
      title={text("All chats")}
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      // No pages to turn: the list loads on as it scrolls; the foot says how many chats the view holds.
      foot={<Show when={all.total()}>{(total) => <Text muted>{t().allCount({ count: total() })}</Text>}</Show>}
    >
      <Canvas label={text("All chats")}>
        <div class="gc">
          <nav class="gc-tabs" aria-label={t().allViews}>
            <For each={tabs()}>
              {(entry) => (
                <button type="button" aria-current={tab() === entry.id ? "page" : undefined} onClick={() => all.selectView(entry.id)}>
                  {entry.label}
                  <em>{counts()?.[entry.id]?.toLocaleString(locale())}</em>
                </button>
              )}
            </For>
          </nav>
          <div class="gc-tool">
            <div class="gc-search">
              <Input
                ref={(element) => (searchField = element)}
                type="search"
                icon="search"
                label={text("Search chats")}
                placeholder={text("Search chats…")}
                value={all.query()}
                onInput={all.search}
              />
            </div>
            <Menu
              label={t().allFilter}
              items={[
                {
                  title: t().allProject,
                  choice: all.project() ?? "",
                  onChoose: (value) => all.selectProject(value || null),
                  items: [
                    { label: t().allProjects, value: "" },
                    ...props.projects().map((project) => ({ label: project.name, value: project.id })),
                  ],
                },
                {
                  title: t().allState,
                  choice: states().some((entry) => entry.value === all.view()) ? all.view() : "",
                  onChoose: (value) => all.selectView((value || "open") as ChatView),
                  items: [{ label: t().allAnyState, value: "" }, ...states().map((entry) => ({ label: entry.label, value: entry.value }))],
                },
              ]}
            >
              {filterLabel()}
            </Menu>
          </div>
          <Show
            when={all.feed.pages().length > 0}
            fallback={
              <Show when={all.feed.error()} fallback={<Loading rows={6} lines={1} />}>
                <Failed
                  title={text("Chats not loaded")}
                  titleLevel={3}
                  text={text("You can {action}.")}
                  retryLabel={text("try again")}
                  onRetry={() => void all.feed.refresh()}
                />
              </Show>
            }
          >
            <Show
              when={all.items().length > 0}
              fallback={
                <Empty
                  illustration={<Illustration name={emptyViewMotif(all.view(), all.query().trim())} />}
                  title={all.query().trim() ? copy().noMatchFor({ query: all.query().trim() }) : emptyViewWords(all.view(), text).title}
                  titleLevel={3}
                  text={all.query().trim() ? text("You can {action} or enter another term.") : emptyViewWords(all.view(), text).text}
                  inlineAction={
                    all.query().trim()
                      ? {
                          label: text("clear the search"),
                          onClick: () => {
                            all.search("");
                            searchField?.focus();
                          },
                        }
                      : undefined
                  }
                />
              }
            >
              <VirtualFeed
                class="gc-list"
                anchor="start"
                label={text("All chats")}
                items={ordered()}
                getKey={(chat) => chat.id}
                estimateSize={() => 44}
                itemLabel={(chat) => chat.title}
                totalCount={all.total()}
                busy={all.feed.loading() || all.feed.loadingMore()}
                hasMore={all.feed.hasMore()}
                onLoadMore={async () => {
                  // Infinite queries expose errors as state. VirtualFeed expects a rejection to retry the same page.
                  await all.feed.loadMore();
                  if (all.feed.error()) throw new Error(text("Could not load chats."));
                }}
                // A day's head above its first chat, as the mockup groups them.
                separator={(chat, previous) =>
                  previous && groupOf(previous) === groupOf(chat) ? undefined : (
                    <h3 class="gc-day">{t().allGroup({ group: groupOf(chat) })}</h3>
                  )
                }
              >
                {(chat) => {
                  const project = () => projectOf(chat);
                  const row = (
                    <>
                      <span class="gc-mark" data-project={project() ? "" : undefined} aria-hidden="true">
                        <i class={`ti ti-${archived() ? "archive" : project() ? iconName(project()!.icon, "folder") : "message"}`} />
                      </span>
                      <span class="gc-main">
                        <span class="gc-nm">{chat.title}</span>
                        <span class="gc-meta">{project()?.name ?? t().allPrivate}</span>
                      </span>
                    </>
                  );
                  return (
                    <div class="gc-r">
                      <Show
                        when={!archived()}
                        fallback={
                          <>
                            <span class="gc-r__main">{row}</span>
                            <button type="button" class="gc-btn" disabled={restoring() !== null} onClick={() => void restore(chat)}>
                              <i class="ti ti-restore" aria-hidden="true" />
                              {text("Restore chat")}
                            </button>
                          </>
                        }
                      >
                        <Link
                          class="gc-r__main"
                          href={assistantConversationHref(props.basePath ?? "/app/assistant", chat.id)}
                          scroll="manual"
                          onNavigate={async (nav) => {
                            const opened = await all.openConversation(chat);
                            if (shouldCommitConversationNavigation(opened, window.location.href, nav.url.href))
                              nav.push(undefined, { scroll: "manual" });
                          }}
                        >
                          {row}
                        </Link>
                        <span class="gc-end">
                          <ProjectChatState chat={chat} />
                          <span class="gc-time">{contextBoxWhen(when(chat), new Date().toISOString(), timeZone(), locale())}</span>
                        </span>
                      </Show>
                    </div>
                  );
                }}
              </VirtualFeed>
            </Show>
          </Show>
        </div>
      </Canvas>
    </Dialog>
  );
}
