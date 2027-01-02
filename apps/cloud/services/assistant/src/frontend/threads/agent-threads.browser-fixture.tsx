import type { AgentThreadsAnswer } from "@k2b/cloud/contracts/agent-threads";
import { listenPopState } from "@k2b/ssr/nav";
import { LocaleProvider } from "@k2b/ui";
import { Input, Menu, Pane, RecordHead, Tabs, Text, Workspace } from "@k2b/ui/v2";
import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { AssistantLiveProvider, createAssistantLiveHub } from "../assistant-live";
import { AgentThreads } from "./AgentThreads";
import { createAgentThreads } from "./agent-threads-state";
import { readThreadsPlace, threadsHref } from "./thread-place";
import { keepTab, stepTab, type ThreadTabs } from "./thread-walk";

// A page with the real list of an agent's threads and a stand-in for the open thread beside it: its head has the pager of
// the list, and below stand its tabs, a field, a menu and a long text. The address is the page's own, as in the Assistant.

export const AGENT_PATH = "/app/assistant/agents/agent-one";
export type ThreadsPageProps = { locale: string; url: string; first: AgentThreadsAnswer | null };

declare global {
  interface Window {
    threadsPage: ThreadsPageProps & {
      /** Reports a live update of the person's chats. */
      changed?: () => Promise<void>;
      /** The words of the list now. */
      parts?: () => string[];
      /** The words of the server's markup, before the browser drew the page again. */
      served?: string[];
    };
  }
}

/** What a person reads in the list: its head, its filters, the heads of its groups and its rows. */
export const partsOf = (root: ParentNode) =>
  [...root.querySelectorAll<HTMLElement>(".at-head, .at-bar, [data-group], .at-row")].map((part) =>
    part.innerText.replace(/\s+/g, " ").trim(),
  );

const openIn = (url: URL) => url.pathname.slice(AGENT_PATH.length + 1) || null;

const Threads = (props: ThreadsPageProps) => {
  const url = new URL(props.url);
  const [open, setOpen] = createSignal(openIn(url));
  const [tabs, setTabs] = createSignal<ThreadTabs>({ tabs: open() ? [open()!] : [], travelling: null });
  const keep = () => setTabs(keepTab);
  const list = createAgentThreads({
    agentId: "agent-one",
    path: AGENT_PATH,
    place: readThreadsPlace(url.searchParams),
    first: props.first,
    timeZone: "Europe/Berlin",
    open,
    onOpen: (id, by) => {
      const from = open();
      setTabs((now) => {
        if (by === "step" && from) return stepTab(now, from, id);
        return now.tabs.includes(id) ? now : { tabs: [...now.tabs, id], travelling: null };
      });
      setOpen(id);
    },
  });
  onMount(() => onCleanup(listenPopState((navigation) => void setOpen(openIn(navigation.url)))));
  const title = () => list.threads().find(({ id }) => id === open())?.title ?? "Thread";
  return (
    <Workspace>
      <AgentThreads list={list} home={{ label: "To your own agent", href: "/app/assistant" }} />
      <Show when={open()}>
        {(id) => (
          <Pane
            detail
            label={title()}
            back={{ label: "Anna’s agent", href: threadsHref(AGENT_PATH, list.shown()), onNavigate: () => history.back() }}
            head={<RecordHead name={title()} pager={list.pager()} />}
          >
            <Tabs
              label="Open threads"
              items={tabs().tabs.map((tab) => ({
                label: tab,
                current: tab === id(),
                href: threadsHref(AGENT_PATH, list.shown(), tab),
                onNavigate: () => void setOpen(tab),
              }))}
            />
            <Menu label="More" items={[{ label: "Rename" }, { label: "Archive" }]} />
            <Input label="Message" onInput={keep} />
            <div data-thread-text onPointerDown={keep}>
              <For each={Array.from({ length: 40 }, (_, index) => index + 1)}>{(line) => <Text>Line {line} of the thread.</Text>}</For>
            </div>
          </Pane>
        )}
      </Show>
    </Workspace>
  );
};

const hub = createAssistantLiveHub();
/** What the live updates of the Assistant report when something happened in a chat of the person. */
export const reportChange = () =>
  hub.apply([
    {
      type: "ai.invalidated",
      changeId: "00000000-0000-4000-8000-000000000001",
      conversationId: null,
      domains: ["conversation-list"],
      at: "2026-10-14T10:00:00.000Z",
    },
  ]);

export const ThreadsPage = (props: ThreadsPageProps) => (
  <LocaleProvider locale={props.locale}>
    <AssistantLiveProvider value={hub}>
      <Threads {...props} />
    </AssistantLiveProvider>
  </LocaleProvider>
);
