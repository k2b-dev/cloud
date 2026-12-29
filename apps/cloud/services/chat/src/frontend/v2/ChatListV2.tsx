import type { DateContext } from "@k2b/stdlib";
import {
  type Action,
  Button,
  Empty,
  Icon,
  Illustration,
  type IllustrationName,
  type MarkProps,
  Menu,
  type MenuEntry,
  Notice,
  type OnNavigate,
  Row,
  useLocale,
  VirtualList,
  type VirtualPaging,
} from "@k2b/ui/v2";
import { type Accessor, createMemo, type JSX, Match, Show, Switch } from "solid-js";
import type { z } from "zod";
import { chatMessages } from "../../messages";
import type { ConversationSchema } from "../../service/contracts";
import { type ChatDeviceNoticeProps, createDeviceNotice } from "../ChatDeviceNotice";
import { channelLine, lastMessageLine, listTime, notificationMarks, sameEntries } from "../chat-format";
import { chatV2Messages } from "./chat-v2-messages";

type Conversation = z.infer<typeof ConversationSchema>;

/** The colour of Chat, the app that owns channels and the chats' own symbols: the page's app colour token. */
export const CHAT_COLOR = "var(--k2-app)";

/** A Tabler class of v1 ("ti ti-speakerphone") as the name v2 takes ("speakerphone"). */
export const iconName = (icon: string) => icon.replace(/^ti ti-/, "");

/** What every chat row needs: where it leads, what is open, and its deeds. */
export type ChatRowsContext = {
  label: string;
  activeId: string | null;
  /** The open chat shows what the page last knew of it: nobody reads it yet, so its row keeps its count. */
  held?: boolean;
  viewerId: string;
  dateConfig: DateContext;
  now: () => Date;
  href: (row: Conversation) => string;
  onNavigate: (row: Conversation) => OnNavigate;
  /** The deeds of one chat, the same behind its "…" and on a right-click or long press. */
  menu: (row: Conversation) => readonly MenuEntry[];
};

/** The one list of chats: its rows in order, the words without any, and the ways to more of them. */
export type ChatListModel = {
  rows: readonly Conversation[];
  /** Shown in place of the rows when there are none and its paging has no more to load. */
  empty?: { text: string; motif: IllustrationName };
  /** The way to more rows at its end, one continuation for the chats' pages and then the discussions'; made once. */
  paging?: VirtualPaging;
  /** Names what the list shows, for its scroll on reload and Back: the panel's or the page's list and its view. */
  restoreKey: string;
  /** A row before the chats in the same form, such as the panel's "This page": the place of the host page. */
  lead?: { title: string; line: string; href: string; onNavigate: OnNavigate };
};

/** The key of the list's `lead`, which no chat ID can be. */
const LEAD = " lead";

/** What a row shows of its unread state: the count, a dot for a chat marked unread without new messages, or nothing. */
const unreadMark = (row: Conversation): number | true | undefined =>
  row.unread > 0 ? row.unread : row.read?.unreadFromSeq != null ? true : undefined;

/** A chat's sign: a person's or a group's initials, a channel's or a place's symbol in Chat's colour. */
const sign = (row: Conversation): { mark?: MarkProps; avatar?: { name: string } } => {
  if (row.kind === "system") return { mark: { icon: iconName(row.icon ?? "ti ti-messages"), color: CHAT_COLOR } };
  if (row.icon) return { mark: { icon: iconName(row.icon), color: CHAT_COLOR } };
  if (row.channel) return { mark: { icon: "speakerphone", color: CHAT_COLOR } };
  return { avatar: { name: row.title } };
};

/**
 * One chat as a row of two lines: its sign, its name with the unread count, its last message and the time. The open
 * chat shows no count while it is being read, as in v1; after "Mark unread" it shows it like any other.
 */
export function ChatRowV2(props: { row: Conversation; context: ChatRowsContext }): JSX.Element {
  const locale = useLocale();
  const t = () => chatMessages.resolve([locale()]).t;
  const row = () => props.row;
  const line = () =>
    row().kind === "system" && !row().lastMessage
      ? t().systemMembers
      : row().channel
        ? channelLine(row(), t())
        : lastMessageLine(row(), props.context.viewerId, locale());
  const marks = () =>
    notificationMarks(
      row(),
      row().id === props.context.activeId && !props.context.held && row().read?.unreadFromSeq == null ? undefined : unreadMark(row()),
    );
  const count = (): string | undefined => {
    if (row().summaryCursor != null || row().incomplete) return row().unread > 0 ? `${row().unread}+` : "…";
    const mark = marks();
    return typeof mark.unread === "number" ? `${mark.mention ? "@" : ""}${mark.unread.toLocaleString(locale())}` : undefined;
  };
  const menu = () => props.context.menu(row());
  return (
    <Menu.Context items={menu()}>
      <Row
        mark={sign(row()).mark}
        avatar={sign(row()).avatar}
        // a pinned chat wears a pin on its face's corner (Valentin, v8), nothing beside its name
        badge={row().pinnedRank !== null ? { icon: "pin", label: t().pinnedChats } : undefined}
        lines={[row().title, line()]}
        meta={
          <>
            <Show when={marks().muted}>
              <Icon name="bell-off" label={t().notificationsOffMark} />
            </Show>
            {count()}
          </>
        }
        unread={marks().unread !== undefined && !marks().muted}
        current={row().id === props.context.activeId}
        time={listTime(row().lastActivityAt, props.context.now(), { ...props.context.dateConfig, locale: locale() })}
        href={props.context.href(row())}
        onNavigate={props.context.onNavigate(row())}
        // the "…" shows on hover and focus only, so the list carries none on each row; on the phone a long press on
        // the row (Menu.Context, also with VoiceOver) opens the same menu
        end={<Menu label={t().chatActions({ title: row().title })} items={menu()} />}
        endOnHover
      />
    </Menu.Context>
  );
}

