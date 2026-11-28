import type { DateContext } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import { Band, Button, Empty, Failed, Icon, List, Loading, Menu, Notice, Row, Section, Text } from "@k2b/ui/v2";
import { type Accessor, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { isMailActivityKind, MAIL_ACTIVITY_KINDS, type MailActivityKind } from "../../../mail-activity-kinds";
import { EMPTY_MAIL_EVENTS_FILTER, type MailEventsFilter, mailEventsFiltered, mailEventsHref } from "../../../mail-events-route";
import type { LocalTag } from "../../../service/local-tags";
import type { MailEventsPage } from "../../../service/workspace";
import type { MailEventsFeedState } from "../MailEventsFeed";
import { mailEventsMessages } from "../mail-events-messages";
import { type PresentedMailEvent, presentMailEvents } from "../mail-events-presentation";
import type { MailV2Text } from "./mail-v2-messages";

const cloudAvatarSource = (userId: string | null, avatarHash: string | null): string | undefined =>
  userId && avatarHash ? `/api/accounts/users/${encodeURIComponent(userId)}/avatar?rev=${encodeURIComponent(avatarHash)}` : undefined;

type MailEventsFilterProps = {
  requestPath: string;
  filter: MailEventsFilter;
  page: MailEventsPage | null;
  currentUserId: string;
  onOpenHref: (href: string) => void;
};

/** The words of the feed's filter: each kind, and the people the person filter offers. */
const createMailEventsFilterText = (props: Pick<MailEventsFilterProps, "filter" | "page" | "currentUserId">) => {
  const locale = useLocale();
  const t = createMemo(() => mailEventsMessages.resolve([locale()]).t);
  const kindLabel = (kind: MailActivityKind) =>
    ({
      assignment: t().kindAssignment,
      sent: t().kindSent,
      draft: t().kindDraft,
      status: t().kindStatus,
      comment: t().kindComment,
      automation: t().kindAutomation,
    })[kind];
  // The chosen person keeps a name even when this page lists no event of theirs.
  const people = () => {
    const listed = (props.page?.people ?? []).map((person) => ({
      value: person.id,
      label: person.id === props.currentUserId ? `${person.displayName} (${t().you})` : person.displayName,
    }));
    const actorId = props.filter.actorId;
    if (!actorId || listed.some((person) => person.value === actorId)) return listed;
    const name = props.page?.items.find((item) => item.actor.id === actorId)?.actor.displayName ?? t().person;
    return [...listed, { value: actorId, label: name }];
  };
  const personLabel = () => people().find((person) => person.value === props.filter.actorId)?.label ?? t().person;
  /** The filters that are set, in words: the kind, the person, "Betrifft mich". */
  const words = () => [
    ...(props.filter.kind ? [kindLabel(props.filter.kind)] : []),
    ...(props.filter.actorId ? [personLabel()] : []),
    ...(props.filter.mine ? [t().concernsMe] : []),
  ];
  return { t, kindLabel, people, personLabel, words };
};

/**
 * The statement of the Events status row: "Ereignisse", or what the feed is narrowed to ("Gesendet · Mira Schulz").
 * The view tab already names Events, and in the narrow list column only the filter's words fit beside its symbols; the
 * row keeps its whole statement as a hint.
 */
export const createMailEventsLead = (props: Pick<MailEventsFilterProps, "filter" | "page" | "currentUserId">) => {
  const { words } = createMailEventsFilterText(props);
  return (title: string) => (words().length > 0 ? words().join(" · ") : title);
};

/**
 * The filters of the Events feed in its status row: the kind, the person, "Betrifft mich" and the way back. Each one
 * changes the route (`mailEventsHref`), which the workspace loads; nothing is filtered here.
 */
export function MailEventsFiltersV2(props: MailEventsFilterProps) {
  const { t, kindLabel, people, personLabel } = createMailEventsFilterText(props);
  const set = (change: Partial<MailEventsFilter>) =>
    props.onOpenHref(mailEventsHref(props.requestPath, { filter: { ...props.filter, ...change } }));
  // "Alle" is the empty value: choosing it takes the filter away
  const ALL = "";
  return (
    <>
      {/* the list's column is narrow: each filter is its symbol, its value its name and hint ("Art: Gesendet"); the
          status row's statement names what is set */}
      <Menu
        // a set filter is framed, the bare symbols are not (a menu has no pressed state yet; see the PR)
        variant={props.filter.kind ? "secondary" : "ghost"}
        icon="filter"
        label={props.filter.kind ? t().kindValue({ kind: kindLabel(props.filter.kind) }) : t().kind}
        items={[
          {
            title: t().kind,
            choice: props.filter.kind ?? ALL,
            onChoose: (value) => set({ kind: isMailActivityKind(value) ? value : null }),
            items: [{ label: t().allKinds, value: ALL }, ...MAIL_ACTIVITY_KINDS.map((kind) => ({ label: kindLabel(kind), value: kind }))],
          },
        ]}
      />
      <Menu
        variant={props.filter.actorId ? "secondary" : "ghost"}
        icon="user"
        label={props.filter.actorId ? personLabel() : t().person}
        items={[
          {
            title: t().person,
            choice: props.filter.actorId ?? ALL,
            onChoose: (value) => set({ actorId: value || null }),
            items: [{ label: t().person, value: ALL }, ...people()],
          },
        ]}
      />
      <Button
        variant={props.filter.mine ? "secondary" : "ghost"}
        icon="at"
        pressed={props.filter.mine}
        onClick={() => set({ mine: !props.filter.mine })}
      >
        {t().concernsMe}
      </Button>
      <Show when={mailEventsFiltered(props.filter)}>
        <Button
          variant="text"
          icon="filter-off"
          onClick={() => props.onOpenHref(mailEventsHref(props.requestPath, { filter: EMPTY_MAIL_EVENTS_FILTER }))}
        >
          {t().reset}
        </Button>
      </Show>
    </>
  );
}

/**
 * The mailbox's Events on UI v2: who assigned, sent, drafted, completed, commented, and what automations did, newest
 * first, one section per day. The pages are the workspace's feed (`createMailEventsFeed`, shared with v1), so opening a
 * conversation beside the feed keeps what was loaded; older days come with "Weitere laden".
 */
export default function MailEventsListV2(props: {
  requestPath: string;
  feed: MailEventsFeedState;
  page: MailEventsPage | null;
  filter: MailEventsFilter;
  error: string | null;
  loading: boolean;
  selectedConversationId: string | null;
  currentUserId: string;
  dateConfig: DateContext;
  /** The server's clock for the first render; one clock then updates every day heading. */
  now?: string;
  localTags: readonly LocalTag[];
  text: MailV2Text;
  onOpenHref: (href: string) => void;
  onOpenConversation: (href: string, conversationId: string, subject: string) => void;
  onRetry: () => void;
}) {
  const locale = useLocale();
  const t = createMemo(() => mailEventsMessages.resolve([locale()]).t);
  const [now, setNow] = createSignal(props.now ? new Date(props.now) : new Date());
  onMount(() => {
    setNow(new Date());
    const timer = setInterval(() => setNow(new Date()), 60_000);
    onCleanup(() => clearInterval(timer));
  });
  const pages = () => props.feed.pages();
  // The feed in the shape of `List`'s items (`items`, `rowKey`, `row`, `group`, #4211): with the virtualized List on
  // main the sections below become one `<List items rowKey row group>`, which keeps only the rows in view.
  const rowKey = (row: PresentedMailEvent) => row.event.id;
  const group = (row: PresentedMailEvent) => ({ key: row.day, label: row.day });
  // A refresh presents every event again; an unchanged one keeps its object, so its row keeps its element and focus.
  let shown = new Map<string, { json: string; row: PresentedMailEvent }>();
  const rows = createMemo(() => {
    const next = new Map<string, { json: string; row: PresentedMailEvent }>();
    const presented = presentMailEvents(pages()?.items ?? [], {
      locale: locale(),
      currentUserId: props.currentUserId,
      dateConfig: props.dateConfig,
      now: now(),
      tagName: (id) => props.localTags.find((tag) => tag.id === id)?.name,
    }).map((row) => {
      const json = JSON.stringify(row);
      const before = shown.get(rowKey(row));
      const kept = before?.json === json ? before.row : row;
      next.set(rowKey(row), { json, row: kept });
      return kept;
    });
    shown = next;
    return presented;
  });
  // until then: one section per day, in the feed's order (newest first)
  const days = createMemo(() => {
    const groups: { key: string; label: string; rows: PresentedMailEvent[] }[] = [];
    for (const row of rows()) {
      const last = groups.at(-1);
      const day = group(row);
      if (last?.key === day.key) last.rows.push(row);
      else groups.push({ ...day, rows: [row] });
    }
    return groups;
  });
  /** An event opens its conversation; one without a conversation is no link. */
  const href = (conversationId: string | null) => (conversationId ? mailEventsHref(props.requestPath, { conversationId }) : undefined);
  const sentence = (row: PresentedMailEvent) =>
    `${row.before}${row.subject ?? ""}${row.after}${row.count > 1 ? ` · ${t().times({ count: row.count })}` : ""}`;
  /** One event as a row: who, what and when; a click opens its conversation beside the feed. */
  const eventRow = (item: Accessor<PresentedMailEvent>) => (
    <Row
      avatar={{
        name: item().actorLabel,
        image: item().event.actor.kind === "user" ? cloudAvatarSource(item().event.actor.id, item().event.actor.avatarHash) : undefined,
      }}
      lines={item().detail ? [item().actorLabel, sentence(item()), item().detail] : [item().actorLabel, sentence(item())]}
      time={item().time}
      marks={
        // colour only for a state: a send that failed, or one that is unclear
        item().tone === "error" ? (
          <Text tone="bad">
            <Icon name="alert-circle" label={item().detail ?? sentence(item())} />
          </Text>
        ) : item().tone === "warning" ? (
          <Text tone="warn">
            <Icon name="alert-triangle" label={item().detail ?? sentence(item())} />
          </Text>
        ) : undefined
      }
      current={item().event.conversationId !== null && item().event.conversationId === props.selectedConversationId}
      href={href(item().event.conversationId)}
      onNavigate={
        item().event.conversationId
          ? (nav) => {
              const conversationId = item().event.conversationId;
              if (conversationId) props.onOpenConversation(nav.href, conversationId, item().subject ?? "");
            }
          : undefined
      }
    />
  );
  const reset = () => props.onOpenHref(mailEventsHref(props.requestPath, { filter: EMPTY_MAIL_EVENTS_FILTER }));

  return (
    <Show
      when={pages()}
      fallback={
        props.loading ? (
          <Loading rows={6} />
        ) : (
          <Failed text={props.error ? `${t().loadFailed} ${props.error}` : t().loadFailed} onRetry={props.onRetry} />
        )
      }
    >
      <Show
        when={rows().length > 0}
        fallback={
          <Show when={mailEventsFiltered(props.filter)} fallback={<Empty icon="history" text={`${t().emptyTitle}. ${t().emptyText}`} />}>
            <Empty icon="filter-off" text={t().filteredEmptyTitle} action={{ label: t().resetFilter, onClick: reset }} />
          </Show>
        }
      >
        <For each={days()}>
          {(group) => (
            <Section title={group.label}>
              <List label={`${t().feedLabel}, ${group.label}`}>
                <For each={group.rows} children={(row) => eventRow(() => row)} />
              </List>
            </Section>
          )}
        </For>
        <Show when={props.feed.loadMoreError()}>
          {(error) => (
            <Notice tone="bad" actions={[{ label: t().tryAgain, onClick: () => void props.feed.loadOlder() }]}>
              {`${t().loadMoreFailed} ${error()}`}
            </Notice>
          )}
        </Show>
        <Show when={pages()?.nextCursor && !props.feed.loadMoreError()}>
          <Band>
            <Button variant="text" disabled={props.feed.loadingMore()} onClick={() => void props.feed.loadOlder()}>
              {props.text.loadMore}
            </Button>
          </Band>
        </Show>
      </Show>
    </Show>
  );
}
