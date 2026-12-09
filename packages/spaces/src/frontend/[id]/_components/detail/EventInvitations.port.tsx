import { openCommand, registerContextAwareCommand } from "@k2b/cloud/browser/commands";
import { isComposingKey } from "@k2b/stdlib/browser";
import { mutation, query } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import {
  Avatar,
  Band,
  Button,
  Chip,
  Dialog,
  Empty,
  Failed,
  Field,
  Inline,
  Input,
  Loading,
  Notice,
  Select,
  Text,
  useToast,
} from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { z } from "zod";
import { apiClient } from "@/api/client";
import { spaceCommandMessages } from "../../../../commands";
import { openDialog } from "../../../lib/open-dialog";
import { readResponseError } from "../../../lib/response";
import { spaceMessages, useSpaceMessages } from "../../messages";

type InvitationContext = Awaited<ReturnType<typeof loadContext>>;
type SenderAccount = InvitationContext["accounts"][number];
type Sender = SenderAccount["identities"][number];

const accountKey = (account: SenderAccount) => JSON.stringify([account.provider, account.account.type, account.account.id]);
const senderKey = (sender: Sender) => JSON.stringify([sender.identity.type, sender.identity.id]);
const defaultSender = (account: SenderAccount | undefined) =>
  account?.identities.find((candidate) => candidate.isDefault) ?? account?.identities[0];

const loadContext = async (spaceId: string, itemId: string, signal?: AbortSignal, locale?: string) => {
  const { t } = spaceMessages.resolve(locale ? [locale] : []);
  const response = await apiClient[":id"].items[":itemId"]["invitation-context"].$get(
    { param: { id: spaceId, itemId } },
    { init: { signal } },
  );
  if (!response.ok) throw new Error(await readResponseError(response, t.invitationOptionsFailed));
  return response.json();
};

const parseAttendees = (value: string, t: ReturnType<typeof useSpaceMessages>) => {
  const email = z.string().trim().email();
  const addresses = new Set(
    value
      .split(/[\s,;]+/u)
      .map((part) => part.trim().toLowerCase())
      .filter(Boolean),
  );
  const invalid = [...addresses].find((address) => !email.safeParse(address).success);
  return invalid
    ? { ok: false as const, message: t.invalidEmail({ address: invalid }) }
    : { ok: true as const, attendees: [...addresses].map((address) => ({ name: null, address })) };
};

/**
 * Prepares an invitation or a cancellation as a draft in an app that drafts messages, such as Mail: the account, the
 * sender and the attendees. Nothing is sent here; the draft opens in that app in a new tab. A failure stays in the
 * dialog with the input.
 */
