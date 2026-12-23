import { liveConnection } from "@k2b/cloud/browser/live";
import { documentNavigate } from "@k2b/ssr/nav";
import { mutation as mutations, query } from "@k2b/stdlib/solid";
import { toast } from "@k2b/ui";
import {
  Button,
  Empty,
  Failed,
  Illustration,
  Inline,
  Loading,
  Menu,
  type MenuEntry,
  Notice,
  Row,
  Text,
  useLocale,
  VirtualList,
} from "@k2b/ui/v2";
import { createMemo, createSignal, onCleanup, Show } from "solid-js";
import { isServer } from "solid-js/web";
import { apiClient } from "../../api/client";
import type {
  MailingListDispositionResult,
  MailSubscriptionPage,
  MailSubscriptionSummary,
  UnsubscribeMailingListResult,
} from "../../contracts";
import { parseMailLiveEvent } from "../../live-event";
import { assertCursorProgress } from "../pagination";
import { readApiError } from "./api-response";
import { useMailSettings } from "./MailSettingsControls";
import { mailRetry } from "./mail-failure-text";
import { reloadAfterMailDisconnect } from "./mail-feedback";
import { mailSettingsMessages } from "./mail-settings-messages";

type Messages = ReturnType<typeof mailSettingsMessages.resolve>["t"];

const statusLabel = (status: MailSubscriptionSummary["status"], messages: Messages): string | null =>
  status === "active"
    ? null
    : status === "requesting"
      ? messages.requesting
      : status === "unsubscribe_requested"
        ? messages.unsubscribeRequested
        : messages.requestFailed;

const formatDate = (value: string, locale: string): string =>
  new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));

const mergePages = (pages: readonly MailSubscriptionPage[]): MailSubscriptionSummary[] => {
  const merged = new Map<string, MailSubscriptionSummary>();
  for (const page of pages) for (const item of page.items) merged.set(item.listKey, item);
  return [...merged.values()];
};

