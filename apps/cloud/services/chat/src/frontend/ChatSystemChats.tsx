import type { LinkNavigateEvent } from "@k2b/ssr/nav";
import { AppWorkspace, Button, InlineGuidance, Placeholder, useLocale } from "@k2b/ui";
import { createEffect, createMemo, on, Show } from "solid-js";
import { chatMessages } from "../messages";
import ChatList, { IncompleteUnread } from "./ChatList";
import type { createSystemChatList } from "./system-chats";

export default function ChatSystemChats(props: {
  state: ReturnType<typeof createSystemChatList>;
  list: Omit<Parameters<typeof ChatList>[0], "rows" | "hasMore" | "onMore">;
  current: Parameters<typeof ChatList>[0]["rows"][number] | null;
  updates: Parameters<typeof ChatList>[0]["rows"];
  unavailableId: string | null;
  expanded: boolean;
  onExpanded: (open: boolean) => void;
  onOpen: (id: string, navigation: LinkNavigateEvent) => void | Promise<void>;
}) {
  const locale = useLocale();
  const t = () => chatMessages.resolve([locale()]).t;
  // The chat's record is replaced on every update; a section the reader closed opens again only for another chat.
  const currentId = createMemo(() => (props.current?.kind === "system" ? props.current.id : null));
  createEffect(
    on(currentId, (id) => {
      if (id) props.onExpanded(true);
    }),
  );
  const rows = createMemo(() => {
    const rows = new Map(props.updates.filter((row) => row.kind === "system").map((row) => [row.id, row]));
    const current = props.current;
    if (current?.kind === "system") rows.set(current.id, current);
    if (props.unavailableId) rows.delete(props.unavailableId);
    return [...rows.values()];
  });
  /** A failed or partial load says so with a retry, also before any discussion is known. */
  const trouble = () =>
    props.state.status() === "failed" || (props.state.status() === "ready" && Boolean(props.state.page()?.skipped.length));
  // Without known discussions, trouble opens the section, so its notice and retry are seen.
  const troubled = createMemo(() => trouble() && rows().length === 0);
  createEffect(
    on(troubled, (failed) => {
      if (failed) props.onExpanded(true);
    }),
  );
  // While discovery has more pages, it is not known yet that there are none.
  const hasMore = () => Object.values(props.state.page()?.cursors ?? {}).some(Boolean);
  const unread = () => rows().reduce((sum, row) => sum + row.unread, 0);
  const incomplete = () => rows().some((row) => row.summaryCursor != null || row.incomplete);
  // Without discussions the section is gone, without a placeholder; trouble stays visible with its retry, and so does
  // a discovery with more pages to read.
  return (
    <Show when={rows().length > 0 || trouble() || hasMore()}>
      <AppWorkspace.SidebarSection
        class={`chat-system-chats${unread() === 0 && !incomplete() ? " chat-system-chats--read" : ""}`}
        title={t().systemChats}
        count={incomplete() ? undefined : unread()}
        actions={
          <Show when={incomplete()}>
            <IncompleteUnread count={unread()} />
          </Show>
        }
        collapsible
        open={props.expanded}
        onOpenChange={props.onExpanded}
      >
        <Show when={props.expanded}>
          <ChatList system {...props.list} rows={rows()} onOpen={props.onOpen} hasMore={false} onMore={() => {}} />
          <Show when={props.state.status() === "failed"}>
            <Placeholder
              variant="inline"
              state="error"
              description={t().systemChatsFailed}
              inlineAction={{ label: t().retry, onClick: () => void props.state.load(props.state.more()) }}
            />
          </Show>
          <Show when={props.state.status() === "ready" && props.state.page()?.skipped.length}>
            <InlineGuidance tone="warning" role="status">
              {t().systemChatsPartial}{" "}
              <Button variant="text" size="xs" onClick={() => void props.state.load(false)}>
                {t().retry}
              </Button>
            </InlineGuidance>
          </Show>
          <Show when={hasMore()}>
            <Button variant="ghost" size="sm" loading={props.state.status() === "loading"} onClick={() => void props.state.load(true)}>
              {t().showMoreChats}
            </Button>
          </Show>
        </Show>
      </AppWorkspace.SidebarSection>
    </Show>
  );
}