function InvitationDialog(props: {
  spaceId: string;
  itemId: string;
  title: string;
  method: "request" | "cancel";
  initial: InvitationContext;
  /** The app of the first account, named until another account is chosen. */
  app: string;
  close: () => void;
}) {
  const locale = useLocale();
  const t = useSpaceMessages();
  const toast = useToast();
  const [chosenAccount, setChosenAccount] = createSignal<string | null>(null);
  const [chosenSender, setChosenSender] = createSignal<string | null>(null);
  const [recipients, setRecipients] = createSignal("");
  /** The addresses chosen so far, in order and once each; the field holds the one being typed. */
  const addresses = createMemo(() => [
    ...new Set(
      recipients()
        .split(/[\s,;]+/u)
        .map((part) => part.trim())
        .filter(Boolean),
    ),
  ]);
  const [typing, setTyping] = createSignal("");
  const commit = (value: string) => {
    const added = value.split(/[\s,;]+/u).filter(Boolean);
    if (added.length === 0) return;
    resetIdempotency();
    setRecipients([...addresses(), ...added].join(", "));
    setTyping("");
  };
  const remove = (address: string) => {
    resetIdempotency();
    setRecipients(
      addresses()
        .filter((entry) => entry !== address)
        .join(", "),
    );
  };
  const [validationError, setValidationError] = createSignal<string | null>(null);
  const [failure, setFailure] = createSignal<string | null>(null);
  let idempotencyKey = crypto.randomUUID();
  const resetIdempotency = () => {
    idempotencyKey = crypto.randomUUID();
  };

  const contextQuery = query.create<string, InvitationContext>({
    source: () => `${props.spaceId}:${props.itemId}`,
    initial: { source: `${props.spaceId}:${props.itemId}`, data: props.initial },
    load: async (_source, { abortSignal }) => loadContext(props.spaceId, props.itemId, abortSignal, locale()),
  });
  const context = contextQuery.data;
  let initializedContext: InvitationContext | null = null;
  createEffect(() => {
    const result = context();
    if (!result || result === initializedContext) return;
    initializedContext = result;
    const account = result.accounts[0];
    const sender = defaultSender(account);
    setChosenAccount(account ? accountKey(account) : null);
    setChosenSender(sender ? senderKey(sender) : null);
    setRecipients(result.attendees.map((attendee) => attendee.address).join(", "));
  });

  const selectedAccount = createMemo(() => context()?.accounts.find((account) => accountKey(account) === chosenAccount()) ?? null);
  const selectedSender = createMemo(() => selectedAccount()?.identities.find((sender) => senderKey(sender) === chosenSender()) ?? null);
  const app = () => selectedAccount()?.providerName ?? props.app;
  /** The provider's word for the account, such as Mailbox; one neutral word when the apps call them differently. */
  const accountLabel = createMemo(() => {
    const labels = new Set(context()?.accounts.map((account) => account.accountLabel));
    return labels.size === 1 ? [...labels][0]! : t.account;
  });
  const severalApps = createMemo(() => new Set(context()?.accounts.map((account) => account.provider)).size > 1);

  const chooseAccount = (next: string) => {
    resetIdempotency();
    setChosenAccount(next);
    const sender = defaultSender(context()?.accounts.find((candidate) => accountKey(candidate) === next));
    setChosenSender(sender ? senderKey(sender) : null);
  };

  type InvitationIntent = {
    idempotencyKey: string;
    account: SenderAccount;
    sender: Sender;
    attendees: Array<{ name: null; address: string }>;
    method: "request" | "cancel";
    draftTab: Window;
  };
  const create = mutation.create<void, InvitationIntent>({
    mutation: async (intent, { abortSignal }) => {
      try {
        const response = await apiClient[":id"].items[":itemId"]["invitation-draft"].$post(
          {
            param: { id: props.spaceId, itemId: props.itemId },
            json: {
              idempotencyKey: intent.idempotencyKey,
              provider: intent.account.provider,
              account: intent.account.account,
              identity: intent.sender.identity,
              attendees: intent.attendees,
              method: intent.method,
            },
          },
          { init: { signal: abortSignal } },
        );
        if (!response.ok) throw new Error(await readResponseError(response, t.invitationDraftFailed));
        const result = await response.json();
        intent.draftTab.location.replace(new URL(result.href, window.location.origin).href);
        const opened = { app: intent.account.providerName };
        toast(props.method === "cancel" ? t.cancellationOpened(opened) : t.invitationOpened(opened), { status: "ok" });
        props.close();
      } catch (error) {
        intent.draftTab.close();
        throw error;
      }
    },
    onError: (error) =>
      setFailure(`${props.method === "cancel" ? t.prepareCancellationFailed : t.prepareInvitationFailed}: ${error.message}`),
  });
  const createInvitation = () => {
    if (create.loading()) return;
    setFailure(null);
    const parsed = parseAttendees([recipients(), typing()].join(" "), t);
    if (!parsed.ok) {
      setValidationError(parsed.message);
      return;
    }
    const account = selectedAccount();
    const sender = selectedSender();
    if (!account || !sender) {
      setValidationError(t.selectVerifiedSender);
      return;
    }
    setValidationError(null);
    const draftTab = window.open("about:blank", "_blank");
    if (!draftTab) {
      setFailure(t.draftTabFailed);
      return;
    }
    draftTab.opener = null;
    void create.mutate({
      idempotencyKey,
      account,
      sender,
      attendees: parsed.attendees,
      method: props.method,
      draftTab,
    });
  };

  onCleanup(() => {
    create.abort();
  });

  return (
    <Dialog
      title={props.method === "cancel" ? t.prepareCancellation : t.prepareInvitation}
      open
      onOpenChange={(open) => !open && props.close()}
      foot={
        <>
          <Button onClick={props.close}>{t.cancel}</Button>
          <Button
            variant="primary"
            icon="mail-plus"
            mutation={create}
            failed={false}
            disabled={contextQuery.loading() || !context() || !selectedAccount() || !selectedSender()}
            action={createInvitation}
          >
            {t.continueIn({ app: app() })}
          </Button>
        </>
      }
    >
      <Notice tone="note" icon="info-circle" title={t.reviewBeforeSending}>
        {`${props.title} · ${props.method === "cancel" ? t.cancellationReview({ app: app() }) : t.invitationReview}`}
      </Notice>
      <Show
        when={context()}
        fallback={
          <Show when={contextQuery.error()} fallback={<Loading rows={3} lines={1} />}>
            {(error) => <Failed text={`${t.sendersUnavailable}: ${error().message}`} onRetry={() => void contextQuery.refresh()} />}
          </Show>
        }
      >
        {(value) => (
          <Show when={value().accounts.length > 0} fallback={<Empty icon="mail-off" text={`${t.noSender}. ${t.noSenderDescription}`} />}>
            <Field label={accountLabel()} name="account" hint={t.deliveryDescription}>
              <Select
                value={chosenAccount() ?? undefined}
                placeholder={t.noWritableAccount}
                options={value().accounts.map((account) => ({
                  value: accountKey(account),
                  label: severalApps() ? `${account.name} · ${account.providerName}` : account.name,
                }))}
                onChange={chooseAccount}
              />
            </Field>
            <Field label={t.from} name="sender" hint={t.senderRecipientsDescription}>
              <Select
                value={chosenSender() ?? undefined}
                placeholder={t.noVerifiedIdentity}
                options={(selectedAccount()?.identities ?? []).map((identity) => ({
                  value: senderKey(identity),
                  label: identity.from.name
                    ? `${identity.label} · ${identity.from.name} <${identity.from.address}>`
                    : `${identity.label} · ${identity.from.address}`,
                }))}
                onChange={(value) => {
                  resetIdempotency();
                  setChosenSender(value);
                }}
              />
            </Field>
            <Field label={t.attendees} name="attendees" hint={t.attendeesDescription} error={validationError() ?? undefined}>
              <Input
                value={typing()}
                placeholder={addresses().length ? t.addAttendee : "alex@example.com, sam@example.com"}
                onInput={(value) => {
                  if (/[\s,;]$/u.test(value)) commit(value);
                  else setTyping(value);
                }}
                onKeyDown={(event) => {
                  if (isComposingKey(event)) return;
                  if (event.key === "Enter") {
                    event.preventDefault();
                    commit(typing());
                  }
                  if (event.key === "Backspace" && !typing() && addresses().length) remove(addresses()[addresses().length - 1]!);
                }}
              />
            </Field>
            {/* k2b-ui gap: no field of addresses as chips, Inline wraps only in a Band inside a Dialog, and a Chip takes no name of its own ("Remove …"); the chips stand
                under the input that adds to them. */}
            <Show when={addresses().length > 0}>
              <Band label={t.attendees}>
                <Inline>
                  <For each={addresses()}>
                    {(address) => (
                      <Chip icon="x" onClick={() => remove(address)}>
                        {address}
                      </Chip>
                    )}
                  </For>
                </Inline>
              </Band>
            </Show>
          </Show>
        )}
      </Show>
      <Show when={failure()}>
        {(message) => (
          <Notice tone="bad" icon="alert-circle">
            {message()}
          </Notice>
        )}
      </Show>
    </Dialog>
  );
}

