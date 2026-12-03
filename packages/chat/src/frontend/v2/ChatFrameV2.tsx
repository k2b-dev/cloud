import { V2WorkspaceNavigation } from "@k2b/cloud/ssr/islands";
import {
  type Action,
  Bar,
  Button,
  Canvas,
  Menu,
  type MenuEntry,
  Nav,
  type NavGroup,
  type NavItem,
  Notice,
  Pane,
  type Person,
  RecordHead,
  type RecordId,
  Text,
  useLocale,
  Workspace,
} from "@k2b/ui/v2";
import { type Accessor, createMemo, For, type JSX, Show, untrack } from "solid-js";
import { chatMessages } from "../../messages";
import { chatV2Messages } from "./chat-v2-messages";

/** Chat's own drawing (history and composer, the info) is a column that fills the pane; its history scrolls inside. */
const drawing = { display: "flex", "flex-direction": "column", "min-height": "0", "min-width": "0" } as const;

/** A deed in the head of the open chat: a button, pressed while it is on, turning while it runs. */
export type ChatHeadButton = Action & {
  /** Which deed it is, the same while its words and state change: the head keeps its element, and so its focus. */
  key?: string;
  pressed?: boolean;
  busy?: boolean;
  words?: boolean;
  keep?: boolean;
};

/**
 * The head's deeds by their key: a detail computed anew (the chat renamed live, its state changed) updates a deed's
 * button in place instead of making a new one, so the focus on it stays.
 */
export function HeadButtons(props: {
  buttons: readonly ChatHeadButton[] | undefined;
  /** Reads the deed through the accessor, so its button follows the deed's changes. */
  children: (button: Accessor<ChatHeadButton>) => JSX.Element;
}): JSX.Element {
  const keyOf = (button: ChatHeadButton) => button.key ?? button.label;
  const keys = createMemo(() => (props.buttons ?? []).map(keyOf), undefined, {
    equals: (a, b) => a.length === b.length && a.every((key, index) => key === b[index]),
  });
  return (
    <For each={keys()}>
      {(key) => {
        const button = createMemo<ChatHeadButton>(
          (previous) => props.buttons?.find((each) => keyOf(each) === key) ?? previous,
          props.buttons!.find((each) => keyOf(each) === key)!,
        );
        return props.children(button);
      }}
    </For>
  );
}

/** A line about the list that needs the person: something failed, with its way out. */
export type ChatListNotice = { tone: "bad" | "warn"; text: string; action?: Action };

/** What stands beside the list: an open chat, or one of Chat's pages (For you, channels, a chat's threads). */
export type ChatDetailV2 = {
  /** One detail per chat or page: a new key starts the drawing afresh. */
  key: string;
  label: string;
  /** The open thing's face in the detail's head. */
  head: { name: string; avatar?: Person; kinds?: readonly string[]; ids?: readonly RecordId[] };
  /** The way back to the list on the phone. */
  back: Action;
  /** The way back shows on a wide screen too: a discussion stands in the place of its room's stream. */
  wideBack?: boolean;
  /** The part of the chat that shows, as a choice with words (the threads). */
  picker?: { label: string; name: string; items: readonly MenuEntry[] };
  /** The open part's own deeds (rename, archive a thread), after the picker's choice where the head has no "…". */
  partDeeds?: readonly MenuEntry[];
  /** Unread messages in another part of the chat than the one the picker shows. */
  elsewhereUnread?: boolean;
  buttons?: readonly ChatHeadButton[];
  /** The rest of the deeds behind "…". */
  menu?: readonly MenuEntry[];
  /** A page's own search and filter at the start of the head's end, which the page hands in once it has loaded. */
  tools?: Accessor<JSX.Element | undefined>;
  /** What the pane shows, made once per key. */
  content: () => JSX.Element;
  /** The content is Chat's own drawing (the history and composer), drawn in a `Canvas` that fills the pane; `false` for a page built of v2 parts. */
  drawing?: boolean;
};

export type ChatFrameV2Props = {
  /** The filters (Unread, For you, Discover channels) and the archive at the foot; the chats follow the filters. */
  nav: { label: string; groups: readonly NavGroup[]; foot?: readonly NavItem[] };
  newChat: Action;
  search: { value: string; onInput: (value: string) => void; onKeyDown: (event: KeyboardEvent) => void };
  list: {
    notices: readonly ChatListNotice[];
    content: JSX.Element;
  };
  detail: Accessor<ChatDetailV2 | null>;
  /** The open chat's info beside it, while the address asks for it. */
  info: Accessor<{ close: Action; back: Action; menu: readonly MenuEntry[] } | null>;
  /** The info itself, made once while it stands. */
  infoContent: () => JSX.Element;
};

