import {
  type Action,
  Bar,
  Button,
  Canvas,
  Dot,
  HeadSearch,
  Menu,
  type MenuEntry,
  Notice,
  Pane,
  RecordHead,
  Row,
  Text,
  useLocale,
  Workspace,
} from "@k2b/ui/v2";
import { type Accessor, createEffect, For, type JSX, on, onCleanup, onMount, Show, untrack } from "solid-js";
import { chatMessages } from "../../messages";
import { type ChatDetailV2, type ChatFrameV2Props, type ChatHeadButton, HeadButtons } from "./ChatFrameV2";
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
  // One element for the pane's life: a detail computed anew (its chat loaded) changes the way back's words and address,
  // never the link that holds the focus.
  const back = (action: Accessor<Action>) => (
    <Button
      variant="ghost"
      icon="chevron-left"
      label={action().label}
      href={action().href}
      onNavigate={action().onNavigate}
      onClick={action().onClick}
    />
  );
  // One pane at a time: the list, an open chat, or its info, each deeper than the one before.
  const front = () => (props.detail() ? (props.info() ? "info" : `chat:${props.detail()!.key}`) : "list");
  const depth = (pane: string) => (pane === "list" ? 0 : pane === "info" ? 2 : 1);
  const frontPane = () =>
    document.querySelector<HTMLElement>('[data-k2-part="Pane"][data-detail]') ??
    document.querySelector<HTMLElement>('[data-k2-part="Pane"]');
  /** The pane's way back: the first control of its head's line. */
  const wayBack = (pane: HTMLElement | null) => pane?.querySelector<HTMLElement>('[data-slot="head"] :is(a[href], button)') ?? null;
  // The focus follows the pane in front: opening one moves it to the new pane's way back, going back returns it to
  // what opened that pane, found again by its address or name where the list drew it anew.
  type Opener = { element: HTMLElement | null; href: string | null; label: string | null };
  const openers: Opener[] = [];
  const describe = (element: HTMLElement | null): Opener => ({
    element,
    href: element?.getAttribute("href") ?? null,
    label: element?.getAttribute("aria-label") ?? null,
  });
  // The pane in front may replace the one that held the focus before this runs (Info takes the chat's place), so the
  // last focused control is kept as it was.
  let lastFocused: Opener = describe(null);
  onMount(() => {
    const track = (event: FocusEvent) => {
      if (event.target instanceof HTMLElement) lastFocused = describe(event.target);
    };
    document.addEventListener("focusin", track);
    onCleanup(() => document.removeEventListener("focusin", track));
  });
  createEffect(
    on(front, (next, previous) => {
      if (previous === undefined || next === previous) return;
      const active =
        document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
      // a pane in front draws its head in the same frame, or a few frames later (a chat after its loading state)
      // Only a panel that holds the focus moves it: while the person works in the host page (or another window), a
      // pane that comes to the front by itself (a live follow, a late load) leaves their focus where it is (#5339).
      const settle = (place: (pane: HTMLElement | null) => boolean, frames = 10) =>
        requestAnimationFrame(() => {
          if (front() !== next || !document.hasFocus()) return;
          if (!place(frontPane()) && frames > 0) settle(place, frames - 1);
        });
      /** Moves a focus left behind (on the page, or out of sight) to the pane's way back; a pane's own focus stays. */
      const lead = (pane: HTMLElement | null) => {
        const now = document.activeElement;
        if (pane?.contains(now) && now instanceof HTMLElement && now.checkVisibility()) return true;
        const back = wayBack(pane);
        back?.focus({ preventScroll: true });
        return back !== null && document.activeElement === back;
      };
      if (depth(next) > depth(previous)) {
        openers.push(active ? describe(active) : lastFocused);
        settle(lead);
        return;
      }
      // the same depth: a chat's loading state gives way to the chat, which takes over the focus it held
      if (depth(next) === depth(previous)) {
        settle(lead);
        return;
      }
      const opener = depth(next) === 0 ? openers.splice(0).at(0) : openers.pop();
      const shown = (element: HTMLElement | null | undefined) => (element?.isConnected && element.checkVisibility() ? element : null);
      const find = (pane: HTMLElement | null) =>
        shown(opener?.element) ??
        shown(opener?.href ? pane?.querySelector<HTMLElement>(`a[href="${CSS.escape(opener.href)}"]`) : null) ??
        shown(opener?.label ? pane?.querySelector<HTMLElement>(`[aria-label="${CSS.escape(opener.label)}"]`) : null);
      // what opened the pane, once the pane in front drew it; when it is gone for good, the pane's way back
      const restore = (frames: number) =>
        requestAnimationFrame(() => {
          if (front() !== next || !document.hasFocus()) return;
          const pane = frontPane();
          const again = find(pane);
          if (again) again.focus({ preventScroll: true });
          else if (frames > 0) restore(frames - 1);
          else wayBack(pane)?.focus({ preventScroll: true });
        });
      restore(10);
    }),
  );
  // Escape on an open chat or its info goes back one pane; on the list it is left to the panel, which closes.
  onMount(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || front() === "list") return;
      // an open menu, popover or dialog takes its own Escape first
      if (document.querySelector(":popover-open, dialog[open]")) return;
      const back = wayBack(frontPane());
      if (!back) return;
      event.preventDefault();
      back.click();
    };
    document.addEventListener("keydown", escape);
    onCleanup(() => document.removeEventListener("keydown", escape));
  });
  return (
    <Workspace>
      <Pane.Split>
        <Pane
          label={t().chats}
          head={
            <Bar
              start={
                <Menu variant="text" label={t().filterChats} items={props.view.items}>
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
                        {back(() => detail().back)}
                        {/* the narrow head (approved mockup v5): the name in a row's size, the picker right beside it */}
                        <RecordHead
                          compact
                          name={detail().head.name}
                          kinds={detail().head.kinds}
                          switcher={
                            <Show when={detail().picker}>
                              {(picker) => (
                                <Menu
                                  variant="text"
                                  label={picker().label}
                                  items={detail().partDeeds ? [...picker().items, "separator", ...detail().partDeeds!] : picker().items}
                                >
                                  {picker().name}
                                  <Show when={detail().elsewhereUnread}>
                                    <Dot status="app" label={v2().unreadElsewhere} />
                                  </Show>
                                </Menu>
                              )}
                            </Show>
                          }
                        />
                      </>
                    }
                    end={
                      <>
                        {detail().tools?.()}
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
            <Pane
              detail
              label={v2().infoPane}
              head={
                <Bar
                  start={
                    <>
                      {back(() => info().back)}
                      {/* the info of a chat names that chat quietly after its own name (approved mockup v5) */}
                      <RecordHead compact name={v2().info} switcher={<Text type="meta">{props.detail()?.head.name}</Text>} />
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