export default function MailSubscriptions(props: {
  mailboxId: string;
  canWrite: boolean;
  initialListKey: string | null;
  liveCursor: string | null;
}) {
  const locale = useLocale();
  const settings = useMailSettings();
  const messages = createMemo(() => mailSettingsMessages.resolve([locale()]).t);
  const [unsubscribeTarget, setUnsubscribeTarget] = createSignal<string>();
  const [confirming, setConfirming] = createSignal(false);
  const acting = () => confirming() || unsubscribe.loading() || dispose.loading();
  const confirm = async (...options: Parameters<typeof settings.confirm>) => {
    setConfirming(true);
    try {
      return await settings.confirm(...options);
    } finally {
      if (!disposed) setConfirming(false);
    }
  };
  const [liveUnavailable, setLiveUnavailable] = createSignal(false);
  let disposed = false;

  // The page's cursor was read before the list loads, so a change made while it loads still arrives. The
  // changes since the page loaded arrive with it and refresh the list once more.
  const live = !isServer
    ? liveConnection("/api/mail/live").subscribe(
        "mailbox",
        { mailbox: props.mailboxId },
        {
          cursor: props.liveCursor,
          parse: (data) => parseMailLiveEvent(data),
          apply: () => subscriptions.invalidate(),
          resync: () => subscriptions.invalidate(),
          revoked: () => void documentNavigate("/app/mail", { replace: true }),
          // A reload lets the route policy send an ended session to sign-in. A failure that survives it must not
          // reload in a loop. The page does not reload under this open dialog, so the dialog says that its list no
          // longer updates.
          unavailable: () => {
            setLiveUnavailable(true);
            reloadAfterMailDisconnect(props.mailboxId, locale());
          },
        },
      )
    : undefined;

  const subscriptions = query.createInfinite<string, MailSubscriptionPage, string>({
    enabled: () => !isServer,
    source: () => `${props.mailboxId}:${props.initialListKey ?? ""}`,
    loadPage: async (_source, { cursor, abortSignal }) => {
      const response = await apiClient.mailboxes[":mailboxId"].subscriptions.$get(
        {
          param: { mailboxId: props.mailboxId },
          query: { limit: "50", cursor, listKey: cursor === undefined ? (props.initialListKey ?? undefined) : undefined },
        },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readApiError(response, messages().failedLoadMailingLists));
      const page = await response.json();
      assertCursorProgress(cursor, page.nextCursor, "mailing lists");
      return page;
    },
    getNextCursor: (page) => page.nextCursor,
  });
  const items = createMemo(() => mergePages(subscriptions.pages()));

  const unsubscribe = mutations.create<{ item: MailSubscriptionSummary; result: UnsubscribeMailingListResult }, MailSubscriptionSummary>({
    mutation: async (item, { abortSignal }) => {
      if (item.unsubscribe?.kind !== "one_click") throw new Error(messages().oneClickUnavailable);
      const response = await apiClient.mailboxes[":mailboxId"].subscriptions.unsubscribe.$post(
        {
          param: { mailboxId: props.mailboxId },
          json: { listKey: item.listKey, href: item.unsubscribe.href },
        },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readApiError(response, messages().failedUnsubscribe));
      return { item, result: await response.json() };
    },
    onSuccess: ({ item, result }) => {
      toast.success(messages().unsubscribeRequestedFor({ name: item.name }));
      void subscriptions
        .invalidate()
        .catch((error) => toast.error(error instanceof Error ? error.message : messages().mailingListsRefreshFailed));
    },
    onError: (error) => {
      toast.error(error.message);
      void subscriptions
        .invalidate()
        .catch((error) => toast.error(error instanceof Error ? error.message : messages().mailingListsRefreshFailed));
    },
  });

  const dispose = mutations.create<
    { item: MailSubscriptionSummary; disposition: "archive" | "trash"; result: MailingListDispositionResult },
    { item: MailSubscriptionSummary; disposition: "archive" | "trash"; idempotencyKey: string }
  >({
    mutation: async ({ item, disposition, idempotencyKey }, { abortSignal }) => {
      const response = await apiClient.mailboxes[":mailboxId"].subscriptions.disposition.$post(
        {
          param: { mailboxId: props.mailboxId },
          json: { listKey: item.listKey, disposition, idempotencyKey },
        },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readApiError(response, messages().failedDisposition({ disposition })));
      return { item, disposition, result: await response.json() };
    },
    onSuccess: ({ item, result }) => {
      toast.success(
        result.commandCount === 0
          ? messages().noMessagesNeededMoving({ name: item.name })
          : messages().messageMovesQueued({ count: result.commandCount }),
      );
      if (result.truncated) toast(messages().moreMessagesRemain, { title: messages().first500Queued });
    },
    onError: (error) => toast.error(error.message),
  });

  const requestUnsubscribe = async (item: MailSubscriptionSummary) => {
    if (!item.unsubscribe || !props.canWrite || acting()) return;

    const confirmed = await confirm(
      item.unsubscribe.kind === "one_click"
        ? messages().oneClickUnsubscribeDescription({ name: item.name })
        : item.unsubscribe.kind === "web"
          ? messages().webUnsubscribeDescription({ name: item.name })
          : messages().emailUnsubscribeDescription({ name: item.name }),
      {
        title: messages().unsubscribeFrom({ name: item.name }),
        confirmText: item.unsubscribe.kind === "one_click" ? messages().unsubscribe : messages().continue,
      },
    );
    if (!confirmed || disposed) return;
    if (item.unsubscribe.kind === "one_click") {
      setUnsubscribeTarget(item.listKey);
      await unsubscribe.mutate(item);
    } else if (item.unsubscribe.kind === "email") documentNavigate(item.unsubscribe.href);
    else window.open(item.unsubscribe.href, "_blank", "noopener,noreferrer");
  };

  const requestDisposition = async (item: MailSubscriptionSummary, disposition: "archive" | "trash") => {
    if (!props.canWrite || acting()) return;

    const confirmed = await confirm(messages().dispositionDescription({ disposition, name: item.name }), {
      title: disposition === "archive" ? messages().archiveExistingMessages : messages().trashExistingMessages,
      confirmText: disposition === "archive" ? messages().archiveMessages : messages().moveToTrash,
      danger: disposition === "trash",
    });
    if (!disposed && confirmed) await dispose.mutate({ item, disposition, idempotencyKey: crypto.randomUUID() });
  };

  const rowActions = (item: MailSubscriptionSummary): MenuEntry[] => {
    const actions: MenuEntry[] = [];
    if (item.postHref) actions.push({ label: messages().writeToList, icon: "send", href: item.postHref });
    if (item.archiveHref)
      actions.push({
        label: messages().listArchive,
        icon: "world",
        onClick: () => window.open(item.archiveHref!, "_blank", "noopener,noreferrer"),
      });
    if (props.canWrite && item.status === "unsubscribe_requested") {
      actions.push({ label: messages().archiveExisting, icon: "archive", onClick: () => void requestDisposition(item, "archive") });
      actions.push({
        label: messages().moveExistingToTrash,
        icon: "trash",
        danger: true,
        onClick: () => void requestDisposition(item, "trash"),
      });
    }
    return actions;
  };

  onCleanup(() => {
    disposed = true;
    live?.close();
    unsubscribe.abort();
    dispose.abort();
  });

  return (
    <>
      <Text muted>{messages().mailingListsSubtitle}</Text>
      <Show when={liveUnavailable()}>
        <Notice tone="warn">
          {messages().updatesPaused} · {messages().liveUpdatesPaused}
        </Notice>
      </Show>
      <Show
        when={subscriptions.pages().length}
        fallback={
          <Show when={subscriptions.error()} fallback={<Loading rows={4} />}>
            {(error) => (
              <Failed
                title={messages().mailingListsFailedTitle}
                titleLevel={4}
                {...mailRetry(locale(), error().message, messages().failedLoadMailingLists)}
                onRetry={() => void subscriptions.refresh()}
              />
            )}
          </Show>
        }
      >
        <Show when={subscriptions.error()}>
          {(error) => (
            <Notice tone="warn" primary={{ label: messages().retry, onClick: () => void subscriptions.refresh() }}>
              {error().message}
            </Notice>
          )}
        </Show>
        <Show
          when={items().length}
          fallback={
            <Empty
              illustration={<Illustration name="welcome" />}
              title={messages().noMailingListsFoundTitle}
              titleLevel={4}
              text={messages().noMailingListsFound}
            />
          }
        >
          <VirtualList
            label={messages().mailingLists}
            items={items()}
            rowKey={(item) => item.listKey}
            paging={subscriptions}
            lines={3}
            initialKey={props.initialListKey ?? undefined}
            row={(item) => {
              const summary = () =>
                [
                  statusLabel(item().status, messages()),
                  messages().messageAndConversationCount({ messages: item().messageCount, conversations: item().conversationCount }),
                  messages().recentCount({ count: item().recentMessageCount }),
                ]
                  .filter(Boolean)
                  .join(" · ");
              const actions = () => rowActions(item());
              const disabled = () => acting() || !!subscriptions.error();
              return (
                <Row
                  icon="news"
                  current={item().listKey === props.initialListKey}
                  lines={[
                    <span title={item().address}>{item().name}</span>,
                    <span title={item().unsubscribeErrorCode ?? summary()}>{summary()}</span>,
                    <span title={item().lastSubject ?? messages().noSubject}>
                      {formatDate(item().lastMessageAt, locale())} · {item().lastSubject || messages().noSubject}
                    </span>,
                  ]}
                  end={
                    <Inline>
                      <Show when={props.canWrite && item().unsubscribe && item().status !== "unsubscribe_requested"}>
                        <Button
                          disabled={disabled()}
                          busy={unsubscribe.loading() && unsubscribeTarget() === item().listKey}
                          onClick={() => void requestUnsubscribe(item())}
                        >
                          {item().status === "failed" ? messages().retry : messages().unsubscribe}
                        </Button>
                      </Show>
                      <Show when={actions().length}>
                        <Menu label={messages().moreActionsFor({ name: item().name })} items={actions()} disabled={disabled()} />
                      </Show>
                    </Inline>
                  }
                />
              );
            }}
          />
        </Show>
      </Show>
    </>
  );
}
