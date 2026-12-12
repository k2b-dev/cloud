import type { LinkNavigateEvent } from "@k2b/ssr/nav";
import type { DateContext } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import {
  type Action,
  Avatar,
  Band,
  Button,
  Chip,
  Empty,
  Failed,
  Hit,
  Icon,
  Illustration,
  List,
  Menu,
  type MenuEntry,
  Notice,
  Row,
  Text,
} from "@k2b/ui/v2";
import { For, type JSX, Match, Show, Switch } from "solid-js";
import type { MailListError, MailListItem } from "../../../service/workspace";
import { mailRowSnoozeDay, mailRowSuggestedBy } from "../MailConversationRow";
import { mailConversationListMessages } from "../mail-conversation-list-messages";
import { mailConversationUiMessages } from "../mail-conversation-ui-messages";
import { buildMailSearchClearHref, buildMailSelectionHref, isMailListItemActive, mailRouteUrl } from "../mail-navigation";
import type { MailV2Text } from "./mail-v2-messages";
import { mailV2RowTime } from "./mail-v2-time";

/**
 * What the list is when it holds nothing: all mail of the mailbox (no folder) or its inbox, both with the new message
 * the floating button repeats when the person may write; another folder, a view, or a search or filter without a match.
 * A search clears itself here only when the list's head row does not offer it already (`reset`): one way out, not two.
 */
export type MailListEmpty =
  | { kind: "all" | "inbox"; compose?: Action & { floats?: boolean }; done?: { today: number; automated: number } }
  | { kind: "folder"; role: string | null }
  | { kind: "view" }
  | { kind: "search"; query: string; reset: boolean };

