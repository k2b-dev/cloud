import type { DateContext } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import { Band, Button, Empty, Failed, Icon, List, Loading, Menu, Notice, Row, Section, Text } from "@k2b/ui/v2";
import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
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
const createMailEventsFilterText = (props: MailEventsFilterProps) => {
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
  return { t, kindLabel, people, personLabel };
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
          open menu ticks the chosen entry, and "Zurücksetzen" shows that a filter is set */}
      <Menu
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
      <Button variant="ghost" icon="at" pressed={props.filter.mine} onClick={() => set({ mine: !props.filter.mine })}>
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
  const rows = createMemo(() =>
    presentMailEvents(pages()?.items ?? [], {
      locale: locale(),
      currentUserId: props.currentUserId,
      dateConfig: props.dateConfig,
      now: now(),
      tagName: (id) => props.localTags.find((tag) => tag.id === id)?.name,
    }),
  );
  // one section per day, in the feed's order (newest first)
  const days = createMemo(() => {
    const groups: { day: string; rows: PresentedMailEvent[] }[] = [];
    for (const row of rows()) {
      const last = groups.at(-1);
      if (last?.day === row.day) last.rows.push(row);
      else groups.push({ day: row.day, rows: [row] });
    }
    return groups;
  });
  const href = (conversationId: string) => mailEventsHref(props.requestPath, { conversationId });
  const sentence = (row: PresentedMailEvent) =>
    `${row.before}${row.subject ?? ""}${row.after}${row.count > 1 ? ` · ${t().times({ count: row.count })}` : ""}`;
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
            <Section title={group.day}>
              <List label={`${t().feedLabel}, ${group.day}`}>
                <For each={group.rows}>
                  {(row) => (
                    <Row
                      avatar={{
                        name: row.actorLabel,
                        image:
                          row.event.actor.kind === "user" ? cloudAvatarSource(row.event.actor.id, row.event.actor.avatarHash) : undefined,
                      }}
                      lines={row.detail ? [row.actorLabel, sentence(row), row.detail] : [row.actorLabel, sentence(row)]}
                      time={row.time}
                      marks={
                        // colour only for a state: a send that failed, or one that is unclear
                        row.tone === "error" ? (
                          <Text tone="bad">
                            <Icon name="alert-circle" label={row.detail ?? sentence(row)} />
                          </Text>
                        ) : row.tone === "warning" ? (
                          <Text tone="warn">
                            <Icon name="alert-triangle" label={row.detail ?? sentence(row)} />
                          </Text>
                        ) : undefined
                      }
                      current={row.event.conversationId !== null && row.event.conversationId === props.selectedConversationId}
                      href={row.event.conversationId ? href(row.event.conversationId) : undefined}
                      onNavigate={
                        row.event.conversationId
                          ? (nav) => props.onOpenConversation(nav.href, row.event.conversationId!, row.subject ?? "")
                          : undefined
                      }
                    />
                  )}
                </For>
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