const HeadButton = (props: { button: ChatHeadButton }) => (
  <Show
    when={props.button.words}
    fallback={
      <Button
        variant="ghost"
        icon={props.button.icon}
        label={props.button.label}
        href={props.button.href}
        onNavigate={props.button.onNavigate}
        onClick={() => props.button.onClick?.()}
        pressed={props.button.pressed}
        keep={props.button.keep}
        busy={props.button.busy}
        disabled={props.button.disabled}
      />
    }
  >
    <Button
      icon={props.button.icon}
      href={props.button.href}
      onNavigate={props.button.onNavigate}
      onClick={() => props.button.onClick?.()}
      pressed={props.button.pressed}
      keep={props.button.keep}
      busy={props.button.busy}
      disabled={props.button.disabled}
    >
      {props.button.label}
    </Button>
  </Show>
);

/**
 * Chat on @k2b/ui v2 in two columns (Valentin, v8): the sidebar holds Chat's name, the search and "New chat", the
 * filters as entries, then the chats themselves, which scroll on their own above the archive; the open chat (or one of
 * Chat's pages) takes the rest, with its info beside it. There is no head bar of its own. On the phone the chats with
 * their search are the page, "New chat" floats, and an open chat is a page of its own with its way back.
 */
export default function ChatFrameV2(props: ChatFrameV2Props): JSX.Element {
  const locale = useLocale();
  const t = () => chatMessages.resolve([locale()]).t;
  const v2 = () => chatV2Messages.resolve([locale()]).t;
  return (
    <>
      <V2WorkspaceNavigation label={props.nav.label} groups={props.nav.groups} foot={props.nav.foot} />
      <Workspace
        sidebarLabel={v2().sidebarWidth}
        // The chats need more room than a few entries; the chat, or its info while open, keeps room to read, and where
        // both do not fit (a tablet), the sidebar becomes a drawer.
        sidebarWidth={{ min: 280, default: 340 }}
        detail={520}
        detailEmpty={{ icon: "messages", text: v2().noneOpen }}
        // On the phone the main action floats over the chats only; in an open chat it would cover the composer.
        primary={props.detail() ? undefined : props.newChat}
        sidebar={
          <Nav
            title={t().appName}
            icon="messages"
            search={{
              label: t().searchChats,
              value: props.search.value,
              onInput: props.search.onInput,
              onKeyDown: props.search.onKeyDown,
            }}
            primary={props.newChat}
            groups={props.nav.groups}
            // the chats are the nav's own rows, the phone's page: the list's notices over the list (or the search's results)
            list={
              <>
                <For each={props.list.notices}>
                  {(notice) => (
                    <Notice tone={notice.tone} actions={notice.action ? [notice.action] : undefined}>
                      {notice.text}
                    </Notice>
                  )}
                </For>
                {props.list.content}
              </>
            }
            phone="page"
            foot={props.nav.foot}
          />
        }
      >
        <Pane.Split>
          <Show when={props.detail()?.key} keyed>
            {(_key) => {
              // The head follows the open chat; the drawing stays for as long as the key does.
              const detail = () => props.detail() ?? fallback;
              const fallback = untrack(() => props.detail())!;
              const content = untrack(() => fallback.content());
              return (
                // While its info is open, the info is the detail: on the phone it is the page and the chat gives way,
                // and beside the chat on a wide screen.
                <Pane
                  detail={!props.info()}
                  // The chat takes the room its info leaves; its history keeps its own reading width inside.
                  label={detail().label}
                  back={detail().back}
                  wideBack={detail().wideBack}
                  head={
                    <Bar
                      start={
                        <RecordHead
                          name={detail().head.name}
                          avatar={detail().head.avatar}
                          kinds={detail().head.kinds}
                          ids={detail().head.ids}
                        />
                      }
                      end={
                        <>
                          {detail().tools?.()}
                          <Show when={detail().picker}>
                            {(picker) => (
                              <Menu label={picker().label} items={picker().items}>
                                {picker().name}
                              </Menu>
                            )}
                          </Show>
                          <HeadButtons buttons={detail().buttons}>{(button) => <HeadButton button={button()} />}</HeadButtons>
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
              // The info is the detail while it is open, the page on the phone with its way back to the chat. On a wide
              // screen it is the chat's context column (`side`): beside the chat where the split holds the chat (counted
              // at 400 px) and the info at its default, so from a split of 800 px; under it where it does not, such as
              // at 1024 px beside the sidebar.
              <Pane
                detail
                side
                label={v2().infoPane}
                width={{ min: 360, default: 400 }}
                back={info().back}
                head={
                  <Bar
                    start={<Text type="lead">{v2().info}</Text>}
                    end={
                      <>
                        <Show when={info().menu.length > 0}>
                          <Menu label={v2().chatActions} items={info().menu} />
                        </Show>
                        <Button variant="ghost" icon="x" label={info().close.label} onClick={() => info().close.onClick?.()} />
                      </>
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
    </>
  );
}
