import type { LinkNavigateEvent } from "@k2b/ssr/nav";
import type { DateContext } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import { type ActivityEntry, Band, Button, Digest, Empty, Failed, Icon, Illustration, Loading, Menu, Notice, Section } from "@k2b/ui/v2";
import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { isMailActivityKind, MAIL_ACTIVITY_KINDS, type MailActivityKind } from "../../../mail-activity-kinds";
import { EMPTY_MAIL_EVENTS_FILTER, type MailEventsFilter, mailEventsFiltered, mailEventsHref } from "../../../mail-events-route";
import type { LocalTag } from "../../../service/local-tags";
import type { MailEventsPage } from "../../../service/workspace";
import type { MailEventsFeedState } from "../mail-event-pages";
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
 * first, one section per day. The pages are the workspace's feed (`createMailEventsFeed`, held by the controller), so opening a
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
  onOpenConversation: (nav: LinkNavigateEvent, conversationId: string, subject: string) => Promise<void>;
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
  const days = createMemo(() => {
    const groups = new Map<string, PresentedMailEvent[]>();
    for (const row of rows()) {
      const group = groups.get(row.day);
      if (group) group.push(row);
      else groups.set(row.day, [row]);
    }
    return groups;
  });
  const entry = (row: PresentedMailEvent): ActivityEntry => {
    const { actor, conversationId, id, createdAt } = row.event;
    const suffix = row.after + (row.count > 1 ? ` · ${t().times({ count: row.count })}` : "");
    const warning = row.tone === "error" ? "bad" : row.tone === "warning" ? "warn" : undefined;
    return {
      id,
      actor: row.actorLabel,
      person:
        actor.kind === "user" && actor.id ? { name: row.actorLabel, image: cloudAvatarSource(actor.id, actor.avatarHash) } : undefined,
      icon:
        row.automated || actor.kind === "service_account" ? "robot" : actor.kind === "user" ? "user-off" : row.icon.replace(/^ti ti-/, ""),
      text: (
        <>
          {row.before}
          {row.subject ? <strong>{row.subject}</strong> : null}
          {suffix}
        </>
      ),
      description: row.detail,
      at: createdAt,
      time: row.time,
      end: warning ? (
        <Icon
          tone={warning}
          name={warning === "bad" ? "alert-circle" : "alert-triangle"}
          label={row.detail ?? row.before + (row.subject ?? "") + suffix}
        />
      ) : undefined,
      selected: conversationId !== null && conversationId === props.selectedConversationId,
      href: conversationId ? mailEventsHref(props.requestPath, { conversationId }) : undefined,
      onNavigate: conversationId ? (nav) => props.onOpenConversation(nav, conversationId, row.subject ?? "") : undefined,
    };
  };
  const reset = () => props.onOpenHref(mailEventsHref(props.requestPath, { filter: EMPTY_MAIL_EVENTS_FILTER }));

  return (
    <Show
      when={!props.loading && pages()}
      fallback={
        props.loading ? (
          <Loading rows={6} lines={2} lead="timeline" />
        ) : (
          <Failed
            illustration={<Illustration name="error" />}
            title={props.error ? t().loadFailed : undefined}
            text={props.error || t().loadFailed}
            onRetry={props.onRetry}
          />
        )
      }
    >
      <Show
        when={rows().length > 0}
        fallback={
          <Show
            when={mailEventsFiltered(props.filter)}
            fallback={<Empty illustration={<Illustration name="done" />} title={t().emptyTitle} text={t().emptyText} />}
          >
            <Empty
              illustration={<Illustration name="filter" />}
              title={t().filteredEmptyTitle}
              text={t().resetSentence}
              inlineAction={{ label: t().resetInline, onClick: reset }}
            />
          </Show>
        }
      >
        <For each={[...days().keys()]}>
          {(day) => (
            <Section title={day}>
              <Digest label={`${t().feedLabel}, ${day}`} timeline activity={(days().get(day) ?? []).map(entry)} />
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