/** A line's words with each searched word marked where it stands, in any case (mail v3, V6). */
const marked = (text: string, words: readonly string[]): JSX.Element => {
  if (words.length === 0) return text;
  const pattern = new RegExp(`(${words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi");
  const parts = text.split(pattern);
  return parts.length === 1 ? text : <>{parts.map((part, at) => (at % 2 === 1 ? <Hit>{part}</Hit> : part))}</>;
};

/**
 * The conversation list of Mail's v2: one `Row` of three lines per conversation, as in the mockup. Each row is
 * a real link to its conversation, which a plain click opens in place (`onOpen`).
 */
export default function MailListV2(props: {
  items: readonly MailListItem[];
  requestPath: string;
  selectedConversationId: string | null;
  selectedMessageId: string | null;
  dateConfig: DateContext;
  error: MailListError | null;
  /** What the list is when it holds nothing; it picks the picture and the words of the empty list. */
  empty: MailListEmpty;
  nextCursor: string | null | undefined;
  assigneeNames: (userIds: readonly string[]) => string[];
  text: MailV2Text;
  label: string;
  /**
   * Rows that can be chosen: each row's box in the place of its lead, under the pointer and the keyboard's focus, and on
   * every row while `active` (a selection is under way). `range` is a choice with Shift.
   */
  /** The words a search looked for: each row marks them where they stand in its subject and preview (mail v3, V6). */
  hits?: readonly string[];
  selection?: { active: boolean; selected: (item: MailListItem) => boolean; toggle: (item: MailListItem, range: boolean) => void };
  /** The conversation's menu (v1's row menu), on a right click, a long press or Shift+F10 on the row; empty for none. */
  menu?: (item: MailListItem) => MenuEntry[];
  /** A plain click on a row opens its conversation in place; the row stays a link for a new tab. */
  onOpen: (nav: LinkNavigateEvent, item: MailListItem) => void | Promise<void>;
  onRetry: () => void;
  onLoadMore: () => void;
}) {
  const locale = useLocale();
  const t = () => mailConversationUiMessages.resolve([locale()]).t;
  const listText = () => mailConversationListMessages.resolve([locale()]).t;
  // The server names what failed; the list says it in words. A search that is not valid cannot succeed again: its way
  // out is clearing the search, not trying again.
  const errorText = (error: MailListError) =>
    error === "invalid_search" ? listText().invalidSearch : error === "search_failed" ? listText().searchFailed : listText().loadFailed;
  const errorAction = (error: MailListError) =>
    error === "invalid_search"
      ? { label: listText().clearSearch, href: buildMailSearchClearHref(requestUrl()) }
      : { label: props.text.retry, onClick: props.onRetry };
  const requestUrl = () => mailRouteUrl(props.requestPath);
  // The empty list fills its column: a picture of the place, a title and one way out (the spot illustrations' rule).
  const emptyList = () => (
    <Switch>
      <Match when={(props.empty.kind === "inbox" || props.empty.kind === "all") && props.empty}>
        {(start) => (
          <Empty
            illustration={<Illustration name="inbox" />}
            // the empty inbox says what was done today, once (cloud-dev/mail-v3-study v3, V7); with nothing done today it
            // says only that it is empty
            title={
              start().done?.today ? props.text.allDone : start().kind === "inbox" ? props.text.emptyInboxTitle : props.text.emptyAllTitle
            }
            text={
              start().done?.today
                ? props.text.allDoneToday({ done: start().done!.today, automated: start().done!.automated })
                : start().kind === "inbox"
                  ? props.text.emptyInbox
                  : props.text.emptyAll
            }
            action={start().compose}
          />
        )}
      </Match>
      <Match when={props.empty.kind === "folder" && props.empty}>
        {(folder) => (
          <Empty
            illustration={<Illustration name="folder" />}
            title={props.text.emptyFolderTitle}
            text={props.text.emptyFolder({ role: folder().role ?? "other" })}
          />
        )}
      </Match>
      <Match when={props.empty.kind === "view"}>
        <Empty illustration={<Illustration name="inbox" />} title={props.text.empty} text={props.text.emptyView} />
      </Match>
      <Match when={props.empty.kind === "search" && props.empty}>
        {(search) => (
          <Empty
            illustration={<Illustration name="search" />}
            title={search().query ? props.text.noResultsFor({ query: search().query }) : props.text.noResults}
            text={search().query ? props.text.noResultsQuery : props.text.noResultsFilter}
            action={search().reset ? { label: listText().clearSearch, icon: "x", href: buildMailSearchClearHref(requestUrl()) } : undefined}
          />
        )}
      </Match>
    </Switch>
  );
  const sender = (item: MailListItem) => item.participantLabels[0] || item.participantSummary || t().unknownSender;
  const snoozeDay = (item: MailListItem) =>
    item.snoozedUntil && Date.parse(item.snoozedUntil) > Date.now()
      ? mailRowSnoozeDay(item.snoozedUntil, new Date(), locale(), props.dateConfig.timeZone)
      : null;

  const marks = (item: MailListItem) => {
    const tag = item.localTags[0];
    const assignee = props.assigneeNames(item.assigneeUserIds)[0];
    const drafted = item.drafts.count > 0;
    const suggested = drafted && mailRowSuggestedBy(item.drafts) !== null;
    const parts = [
      item.workStatus === "waiting" ? props.text.waiting : null,
      tag ? (
        <Chip tag color={tag.color}>
          {tag.name}
        </Chip>
      ) : null,
      snoozeDay(item) ? (
        <>
          <Icon name="clock" />
          {t().snoozedUntilDay({ day: snoozeDay(item)! })}
        </>
      ) : null,
      drafted ? (
        suggested ? (
          <Text tone="ai">
            <Icon name="sparkles" /> {t().suggestionMark}
          </Text>
        ) : (
          <Text tone="draft">{props.text.draft}</Text>
        )
      ) : null,
      item.attachmentCount ? <Icon name="paperclip" label={t().attachmentCount({ count: item.attachmentCount })} /> : null,
      item.kept ? <Icon name="lock" label={t().keptConversation} /> : null,
      assignee ? <Avatar name={assignee} /> : null,
    ].filter((part) => part !== null);
    return parts.length > 0 ? <>{parts}</> : undefined;
  };

  return (
    <>
      {/* A failed refresh keeps the rows it has and says so above them; without rows the failure takes their place. */}
      <Show when={props.items.length > 0 || props.error === "invalid_search" ? props.error : null}>
        {(error) => (
          <Notice tone="bad" actions={[errorAction(error())]}>
            {errorText(error())}
          </Notice>
        )}
      </Show>
      <Show
        when={props.items.length > 0}
        fallback={
          <Show when={props.error} fallback={emptyList()}>
            {(error) => (
              <Show when={error() !== "invalid_search"}>
                <Failed
                  illustration={<Illustration name="error" />}
                  title={props.text.listFailedTitle}
                  text={errorText(error())}
                  onRetry={props.onRetry}
                />
              </Show>
            )}
          </Show>
        }
      >
        <List label={props.label}>
          <For each={props.items}>
            {(item) => {
              const entries = () => props.menu?.(item) ?? [];
              const row = () => (
                <Row
                  href={buildMailSelectionHref(requestUrl(), item)}
                  onNavigate={(nav) => props.onOpen(nav, item)}
                  // the mockup's rows with a face: who wrote, in their colour (PORT, mailbox screen)
                  avatar={{ name: sender(item) }}
                  lines={[
                    sender(item),
                    marked(item.subject || t().noSubject, props.hits ?? []),
                    item.attachmentMatch?.filename
                      ? marked(item.attachmentMatch.filename, props.hits ?? [])
                      : item.preview
                        ? marked(item.preview, props.hits ?? [])
                        : " ",
                  ]}
                  meta={item.selectionKind === "conversation" && item.messageCount > 1 ? String(item.messageCount) : undefined}
                  time={mailV2RowTime(item.latestMessageAt, props.dateConfig)}
                  unread={item.unread}
                  current={isMailListItemActive(item, props.selectedConversationId, props.selectedMessageId)}
                  select={
                    props.selection && item.conversationId
                      ? {
                          selected: props.selection.selected(item),
                          active: props.selection.active,
                          onChange: (_selected, how) => props.selection?.toggle(item, how.range),
                        }
                      : undefined
                  }
                  marks={marks(item)}
                />
              );
              // A right click, a long press, Shift+F10 or the context menu key open the menu on the row. Its "…" at the end
              // waits for the Row primitive: an end makes a row of three lines grow from 72 to 80 px (reported to TI).
              return (
                <Show when={entries().length > 0} fallback={row()}>
                  <Menu.Context items={entries()} title={item.subject || t().noSubject} label={sender(item)}>
                    {row()}
                  </Menu.Context>
                </Show>
              );
            }}
          </For>
        </List>
      </Show>
      <Show when={props.nextCursor}>
        <Band>
          <Button variant="text" onClick={() => props.onLoadMore()}>
            {props.text.loadMore}
          </Button>
        </Band>
      </Show>
    </>
  );
}
