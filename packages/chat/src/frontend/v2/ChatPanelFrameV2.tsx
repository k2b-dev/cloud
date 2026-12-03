import {
  type Action,
  Bar,
  Button,
  Canvas,
  HeadSearch,
  Menu,
  type MenuEntry,
  Notice,
  Pane,
  Row,
  Text,
  useLocale,
  Workspace,
} from "@k2b/ui/v2";
import { type Accessor, For, type JSX, Show, untrack } from "solid-js";
import { chatMessages } from "../../messages";
import type { ChatDetailV2, ChatFrameV2Props, ChatHeadButton } from "./ChatFrameV2";
import { CHAT_COLOR } from "./ChatListV2";
import { chatV2Messages } from "./chat-v2-messages";

/** Chat's own drawing (history and composer) fills the pane; its history scrolls inside. */
const drawing = { display: "flex", "flex-direction": "column", "min-height": "0", "min-width": "0" } as const;

export type ChatPanelFrameV2Props = Pick<ChatFrameV2Props, "newChat" | "search" | "list" | "detail" | "info" | "infoContent"> & {
  /** What the list shows, as the head's menu: all chats, unread, the archive, the channels to discover, read all. */
  view: { label: string; items: readonly MenuEntry[] };
  /** Mentions and replies to the reader, with their count. */
  forYou: Action & { count?: number };
  /** The discussion about the host page's place, first in the list. */
  here: Accessor<{ title: string; line: string; href: string; onNavigate: Action["onNavigate"] } | null>;
};

/** A deed of the open chat's head: the panel is narrow, so it is an icon with its name as the hint. */
const HeadButton = (props: { button: ChatHeadButton }) => (
  <Button
    variant="ghost"
    icon={props.button.icon}
    label={props.button.label}
    href={props.button.href}
    onNavigate={props.button.onNavigate}
    onClick={() => props.button.onClick?.()}
    pressed={props.button.pressed}
    busy={props.button.busy}
    disabled={props.button.disabled}
  />
);

/**
 * Chat in Cloud's side panel on @k2b/ui v2 (approved mockup cloud-dev/chat-panel-v2 v5–v7). The panel is a narrow
 * column, so it has no sidebar and shows one pane at a time: the list of chats, or an open chat, or its info. Each pane
 * has one plain head line; an open one has its way back at the start of that line, so the history starts right under
 * it. The list's head holds what the full page's sidebar holds: the view (all, unread, archive, channels), "For you",
 * the search and "New chat". The discussion about the host page's place stands first in the list.
 */
export default function ChatPanelFrameV2(props: ChatPanelFrameV2Props): JSX.Element {
  const locale = useLocale();
  const t = () => chatMessages.resolve([locale()]).t;
  const v2 = () => chatV2Messages.resolve([locale()]).t;
  const back = (action: Action) => (
    <Button
      variant="ghost"
      icon="chevron-left"
      label={action.label}
      href={action.href}
      onNavigate={action.onNavigate}
      onClick={action.onClick}
    />
  );
  return (
    <Workspace>
      <Pane.Split>
        <Pane
          label={t().chats}
          head={
            <Bar
              start={
                <Menu label={t().filterChats} items={props.view.items}>
                  {props.view.label}
                </Menu>
              }
              end={
                <>
                  <Button
                    variant="ghost"
                    icon="at"
                    label={props.forYou.count ? `${props.forYou.label} · ${props.forYou.count}` : props.forYou.label}
                    href={props.forYou.href}
                    onNavigate={props.forYou.onNavigate}
                  />
                  <HeadSearch
                    label={t().searchChats}
                    value={props.search.value}
                    onInput={props.search.onInput}
                    onKeyDown={props.search.onKeyDown}
                  />
                  <Button variant="ghost" icon={props.newChat.icon} label={props.newChat.label} onClick={() => props.newChat.onClick?.()} />
                </>
              }
            />
          }
        >
          <For each={props.list.notices}>
            {(notice) => (
              <Notice tone={notice.tone} actions={notice.action ? [notice.action] : undefined}>
                {notice.text}
              </Notice>
            )}
          </For>
          <Show when={props.here()}>
            {(here) => (
              <Row
                mark={{ icon: "map-pin", color: CHAT_COLOR }}
                lines={[here().title, `${v2().thisPage} · ${here().line}`]}
                href={here().href}
                onNavigate={here().onNavigate}
              />
            )}
          </Show>
          {props.list.content}
        </Pane>
        <Show when={props.detail() && !props.info() ? props.detail()?.key : undefined} keyed>
          {(_key) => {
            const fallback = untrack(() => props.detail())!;
            const detail = (): ChatDetailV2 => props.detail() ?? fallback;
            const content = untrack(() => fallback.content());
            return (
              <Pane
                detail
                label={detail().label}
                head={
                  <Bar
                    start={
                      <>
                        {back(detail().back)}
                        <Text weight="strong" title={detail().head.name}>
                          {detail().head.name}
                        </Text>
                        <Show when={detail().head.kinds?.[0]}>{(kind) => <Text type="meta">{kind()}</Text>}</Show>
                        <Show when={detail().picker}>
                          {(picker) => (
                            <Menu label={picker().label} items={picker().items}>
                              {picker().name}
                            </Menu>
                          )}
                        </Show>
                      </>
                    }
                    end={
                      <>
                        {detail().tools?.()}
                        <For each={detail().buttons}>{(button) => <HeadButton button={button} />}</For>
                        <Show when={detail().menu?.length}>
                          <Menu label={v2().chatActions} items={detail().menu ?? []} />
                        </Show>
                      </>
                    }
                  />
                }
              >
                <Show when={fallback.drawing !== false} fallback={content}>
                  <Canvas label={detail().label} height="fill">
                    <div style={drawing}>{content}</div>
                  </Canvas>
                </Show>
              </Pane>
            );
          }}
        </Show>
        <Show when={props.detail() ? props.info() : null}>
          {(info) => (
            <Pane
              detail
              label={v2().infoPane}
              head={
                <Bar
                  start={
                    <>
                      {back(info().back)}
                      <Text weight="strong">{v2().info}</Text>
                      <Text type="meta">{props.detail()?.head.name}</Text>
                    </>
                  }
                  end={
                    <Show when={info().menu.length > 0}>
                      <Menu label={v2().chatActions} items={info().menu} />
                    </Show>
                  }
                />
              }
            >
              {props.infoContent()}
            </Pane>
          )}
        </Show>
      </Pane.Split>
    </Workspace>
  );
}
