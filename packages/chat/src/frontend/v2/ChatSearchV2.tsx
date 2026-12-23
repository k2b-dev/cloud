import { Empty, Failed, Illustration, List, Loading, Notice, type OnNavigate, Row, Section, useLocale } from "@k2b/ui/v2";
import { For, type JSX, Match, Show, Switch } from "solid-js";
import { chatMessages } from "../../messages";
import type { ChatSearchState } from "../chat-search-state";
import type { SearchHit } from "../search-api";
import { threadHref } from "../threads";
import { CHAT_COLOR, type ChatRowsContext, ChatRowV2, iconName } from "./ChatListV2";
import { chatV2Messages } from "./chat-v2-messages";

type Conversation = Parameters<ChatRowsContext["onNavigate"]>[0];
type ThreadHit = Extract<SearchHit, { kind: "thread" }>;
type SystemHit = Extract<SearchHit, { kind: "system" }>;

/**
 * What the head's search finds, in place of the list: chats and channels as their ordinary rows, threads with their
 * chat, and places whose discussion nobody has started yet. The last answer stays while the next one loads, so typing
 * moves nothing; a place that cannot answer says so under the hits.
 */
export default function ChatSearchV2(props: {
  search: ChatSearchState;
  basePath: string;
  active: { chatId: string | null; view: string };
  context: ChatRowsContext;
  /** The list's own row of a hit, once the list holds it, so pinning and reading show at once. */
  known: (row: Conversation) => Conversation;
  onThread: (chatId: string, thread: string) => OnNavigate;
  onSystem: (ref: SystemHit["ref"]) => void;
  /** Empties the search field, so the list comes back. */
  onClear: () => void;
}): JSX.Element {
  const locale = useLocale();
  const t = () => chatMessages.resolve([locale()]).t;
  const v2 = () => chatV2Messages.resolve([locale()]).t;
  const answer = () => props.search.answer();
  const items = () => answer()?.result.items ?? [];
  const threadIcon = (hit: ThreadHit) => iconName(hit.thread.resource?.icon ?? "ti ti-hash");
  return (
    <Switch>
      <Match when={props.search.status() === "failed"}>
        <Failed
          illustration={<Illustration name="error" />}
          title={t().searchFailedTitle}
          text={t().retryText}
          retryLabel={t().retryInline}
          onRetry={() => props.search.retry()}
        />
      </Match>
      <Match when={answer() === null}>
        <Loading rows={4} lines={2} />
      </Match>
      <Match when={items().length === 0}>
        <Empty
          illustration={<Illustration name="search" />}
          title={t().noMatchesTitle({ q: answer()?.q ?? "" })}
          text={t().noMatchesText}
          inlineAction={{ label: t().clearSearch, onClick: props.onClear }}
        />
      </Match>
      <Match when={true}>
        <Section title={v2().searchResults} count={items().length}>
          <List label={v2().searchResults}>
            <For each={items()}>
              {(hit) => (
                <Switch>
                  <Match when={hit.kind === "chat" && hit}>
                    {(chat) => <ChatRowV2 row={props.known(chat().conversation)} context={props.context} />}
                  </Match>
                  <Match when={hit.kind === "system" && hit.conversation}>
                    {(conversation) => <ChatRowV2 row={props.known(conversation())} context={props.context} />}
                  </Match>
                  <Match when={hit.kind === "system" && hit}>
                    {(system) => (
                      <Row
                        mark={{ icon: iconName(system().icon), color: CHAT_COLOR }}
                        lines={[system().name, t().systemMembers]}
                        onOpen={() => props.onSystem(system().ref)}
                      />
                    )}
                  </Match>
                  <Match when={hit.kind === "thread" && hit}>
                    {(thread) => (
                      <Row
                        mark={{ icon: threadIcon(thread()), color: CHAT_COLOR }}
                        lines={[thread().thread.name, t().searchThreadIn({ title: thread().conversation.title })]}
                        current={props.active.chatId === thread().conversation.id && props.active.view === thread().thread.id}
                        href={threadHref(thread().conversation.id, thread().thread.id, null, props.basePath)}
                        onNavigate={props.onThread(thread().conversation.id, thread().thread.id)}
                      />
                    )}
                  </Match>
                </Switch>
              )}
            </For>
          </List>
        </Section>
        <Show when={answer()?.result.systemUnavailable || answer()?.result.incomplete}>
          <Notice
            tone={answer()?.result.systemUnavailable ? "bad" : "warn"}
            actions={[{ label: t().retry, onClick: () => props.search.retry() }]}
          >
            {answer()?.result.systemUnavailable ? t().searchSystemUnavailable : t().discussionsIncomplete}
          </Notice>
        </Show>
      </Match>
    </Switch>
  );
}
