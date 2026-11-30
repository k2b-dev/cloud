import type { AiConversation, AiProject } from "@k2b/cloud/ai";
import { Link } from "@k2b/ssr/nav";
import { useLocale } from "@k2b/ui";
import { Button, Canvas, Dialog, Empty, Failed, Loading, Menu, Text, useToast } from "@k2b/ui/v2";
import { createResource, createSignal, For, Show } from "solid-js";
import { assistantApi } from "../../api/client";
import { type ChatView, createAllChats, emptyViewText } from "../all-chats-state";
import { assistantConversationHref, type ConversationOpenResult, shouldCommitConversationNavigation } from "../assistant-navigation";
import { contextBoxWhen } from "../chat-context-box";
import { useAssistantText } from "../ui-copy";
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
 * archived chat is restored from its row; any other row opens its chat and closes the dialog. The same state as v1
 * (`createAllChats`), with its other filters (new responses, running …) in the filter menu. Styles:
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
  const locale = useLocale();
  const t = () => assistantV2Messages.resolve([locale()]).t;
  const toast = useToast();
  // v2 opens on the open chats; "Alle erledigten Chats …" opens on its tab.
  const all = createAllChats({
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
      void all.result.refresh();
    } catch {
      toast(text("Could not restore chat"), { status: "bad", retry: () => restore(chat) });
    } finally {
      setRestoring(null);
    }
  };
  const busy = () => all.result.loading() || all.result.refreshing();
  // Each view's count (mockup screen 6): one bounded read per view (a page of one), for the chosen Project, not the search.
  const [counts] = createResource(
    () => ({ project: all.project(), changed: all.result.data() }),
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
  /** The page's chats by day, newest first: a pinned chat stands in its day (the sidebar keeps the pinned on top). */
  const groups = () => {
    const now = new Date();
    const out: { key: string; label: string; items: AiConversation[] }[] = [];
    const items = (all.result.data()?.items ?? []).toSorted((a, b) => Date.parse(when(b)) - Date.parse(when(a)));
    for (const chat of items) {
      const key = dayGroup(when(chat), now, timeZone());
      const last = out.at(-1);
      if (last?.key === key) last.items.push(chat);
      else out.push({ key, label: t().allGroup({ group: key }), items: [chat] });
    }
    return out;
  };
  const filterLabel = () => {
    const project = props.projects().find((entry) => entry.id === all.project());
    const state = states().find((entry) => entry.value === all.view());
    return [project?.name ?? t().allProjects, state?.label].filter(Boolean).join(" · ");
  };

  return (
    <Dialog
      title={text("All chats")}
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      foot={
        <>
          <Text muted>
            {text("Page")} {all.page()} {text("of")} {all.totalPages()}
          </Text>
          <Button icon="chevron-left" disabled={all.page() <= 1 || busy()} onClick={() => all.setPage((value) => Math.max(1, value - 1))}>
            {text("Previous")}
          </Button>
          <Button icon="chevron-right" disabled={!all.result.data()?.hasNext || busy()} onClick={() => all.setPage((value) => value + 1)}>
            {text("Next")}
          </Button>
        </>
      }
    >
      <Canvas label={text("All chats")}>
        <div class="gc">
          <nav class="gc-tabs" aria-label={t().allViews}>
            <For each={tabs()}>
              {(entry) => (
                <button type="button" aria-current={tab() === entry.id ? "page" : undefined} onClick={() => all.selectView(entry.id)}>
                  {entry.label}
                  <Show when={counts()?.[entry.id]}>{(count) => <em>{count().toLocaleString(locale())}</em>}</Show>
                </button>
              )}
            </For>
          </nav>
          <div class="gc-tool">
            <label class="gc-search">
              <i class="ti ti-search" aria-hidden="true" />
              <input
                type="search"
                aria-label={text("Search chats")}
                placeholder={text("Search chats…")}
                value={all.query()}
                onInput={(event) => all.search(event.currentTarget.value)}
              />
            </label>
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
            when={all.result.data()}
            fallback={
              <Show when={all.result.error()} fallback={<Loading rows={6} lines={1} />}>
                {(error) => (
                  <Failed text={`${text("Could not load chats")} ${error().message}`} onRetry={() => void all.result.refresh()} />
                )}
              </Show>
            }
          >
            {(page) => (
              <Show
                when={page().items.length > 0}
                fallback={<Empty icon="messages" text={emptyViewText(all.view(), all.query().trim(), text)} />}
              >
                <div
                  class="gc-list"
                  role="group"
                  aria-label={`${text("All chats")} · ${text("Page")} ${all.page()} ${text("of")} ${all.totalPages()}`}
                >
                  <For each={groups()}>
                    {(group) => (
                      <section class="gc-grp" aria-label={group.label}>
                        <h3>{group.label}</h3>
                        <ul class="gc-rows">
                          <For each={group.items}>
                            {(chat) => {
                              const project = () => projectOf(chat);
                              const row = (
                                <>
                                  <span class="gc-mark" data-project={project() ? "" : undefined} aria-hidden="true">
                                    <i
                                      class={`ti ti-${archived() ? "archive" : project() ? iconName(project()!.icon, "folder") : "message"}`}
                                    />
                                  </span>
                                  <span class="gc-main">
                                    <span class="gc-nm">{chat.title}</span>
                                    <span class="gc-meta">{project()?.name ?? t().allPrivate}</span>
                                  </span>
                                </>
                              );
                              return (
                                <li class="gc-r">
                                  <Show
                                    when={!archived()}
                                    fallback={
                                      <>
                                        <span class="gc-r__main">{row}</span>
                                        <button
                                          type="button"
                                          class="gc-btn"
                                          disabled={restoring() !== null}
                                          onClick={() => void restore(chat)}
                                        >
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
                                      <span class="gc-time">
                                        {contextBoxWhen(when(chat), new Date().toISOString(), timeZone(), locale())}
                                      </span>
                                    </span>
                                  </Show>
                                </li>
                              );
                            }}
                          </For>
                        </ul>
                      </section>
                    )}
                  </For>
                </div>
              </Show>
            )}
          </Show>
        </div>
      </Canvas>
    </Dialog>
  );
}