export const openEventInvitation = async (
  spaceId: string,
  itemId: string,
  title: string,
  method: "request" | "cancel",
  locale: string,
  signal?: AbortSignal,
) => {
  const context = await loadContext(spaceId, itemId, signal, locale);
  if (signal?.aborted) return;
  const first = context.accounts[0];
  if (!first || (method === "cancel" && !context.canCancel))
    throw new Error(spaceCommandMessages.resolve([locale]).t.invitationUnavailable);
  await openDialog<void>(locale, (close) => (
    <InvitationDialog
      spaceId={spaceId}
      itemId={itemId}
      title={title}
      method={method}
      initial={context}
      app={first.providerName}
      close={() => close()}
    />
  ));
};

/** The attendees the section names one by one; the rest are counted. */
const ATTENDEES_SHOWN = 5;

/**
 * Invitations of an event in its detail: prepare one, or a cancellation once it was sent, as a draft in an app that
 * drafts messages. Without such an app, attendees or an earlier draft there is nothing to show, and the section stays away.
 */
export default function EventInvitations(props: { spaceId: string; itemId: string; title: string; initial?: InvitationContext | null }) {
  const locale = useLocale();
  const t = useSpaceMessages();
  const toast = useToast();
  const [retryRound, setRetryRound] = createSignal(0);
  const contextQuery = query.create<string, InvitationContext>({
    source: () => `${props.spaceId}:${props.itemId}`,
    initial: props.initial ? { source: `${props.spaceId}:${props.itemId}`, data: props.initial } : undefined,
    enabled: () => props.initial !== null || retryRound() > 0,
    load: async (_source, { abortSignal }) => loadContext(props.spaceId, props.itemId, abortSignal, locale()),
  });
  const context = contextQuery.data;
  const reconcile = () => {
    void contextQuery.invalidate().catch(() => toast(t.invitationStatusRefreshFailed, { status: "bad", retry: reconcile }));
  };
  const openInvitation = async (method: "request" | "cancel", itemId = props.itemId) => {
    try {
      await openCommand("spaces.event.invite", { itemId, method });
      if (itemId === props.itemId) reconcile();
    } catch (error) {
      toast(error instanceof Error ? error.message : t.invitationDraftFailed, { status: "bad" });
    }
  };
  createEffect(() => {
    if (!context()?.accounts.length) return;
    const copy = spaceCommandMessages.resolve([locale()]).t;
    const itemId = props.itemId;
    for (const method of ["request", "cancel"] as const) {
      if (method === "cancel" && !context()?.canCancel) continue;
      onCleanup(
        registerContextAwareCommand({
          id: `spaces.${itemId}.invitation.${method}`,
          scope: "selection",
          title: method === "cancel" ? t.prepareCancellation : t.prepareInvitation,
          description:
            method === "cancel" ? copy.cancelDescription({ title: props.title }) : copy.inviteDescription({ title: props.title }),
          icon: method === "cancel" ? "ti ti-calendar-cancel" : "ti ti-calendar-share",
          action: () => openInvitation(method, itemId),
        }),
      );
    }
  });
  /** Where the event's invitation stands: symbol and word, neutral while all is well; colour only when it failed. */
  const deliveryState = (delivery: InvitationContext["lastDelivery"]) =>
    delivery?.state === "drafted" ? (
      <Chip icon="mail">{t.invitationDrafted({ app: delivery.providerName })}</Chip>
    ) : delivery?.state === "failed" ? (
      <Chip status="bad" icon="alert-circle">
        {t.invitationFailedChip}
      </Chip>
    ) : delivery ? (
      <Chip icon="loader">{t.invitationPreparing}</Chip>
    ) : (
      <Text type="meta">{t.invitationNone}</Text>
    );
  // Ported from the approved mockup v6 (frame "event", styles in item.port.css): the section's head counts the people
  // invited and holds the ways to prepare an invitation or a cancellation; where the invitation stands, then each person
  // as a row with the face, the name and the address. In the open item's Canvas.
  const nothingToShow = () => {
    const value = context();
    return Boolean(value && value.accounts.length === 0 && value.attendees.length === 0 && !value.lastDelivery);
  };
  return (
    <Show when={!nothingToShow()}>
      <section class="it-sec" data-port="" aria-label={t.invitations}>
        <h3 class="it-sh">
          {t.invitations}
          <Show when={context()?.attendees.length}>{(count) => <em>{count()}</em>}</Show>
          <span class="it-sh-act">
            <Button variant="text" icon="calendar-share" onClick={() => void openInvitation("request")}>
              {t.prepareInvitation}
            </Button>
            <Show when={context()?.canCancel}>
              <Button variant="text" icon="calendar-cancel" onClick={() => void openInvitation("cancel")}>
                {t.prepareCancellation}
              </Button>
            </Show>
          </span>
        </h3>
        <Show when={contextQuery.loading()}>
          <Loading rows={1} lines={2} />
        </Show>
        <Show when={!context() && !contextQuery.loading() && (contextQuery.error() || (props.initial === null && retryRound() === 0))}>
          <Failed
            text={
              contextQuery.error() ? `${t.invitationStatusUnavailable}: ${contextQuery.error()!.message}` : t.invitationStatusUnavailable
            }
            onRetry={() => {
              setRetryRound((round) => round + 1);
              void contextQuery.refresh();
            }}
          />
        </Show>
        <Show when={context()}>
          {(value) => (
            <>
              <dl class="it-fl">
                <dt>{t.status}</dt>
                <dd>{deliveryState(value().lastDelivery)}</dd>
              </dl>
              <For each={value().attendees.slice(0, ATTENDEES_SHOWN)}>
                {(attendee) => (
                  <div class="it-drow">
                    <Avatar name={attendee.name ?? attendee.address} decorative />
                    <span class="it-nm">{attendee.name ?? attendee.address}</span>
                    <Show when={attendee.name}>
                      <span class="it-meta">{attendee.address}</span>
                    </Show>
                  </div>
                )}
              </For>
              <Show when={value().attendees.length > ATTENDEES_SHOWN}>
                <p class="it-quiet">{t.moreAttendees({ count: value().attendees.length - ATTENDEES_SHOWN })}</p>
              </Show>
            </>
          )}
        </Show>
        <Show when={context()?.lastDelivery?.state === "failed" && context()?.lastDelivery}>
          {(delivery) => (
            <Notice tone="bad" icon="alert-circle" title={t.draftFailed({ app: delivery().providerName })}>
              {t.retryInvitation({ detail: delivery().errorMessage ?? t.latestDraftFailed({ app: delivery().providerName }) })}
            </Notice>
          )}
        </Show>
      </section>
    </Show>
  );
}