/**
 * Chat's list on v2: one list without headings, the pinned chats on top, then the chats and channels by their last
 * activity, then the discussions about places. It has no end: only the rows in sight are drawn (`VirtualList`, two
 * lines, 52 px), and its end loads more, the chats first, then the discussions.
 */
export default function ChatListV2(props: { list: Accessor<ChatListModel>; context: ChatRowsContext }): JSX.Element {
  // The list measures again whenever its items change. Opening another chat makes the model anew with the same rows, so
  // the items stay the same array then.
  const items = createMemo<readonly (Conversation | typeof LEAD)[]>(
    () => {
      const lead: (typeof LEAD)[] = props.list().lead ? [LEAD] : [];
      return [...lead, ...props.list().rows];
    },
    [],
    { equals: sameEntries },
  );
  // With no rows yet the list and its end stay, so the next source loads or says that it failed; "none" shows only
  // once every source is read to its end.
  const exhausted = () => {
    const paging = props.list().paging;
    return !paging || (!paging.hasMore() && !paging.loadingMore());
  };
  return (
    <Show
      when={props.list().rows.length > 0 || !exhausted()}
      fallback={
        <>
          <Show when={props.list().lead}>{(lead) => <LeadRow lead={lead()} />}</Show>
          <Show when={props.list().empty}>
            {(empty) => <Empty illustration={<Illustration name={empty().motif} />} text={empty().text} />}
          </Show>
        </>
      }
    >
      {/* `row`: a chat's row stays by its ID while the live list brings its data anew, so it keeps its focus, its open
          menu and its place when its count or last message changes */}
      <VirtualList
        label={props.context.label}
        items={items()}
        rowKey={(item) => (item === LEAD ? LEAD : item.id)}
        restoreKey={props.list().restoreKey}
        lines={2}
        paging={props.list().paging}
        row={(item) => {
          const chat = () => {
            const value = item();
            return value === LEAD ? undefined : value;
          };
          return (
            <Show when={chat()} fallback={<Show when={props.list().lead}>{(lead) => <LeadRow lead={lead()} />}</Show>}>
              {(row) => <ChatRowV2 row={row()} context={props.context} />}
            </Show>
          );
        }}
      />
    </Show>
  );
}

/** The list's first row in the chats' form: the place's sign, its name, and what it says (the panel's "This page"). */
const LeadRow = (props: { lead: NonNullable<ChatListModel["lead"]> }) => (
  <Row
    mark={{ icon: "map-pin", color: CHAT_COLOR }}
    lines={[props.lead.title, props.lead.line]}
    href={props.lead.href}
    onNavigate={props.lead.onNavigate}
  />
);

/**
 * The one line about this device above the chats, as v1 draws it: do not disturb with "End", the offer to turn
 * notifications on (once per device), or that iPhone needs Cloud on the Home Screen.
 */
export function ChatDeviceNoticeV2(props: ChatDeviceNoticeProps): JSX.Element {
  const notice = createDeviceNotice(props);
  const t = notice.t;
  const locale = useLocale();
  const v2 = () => chatV2Messages.resolve([locale()]).t;
  return (
    <Switch>
      <Match when={notice.quiet()}>
        {(state) => (
          <Notice
            tone="note"
            icon="moon"
            actions={
              state().reason === "doNotDisturb"
                ? [{ label: t().endDoNotDisturb, disabled: notice.busy(), onClick: () => void notice.endQuiet() }]
                : undefined
            }
          >
            {notice.quietLine(state())}
          </Notice>
        )}
      </Match>
      <Match when={notice.notice().kind === "ask"}>
        <Notice tone="note" icon="bell" actions={[{ label: t().notNow, disabled: notice.busy(), onClick: notice.notNow }]}>
          <Button variant="text" disabled={notice.busy()} onClick={() => void notice.enable()}>
            {v2().devicePrefix} <u>{v2().deviceAction}</u>
          </Button>
        </Notice>
      </Match>
      <Match when={notice.notice().kind === "home-screen"}>
        <Notice tone="note" icon="device-mobile">
          {t().iphoneHint}
        </Notice>
      </Match>
    </Switch>
  );
}

/**
 * A chat the reader may not see, or one that does not exist: it says so in one sentence (never naming the chat or
 * whether it exists) and leads back to the chats.
 */
export function NoAccessV2(props: { back: { label: string; href: string; onNavigate?: Action["onNavigate"] } }): JSX.Element {
  const locale = useLocale();
  const t = () => chatMessages.resolve([locale()]).t;
  return <Empty illustration={<Illustration name="lock" />} text={t().noAccessDescription} inlineAction={props.back} />;
}
